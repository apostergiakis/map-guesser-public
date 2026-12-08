import { defineFunction } from "@aws-amplify/backend";

/** Sweeps rooms for expired load/round/reveal deadlines. */
export const timerTick = defineFunction({
  name: "timer-tick",
  entry: "./handler.ts",
  timeoutSeconds: 60,
  memoryMB: 512,
  resourceGroupName: "data",
  schedule: "every 1m",
});
