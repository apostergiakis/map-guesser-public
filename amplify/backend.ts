import { defineBackend } from "@aws-amplify/backend";
import { RemovalPolicy, Tags } from "aws-cdk-lib";
import {
  AttributeType,
  BillingMode,
  Table,
  TableEncryption,
} from "aws-cdk-lib/aws-dynamodb";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { gameAction } from "./functions/game-action/resource";
import { recordDailyScore } from "./functions/record-daily-score/resource";
import { recordMatch } from "./functions/record-match/resource";
import { recordRankedScore } from "./functions/record-ranked-score/resource";
import { resolveLocations } from "./functions/resolve-locations/resource";
import { timerTick } from "./functions/timer-tick/resource";
import { viewerToken } from "./functions/viewer-token/resource";

/**
 * Map Guesser Amplify Gen 2 backend.
 * Guests use API key; Ranked / Daily / leaderboard / history use Cognito.
 * Deploy: AWS_REGION=us-east-1 npx ampx sandbox --once
 */
const backend = defineBackend({
  auth,
  data,
  gameAction,
  timerTick,
  viewerToken,
  resolveLocations,
  recordRankedScore,
  recordDailyScore,
  recordMatch,
});

Tags.of(backend.stack).add("cbqr-playground", "true");
Tags.of(backend.stack).add("Project", "map-guesser");
Tags.of(backend.stack).add("ManagedBy", "amplify-gen2");

/** Direct DynamoDB access for OCC room writes (custom resolvers use Document Client). */
const roomTable = backend.data.resources.tables["Room"];
const leaderboardTable = backend.data.resources.tables["LeaderboardEntry"];
const matchHistoryTable = backend.data.resources.tables["MatchHistory"];
const dailyScoreTable = backend.data.resources.tables["DailyScore"];

/**
 * Private room state (ADR-014) — round answers and session-secret hashes.
 */
const roomPrivateStack = backend.createStack("RoomPrivate");
const roomPrivateTable = new Table(roomPrivateStack, "RoomPrivateTable", {
  partitionKey: { name: "code", type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  encryption: TableEncryption.AWS_MANAGED,
  timeToLiveAttribute: "ttl",
  removalPolicy: RemovalPolicy.RETAIN,
});

roomPrivateTable.grantReadWriteData(backend.gameAction.resources.lambda);
roomPrivateTable.grantReadWriteData(backend.timerTick.resources.lambda);
roomPrivateTable.grantReadData(backend.viewerToken.resources.lambda);
roomPrivateTable.grantReadData(backend.recordRankedScore.resources.lambda);
roomPrivateTable.grantReadData(backend.recordDailyScore.resources.lambda);
roomPrivateTable.grantReadData(backend.recordMatch.resources.lambda);

roomTable.grantReadWriteData(backend.gameAction.resources.lambda);
roomTable.grantReadWriteData(backend.timerTick.resources.lambda);
leaderboardTable.grantReadWriteData(backend.recordRankedScore.resources.lambda);
matchHistoryTable.grantReadWriteData(backend.recordMatch.resources.lambda);
dailyScoreTable.grantReadWriteData(backend.recordDailyScore.resources.lambda);

backend.gameAction.addEnvironment(
  "AMPLIFY_DATA_ROOM_TABLE_NAME",
  roomTable.tableName,
);
backend.timerTick.addEnvironment(
  "AMPLIFY_DATA_ROOM_TABLE_NAME",
  roomTable.tableName,
);

for (const fn of [
  backend.gameAction,
  backend.timerTick,
  backend.viewerToken,
  backend.recordRankedScore,
  backend.recordDailyScore,
  backend.recordMatch,
]) {
  fn.addEnvironment("ROOM_PRIVATE_TABLE_NAME", roomPrivateTable.tableName);
}

backend.recordRankedScore.addEnvironment(
  "AMPLIFY_DATA_LEADERBOARDENTRY_TABLE_NAME",
  leaderboardTable.tableName,
);
backend.recordDailyScore.addEnvironment(
  "AMPLIFY_DATA_DAILYSCORE_TABLE_NAME",
  dailyScoreTable.tableName,
);
backend.recordMatch.addEnvironment(
  "AMPLIFY_DATA_MATCHHISTORY_TABLE_NAME",
  matchHistoryTable.tableName,
);
