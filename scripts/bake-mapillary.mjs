/**
 * Bake Mapillary image ids into packages/shared/src/baked-ids.json
 * Usage: node scripts/bake-mapillary.mjs
 * Requires MAPILLARY_ACCESS_TOKENS (comma-separated) and/or
 * MAPILLARY_ACCESS_TOKEN (+ _2.._24) in env or .env — same contract as enrich.
 *
 * Filters: quality_score, daytime (approx local hour), prefers panoramas.
 * Picks randomly among good candidates near each curated coord.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const MIN_QUALITY_SCORE = 0.42;
const DAY_HOUR_START = 6;
const DAY_HOUR_END = 19;
const IMAGE_FIELDS = "id,quality_score,captured_at,is_pano,camera_type";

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

/** Same env contract as enrich-world-coords.mjs / apps/server mapillary.ts. */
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
  console.error(
    "Set MAPILLARY_ACCESS_TOKEN or MAPILLARY_ACCESS_TOKENS (comma-separated) in .env",
  );
  process.exit(1);
}
console.log(`Using ${tokens.length} Mapillary token(s), rotating`);

let tokenIndex = 0;
function nextToken() {
  const t = tokens[tokenIndex % tokens.length];
  tokenIndex++;
  return t;
}

const presetsPath = resolve(root, "packages/shared/dist/presets.js");
if (!existsSync(presetsPath)) {
  console.error("Build shared first: npm run build -w @map-guesser/shared");
  process.exit(1);
}

const { MAP_PRESET_COORDS } = await import(presetsPath);

function bboxAround(lat, lng, delta) {
  return `${lng - delta},${lat - delta},${lng + delta},${lat + delta}`;
}

function approximateLocalHour(capturedAtMs, lng) {
  const d = new Date(capturedAtMs);
  const utcHour = d.getUTCHours() + d.getUTCMinutes() / 60;
  return ((utcHour + lng / 15) % 24 + 24) % 24;
}

function isPlayable(meta, lng) {
  if (!meta?.id) return false;
  if (!meta.is_pano) return false;
  const cam = String(meta.camera_type ?? "").toLowerCase();
  if (cam && cam !== "equirectangular" && cam !== "spherical") return false;
  if (
    meta.quality_score != null &&
    Number.isFinite(meta.quality_score) &&
    meta.quality_score < MIN_QUALITY_SCORE
  ) {
    return false;
  }
  if (meta.captured_at != null) {
    const hour = approximateLocalHour(meta.captured_at, lng);
    if (hour < DAY_HOUR_START || hour >= DAY_HOUR_END) return false;
  }
  return true;
}

function scoreCandidate(meta) {
  let score = meta.quality_score ?? 0.5;
  if (meta.is_pano) score += 0.12;
  if (meta.camera_type === "equirectangular" || meta.camera_type === "spherical") {
    score += 0.08;
  }
  return score;
}

function pickPlayable(candidates, lng) {
  const playable = candidates.filter((c) => isPlayable(c, lng));
  if (!playable.length) return null;
  const weights = playable.map((c) => Math.max(0.05, scoreCandidate(c)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < playable.length; i++) {
    r -= weights[i];
    if (r <= 0) return playable[i].id;
  }
  return playable[playable.length - 1].id;
}

async function findId(lat, lng) {
  for (const delta of [0.0004, 0.0008, 0.0015, 0.003]) {
    // Always allow a few retries; nextToken() rotates when multiple tokens exist.
    for (let attempt = 0; attempt < 3; attempt++) {
      const url = new URL("https://graph.mapillary.com/images");
      url.searchParams.set("access_token", nextToken());
      url.searchParams.set("fields", IMAGE_FIELDS);
      url.searchParams.set("bbox", bboxAround(lat, lng, delta));
      url.searchParams.set("limit", "20");
      url.searchParams.set("is_pano", "true");
      const res = await fetch(url);
      if (res.status === 429 || res.status === 503) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        const body = await res.text().catch(() => "");
        console.warn(
          `\nToken auth failed (${res.status}); rotating. ${body.slice(0, 80)}`,
        );
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      if (!res.ok) break;
      const body = await res.json();
      const id = pickPlayable(body?.data ?? [], lng);
      if (id) return id;
      break; // no playable at this radius — widen bbox
    }
  }
  return null;
}

const dest = resolve(root, "packages/shared/src/baked-ids.json");
const existing = existsSync(dest)
  ? JSON.parse(readFileSync(dest, "utf8"))
  : { world: {} };

const out = {
  world: { ...(existing.world ?? {}) },
};
let ok = 0;
let miss = 0;
let skipped = 0;

const list = MAP_PRESET_COORDS.world;
console.log(`Baking world (${list.length}) with quality filters…`);
for (const loc of list) {
  const key = `${loc.lat.toFixed(4)},${loc.lng.toFixed(4)}`;
  if (out.world[key]) {
    skipped++;
    process.stdout.write("s");
    continue;
  }
  const id = await findId(loc.lat, loc.lng);
  if (id) {
    out.world[key] = id;
    ok++;
    process.stdout.write(".");
  } else {
    miss++;
    process.stdout.write("x");
  }
  await new Promise((r) => setTimeout(r, 80));
}
console.log("");

writeFileSync(dest, JSON.stringify(out, null, 2) + "\n");
console.log(
  `Wrote ${dest} (${Object.keys(out.world).length} ids; ${ok} new, ${skipped} kept, ${miss} miss)`,
);
