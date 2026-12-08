import { defineFunction } from "@aws-amplify/backend";

export const recordMatch = defineFunction({
  name: "record-match",
  entry: "./handler.ts",
  timeoutSeconds: 15,
  resourceGroupName: "data",
});
