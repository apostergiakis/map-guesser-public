import type { CuratedLocation, DifficultyId, MapPresetId } from "./types.js";
import { haversineKm } from "./scoring.js";
import bakedIds from "./baked-ids.json" with { type: "json" };
import { WORLD_COORDS } from "./world-coords.js";

type BakedTable = Record<string, Record<string, string>>;

const BAKED = bakedIds as BakedTable;

/** Stable coord key for bake lookup + pool dedupe. */
export function locationKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

function bakeKey(lat: number, lng: number): string {
  return locationKey(lat, lng);
}

function withBaked(loc: CuratedLocation): CuratedLocation {
  if (loc.imageId) return loc;
  const key = bakeKey(loc.lat, loc.lng);
  // Prefer world bake table; tolerate legacy nested tables if present.
  for (const table of Object.values(BAKED)) {
    const id = table?.[key];
    if (id) return { ...loc, imageId: id };
  }
  return loc;
}

/** Raw curated coords (image ids applied via baked-ids.json). World-only. */
export const MAP_PRESET_COORDS: Record<MapPresetId, CuratedLocation[]> = {
  world: WORLD_COORDS.map((l) => ({ lat: l.lat, lng: l.lng })),
};

/** Preset pools with baked Mapillary ids merged in. */
export const MAP_PRESETS: Record<MapPresetId, CuratedLocation[]> = {
  world: MAP_PRESET_COORDS.world.map((l) => withBaked(l)),
};

/** Famous landmarks / tourist cores — Easy difficulty. */
const LANDMARK_COORDS: CuratedLocation[] = [
  { lat: 48.8584, lng: 2.2945 }, // Eiffel
  { lat: 40.758, lng: -73.9855 }, // Times Sq
  { lat: 35.6586, lng: 139.7454 }, // Tokyo Tower area
  { lat: -33.8568, lng: 151.2153 }, // Sydney Opera
  { lat: -22.9519, lng: -43.2105 }, // Christ Redeemer
  { lat: 51.5014, lng: -0.1419 }, // Big Ben
  { lat: 41.8902, lng: 12.4922 }, // Colosseum
  { lat: 37.9715, lng: 23.7267 }, // Acropolis
  { lat: 28.6139, lng: 77.209 }, // India Gate area
  { lat: 1.2868, lng: 103.8545 }, // Merlion
  { lat: 25.1972, lng: 55.2744 }, // Burj
  { lat: -1.2864, lng: 36.8172 }, // Nairobi
  { lat: 31.2304, lng: 121.4737 }, // Shanghai
  { lat: 39.9042, lng: 116.4074 }, // Beijing
  { lat: 55.7558, lng: 37.6173 }, // Moscow Red Sq area
  { lat: 41.9028, lng: 12.4964 }, // Rome center
  { lat: 48.8606, lng: 2.3376 }, // Louvre
  { lat: 40.6892, lng: -74.0445 }, // Statue of Liberty
  { lat: 27.1751, lng: 78.0421 }, // Taj Mahal
  { lat: -13.1631, lng: -72.545 }, // Machu Picchu town
  { lat: 29.9792, lng: 31.1342 }, // Giza
  { lat: 41.4036, lng: 2.1744 }, // Sagrada
  { lat: 52.5163, lng: 13.3777 }, // Brandenburg
  { lat: 59.9391, lng: 30.3159 }, // Hermitage
  { lat: 35.6762, lng: 139.6503 }, // Tokyo Shibuya area
  { lat: 34.6937, lng: 135.5023 }, // Osaka
  { lat: 37.5665, lng: 126.978 }, // Seoul
  { lat: 13.7563, lng: 100.5018 }, // Bangkok
  { lat: -6.2088, lng: 106.8456 }, // Jakarta
  { lat: 14.5995, lng: 120.9842 }, // Manila
  { lat: -33.9249, lng: 18.4241 }, // Cape Town
  { lat: -26.2041, lng: 28.0473 }, // Johannesburg
  { lat: 30.0444, lng: 31.2357 }, // Cairo
  { lat: 6.5244, lng: 3.3792 }, // Lagos
  { lat: -34.6037, lng: -58.3816 }, // Buenos Aires
  { lat: -23.5505, lng: -46.6333 }, // São Paulo
  { lat: 19.4326, lng: -99.1332 }, // Mexico City
  { lat: 45.5017, lng: -73.5673 }, // Montreal
  { lat: 43.6532, lng: -79.3832 }, // Toronto
  { lat: 49.2827, lng: -123.1207 }, // Vancouver
  { lat: 64.1466, lng: -21.9426 }, // Reykjavik
  { lat: 55.6761, lng: 12.5683 }, // Copenhagen
  { lat: 59.3293, lng: 18.0686 }, // Stockholm
  { lat: 50.0755, lng: 14.4378 }, // Prague
  { lat: 48.2082, lng: 16.3738 }, // Vienna
  { lat: 41.0082, lng: 28.9784 }, // Istanbul
  { lat: 52.52, lng: 13.405 }, // Berlin
  { lat: 41.3851, lng: 2.1734 }, // Barcelona
  { lat: 38.7223, lng: -9.1393 }, // Lisbon
  { lat: 53.3498, lng: -6.2603 }, // Dublin
  { lat: -33.4489, lng: -70.6693 }, // Santiago
].map((l) => withBaked(l));

/** Quieter / secondary spots for Hard — prefer non-landmark world. */
function hardPoolFor(preset: MapPresetId): CuratedLocation[] {
  const landmarkKeys = new Set(
    LANDMARK_COORDS.map((l) => bakeKey(l.lat, l.lng)),
  );
  const base = MAP_PRESETS[preset].filter(
    (l) => !landmarkKeys.has(bakeKey(l.lat, l.lng)),
  );
  const half = Math.floor(base.length / 3);
  return base.slice(half);
}

