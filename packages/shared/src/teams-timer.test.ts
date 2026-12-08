import { describe, expect, it } from "vitest";
import {
  TEAM_COUNT_MAX,
  TEAM_COUNT_MIN,
  clampTeamCount,
  clampTimerSeconds,
  isTimerPreset,
  isValidTeamId,
  teamIdsForCount,
  teamIndex,
  teamLabel,
} from "./types.js";

describe("team helpers", () => {
  it("clamps team count to 2–8", () => {
    expect(clampTeamCount(1)).toBe(TEAM_COUNT_MIN);
    expect(clampTeamCount(99)).toBe(TEAM_COUNT_MAX);
    expect(clampTeamCount(3.7)).toBe(4);
  });

  it("builds t1…tn ids", () => {
    expect(teamIdsForCount(3)).toEqual(["t1", "t2", "t3"]);
    expect(teamLabel("t2")).toBe("Team 2");
    expect(teamIndex("t4")).toBe(3);
  });

  it("validates membership for count", () => {
    expect(isValidTeamId("t3", 3)).toBe(true);
    expect(isValidTeamId("t4", 3)).toBe(false);
    expect(isValidTeamId("red", 2)).toBe(false);
    expect(isValidTeamId(null, 2)).toBe(false);
  });
});

describe("timer helpers", () => {
  it("keeps presets and off", () => {
    expect(clampTimerSeconds(0)).toBe(0);
    expect(clampTimerSeconds(30)).toBe(30);
    expect(clampTimerSeconds(60)).toBe(60);
    expect(clampTimerSeconds(120)).toBe(120);
    expect(isTimerPreset(60)).toBe(true);
  });

  it("clamps custom durations to 10–300", () => {
    expect(clampTimerSeconds(45)).toBe(45);
    expect(clampTimerSeconds(5)).toBe(10);
    expect(clampTimerSeconds(999)).toBe(300);
  });
});
