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
  MAX_PLAYED_IMAGE_IDS,
  RANKED_SETTINGS,
  REVEAL_AFK_MS,
  SUDDEN_DEATH_MS,
  clampTeamCount,
  clampTimerSeconds,
  clampTotalRounds,
  haversineKm,
  isValidTeamId,
  normalizeMapPreset,
  pickLocations,
  pickLocationsForSeed,
  scoreFromDistanceKm,
  scoreScaleForPreset,
  teamIdAt,
  teamIdsForCount,
  teamLabel,
} from "@map-guesser/shared";
import { createHash, randomBytes } from "node:crypto";

export const IDLE_MS = 30 * 60 * 1000;
export { REVEAL_AFK_MS };
export const ROUND_LOAD_MAX_MS = 20_000;
/** Mark player away if no heartbeat within this window. */
export const PRESENCE_STALE_MS = 45_000;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type TimerKind = "load" | "round" | "reveal";

export type Player = {
  id: string;
  nickname: string;
  teamId: TeamId;
  ready: boolean;
  connected: boolean;
  totalScore: number;
  /** Mid-match joiners spectate until promoted at beginRound. */
  role: PlayerRole;
  lastSeenAt: number;
  /** SHA-256 hex of session secret; never exposed in RoomPublic. */
  sessionSecretHash: string;
};

type Guess = {
  playerId: string;
  guess: LatLng | null;
};

export type RoomState = {
  code: string;
  hostId: string;
  phase: GamePhase;
  settings: RoomSettings;
  players: Player[];
  isSolo: boolean;
  /** Competitive playlist — settings locked to RANKED_SETTINGS. */
  ranked: boolean;
  /** Daily Challenge — solo, locked settings, shared day seed. */
  daily: boolean;
  /** UTC `YYYY-MM-DD` frozen on create when `daily`. */
  dayKey: string | null;
  locations: GameLocation[];
  roundIndex: number;
  guesses: Guess[];
  endsAt: number | null;
  roundLive: boolean;
  viewReady: string[];
  lastReveal: { actual: LatLng; results: GuessResult[] } | null;
  roundHistory: RoundHistoryEntry[];
  /** Image ids already used in this room (survives rematch). */
  playedImageIds: string[];
  lastActivityAt: number;
  timerKind: TimerKind | null;
  timerDeadline: number | null;
};

export function generateSessionSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function verifySessionSecret(
  player: Player,
  secret: string | null | undefined,
): boolean {
  if (!secret || !player.sessionSecretHash) return false;
  return player.sessionSecretHash === hashSessionSecret(secret);
}

function touchPresence(player: Player, now = Date.now()): void {
  player.lastSeenAt = now;
  player.connected = true;
}

function randomCode(length = 6): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

function asLatLng(loc: GameLocation | undefined): LatLng {
  return { lat: loc?.lat ?? 0, lng: loc?.lng ?? 0 };
}

function findPlayer(room: RoomState, playerId: string): Player | undefined {
  return room.players.find((p) => p.id === playerId);
}

function isActivePlayer(player: Player): boolean {
  return player.role !== "queued";
}

function promoteQueuedPlayers(room: RoomState): void {
  for (const p of room.players) {
    if (p.role === "queued") p.role = "active";
  }
}

function activeConnected(room: RoomState): Player[] {
  return room.players.filter((p) => p.connected && isActivePlayer(p));
}

function clearDeadline(room: RoomState): void {
  room.timerKind = null;
  room.timerDeadline = null;
}

function touch(room: RoomState, now = Date.now()): void {
  room.lastActivityAt = now;
}

function ensureHostConnected(room: RoomState): void {
  const host = findPlayer(room, room.hostId);
  if (host?.connected) return;
  const next = room.players.find(
    (p) => p.connected && isActivePlayer(p),
  );
  if (next) room.hostId = next.id;
}

function requireRoom(room: RoomState): RoomState {
  return room;
}

