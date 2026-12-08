import type { Handler } from "aws-lambda";
import { getRoom } from "../shared/dynamo.js";
import type { RoomState } from "../shared/roomEngine.js";

type ViewerTokenArgs = {
  playerId: string;
  code: string;
};

type ViewerTokenResult =
  | { accessToken: string }
  | { error: string };

export const handler: Handler = async (event): Promise<ViewerTokenResult> => {
  const args = (event.arguments ?? event) as ViewerTokenArgs;
  const token = process.env.MAPILLARY_ACCESS_TOKEN;

  if (!token) {
    return { error: "Mapillary not configured" };
  }

  const code = args.code?.toUpperCase();
  if (!code) {
    return { error: "Room code required" };
  }

  const record = await getRoom(code);
  if (!record) {
    return { error: "Room not found" };
  }

  const state = record.state as RoomState;
  if (!state.players.some((p) => p.id === args.playerId)) {
    return { error: "Player not in room" };
  }

  return { accessToken: token };
};
