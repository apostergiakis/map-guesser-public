import type { Handler } from "aws-lambda";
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
import { isValidDayKey, utcDayKey } from "@map-guesser/shared";
import {
  deleteRoom,
  getRoom,
  listAllRooms,
  putRoom,
} from "../shared/dynamo.js";
import { resolvePlayableLocations } from "../shared/mapillary.js";
import {
  continueReveal,
  createRoom,
  generateSessionSecret,
  heartbeat,
  joinRoom,
  leaveRoom,
  markViewReady,
  rematch,
  rejoinRoom,
  setReady,
  setTeam,
  startGameSync,
  submitGuess,
  tickRoom,
  toPublic,
  updateSettings,
  verifySessionSecret,
  type RoomState,
} from "../shared/roomEngine.js";

type GameActionArgs = {
  action: string;
  playerId: string;
  nickname?: string | null;
  code?: string | null;
  /** AppSync AWSJSON may arrive as object or string. */
  payload?: Record<string, unknown> | string | null;
};

function readPayload(
  raw: GameActionArgs["payload"],
): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

type Ack =
  | {
      ok: true;
      room: RoomPublic;
      result?: PersonalGuessResult;
      sessionSecret?: string;
    }
  | { ok: false; error: string };

function err(message: string): Ack {
  return { ok: false, error: message };
}

function ok(
  room: RoomState,
  extras?: { result?: PersonalGuessResult; sessionSecret?: string },
): Ack {
  return {
    ok: true,
    room: toPublic(room),
    result: extras?.result,
    sessionSecret: extras?.sessionSecret,
  };
}

async function loadAndTick(code: string): Promise<{
  state: RoomState;
  version: number;
  changed: boolean;
} | null> {
  const record = await getRoom(code);
  if (!record) return null;
  const state = record.state;
  // Migrate legacy players missing presence/session fields.
  for (const p of state.players) {
    if (p.lastSeenAt == null) p.lastSeenAt = state.lastActivityAt;
    if (p.sessionSecretHash == null) p.sessionSecretHash = "";
    if (p.role == null) p.role = "active";
  }
  if (!Array.isArray(state.playedImageIds)) state.playedImageIds = [];
  if (state.ranked == null) state.ranked = false;
  if (state.daily == null) state.daily = false;
  if (state.dayKey === undefined) state.dayKey = null;
  const changed = tickRoom(state);
  return { state, version: record.version, changed };
}

async function saveRoom(
  code: string,
  version: number,
  state: RoomState,
  extras?: { result?: PersonalGuessResult; sessionSecret?: string },
): Promise<Ack> {
  try {
    await putRoom(code, version, state, toPublic(state));
    return ok(state, extras);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("ConditionalCheckFailed")) {
      return err("Room was updated elsewhere — please retry");
    }
    throw e;
  }
}

function requireSession(
  state: RoomState,
  playerId: string,
  sessionSecret: unknown,
): string | null {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return "Player not in room";
  // Legacy rooms (pre-secret) allow first authenticated action to bind — reject empty hash with no secret.
  if (!player.sessionSecretHash) {
    return "Session expired — rejoin the room";
  }
  if (!verifySessionSecret(player, typeof sessionSecret === "string" ? sessionSecret : null)) {
    return "Invalid session — rejoin the room";
  }
  return null;
}

/** Ranked / daily seats are Cognito subs — reject API-key impersonation. */
function requireCompetitiveIdentity(
  state: RoomState,
  playerId: string,
  cognitoSub: string | null,
): string | null {
  if (!state.ranked && !state.daily) return null;
  if (!cognitoSub) {
    return state.daily
      ? "Sign in required for Daily Challenge"
      : "Sign in required for ranked play";
  }
  if (cognitoSub !== playerId) {
    return state.daily
      ? "Signed-in account does not match this daily player"
      : "Signed-in account does not match this ranked player";
  }
  return null;
}

function requirePlayerAuth(
  state: RoomState,
  playerId: string,
  sessionSecret: unknown,
  cognitoSub: string | null,
): string | null {
  return (
    requireSession(state, playerId, sessionSecret) ??
    requireCompetitiveIdentity(state, playerId, cognitoSub)
  );
}

