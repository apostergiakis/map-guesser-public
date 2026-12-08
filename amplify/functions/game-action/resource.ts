import { defineFunction, secret } from "@aws-amplify/backend";

export const gameAction = defineFunction({
  name: "game-action",
  entry: "./handler.ts",
  timeoutSeconds: 120,
  memoryMB: 1024,
  resourceGroupName: "data",
  environment: {
    MAPILLARY_ACCESS_TOKEN: secret("MAPILLARY_ACCESS_TOKEN"),
  },
});
