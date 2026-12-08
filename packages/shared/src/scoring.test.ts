import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  MAP_PRESET_COORDS,
  MAX_SCORE,
  RANKED_SETTINGS,
  formatDistance,
  haversineKm,
  isRankedSettings,
  locationKey,
  matchRoundsForPlayer,
  normalizeMapPreset,
  pickLocations,
  scoreFromDistanceKm,
  scoreScaleForPreset,
} from "./index.js";

describe("haversineKm", () => {
  it("returns ~0 for the same point", () => {
    const p = { lat: 48.8584, lng: 2.2945 };
    expect(haversineKm(p, p)).toBeLessThan(0.001);
  });

  it("measures Paris to London roughly correctly", () => {
    const paris = { lat: 48.8566, lng: 2.3522 };
    const london = { lat: 51.5074, lng: -0.1278 };
    const km = haversineKm(paris, london);
    expect(km).toBeGreaterThan(300);
    expect(km).toBeLessThan(400);
  });
});

describe("scoreFromDistanceKm", () => {
  it("awards max score at 0 km", () => {
    expect(scoreFromDistanceKm(0)).toBe(MAX_SCORE);
  });

  it("decreases as distance grows", () => {
    expect(scoreFromDistanceKm(100)).toBeLessThan(scoreFromDistanceKm(10));
    expect(scoreFromDistanceKm(1000)).toBeLessThan(scoreFromDistanceKm(100));
  });

  it("returns 0 for invalid distances", () => {
    expect(scoreFromDistanceKm(-1)).toBe(0);
    expect(scoreFromDistanceKm(Number.NaN)).toBe(0);
  });
});

describe("formatDistance", () => {
  it("formats null, meters, and kilometers", () => {
    expect(formatDistance(null)).toBe("—");
    expect(formatDistance(0.25)).toBe("250 m");
    expect(formatDistance(12.34)).toBe("12.3 km");
    expect(formatDistance(250)).toBe("250 km");
  });
});

describe("pickLocations", () => {
  it("returns the requested count without duplicates", () => {
    let i = 0;
    const rng = () => {
      i += 1;
      return (i % 10) / 10;
    };
    const picks = pickLocations("world", 5, rng);
    expect(picks).toHaveLength(5);
    const keys = new Set(picks.map((p) => `${p.lat},${p.lng}`));
    expect(keys.size).toBe(5);
  });

  it("draws from the expanded world pool", () => {
    const picks = pickLocations("world", 20, () => 0.5);
    expect(picks.length).toBeGreaterThanOrEqual(10);
  });

  it("easy difficulty uses the landmarks pool", () => {
    let i = 0;
    const rng = () => {
      i += 1;
      return (i % 10) / 10;
    };
    const picks = pickLocations("world", 5, rng, "easy");
    expect(picks).toHaveLength(5);
  });

  it("spreads 5-round picks across multiple macro regions", async () => {
    const { pickLocations, pickMacroRegion, locationKey } = await import(
      "./presets.js"
    );
    // Near-equator PNG must not fall through to europe (lat < -10 was too strict).
    expect(pickMacroRegion(-6.08, 145.39)).toBe("oceania");
    const regionCounts = new Map<string, number>();
    for (let seed = 0; seed < 40; seed++) {
      let i = seed * 17;
      const rng = () => {
        i += 1;
        return ((i * 37) % 100) / 100;
      };
      const picks = pickLocations("world", 5, rng, "normal");
      const regions = new Set(
        picks.map((p) => pickMacroRegion(p.lat, p.lng)),
      );
      // Average game should not collapse into a single region.
      expect(regions.size).toBeGreaterThanOrEqual(2);
      for (const r of regions) {
        regionCounts.set(r, (regionCounts.get(r) ?? 0) + 1);
      }
      const keys = new Set(picks.map((p) => locationKey(p.lat, p.lng)));
      expect(keys.size).toBe(5);
    }
    // Over many games, more than one macro-region should appear.
    expect(regionCounts.size).toBeGreaterThanOrEqual(3);
  });
});

