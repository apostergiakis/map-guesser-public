import type { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";
import { matchRoundsForPlayer } from "@map-guesser/shared";
import { getRoom } from "../shared/dynamo.js";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));

type Args = {
  code: string;
};

type Identity = {
  sub?: string;
};

function matchHistoryTable(): string {
  const name = process.env.AMPLIFY_DATA_MATCHHISTORY_TABLE_NAME;
  if (!name) throw new Error("MatchHistory table not configured");
  return name;
}

export const handler: Handler = async (event): Promise<unknown> => {
  const args = (event.arguments ?? event) as Args;
  const identity = (event.identity ?? undefined) as Identity | undefined;
  const userId = identity?.sub;
  if (!userId) {
    return { ok: false, error: "Sign in required to record match history" };
  }

  const code = String(args.code ?? "").toUpperCase();
  if (!code) return { ok: false, error: "Room code required" };

  const record = await getRoom(code);
  if (!record) return { ok: false, error: "Room not found" };
  const room = record.state;

  if (room.phase !== "final") {
    return { ok: false, error: "Game is not finished" };
  }

  const player = room.players.find((p) => p.id === userId);
  if (!player) {
    return { ok: false, error: "You were not in this game" };
  }

  const sorted = [...room.players].sort((a, b) => b.totalScore - a.totalScore);
  const placed = sorted.findIndex((p) => p.id === userId) + 1;
  const playedAt = new Date().toISOString();
  const id = `${userId}#${code}`;
  const totalRounds =
    room.settings?.totalRounds ??
    room.roundHistory?.length ??
    room.locations?.length ??
    0;
  const rounds = matchRoundsForPlayer(room.roundHistory, userId);
  const daily = Boolean(room.daily);

  await doc.send(
    new PutCommand({
      TableName: matchHistoryTable(),
      Item: {
        id,
        userId,
        roomCode: code,
        preset: room.settings.mapPreset ?? "world",
        movement: room.settings.movement ?? "classic",
        totalScore: player.totalScore,
        placed,
        playerCount: room.players.length,
        totalRounds: Number(totalRounds) || undefined,
        ranked: Boolean(room.ranked),
        daily,
        dayKey: daily ? room.dayKey ?? null : null,
        rounds: rounds.length > 0 ? rounds : undefined,
        playedAt,
        createdAt: playedAt,
        updatedAt: playedAt,
      },
    }),
  );

  return { ok: true, id, rounds: rounds.length };
};
