import { describe, expect, it } from "vitest";
import {
  createRoom,
  joinRoom,
  markViewReady,
  startGameSync,
  submitGuess,
  updateSettings,
} from "./roomEngine.js";

/** Both players mark view-ready so armRound fires and roundLive flips true. */
function twoPlayerRoom(opts: { suddenDeath: boolean; timerSeconds: number }) {
  let room = createRoom({
    playerId: "p1",
    nickname: "Ada",
    isSolo: false,
    existingCodes: [],
    sessionSecret: "secret-p1",
  });
  room = joinRoom(room, {
    playerId: "p2",
    nickname: "Bob",
    sessionSecret: "secret-p2",
  });
  room.players.forEach((p) => (p.ready = true));
  room = updateSettings(room, "p1", {
    suddenDeath: opts.suddenDeath,
    timerSeconds: opts.timerSeconds,
  });
  room = startGameSync(room, "p1", [{ lat: 10, lng: 10, imageId: "img-1" }]);
  room = markViewReady(room, "p1");
  room = markViewReady(room, "p2");
  return room;
}

describe("sudden death", () => {
  it("cuts the round timer to 20s once a player guesses", () => {
    const room = twoPlayerRoom({ suddenDeath: true, timerSeconds: 60 });

    const before = room.endsAt!;
    expect(before - Date.now()).toBeGreaterThan(20_000);

    const { room: after } = submitGuess(room, "p1", { lat: 0, lng: 0 });

    expect(after.endsAt! - Date.now()).toBeLessThanOrEqual(20_000);
    expect(after.endsAt! - Date.now()).toBeGreaterThan(19_000);
  });

  it("never extends the timer past its current value", () => {
    const room = twoPlayerRoom({ suddenDeath: true, timerSeconds: 5 });

    const before = room.endsAt;
    const { room: after } = submitGuess(room, "p1", { lat: 0, lng: 0 });

    expect(after.endsAt).toBe(before);
  });

  it("does nothing when suddenDeath is off", () => {
    const room = twoPlayerRoom({ suddenDeath: false, timerSeconds: 60 });

    const before = room.endsAt;
    const { room: after } = submitGuess(room, "p1", { lat: 0, lng: 0 });

    expect(after.endsAt).toBe(before);
  });

  it("starts a 20s countdown from an unlimited (off) timer", () => {
    const room = twoPlayerRoom({ suddenDeath: true, timerSeconds: 0 });

    expect(room.endsAt).toBeNull();
    const { room: after } = submitGuess(room, "p1", { lat: 0, lng: 0 });

    expect(after.endsAt! - Date.now()).toBeLessThanOrEqual(20_000);
    expect(after.endsAt! - Date.now()).toBeGreaterThan(19_000);
  });
});
