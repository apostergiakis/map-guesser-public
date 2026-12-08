/**
 * Build a bake-backed world pool: keep existing baked hits (with diversity
 * caps), then sample Mapillary panos from hubs until TARGET unique coords
 * (100% bake coverage).
 *
 * Without cell/region caps, re-runs are a no-op once the pool is full — dense
 * Mapillary cities (HCMC, Hanoi, Bangkok, Auckland, Tokyo, …) stay clustered.
 *
 * Usage:
 *   npm run enrich:mapillary
 *   TARGET_UNIQUE=8000 MAX_PER_CELL=4 npm run enrich:mapillary
 *
 * Env: TARGET_UNIQUE (default 8000), MAX_PER_CELL (default 4)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const MIN_QUALITY_SCORE = 0.4;
const DAY_HOUR_START = 5;
const DAY_HOUR_END = 20;
const IMAGE_FIELDS =
  "id,quality_score,captured_at,is_pano,camera_type,geometry";
const TARGET_UNIQUE = (() => {
  const raw = process.env.TARGET_UNIQUE;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 100 ? Math.floor(n) : 8000;
})();
/** ~0.5° cells — stops a single metro from eating dozens of slots. */
const MAX_PER_CELL = (() => {
  const raw = process.env.MAX_PER_CELL;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 2 ? Math.floor(n) : 4;
})();
const RATE_MS = 120;
/** Accepts per hub visit before moving on (raise for densify passes). */
const PER_HUB = (() => {
  const raw = process.env.PER_HUB;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
})();
/** Mapillary often needs 3–8s; under concurrency 8s aborts are common. */
const FETCH_TIMEOUT_MS = (() => {
  const raw = process.env.FETCH_TIMEOUT_MS;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 5000 ? Math.floor(n) : 30_000;
})();
const LIST_LIMIT = 1;

/** Soft share of TARGET per macro-region (must sum ≈ 1). */
const REGION_SOFT_SHARE = {
  europe: 0.14,
  mediterranean: 0.12,
  eastAsia: 0.11,
  seAsia: 0.07,
  southAsia: 0.08,
  centralAsia: 0.05,
  oceania: 0.07,
  northAmerica: 0.12,
  southAmerica: 0.1,
  africa: 0.1,
  middleEast: 0.04,
};

function geoCell(lat, lng) {
  return `${Math.round(lat * 2)},${Math.round(lng * 2)}`;
}

function macroRegion(lat, lng) {
  if (lat >= -35 && lat <= 37 && lng >= -18 && lng <= 52) {
    if (lat >= 12 && lng >= 26 && lng <= 60) return "middleEast";
    if (lat < 37) return "africa";
  }
  if (lat >= 12 && lat <= 42 && lng >= 26 && lng <= 60) return "middleEast";
  // Siberia / Urals / Far East — otherwise fall through to europe default
  if (lat >= 50 && lng > 60 && lng <= 100) return "centralAsia";
  if (lat >= 42 && lng > 100 && lng <= 170) return "eastAsia";
  if (lat >= 35 && lng >= -25 && lng <= 45) {
    // Split so DE/SE/FR-north don't crowd out Italy / Greece / Albania / Iberia
    if (lat < 46) return "mediterranean";
    return "europe";
  }
  if (lat >= 20 && lat <= 60 && lng > 45 && lng <= 90) return "centralAsia";
  if (lat >= -10 && lat <= 28 && lng > 92 && lng < 130) return "seAsia";
  if (lat >= 5 && lat <= 35 && lng >= 68 && lng <= 92) return "southAsia";
  if (lat >= 20 && lat <= 50 && lng >= 100 && lng <= 150) return "eastAsia";
  if (lat < 0 && lng > 110) return "oceania";
  if (lat < -10 && lng > 110 && lng < 180) return "oceania";
  if (lat >= -50 && lat <= -10 && lng >= 110 && lng <= 180) return "oceania";
  if (lng >= -170 && lng <= -50 && lat >= 14) return "northAmerica";
  if (lng >= -120 && lng <= -30 && lat < 14) return "southAmerica";
  if (lng >= -90 && lng <= -30 && lat < 15) return "southAmerica";
  if (lat >= -50 && lat <= 40 && lng >= -20 && lng <= 55) return "africa";
  return "europe";
}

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

/** Comma-separated MAPILLARY_ACCESS_TOKENS, or MAPILLARY_ACCESS_TOKEN(+ _2, _3…). */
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
console.log(`Using ${tokens.length} Mapillary token(s)`);
console.log(
  `Fetch timeout ${FETCH_TIMEOUT_MS}ms, concurrency capped (Mapillary is slow under load)`,
);
// Keep this low — high parallelism causes AbortSignal timeouts even with 11 tokens.
// Cap by token count so a single-token setup does not open 2–4 concurrent hubs.
// For speed, prefer ENRICH_SHARDS workers (see enrich-parallel.mjs), not high concurrency.
const CONCURRENCY = Math.min(
  4,
  Math.max(1, tokens.length),
  Math.max(1, Number(process.env.ENRICH_CONCURRENCY) || 3),
);

