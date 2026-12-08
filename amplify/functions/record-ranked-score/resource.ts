import { defineFunction } from "@aws-amplify/backend";

export const recordRankedScore = defineFunction({
  name: "record-ranked-score",
  entry: "./handler.ts",
  timeoutSeconds: 15,
  // Same nest as AppSync/Dynamo grants — avoids data⇄function circular CFN deps.
  resourceGroupName: "data",
});
