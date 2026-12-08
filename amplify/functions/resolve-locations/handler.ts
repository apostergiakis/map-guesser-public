import type { Handler } from "aws-lambda";
import type { DifficultyId, MapPresetId } from "@map-guesser/shared";
import { resolvePlayableLocations } from "../shared/mapillary.js";

type ResolveArgs = {
  mapPreset: MapPresetId;
  count: number;
  difficulty?: DifficultyId;
  excludeImageIds?: string[];
};

/**
 * Port of apps/server Mapillary bake/live selection.
 * game-action also calls resolvePlayableLocations directly on start.
 */
export const handler: Handler = async (event) => {
  const args = (event.arguments ?? event) as ResolveArgs;
  const locations = await resolvePlayableLocations(
    args.mapPreset,
    args.count,
    process.env.MAPILLARY_ACCESS_TOKEN,
    new Set(args.excludeImageIds ?? []),
    args.difficulty ?? "normal",
  );
  return { locations };
};
