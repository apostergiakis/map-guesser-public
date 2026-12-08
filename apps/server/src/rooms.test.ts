import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameLocation } from "@map-guesser/shared";
import { RoomManager, hashSessionSecret } from "./rooms.js";

const FIXED_LOCATIONS: GameLocation[] = [
  { lat: 48.8584, lng: 2.2945, imageId: "img-paris" },
  { lat: 51.5014, lng: -0.1419, imageId: "img-london" },
  { lat: 41.8902, lng: 12.4922, imageId: "img-rome" },
  { lat: 52.52, lng: 13.405, imageId: "img-berlin" },
  { lat: 40.4168, lng: -3.7038, imageId: "img-madrid" },
];

function createManager() {
  const updates: string[] = [];
  const manager = new RoomManager(
    (room) => {
      updates.push(room.phase);
    },
    "test-token",
    {
      enableIdleSweep: false,
      revealAfkMs: 50,
      resolveLocations: async (_preset, count) => FIXED_LOCATIONS.slice(0, count),
    },
  );
  return { manager, updates };
}

describe("RoomManager guess feedback", () => {
  let manager: RoomManager;

  afterEach(() => {
    manager?.dispose();
    vi.useRealTimers();
  });

  it("returns personal distance and score on guess lock", async () => {
    const created = createManager();
    manager = created.manager;

    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });

    await manager.startGame(room.code, "p1");
    expect(manager.getRoom(room.code)?.phase).toBe("round");
    expect(manager.getRoom(room.code)?.roundLive).toBe(false);
    manager.markViewReady(room.code, "p1");
    expect(manager.getRoom(room.code)?.roundLive).toBe(true);
    const actual = FIXED_LOCATIONS[0];
    const { result } = manager.submitGuess(room.code, "p1", {
      lat: actual.lat,
      lng: actual.lng,
    });

    expect(result.score).toBe(5000);
    expect(result.distanceKm).toBeLessThan(0.001);
    expect(manager.getRoom(room.code)?.phase).toBe("reveal");
    const hist = manager.getRoom(room.code)?.roundHistory[0];
    expect(hist?.actual.lat).toBeCloseTo(actual.lat, 4);
    expect(hist?.imageId).toBe("img-paris");
  });

  it("rejects a second start while already starting/started", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });
    await manager.startGame(room.code, "p1");
    await expect(manager.startGame(room.code, "p1")).rejects.toThrow(/Already started/);
  });

  it("lets host continue from reveal into the next round", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.submitGuess(room.code, "p1", { lat: 48.85, lng: 2.29 });
    expect(manager.getRoom(room.code)?.phase).toBe("reveal");

    const next = manager.continueReveal(room.code, "p1");
    expect(next.phase).toBe("round");
    expect(next.roundIndex).toBe(1);
    expect(next.roundLive).toBe(false);
  });

  it("auto-advances reveal after AFK timeout", async () => {
    vi.useFakeTimers();
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.submitGuess(room.code, "p1", { lat: 48.85, lng: 2.29 });
    expect(manager.getRoom(room.code)?.phase).toBe("reveal");

    await vi.advanceTimersByTimeAsync(60);
    expect(manager.getRoom(room.code)?.phase).toBe("round");
    expect(manager.getRoom(room.code)?.roundIndex).toBe(1);
  });

  it("starts the round timer only after view ready", async () => {
    vi.useFakeTimers();
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });
    manager.updateSettings(room.code, "p1", { timerSeconds: 30 });
    await manager.startGame(room.code, "p1");
    const loading = manager.getRoom(room.code)!;
    expect(loading.roundLive).toBe(false);
    expect(loading.endsAt).toBeNull();
    expect(() =>
      manager.submitGuess(room.code, "p1", { lat: 1, lng: 1 }),
    ).toThrow(/loading/i);

    manager.markViewReady(room.code, "p1");
    const live = manager.getRoom(room.code)!;
    expect(live.roundLive).toBe(true);
    expect(live.endsAt).not.toBeNull();
  });

  it("does not leak true coordinates during the round", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });
    await manager.startGame(room.code, "p1");
    const pub = manager.toPublic(manager.getRoom(room.code)!);
    expect(pub.phase).toBe("round");
    expect(pub.round?.imageId).toBe("img-paris");
    expect(pub.round?.live).toBe(false);
    expect(pub.lastReveal).toBeNull();
    expect(JSON.stringify(pub)).not.toContain("48.8584");
  });

  it("rejoins a mid-game player and restores membership", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.setReady(room.code, "p1", true);
    manager.setReady(room.code, "p2", true);
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.markViewReady(room.code, "p2");

    manager.leaveSocket("s2");
    const mid = manager.getRoom(room.code)!;
    expect(mid.players.get("p2")?.connected).toBe(false);
    expect(mid.phase).toBe("round");

    const again = manager.rejoinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2b",
      sessionSecret: "secret-p2-rotated",
      priorSecret: "secret-p2",
    });
    expect(again.players.get("p2")?.connected).toBe(true);
    expect(again.players.get("p2")?.socketId).toBe("s2b");
    expect(again.phase).toBe("round");
  });

  it("promotes host when the host disconnects mid-game", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.setReady(room.code, "p1", true);
    manager.setReady(room.code, "p2", true);
    await manager.startGame(room.code, "p1");

    manager.leaveSocket("s1");
    const mid = manager.getRoom(room.code)!;
    expect(mid.hostId).toBe("p2");
  });

  it("supports N teams and rejects invalid team ids", () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p3",
      nickname: "Cara",
      socketId: "s3",
      sessionSecret: "secret-p3",
    });

    manager.updateSettings(room.code, "p1", {
      teamsEnabled: true,
      teamCount: 3,
    });
    manager.setTeam(room.code, "p1", "t1");
    manager.setTeam(room.code, "p2", "t2");
    manager.setTeam(room.code, "p3", "t3");
    expect(() => manager.setTeam(room.code, "p1", "t4")).toThrow(/Invalid team/);

    const pub = manager.toPublic(manager.getRoom(room.code)!);
    expect(pub.teamScores).toHaveLength(3);
    expect(pub.teamScores.map((t) => t.teamId)).toEqual(["t1", "t2", "t3"]);

    manager.updateSettings(room.code, "p1", { teamCount: 2 });
    expect(manager.getRoom(room.code)?.players.get("p3")?.teamId).toBe("t1");
  });

  it("accepts custom timer seconds and clamps extremes", () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: true,
    });
    manager.updateSettings(room.code, "p1", { timerSeconds: 45 });
    expect(manager.getRoom(room.code)?.settings.timerSeconds).toBe(45);
    manager.updateSettings(room.code, "p1", { timerSeconds: 3 });
    expect(manager.getRoom(room.code)?.settings.timerSeconds).toBe(10);
    manager.updateSettings(room.code, "p1", { timerSeconds: 900 });
    expect(manager.getRoom(room.code)?.settings.timerSeconds).toBe(300);
  });
});

