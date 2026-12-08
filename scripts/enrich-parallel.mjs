/**
 * Run enrich across multiple processes (hub shards + token subsets).
 * Faster than cranking one process's concurrency (that causes Mapillary timeouts).
 *
 * Usage:
 *   ENRICH_WORKERS=4 TARGET_UNIQUE=8000 MAX_PER_CELL=4 npm run enrich:mapillary:parallel
 *
 * Stop any single-process enrich first — they write the same JSON files.
 *
 * Merge note: workers apply cell + region soft caps while sampling. The final
 * merge here only re-applies MAX_PER_CELL (and TARGET_UNIQUE) — it does not
 * re-run region soft-cap pruning, so parallel runs can be slightly more
 * region-skewed than a single-process enrich with the same caps.
 */
import { spawn } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  openSync,
  closeSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

function loadEnv() {
  const envPath = resolve(root, ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnv();

function loadTokens() {
  const fromList = (process.env.MAPILLARY_ACCESS_TOKENS ?? "")
    .split(/[,;\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const singles = [];
  const primary = process.env.MAPILLARY_ACCESS_TOKEN?.trim();
  if (primary) singles.push(primary);
  for (let i = 2; i <= 24; i++) {
    const t = process.env[`MAPILLARY_ACCESS_TOKEN_${i}`]?.trim();
    if (t) singles.push(t);
  }
  return [...new Set([...fromList, ...singles])];
}

const tokens = loadTokens();
if (tokens.length === 0) {
  console.error("No Mapillary tokens in .env");
  process.exit(1);
}

const WORKERS = (() => {
  const raw = process.env.ENRICH_WORKERS;
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n >= 2) {
    return Math.min(Math.floor(n), tokens.length);
  }
  // Default: ~2–3 tokens per worker, max 4 workers.
  return Math.min(4, Math.max(2, Math.floor(tokens.length / 2)));
})();

const TARGET_UNIQUE = process.env.TARGET_UNIQUE ?? "8000";
const MAX_PER_CELL = process.env.MAX_PER_CELL ?? "4";
const PER_HUB = process.env.PER_HUB ?? "4";
const FETCH_TIMEOUT_MS = process.env.FETCH_TIMEOUT_MS ?? "30000";
const ENRICH_CONCURRENCY = process.env.ENRICH_CONCURRENCY ?? "2";

const shardDir = resolve(root, "packages/shared/src/.enrich-shards");
mkdirSync(shardDir, { recursive: true });

for (const f of readdirSync(shardDir)) {
  if (f.startsWith("adds-") && f.endsWith(".json")) {
    writeFileSync(resolve(shardDir, f), "[]\n");
  }
}

function tokenSlice(workerIndex) {
  const out = [];
  for (let i = workerIndex; i < tokens.length; i += WORKERS) {
    out.push(tokens[i]);
  }
  return out.length ? out : [tokens[workerIndex % tokens.length]];
}

function runWorker(workerIndex) {
  return new Promise((resolvePromise, reject) => {
    const slice = tokenSlice(workerIndex);
    const logPath = resolve(shardDir, `worker-${workerIndex}.log`);
    const fd = openSync(logPath, "w");
    const child = spawn(
      process.execPath,
      [resolve(root, "scripts/enrich-world-coords.mjs")],
      {
        cwd: root,
        env: {
          ...process.env,
          MAPILLARY_ACCESS_TOKENS: slice.join(","),
          MAPILLARY_ACCESS_TOKEN: slice[0],
          TARGET_UNIQUE,
          MAX_PER_CELL,
          PER_HUB,
          FETCH_TIMEOUT_MS,
          ENRICH_CONCURRENCY,
          ENRICH_SHARDS: String(WORKERS),
          ENRICH_SHARD: String(workerIndex),
        },
        stdio: ["ignore", fd, fd],
      },
    );
    console.log(
      `Worker ${workerIndex}: pid=${child.pid} tokens=${slice.length} → ${logPath}`,
    );
    child.on("exit", (code, signal) => {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
      if (code === 0) resolvePromise(workerIndex);
      else {
        reject(
          new Error(
            `Worker ${workerIndex} failed (code=${code} signal=${signal}). See ${logPath}`,
          ),
        );
      }
    });
  });
}

console.log(
  `Parallel enrich: ${WORKERS} workers, ${tokens.length} tokens, TARGET=${TARGET_UNIQUE}, MAX_PER_CELL=${MAX_PER_CELL}, PER_HUB=${PER_HUB}`,
);
console.log(
  "Stop any single `npm run enrich:mapillary` first — parallel mode owns the pool merge.",
);

const results = await Promise.allSettled(
  Array.from({ length: WORKERS }, (_, i) => runWorker(i)),
);
const failed = results.filter((r) => r.status === "rejected");
for (const f of failed) {
  console.error(String(f.reason));
}
if (failed.length === WORKERS) {
  console.error("All workers failed — not merging.");
  process.exit(1);
}

const coordsPath = resolve(root, "packages/shared/src/world-coords.json");
const bakedPath = resolve(root, "packages/shared/src/baked-ids.json");

function round4(n) {
  return Math.round(n * 10000) / 10000;
}
function locationKey(lat, lng) {
  return `${round4(lat).toFixed(4)},${round4(lng).toFixed(4)}`;
}
function geoCell(lat, lng) {
  return `${Math.round(lat * 2)},${Math.round(lng * 2)}`;
}

const TARGET = Number(TARGET_UNIQUE) || 8000;
const CELL_CAP = Number(MAX_PER_CELL) || 4;

const coords = JSON.parse(readFileSync(coordsPath, "utf8"));
const baked = JSON.parse(readFileSync(bakedPath, "utf8"));
const bakedWorld = { ...(baked.world ?? {}) };

/** @type {Map<string, { lat: number, lng: number, imageId: string }>} */
const pool = new Map();
const cellCounts = new Map();

function tryAdd(entry) {
  if (pool.size >= TARGET) return false;
  const key = locationKey(entry.lat, entry.lng);
  if (pool.has(key)) return false;
  const cell = geoCell(entry.lat, entry.lng);
  if ((cellCounts.get(cell) ?? 0) >= CELL_CAP) return false;
  cellCounts.set(cell, (cellCounts.get(cell) ?? 0) + 1);
  pool.set(key, {
    lat: round4(entry.lat),
    lng: round4(entry.lng),
    imageId: String(entry.imageId),
  });
  return true;
}

for (const c of coords) {
  const key = locationKey(c.lat, c.lng);
  const id = bakedWorld[key];
  if (id) tryAdd({ lat: c.lat, lng: c.lng, imageId: id });
}

let mergedAdds = 0;
for (let i = 0; i < WORKERS; i++) {
  const p = resolve(shardDir, `adds-${i}.json`);
  if (!existsSync(p)) continue;
  const adds = JSON.parse(readFileSync(p, "utf8"));
  if (!Array.isArray(adds)) continue;
  for (const e of adds) {
    if (e?.imageId && tryAdd(e)) mergedAdds++;
  }
  console.log(`Merged shard ${i}: ${adds.length} candidates`);
}

const nextCoords = [...pool.values()].map(({ lat, lng }) => ({ lat, lng }));
const nextBaked = { world: {} };
for (const e of pool.values()) {
  nextBaked.world[locationKey(e.lat, e.lng)] = e.imageId;
}
writeFileSync(coordsPath, JSON.stringify(nextCoords, null, 2) + "\n");
writeFileSync(bakedPath, JSON.stringify(nextBaked, null, 2) + "\n");

console.log(
  `Done. pool=${nextCoords.length} (+${mergedAdds} from shards). Workers failed: ${failed.length}/${WORKERS}`,
);
if (failed.length) process.exitCode = 1;
