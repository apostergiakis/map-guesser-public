import { describe, expect, it, vi } from "vitest";
import {
  asLatLng,
  createTokenRotator,
  findMapillaryImageId,
  isLikelyDaytime,
  isPlayableImage,
  loadMapillaryTokens,
  pickPlayableImageId,
  resolvePlayableLocations,
} from "./mapillary.js";

describe("asLatLng", () => {
  it("strips imageId", () => {
    expect(asLatLng({ lat: 1, lng: 2, imageId: "x" })).toEqual({ lat: 1, lng: 2 });
  });
});

describe("loadMapillaryTokens", () => {
  it("reads the comma-separated plural var", () => {
    expect(loadMapillaryTokens({ MAPILLARY_ACCESS_TOKENS: "a,b,c" })).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("splits on semicolons and whitespace too", () => {
    expect(
      loadMapillaryTokens({ MAPILLARY_ACCESS_TOKENS: "a; b\tc" }),
    ).toEqual(["a", "b", "c"]);
  });

  it("falls back to the singular var when the plural one is unset", () => {
    // This was the actual bug: a real .env with only MAPILLARY_ACCESS_TOKENS
    // set left the server's HAS_MAPILLARY check false, showing the "street
    // imagery is offline" banner despite tokens being configured.
    expect(loadMapillaryTokens({ MAPILLARY_ACCESS_TOKEN: "solo" })).toEqual([
      "solo",
    ]);
  });

  it("combines the plural list with numbered singular fallbacks, deduped", () => {
    expect(
      loadMapillaryTokens({
        MAPILLARY_ACCESS_TOKENS: "a,b",
        MAPILLARY_ACCESS_TOKEN: "a",
        MAPILLARY_ACCESS_TOKEN_2: "c",
      }),
    ).toEqual(["a", "b", "c"]);
  });

  it("returns an empty list when nothing is configured", () => {
    expect(loadMapillaryTokens({})).toEqual([]);
  });
});

describe("createTokenRotator", () => {
  it("round-robins across every configured token", () => {
    const next = createTokenRotator(["a", "b", "c"]);
    expect([next(), next(), next(), next()]).toEqual(["a", "b", "c", "a"]);
  });

  it("returns undefined with no tokens configured", () => {
    const next = createTokenRotator([]);
    expect(next()).toBeUndefined();
  });

  it("always returns the only token when there's just one", () => {
    const next = createTokenRotator(["only"]);
    expect([next(), next()]).toEqual(["only", "only"]);
  });
});

describe("isPlayableImage", () => {
  it("rejects low quality_score", () => {
    expect(
      isPlayableImage(
        { id: "1", quality_score: 0.1, captured_at: Date.UTC(2022, 5, 15, 12) },
        2.3,
      ),
    ).toBe(false);
  });

  it("rejects night captures using longitude-local hour", () => {
    // 23:00 UTC at lng 0 → night
    expect(
      isPlayableImage(
        {
          id: "1",
          quality_score: 0.8,
          captured_at: Date.UTC(2022, 5, 15, 23),
          is_pano: true,
          camera_type: "equirectangular",
        },
        0,
      ),
    ).toBe(false);
  });

  it("accepts daytime high-quality captures", () => {
    expect(
      isPlayableImage(
        {
          id: "1",
          quality_score: 0.7,
          captured_at: Date.UTC(2022, 5, 15, 12),
          is_pano: true,
          camera_type: "equirectangular",
        },
        0,
      ),
    ).toBe(true);
  });

  it("rejects non-pano perspective shots", () => {
    expect(
      isPlayableImage(
        {
          id: "1",
          quality_score: 0.9,
          captured_at: Date.UTC(2022, 5, 15, 12),
          is_pano: false,
          camera_type: "perspective",
        },
        0,
      ),
    ).toBe(false);
  });
});

describe("isLikelyDaytime", () => {
  it("treats missing timestamp as unknown/ok", () => {
    expect(isLikelyDaytime(null, 0)).toBe(true);
  });
});

describe("pickPlayableImageId", () => {
  it("returns null when nothing passes filters", () => {
    expect(
      pickPlayableImageId(
        [{ id: "a", quality_score: 0.1, captured_at: Date.UTC(2022, 5, 15, 12) }],
        0,
        () => 0,
      ),
    ).toBeNull();
  });

  it("picks among playable candidates", () => {
    const id = pickPlayableImageId(
      [
        { id: "bad", quality_score: 0.1, captured_at: Date.UTC(2022, 5, 15, 12) },
        { id: "good", quality_score: 0.8, captured_at: Date.UTC(2022, 5, 15, 12), is_pano: true, camera_type: "equirectangular" },
      ],
      0,
      () => 0.99,
    );
    expect(id).toBe("good");
  });
});

describe("findMapillaryImageId", () => {
  it("requests quality fields and picks a playable candidate", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: "night",
            quality_score: 0.9,
            captured_at: Date.UTC(2022, 5, 15, 23),
          },
          {
            id: "good",
            quality_score: 0.75,
            captured_at: Date.UTC(2022, 5, 15, 12),
            is_pano: true,
            camera_type: "equirectangular",
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const id = await findMapillaryImageId(48.85, 2.29, "token", () => 0.01);
    expect(id).toBe("good");
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("quality_score");
    expect(url).toContain("limit=20");

    vi.unstubAllGlobals();
  });

  it("returns null when every bbox misses playable images", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      }),
    );

    const id = await findMapillaryImageId(1.2345, 6.789, "token");
    expect(id).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("resolvePlayableLocations", () => {
  it("prefers baked image ids without a live Mapillary token", async () => {
    const locs = await resolvePlayableLocations("world", 3, undefined);
    expect(locs).toHaveLength(3);
    expect(locs.every((l) => typeof l.imageId === "string" && l.imageId.length > 0)).toBe(
      true,
    );
  });
});
