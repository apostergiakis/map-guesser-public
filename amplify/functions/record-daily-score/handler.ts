import type { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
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

function dailyTable(): string {
  const name = process.env.AMPLIFY_DATA_DAILYSCORE_TABLE_NAME;
  if (!name) throw new Error("DailyScore table not configured");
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

async function placeForDay(
  table: string,
  dayKey: string,
  score: number,
): Promise<{ place: number; total: number }> {
  // GSI sorts ascending by score — page and count how many beat this score.
  try {
    let better = 0;
    let total = 0;
    let cursor: Record<string, unknown> | undefined;
    do {
      const page = await doc.send(
        new QueryCommand({
          TableName: table,
          IndexName: "dailyScoresByDay",
          KeyConditionExpression: "dayKey = :d",
          ExpressionAttributeValues: { ":d": dayKey },
          ExclusiveStartKey: cursor,
        }),
      );
      for (const item of page.Items ?? []) {
        total += 1;
        if (Number(item.score ?? 0) > score) better += 1;
      }
      cursor = page.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (cursor);
    return { place: better + 1, total };
  } catch {
    // Index name may differ until schema is fully deployed — skip place.
    return { place: 1, total: 1 };
  }
}

export const handler: Handler = async (event): Promise<unknown> => {
  const args = (event.arguments ?? event) as Args;
  const identity = (event.identity ?? undefined) as Identity | undefined;
  const userId =
    (typeof identity?.sub === "string" && identity.sub) ||
    (typeof identity?.claims?.sub === "string" && identity.claims.sub) ||
    undefined;
  if (!userId) {
    return { ok: false, error: "Sign in required to record a daily score" };
  }

  const code = String(args.code ?? "").toUpperCase();
  if (!code) return { ok: false, error: "Room code required" };

  const record = await getRoom(code);
  if (!record) return { ok: false, error: "Room not found" };
  const room = record.state;

  if (!room.daily || !room.dayKey || !isRankedSettings(room.settings)) {
    return { ok: false, error: "Not a Daily Challenge game" };
  }
  if (room.phase !== "final") {
    return { ok: false, error: "Game is not finished" };
  }

  const player = room.players.find((p) => p.id === userId);
  if (!player) {
    return { ok: false, error: "You were not in this daily game" };
  }

  const score = player.totalScore;
  const nickname =
    player.nickname?.trim().slice(0, 20) || nicknameFromIdentity(identity);
  const now = new Date().toISOString();
  const table = dailyTable();
  const id = `${userId}#${room.dayKey}`;
  const dayKey = room.dayKey;

  const existing = await doc.send(
    new GetCommand({
      TableName: table,
      Key: { id },
    }),
  );

  if (!existing.Item) {
    await doc.send(
      new PutCommand({
        TableName: table,
        Item: {
          id,
          userId,
          dayKey,
          nickname,
          score,
          roomCode: code,
          playedAt: now,
          createdAt: now,
          updatedAt: now,
        },
      }),
    );
    const ranking = await placeForDay(table, dayKey, score);
    return {
      ok: true,
      score,
      bestScore: score,
      improved: true,
      dayKey,
      place: ranking.place,
      total: ranking.total,
    };
  }

  const prevBest = Number(existing.Item.score ?? 0);
  const lastRoom = String(existing.Item.roomCode ?? "");
  if (lastRoom === code) {
    const ranking = await placeForDay(table, dayKey, prevBest);
    return {
      ok: true,
      score,
      bestScore: prevBest,
      improved: false,
      dayKey,
      place: ranking.place,
      total: ranking.total,
    };
  }

  const improved = score > prevBest;
  if (improved) {
    await doc.send(
      new UpdateCommand({
        TableName: table,
        Key: { id },
        UpdateExpression:
          "SET nickname = :n, score = :s, roomCode = :c, playedAt = :t, updatedAt = :t, createdAt = if_not_exists(createdAt, :t)",
        ExpressionAttributeValues: {
          ":n": nickname,
          ":s": score,
          ":c": code,
          ":t": now,
        },
      }),
    );
  } else {
    await doc.send(
      new UpdateCommand({
        TableName: table,
        Key: { id },
        UpdateExpression:
          "SET nickname = :n, updatedAt = :t, createdAt = if_not_exists(createdAt, :t)",
        ExpressionAttributeValues: {
          ":n": nickname,
          ":t": now,
        },
      }),
    );
  }

  const bestScore = improved ? score : prevBest;
  const ranking = await placeForDay(table, dayKey, bestScore);
  return {
    ok: true,
    score,
    bestScore,
    improved,
    dayKey,
    place: ranking.place,
    total: ranking.total,
  };
};