/** Split hub list across processes: ENRICH_SHARD=0 ENRICH_SHARDS=4 */
const SHARD_COUNT = (() => {
  const n = Number(process.env.ENRICH_SHARDS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
})();
const SHARD_INDEX = (() => {
  const n = Number(process.env.ENRICH_SHARD);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
})();
const isSharded = SHARD_COUNT > 1;
if (isSharded && SHARD_INDEX >= SHARD_COUNT) {
  console.error(`ENRICH_SHARD=${SHARD_INDEX} >= ENRICH_SHARDS=${SHARD_COUNT}`);
  process.exit(1);
}
if (isSharded) {
  console.log(`Shard ${SHARD_INDEX + 1}/${SHARD_COUNT} (hub striping)`);
}

let tokenIndex = 0;
function nextToken() {
  const t = tokens[tokenIndex % tokens.length];
  tokenIndex++;
  return t;
}
function peekToken() {
  return tokens[tokenIndex % tokens.length];
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function locationKey(lat, lng) {
  return `${round4(lat).toFixed(4)},${round4(lng).toFixed(4)}`;
}

function bboxAround(lat, lng, delta) {
  const west = Number((lng - delta).toFixed(5));
  const south = Number((lat - delta).toFixed(5));
  const east = Number((lng + delta).toFixed(5));
  const north = Number((lat + delta).toFixed(5));
  return `${west},${south},${east},${north}`;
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
  if (
    meta.camera_type === "equirectangular" ||
    meta.camera_type === "spherical"
  ) {
    score += 0.08;
  }
  return score;
}

function coordsOf(meta) {
  const g = meta.computed_geometry ?? meta.geometry;
  const c = g?.coordinates;
  if (!Array.isArray(c) || c.length < 2) return null;
  const lng = Number(c[0]);
  const lat = Number(c[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat: round4(lat), lng: round4(lng) };
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function fetchImages(bbox, limit = LIST_LIMIT) {
  let sawTimeout = false;
  let timeoutLogs = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = peekToken();
    try {
      const url = new URL("https://graph.mapillary.com/images");
      url.searchParams.set("access_token", token);
      url.searchParams.set("fields", IMAGE_FIELDS);
      url.searchParams.set("bbox", bbox);
      url.searchParams.set("limit", String(limit));
      url.searchParams.set("is_pano", "true");
      const res = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status === 429 || res.status === 503) {
        nextToken();
        await sleep(1500 * (attempt + 1));
        continue;
      }
      if (res.status === 500) {
        // Dense tiles often return "reduce the amount of data" — caller should shrink bbox.
        const errText = await res.text().catch(() => "");
        if (/reduce the amount of data/i.test(errText)) return { kind: "dense" };
        nextToken();
        await sleep(800 * (attempt + 1));
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        const body = await res.text();
        console.warn(
          `Token auth failed (${res.status}); rotating. ${body.slice(0, 80)}`,
        );
        nextToken();
        await sleep(400);
        continue;
      }
      if (!res.ok) {
        if (attempt === 0) {
          const errText = await res.text().catch(() => "");
          console.warn(`\nMapillary HTTP ${res.status} ${errText.slice(0, 120)}`);
        }
        await sleep(400);
        continue;
      }
      const body = await res.json();
      nextToken();
      return {
        kind: "ok",
        data: Array.isArray(body?.data) ? body.data : [],
      };
    } catch (e) {
      if (e instanceof Error && /Mapillary auth failed/.test(e.message)) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      if (/aborted|timeout/i.test(msg)) {
        sawTimeout = true;
        timeoutLogs++;
        // Don't spam — one line per fetchImages call max.
        if (timeoutLogs === 1) {
          console.warn(
            `Mapillary timeout (retry ${attempt + 1}/4, ${FETCH_TIMEOUT_MS}ms budget)`,
          );
        }
        nextToken();
        await sleep(800 * (attempt + 1));
        continue;
      }
      if (attempt === 0) {
        console.warn(`Mapillary request failed: ${msg.slice(0, 80)}`);
      }
      nextToken();
      await sleep(500 * (attempt + 1));
    }
  }
  return sawTimeout ? { kind: "timeout" } : { kind: "ok", data: [] };
}

/**
 * @returns {Promise<{ playable: any[], uncertain: boolean }>}
 * uncertain=true means timeouts/errors — do NOT treat as proven-empty coverage.
 */
async function fetchPlayableNear(lat, lng) {
  let uncertain = false;
  // Start tiny — dense metros 500 if the bbox asks for too much coverage.
  for (const delta of [0.0004, 0.0008, 0.0015, 0.003, 0.006]) {
    const result = await fetchImages(bboxAround(lat, lng, delta), LIST_LIMIT);
    // Dense 500s mean coverage likely exists but the bbox is too wide — not empty.
    if (result.kind === "dense" || result.kind === "timeout") {
      uncertain = true;
      continue;
    }
    if (!result.data.length) continue;
    const playable = result.data
      .filter((c) => isPlayable(c, lng))
      .sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
    if (playable.length) return { playable, uncertain: false };
  }
  return { playable: [], uncertain };
}

async function sampleHub(lat, lng, want, tryAdd) {
  let added = 0;
  // Fail fast only on *proven empty*. Timeouts must not skip the hub — that
  // was stalling the pool (hubs advance, pool stuck) under Mapillary lag.
  const probe = await fetchPlayableNear(lat, lng);
  if (!probe.playable.length && !probe.uncertain) {
    await sleep(RATE_MS);
    return 0;
  }
  for (const meta of probe.playable) {
    if (added >= want) break;
    const pos = coordsOf(meta);
    if (!pos) continue;
    if (tryAdd({ ...pos, imageId: String(meta.id) })) added++;
  }
  if (added >= want) return added;

  // Expand neighborhood tiles when center hit OR when probe timed out.
  const cell = 0.006;
  const tiles = [];
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      if (i === 0 && j === 0) continue;
      tiles.push([lat + i * cell, lng + j * cell]);
    }
  }
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  // On timeout uncertainty, only probe a few tiles — not all 24.
  const tileBudget = probe.uncertain && !probe.playable.length ? 6 : tiles.length;
  for (const [tLat, tLng] of tiles.slice(0, tileBudget)) {
    if (added >= want) break;
    const near = await fetchPlayableNear(tLat, tLng);
    for (const meta of near.playable) {
      if (added >= want) break;
      const pos = coordsOf(meta);
      if (!pos) continue;
      if (tryAdd({ ...pos, imageId: String(meta.id) })) added++;
    }
    await sleep(RATE_MS);
  }
  return added;
}

async function mapPool(items, concurrency, worker) {
  let i = 0;
  async function run() {
    while (i < items.length) {
      const idx = i++;
      await worker(items[idx], idx);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => run()),
  );
}

/** Neighborhood offsets around each metro (degrees). */
function expandHubs(centers) {
  // One ring only — denser 3-offset expansion made enrich too slow under Mapillary caps.
  const offsets = [
    [0, 0],
    [0.05, -0.04],
  ];
  const out = [];
  for (const [lat, lng] of centers) {
    for (const [dLat, dLng] of offsets) {
      out.push([lat + dLat, lng + dLng]);
    }
  }
  return out;
}

