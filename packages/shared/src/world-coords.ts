import coords from "./world-coords.json" with { type: "json" };

export type WorldCoord = { lat: number; lng: number };

/** Urban world coordinate pool for Mapillary sampling. */
export const WORLD_COORDS: WorldCoord[] = coords;
