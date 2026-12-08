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
import { ensureAmplify, getDataClient } from "./amplifyClient";
import {
  clearRoomSessionSecret,
  getRoomSessionSecret,
  setRoomSessionSecret,
} from "./session";

export type Ack<T = unknown> =
  | {
      ok: true;
      room?: T;
      result?: PersonalGuessResult;
      sessionSecret?: string;
    }
  | { ok: false; error: string };

type ActionResult = {
  ok?: boolean;
  room?: RoomPublic;
  result?: PersonalGuessResult;
  error?: string;
  accessToken?: string;
  sessionSecret?: string;
};

const ACTION_TIMEOUT_MS = 45_000;
/** Slow safety-net poll — AppSync publish is primary after putRoom. */
const ROOM_POLL_MS = 12_000;
const HEARTBEAT_MS = 15_000;

function parseActionResult(data: unknown): ActionResult | null {
  if (data == null) return null;
  let value: unknown = data;
  for (let i = 0; i < 2 && typeof value === "string"; i++) {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  return value as ActionResult;
}

function parseRoomPublic(raw: unknown): RoomPublic | null {
  let value: unknown = raw;
  for (let i = 0; i < 2 && typeof value === "string"; i++) {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (
    value &&
    typeof value === "object" &&
    "code" in value &&
    "settings" in value &&
    "players" in value
  ) {
    const room = value as RoomPublic;
    return {
      ...room,
      ranked: Boolean(room.ranked),
    };
  }
  return null;
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms / 1000}s`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveAuthMode(
  explicit?: "apiKey" | "userPool",
): Promise<"apiKey" | "userPool"> {
  if (explicit) return explicit;
  try {
    const { fetchAuthSession } = await import("aws-amplify/auth");
    const session = await fetchAuthSession();
    if (session.tokens?.accessToken) return "userPool";
  } catch {
    /* guest */
  }
  return "apiKey";
}

async function gameAction(
  action: string,
  opts: {
    playerId: string;
    nickname?: string;
    code?: string;
    payload?: Record<string, unknown>;
    /** Use Cognito user pool (required for ranked create/join). */
    authMode?: "apiKey" | "userPool";
  },
): Promise<Ack<RoomPublic>> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const code = opts.code?.toUpperCase();
    const existingSecret = code ? getRoomSessionSecret(code) : null;
    const payload: Record<string, unknown> = { ...(opts.payload ?? {}) };
    if (existingSecret && payload.sessionSecret == null) {
      payload.sessionSecret = existingSecret;
    }
    // AppSync AWSJSON args must be JSON strings, not raw objects
    const payloadJson = JSON.stringify(payload);
    const authMode = await resolveAuthMode(opts.authMode);
    const response = (await withTimeout(
      client.mutations.gameAction(
        {
          action,
          playerId: opts.playerId,
          nickname: opts.nickname,
          code: opts.code,
          payload: payloadJson,
        },
        { authMode },
      ),
      action === "start" ? 90_000 : ACTION_TIMEOUT_MS,
      `gameAction(${action})`,
    )) as { data?: unknown; errors?: { message: string }[] };
    const errors = response.errors;
    if (errors?.length) {
      return { ok: false, error: errors.map((e) => e.message).join("; ") };
    }
    const parsed = parseActionResult(response.data);
    if (!parsed) return { ok: false, error: "Empty response" };
    if (!parsed.ok) return { ok: false, error: parsed.error ?? "Request failed" };
    const room = parseRoomPublic(parsed.room);
    if (parsed.room != null && !room) {
      return { ok: false, error: "Invalid room payload from server" };
    }
    if (parsed.sessionSecret && room?.code) {
      setRoomSessionSecret(room.code, parsed.sessionSecret);
    } else if (parsed.sessionSecret && code) {
      setRoomSessionSecret(code, parsed.sessionSecret);
    }
    return {
      ok: true,
      room: room ?? undefined,
      result: parsed.result,
      sessionSecret: parsed.sessionSecret,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function createRoom(opts: {
  playerId: string;
  nickname: string;
  solo?: boolean;
  ranked?: boolean;
  daily?: boolean;
  dayKey?: string;
}): Promise<Ack<RoomPublic>> {
  const daily = Boolean(opts.daily);
  const ranked = Boolean(opts.ranked) && !daily;
  return gameAction("create", {
    playerId: opts.playerId,
    nickname: opts.nickname,
    payload: {
      solo: Boolean(opts.solo) || daily,
      ranked,
      daily,
      dayKey: opts.dayKey,
    },
    authMode: ranked || daily ? "userPool" : "apiKey",
  });
}

export async function joinRoom(opts: {
  code: string;
  playerId: string;
  nickname: string;
  ranked?: boolean;
}): Promise<Ack<RoomPublic>> {
  return gameAction("join", {
    playerId: opts.playerId,
    nickname: opts.nickname,
    code: opts.code,
    authMode: opts.ranked ? "userPool" : "apiKey",
  });
}

export async function rejoinRoom(opts: {
  code: string;
  playerId: string;
  nickname: string;
}): Promise<Ack<RoomPublic>> {
  return gameAction("rejoin", {
    playerId: opts.playerId,
    nickname: opts.nickname,
    code: opts.code,
    // Signed-in users (ranked) use userPool via resolveAuthMode.
  });
}

export async function leaveRoom(
  playerId: string,
  code: string,
): Promise<void> {
  await gameAction("leave", { playerId, code });
  clearRoomSessionSecret(code);
}

export async function updateSettings(
  playerId: string,
  code: string,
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
  return gameAction("settings", { playerId, code, payload: patch });
}

export async function setReady(
  playerId: string,
  code: string,
  ready: boolean,
): Promise<Ack<RoomPublic>> {
  return gameAction("ready", { playerId, code, payload: { ready } });
}

export async function setTeam(
  playerId: string,
  code: string,
  teamId: TeamId,
): Promise<Ack<RoomPublic>> {
  return gameAction("team", { playerId, code, payload: { teamId } });
}

export async function startGame(
  playerId: string,
  code: string,
): Promise<Ack<RoomPublic>> {
  return gameAction("start", { playerId, code });
}

export async function rematch(
  playerId: string,
  code: string,
): Promise<Ack<RoomPublic>> {
  return gameAction("rematch", { playerId, code });
}

export async function submitGuess(
  playerId: string,
  code: string,
  guess: LatLng | null,
): Promise<Ack<RoomPublic>> {
  return gameAction("guess", { playerId, code, payload: { guess } });
}

export async function markViewReady(
  playerId: string,
  code: string,
): Promise<Ack<RoomPublic>> {
  return gameAction("viewReady", { playerId, code });
}

export async function continueReveal(
  playerId: string,
  code: string,
): Promise<Ack<RoomPublic>> {
  return gameAction("continue", { playerId, code });
}

/** Apply due timers + return latest public room (Amplify multiplayer clock). */
export async function syncRoom(
  playerId: string,
  code: string,
): Promise<Ack<RoomPublic>> {
  return gameAction("sync", { playerId, code });
}

export async function heartbeatRoom(
  playerId: string,
  code: string,
): Promise<Ack<RoomPublic>> {
  return gameAction("heartbeat", { playerId, code });
}

export async function fetchViewerToken(
  playerId: string,
  roomCode: string,
): Promise<string | null> {
  const { token } = await fetchViewerTokenDetailed(playerId, roomCode);
  return token;
}

export async function fetchViewerTokenDetailed(
  playerId: string,
  roomCode: string,
): Promise<{ token: string | null; error: string | null }> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const response = (await withTimeout(
      client.queries.viewerToken({
        playerId,
        code: roomCode,
      }),
      20_000,
      "viewerToken",
    )) as { data?: unknown; errors?: { message: string }[] };
    const errors = response.errors;
    if (errors?.length) {
      return { token: null, error: errors.map((e) => e.message).join("; ") };
    }
    const parsed = parseActionResult(response.data);
    if (parsed?.accessToken) {
      return { token: parsed.accessToken, error: null };
    }
    return {
      token: null,
      error: parsed?.error ?? "Could not load street imagery token",
    };
  } catch (e) {
    return {
      token: null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Room state updates. Prefer AppSync onUpdate (after putRoom publish);
 * keep a slow sync poll as safety net + heartbeat for presence.
 */
export function onRoomState(
  code: string,
  handler: (room: RoomPublic) => void,
  playerId?: string,
): () => void {
  let unsub: { unsubscribe: () => void } | null = null;
  let cancelled = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let syncing = false;
  let subHealthy = false;
  const upper = code.toUpperCase();

  const onVis = () => {
    if (document.visibilityState === "visible" && playerId) {
      pull("heartbeat");
    }
  };

  const pull = (kind: "sync" | "heartbeat" = "sync") => {
    if (cancelled || !playerId || syncing) return;
    syncing = true;
    const fn = kind === "heartbeat" ? heartbeatRoom : syncRoom;
    void fn(playerId, upper)
      .then((res) => {
        if (!cancelled && res.ok && res.room) handler(res.room);
      })
      .finally(() => {
        syncing = false;
      });
  };

  void (async () => {
    try {
      await ensureAmplify();
      if (cancelled) return;
      const client = getDataClient();
      const observable = client.models.Room.onUpdate({
        filter: { code: { eq: upper } },
      });
      unsub = observable.subscribe({
        next: (msg: { publicState?: unknown }) => {
          subHealthy = true;
          const pub = parseRoomPublic(msg.publicState);
          if (pub) handler(pub);
        },
        error: (err: unknown) => {
          subHealthy = false;
          console.error("Room subscription error", err);
        },
      });
    } catch (err) {
      subHealthy = false;
      console.error("Failed to subscribe to room", err);
    }

    if (playerId) {
      pull("sync");
      pollTimer = setInterval(() => {
        if (subHealthy && Math.random() > 0.35) return;
        pull("sync");
      }, ROOM_POLL_MS);
      heartbeatTimer = setInterval(() => pull("heartbeat"), HEARTBEAT_MS);
      document.addEventListener("visibilitychange", onVis);
    }
  })();

  return () => {
    cancelled = true;
    unsub?.unsubscribe();
    if (pollTimer) clearInterval(pollTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    document.removeEventListener("visibilitychange", onVis);
  };
}

export function onSocketConnect(handler: () => void): () => void {
  void ensureAmplify()
    .then(() => handler())
    .catch(() => {
      /* surface via UI config error */
    });
  return () => undefined;
}

export type AuthUser = {
  id: string;
  email: string;
  nickname: string;
};

function nicknameFromAttrs(
  attrs: Record<string, string | undefined>,
  fallbackEmail = "",
): string {
  const raw =
    attrs.nickname ||
    attrs.preferred_username ||
    attrs.name ||
    fallbackEmail.split("@")[0] ||
    "Player";
  return raw.trim().slice(0, 20) || "Player";
}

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
  rounds?: MatchRoundSnapshot[] | null;
};

export type MatchRoundSnapshot = {
  index: number;
  actual: { lat: number; lng: number };
  imageId: string | null;
  score: number;
  distanceKm: number | null;
  guess: { lat: number; lng: number } | null;
};

function parseRounds(raw: unknown): MatchRoundSnapshot[] | null {
  if (raw == null) return null;
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const out: MatchRoundSnapshot[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const actual = r.actual as { lat?: number; lng?: number } | undefined;
    if (
      typeof r.index !== "number" ||
      !actual ||
      typeof actual.lat !== "number" ||
      typeof actual.lng !== "number"
    ) {
      continue;
    }
    const guess = r.guess as { lat?: number; lng?: number } | null | undefined;
    out.push({
      index: r.index,
      actual: { lat: actual.lat, lng: actual.lng },
      imageId: typeof r.imageId === "string" ? r.imageId : null,
      score: typeof r.score === "number" ? r.score : 0,
      distanceKm: typeof r.distanceKm === "number" ? r.distanceKm : null,
      guess:
        guess && typeof guess.lat === "number" && typeof guess.lng === "number"
          ? { lat: guess.lat, lng: guess.lng }
          : null,
    });
  }
  return out.length > 0 ? out : null;
}

export async function fetchMe(): Promise<AuthUser | null> {
  try {
    await ensureAmplify();
    const { getCurrentUser, fetchUserAttributes } = await import(
      "aws-amplify/auth"
    );
    const user = await getCurrentUser();
    const attrs = await fetchUserAttributes();
    return {
      id: user.userId,
      email: attrs.email ?? "",
      nickname: nicknameFromAttrs(attrs),
    };
  } catch {
    return null;
  }
}

export async function registerAccount(opts: {
  email: string;
  password: string;
  nickname: string;
}): Promise<
  | { ok: true; user: AuthUser; needsConfirmation?: boolean }
  | { ok: false; error: string; needsConfirmation?: boolean }
> {
  try {
    await ensureAmplify();
    const { signUp } = await import("aws-amplify/auth");
    const nick = opts.nickname.trim().slice(0, 20) || "Player";
    const result = await signUp({
      username: opts.email,
      password: opts.password,
      options: {
        userAttributes: {
          email: opts.email,
          nickname: nick,
          preferred_username: nick,
        },
      },
    });
    if (!result.isSignUpComplete) {
      return {
        ok: true,
        needsConfirmation: true,
        user: { id: result.userId ?? "", email: opts.email, nickname: nick },
      };
    }
    return {
      ok: true,
      user: { id: result.userId ?? "", email: opts.email, nickname: nick },
    };
  } catch (e) {
    const name = e && typeof e === "object" && "name" in e ? String(e.name) : "";
    // Unconfirmed account left mid-flow — recover into confirm UI.
    if (name === "UsernameExistsException") {
      const resent = await resendConfirmationCode(opts.email);
      if (resent.ok) {
        return {
          ok: true,
          needsConfirmation: true,
          user: {
            id: "",
            email: opts.email,
            nickname: opts.nickname.trim().slice(0, 20) || "Player",
          },
        };
      }
      return {
        ok: false,
        error: "Account already exists — log in instead.",
      };
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function confirmAccount(opts: {
  email: string;
  code: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await ensureAmplify();
    const { confirmSignUp } = await import("aws-amplify/auth");
    await confirmSignUp({ username: opts.email, confirmationCode: opts.code });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function resendConfirmationCode(
  email: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await ensureAmplify();
    const { resendSignUpCode } = await import("aws-amplify/auth");
    await resendSignUpCode({ username: email.trim() });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function loginAccount(opts: {
  email: string;
  password: string;
}): Promise<
  | { ok: true; user: AuthUser }
  | { ok: false; error: string; needsConfirmation?: boolean }
> {
  try {
    await ensureAmplify();
    const { signIn, getCurrentUser, fetchUserAttributes } = await import(
      "aws-amplify/auth"
    );
    const result = await signIn({
      username: opts.email,
      password: opts.password,
    });
    if (
      !result.isSignedIn &&
      result.nextStep?.signInStep === "CONFIRM_SIGN_UP"
    ) {
      return {
        ok: false,
        needsConfirmation: true,
        error: "Confirm your email with the code we sent you.",
      };
    }
    if (!result.isSignedIn) {
      return {
        ok: false,
        error: "Sign-in incomplete — check email confirmation",
      };
    }
    const user = await getCurrentUser();
    const attrs = await fetchUserAttributes();
    return {
      ok: true,
      user: {
        id: user.userId,
        email: attrs.email ?? opts.email,
        nickname: nicknameFromAttrs(attrs, opts.email),
      },
    };
  } catch (e) {
    const name = e && typeof e === "object" && "name" in e ? String(e.name) : "";
    if (
      name === "UserNotConfirmedException" ||
      /not confirmed|confirm/i.test(e instanceof Error ? e.message : "")
    ) {
      return {
        ok: false,
        needsConfirmation: true,
        error: "Confirm your email with the code we sent you.",
      };
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function logoutAccount(): Promise<void> {
  try {
    await ensureAmplify();
    const { signOut } = await import("aws-amplify/auth");
    await signOut();
  } catch {
    /* ignore */
  }
}

export async function fetchMatchHistory(): Promise<MatchHistoryItem[]> {
  try {
    await ensureAmplify();
    const me = await fetchMe();
    if (!me) return [];
    const client = getDataClient();
    const response = (await client.models.MatchHistory.matchHistoryByUser(
      { userId: me.id },
      {
        sortDirection: "DESC",
        limit: 20,
        authMode: "userPool",
        selectionSet: [
          "id",
          "roomCode",
          "preset",
          "movement",
          "totalScore",
          "placed",
          "playerCount",
          "totalRounds",
          "ranked",
          "daily",
          "dayKey",
          "rounds",
          "playedAt",
        ],
      },
    )) as {
      data?: Array<{
        id: string;
        roomCode: string;
        preset: string;
        movement: string;
        totalScore: number;
        placed: number;
        playerCount: number;
        totalRounds?: number | null;
        playedAt: string;
        ranked?: boolean;
        daily?: boolean | null;
        dayKey?: string | null;
        rounds?: unknown;
      }>;
      errors?: { message: string }[];
    };
    if (response.errors?.length) return [];
    return (response.data ?? []).map((row) => ({
      id: row.id,
      roomCode: row.roomCode,
      preset: row.preset,
      movement: row.movement,
      totalScore: row.totalScore,
      placed: row.placed,
      playerCount: row.playerCount,
      totalRounds:
        typeof row.totalRounds === "number" && row.totalRounds > 0
          ? row.totalRounds
          : null,
      playedAt: Date.parse(row.playedAt) || Date.now(),
      ranked: Boolean(row.ranked),
      daily: Boolean(row.daily),
      dayKey: row.dayKey ?? null,
      rounds: parseRounds(row.rounds),
    }));
  } catch {
    return [];
  }
}

export async function recordMatch(
  code: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const response = (await client.mutations.recordMatch(
      { code: code.toUpperCase() },
      { authMode: "userPool" },
    )) as { data?: unknown; errors?: { message: string }[] };
    if (response.errors?.length) {
      return { ok: false, error: response.errors.map((e) => e.message).join("; ") };
    }
    const parsed = parseActionResult(response.data) as {
      ok?: boolean;
      error?: string;
    } | null;
    if (!parsed?.ok) {
      return { ok: false, error: parsed?.error ?? "Could not record match" };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function recordRankedScore(
  code: string,
): Promise<{ ok: true; bestScore?: number; improved?: boolean } | { ok: false; error: string }> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const response = (await client.mutations.recordRankedScore(
      { code: code.toUpperCase() },
      { authMode: "userPool" },
    )) as { data?: unknown; errors?: { message: string }[] };
    if (response.errors?.length) {
      return { ok: false, error: response.errors.map((e) => e.message).join("; ") };
    }
    const parsed = parseActionResult(response.data) as {
      ok?: boolean;
      error?: string;
      bestScore?: number;
      improved?: boolean;
    } | null;
    if (!parsed?.ok) {
      return { ok: false, error: parsed?.error ?? "Could not record score" };
    }
    return {
      ok: true,
      bestScore: parsed.bestScore,
      improved: parsed.improved,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type DailyScoreResult = {
  ok: true;
  score?: number;
  bestScore?: number;
  improved?: boolean;
  dayKey?: string;
  place?: number;
  total?: number;
};

export async function recordDailyScore(
  code: string,
): Promise<DailyScoreResult | { ok: false; error: string }> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const response = (await client.mutations.recordDailyScore(
      { code: code.toUpperCase() },
      { authMode: "userPool" },
    )) as { data?: unknown; errors?: { message: string }[] };
    if (response.errors?.length) {
      return { ok: false, error: response.errors.map((e) => e.message).join("; ") };
    }
    const parsed = parseActionResult(response.data) as {
      ok?: boolean;
      error?: string;
      score?: number;
      bestScore?: number;
      improved?: boolean;
      dayKey?: string;
      place?: number;
      total?: number;
    } | null;
    if (!parsed?.ok) {
      return { ok: false, error: parsed?.error ?? "Could not record daily score" };
    }
    return {
      ok: true,
      score: parsed.score,
      bestScore: parsed.bestScore,
      improved: parsed.improved,
      dayKey: parsed.dayKey,
      place: parsed.place,
      total: parsed.total,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type DailyLeaderboardRow = {
  userId: string;
  nickname: string;
  score: number;
  dayKey: string;
  playedAt: string;
};

export async function fetchDailyLeaderboard(
  dayKey: string,
  limit = 50,
): Promise<DailyLeaderboardRow[]> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const dailyModel = client.models?.DailyScore as
      | {
          dailyScoresByDay?: (args: {
            dayKey: string;
            limit?: number;
            authMode?: string;
            selectionSet?: string[];
          }) => Promise<{
            data?: (DailyLeaderboardRow | null)[];
            errors?: { message: string }[];
          }>;
          list?: (args: Record<string, unknown>) => Promise<{
            data?: (DailyLeaderboardRow | null)[];
            errors?: { message: string }[];
          }>;
        }
      | undefined;

    if (!dailyModel) {
      // Stale amplify_outputs.json (pre–DailyScore). Refresh from Hosting / sandbox.
      return [];
    }

    const selectionSet = [
      "userId",
      "nickname",
      "score",
      "dayKey",
      "playedAt",
    ];
    const pageLimit = Math.min(200, Math.max(limit, 50));

    const response = dailyModel.dailyScoresByDay
      ? await dailyModel.dailyScoresByDay({
          dayKey,
          limit: pageLimit,
          authMode: "apiKey",
          selectionSet,
        })
      : dailyModel.list
        ? await dailyModel.list({
            filter: { dayKey: { eq: dayKey } },
            limit: pageLimit,
            authMode: "apiKey",
            selectionSet,
          })
        : { data: [], errors: undefined };

    if (response.errors?.length) {
      throw new Error(response.errors.map((e) => e.message).join("; "));
    }
    return (response.data ?? [])
      .filter(
        (r): r is DailyLeaderboardRow =>
          Boolean(r && typeof r.userId === "string" && typeof r.score === "number"),
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}

export type LeaderboardRow = {
  userId: string;
  nickname: string;
  bestScore: number;
  bestAt: string;
  gamesPlayed: number;
};

export async function fetchLeaderboard(limit = 50): Promise<LeaderboardRow[]> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    // Omit auto timestamps from selection — older Lambda puts may lack them,
    // and AppSync then nulls the whole item when createdAt/updatedAt are requested.
    const response = (await client.models.LeaderboardEntry.list({
      limit: Math.min(200, Math.max(limit, 50)),
      authMode: "apiKey",
      selectionSet: [
        "userId",
        "nickname",
        "bestScore",
        "bestAt",
        "gamesPlayed",
        "lastRoomCode",
      ],
    })) as {
      data?: (LeaderboardRow | null)[];
      errors?: { message: string }[];
    };
    const rows = (response.data ?? []).filter(
      (r): r is LeaderboardRow =>
        Boolean(r && typeof r.userId === "string" && Number.isFinite(r.bestScore)),
    );
    rows.sort((a, b) => b.bestScore - a.bestScore);
    return rows.slice(0, limit);
  } catch {
    return [];
  }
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
  try {
    await ensureAmplify();
    const client = getDataClient();
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `rpt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const reportedAt = new Date().toISOString();
    const response = (await client.models.ImageReport.create(
      {
        id,
        imageId: opts.imageId,
        reason: opts.reason,
        lat: opts.lat ?? undefined,
        lng: opts.lng ?? undefined,
        roomCode: opts.roomCode ?? undefined,
        playerId: opts.playerId ?? undefined,
        reportedAt,
        bucket: "all",
      },
      { authMode: "apiKey" },
    )) as { data?: unknown; errors?: { message: string }[] };
    if (response.errors?.length) {
      return {
        ok: false,
        error: response.errors.map((e) => e.message).join("; "),
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function fetchImageryReports(
  limit = 40,
): Promise<ImageryReport[]> {
  try {
    await ensureAmplify();
    const client = getDataClient();
    const reportModel = client.models.ImageReport as {
      imageReportsByBucket?: (
        args: { bucket: string },
        opts?: {
          sortDirection?: "ASC" | "DESC";
          limit?: number;
          authMode?: string;
          selectionSet?: string[];
        },
      ) => Promise<{
        data?: Array<{
          id?: string | null;
          imageId?: string | null;
          reason?: string | null;
          lat?: number | null;
          lng?: number | null;
          roomCode?: string | null;
          playerId?: string | null;
          reportedAt?: string | null;
        } | null>;
        errors?: { message: string }[];
      }>;
      list?: (opts?: {
        limit?: number;
        authMode?: string;
        selectionSet?: string[];
      }) => Promise<{
        data?: Array<{
          id?: string | null;
          imageId?: string | null;
          reason?: string | null;
          lat?: number | null;
          lng?: number | null;
          roomCode?: string | null;
          playerId?: string | null;
          reportedAt?: string | null;
        } | null>;
      }>;
    };
    const selectionSet = [
      "id",
      "imageId",
      "reason",
      "lat",
      "lng",
      "roomCode",
      "playerId",
      "reportedAt",
    ];
    let rows: NonNullable<
      Awaited<
        ReturnType<NonNullable<typeof reportModel.list>>
      >["data"]
    > = [];
    if (typeof reportModel.imageReportsByBucket === "function") {
      const response = await reportModel.imageReportsByBucket(
        { bucket: "all" },
        {
          sortDirection: "DESC",
          limit,
          authMode: "apiKey",
          selectionSet,
        },
      );
      rows = response.data ?? [];
    } else if (typeof reportModel.list === "function") {
      const response = await reportModel.list({
        limit,
        authMode: "apiKey",
        selectionSet,
      });
      rows = response.data ?? [];
    }
    return rows
      .filter((r): r is NonNullable<typeof r> => Boolean(r?.id && r.imageId))
      .map((r) => ({
        id: String(r.id),
        imageId: String(r.imageId),
        reason: String(r.reason ?? "other"),
        lat: r.lat ?? null,
        lng: r.lng ?? null,
        roomCode: r.roomCode ?? null,
        playerId: r.playerId ?? null,
        createdAt: r.reportedAt ? Date.parse(r.reportedAt) : Date.now(),
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  } catch {
    return [];
  }
}

export type PoolServerHealth = {
  recentImageCount: number;
  reportCount: number;
};

/** Amplify has no recent-image SQLite table — pool stats are client-side. */
export async function fetchPoolServerHealth(): Promise<PoolServerHealth | null> {
  const reports = await fetchImageryReports(200);
  return { recentImageCount: 0, reportCount: reports.length };
}