/**
 * Spots where street imagery literally spells the place (road seals, giant
 * welcome murals). Filtered out of every difficulty — not a fair guess.
 * Keys use {@link locationKey} (`lat,lng` to 4 decimals).
 */
const SPOILER_LOCATION_KEYS = new Set<string>([
  "40.7608,-111.8910", // Salt Lake City painted city seal on the asphalt
]);

function withoutSpoilers(pool: CuratedLocation[]): CuratedLocation[] {
  return pool.filter(
    (l) => !SPOILER_LOCATION_KEYS.has(locationKey(l.lat, l.lng)),
  );
}

/** Coarse region for pick diversity (not political boundaries). */
export function pickMacroRegion(lat: number, lng: number): string {
  if (lat >= -35 && lat <= 37 && lng >= -18 && lng <= 52) {
    if (lat >= 12 && lng >= 26 && lng <= 60) return "middleEast";
    if (lat < 37) return "africa";
  }
  if (lat >= 12 && lat <= 42 && lng >= 26 && lng <= 60) return "middleEast";
  if (lat >= 50 && lng > 60 && lng <= 100) return "centralAsia";
  if (lat >= 42 && lng > 100 && lng <= 170) return "eastAsia";
  if (lat >= 35 && lng >= -25 && lng <= 45) {
    if (lat < 46) return "mediterranean";
    return "europe";
  }
  if (lat >= 20 && lat <= 60 && lng > 45 && lng <= 90) return "centralAsia";
  if (lat >= -10 && lat <= 28 && lng > 92 && lng < 130) return "seAsia";
  if (lat >= 5 && lat <= 35 && lng >= 68 && lng <= 92) return "southAsia";
  if (lat >= 20 && lat <= 50 && lng >= 100 && lng <= 150) return "eastAsia";
  // After SE/South Asia: any south-of-equator Pacific (e.g. PNG lat≈-6) is oceania —
  // lat < -10 alone mis-buckets those into the europe default.
  if (lat < 0 && lng > 110) return "oceania";
  if (lng >= -170 && lng <= -50 && lat >= 14) return "northAmerica";
  if (lng >= -120 && lng <= -30 && lat < 14) return "southAmerica";
  if (lat >= -50 && lat <= 40 && lng >= -20 && lng <= 55) return "africa";
  return "europe";
}

function poolFor(
  _preset: MapPresetId,
  difficulty: DifficultyId,
): CuratedLocation[] {
  if (difficulty === "easy") return withoutSpoilers([...LANDMARK_COORDS]);
  if (difficulty === "hard") {
    const hard = withoutSpoilers(hardPoolFor("world"));
    return hard.length >= 10 ? hard : withoutSpoilers([...MAP_PRESETS.world]);
  }
  return withoutSpoilers([...MAP_PRESETS.world]);
}

function shuffleInPlace<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
}

/** 32-bit FNV-1a hash → mulberry32 PRNG (deterministic across runtimes). */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let t = h >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Shuffle then greedily spread picks so rounds feel more random geographically
 * while still preferring spots that already have a baked Mapillary id.
 * Soft region diversity: prefer candidates from regions not yet picked so a
 * 5-round game is less likely to stack Vietnam / Thailand / Auckland.
 */
export function pickLocations(
  preset: MapPresetId,
  count: number,
  rng: () => number = Math.random,
  difficulty: DifficultyId = "normal",
): CuratedLocation[] {
  const raw = poolFor(preset, difficulty);
  if (raw.length === 0 || count <= 0) return [];

  const seen = new Set<string>();
  const pool: CuratedLocation[] = [];
  for (const loc of raw) {
    const key = locationKey(loc.lat, loc.lng);
    if (seen.has(key)) continue;
    seen.add(key);
    pool.push(loc);
  }

  const withId = pool.filter((l) => l.imageId);
  const without = pool.filter((l) => !l.imageId);
  shuffleInPlace(withId, rng);
  shuffleInPlace(without, rng);
  const ordered = [...withId, ...without];

  const need = Math.min(count, ordered.length);
  if (need === 1) return [ordered[0]!];

  const picked: CuratedLocation[] = [ordered[0]!];
  const remaining = ordered.slice(1);
  const usedRegions = new Set<string>([
    pickMacroRegion(picked[0]!.lat, picked[0]!.lng),
  ]);

  while (picked.length < need && remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i]!;
      const minDist = Math.min(
        ...picked.map((p) => haversineKm(p, candidate)),
      );
      const region = pickMacroRegion(candidate.lat, candidate.lng);
      const regionFactor = usedRegions.has(region) ? 0.55 : 1.4;
      const score = minDist * regionFactor * (0.75 + 0.5 * rng());
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0]!;
    picked.push(next);
    usedRegions.add(pickMacroRegion(next.lat, next.lng));
  }

  return picked;
}

/**
 * Deterministic location set for a seed (e.g. Daily Challenge `dayKey`).
 * Same seed + preset + count + difficulty → same picks everywhere.
 */
export function pickLocationsForSeed(
  preset: MapPresetId,
  count: number,
  seed: string,
  difficulty: DifficultyId = "normal",
): CuratedLocation[] {
  return pickLocations(preset, count, seededRandom(seed), difficulty);
}

/** Score falloff scale — world-only map. */
export function scoreScaleForPreset(
  _preset: MapPresetId,
  _difficulty: DifficultyId = "normal",
): number {
  return 2000;
}
