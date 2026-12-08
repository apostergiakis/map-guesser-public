import { io, type Socket } from "socket.io-client";
import type {
  DifficultyId,
  LatLng,
  MapPresetId,
  MovementMode,
  PersonalGuessResult,
  RoomPublic,
  TeamId,
  TimerSeconds,
} from "@map-guesser/shared";
import { getRoomSessionSecret, setRoomSessionSecret } from "./session";

/**
 * Local Express + Socket.io client (`npm run dev`).
 * Amplify Hosting / `dev:amplify` uses `api.amplify.ts` via `api.ts`.
 */

export type Ack<T = unknown> =
  | { ok: true; room?: T; result?: PersonalGuessResult; sessionSecret?: string }
  | { ok: false; error: string };

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({
      autoConnect: true,
      transports: ["websocket", "polling"],
    });
  }
  return socket;
}

/** code/playerId kept for Amplify-compatible call sites; Socket.io scopes by session. */
export function onRoomState(
  _code: string,
  handler: (room: RoomPublic) => void,
  _playerId?: string,
): () => void {
  const s = getSocket();
  s.on("room:state", handler);
  return () => {
    s.off("room:state", handler);
  };
}

export function onSocketConnect(handler: () => void): () => void {
  const s = getSocket();
  s.on("connect", handler);
  if (s.connected) handler();
  return () => {
    s.off("connect", handler);
  };
}

function emitAck<T>(event: string, payload?: unknown): Promise<Ack<T>> {
  return new Promise((resolve) => {
    const s = getSocket();
    const timer = setTimeout(() => {
      resolve({ ok: false, error: "Server not responding — is `npm run dev` running?" });
    }, 12_000);
    const done = (res: Ack<T>) => {
      clearTimeout(timer);
      resolve(res);
    };
    if (payload === undefined) {
      s.emit(event, done);
    } else {
      s.emit(event, payload, done);
    }
  });
}

/**
 * Seat entry points carry the session secret proving seat ownership (ADR-009):
 * send whatever we already hold, persist whatever the server returns.
 */
async function claimSeat(
  event: "room:create" | "room:join" | "room:rejoin",
  code: string | null,
  payload: Record<string, unknown>,
): Promise<Ack<RoomPublic>> {
  const priorSecret = code ? getRoomSessionSecret(code) : null;
  const res = await emitAck<RoomPublic>(event, {
    ...payload,
    ...(priorSecret ? { sessionSecret: priorSecret } : {}),
  });
  if (res.ok && res.sessionSecret) {
    const forCode = res.room?.code ?? code;
    if (forCode) setRoomSessionSecret(forCode, res.sessionSecret);
  }
  return res;
}

export async function createRoom(opts: {
  playerId: string;
  nickname: string;
  solo?: boolean;
  ranked?: boolean;
  daily?: boolean;
  dayKey?: string;
}): Promise<Ack<RoomPublic>> {
  return claimSeat("room:create", null, opts);
}

export async function joinRoom(opts: {
  code: string;
  playerId: string;
  nickname: string;
  ranked?: boolean;
}): Promise<Ack<RoomPublic>> {
  return claimSeat("room:join", opts.code, opts);
}

export async function rejoinRoom(opts: {
  code: string;
  playerId: string;
  nickname: string;
}): Promise<Ack<RoomPublic>> {
  return claimSeat("room:rejoin", opts.code, opts);
}

export async function leaveRoom(
  _playerId: string,
  _code: string,
): Promise<void> {
  getSocket().emit("room:leave");
}

export async function updateSettings(
  _playerId: string,
  _code: string,
  patch: {
    mapPreset?: MapPresetId;
    timerSeconds?: TimerSeconds;
    teamsEnabled?: boolean;
    teamCount?: number;
    totalRounds?: number;
    movement?: MovementMode;
    difficulty?: DifficultyId;
  },
): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("lobby:settings", patch);
}

export async function setReady(
  _playerId: string,
  _code: string,
  ready: boolean,
): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("lobby:ready", { ready });
}

export async function setTeam(
  _playerId: string,
  _code: string,
  teamId: TeamId,
): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("lobby:team", { teamId });
}

export async function startGame(_playerId: string, _code: string): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("game:start");
}

export async function rematch(_playerId: string, _code: string): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("game:rematch");
}

export async function submitGuess(
  _playerId: string,
  _code: string,
  guess: LatLng | null,
): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("guess:submit", { guess });
}

export async function markViewReady(
  _playerId: string,
  _code: string,
): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("round:view-ready");
}

export async function continueReveal(
  _playerId: string,
  _code: string,
): Promise<Ack<RoomPublic>> {
  return emitAck<RoomPublic>("round:continue");
}

/** Socket mode already pushes room:state; sync is a no-op for API parity. */
export async function syncRoom(
  _playerId: string,
  _code: string,
): Promise<Ack<RoomPublic>> {
  return { ok: true };
}

export async function heartbeatRoom(
  _playerId: string,
  _code: string,
): Promise<Ack<RoomPublic>> {
  return { ok: true };
}