describe("scoreScaleForPreset", () => {
  it("uses a single world scale", () => {
    expect(scoreScaleForPreset("world")).toBe(2000);
    expect(scoreScaleForPreset("world", "easy")).toBe(2000);
    expect(scoreScaleForPreset("world", "hard")).toBe(2000);
  });
});

describe("normalizeMapPreset", () => {
  it("collapses legacy europe/usa values to world", () => {
    expect(normalizeMapPreset("europe")).toBe("world");
    expect(normalizeMapPreset("usa")).toBe("world");
    expect(normalizeMapPreset("world")).toBe("world");
  });
});

describe("isRankedSettings", () => {
  it("accepts only the locked competitive ruleset", () => {
    expect(isRankedSettings(RANKED_SETTINGS)).toBe(true);
    expect(isRankedSettings({ ...RANKED_SETTINGS, totalRounds: 7 })).toBe(
      false,
    );
    expect(isRankedSettings({ ...RANKED_SETTINGS, teamsEnabled: true })).toBe(
      false,
    );
    expect(isRankedSettings(DEFAULT_SETTINGS)).toBe(
      DEFAULT_SETTINGS.timerSeconds === RANKED_SETTINGS.timerSeconds &&
        !DEFAULT_SETTINGS.teamsEnabled,
    );
  });
});

describe("matchRoundsForPlayer", () => {
  it("keeps only the player's guess per round", () => {
    const rounds = matchRoundsForPlayer(
      [
        {
          index: 0,
          actual: { lat: 1, lng: 2 },
          imageId: "img-1",
          results: [
            {
              playerId: "a",
              nickname: "A",
              teamId: null,
              guess: { lat: 1.1, lng: 2.1 },
              distanceKm: 12,
              score: 4000,
            },
            {
              playerId: "b",
              nickname: "B",
              teamId: null,
              guess: null,
              distanceKm: null,
              score: 0,
            },
          ],
        },
      ],
      "a",
    );
    expect(rounds).toEqual([
      {
        index: 0,
        actual: { lat: 1, lng: 2 },
        imageId: "img-1",
        score: 4000,
        distanceKm: 12,
        guess: { lat: 1.1, lng: 2.1 },
      },
    ]);
  });
});

describe("pickLocationsForSeed", () => {
  it("returns the same locations for the same day seed", async () => {
    const { pickLocationsForSeed, locationKey } = await import("./presets.js");
    const a = pickLocationsForSeed("world", 5, "2026-07-31", "normal");
    const b = pickLocationsForSeed("world", 5, "2026-07-31", "normal");
    const c = pickLocationsForSeed("world", 5, "2026-08-01", "normal");
    expect(a).toHaveLength(5);
    expect(a.map((l) => locationKey(l.lat, l.lng))).toEqual(
      b.map((l) => locationKey(l.lat, l.lng)),
    );
    expect(a.map((l) => locationKey(l.lat, l.lng))).not.toEqual(
      c.map((l) => locationKey(l.lat, l.lng)),
    );
  });

  it("never returns known spoiler road-seal coords", async () => {
    const { pickLocations, locationKey } = await import("./presets.js");
    const picks = pickLocations("world", 80, () => 0.42, "normal");
    expect(
      picks.some((l) => locationKey(l.lat, l.lng) === "40.7608,-111.8910"),
    ).toBe(false);
  });
});

describe("world pool", () => {
  it("exposes hundreds of unique world coords", () => {
    const keys = new Set(
      MAP_PRESET_COORDS.world.map((l) => locationKey(l.lat, l.lng)),
    );
    expect(keys.size).toBeGreaterThanOrEqual(500);
    expect(keys.size).toBe(MAP_PRESET_COORDS.world.length);
  });
});
