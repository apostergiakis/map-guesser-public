const DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];

/**
 * Resolve the exact-origin CORS allowlist from `CLIENT_ORIGIN`.
 *
 * The API is served with `credentials: true`, so a reflected/wildcard origin
 * would let any site call it with the caller's session cookie attached. `*` is
 * therefore refused in production rather than silently downgraded.
 *
 * An empty result is valid and is the container default: the web app is served
 * from this same origin, so no cross-origin caller needs to be allowed.
 */
export function resolveCorsOrigins(
  raw: string,
  isProduction: boolean,
): string[] {
  const configured = raw
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0 && o !== "*");

  if (isProduction) {
    if (raw.includes("*")) {
      throw new Error(
        "CLIENT_ORIGIN cannot be '*' in production — credentialed CORS requires an explicit origin allowlist",
      );
    }
    return configured;
  }

  return [...new Set([...configured, ...DEV_ORIGINS])];
}
