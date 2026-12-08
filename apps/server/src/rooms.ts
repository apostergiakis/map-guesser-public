import type {
  DifficultyId,
  GameLocation,
  GamePhase,
  GuessResult,
  LatLng,
  MapPresetId,
  MovementMode,
  PersonalGuessResult,
  PlayerPublic,
  PlayerRole,
  RoundHistoryEntry,
  RoomPublic,
  RoomSettings,
  TeamId,
  TeamScore,
  TimerSeconds,
} from "@map-guesser/shared";
import {
  DEFAULT_SETTINGS,
  RANKED_SETTINGS,
  MAX_PLAYED_IMAGE_IDS,
  REVEAL_AFK_MS,
  SUDDEN_DEATH_MS,
  clampTeamCount,
  clampTimerSeconds,
  clampTotalRounds,
  isValidTeamId,
  normalizeMapPreset,
  teamIdAt,
  teamIdsForCount,
  teamLabel,
  haversineKm,
  scoreFromDistanceKm,
  scoreScaleForPreset,
} from "@map-guesser/shared";
import { createHash, randomBytes } from "node:crypto";
import { asLatLng, resolvePlayableLocations } from "./mapillary.js";

const IDLE_MS = 30 * 60 * 1000;
export { REVEAL_AFK_MS };
/** Max wait for street-view readiness before starting the round timer anyway. */
export const ROUND_LOAD_MAX_MS = 20_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type RoomManagerDeps = {
  resolveLocations?: (
    preset: MapPresetId,
    count: number,
    accessToken: string | undefined,
    excludeImageIds?: ReadonlySet<string>,
    difficulty?: DifficultyId,
    seed?: string | null,
  ) => Promise<GameLocation[]>;
  revealAfkMs?: number;
  roundLoadMaxMs?: number;
  /** Set false in unit tests to avoid dangling intervals. */
  enableIdleSweep?: boolean;
  onRoomDeleted?: (code: string) => void;
  getRecentImageIds?: () => Set<string>;
  rememberImageIds?: (ids: string[]) => void;
};

export type Player = {
  id: string;
  nickname: string;
  teamId: TeamId;
  ready: boolean;
  connected: boolean;
  socketId: string | null;
  totalScore: number;
  role: PlayerRole;
  /** sha256 of the seat's session secret (ADR-009). Never sent to clients. */
  sessionSecretHash: string;
};

// ponytail: same three helpers exist in amplify/functions/shared/roomEngine.ts.
// Both engines must agree on the hash, so they stay byte-identical until the
// engines are consolidated into packages/shared (see docs/production-readiness.md A1).
export function generateSessionSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function verifySessionSecret(
  player: Pick<Player, "sessionSecretHash">,
  secret: string | null,
): boolean {
  if (!secret || !player.sessionSecretHash) return false;
  return player.sessionSecretHash === hashSessionSecret(secret);
}

/**
 * A seat with an owner may only be rebound by the holder of its current secret.
 * Without this, any room member could `room:rejoin` as another player — every
 * player id is broadcast in `room:state`.
 */
function requireSeatOwnership(player: Player, priorSecret: string | null): void {
  if (!player.sessionSecretHash) return; // unclaimed / pre-ADR-009 snapshot
  if (verifySessionSecret(player, priorSecret)) return;
  throw new Error(
    "That player is already in this room from another device — join with a new name",
  );
}

type Guess = {
  playerId: string;
  guess: LatLng | null;
};

export type Room = {
  code: string;
  hostId: string;
  phase: GamePhase;
  settings: RoomSettings;
  /** Competitive playlist — settings locked to RANKED_SETTINGS. */
  ranked: boolean;
  /** Daily Challenge — solo, locked settings, shared day seed. */
  daily: boolean;
  dayKey: string | null;
  players: Map<string, Player>;
  isSolo: boolean;
  locations: GameLocation[];
  roundIndex: number;
  guesses: Map<string, Guess>;
  endsAt: number | null;
  /** False until street view is ready (or load timeout). */
  roundLive: boolean;
  viewReady: Set<string>;
  lastReveal: { actual: LatLng; results: GuessResult[] } | null;
  roundHistory: RoundHistoryEntry[];
  /** Image ids already used in this room (survives rematch). */
  playedImageIds: string[];
  timerHandle: ReturnType<typeof setTimeout> | null;
  revealHandle: ReturnType<typeof setTimeout> | null;
  loadHandle: ReturnType<typeof setTimeout> | null;
  /** When the reveal phase will auto-advance — null outside "reveal". */
  revealEndsAt: number | null;
  lastActivityAt: number;
};

