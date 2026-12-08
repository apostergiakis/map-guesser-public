import { useEffect, useState } from "react";
import { fetchViewerToken } from "./api";
import { fetchViewerTokenDetailed } from "./api.amplify";
import { usesAmplifyBackend } from "./backendMode";

/** Room-gated Mapillary token for the street viewer. */
export function useViewerToken(
  playerId: string,
  roomCode: string | null,
  enabled: boolean,
) {
  const active = Boolean(enabled && roomCode);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active || !roomCode) {
      return;
    }
    let cancelled = false;
    let attempts = 0;

    const load = async () => {
      attempts += 1;
      if (usesAmplifyBackend()) {
        const res = await fetchViewerTokenDetailed(playerId, roomCode);
        if (cancelled) return;
        if (res.token) {
          setToken(res.token);
          setError(null);
          return;
        }
        // Membership can lag briefly after start — retry a few times.
        if (
          attempts < 4 &&
          res.error &&
          /not in room|Player not in room/i.test(res.error)
        ) {
          window.setTimeout(() => {
            if (!cancelled) void load();
          }, 800 * attempts);
          return;
        }
        setToken(null);
        setError(res.error ?? "Could not load street imagery token");
        return;
      }

      const t = await fetchViewerToken(playerId, roomCode);
      if (cancelled) return;
      setError(t ? null : "Could not load street imagery token");
      setToken(t);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [playerId, roomCode, active, tick]);

  return {
    token: active ? token : null,
    error: active ? error : null,
    refresh: () => setTick((n) => n + 1),
  };
}
