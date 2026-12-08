import type { Server, Socket } from "socket.io";
import type {
  DifficultyId,
  LatLng,
  MapPresetId,
  MovementMode,
  TeamId,
  TimerSeconds,
} from "@map-guesser/shared";
import { openRoomDb, type RoomDb } from "./db.js";
import { RoomManager, generateSessionSecret, type Room } from "./rooms.js";

type SeatAck = (
  res:
    | { ok: true; room: unknown; sessionSecret: string }
    | { ok: false; error: string },
) => void;

type ClientToServer = {
  "room:create": (
    payload: {
      playerId: string;
      nickname: string;
      solo?: boolean;
      ranked?: boolean;
      daily?: boolean;
      dayKey?: string;
    },
    ack: SeatAck,
  ) => void;
  "room:join": (
    payload: {
      code: string;
      playerId: string;
      nickname: string;
      sessionSecret?: string;
    },
    ack: SeatAck,
  ) => void;
  "room:rejoin": (
    payload: {
      code: string;
      playerId: string;
      nickname: string;
      sessionSecret?: string;
    },
    ack: SeatAck,
  ) => void;
  "room:leave": () => void;
  "lobby:settings": (
    payload: {
      mapPreset?: MapPresetId;
      timerSeconds?: TimerSeconds;
      teamsEnabled?: boolean;
      teamCount?: number;
      totalRounds?: number;
      movement?: MovementMode;
      difficulty?: DifficultyId;
      suddenDeath?: boolean;
    },
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
  "lobby:ready": (
    payload: { ready: boolean },
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
  "lobby:team": (
    payload: { teamId: TeamId },
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
  "game:start": (
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
  "game:rematch": (
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
  "guess:submit": (
    payload: { guess: LatLng | null },
    ack: (
      res:
        | { ok: true; result?: { guess: LatLng | null; distanceKm: number | null; score: number } }
        | { ok: false; error: string },
    ) => void,
  ) => void;
  "round:view-ready": (
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
  "round:continue": (
    ack: (res: { ok: true } | { ok: false; error: string }) => void,
  ) => void;
};

function emitRoom(io: Server, room: Room, manager: RoomManager): void {
  const payload = manager.toPublic(room);
  io.to(room.code).emit("room:state", payload);
}

export function registerSockets(
  io: Server,
  mapillaryToken: string | undefined | (() => string | undefined),
  db?: RoomDb,
): RoomManager {
  const store = db ?? openRoomDb();

  const manager = new RoomManager(
    (room) => {
      emitRoom(io, room, manager);
      store.saveRoom(manager.serialize(room));
    },
    mapillaryToken,
    {
      onRoomDeleted: (code) => store.deleteRoom(code),
      getRecentImageIds: () => store.getRecentImageIds(),
      rememberImageIds: (ids) => store.rememberImageIds(ids),
    },
  );

  manager.hydrateFromSnapshots(store.loadAll());

  io.on("connection", (socket: Socket) => {
    const ackError = (error: unknown) =>
      error instanceof Error ? error.message : "Unknown error";

    socket.on("room:create", (payload, ack) => {
      try {
        const sessionSecret = generateSessionSecret();
        const room = manager.createRoom({
          playerId: payload.playerId,
          nickname: payload.nickname,
          socketId: socket.id,
          sessionSecret,
          isSolo: Boolean(payload.solo),
          ranked: Boolean(payload.ranked),
          daily: Boolean(payload.daily),
          dayKey: typeof payload.dayKey === "string" ? payload.dayKey : null,
        });
        void socket.join(room.code);
        ack({ ok: true, room: manager.toPublic(room), sessionSecret });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("room:join", (payload, ack) => {
      try {
        const sessionSecret = generateSessionSecret();
        const room = manager.joinRoom({
          code: payload.code,
          playerId: payload.playerId,
          nickname: payload.nickname,
          socketId: socket.id,
          sessionSecret,
          priorSecret:
            typeof payload.sessionSecret === "string"
              ? payload.sessionSecret
              : null,
        });
        void socket.join(room.code);
        ack({ ok: true, room: manager.toPublic(room), sessionSecret });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("room:rejoin", (payload, ack) => {
      try {
        const sessionSecret = generateSessionSecret();
        const room = manager.rejoinRoom({
          code: payload.code,
          playerId: payload.playerId,
          nickname: payload.nickname,
          socketId: socket.id,
          sessionSecret,
          priorSecret:
            typeof payload.sessionSecret === "string"
              ? payload.sessionSecret
              : null,
        });
        void socket.join(room.code);
        ack({ ok: true, room: manager.toPublic(room), sessionSecret });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("room:leave", () => {
      const room = manager.leaveSocket(socket.id);
      if (room) emitRoom(io, room, manager);
    });

    socket.on("lobby:settings", (payload, ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = manager.updateSettings(binding.roomCode, binding.playerId, payload);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("lobby:ready", (payload, ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = manager.setReady(binding.roomCode, binding.playerId, payload.ready);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("lobby:team", (payload, ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = manager.setTeam(binding.roomCode, binding.playerId, payload.teamId);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("game:start", async (ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = await manager.startGame(binding.roomCode, binding.playerId);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("game:rematch", (ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = manager.rematch(binding.roomCode, binding.playerId);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("guess:submit", (payload, ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const { room, result } = manager.submitGuess(
          binding.roomCode,
          binding.playerId,
          payload.guess,
        );
        ack({ ok: true, result });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("round:view-ready", (ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = manager.markViewReady(binding.roomCode, binding.playerId);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("round:continue", (ack) => {
      try {
        const binding = manager.getBinding(socket.id);
        if (!binding) throw new Error("Not in a room");
        const room = manager.continueReveal(binding.roomCode, binding.playerId);
        ack({ ok: true });
        emitRoom(io, room, manager);
      } catch (e) {
        ack({ ok: false, error: ackError(e) });
      }
    });

    socket.on("disconnect", () => {
      const room = manager.leaveSocket(socket.id);
      if (room) emitRoom(io, room, manager);
    });

    void (null as unknown as ClientToServer);
  });

  return manager;
}
