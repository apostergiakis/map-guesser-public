import { defineFunction, secret } from "@aws-amplify/backend";

export const viewerToken = defineFunction({
  name: "viewer-token",
  entry: "./handler.ts",
  timeoutSeconds: 10,
  memoryMB: 256,
  resourceGroupName: "data",
  environment: {
    MAPILLARY_ACCESS_TOKEN: secret("MAPILLARY_ACCESS_TOKEN"),
  },
});
