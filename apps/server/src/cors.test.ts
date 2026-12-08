import { describe, expect, it } from "vitest";
import { resolveCorsOrigins } from "./cors.js";

describe("resolveCorsOrigins", () => {
  it("refuses a wildcard in production", () => {
    expect(() => resolveCorsOrigins("*", true)).toThrow(/cannot be '\*'/);
    expect(() => resolveCorsOrigins("https://a.example,*", true)).toThrow(
      /cannot be '\*'/,
    );
  });

  it("never returns a wildcard or reflect-any in development", () => {
    const origins = resolveCorsOrigins("*", false);
    expect(origins).not.toContain("*");
    expect(origins).toEqual(
      expect.arrayContaining(["http://localhost:5173"]),
    );
  });

  it("allows no cross-origin caller when unset in production", () => {
    // Container default — web app is served same-origin by this server.
    expect(resolveCorsOrigins("", true)).toEqual([]);
  });

  it("parses a comma-separated allowlist", () => {
    expect(
      resolveCorsOrigins("https://a.example, https://b.example", true),
    ).toEqual(["https://a.example", "https://b.example"]);
  });

  it("adds localhost defaults in development without duplicating", () => {
    const origins = resolveCorsOrigins("http://localhost:5173", false);
    expect(origins.filter((o) => o === "http://localhost:5173")).toHaveLength(1);
  });
});