describe("seat ownership (ADR-009)", () => {
  let manager: RoomManager;

  afterEach(() => {
    manager?.dispose();
  });

  /** Two seats: host p1, guest p2 holding "secret-p2". */
  function roomWithTwoSeats() {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    return room;
  }

  it("rejects rejoin of an owned seat without the secret", () => {
    const room = roomWithTwoSeats();
    // Player ids are broadcast in room:state, so this is what an attacker knows.
    expect(() =>
      manager.rejoinRoom({
        code: room.code,
        playerId: "p2",
        nickname: "Impostor",
        socketId: "s-evil",
        sessionSecret: "attacker-secret",
      }),
    ).toThrow(/already in this room/i);
    expect(manager.getRoom(room.code)?.players.get("p2")?.nickname).toBe("Bob");
  });

  it("rejects rejoin with a wrong secret", () => {
    const room = roomWithTwoSeats();
    expect(() =>
      manager.rejoinRoom({
        code: room.code,
        playerId: "p2",
        nickname: "Impostor",
        socketId: "s-evil",
        sessionSecret: "attacker-secret",
        priorSecret: "not-the-right-secret",
      }),
    ).toThrow(/already in this room/i);
  });

  it("rejects join taking over an owned seat", () => {
    const room = roomWithTwoSeats();
    expect(() =>
      manager.joinRoom({
        code: room.code,
        playerId: "p2",
        nickname: "Impostor",
        socketId: "s-evil",
        sessionSecret: "attacker-secret",
      }),
    ).toThrow(/already in this room/i);
    expect(manager.getRoom(room.code)?.players.get("p2")?.socketId).toBe("s2");
  });

  it("rotates the secret when the real owner reclaims the seat", () => {
    const room = roomWithTwoSeats();
    manager.rejoinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2b",
      sessionSecret: "secret-p2-rotated",
      priorSecret: "secret-p2",
    });
    expect(manager.getRoom(room.code)?.players.get("p2")?.socketId).toBe("s2b");
    // Old secret must not work after rotation.
    expect(() =>
      manager.rejoinRoom({
        code: room.code,
        playerId: "p2",
        nickname: "Bob",
        socketId: "s2c",
        sessionSecret: "another",
        priorSecret: "secret-p2",
      }),
    ).toThrow(/already in this room/i);
  });

  it("never leaks session secret hashes in the public projection", () => {
    const room = roomWithTwoSeats();
    const pub = manager.toPublic(manager.getRoom(room.code)!);
    expect(JSON.stringify(pub)).not.toContain("sessionSecretHash");
    expect(JSON.stringify(pub)).not.toContain(
      hashSessionSecret("secret-p2"),
    );
  });
});