/** JSON-safe room snapshot for SQLite. */
export type RoomSnapshot = {
  code: string;
  hostId: string;
  phase: GamePhase;
  settings: RoomSettings;
  ranked?: boolean;
  daily?: boolean;
  dayKey?: string | null;
  players: Player[];
  isSolo: boolean;
  locations: GameLocation[];
  roundIndex: number;
  guesses: Guess[];
  endsAt: number | null;
  roundLive?: boolean;
  revealEndsAt?: number | null;
  lastReveal: { actual: LatLng; results: GuessResult[] } | null;
  roundHistory: RoundHistoryEntry[];
  playedImageIds?: string[];
  lastActivityAt: number;
};

function randomCode(length = 6): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

function clearTimers(room: Room): void {
  if (room.timerHandle) {
    clearTimeout(room.timerHandle);
    room.timerHandle = null;
  }
  if (room.revealHandle) {
    clearTimeout(room.revealHandle);
    room.revealHandle = null;
    room.revealEndsAt = null;
  }
  if (room.loadHandle) {
    clearTimeout(room.loadHandle);
    room.loadHandle = null;
  }
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private socketToPlayer = new Map<string, { roomCode: string; playerId: string }>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private readonly resolveLocations: NonNullable<RoomManagerDeps["resolveLocations"]>;
  private readonly revealAfkMs: number;
  private readonly roundLoadMaxMs: number;
  private readonly onRoomDeleted?: (code: string) => void;
  private readonly getRecentImageIds?: () => Set<string>;
  private readonly rememberImageIds?: (ids: string[]) => void;

  /** Resolves fresh on every call — a rotator spreads load across multiple keys. */
  private readonly getMapillaryToken: () => string | undefined;

  constructor(
    private readonly onRoomUpdate: (room: Room) => void,
    mapillaryToken: string | undefined | (() => string | undefined),
    deps: RoomManagerDeps = {},
  ) {
    this.getMapillaryToken =
      typeof mapillaryToken === "function"
        ? mapillaryToken
        : () => mapillaryToken;
    this.resolveLocations = deps.resolveLocations ?? resolvePlayableLocations;
    this.revealAfkMs = deps.revealAfkMs ?? REVEAL_AFK_MS;
    this.roundLoadMaxMs = deps.roundLoadMaxMs ?? ROUND_LOAD_MAX_MS;
    this.onRoomDeleted = deps.onRoomDeleted;
    this.getRecentImageIds = deps.getRecentImageIds;
    this.rememberImageIds = deps.rememberImageIds;
    if (deps.enableIdleSweep !== false) {
      this.idleTimer = setInterval(() => this.sweepIdle(), 60_000);
    }
  }

  dispose(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    for (const room of this.rooms.values()) {
      clearTimers(room);
    }
    this.rooms.clear();
    this.socketToPlayer.clear();
  }

  getRoom(code: string): Room | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  hasPlayerInRoom(code: string, playerId: string): boolean {
    const room = this.getRoom(code);
    return Boolean(room?.players.has(playerId));
  }

  getBinding(socketId: string) {
    return this.socketToPlayer.get(socketId);
  }

  serialize(room: Room): RoomSnapshot {
    return {
      code: room.code,
      hostId: room.hostId,
      phase: room.phase,
      settings: { ...room.settings },
      ranked: room.ranked,
      daily: room.daily,
      dayKey: room.dayKey,
      players: [...room.players.values()].map((p) => ({
        ...p,
        socketId: null,
        connected: false,
      })),
      isSolo: room.isSolo,
      locations: room.locations.map((l) => ({ ...l })),
      roundIndex: room.roundIndex,
      guesses: [...room.guesses.values()].map((g) => ({ ...g })),
      endsAt: room.endsAt,
      roundLive: room.roundLive,
      revealEndsAt: room.revealEndsAt,
      lastReveal: room.lastReveal
        ? {
            actual: { ...room.lastReveal.actual },
            results: room.lastReveal.results.map((r) => ({ ...r })),
          }
        : null,
      roundHistory: room.roundHistory.map((h) => ({
        index: h.index,
        actual: { ...h.actual },
        imageId: h.imageId,
        results: h.results.map((r) => ({
          ...r,
          guess: r.guess ? { ...r.guess } : null,
        })),
      })),
      playedImageIds: [...room.playedImageIds],
      lastActivityAt: room.lastActivityAt,
    };
  }

  hydrateFromSnapshots(snapshots: RoomSnapshot[]): void {
    for (const snap of snapshots) {
      if (this.rooms.has(snap.code)) continue;
      const room: Room = {
        code: snap.code,
        hostId: snap.hostId,
        phase: snap.phase === "starting" ? "lobby" : snap.phase,
        settings: {
          ...DEFAULT_SETTINGS,
          ...snap.settings,
          movement: snap.settings.movement ?? "classic",
          difficulty: snap.settings.difficulty ?? "normal",
        },
        ranked: Boolean(snap.ranked),
        daily: Boolean(snap.daily),
        dayKey: snap.daily ? snap.dayKey ?? null : null,
        players: new Map(
          snap.players.map((p) => [
            p.id,
            {
              ...p,
              role: p.role === "queued" ? "queued" : "active",
              connected: false,
              socketId: null,
              // Pre-ADR-009 snapshots have no hash — seat is claimable once.
              sessionSecretHash: p.sessionSecretHash ?? "",
            },
          ]),
        ),
        isSolo: snap.isSolo,
        locations: snap.locations,
        roundIndex: snap.roundIndex,
        guesses: new Map(snap.guesses.map((g) => [g.playerId, g])),
        endsAt: snap.endsAt,
        roundLive:
          snap.roundLive ??
          (snap.phase === "round"
            ? snap.endsAt != null || (snap.settings.timerSeconds ?? 0) === 0
            : false),
        viewReady: new Set(),
        lastReveal: snap.lastReveal,
        roundHistory: (snap.roundHistory ?? []).map((h) => ({
          index: h.index,
          actual: h.actual ?? { lat: 0, lng: 0 },
          imageId: h.imageId ?? null,
          results: h.results.map((r) => ({ ...r })),
        })),
        playedImageIds: [...(snap.playedImageIds ?? [])],
        timerHandle: null,
        revealHandle: null,
        loadHandle: null,
        revealEndsAt: snap.phase === "reveal" ? snap.revealEndsAt ?? null : null,
        lastActivityAt: snap.lastActivityAt,
      };
      this.rooms.set(room.code, room);
      this.restoreTimers(room);
    }
  }

  private restoreTimers(room: Room): void {
    if (room.phase === "round" && !room.roundLive) {
      room.loadHandle = setTimeout(() => {
        if (room.phase === "round" && !room.roundLive) this.armRound(room);
      }, this.roundLoadMaxMs);
    } else if (room.phase === "round" && room.endsAt && room.endsAt > Date.now()) {
      const ms = room.endsAt - Date.now();
      room.timerHandle = setTimeout(() => {
        if (room.phase === "round") this.revealRound(room);
      }, ms);
    } else if (room.phase === "round" && room.endsAt && room.endsAt <= Date.now()) {
      this.revealRound(room);
    } else if (room.phase === "reveal") {
      room.revealEndsAt = Date.now() + this.revealAfkMs;
      room.revealHandle = setTimeout(() => {
        if (room.phase === "reveal") this.advanceFromReveal(room);
      }, this.revealAfkMs);
    }
  }

  createRoom(opts: {
    playerId: string;
    nickname: string;
    socketId: string;
    sessionSecret: string;
    isSolo?: boolean;
    ranked?: boolean;
    daily?: boolean;
    dayKey?: string | null;
  }): Room {
    let code = randomCode();
    while (this.rooms.has(code)) code = randomCode();

    const daily = Boolean(opts.daily);
    const ranked = Boolean(opts.ranked) && !daily;
    const locked = ranked || daily;

    const player: Player = {
      id: opts.playerId,
      nickname: opts.nickname.trim().slice(0, 20) || "Player",
      teamId: null,
      ready: opts.isSolo || daily ? true : false,
      connected: true,
      socketId: opts.socketId,
      totalScore: 0,
      role: "active",
      sessionSecretHash: hashSessionSecret(opts.sessionSecret),
    };

    const room: Room = {
      code,
      hostId: opts.playerId,
      phase: "lobby",
      settings: locked ? { ...RANKED_SETTINGS } : { ...DEFAULT_SETTINGS },
      ranked,
      daily,
      dayKey: daily ? opts.dayKey ?? null : null,
      players: new Map([[opts.playerId, player]]),
      isSolo: Boolean(opts.isSolo) || daily,
      locations: [],
      roundIndex: 0,
      guesses: new Map(),
      endsAt: null,
      roundLive: false,
      viewReady: new Set(),
      lastReveal: null,
      roundHistory: [],
      playedImageIds: [],
      timerHandle: null,
      revealHandle: null,
      loadHandle: null,
      revealEndsAt: null,
      lastActivityAt: Date.now(),
    };

    this.rooms.set(code, room);
    this.socketToPlayer.set(opts.socketId, { roomCode: code, playerId: opts.playerId });
    this.touch(room);
    return room;
  }

  joinRoom(opts: {
    code: string;
    playerId: string;
    nickname: string;
    socketId: string;
    sessionSecret: string;
    /** Secret already held for this seat, when reclaiming it. */
    priorSecret?: string | null;
  }): Room {
    const room = this.getRoom(opts.code);
    if (!room) throw new Error("Room not found");
    if (room.isSolo) throw new Error("Cannot join a solo game");
    if (room.daily) throw new Error("Daily Challenge is solo only");
    if (room.ranked && room.phase !== "lobby") {
      throw new Error("Game already started");
    }
    const midMatch =
      room.phase === "round" ||
      room.phase === "reveal" ||
      room.phase === "final" ||
      room.phase === "starting";
    if (room.phase !== "lobby" && !midMatch) {
      throw new Error("Game already started");
    }
    if (room.players.size >= 16) throw new Error("Room is full");

    const existing = room.players.get(opts.playerId);
    if (existing) {
      requireSeatOwnership(existing, opts.priorSecret ?? null);
      if (existing.socketId && existing.socketId !== opts.socketId) {
        this.socketToPlayer.delete(existing.socketId);
      }
      existing.nickname = opts.nickname.trim().slice(0, 20) || existing.nickname;
      existing.connected = true;
      existing.socketId = opts.socketId;
      existing.sessionSecretHash = hashSessionSecret(opts.sessionSecret);
    } else {
      const role: PlayerRole = room.phase === "lobby" ? "active" : "queued";
      room.players.set(opts.playerId, {
        id: opts.playerId,
        nickname: opts.nickname.trim().slice(0, 20) || "Player",
        teamId: room.settings.teamsEnabled ? teamIdAt(1) : null,
        ready: false,
        connected: true,
        socketId: opts.socketId,
        totalScore: 0,
        role,
        sessionSecretHash: hashSessionSecret(opts.sessionSecret),
      });
    }

    this.socketToPlayer.set(opts.socketId, {
      roomCode: room.code,
      playerId: opts.playerId,
    });
    this.touch(room);
    return room;
  }

  /** Rebind an existing member after refresh / disconnect (any phase). */
  rejoinRoom(opts: {
    code: string;
    playerId: string;
    nickname: string;
    socketId: string;
    sessionSecret: string;
    /** Secret already held for this seat — required once the seat has an owner. */
    priorSecret?: string | null;
  }): Room {
    const room = this.getRoom(opts.code);
    if (!room) throw new Error("Room not found");
    const existing = room.players.get(opts.playerId);
    if (!existing) {
      throw new Error(
        "Not a member of this room — ask for a new invite or join from lobby",
      );
    }
    requireSeatOwnership(existing, opts.priorSecret ?? null);

    if (existing.socketId && existing.socketId !== opts.socketId) {
      this.socketToPlayer.delete(existing.socketId);
    }
    existing.nickname = opts.nickname.trim().slice(0, 20) || existing.nickname;
    existing.connected = true;
    existing.socketId = opts.socketId;
    existing.sessionSecretHash = hashSessionSecret(opts.sessionSecret);
    this.socketToPlayer.set(opts.socketId, {
      roomCode: room.code,
      playerId: opts.playerId,
    });
    // Must reload street view on the new client before counting as ready.
    if (room.phase === "round" && !room.roundLive) {
      room.viewReady.delete(opts.playerId);
    }

    this.ensureHostConnected(room);
    this.touch(room);
    return room;
  }

  leaveSocket(socketId: string): Room | null {
    const binding = this.socketToPlayer.get(socketId);
    if (!binding) return null;
    this.socketToPlayer.delete(socketId);

    const room = this.getRoom(binding.roomCode);
    if (!room) return null;

    const player = room.players.get(binding.playerId);
    if (!player) return null;

    player.connected = false;
    player.socketId = null;
    this.touch(room);

    if (room.phase === "lobby") {
      room.players.delete(binding.playerId);
      if (room.players.size === 0) {
        this.destroyRoom(room.code);
        return null;
      }
      if (room.hostId === binding.playerId) {
        this.ensureHostConnected(room);
        if (![...room.players.values()].some((p) => p.connected)) {
          this.destroyRoom(room.code);
          return null;
        }
      }
    } else {
      if (room.hostId === binding.playerId) {
        this.ensureHostConnected(room);
      }
      if (room.phase === "round" && !room.roundLive) {
        room.viewReady.delete(binding.playerId);
        const connected = [...room.players.values()].filter((p) => p.connected);
        if (
          connected.length > 0 &&
          connected.every((p) => room.viewReady.has(p.id))
        ) {
          this.armRound(room);
          return room;
        }
      }
      const anyConnected = [...room.players.values()].some((p) => p.connected);
      if (!anyConnected) {
        this.destroyRoom(room.code);
        return null;
      }
    }

    return room;
  }

  updateSettings(
    code: string,
    playerId: string,
    patch: Partial<{
      mapPreset: MapPresetId;
      timerSeconds: TimerSeconds;
      teamsEnabled: boolean;
      teamCount: number;
      totalRounds: number;
      movement: MovementMode;
      difficulty: DifficultyId;
      suddenDeath: boolean;
    }>,
  ): Room {
    const room = this.requireHost(code, playerId);
    if (room.phase !== "lobby") throw new Error("Settings locked after start");
    if (room.ranked || room.daily) throw new Error("Competitive settings are locked");

    room.settings.mapPreset = "world";
    if (patch.timerSeconds !== undefined) {
      room.settings.timerSeconds = clampTimerSeconds(patch.timerSeconds);
    }
    if (patch.totalRounds !== undefined) {
      room.settings.totalRounds = clampTotalRounds(patch.totalRounds);
    }
    if (patch.movement) room.settings.movement = patch.movement;
    if (patch.difficulty) {
      room.settings.difficulty = patch.difficulty;
      // Sensible defaults when switching difficulty; host can still override.
      if (patch.difficulty === "easy") room.settings.movement = "classic";
      if (patch.difficulty === "hard") room.settings.movement = "noMove";
    }
    if (patch.teamCount !== undefined) {
      room.settings.teamCount = clampTeamCount(patch.teamCount);
      const valid = new Set(teamIdsForCount(room.settings.teamCount));
      for (const p of room.players.values()) {
        if (p.teamId && !valid.has(p.teamId)) p.teamId = teamIdAt(1);
      }
    }
    if (patch.teamsEnabled !== undefined) {
      room.settings.teamsEnabled = patch.teamsEnabled;
      for (const p of room.players.values()) {
        if (!patch.teamsEnabled) p.teamId = null;
        else if (!p.teamId) p.teamId = teamIdAt(1);
      }
    }
    if (patch.suddenDeath !== undefined) {
      room.settings.suddenDeath = patch.suddenDeath;
    }
    this.touch(room);
    return room;
  }

  setReady(code: string, playerId: string, ready: boolean): Room {
    const room = this.requireRoom(code);
    if (room.phase !== "lobby") throw new Error("Not in lobby");
    const player = room.players.get(playerId);
    if (!player) throw new Error("Player not in room");
    player.ready = ready;
    this.touch(room);
    return room;
  }

  setTeam(code: string, playerId: string, teamId: TeamId): Room {
    const room = this.requireRoom(code);
    if (room.phase !== "lobby") throw new Error("Not in lobby");
    if (!room.settings.teamsEnabled) throw new Error("Teams disabled");
    if (!isValidTeamId(teamId, room.settings.teamCount)) {
      throw new Error("Invalid team");
    }
    const player = room.players.get(playerId);
    if (!player) throw new Error("Player not in room");
    player.teamId = teamId;
    this.touch(room);
    return room;
  }

  async startGame(code: string, playerId: string): Promise<Room> {
    const room = this.requireHost(code, playerId);
    if (room.phase === "starting") {
      throw new Error("Game is already starting");
    }
    if (room.phase !== "lobby") throw new Error("Already started");

    const connected = [...room.players.values()].filter((p) => p.connected);
    if (connected.length === 0) throw new Error("No players");
    if (!room.isSolo) {
      const notReady = connected.filter((p) => !p.ready && p.id !== room.hostId);
      if (notReady.length > 0) throw new Error("Not all players are ready");
    }

    for (const p of room.players.values()) {
      p.totalScore = 0;
      p.ready = false;
    }

    room.phase = "starting";
    room.lastReveal = null;
    room.roundHistory = [];
    room.guesses.clear();
    room.endsAt = null;
    this.touch(room);

    try {
      const mapillaryToken = this.getMapillaryToken();
      const exclude = new Set<string>([
        ...(this.getRecentImageIds?.() ?? []),
        ...room.playedImageIds,
      ]);
      room.locations = await this.resolveLocations(
        room.settings.mapPreset,
        room.settings.totalRounds,
        mapillaryToken,
        exclude,
        room.settings.difficulty,
        room.daily ? room.dayKey : null,
      );
      if (room.locations.length === 0) {
        room.phase = "lobby";
        this.touch(room);
        throw new Error("Could not resolve any playable locations");
      }

      const withImagery = room.locations.filter((l) => l.imageId).length;
      if (withImagery === 0 && mapillaryToken) {
        room.phase = "lobby";
        this.touch(room);
        throw new Error(
          "No Mapillary coverage found for this map — try another preset or check your token",
        );
      }

      const played = room.locations
        .map((l) => l.imageId)
        .filter((id): id is string => Boolean(id));
      this.rememberImageIds?.(played);
      const nextPlayed = [...room.playedImageIds];
      for (const id of played) {
        if (!nextPlayed.includes(id)) nextPlayed.push(id);
      }
      room.playedImageIds =
        nextPlayed.length > MAX_PLAYED_IMAGE_IDS
          ? nextPlayed.slice(nextPlayed.length - MAX_PLAYED_IMAGE_IDS)
          : nextPlayed;

      room.roundIndex = 0;
      this.beginRound(room);
      return room;
    } catch (err) {
      if (room.phase === "starting") {
        room.phase = "lobby";
        this.touch(room);
      }
      throw err;
    }
  }

  rematch(code: string, playerId: string): Room {
    const room = this.requireHost(code, playerId);
    if (room.phase !== "final") throw new Error("Rematch only after game ends");
    clearTimers(room);
    room.phase = "lobby";
    room.locations = [];
    room.roundIndex = 0;
    room.guesses.clear();
    room.endsAt = null;
    room.lastReveal = null;
    room.roundHistory = [];
    for (const p of room.players.values()) {
      p.totalScore = 0;
      p.ready = room.isSolo;
      p.role = "active";
    }
    this.touch(room);
    return room;
  }

  submitGuess(
    code: string,
    playerId: string,
    guess: LatLng | null,
  ): { room: Room; result: PersonalGuessResult } {
    const room = this.requireRoom(code);
    if (room.phase !== "round") throw new Error("Not in a round");
    if (!room.roundLive) throw new Error("Street view still loading");
    const player = room.players.get(playerId);
    if (!player) throw new Error("Player not in room");
    if (player.role === "queued") {
      throw new Error("Spectating — you play starting next round");
    }

    if (room.guesses.has(playerId)) {
      const existing = room.guesses.get(playerId)!;
      return { room, result: this.scoreGuess(room, existing.guess) };
    }

    room.guesses.set(playerId, { playerId, guess });
    const result = this.scoreGuess(room, guess);
    this.applySuddenDeath(room);
    this.touch(room);

    if (this.allConnectedGuessed(room)) {
      this.revealRound(room);
    }
    return { room, result };
  }

  /** Client finished loading this round's street view (or gave up). */
  markViewReady(code: string, playerId: string): Room {
    const room = this.requireRoom(code);
    if (room.phase !== "round" || room.roundLive) return room;
    const player = room.players.get(playerId);
    if (!player) throw new Error("Player not in room");
    if (player.role === "queued") return room;

    room.viewReady.add(playerId);
    this.touch(room);

    const connected = [...room.players.values()].filter(
      (p) => p.connected && p.role !== "queued",
    );
    const allReady =
      connected.length > 0 && connected.every((p) => room.viewReady.has(p.id));
    if (allReady) this.armRound(room);
    return room;
  }

  continueReveal(code: string, playerId: string): Room {
    const room = this.requireRoom(code);
    if (room.phase !== "reveal") throw new Error("Not in reveal");
    if (!room.isSolo && room.hostId !== playerId) {
      throw new Error("Only the host can continue");
    }
    clearTimers(room);
    this.advanceFromReveal(room);
    return room;
  }

  toPublic(room: Room): RoomPublic {
    const current = room.locations[room.roundIndex];
    const next = room.locations[room.roundIndex + 1];
    const nextImageId =
      room.phase === "reveal" ? (next?.imageId ?? null) : null;
    return {
      code: room.code,
      hostId: room.hostId,
      phase: room.phase,
      settings: {
        ...room.settings,
        mapPreset: normalizeMapPreset(room.settings.mapPreset),
      },
      players: [...room.players.values()].map(
        (p): PlayerPublic => ({
          id: p.id,
          nickname: p.nickname,
          teamId: p.teamId,
          ready: p.ready,
          connected: p.connected,
          totalScore: p.totalScore,
          role: p.role === "queued" ? "queued" : "active",
        }),
      ),
      round:
        room.phase === "round" || room.phase === "reveal"
          ? {
              index: room.roundIndex,
              totalRounds: room.settings.totalRounds,
              imageId: current?.imageId ?? null,
              nextImageId,
              endsAt: room.endsAt,
              live: room.phase === "reveal" ? true : room.roundLive,
              guessedPlayerIds: [...room.guesses.keys()],
            }
          : null,
      lastReveal: room.lastReveal,
      roundHistory: room.roundHistory,
      teamScores: this.teamScores(room),
      isSolo: room.isSolo,
      ranked: Boolean(room.ranked),
      daily: Boolean(room.daily),
      dayKey: room.daily ? room.dayKey ?? null : null,
      nextDeadlineAt:
        room.phase === "reveal" ? room.revealEndsAt : room.endsAt,
    };
  }

  private ensureHostConnected(room: Room): void {
    const host = room.players.get(room.hostId);
    if (host?.connected) return;
    const next = [...room.players.values()].find(
      (p) => p.connected && p.role !== "queued",
    );
    if (next) room.hostId = next.id;
  }

  private beginRound(room: Room): void {
    clearTimers(room);
    for (const p of room.players.values()) {
      if (p.role === "queued") p.role = "active";
    }
    room.phase = "round";
    room.guesses.clear();
    room.lastReveal = null;
    room.roundLive = false;
    room.viewReady = new Set();
    room.endsAt = null;

    const loc = room.locations[room.roundIndex];
    // Nothing to wait for — start immediately.
    if (!loc?.imageId) {
      this.armRound(room);
      return;
    }

    room.loadHandle = setTimeout(() => {
      if (room.phase === "round" && !room.roundLive) this.armRound(room);
    }, this.roundLoadMaxMs);

    this.touch(room);
  }

  private armRound(room: Room): void {
    if (room.phase !== "round" || room.roundLive) return;
    if (room.loadHandle) {
      clearTimeout(room.loadHandle);
      room.loadHandle = null;
    }

    room.roundLive = true;

    if (room.settings.timerSeconds > 0) {
      room.endsAt = Date.now() + room.settings.timerSeconds * 1000;
      room.timerHandle = setTimeout(() => {
        if (room.phase === "round") this.revealRound(room);
      }, room.settings.timerSeconds * 1000);
    } else {
      room.endsAt = null;
    }

    this.touch(room);
  }

  /** Sudden Death: once someone guesses, cut the remaining time to the floor — never extend it. */
  private applySuddenDeath(room: Room): void {
    if (!room.settings.suddenDeath) return;
    if (room.phase !== "round" || !room.roundLive) return;
    const remaining = room.endsAt ? room.endsAt - Date.now() : Infinity;
    if (remaining <= SUDDEN_DEATH_MS) return;

    if (room.timerHandle) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    room.endsAt = Date.now() + SUDDEN_DEATH_MS;
    room.timerHandle = setTimeout(() => {
      if (room.phase === "round") this.revealRound(room);
    }, SUDDEN_DEATH_MS);
  }

  private revealRound(room: Room): void {
    if (room.phase !== "round") return;
    clearTimers(room);
    room.roundLive = false;
    room.viewReady.clear();

    const loc = room.locations[room.roundIndex];
    const actual = asLatLng(loc);
    const scale = scoreScaleForPreset(
      room.settings.mapPreset,
      room.settings.difficulty,
    );
    const results: GuessResult[] = [];

    for (const player of room.players.values()) {
      if (player.role === "queued") {
        results.push({
          playerId: player.id,
          nickname: player.nickname,
          teamId: player.teamId,
          guess: null,
          distanceKm: null,
          score: 0,
        });
        continue;
      }
      const g = room.guesses.get(player.id);
      const guess = g?.guess ?? null;
      let distanceKm: number | null = null;
      let score = 0;
      if (guess) {
        distanceKm = haversineKm(actual, guess);
        score = scoreFromDistanceKm(distanceKm, scale);
      }
      player.totalScore += score;
      results.push({
        playerId: player.id,
        nickname: player.nickname,
        teamId: player.teamId,
        guess,
        distanceKm,
        score,
      });
    }

    results.sort((a, b) => b.score - a.score);
    room.lastReveal = { actual, results };
    room.roundHistory.push({
      index: room.roundIndex,
      actual: { ...actual },
      imageId: loc?.imageId ?? null,
      results: results.map((r) => ({
        ...r,
        guess: r.guess ? { ...r.guess } : null,
      })),
    });
    room.phase = "reveal";
    room.endsAt = null;
    room.revealEndsAt = Date.now() + this.revealAfkMs;
    this.touch(room);

    room.revealHandle = setTimeout(() => {
      if (room.phase === "reveal") this.advanceFromReveal(room);
    }, this.revealAfkMs);
  }

  private advanceFromReveal(room: Room): void {
    if (room.phase !== "reveal") return;
    clearTimers(room);
    const snapshot = room.lastReveal;
    room.roundIndex += 1;
    if (
      room.roundIndex >= room.settings.totalRounds ||
      room.roundIndex >= room.locations.length
    ) {
      room.phase = "final";
      if (snapshot) room.lastReveal = snapshot;
      this.touch(room);
    } else {
      this.beginRound(room);
    }
  }

  private scoreGuess(room: Room, guess: LatLng | null): PersonalGuessResult {
    const loc = room.locations[room.roundIndex];
    if (!loc) return { guess, distanceKm: null, score: 0 };
    if (!guess) return { guess: null, distanceKm: null, score: 0 };
    const actual = asLatLng(loc);
    const scale = scoreScaleForPreset(
      room.settings.mapPreset,
      room.settings.difficulty,
    );
    const distanceKm = haversineKm(actual, guess);
    return {
      guess,
      distanceKm,
      score: scoreFromDistanceKm(distanceKm, scale),
    };
  }

  private allConnectedGuessed(room: Room): boolean {
    const connected = [...room.players.values()].filter(
      (p) => p.connected && p.role !== "queued",
    );
    return (
      connected.length > 0 && connected.every((p) => room.guesses.has(p.id))
    );
  }

  private teamScores(room: Room): TeamScore[] {
    if (!room.settings.teamsEnabled) return [];
    const ids = teamIdsForCount(room.settings.teamCount);
    const totals = Object.fromEntries(ids.map((id) => [id, 0])) as Record<
      string,
      number
    >;
    for (const p of room.players.values()) {
      if (p.teamId && p.teamId in totals) {
        totals[p.teamId]! += p.totalScore;
      }
    }
    return ids.map((id) => ({
      teamId: id,
      name: teamLabel(id),
      score: totals[id] ?? 0,
    }));
  }

  private requireRoom(code: string): Room {
    const room = this.getRoom(code);
    if (!room) throw new Error("Room not found");
    return room;
  }

  private requireHost(code: string, playerId: string): Room {
    const room = this.requireRoom(code);
    if (room.hostId !== playerId) throw new Error("Only the host can do that");
    return room;
  }

  private touch(room: Room): void {
    room.lastActivityAt = Date.now();
    this.onRoomUpdate(room);
  }

  /** Force-remove a room (admin / tests). */
  forceDeleteRoom(code: string): void {
    this.destroyRoom(code.toUpperCase());
  }

  private destroyRoom(code: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    clearTimers(room);
    for (const [socketId, binding] of this.socketToPlayer) {
      if (binding.roomCode === code) this.socketToPlayer.delete(socketId);
    }
    this.rooms.delete(code);
    this.onRoomDeleted?.(code);
  }

  private sweepIdle(): void {
    const now = Date.now();
    for (const room of [...this.rooms.values()]) {
      if (now - room.lastActivityAt > IDLE_MS) {
        this.destroyRoom(room.code);
      }
    }
  }
}