function requireHost(room: RoomState, playerId: string): RoomState {
  if (room.hostId !== playerId) throw new Error("Only the host can do that");
  return room;
}

/** Mark stale players disconnected; returns true if anything changed. */
export function applyPresence(room: RoomState, now = Date.now()): boolean {
  let changed = false;
  for (const p of room.players) {
    if (!p.connected) continue;
    const last = p.lastSeenAt || room.lastActivityAt;
    if (now - last > PRESENCE_STALE_MS) {
      p.connected = false;
      changed = true;
    }
  }
  if (changed) ensureHostConnected(room);
  return changed;
}

export function heartbeat(
  room: RoomState,
  playerId: string,
  now = Date.now(),
): RoomState {
  requireRoom(room);
  const player = findPlayer(room, playerId);
  if (!player) throw new Error("Player not in room");
  touchPresence(player, now);
  touch(room, now);
  return room;
}

function teamScores(room: RoomState): TeamScore[] {
  if (!room.settings.teamsEnabled) return [];
  const ids = teamIdsForCount(room.settings.teamCount);
  const totals = Object.fromEntries(
    ids.map((id: string) => [id, 0]),
  ) as Record<string, number>;
  for (const p of room.players) {
    if (p.teamId && p.teamId in totals) {
      totals[p.teamId]! += p.totalScore;
    }
  }
  return ids.map((id: string) => ({
    teamId: id,
    name: teamLabel(id),
    score: totals[id] ?? 0,
  }));
}