describe("sudden death", () => {
  let manager: RoomManager;

  afterEach(() => {
    manager?.dispose();
  });

  async function twoPlayerRoom(opts: {
    suddenDeath: boolean;
    timerSeconds: number;
  }) {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.setReady(room.code, "p1", true);
    manager.setReady(room.code, "p2", true);
    manager.updateSettings(room.code, "p1", {
      suddenDeath: opts.suddenDeath,
      timerSeconds: opts.timerSeconds,
    });
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.markViewReady(room.code, "p2");
    return room;
  }

  it("cuts the round timer to 20s once a player guesses", async () => {
    const room = await twoPlayerRoom({ suddenDeath: true, timerSeconds: 60 });

    const before = manager.getRoom(room.code)!.endsAt!;
    expect(before - Date.now()).toBeGreaterThan(20_000);

    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });

    const after = manager.getRoom(room.code)!.endsAt!;
    expect(after - Date.now()).toBeLessThanOrEqual(20_000);
    expect(after - Date.now()).toBeGreaterThan(19_000);
  });

  it("never extends the timer past its current value", async () => {
    const room = await twoPlayerRoom({ suddenDeath: true, timerSeconds: 5 });

    const before = manager.getRoom(room.code)!.endsAt!;
    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });
    const after = manager.getRoom(room.code)!.endsAt!;

    expect(after).toBe(before);
  });

  it("does nothing when suddenDeath is off", async () => {
    const room = await twoPlayerRoom({ suddenDeath: false, timerSeconds: 60 });

    const before = manager.getRoom(room.code)!.endsAt!;
    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });
    const after = manager.getRoom(room.code)!.endsAt!;

    expect(after).toBe(before);
  });

  it("starts a 20s countdown from an unlimited (off) timer", async () => {
    const room = await twoPlayerRoom({ suddenDeath: true, timerSeconds: 0 });

    expect(manager.getRoom(room.code)!.endsAt).toBeNull();
    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });

    const after = manager.getRoom(room.code)!.endsAt!;
    expect(after - Date.now()).toBeLessThanOrEqual(20_000);
    expect(after - Date.now()).toBeGreaterThan(19_000);
  });
});