export const handler: Handler = async (event): Promise<Ack> => {
  const args = (event.arguments ?? event) as GameActionArgs;
  const { action } = args;
  let playerId = args.playerId;
  const nickname = args.nickname ?? "Player";
  const code = args.code?.toUpperCase() ?? null;
  const payload = readPayload(args.payload);
  const sessionSecret =
    typeof payload.sessionSecret === "string" ? payload.sessionSecret : null;
  const identity = event.identity as
    | { sub?: string; claims?: Record<string, string> }
    | null
    | undefined;
  const cognitoSub =
    (typeof identity?.sub === "string" && identity.sub.length > 0
      ? identity.sub
      : null) ??
    (typeof identity?.claims?.sub === "string" && identity.claims.sub.length > 0
      ? identity.claims.sub
      : null);

  try {
    switch (action) {
      case "sync":
      case "heartbeat": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        if (action === "heartbeat") {
          heartbeat(loaded.state, playerId);
        }
        if (loaded.changed || action === "heartbeat") {
          return saveRoom(code, loaded.version, loaded.state);
        }
        return ok(loaded.state);
      }

      case "create": {
        const daily = Boolean(payload.daily);
        const ranked = Boolean(payload.ranked) && !daily;
        if (daily || ranked) {
          if (!cognitoSub) {
            return err(
              daily
                ? "Sign in to play the Daily Challenge"
                : "Sign in to play ranked",
            );
          }
          playerId = cognitoSub;
        }
        let dayKey: string | null = null;
        if (daily) {
          const today = utcDayKey();
          const requested =
            typeof payload.dayKey === "string" ? payload.dayKey : today;
          if (!isValidDayKey(requested)) {
            return err("Invalid day key");
          }
          if (requested !== today) {
            return err("Daily Challenge is only for today (UTC)");
          }
          dayKey = requested;
        }
        const existing = await listAllRooms();
        if (existing.length >= 200) {
          return err("Too many active rooms — try again later");
        }
        const codes = existing.map((r) => r.code);
        for (let attempt = 0; attempt < 8; attempt++) {
          const secret = generateSessionSecret();
          const room = createRoom({
            playerId,
            nickname,
            isSolo: Boolean(payload.solo) || daily,
            ranked,
            daily,
            dayKey,
            existingCodes: codes,
            sessionSecret: secret,
          });
          try {
            await putRoom(room.code, 0, room, toPublic(room));
            return ok(room, { sessionSecret: secret });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (!msg.includes("ConditionalCheckFailed")) throw e;
            codes.push(room.code);
          }
        }
        return err("Could not allocate a room code — try again");
      }

      case "join": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        if (loaded.state.players.length >= 16) {
          return err("Room is full");
        }
        if (loaded.state.ranked || loaded.state.daily) {
          if (!cognitoSub) {
            return err(
              loaded.state.daily
                ? "Sign in to rejoin Daily Challenge"
                : "Sign in to join a ranked room",
            );
          }
          playerId = cognitoSub;
        }
        const secret = generateSessionSecret();
        joinRoom(loaded.state, {
          playerId,
          nickname,
          sessionSecret: secret,
          priorSecret: sessionSecret,
          ownerVerified: cognitoSub != null && cognitoSub === playerId,
        });
        return saveRoom(code, loaded.version, loaded.state, {
          sessionSecret: secret,
        });
      }

      case "rejoin": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        if (loaded.state.ranked || loaded.state.daily) {
          if (!cognitoSub) {
            return err(
              loaded.state.daily
                ? "Sign in to rejoin Daily Challenge"
                : "Sign in to rejoin a ranked room",
            );
          }
          playerId = cognitoSub;
        }
        const secret = generateSessionSecret();
        rejoinRoom(loaded.state, {
          playerId,
          nickname,
          sessionSecret: secret,
          priorSecret: sessionSecret,
          ownerVerified: cognitoSub != null && cognitoSub === playerId,
        });
        return saveRoom(code, loaded.version, loaded.state, {
          sessionSecret: secret,
        });
      }

      case "leave": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        const { room, deleteRoom: shouldDelete } = leaveRoom(
          loaded.state,
          playerId,
        );
        if (shouldDelete) {
          await deleteRoom(code);
          return ok(room);
        }
        return saveRoom(code, loaded.version, room);
      }

      case "settings": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        updateSettings(loaded.state, playerId, {
          mapPreset: payload.mapPreset as MapPresetId | undefined,
          timerSeconds: payload.timerSeconds as TimerSeconds | undefined,
          teamsEnabled: payload.teamsEnabled as boolean | undefined,
          teamCount: payload.teamCount as number | undefined,
          totalRounds: payload.totalRounds as number | undefined,
          movement: payload.movement as MovementMode | undefined,
          difficulty: payload.difficulty as DifficultyId | undefined,
          suddenDeath: payload.suddenDeath as boolean | undefined,
        });
        return saveRoom(code, loaded.version, loaded.state);
      }

      case "ready": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        setReady(loaded.state, playerId, Boolean(payload.ready));
        return saveRoom(code, loaded.version, loaded.state);
      }

      case "team": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        if (payload.teamId == null) return err("Team required");
        setTeam(loaded.state, playerId, payload.teamId as TeamId);
        return saveRoom(code, loaded.version, loaded.state);
      }

      case "start": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        if (loaded.state.phase === "starting") {
          return err("Game is already starting");
        }
        if (loaded.state.phase !== "lobby") {
          return err("Already started");
        }
        if (loaded.state.hostId !== playerId) {
          return err("Only the host can do that");
        }
        const connected = loaded.state.players.filter((p) => p.connected);
        if (connected.length === 0) return err("No players");
        if (!loaded.state.isSolo) {
          const notReady = connected.filter(
            (p) => !p.ready && p.id !== loaded.state.hostId,
          );
          if (notReady.length > 0) {
            return err("Not all players are ready");
          }
        }

        loaded.state.phase = "starting";
        const lock = await saveRoom(code, loaded.version, loaded.state);
        if (!lock.ok) return lock;

        try {
          const locations = await resolvePlayableLocations(
            loaded.state.settings.mapPreset,
            loaded.state.settings.totalRounds,
            process.env.MAPILLARY_ACCESS_TOKEN,
            new Set(loaded.state.playedImageIds ?? []),
            loaded.state.settings.difficulty,
            loaded.state.daily ? loaded.state.dayKey : null,
          );
          const again = await getRoom(code);
          if (!again) return err("Room not found");
          startGameSync(again.state, playerId, locations);
          return saveRoom(code, again.version, again.state);
        } catch (e) {
          const again = await getRoom(code);
          if (again?.state.phase === "starting") {
            again.state.phase = "lobby";
            try {
              await putRoom(
                code,
                again.version,
                again.state,
                toPublic(again.state),
              );
            } catch {
              /* best-effort unlock */
            }
          }
          throw e;
        }
      }

      case "rematch": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        rematch(loaded.state, playerId);
        return saveRoom(code, loaded.version, loaded.state);
      }

      case "guess": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        const guess = (payload.guess as LatLng | null | undefined) ?? null;
        const { room, result } = submitGuess(loaded.state, playerId, guess);
        try {
          await putRoom(code, loaded.version, room, toPublic(room));
          return ok(room, { result });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes("ConditionalCheckFailed")) {
            return err("Room was updated elsewhere — please retry");
          }
          throw e;
        }
      }

      case "viewReady": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        markViewReady(loaded.state, playerId);
        return saveRoom(code, loaded.version, loaded.state);
      }

      case "continue": {
        if (!code) return err("Room code required");
        const loaded = await loadAndTick(code);
        if (!loaded) return err("Room not found");
        const authErr = requirePlayerAuth(loaded.state, playerId, sessionSecret, cognitoSub);
        if (authErr) return err(authErr);
        continueReveal(loaded.state, playerId);
        return saveRoom(code, loaded.version, loaded.state);
      }

      default:
        return err(`Unknown action: ${action}`);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return err(message);
  }
};
