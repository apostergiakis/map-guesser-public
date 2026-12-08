/** True when UI is wired to AppSync/Lambda (not local Express). */
export function usesAmplifyBackend(): boolean {
  return import.meta.env.VITE_BACKEND === "amplify";
}

export function busyBootCopy(kind: "room" | "join" | "start" | "generic"): {
  label: string;
  detail?: string;
} {
  const amplify = usesAmplifyBackend();
  if (kind === "start") {
    return {
      label: "Scouting locations…",
      detail: amplify
        ? "Waking Mapillary resolver (Lambda cold start can take ~5–15s)."
        : "Using prebaked Mapillary coverage when available.",
    };
  }
  if (kind === "join") {
    return {
      label: "Joining room…",
      detail: amplify
        ? "Contacting AppSync — first call may wait on a cold Lambda."
        : undefined,
    };
  }
  if (kind === "room") {
    return {
      label: "Creating your room…",
      detail: amplify
        ? "Waking game servers. First request after idle can take a few seconds."
        : undefined,
    };
  }
  return {
    label: "Warming up Map Guesser…",
    detail: amplify
      ? "AWS Lambda may be cold — hang tight."
      : undefined,
  };
}
