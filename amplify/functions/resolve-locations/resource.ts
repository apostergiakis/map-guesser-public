import { defineFunction, secret } from "@aws-amplify/backend";

/**
 * Standalone Mapillary/bake location resolver.
 * Invoked from game-action on start (same secret); also deployable for warm tests.
 */
export const resolveLocations = defineFunction({
  name: "resolve-locations",
  entry: "./handler.ts",
  timeoutSeconds: 60,
  memoryMB: 1024,
  resourceGroupName: "data",
  environment: {
    MAPILLARY_ACCESS_TOKEN: secret("MAPILLARY_ACCESS_TOKEN"),
  },
});
