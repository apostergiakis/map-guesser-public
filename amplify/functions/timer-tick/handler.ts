import type { Handler } from "aws-lambda";
import { deleteRoom, listAllRooms, putRoom, getRoom } from "../shared/dynamo.js";
import {
  isIdle,
  tickRoom,
  toPublic,
  type RoomState,
} from "../shared/roomEngine.js";

async function persistWithRetry(
  code: string,
  version: number,
  state: RoomState,
  attempts = 3,
): Promise<void> {
  let currentVersion = version;
  let currentState = state;
  for (let i = 0; i < attempts; i++) {
    try {
      await putRoom(code, currentVersion, currentState, toPublic(currentState));
      return;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("ConditionalCheckFailed") || i === attempts - 1) {
        throw e;
      }
      const fresh = await getRoom(code);
      if (!fresh) return;
      currentState = fresh.state;
      currentVersion = fresh.version;
      if (!tickRoom(currentState)) return;
    }
  }
}

export const handler: Handler = async () => {
  const records = await listAllRooms();

  for (const record of records) {
    const state = record.state as RoomState;
    for (const p of state.players) {
      if (p.lastSeenAt == null) p.lastSeenAt = state.lastActivityAt;
      if (p.sessionSecretHash == null) p.sessionSecretHash = "";
      if (p.role == null) p.role = "active";
    }
    const changed = tickRoom(state);

    if (changed) {
      try {
        await persistWithRetry(record.code, record.version, state);
      } catch {
        // Skip this room this cycle if OCC keeps losing.
      }
      continue;
    }

    if (isIdle(state)) {
      await deleteRoom(record.code);
    }
  }
};