const METROS = [
  // Europe — capitals + secondary
  [48.8566, 2.3522], [51.5074, -0.1278], [52.3676, 4.9041], [52.52, 13.405],
  [41.3851, 2.1734], [40.4168, -3.7038], [41.9028, 12.4964], [45.4642, 9.19],
  [48.2082, 16.3738], [50.0755, 14.4378], [47.4979, 19.0402], [52.2297, 21.0122],
  [59.3293, 18.0686], [55.6761, 12.5683], [59.9139, 10.7522], [60.1699, 24.9384],
  [53.3498, -6.2603], [55.9533, -3.1883], [53.4808, -2.2426], [38.7223, -9.1393],
  [41.1579, -8.6291], [37.9838, 23.7275], [41.0082, 28.9784], [47.3769, 8.5417],
  [46.2044, 6.1432], [50.8503, 4.3517], [50.1109, 8.6821], [53.5511, 9.9937],
  [45.764, 4.8357], [43.2965, 5.3698], [44.4949, 11.3426], [39.4699, -0.3763],
  [54.6872, 25.2797], [56.9496, 24.1052], [59.437, 24.7536], [57.7089, 11.9746],
  [44.4268, 26.1025], [42.6977, 23.3219], [45.815, 15.9819], [55.7558, 37.6173],
  [59.9343, 30.3351], [50.4501, 30.5234], [64.1466, -21.9426], [35.8997, 14.5146],
  [51.4545, -2.5879], [53.8008, -1.5491], [52.4862, -1.8904], [54.9783, -1.6178],
  [55.8642, -4.2518], [53.4084, -2.9916], [50.8198, -1.088], [51.752, -1.2577],
  [48.1351, 11.582], [51.0504, 13.7373], [50.9375, 6.9603], [51.2277, 6.7735],
  [48.7758, 9.1829], [49.4521, 11.0767], [53.0793, 8.8017], [54.3233, 10.1228],
  [43.6047, 1.4442], [44.8378, -0.5792], [47.2184, -1.5536], [45.1885, 5.7245],
  [43.7102, 7.262], [48.5734, 7.7521], [47.9029, 1.9093], [49.4432, 1.0993],
  [41.6488, -0.8891], [37.3891, -5.9845], [36.7213, -4.4214], [37.1773, -3.5986],
  [43.263, -2.935], [42.8759, -8.5457], [39.5696, 2.6502], [28.4636, -16.2518],
  // Italy — north + center + south + islands (beyond Rome/Milan)
  [41.9028, 12.4964], // Rome
  [45.4642, 9.19], // Milan
  [40.8518, 14.2681], // Naples
  [45.0703, 7.6869], // Turin
  [43.7696, 11.2558], // Florence
  [44.4949, 11.3426], // Bologna
  [45.4408, 12.3155], // Venice
  [44.4056, 8.9463], // Genoa
  [41.1171, 16.8719], // Bari
  [38.1157, 13.3615], // Palermo
  [37.5079, 15.083], // Catania
  [39.2238, 9.1217], // Cagliari
  [45.4384, 10.9916], // Verona
  [45.4064, 11.8768], // Padua
  [43.7228, 10.4017], // Pisa
  [43.1107, 12.3908], // Perugia
  [42.3505, 13.3995], // L'Aquila
  [38.1938, 15.554], // Messina
  [40.6824, 14.7681], // Salerno
  [41.4622, 12.655], // Latina
  [42.9638, 13.8724], // Ascoli Piceno / Marche
  [44.6471, 10.9252], // Modena
  [44.8015, 10.3279], // Parma
  [45.6495, 13.7768], // Trieste
  [46.0669, 11.1211], // Trento
  [46.4983, 11.3548], // Bolzano
  [40.6401, 17.942], // Brindisi
  [40.3515, 18.175], // Lecce
  [39.3042, 16.251], // Cosenza
  [38.9098, 16.5877], // Catanzaro
  [40.922, 14.7908], // Avellino
  [41.5622, 14.6674], // Campobasso
  [42.463, 14.214], // Pescara
  [43.6158, 13.5189], // Ancona
  [42.4194, 12.1077], // Viterbo
  [41.725, 12.737], // Frascati / Castelli
  [40.8518, 14.2681], // Naples alt
  // Greece — beyond Athens
  [37.9838, 23.7275], // Athens
  [40.6401, 22.9444], // Thessaloniki
  [38.2466, 21.7346], // Patras
  [39.665, 20.8537], // Ioannina
  [39.3666, 22.9508], // Volos
  [35.3387, 25.1442], // Heraklion
  [35.5138, 24.018], // Chania
  [36.4349, 28.2176], // Rhodes
  [39.6243, 19.9217], // Corfu
  [37.4415, 25.3667], // Mykonos town
  [36.3932, 25.4615], // Santorini (Fira)
  [36.8915, 27.2877], // Kos
  [38.4225, 26.1425], // Chios
  [39.1107, 26.557], // Mytilene (Lesbos)
  [37.0755, 22.4297], // Sparta / Laconia
  [37.508, 22.373], // Tripoli Arcadia
  [35.308, 25.081], // Heraklion alt
  [36.7213, 23.051], // Neapoli / Evia south-ish
  [41.122, 24.887], // Kavala
  [41.090, 23.55], // Serres
  [40.3, 21.78], // Kozani
  [38.9, 22.43], // Lamia
  [37.943, 23.646], // Piraeus
  [37.5079, 22.373], // Tripoli
  [36.3956, 25.459], // Oia
  // Albania + W. Balkans
  [41.3275, 19.8187], // Tirana
  [41.3231, 19.4414], // Durrës
  [40.4661, 19.4914], // Vlorë
  [42.0683, 19.5126], // Shkodër
  [40.7058, 19.9522], // Fier
  [40.6186, 20.7808], // Korçë
  [40.942, 19.699], // Lushnje
  [40.075, 20.14], // Gjirokastër
  [41.783, 19.646], // Lezhë
  [41.507, 19.794], // Kruje
  [42.4304, 19.2594], // Podgorica
  [42.441, 19.262], // Podgorica alt
  [43.8563, 18.4131], // Sarajevo
  [44.7866, 20.4489], // Belgrade
  [45.2671, 19.8335], // Novi Sad
  [43.5081, 16.4402], // Split
  [45.815, 15.9819], // Zagreb
  [42.6507, 18.0944], // Dubrovnik
  [44.1194, 15.2314], // Zadar
  [45.3271, 14.4422], // Rijeka
  [46.0569, 14.5058], // Ljubljana
  [46.5547, 15.6459], // Maribor
  [41.9981, 21.4254], // Skopje
  [41.1231, 20.8016], // Ohrid
  [42.6629, 21.1655], // Pristina
  [42.6977, 23.3219], // Sofia
  [43.2141, 27.9147], // Varna
  [42.1354, 24.7453], // Plovdiv
  [43.0757, 25.6172], // Veliko Tarnovo
  [44.4268, 26.1025], // Bucharest
  [45.6499, 25.6063], // Brașov
  [46.7712, 23.6236], // Cluj
  [47.1585, 27.6014], // Iași
  [45.7489, 21.2087], // Timișoara
  [44.1598, 28.6348], // Constanța
  [47.4979, 19.0402], // Budapest
  [46.253, 20.1414], // Szeged
  [47.5316, 21.6273], // Debrecen
  [47.902, 19.04], // Vác / north Pest
  [48.1486, 17.1077], // Bratislava
  [48.944, 20.568], // Košice area
  [48.2082, 16.3738], // Vienna
  [47.0707, 15.4395], // Graz
  [47.8095, 13.055], // Salzburg
  [46.624, 14.305], // Klagenfurt
  // Iberia secondary
  [40.4168, -3.7038], [41.3851, 2.1734], [39.4699, -0.3763],
  [37.3891, -5.9845], [36.7213, -4.4214], [37.1773, -3.5986],
  [43.263, -2.935], [42.8759, -8.5457], [39.5696, 2.6502],
  [28.4636, -16.2518], [28.1235, -15.4363], [38.7223, -9.1393],
  [41.1579, -8.6291], [40.2111, -8.4291], [37.0194, -7.9304],
  [41.6488, -0.8891], [42.2406, -8.7207], [43.3619, -5.8494],
  [37.9922, -1.1307], [39.8628, -4.0273], [42.8782, -8.5448],
  [36.1408, -5.3536], // Gibraltar / Algeciras area
  [38.3452, -0.481], // Alicante
  [37.9922, -1.1307], // Murcia
  [41.65, -0.88], // Zaragoza
  // N / C Europe secondary (existing majors kept lighter via soft caps)
  [51.4545, -2.5879], [53.8008, -1.5491], [52.4862, -1.8904], [54.9783, -1.6178],
  [55.8642, -4.2518], [53.4084, -2.9916], [50.8198, -1.088], [51.752, -1.2577],
  [48.1351, 11.582], [51.0504, 13.7373], [50.9375, 6.9603], [51.2277, 6.7735],
  [48.7758, 9.1829], [49.4521, 11.0767], [53.0793, 8.8017], [54.3233, 10.1228],
  [43.6047, 1.4442], [44.8378, -0.5792], [47.2184, -1.5536], [45.1885, 5.7245],
  [43.7102, 7.262], [48.5734, 7.7521], [47.9029, 1.9093], [49.4432, 1.0993],
  [45.0703, 7.6869], [40.8518, 14.2681], [43.7696, 11.2558], [38.1157, 13.3615],
  [45.4408, 12.3155], [44.4949, 11.3426], [37.5079, 15.083], [41.1171, 16.8719],
  [51.1079, 17.0385], [50.0647, 19.945], [54.352, 18.6466], [53.4285, 14.5528],
  [51.7592, 19.456], [50.2613, 19.0238], [53.0138, 18.5984], [53.1325, 23.1688],
  [49.1951, 16.6068], [49.8209, 18.2625], [50.2104, 15.8252], [48.1486, 17.1077],
  [46.0569, 14.5058], [45.815, 15.9819], [43.5081, 16.4402], [45.3271, 14.4422],
  [44.7866, 20.4489], [45.2671, 19.8335], [43.8563, 18.4131], [42.4304, 19.2594],
  [41.3275, 19.8187], [41.9981, 21.4254], [42.6977, 23.3219], [43.2141, 27.9147],
  [46.7712, 23.6236], [47.1585, 27.6014], [45.6499, 25.6063], [44.1598, 28.6348],
  [46.4825, 30.7233], [49.8397, 24.0297], [48.9226, 24.7111], [49.9935, 36.2304],
  [46.948, 7.4474], [47.5596, 7.5886], [46.5197, 6.6323], [47.3769, 8.5417],
  [60.4518, 22.2666], [61.4978, 23.761], [62.2415, 25.747], [65.0121, 25.4651],
  [63.4305, 10.3951], [58.97, 5.7331], [60.3913, 5.3221], [69.6492, 18.9553],
  [57.7089, 11.9746], [55.605, 13.0038], [63.8258, 20.263], [56.1612, 15.5869],
  [56.1629, 10.2039], [55.4038, 10.4024], [57.0488, 9.9217], [54.6872, 25.2797],
  // East Asia
  [35.6762, 139.6503], [34.6937, 135.5023], [35.1815, 136.9066], [33.5904, 130.4017],
  [43.0618, 141.3545], [37.5665, 126.978], [35.1796, 129.0756], [25.033, 121.5654],
  [22.3193, 114.1694], [31.2304, 121.4737], [39.9042, 116.4074], [23.1291, 113.2644],
  [30.2741, 120.1551], [30.5728, 104.0668], [34.3416, 108.9398], [36.0671, 120.3826],
  [35.4437, 139.638], [34.3853, 132.4553], [38.2682, 140.8694], [26.2124, 127.6809],
  [35.0116, 135.7681], [43.0642, 141.3469], [36.6512, 117.1201], [31.2989, 120.5853],
  [29.563, 106.5516], [34.7466, 113.6253], [22.5431, 114.0579], [24.4798, 118.0819],
  [36.3504, 127.3845], [35.8714, 128.6014], [37.4563, 126.7052], [35.1595, 126.8526],
  [22.6273, 120.3014], [24.1477, 120.6736], [23.6978, 120.9605], [25.0375, 121.5645],
  // SE Asia
  [1.3521, 103.8198], [13.7563, 100.5018], [-6.2088, 106.8456], [3.139, 101.6869],
  [14.5995, 120.9842], [10.8231, 106.6297], [21.0285, 105.8542], [16.0544, 108.2022],
  [10.3157, 123.8854], [11.5564, 104.9282], [7.8804, 98.3923], [-7.7956, 110.3695],
  [5.4141, 100.3288], [1.4927, 103.7414], [4.9031, 114.9398], [21.0278, 105.8342],
  [12.2388, 109.1967], [10.0452, 105.7469], [16.4637, 107.5909], [-0.7893, 113.9213],
  [-7.2575, 112.7521], [-6.9175, 107.6191], [3.5952, 98.6722], [-8.6705, 115.2126],
  [7.1907, 125.4553], [10.7202, 122.5621], [8.4542, 124.6319], [6.1164, 125.1716],
  [18.7883, 98.9853], [12.9236, 100.8825], [16.4419, 102.836], [7.0061, 100.495],
  // South / Central Asia
  [19.076, 72.8777], [28.6139, 77.209], [12.9716, 77.5946], [13.0827, 80.2707],
  [22.5726, 88.3639], [17.385, 78.4867], [18.5204, 73.8567], [26.9124, 75.7873],
  [23.0225, 72.5714], [27.1751, 78.0421], [6.9271, 79.8612], [27.7172, 85.324],
  [23.8103, 90.4125], [33.6844, 73.0479], [24.8607, 67.0011], [41.2995, 69.2401],
  [43.222, 76.8512], [51.1694, 71.4491], [40.1776, 44.5126], [41.7151, 44.8271],
  [26.8467, 80.9462], [21.1458, 79.0882], [25.5941, 85.1376], [22.7196, 75.8577],
  [30.7333, 76.7794], [26.4499, 74.6399], [15.2993, 74.124], [9.9312, 76.2673],
  [11.0168, 76.9558], [8.5241, 76.9366], [17.6868, 83.2185], [26.1445, 91.7362],
  [31.5204, 74.3587], [34.0151, 71.5249], [25.396, 68.3578], [30.1575, 71.5249],
  [42.8746, 74.5698], [39.6542, 66.9597], [37.9601, 58.3261], [38.5598, 68.787],
  // Russia — European Russia, Urals, Siberia, Far East (Mapillary coverage varies)
  [55.7558, 37.6173], // Moscow
  [59.9343, 30.3351], // St Petersburg
  [56.8389, 60.6057], // Yekaterinburg
  [55.0084, 82.9357], // Novosibirsk
  [55.7961, 49.1064], // Kazan
  [53.2001, 50.15], // Samara
  [54.7388, 55.9721], // Ufa
  [51.672, 39.1843], // Voronezh
  [56.2965, 43.9361], // Nizhny Novgorod
  [47.2357, 39.7015], // Rostov-on-Don
  [45.0355, 38.9753], // Krasnodar
  [43.6028, 39.7342], // Sochi
  [54.9893, 73.3686], // Omsk
  [56.0153, 92.8932], // Krasnoyarsk
  [52.287, 104.305], // Irkutsk
  [52.03, 113.5], // Chita
  [43.1332, 131.9113], // Vladivostok
  [48.4827, 135.0838], // Khabarovsk
  [53.037, 158.655], // Petropavlovsk-Kamchatsky
  [64.5401, 40.5433], // Arkhangelsk
  [68.9585, 33.0827], // Murmansk
  [61.6688, 50.8364], // Syktyvkar
  [57.1522, 65.5272], // Tyumen
  [61.2584, 73.3962], // Surgut
  [61.0042, 69.0019], // Khanty-Mansiysk
  [58.0105, 56.2502], // Perm
  [53.5303, 49.3461], // Tolyatti
  [54.3142, 48.4031], // Ulyanovsk
  [51.5331, 46.0343], // Saratov
  [48.708, 44.5133], // Volgograd
  [44.9521, 34.1024], // Simferopol
  [46.3479, 48.0333], // Astrakhan
  [54.7903, 32.0287], // Smolensk
  [57.6261, 39.8845], // Yaroslavl
  [56.8587, 35.9176], // Tver
  [54.6292, 39.7363], // Ryazan
  [52.6031, 39.5708], // Lipetsk
  [51.7304, 36.1926], // Kursk
  [53.1959, 45.0183], // Penza
  [54.2038, 37.6173], // Tula (approx)
  [43.0245, 44.6819], // Vladikavkaz
  [42.9849, 47.5047], // Makhachkala
  [43.0246, 44.6811], // Vladikavkaz alt
  [61.524, 105.3188], // rough East Siberia centroid (probe)
  // Wider East / North Asia secondary
  [43.7905, 87.6086], // Urumqi
  [29.652, 91.1721], // Lhasa
  [36.0611, 103.8343], // Lanzhou
  [38.4872, 106.2309], // Yinchuan
  [40.8426, 111.7492], // Hohhot
  [45.8038, 126.5349], // Harbin
  [43.8171, 125.3235], // Changchun
  [41.8057, 123.4315], // Shenyang
  [38.914, 121.6147], // Dalian
  [37.8706, 112.5489], // Taiyuan
  [34.2658, 108.954], // Xi'an alt
  [30.5728, 114.3055], // Wuhan
  [28.2282, 112.9388], // Changsha
  [26.0745, 119.2965], // Fuzhou
  [24.4798, 118.0819], // Xiamen
  [22.817, 108.3669], // Nanning
  [25.0389, 102.7183], // Kunming
  [26.647, 106.6302], // Guiyang
  [29.563, 106.5516], // Chongqing
  [31.2304, 121.4737], // Shanghai
  [39.9042, 116.4074], // Beijing
  [23.1291, 113.2644], // Guangzhou
  [22.5431, 114.0579], // Shenzhen
  [30.2741, 120.1551], // Hangzhou
  [32.0603, 118.7969], // Nanjing
  [36.6512, 117.1201], // Jinan
  [36.0671, 120.3826], // Qingdao
  [34.7466, 113.6253], // Zhengzhou
  [31.2989, 120.5853], // Suzhou
  [31.8206, 117.2272], // Hefei
  [28.682, 115.8579], // Nanchang
  [47.8864, 106.9057], // Ulaanbaatar
  [37.5665, 126.978], // Seoul
  [35.1796, 129.0756], // Busan
  [35.8714, 128.6014], // Daegu
  [33.4996, 126.5312], // Jeju
  [35.0116, 135.7681], // Kyoto
  [43.0618, 141.3545], // Sapporo
  [38.2682, 140.8694], // Sendai
  [34.3853, 132.4553], // Hiroshima
  [26.2124, 127.6809], // Naha
  [33.5904, 130.4017], // Fukuoka
  [35.4437, 139.638], // Yokohama
  [34.6937, 135.5023], // Osaka
  [35.1815, 136.9066], // Nagoya
  // Wider South / SE Asia secondary
  [21.1702, 72.8311], // Surat
  [23.2599, 77.4126], // Bhopal
  [26.9124, 75.7873], // Jaipur
  [22.3072, 73.1812], // Vadodara
  [19.9975, 73.7898], // Nashik
  [21.1458, 79.0882], // Nagpur
  [25.3176, 82.9739], // Varanasi
  [26.8467, 80.9462], // Lucknow
  [28.7041, 77.1025], // Delhi NCR
  [12.9716, 77.5946], // Bangalore
  [17.385, 78.4867], // Hyderabad
  [13.0827, 80.2707], // Chennai
  [22.5726, 88.3639], // Kolkata
  [18.5204, 73.8567], // Pune
  [23.0225, 72.5714], // Ahmedabad
  [15.3173, 75.7139], // Hubli
  [9.9312, 76.2673], // Kochi
  [11.0168, 76.9558], // Coimbatore
  [8.5241, 76.9366], // Thiruvananthapuram
  [26.1445, 91.7362], // Guwahati
  [27.7172, 85.324], // Kathmandu
  [23.8103, 90.4125], // Dhaka
  [22.3569, 91.7832], // Chittagong
  [6.9271, 79.8612], // Colombo
  [7.8731, 80.7718], // Kandy
  [16.8661, 96.1951], // Yangon
  [21.9162, 95.956], // Mandalay
  [17.9757, 102.6331], // Vientiane
  [11.5564, 104.9282], // Phnom Penh
  [13.7563, 100.5018], // Bangkok
  [18.7883, 98.9853], // Chiang Mai
  [7.8804, 98.3923], // Phuket
  [10.8231, 106.6297], // HCMC
  [21.0285, 105.8542], // Hanoi
  [16.0544, 108.2022], // Da Nang
  [14.5995, 120.9842], // Manila
  [10.3157, 123.8854], // Cebu
  [7.1907, 125.4553], // Davao
  [3.139, 101.6869], // KL
  [5.4141, 100.3288], // Penang
  [1.4927, 103.7414], // Johor Bahru
  [-6.2088, 106.8456], // Jakarta
  [-7.7956, 110.3695], // Yogyakarta
  [-7.2575, 112.7521], // Surabaya
  [-8.6705, 115.2126], // Denpasar
  [1.3521, 103.8198], // Singapore
  // Oceania — AU/NZ majors + NZ secondary + Pacific hubs with coverage
  [-33.8688, 151.2093], [-37.8136, 144.9631], [-36.8485, 174.7633], [-27.4698, 153.0251],
  [-31.9505, 115.8605], [-41.2865, 174.7762], [-43.5321, 172.6362], [-34.9285, 138.6007],
  [-12.4634, 130.8456], [-45.8788, 170.5028],
  [-37.787, 175.2793], // Hamilton
  [-37.6878, 176.1651], // Tauranga
  [-40.3523, 175.6082], // Palmerston North
  [-45.0312, 168.6627], // Queenstown
  [-46.4132, 168.3538], // Invercargill
  [-39.4928, 176.912], // Napier
  [-39.0556, 174.0752], // New Plymouth
  [-41.2706, 173.284], // Nelson
  [-38.1368, 176.2497], // Rotorua
  [-37.9534, 176.9908], // Whakatane
  [-35.7251, 174.3237], // Whangarei
  [-40.9006, 174.886], // Paraparaumu / Kapiti
  [-42.8821, 147.3272], // Hobart
  [-19.259, 146.8169], // Townsville
  [-16.9186, 145.7781], // Cairns
  [-32.9283, 151.7817], // Newcastle
  [-34.4278, 150.8931], // Wollongong
  [-33.2835, 149.1013], // Orange NSW
  [-35.2809, 149.13], // Canberra
  [-23.698, 133.8807], // Alice Springs
  [-12.3714, 130.874], // Darwin alternate
  [-36.7886, 174.442], // Helensville / NW Auckland fringe
  [-37.2, 174.9], // Pukekohe
  [-18.1416, 178.4419], // Suva
  [-17.7134, 178.065], // Nadi
  // North America — majors + mid-size
  [40.758, -73.9855], [34.0522, -118.2437], [37.7749, -122.4194], [47.6062, -122.3321],
  [41.8781, -87.6298], [42.3601, -71.0589], [38.9072, -77.0369], [25.7617, -80.1918],
  [29.7604, -95.3698], [32.7767, -96.797], [30.2672, -97.7431], [39.7392, -104.9903],
  [36.1699, -115.1398], [45.5152, -122.6784], [33.4484, -112.074], [39.9526, -75.1652],
  [43.6532, -79.3832], [45.5017, -73.5673], [49.2827, -123.1207], [51.0447, -114.0719],
  [19.4326, -99.1332], [20.6597, -103.3496], [21.1619, -86.8515], [32.5149, -117.0382],
  [35.2271, -80.8431], [39.1031, -84.512], [44.9778, -93.265], [29.9511, -90.0715],
  [36.1627, -86.7816], [35.1495, -90.049], [38.2527, -85.7585], [39.7684, -86.1581],
  [41.2565, -95.9345], [38.627, -90.1994], [42.3314, -83.0458], [41.4993, -81.6944],
  [33.749, -84.388], [32.7555, -97.3308], [35.4676, -97.5164], [36.0726, -79.792],
  [37.3382, -121.8863], [32.7157, -117.1611], [33.8358, -117.9143], [34.0195, -118.4912],
  [47.2529, -122.4443], [45.6769, -111.0429], [43.615, -116.2023], [40.7608, -111.891],
  [53.5461, -113.4938], [45.4215, -75.6972], [46.8139, -71.208], [44.6488, -63.5752],
  [49.8951, -97.1384], [52.1332, -106.670], [42.9849, -81.2453], [43.4516, -80.4925],
  [21.3069, -157.8583], [61.2181, -149.9003], [64.8378, -147.7164], [18.4655, -66.1057],
  [20.9674, -89.5926], [25.6866, -100.3161], [32.5149, -117.0382], [19.0414, -98.2063],
  // South America
  [-23.5505, -46.6333], [-22.9068, -43.1729], [-34.6037, -58.3816], [-33.4489, -70.6693],
  [4.711, -74.0721], [-12.0464, -77.0428], [-15.7942, -47.8822], [-25.2637, -57.5759],
  [-34.9011, -56.1645], [-0.1807, -78.4678], [10.4806, -66.9036], [-16.5, -68.15],
  [-8.1116, -79.0288], [-3.7319, -38.5267], [-30.0346, -51.2177], [-32.9442, -60.6505],
  [-12.9714, -38.5014], [-8.0476, -34.877], [-1.4558, -48.4902], [-19.9167, -43.9345],
  [-25.4284, -49.2733], [-27.595, -48.548], [-3.119, -60.0217], [-22.9068, -47.0616],
  [-31.4201, -64.1888], [-32.8895, -68.8458], [-38.7183, -62.2663], [-26.8241, -65.2226],
  [-33.0472, -71.6127], [-36.8201, -73.0444], [-29.9027, -71.2519], [-41.4693, -72.9424],
  [-16.409, -71.5375], [-13.5319, -71.9675], [6.2442, -75.5812], [3.4516, -76.532],
  [10.391, -75.4794], [-17.7833, -63.1821], [-17.3895, -66.1568], [4.8604, -52.3125],
  // Africa
  [-33.9249, 18.4241], [-26.2041, 28.0473], [-1.2921, 36.8219], [30.0444, 31.2357],
  [6.5244, 3.3792], [5.6037, -0.187], [14.7167, -17.4677], [33.5731, -7.5898],
  [-1.9441, 30.0619], [-6.7924, 39.2083], [-4.4419, 15.2663], [9.032, 38.7469],
  [15.5007, 32.5599], [-25.9692, 32.5739], [-22.5594, 17.0832], [36.8065, 10.1815],
  [32.8872, 13.1913], [-15.3875, 28.3228], [0.3476, 32.5825], [-18.8792, 47.5079],
  [12.6392, -8.0029], [5.36, -4.0083], [-29.8587, 31.0218], [11.8251, 42.5903],
  [-25.7479, 28.2293], [-33.9608, 25.6022], [-29.0852, 26.1596], [-26.6709, 27.837],
  [6.5244, 3.3792], [9.0765, 7.3986], [12.0022, 8.5919], [4.8156, 7.0498],
  [-4.4419, 15.2663], [-1.6785, 29.2228], [0.3476, 32.5825], [-3.3869, 36.683],
  [11.8251, 42.5903], [15.5007, 32.5599], [13.4549, 2.1098], [12.3657, -1.5339],
  [14.7167, -17.4677], [12.6392, -8.0029], [5.6037, -0.187], [6.3703, 2.3912],
  [33.9716, -6.8498], [34.0209, -6.8416], [36.7538, 3.0588], [36.8065, 10.1815],
  [31.2001, 29.9187], [30.0131, 31.2089], [-20.1609, 57.5012], [-4.6167, 55.45],
  // Middle East
  [25.2048, 55.2708], [24.7136, 46.6753], [32.0853, 34.7818], [31.7683, 35.2137],
  [33.3152, 44.3661], [29.3759, 47.9774], [26.2235, 50.5876], [23.5859, 58.4059],
  [33.5138, 36.2765], [41.0082, 28.9784], [35.6892, 51.389], [36.2605, 59.6168],
  [24.4539, 54.3773], [25.2854, 51.531], [21.4858, 39.1925], [26.4207, 50.0888],
  [29.3117, 47.4818], [32.5569, 35.8469], [31.9539, 35.9106], [36.1911, 44.0092],
];

