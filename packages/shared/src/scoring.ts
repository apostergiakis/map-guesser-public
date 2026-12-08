import { MAX_SCORE, type LatLng } from "./types.js";

const EARTH_RADIUS_KM = 6371;

/** Haversine distance in kilometers. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * GeoGuessr-like exponential score.
 * ~5000 at 0 km, decays toward 0 as distance grows.
 * `scaleKm` controls how quickly points drop (world maps use a larger scale).
 */
export function scoreFromDistanceKm(distanceKm: number, scaleKm = 2000): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return 0;
  const score = MAX_SCORE * Math.exp(-distanceKm / scaleKm);
  return Math.max(0, Math.round(score));
}

export function formatDistance(km: number | null): string {
  if (km === null) return "—";
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 100) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}
