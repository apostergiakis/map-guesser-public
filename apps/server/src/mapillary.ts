import type {
  DifficultyId,
  GameLocation,
  LatLng,
  MapPresetId,
} from "@map-guesser/shared";
import { locationKey, pickLocations, pickLocationsForSeed } from "@map-guesser/shared";

export type MapillaryImageMeta = {
  id: string;
  quality_score?: number | null;
  captured_at?: number | null;
  is_pano?: boolean | null;
  camera_type?: string | null;
};

type MapillaryListResponse = {
  data?: MapillaryImageMeta[];
  error?: { message?: string };
};

const imageCache = new Map<string, string | null>();
const metaCache = new Map<string, MapillaryImageMeta | null>();

/**
 * Same env contract as `scripts/enrich-world-coords.mjs`: comma/semicolon/
 * whitespace-separated `MAPILLARY_ACCESS_TOKENS`, plus a singular
 * `MAPILLARY_ACCESS_TOKEN` (+ `_2`.._12) fallback. Kept in one place so the
 * live server and the offline bake scripts never drift on how multiple keys
 * are declared in `.env`.
 */
export function loadMapillaryTokens(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const fromList = (env.MAPILLARY_ACCESS_TOKENS ?? "")
    .split(/[,;\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const singles: string[] = [];
  const primary = env.MAPILLARY_ACCESS_TOKEN?.trim();
  if (primary) singles.push(primary);
  for (let i = 2; i <= 12; i++) {
    const t = env[`MAPILLARY_ACCESS_TOKEN_${i}`]?.trim();
    if (t) singles.push(t);
  }
  return [...new Set([...fromList, ...singles])];
}

/**
 * Round-robins across every configured token so no single key absorbs all
 * Graph API traffic (rate limits are per-token). Each call advances the
 * rotation; `undefined` means Mapillary isn't configured at all.
 */
export function createTokenRotator(
  tokens: readonly string[],
): () => string | undefined {
  let i = 0;
  return () => {
    if (tokens.length === 0) return undefined;
    const token = tokens[i % tokens.length];
    i += 1;
    return token;
  };
}

/** Drop blurry / dark / junk captures. Mapillary docs: higher is better. */
export const MIN_QUALITY_SCORE = 0.42;

/** Approximate local daytime window (hours) after converting via longitude. */
export const DAY_HOUR_START = 6;
export const DAY_HOUR_END = 19;

const IMAGE_FIELDS =
  "id,quality_score,captured_at,is_pano,camera_type";

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

function bboxAround(lat: number, lng: number, delta: number): string {
  return `${lng - delta},${lat - delta},${lng + delta},${lat + delta}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Rough local solar hour from UTC capture time + longitude. */
export function approximateLocalHour(
  capturedAtMs: number,
  lng: number,
): number {
  const utcHour =
    new Date(capturedAtMs).getUTCHours() +
    new Date(capturedAtMs).getUTCMinutes() / 60;
  return ((utcHour + lng / 15) % 24 + 24) % 24;
}

export function isLikelyDaytime(
  capturedAtMs: number | null | undefined,
  lng: number,
): boolean {
  if (capturedAtMs == null || !Number.isFinite(capturedAtMs)) return true;
  const hour = approximateLocalHour(capturedAtMs, lng);
  return hour >= DAY_HOUR_START && hour < DAY_HOUR_END;
}

export function isPlayableImage(
  meta: MapillaryImageMeta,
  lng: number,
): boolean {
  if (!meta.id) return false;
  // Require true 360° coverage — reject flat “panorama” perspective shots.
  if (!meta.is_pano) return false;
  const cam = (meta.camera_type ?? "").toLowerCase();
  if (cam && cam !== "equirectangular" && cam !== "spherical") return false;
  if (
    meta.quality_score != null &&
    Number.isFinite(meta.quality_score) &&
    meta.quality_score < MIN_QUALITY_SCORE
  ) {
    return false;
  }
  if (!isLikelyDaytime(meta.captured_at, lng)) return false;
  return true;
}

function scoreCandidate(meta: MapillaryImageMeta): number {
  let score = meta.quality_score ?? 0.5;
  if (meta.is_pano) score += 0.12;
  if (meta.camera_type === "equirectangular" || meta.camera_type === "spherical") {
    score += 0.08;
  }
  return score;
}

/** Weighted random pick among playable candidates (prefers quality + pano). */
export function pickPlayableImageId(
  candidates: MapillaryImageMeta[],
  lng: number,
  rng: () => number = Math.random,
): string | null {
  const playable = candidates.filter((c) => isPlayableImage(c, lng));
  if (playable.length === 0) return null;

  const weights = playable.map((c) => Math.max(0.05, scoreCandidate(c)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < playable.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return playable[i]!.id;
  }
  return playable[playable.length - 1]!.id;
}

async function fetchImageMeta(
  imageId: string,
  accessToken: string,
): Promise<MapillaryImageMeta | null> {
  if (metaCache.has(imageId)) return metaCache.get(imageId) ?? null;

  const url = new URL(`https://graph.mapillary.com/${imageId}`);
  url.searchParams.set("access_token", accessToken);
  url.searchParams.set("fields", IMAGE_FIELDS);

  const res = await fetch(url);
  if (!res.ok) {
    metaCache.set(imageId, null);
    return null;
  }
  const body = (await res.json()) as MapillaryImageMeta & {
    error?: { message?: string };
  };
  if (body.error?.message || !body.id) {
    metaCache.set(imageId, null);
    return null;
  }
  const meta: MapillaryImageMeta = {
    id: String(body.id),
    quality_score: body.quality_score,
    captured_at: body.captured_at,
    is_pano: body.is_pano,
    camera_type: body.camera_type,
  };
  metaCache.set(imageId, meta);
  return meta;
}

/**
 * Tiny bbox search — fetch several candidates and keep a daytime/high-quality one.
 */
export async function findMapillaryImageId(
  lat: number,
  lng: number,
  accessToken: string,
  rng: () => number = Math.random,
): Promise<string | null> {
  const key = cacheKey(lat, lng);
  if (imageCache.has(key)) return imageCache.get(key) ?? null;

  const deltas = [0.0004, 0.0008, 0.0015, 0.003];

  for (const delta of deltas) {
    const url = new URL("https://graph.mapillary.com/images");
    url.searchParams.set("access_token", accessToken);
    url.searchParams.set("fields", IMAGE_FIELDS);
    url.searchParams.set("bbox", bboxAround(lat, lng, delta));
    url.searchParams.set("limit", "20");
    url.searchParams.set("is_pano", "true");

    const res = await fetch(url);
    if (res.status === 429) {
      await sleep(600);
      continue;
    }
    if (!res.ok) continue;

    const body = (await res.json()) as MapillaryListResponse;
    if (body.error?.message) continue;

    const id = pickPlayableImageId(body.data ?? [], lng, rng);
    if (id) {
      imageCache.set(key, id);
      return id;
    }
  }

  imageCache.set(key, null);
  return null;
}

function shouldRevalidateBakes(): boolean {
  return process.env.MAPILLARY_REVALIDATE_BAKES === "1";
}

async function acceptBakedOrReplace(
  candidate: { lat: number; lng: number; imageId?: string | null },
  accessToken: string | undefined,
): Promise<GameLocation | null> {
  // Trust prebaked ids by default — live meta/replace only when explicitly enabled.
  if (candidate.imageId && !shouldRevalidateBakes()) {
    return {
      lat: candidate.lat,
      lng: candidate.lng,
      imageId: candidate.imageId,
    };
  }

  if (candidate.imageId && !accessToken) {
    return {
      lat: candidate.lat,
      lng: candidate.lng,
      imageId: candidate.imageId,
    };
  }

  if (candidate.imageId && accessToken) {
    const meta = await fetchImageMeta(candidate.imageId, accessToken);
    if (meta && isPlayableImage(meta, candidate.lng)) {
      return {
        lat: candidate.lat,
        lng: candidate.lng,
        imageId: candidate.imageId,
      };
    }
    const replacement = await findMapillaryImageId(
      candidate.lat,
      candidate.lng,
      accessToken,
    );
    if (replacement) {
      return {
        lat: candidate.lat,
        lng: candidate.lng,
        imageId: replacement,
      };
    }
    return null;
  }

  if (!accessToken) return null;

  const imageId = await findMapillaryImageId(
    candidate.lat,
    candidate.lng,
    accessToken,
  );
  if (!imageId) return null;
  return { lat: candidate.lat, lng: candidate.lng, imageId };
}

/**
 * Prefer prebaked image ids; validate quality when a token is available;
 * only live-fetch gaps / replacements. Skip recently played image ids.
 */
export async function resolvePlayableLocations(
  preset: MapPresetId,
  count: number,
  accessToken: string | undefined,
  excludeImageIds: ReadonlySet<string> = new Set(),
  difficulty: DifficultyId = "normal",
  seed?: string | null,
): Promise<GameLocation[]> {
  const candidateCount = Math.max(
    count * 6,
    count + excludeImageIds.size + 15,
    count + 20,
  );
  const candidates = seed
    ? pickLocationsForSeed(preset, candidateCount, seed, difficulty)
    : pickLocations(preset, candidateCount, Math.random, difficulty);
  const picked: GameLocation[] = [];
  const usedIds = new Set<string>(seed ? [] : excludeImageIds);
  const usedCoords = new Set<string>();

  const tryPush = (loc: GameLocation, allowExcluded: boolean): boolean => {
    const coord = locationKey(loc.lat, loc.lng);
    if (usedCoords.has(coord)) return false;
    if (loc.imageId) {
      if (!allowExcluded && usedIds.has(loc.imageId)) return false;
      usedIds.add(loc.imageId);
    }
    usedCoords.add(coord);
    picked.push(loc);
    return true;
  };

  for (const candidate of candidates) {
    if (picked.length >= count) break;
    const loc = await acceptBakedOrReplace(candidate, accessToken);
    if (!loc?.imageId) continue;
    if (tryPush(loc, false) && accessToken && shouldRevalidateBakes()) {
      await sleep(30);
    }
  }

  // Soft fallback: re-admit previously played ids only if the pool is exhausted.
  if (picked.length < count) {
    for (const candidate of candidates) {
      if (picked.length >= count) break;
      const loc = await acceptBakedOrReplace(candidate, accessToken);
      if (!loc?.imageId) continue;
      tryPush(loc, true);
    }
  }

  for (const candidate of candidates) {
    if (picked.length >= count) break;
    tryPush(
      {
        lat: candidate.lat,
        lng: candidate.lng,
        imageId: candidate.imageId ?? null,
      },
      true,
    );
  }

  return picked.slice(0, count);
}

export function asLatLng(loc: GameLocation): LatLng {
  return { lat: loc.lat, lng: loc.lng };
}