function regionCounts(entries) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const e of entries) {
    const r = macroRegion(e.lat, e.lng);
    counts[r] = (counts[r] ?? 0) + 1;
  }
  return counts;
}

function regionCap(region) {
  const share = REGION_SOFT_SHARE[region] ?? 0.05;
  return Math.max(20, Math.floor(TARGET_UNIQUE * share));
}

function regionDeficit(region, counts) {
  return regionCap(region) - (counts[region] ?? 0);
}

function shuffleCopy(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const HUBS_ALL = expandHubs(METROS);
const HUBS = isSharded
  ? HUBS_ALL.filter((_, i) => i % SHARD_COUNT === SHARD_INDEX)
  : HUBS_ALL;

const coordsPath = resolve(root, "packages/shared/src/world-coords.json");
const bakedPath = resolve(root, "packages/shared/src/baked-ids.json");
const shardDir = resolve(root, "packages/shared/src/.enrich-shards");
const shardAddsPath = resolve(shardDir, `adds-${SHARD_INDEX}.json`);

const coords = JSON.parse(readFileSync(coordsPath, "utf8"));
const bakedRaw = JSON.parse(readFileSync(bakedPath, "utf8"));
const bakedWorld = {
  ...(bakedRaw.world ?? {}),
};

/** @type {Map<string, { lat: number, lng: number, imageId: string }>} */
const pool = new Map();
const seenKeys = new Set();
/** @type {Map<string, number>} */
const cellCounts = new Map();
/** @type {Record<string, number>} */
const regionTally = {};

function tryAdd(entry, { enforceRegion = true } = {}) {
  if (pool.size >= TARGET_UNIQUE) return false;
  const key = locationKey(entry.lat, entry.lng);
  if (seenKeys.has(key)) return false;
  const cell = geoCell(entry.lat, entry.lng);
  if ((cellCounts.get(cell) ?? 0) >= MAX_PER_CELL) return false;
  const region = macroRegion(entry.lat, entry.lng);
  if (enforceRegion && (regionTally[region] ?? 0) >= regionCap(region)) {
    return false;
  }
  seenKeys.add(key);
  cellCounts.set(cell, (cellCounts.get(cell) ?? 0) + 1);
  regionTally[region] = (regionTally[region] ?? 0) + 1;
  pool.set(key, {
    lat: round4(entry.lat),
    lng: round4(entry.lng),
    imageId: entry.imageId,
  });
  return true;
}

function logDiversity(label) {
  const counts = regionCounts([...pool.values()]);
  const parts = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([r, n]) => `${r}=${n}`)
    .join(" ");
  console.log(`${label}: pool=${pool.size} ${parts}`);
}

