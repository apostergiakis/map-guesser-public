import { type ClientSchema, a, defineData } from "@aws-amplify/backend";
import { gameAction } from "../functions/game-action/resource";
import { recordDailyScore } from "../functions/record-daily-score/resource";
import { recordMatch } from "../functions/record-match/resource";
import { recordRankedScore } from "../functions/record-ranked-score/resource";
import { resolveLocations } from "../functions/resolve-locations/resource";
import { timerTick } from "../functions/timer-tick/resource";
import { viewerToken } from "../functions/viewer-token/resource";

const schema = a
  .schema({
    /**
     * Public room projection only (ADR-014).
     *
     * Private engine state — round answer coordinates, session-secret hashes —
     * lives in the `RoomPrivate` DynamoDB table, which has no model and no
     * resolver here. Do NOT add a `state` field: the public API key ships to
     * every browser in `amplify_outputs.json`, so any field on this model is
     * readable by anyone.
     */
    Room: a
      .model({
        code: a.string().required(),
        version: a.integer().required(),
        /** Public projection for subscriptions (RoomPublic JSON). */
        publicState: a.json().required(),
        updatedAt: a.timestamp(),
      })
      .identifier(["code"])
      .authorization((allow) => [
        // `get` + `listen` only — `list` would let anyone enumerate live rooms.
        // Lambda IAM mutate via schema-level allow.resource().
        allow.publicApiKey().to(["get", "listen"]),
      ]),

    LeaderboardEntry: a
      .model({
        userId: a.id().required(),
        nickname: a.string().required(),
        bestScore: a.integer().required(),
        bestAt: a.datetime().required(),
        gamesPlayed: a.integer().required(),
        /** Last ranked room code that updated this row (dedupe gamesPlayed). */
        lastRoomCode: a.string(),
      })
      .identifier(["userId"])
      .authorization((allow) => [
        allow.publicApiKey().to(["read"]),
        allow.authenticated().to(["read"]),
      ]),

    MatchHistory: a
      .model({
        id: a.id().required(),
        userId: a.id().required(),
        roomCode: a.string().required(),
        preset: a.string().required(),
        movement: a.string().required(),
        totalScore: a.integer().required(),
        placed: a.integer().required(),
        playerCount: a.integer().required(),
        /** Rounds configured for the match (helps read scores across presets). */
        totalRounds: a.integer(),
        ranked: a.boolean().required(),
        /** Daily Challenge flag (optional for older rows). */
        daily: a.boolean(),
        /** UTC day key when daily. */
        dayKey: a.string(),
        /**
         * Per-round answers + this player's guesses
         * (`MatchRoundSnapshot[]` JSON).
         */
        rounds: a.json(),
        playedAt: a.datetime().required(),
      })
      .identifier(["id"])
      .secondaryIndexes((index) => [
        index("userId")
          .sortKeys(["playedAt"])
          .queryField("matchHistoryByUser"),
      ])
      .authorization((allow) => [
        allow.ownerDefinedIn("userId").identityClaim("sub").to(["read"]),
        allow.authenticated().to(["read"]),
      ]),

    /** Best Daily Challenge score per user per UTC day. */
    DailyScore: a
      .model({
        /** `${userId}#${dayKey}` */
        id: a.id().required(),
        userId: a.id().required(),
        dayKey: a.string().required(),
        nickname: a.string().required(),
        score: a.integer().required(),
        roomCode: a.string(),
        playedAt: a.datetime().required(),
      })
      .identifier(["id"])
      .secondaryIndexes((index) => [
        index("dayKey")
          .sortKeys(["score"])
          .queryField("dailyScoresByDay"),
      ])
      .authorization((allow) => [
        allow.publicApiKey().to(["read"]),
        allow.authenticated().to(["read"]),
      ]),

    /**
     * Player-flagged Mapillary imagery (spoiler / blurry / night / broken).
     * Coords optional during live round (answers are withheld until reveal).
     */
    ImageReport: a
      .model({
        id: a.id().required(),
        imageId: a.string().required(),
        reason: a.string().required(),
        lat: a.float(),
        lng: a.float(),
        roomCode: a.string(),
        playerId: a.string(),
        reportedAt: a.datetime().required(),
        /** Constant partition for recent-report queries. */
        bucket: a.string().required(),
      })
      .identifier(["id"])
      .secondaryIndexes((index) => [
        index("bucket")
          .sortKeys(["reportedAt"])
          .queryField("imageReportsByBucket"),
      ])
      .authorization((allow) => [
        allow.publicApiKey().to(["create", "read"]),
        allow.authenticated().to(["create", "read"]),
      ]),

    /** Player actions — replaces Socket.io events. */
    gameAction: a
      .mutation()
      .arguments({
        action: a.string().required(),
        playerId: a.string().required(),
        nickname: a.string(),
        code: a.string(),
        payload: a.json(),
      })
      .returns(a.json())
      .authorization((allow) => [
        allow.publicApiKey(),
        allow.authenticated(),
      ])
      .handler(a.handler.function(gameAction)),

    /** Upsert personal best after a ranked final (Cognito required). */
    recordRankedScore: a
      .mutation()
      .arguments({
        code: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(recordRankedScore)),

    /** Upsert best Daily Challenge score for the room's dayKey (Cognito). */
    recordDailyScore: a
      .mutation()
      .arguments({
        code: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(recordDailyScore)),

    /** Persist finished-game row for signed-in players (party + ranked). */
    recordMatch: a
      .mutation()
      .arguments({
        code: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(recordMatch)),

    /** Mapillary token if player is in the room. */
    viewerToken: a
      .query()
      .arguments({
        playerId: a.string().required(),
        code: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [
        allow.publicApiKey(),
        allow.authenticated(),
      ])
      .handler(a.handler.function(viewerToken)),

    /** Mapillary/bake location resolve (also used inline by gameAction on start). */
    resolveLocations: a
      .query()
      .arguments({
        mapPreset: a.string().required(),
        count: a.integer().required(),
        difficulty: a.string(),
        excludeImageIds: a.string().array(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(resolveLocations)),
  })
  .authorization((allow) => [
    allow.resource(gameAction),
    allow.resource(timerTick),
    allow.resource(viewerToken),
    allow.resource(resolveLocations),
    allow.resource(recordRankedScore),
    allow.resource(recordDailyScore),
    allow.resource(recordMatch),
  ]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "apiKey",
    apiKeyAuthorizationMode: {
      expiresInDays: 365,
    },
  },
});