export async function fetchViewerToken(
  playerId: string,
  roomCode: string,
): Promise<string | null> {
  const res = await fetch("/api/mapillary/viewer-token", {
    headers: {
      "x-player-id": playerId,
      "x-room-code": roomCode,
    },
    credentials: "include",
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { accessToken?: string };
  return data.accessToken ?? null;
}

export type AuthUser = {
  id: string;
  email: string;
  nickname: string;
};

export type MatchHistoryItem = {
  id: string;
  roomCode: string;
  preset: string;
  movement: string;
  totalScore: number;
  placed: number;
  playerCount: number;
  totalRounds?: number | null;
  playedAt: number;
  ranked?: boolean;
  daily?: boolean;
  dayKey?: string | null;
  rounds?: Array<{
    index: number;
    actual: { lat: number; lng: number };
    imageId: string | null;
    score: number;
    distanceKm: number | null;
    guess: { lat: number; lng: number } | null;
  }> | null;
};

async function authJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      credentials: "include",
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      ...init,
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      return { ok: false, error: data.error ?? res.statusText };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

export async function fetchMe(): Promise<AuthUser | null> {
  const res = await authJson<{ user: AuthUser | null }>("/api/auth/me");
  return res.ok ? res.data.user : null;
}

export async function registerAccount(opts: {
  email: string;
  password: string;
  nickname: string;
}): Promise<{ ok: true; user: AuthUser } | { ok: false; error: string }> {
  const res = await authJson<{ user: AuthUser }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify(opts),
  });
  if (!res.ok) return res;
  return { ok: true, user: res.data.user };
}

export async function loginAccount(opts: {
  email: string;
  password: string;
}): Promise<{ ok: true; user: AuthUser } | { ok: false; error: string }> {
  const res = await authJson<{ user: AuthUser }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(opts),
  });
  if (!res.ok) return res;
  return { ok: true, user: res.data.user };
}

export async function logoutAccount(): Promise<void> {
  await authJson("/api/auth/logout", { method: "POST" });
}

export async function fetchMatchHistory(): Promise<MatchHistoryItem[]> {
  const res = await authJson<{ matches: MatchHistoryItem[] }>("/api/me/history");
  return res.ok ? res.data.matches : [];
}

export async function recordMatch(
  code: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await authJson("/api/me/record-match", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    return { ok: false, error: "error" in res ? String(res.error) : "Failed" };
  }
  return { ok: true };
}

export async function confirmAccount(_opts: {
  email: string;
  code: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  return { ok: false, error: "Email confirmation only on Amplify" };
}

export async function resendConfirmationCode(
  _email: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return { ok: false, error: "Email confirmation only on Amplify" };
}

export async function recordRankedScore(
  code: string,
): Promise<{ ok: true; bestScore?: number; improved?: boolean } | { ok: false; error: string }> {
  await recordMatch(code);
  return { ok: true };
}

export async function recordDailyScore(
  code: string,
): Promise<
  | {
      ok: true;
      score?: number;
      bestScore?: number;
      improved?: boolean;
      dayKey?: string;
      place?: number;
      total?: number;
    }
  | { ok: false; error: string }
> {
  await recordMatch(code);
  return { ok: true, improved: true, place: 1, total: 1 };
}

export type DailyLeaderboardRow = {
  userId: string;
  nickname: string;
  score: number;
  dayKey: string;
  playedAt: string;
};

export async function fetchDailyLeaderboard(
  _dayKey: string,
  _limit = 50,
): Promise<DailyLeaderboardRow[]> {
  return [];
}

export type LeaderboardRow = {
  userId: string;
  nickname: string;
  bestScore: number;
  bestAt: string;
  gamesPlayed: number;
};

export async function fetchLeaderboard(_limit = 50): Promise<LeaderboardRow[]> {
  return [];
}

export type ImageryReportReason =
  | "spoiler"
  | "blurry"
  | "night"
  | "broken"
  | "other";

export type ImageryReport = {
  id: string;
  imageId: string;
  reason: string;
  lat: number | null;
  lng: number | null;
  roomCode: string | null;
  playerId: string | null;
  createdAt: number;
};

export async function reportImagery(opts: {
  imageId: string;
  reason: ImageryReportReason;
  lat?: number;
  lng?: number;
  roomCode?: string;
  playerId?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await authJson<{ ok?: boolean }>("/api/imagery-reports", {
    method: "POST",
    body: JSON.stringify(opts),
  });
  if (!res.ok) return res;
  return { ok: true };
}

export async function fetchImageryReports(
  limit = 40,
): Promise<ImageryReport[]> {
  const res = await authJson<{ reports: ImageryReport[] }>(
    `/api/imagery-reports?limit=${limit}`,
  );
  return res.ok ? res.data.reports : [];
}

export type PoolServerHealth = {
  recentImageCount: number;
  reportCount: number;
};

export async function fetchPoolServerHealth(): Promise<PoolServerHealth | null> {
  const res = await authJson<PoolServerHealth>("/api/pool-health");
  return res.ok ? res.data : null;
}