// Retain existing bakes under diversity caps (shuffle so dense metros don't win every slot).
const retained = [];
for (const c of coords) {
  const key = locationKey(c.lat, c.lng);
  const id = bakedWorld[key];
  if (!id) continue;
  retained.push({ lat: c.lat, lng: c.lng, imageId: id });
}
let kept = 0;
let skippedCap = 0;
for (const entry of shuffleCopy(retained)) {
  if (tryAdd(entry)) kept++;
  else skippedCap++;
}
console.log(
  `Kept ${kept} already-baked coords (skipped ${skippedCap} over cell/region caps; max/cell=${MAX_PER_CELL})`,
);
logDiversity("after retain");

/** Keys present after retain — shard workers only export new finds. */
const baselineKeys = new Set(pool.keys());

function writeShardAdds() {
  if (!isSharded) return;
  mkdirSync(shardDir, { recursive: true });
  const adds = [...pool.values()]
    .filter((e) => !baselineKeys.has(locationKey(e.lat, e.lng)))
    .map((e) => ({
      lat: e.lat,
      lng: e.lng,
      imageId: e.imageId,
    }));
  writeFileSync(shardAddsPath, JSON.stringify(adds, null, 2) + "\n");
  console.log(` shard-${SHARD_INDEX} adds=${adds.length} pool=${pool.size}`);
}

