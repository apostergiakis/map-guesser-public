import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { MAP_PRESETS } from "@map-guesser/shared";
import {
  fetchImageryReports,
  fetchPoolServerHealth,
  type ImageryReport,
  type PoolServerHealth,
} from "./api";
import "./Home.css";
import "./PoolHealth.css";

function computePoolStats() {
  const pool = MAP_PRESETS.world;
  const total = pool.length;
  const baked = pool.filter((l) => Boolean(l.imageId)).length;
  const ids = new Set(
    pool.map((l) => l.imageId).filter((id): id is string => Boolean(id)),
  );
  return {
    total,
    baked,
    coveragePct: total ? Math.round((baked / total) * 1000) / 10 : 0,
    uniqueImageIds: ids.size,
  };
}

function formatWhen(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "—";
  }
}

export function PoolHealthPage() {
  const pool = useMemo(() => computePoolStats(), []);
  const [reports, setReports] = useState<ImageryReport[]>([]);
  const [server, setServer] = useState<PoolServerHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [r, s] = await Promise.all([
          fetchImageryReports(40),
          fetchPoolServerHealth(),
        ]);
        if (!cancelled) {
          setReports(r);
          setServer(s);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const reasonCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of reports) {
      map.set(r.reason, (map.get(r.reason) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [reports]);

  return (
    <div className="home">
      <div className="home__stage" aria-hidden>
        <div className="home__aurora home__aurora--a" />
        <div className="home__aurora home__aurora--b" />
        <div className="home__contours" />
        <div className="home__grid" />
      </div>
      <div className="home__layout">
        <header className="home__brand">
          <p className="home__eyebrow">
            <span className="home__eyebrow-dot" />
            Ops
          </p>
          <h1>Pool health</h1>
          <p className="home__lede">
            World bake coverage, recent play rotation, and flagged imagery.
          </p>
        </header>

        <div className="home__form-shell">
          <div className="home__bezel">
            <section className="home__card panel pool-health">
              <div className="pool-health__stats">
                <div>
                  <span className="pool-health__label">Pool size</span>
                  <strong>{pool.total.toLocaleString()}</strong>
                </div>
                <div>
                  <span className="pool-health__label">Baked</span>
                  <strong>
                    {pool.baked.toLocaleString()}
                    <span className="muted"> ({pool.coveragePct}%)</span>
                  </strong>
                </div>
                <div>
                  <span className="pool-health__label">Unique images</span>
                  <strong>{pool.uniqueImageIds.toLocaleString()}</strong>
                </div>
                <div>
                  <span className="pool-health__label">Recent play set</span>
                  <strong>
                    {server ? server.recentImageCount.toLocaleString() : "—"}
                  </strong>
                </div>
              </div>

              <div
                className="pool-health__bar"
                role="img"
                aria-label={`${pool.coveragePct}% bake coverage`}
              >
                <span style={{ width: `${Math.min(100, pool.coveragePct)}%` }} />
              </div>

              {reasonCounts.length > 0 ? (
                <p className="pool-health__reasons muted">
                  Recent flags:{" "}
                  {reasonCounts
                    .map(([reason, n]) => `${reason}×${n}`)
                    .join(" · ")}
                </p>
              ) : null}

              {loading && <p className="muted">Loading reports…</p>}
              {error && <p className="error">{error}</p>}

              {!loading && !error && reports.length === 0 && (
                <p className="muted">No imagery reports yet.</p>
              )}

              {reports.length > 0 && (
                <ul className="pool-health__reports">
                  {reports.map((r) => (
                    <li key={r.id}>
                      <div>
                        <strong>{r.reason}</strong>
                        <span className="muted"> · {formatWhen(r.createdAt)}</span>
                      </div>
                      <code title={r.imageId}>
                        {r.imageId.length > 18
                          ? `${r.imageId.slice(0, 16)}…`
                          : r.imageId}
                      </code>
                      {r.lat != null && r.lng != null ? (
                        <span className="muted">
                          {r.lat.toFixed(3)}, {r.lng.toFixed(3)}
                        </span>
                      ) : (
                        <span className="muted">coords withheld</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <p className="muted pool-health__foot">
                <Link to="/">← Home</Link>
                {" · "}
                Enrich via <code>npm run enrich:mapillary</code> or the scheduled
                GitHub Action.
              </p>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
