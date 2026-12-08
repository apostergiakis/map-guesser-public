import { useEffect, useState } from "react";
import { ensureAmplify, isAmplifyConfigured } from "./amplifyClient";
import { fetchViewerTokenDetailed } from "./api.amplify";
import { usesAmplifyBackend } from "./backendMode";
import { getPlayerId } from "./session";

export type AppConfig = {
  hasMapillary: boolean;
};

export function useConfig() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (usesAmplifyBackend()) {
      void ensureAmplify()
        .then(async () => {
          // Probe Mapillary — missing secret returns a clear error from viewer-token.
          const probe = await fetchViewerTokenDetailed(
            getPlayerId(),
            "__config_probe__",
          );
          if (cancelled) return;
          const missingSecret =
            probe.error != null &&
            /mapillary not configured/i.test(probe.error);
          setConfig({ hasMapillary: !missingSecret });
          setError(
            missingSecret
              ? "Mapillary secret missing — set MAPILLARY_ACCESS_TOKEN in Amplify Hosting secrets and redeploy"
              : null,
          );
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setConfig({ hasMapillary: false });
            setError(
              err instanceof Error
                ? err.message
                : "Amplify backend not configured",
            );
          }
        });
      return () => {
        cancelled = true;
      };
    }

    fetch("/api/config")
      .then((r) => {
        if (!r.ok) throw new Error(`config ${r.status}`);
        return r.json();
      })
      .then((data: { hasMapillary?: boolean }) => {
        if (!cancelled) {
          setConfig({ hasMapillary: Boolean(data.hasMapillary) });
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setConfig({ hasMapillary: false });
          setError(
            "Could not reach local server — run `npm run dev` (web + Express on :3001)",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return {
    config,
    error,
    ready: usesAmplifyBackend()
      ? isAmplifyConfigured() || config != null
      : config != null,
  };
}