function writeMainPool() {
  if (isSharded) {
    writeShardAdds();
    return;
  }
  const snapCoords = [...pool.values()].map(({ lat: a, lng: b }) => ({
    lat: a,
    lng: b,
  }));
  const snapBaked = { world: {} };
  for (const e of pool.values()) {
    snapBaked.world[locationKey(e.lat, e.lng)] = e.imageId;
  }
  writeFileSync(coordsPath, JSON.stringify(snapCoords, null, 2) + "\n");
  writeFileSync(bakedPath, JSON.stringify(snapBaked, null, 2) + "\n");
}

// Persist diversity-capped retain immediately (main only — shards must not clobber).
if (!isSharded) {
  writeMainPool();
  console.log(`Wrote interim diversity-capped pool (${pool.size})`);
}

// Prefer gap-fill / hubs in underfilled regions.
function regionPriority(lat, lng) {
  return regionDeficit(macroRegion(lat, lng), regionTally);
}

// Quick pass over a sample of unbaked coords (full scan is too slow under Mapillary caps).
// Only shard 0 (or unsharded) does gap-fill to avoid duplicate API work.
let gapFilled = 0;
if (!isSharded || SHARD_INDEX === 0) {
  const unbaked = shuffleCopy(
    coords.filter((c) => !bakedWorld[locationKey(c.lat, c.lng)]),
  ).sort((a, b) => regionPriority(b.lat, b.lng) - regionPriority(a.lat, a.lng));
  const gapBudget = Math.min(unbaked.length, 180);
  let gapTried = 0;
  console.log(
    `Gap-filling sample of ${gapBudget} unbaked coords (underfilled regions first)…`,
  );
  for (const c of unbaked.slice(0, gapBudget)) {
    if (pool.size >= TARGET_UNIQUE) break;
    gapTried++;
    const near = await fetchPlayableNear(c.lat, c.lng);
    for (const meta of near.playable) {
      const pos = coordsOf(meta);
      if (!pos) continue;
      if (tryAdd({ ...pos, imageId: String(meta.id) })) {
        gapFilled++;
        break;
      }
    }
    if (gapTried % 10 === 0) {
      console.log(
        ` gap ${gapTried}/${gapBudget} filled ${gapFilled} pool ${pool.size}`,
      );
    }
    await sleep(RATE_MS);
  }
  console.log(`Gap-fill done (+${gapFilled}). pool=${pool.size}`);
  logDiversity("after gap-fill");
} else {
  console.log(`Shard ${SHARD_INDEX}: skipping gap-fill (shard 0 owns it)`);
}

