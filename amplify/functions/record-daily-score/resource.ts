import { defineFunction } from "@aws-amplify/backend";

export const recordDailyScore = defineFunction({
  name: "record-daily-score",
  entry: "./handler.ts",
  timeoutSeconds: 15,
  // Same nest as AppSync/Dynamo grants — avoids data⇄function circular CFN deps.
  resourceGroupName: "data",
});