function scoreGuess(room: RoomState, guess: LatLng | null): PersonalGuessResult {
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

function allConnectedGuessed(room: RoomState): boolean {
  const connected = activeConnected(room);
  return (
    connected.length > 0 &&
    connected.every((p) => room.guesses.some((g) => g.playerId === p.id))
  );
}

function armRound(room: RoomState, now = Date.now()): void {
  if (room.phase !== "round" || room.roundLive) return;
  clearDeadline(room);
  room.roundLive = true;

  if (room.settings.timerSeconds > 0) {
    room.endsAt = now + room.settings.timerSeconds * 1000;
    room.timerKind = "round";
    room.timerDeadline = room.endsAt;
  } else {
    room.endsAt = null;
  }

  touch(room, now);
}

/** Sudden Death: once someone guesses, cut the remaining time to the floor — never extend it. */
function applySuddenDeath(room: RoomState, now = Date.now()): void {
  if (!room.settings.suddenDeath) return;
  if (room.phase !== "round" || !room.roundLive) return;
  const remaining = room.endsAt ? room.endsAt - now : Infinity;
  if (remaining <= SUDDEN_DEATH_MS) return;

  room.endsAt = now + SUDDEN_DEATH_MS;
  room.timerKind = "round";
  room.timerDeadline = room.endsAt;
}

function revealRound(room: RoomState, now = Date.now()): void {
  if (room.phase !== "round") return;
  clearDeadline(room);
  room.roundLive = false;
  room.viewReady = [];

  const loc = room.locations[room.roundIndex];
  const actual = asLatLng(loc);
  const scale = scoreScaleForPreset(
    room.settings.mapPreset,
    room.settings.difficulty,
  );
  const results: GuessResult[] = [];

  for (const player of room.players) {
    if (!isActivePlayer(player)) {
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
    const g = room.guesses.find((x) => x.playerId === player.id);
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
  touch(room, now);

  room.timerKind = "reveal";
  room.timerDeadline = now + REVEAL_AFK_MS;
}

function advanceFromReveal(room: RoomState, now = Date.now()): void {
  if (room.phase !== "reveal") return;
  clearDeadline(room);
  const snapshot = room.lastReveal;
  room.roundIndex += 1;
  if (
    room.roundIndex >= room.settings.totalRounds ||
    room.roundIndex >= room.locations.length
  ) {
    room.phase = "final";
    if (snapshot) room.lastReveal = snapshot;
    touch(room, now);
  } else {
    beginRound(room, now);
  }
}

function beginRound(room: RoomState, now = Date.now()): void {
  clearDeadline(room);
  promoteQueuedPlayers(room);
  room.phase = "round";
  room.guesses = [];
  room.lastReveal = null;
  room.roundLive = false;
  room.viewReady = [];
  room.endsAt = null;

  const loc = room.locations[room.roundIndex];
  if (!loc?.imageId) {
    armRound(room, now);
    return;
  }

  room.timerKind = "load";
  room.timerDeadline = now + ROUND_LOAD_MAX_MS;
  touch(room, now);
}

export function applyDueTimers(room: RoomState, now = Date.now()): boolean {
  if (!room.timerKind || room.timerDeadline == null) return false;
  if (now < room.timerDeadline) return false;

  const kind = room.timerKind;
  room.timerKind = null;
  room.timerDeadline = null;

  switch (kind) {
    case "load":
      armRound(room, now);
      return true;
    case "round":
      revealRound(room, now);
      return true;
    case "reveal":
      advanceFromReveal(room, now);
      return true;
    default:
      return false;
  }
}

/** Apply due timers + presence sweep. */
export function tickRoom(room: RoomState, now = Date.now()): boolean {
  const timed = applyDueTimers(room, now);
  const presence = applyPresence(room, now);
  return timed || presence;
}

export function isIdle(room: RoomState, now = Date.now()): boolean {
  return now - room.lastActivityAt > IDLE_MS;
}

export function resolveLocationsOffline(
  preset: MapPresetId,
  count: number,
  difficulty: DifficultyId = "normal",
  seed?: string | null,
): GameLocation[] {
  const picked = seed
    ? pickLocationsForSeed(preset, count, seed, difficulty)
    : pickLocations(preset, count, Math.random, difficulty);
  return picked.map((loc: { lat: number; lng: number; imageId?: string | null }) => ({
    lat: loc.lat,
    lng: loc.lng,
    imageId: loc.imageId ?? null,
  }));
}

export function createRoom(opts: {
  playerId: string;
  nickname: string;
  isSolo?: boolean;
  ranked?: boolean;
  daily?: boolean;
  dayKey?: string | null;
  existingCodes: string[];
  sessionSecret: string;
}): RoomState {
  const existing = new Set(opts.existingCodes.map((c) => c.toUpperCase()));
  let code = randomCode();
  while (existing.has(code)) code = randomCode();

  const now = Date.now();
  const daily = Boolean(opts.daily);
  const ranked = Boolean(opts.ranked) && !daily;
  const locked = ranked || daily;
  const player: Player = {
    id: opts.playerId,
    nickname: opts.nickname.trim().slice(0, 20) || "Player",
    teamId: null,
    ready: opts.isSolo || daily ? true : false,
    connected: true,
    totalScore: 0,
    role: "active",
    lastSeenAt: now,
    sessionSecretHash: hashSessionSecret(opts.sessionSecret),
  };

  return {
    code,
    hostId: opts.playerId,
    phase: "lobby",
    settings: locked ? { ...RANKED_SETTINGS } : { ...DEFAULT_SETTINGS },
    players: [player],
    isSolo: Boolean(opts.isSolo) || daily,
    ranked,
    daily,
    dayKey: daily ? opts.dayKey ?? null : null,
    locations: [],
    roundIndex: 0,
    guesses: [],
    endsAt: null,
    roundLive: false,
    viewReady: [],
    lastReveal: null,
    roundHistory: [],
    playedImageIds: [],
    lastActivityAt: now,
    timerKind: null,
    timerDeadline: null,
  };
}

/**
 * A seat is claimable when nobody owns it yet (new seat, or a legacy room
 * written before ADR-009 secrets existed). Once it has an owner, only the
 * holder of the current secret may rebind it.
 */
export function requireSeatOwnership(
  player: Player,
  opts: { priorSecret?: string | null; ownerVerified?: boolean },
): void {
  // Cognito seats are keyed to the caller's `sub` — identity is already proven,
  // so signing in on a second device may reclaim the seat.
  if (opts.ownerVerified) return;
  if (!player.sessionSecretHash) return;
  if (verifySessionSecret(player, opts.priorSecret ?? null)) return;
  throw new Error(
    "That player is already in this room from another device — join with a new name",
  );
}

export function joinRoom(
  room: RoomState,
  opts: {
    playerId: string;
    nickname: string;
    sessionSecret: string;
    /** Secret already held for this seat, when reclaiming it. */
    priorSecret?: string | null;
    /** Caller's identity already proves seat ownership (Cognito sub match). */
    ownerVerified?: boolean;
  },
): RoomState {
  requireRoom(room);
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
  if (room.players.length >= 16) throw new Error("Room is full");

  const now = Date.now();
  const existing = findPlayer(room, opts.playerId);
  if (existing) {
    // Taking over a seat that already has an owner requires proving ownership —
    // otherwise `join` would silently rebind any player id to a fresh secret
    // and defeat the whole mechanism (ADR-009).
    requireSeatOwnership(existing, opts);
    existing.nickname =
      opts.nickname.trim().slice(0, 20) || existing.nickname;
    existing.sessionSecretHash = hashSessionSecret(opts.sessionSecret);
    touchPresence(existing, now);
  } else {
    const role: PlayerRole = room.phase === "lobby" ? "active" : "queued";
    room.players.push({
      id: opts.playerId,
      nickname: opts.nickname.trim().slice(0, 20) || "Player",
      teamId: room.settings.teamsEnabled ? teamIdAt(1) : null,
      ready: false,
      connected: true,
      totalScore: 0,
      role,
      lastSeenAt: now,
      sessionSecretHash: hashSessionSecret(opts.sessionSecret),
    });
  }

  touch(room, now);
  return room;
}

export function rejoinRoom(
  room: RoomState,
  opts: {
    playerId: string;
    nickname: string;
    sessionSecret: string;
    /** Secret already held for this seat — required once the seat has an owner. */
    priorSecret?: string | null;
    /** Caller's identity already proves seat ownership (Cognito sub match). */
    ownerVerified?: boolean;
  },
): RoomState {
  requireRoom(room);
  const existing = findPlayer(room, opts.playerId);
  if (!existing) {
    throw new Error(
      "Not a member of this room — ask for a new invite or join from lobby",
    );
  }
  requireSeatOwnership(existing, opts);

  const now = Date.now();
  existing.nickname =
    opts.nickname.trim().slice(0, 20) || existing.nickname;
  existing.sessionSecretHash = hashSessionSecret(opts.sessionSecret);
  touchPresence(existing, now);

  if (room.phase === "round" && !room.roundLive) {
    room.viewReady = room.viewReady.filter((id) => id !== opts.playerId);
  }

  ensureHostConnected(room);
  touch(room, now);
  return room;
}

export function leaveRoom(
  room: RoomState,
  playerId: string,
): { room: RoomState; deleteRoom: boolean } {
  const player = findPlayer(room, playerId);
  if (!player) throw new Error("Player not in room");

  player.connected = false;
  touch(room);

  if (room.phase === "lobby") {
    room.players = room.players.filter((p) => p.id !== playerId);
    if (room.players.length === 0) return { room, deleteRoom: true };
    if (room.hostId === playerId) {
      ensureHostConnected(room);
      if (!room.players.some((p) => p.connected)) {
        return { room, deleteRoom: true };
      }
    }
  } else {
    if (room.hostId === playerId) ensureHostConnected(room);
    if (room.phase === "round" && !room.roundLive) {
      room.viewReady = room.viewReady.filter((id) => id !== playerId);
      const connected = room.players.filter((p) => p.connected);
      if (
        connected.length > 0 &&
        connected.every((p) => room.viewReady.includes(p.id))
      ) {
        armRound(room);
      }
    }
    if (!room.players.some((p) => p.connected)) {
      return { room, deleteRoom: true };
    }
  }

  return { room, deleteRoom: false };
}

export function updateSettings(
  room: RoomState,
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
): RoomState {
  requireHost(room, playerId);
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
    if (patch.difficulty === "easy") room.settings.movement = "classic";
    if (patch.difficulty === "hard") room.settings.movement = "noMove";
  }
  if (patch.teamCount !== undefined) {
    room.settings.teamCount = clampTeamCount(patch.teamCount);
    const valid = new Set(teamIdsForCount(room.settings.teamCount));
    for (const p of room.players) {
      if (p.teamId && !valid.has(p.teamId)) p.teamId = teamIdAt(1);
    }
  }
  if (patch.teamsEnabled !== undefined) {
    room.settings.teamsEnabled = patch.teamsEnabled;
    for (const p of room.players) {
      if (!patch.teamsEnabled) p.teamId = null;
      else if (!p.teamId) p.teamId = teamIdAt(1);
    }
  }
  if (patch.suddenDeath !== undefined) {
    room.settings.suddenDeath = patch.suddenDeath;
  }
  touch(room);
  return room;
}

export function setReady(
  room: RoomState,
  playerId: string,
  ready: boolean,
): RoomState {
  requireRoom(room);
  if (room.phase !== "lobby") throw new Error("Not in lobby");
  const player = findPlayer(room, playerId);
  if (!player) throw new Error("Player not in room");
  player.ready = ready;
  touch(room);
  return room;
}

export function setTeam(
  room: RoomState,
  playerId: string,
  teamId: TeamId,
): RoomState {
  requireRoom(room);
  if (room.phase !== "lobby") throw new Error("Not in lobby");
  if (!room.settings.teamsEnabled) throw new Error("Teams disabled");
  if (!isValidTeamId(teamId, room.settings.teamCount)) {
    throw new Error("Invalid team");
  }
  const player = findPlayer(room, playerId);
  if (!player) throw new Error("Player not in room");
  player.teamId = teamId;
  touch(room);
  return room;
}

export function startGameSync(
  room: RoomState,
  playerId: string,
  locations: GameLocation[],
): RoomState {
  requireHost(room, playerId);
  // "starting" = Mapillary resolve in flight (Amplify); allow finish → round.
  if (room.phase === "starting") {
    /* validated before phase flip */
  } else if (room.phase !== "lobby") {
    throw new Error("Already started");
  } else {
    const connected = room.players.filter((p) => p.connected);
    if (connected.length === 0) throw new Error("No players");
    if (!room.isSolo) {
      const notReady = connected.filter(
        (p) => !p.ready && p.id !== room.hostId,
      );
      if (notReady.length > 0) throw new Error("Not all players are ready");
    }
  }

  for (const p of room.players) {
    p.totalScore = 0;
    p.ready = false;
  }

  if (locations.length === 0) {
    throw new Error("Could not resolve any playable locations");
  }

  const withImagery = locations.filter((l) => l.imageId).length;
  if (withImagery === 0) {
    throw new Error(
      "No Mapillary coverage found for this map — try another preset",
    );
  }

  room.locations = locations;
  room.lastReveal = null;
  room.roundHistory = [];
  room.guesses = [];
  room.endsAt = null;
  room.roundIndex = 0;
  rememberPlayedImageIds(room, locations);
  beginRound(room);
  return room;
}

/** Append this game's image ids so rematches avoid repeats. */
export function rememberPlayedImageIds(
  room: RoomState,
  locations: GameLocation[],
): void {
  if (!Array.isArray(room.playedImageIds)) room.playedImageIds = [];
  const next = [...room.playedImageIds];
  for (const loc of locations) {
    if (!loc.imageId) continue;
    if (next.includes(loc.imageId)) continue;
    next.push(loc.imageId);
  }
  if (next.length > MAX_PLAYED_IMAGE_IDS) {
    room.playedImageIds = next.slice(next.length - MAX_PLAYED_IMAGE_IDS);
  } else {
    room.playedImageIds = next;
  }
}

export function rematch(room: RoomState, playerId: string): RoomState {
  requireHost(room, playerId);
  if (room.phase !== "final") throw new Error("Rematch only after game ends");
  clearDeadline(room);
  room.phase = "lobby";
  room.locations = [];
  room.roundIndex = 0;
  room.guesses = [];
  room.endsAt = null;
  room.lastReveal = null;
  room.roundHistory = [];
  for (const p of room.players) {
    p.totalScore = 0;
    p.ready = room.isSolo;
    p.role = "active";
  }
  touch(room);
  return room;
}

export function submitGuess(
  room: RoomState,
  playerId: string,
  guess: LatLng | null,
): { room: RoomState; result: PersonalGuessResult } {
  requireRoom(room);
  if (room.phase !== "round") throw new Error("Not in a round");
  if (!room.roundLive) throw new Error("Street view still loading");
  const player = findPlayer(room, playerId);
  if (!player) throw new Error("Player not in room");
  if (!isActivePlayer(player)) {
    throw new Error("Spectating — you play starting next round");
  }

  const existing = room.guesses.find((g) => g.playerId === playerId);
  if (existing) {
    return { room, result: scoreGuess(room, existing.guess) };
  }

  room.guesses.push({ playerId, guess });
  const result = scoreGuess(room, guess);
  applySuddenDeath(room);
  touch(room);

  if (allConnectedGuessed(room)) {
    revealRound(room);
  }
  return { room, result };
}

export function markViewReady(room: RoomState, playerId: string): RoomState {
  requireRoom(room);
  if (room.phase !== "round" || room.roundLive) return room;
  const player = findPlayer(room, playerId);
  if (!player) throw new Error("Player not in room");
  if (!isActivePlayer(player)) return room;

  if (!room.viewReady.includes(playerId)) {
    room.viewReady.push(playerId);
  }
  touch(room);

  const connected = activeConnected(room);
  const allReady =
    connected.length > 0 &&
    connected.every((p) => room.viewReady.includes(p.id));
  if (allReady) armRound(room);
  return room;
}

export function continueReveal(room: RoomState, playerId: string): RoomState {
  requireRoom(room);
  if (room.phase !== "reveal") throw new Error("Not in reveal");
  if (!room.isSolo && room.hostId !== playerId) {
    throw new Error("Only the host can continue");
  }
  clearDeadline(room);
  advanceFromReveal(room);
  return room;
}

export function toPublic(room: RoomState): RoomPublic {
  const current = room.locations[room.roundIndex];
  const next = room.locations[room.roundIndex + 1];
  // During reveal/load, endsAt may be null — still expose deadline for client nudge.
  const roundEndsAt =
    room.phase === "round" || room.phase === "reveal"
      ? (room.endsAt ??
        (room.timerKind === "reveal" || room.timerKind === "load"
          ? room.timerDeadline
          : null))
      : null;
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
    players: room.players.map(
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
            endsAt: roundEndsAt,
            live: room.phase === "reveal" ? true : room.roundLive,
            guessedPlayerIds: room.guesses.map((g) => g.playerId),
          }
        : null,
    lastReveal: room.lastReveal,
    roundHistory: room.roundHistory,
    teamScores: teamScores(room),
    isSolo: room.isSolo,
    ranked: Boolean(room.ranked),
    daily: Boolean(room.daily),
    dayKey: room.daily ? room.dayKey ?? null : null,
    nextDeadlineAt: room.timerDeadline,
  };
}