const orderedHubs = shuffleCopy(HUBS).sort((a, b) => {
  // Soft preference: full regions last. Keep shuffle among underfilled so we
  // don't serialize all empty Africa hubs before India/Americas.
  const da = regionPriority(a[0], a[1]);
  const db = regionPriority(b[0], b[1]);
  if (da <= 0 && db > 0) return 1;
  if (db <= 0 && da > 0) return -1;
  return 0;
});

console.log(
  `Sampling ${orderedHubs.length} hub neighborhoods toward ${TARGET_UNIQUE} (concurrency ${CONCURRENCY})…`,
);

let hubsDone = 0;
await mapPool(orderedHubs, CONCURRENCY, async ([lat, lng]) => {
  if (pool.size >= TARGET_UNIQUE) return;
  // Skip hubs whose region is already at soft cap — frees API budget for deficits.
  if (regionDeficit(macroRegion(lat, lng), regionTally) <= 0) return;
  const need = Math.min(PER_HUB, TARGET_UNIQUE - pool.size);
  if (need <= 0) return;
  const added = await sampleHub(lat, lng, need, tryAdd);
  hubsDone++;
  if (added) {
    console.log(`+${added} hub ${hubsDone}/${orderedHubs.length} pool ${pool.size}`);
  } else if (hubsDone % 5 === 0) {
    console.log(`. hub ${hubsDone}/${orderedHubs.length} pool ${pool.size}`);
  }
  if (hubsDone % 20 === 0) {
    writeMainPool();
    if (!isSharded) {
      console.log(` checkpoint ${pool.size}`);
      logDiversity("checkpoint");
    }
  }
});

