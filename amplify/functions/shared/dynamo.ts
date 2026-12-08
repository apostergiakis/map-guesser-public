import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import type { RoomPublic } from "@map-guesser/shared";
import type { RoomState } from "./roomEngine.js";
import { publishRoomUpdate } from "./publish.js";

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));

/**
 * Room storage is split in two on purpose (ADR-014):
 *
 * - `RoomPrivate` (no GraphQL model, no resolver) holds full engine `state`,
 *   including the round answer coordinates and player session-secret hashes.
 *   Only these Lambdas can reach it, and it carries the authoritative OCC
 *   `version`.
 * - `Room` (AppSync model, readable with the public API key) holds only
 *   `publicState` so guests can subscribe to room updates.
 *
 * Never put `state` on the `Room` model — the API key ships to every browser
 * in `amplify_outputs.json`, so anything on that model is world-readable.
 */
export type RoomRecord = {
  code: string;
  version: number;
  state: RoomState;
  updatedAt?: string;
};

/** Orphan sweep: private rows outlive a failed public write by at most a day. */
const PRIVATE_TTL_SECONDS = 24 * 60 * 60;

/**
 * Public `Room` projection table. Resolved explicitly — a fuzzy /ROOM.*TABLE/
 * env scan would happily match ROOM_PRIVATE_TABLE_NAME and publish private
 * state to the API-readable model.
 */
export function getTableName(): string {
  const name =
    process.env.AMPLIFY_DATA_ROOM_TABLE_NAME ??
    process.env.AMPLIFY_DATA_TABLE_NAME;
  if (!name) {
    throw new Error("AMPLIFY_DATA_ROOM_TABLE_NAME not found in environment");
  }
  return name;
}

export function getPrivateTableName(): string {
  const name = process.env.ROOM_PRIVATE_TABLE_NAME;
  if (!name) {
    throw new Error("ROOM_PRIVATE_TABLE_NAME not found in environment");
  }
  return name;
}

function hydrateJson<T>(raw: unknown): T {
  if (typeof raw === "string") {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

function toRecord(item: Record<string, unknown>): RoomRecord {
  return {
    code: String(item.code),
    version: Number(item.version),
    state: hydrateJson<RoomState>(item.state),
    updatedAt: item.updatedAt as string | undefined,
  };
}

export async function getRoom(code: string): Promise<RoomRecord | null> {
  const result = await client.send(
    new GetCommand({
      TableName: getPrivateTableName(),
      Key: { code: code.toUpperCase() },
    }),
  );
  if (!result.Item) return null;
  return toRecord(result.Item);
}

/**
 * Write private state under optimistic concurrency, then project the public
 * view. The conditional write lands first so a lost OCC race never publishes.
 */
export async function putRoom(
  code: string,
  expectedVersion: number,
  state: RoomState,
  publicState: RoomPublic,
): Promise<number> {
  const newVersion = expectedVersion + 1;
  const updatedAt = new Date().toISOString();
  const upperCode = code.toUpperCase();

  const privateItem = {
    code: upperCode,
    version: newVersion,
    state,
    updatedAt,
    ttl: Math.floor(Date.now() / 1000) + PRIVATE_TTL_SECONDS,
  };

  await client.send(
    new PutCommand({
      TableName: getPrivateTableName(),
      Item: privateItem,
      ...(expectedVersion === 0
        ? {
            ConditionExpression: "attribute_not_exists(#code)",
            ExpressionAttributeNames: { "#code": "code" },
          }
        : {
            ConditionExpression: "#version = :expectedVersion",
            ExpressionAttributeNames: { "#version": "version" },
            ExpressionAttributeValues: { ":expectedVersion": expectedVersion },
          }),
    }),
  );

  // Public projection — subscribers read this, so it must never carry `state`.
  const publicItem = {
    code: upperCode,
    version: newVersion,
    publicState,
    updatedAt,
  };

  // The public-table write and the AppSync fan-out both just broadcast this
  // already-computed item through two independent channels — neither depends
  // on the other, only on the private OCC write above having already
  // succeeded. Running them concurrently (instead of a third sequential
  // await) cuts a full network round-trip off how long other players wait
  // to see an update, which matters most for time-sensitive room state.
  const [, publishResult] = await Promise.all([
    client.send(
      new PutCommand({
        TableName: getTableName(),
        Item: publicItem,
      }),
    ),
    publishRoomUpdate(publicItem).catch((e: unknown) => e),
  ]);
  if (publishResult) {
    console.error("[putRoom] publish failed", publishResult);
  }

  return newVersion;
}

export async function deleteRoom(code: string): Promise<void> {
  const Key = { code: code.toUpperCase() };
  await Promise.all([
    client.send(new DeleteCommand({ TableName: getPrivateTableName(), Key })),
    client.send(new DeleteCommand({ TableName: getTableName(), Key })),
  ]);
}

export async function listAllRooms(): Promise<RoomRecord[]> {
  const rooms: RoomRecord[] = [];
  let lastKey: Record<string, unknown> | undefined;

  do {
    const result = await client.send(
      new ScanCommand({
        TableName: getPrivateTableName(),
        ExclusiveStartKey: lastKey,
      }),
    );
    for (const item of result.Items ?? []) {
      rooms.push(toRecord(item));
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return rooms;
}
