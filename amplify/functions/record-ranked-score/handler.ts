import type { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { isRankedSettings } from "@map-guesser/shared";
import { getRoom } from "../shared/dynamo.js";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));

type Args = {
  code: string;
};

type Identity = {
  sub?: string;
  username?: string;
  claims?: Record<string, string>;
};

function leaderboardTable(): string {
  const name = process.env.AMPLIFY_DATA_LEADERBOARDENTRY_TABLE_NAME;
  if (!name) throw new Error("Leaderboard table not configured");
  return name;
}

function nicknameFromIdentity(identity: Identity | undefined): string {
  const claims = identity?.claims ?? {};
  return (
    claims.nickname ||
    claims.preferred_username ||
    claims.email?.split("@")[0] ||
    identity?.username ||
    "Player"
  ).slice(0, 20);
}

export const handler: Handler = async (event): Promise<unknown> => {
  const args = (event.arguments ?? event) as Args;
  const identity = (event.identity ?? undefined) as Identity | undefined;
  const userId =
    (typeof identity?.sub === "string" && identity.sub) ||
    (typeof identity?.claims?.sub === "string" && identity.claims.sub) ||
    undefined;
  if (!userId) {
    return { ok: false, error: "Sign in required to record a ranked score" };
  }

  const code = String(args.code ?? "").toUpperCase();
  if (!code) return { ok: false, error: "Room code required" };

  const record = await getRoom(code);
  if (!record) return { ok: false, error: "Room not found" };
  const room = record.state;

  if (!room.ranked || !isRankedSettings(room.settings)) {
    return { ok: false, error: "Not a ranked game" };
  }
  if (room.phase !== "final") {
    return { ok: false, error: "Game is not finished" };
  }

  const player = room.players.find((p) => p.id === userId);
  if (!player) {
    return { ok: false, error: "You were not in this ranked game" };
  }

  const score = player.totalScore;
  const nickname =
    player.nickname?.trim().slice(0, 20) || nicknameFromIdentity(identity);
  const now = new Date().toISOString();
  const table = leaderboardTable();

  const existing = await doc.send(
    new GetCommand({
      TableName: table,
      Key: { userId },
    }),
  );

  if (!existing.Item) {
    await doc.send(
      new PutCommand({
        TableName: table,
        Item: {
          userId,
          nickname,
          bestScore: score,
          bestAt: now,
          gamesPlayed: 1,
          lastRoomCode: code,
          // Amplify Data model timestamps — required by AppSync list resolvers.
          createdAt: now,
          updatedAt: now,
        },
      }),
    );
    return { ok: true, bestScore: score, improved: true };
  }

  const prevBest = Number(existing.Item.bestScore ?? 0);
  const prevGames = Number(existing.Item.gamesPlayed ?? 0);
  const lastRoomCode = String(existing.Item.lastRoomCode ?? "");
  if (lastRoomCode === code) {
    // Backfill timestamps if an older write omitted them (AppSync list needs them).
    if (!existing.Item.createdAt || !existing.Item.updatedAt) {
      await doc.send(
        new UpdateCommand({
          TableName: table,
          Key: { userId },
          UpdateExpression:
            "SET createdAt = if_not_exists(createdAt, :t), updatedAt = if_not_exists(updatedAt, :t)",
          ExpressionAttributeValues: { ":t": now },
        }),
      );
    }
    return {
      ok: true,
      bestScore: prevBest,
      improved: false,
    };
  }

  const improved = score > prevBest;
  await doc.send(
    new UpdateCommand({
      TableName: table,
      Key: { userId },
      UpdateExpression: improved
        ? "SET nickname = :n, bestScore = :s, bestAt = :t, lastRoomCode = :c, updatedAt = :t, createdAt = if_not_exists(createdAt, :t), gamesPlayed = if_not_exists(gamesPlayed, :z) + :one"
        : "SET nickname = :n, lastRoomCode = :c, updatedAt = :t, createdAt = if_not_exists(createdAt, :t), gamesPlayed = if_not_exists(gamesPlayed, :z) + :one",
      ExpressionAttributeValues: improved
        ? {
            ":n": nickname,
            ":s": score,
            ":t": now,
            ":c": code,
            ":z": 0,
            ":one": 1,
          }
        : {
            ":n": nickname,
            ":c": code,
            ":t": now,
            ":z": 0,
            ":one": 1,
          },
    }),
  );

  return {
    ok: true,
    bestScore: improved ? score : prevBest,
    improved,
    gamesPlayed: prevGames + 1,
  };
};