// If soft region caps left the pool short (sparse Mapillary regions), fill remaining
// without region caps but still with cell caps.
if (pool.size < TARGET_UNIQUE) {
  console.log(
    `\nSoft-cap shortfall (${pool.size}/${TARGET_UNIQUE}). Second pass without region caps…`,
  );
  const leftoverHubs = shuffleCopy(HUBS);
  await mapPool(leftoverHubs, CONCURRENCY, async ([lat, lng]) => {
    if (pool.size >= TARGET_UNIQUE) return;
    const need = Math.min(PER_HUB, TARGET_UNIQUE - pool.size);
    if (need <= 0) return;
    await sampleHub(lat, lng, need, (entry) =>
      tryAdd(entry, { enforceRegion: false }),
    );
  });
}

console.log(`\nDone hubs. pool=${pool.size}`);
logDiversity("final");

if (isSharded) {
  writeShardAdds();
  const adds = JSON.parse(readFileSync(shardAddsPath, "utf8"));
  console.log(
    `Shard ${SHARD_INDEX} wrote ${adds.length} new adds → ${shardAddsPath}`,
  );
} else {
  const nextCoords = [...pool.values()].map(({ lat, lng }) => ({ lat, lng }));
  const nextBaked = { world: {} };
  for (const e of pool.values()) {
    nextBaked.world[locationKey(e.lat, e.lng)] = e.imageId;
  }
  writeFileSync(coordsPath, JSON.stringify(nextCoords, null, 2) + "\n");
  writeFileSync(bakedPath, JSON.stringify(nextBaked, null, 2) + "\n");
  console.log(
    `Wrote ${nextCoords.length} coords / ${Object.keys(nextBaked.world).length} baked (100% bake-backed)`,
  );
}
