import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";

/** Loose client — schema types land after `ampx sandbox` / codegen. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DataClient = any;

let client: DataClient | null = null;
let configurePromise: Promise<void> | null = null;

function isPlaceholder(outputs: Record<string, unknown>): boolean {
  const data = outputs.data as { url?: string; api_key?: string } | undefined;
  const url = data?.url ?? "";
  const key = data?.api_key ?? "";
  return (
    url.includes("placeholder") ||
    key.includes("placeholder") ||
    key.includes("da2-placeholder")
  );
}

function isLocalHost(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

function asUrlList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((u): u is string => typeof u === "string");
  if (typeof value === "string") {
    return value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function pickRedirect(urls: string[]): string[] {
  if (urls.length <= 1) return urls;
  const local = isLocalHost();
  const match = urls.find((u) =>
    local ? /localhost|127\.0\.0\.1/.test(u) : !/localhost|127\.0\.0\.1/.test(u),
  );
  return [match ?? urls[0]!];
}

/**
 * Prefer the redirect URI that matches the current origin when Gen 2
 * emits multiple callback URLs (localhost + Hosting).
 */
function outputsForCurrentOrigin(
  outputs: Record<string, unknown>,
): Record<string, unknown> {
  const auth = outputs.auth as Record<string, unknown> | undefined;
  if (!auth) return outputs;
  const oauth = auth.oauth as Record<string, unknown> | undefined;
  if (!oauth) return outputs;

  const signInKey = "redirect_sign_in_uri" in oauth
    ? "redirect_sign_in_uri"
    : "redirectSignIn" in oauth
      ? "redirectSignIn"
      : null;
  const signOutKey = "redirect_sign_out_uri" in oauth
    ? "redirect_sign_out_uri"
    : "redirectSignOut" in oauth
      ? "redirectSignOut"
      : null;

  if (!signInKey && !signOutKey) return outputs;

  const nextOauth = { ...oauth };
  if (signInKey) {
    nextOauth[signInKey] = pickRedirect(asUrlList(oauth[signInKey]));
  }
  if (signOutKey) {
    nextOauth[signOutKey] = pickRedirect(asUrlList(oauth[signOutKey]));
  }

  return {
    ...outputs,
    auth: {
      ...auth,
      oauth: nextOauth,
    },
  };
}

async function loadOutputs(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch("/amplify_outputs.json");
    if (res.ok) return (await res.json()) as Record<string, unknown>;
  } catch {
    /* ignore */
  }
  return null;
}

/** Configure Amplify once (sandbox / Hosting outputs). */
export function ensureAmplify(): Promise<void> {
  if (client) return Promise.resolve();
  if (!configurePromise) {
    configurePromise = (async () => {
      const outputs = await loadOutputs();
      if (!outputs) {
        throw new Error(
          "amplify_outputs.json not found — run sandbox or wait for Hosting pipeline-deploy to emit it",
        );
      }
      if (isPlaceholder(outputs)) {
        throw new Error(
          "amplify_outputs.json is still a placeholder — run: npm run amplify:sandbox && cp amplify_outputs.json apps/web/public/",
        );
      }
      Amplify.configure(outputsForCurrentOrigin(outputs));
      client = generateClient();
    })();
  }
  return configurePromise;
}

export function getDataClient(): DataClient {
  if (!client) {
    throw new Error("Amplify not configured — call ensureAmplify() first");
  }
  return client;
}

export function isAmplifyConfigured(): boolean {
  return client != null;
}
