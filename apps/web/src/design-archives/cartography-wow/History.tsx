import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchMatchHistory, type MatchHistoryItem } from "./api";
import "./Home.css";

export function HistoryPage() {
  const [matches, setMatches] = useState<MatchHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await fetchMatchHistory();
        if (!cancelled) setMatches(rows);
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
            Progress
          </p>
          <h1>History</h1>
          <p className="home__lede">Your last 20 finished games while signed in.</p>
        </header>
        <div className="home__form-shell">
          <div className="home__bezel">
            <section className="home__card panel">
              {loading && <p className="muted">Loading…</p>}
              {error && <p className="error">{error}</p>}
              {!loading && !error && matches.length === 0 ? (
                <p className="muted">
                  No matches yet — finish a game while logged in.
                </p>
              ) : (
                <ul className="history-list">
                  {matches.map((m) => (
                    <li key={m.id}>
                      <span>
                        #{m.placed}/{m.playerCount} · {m.preset} · {m.movement}
                        {m.ranked ? " · Ranked" : " · Party"}
                      </span>
                      <strong>{m.totalScore.toLocaleString()} pts</strong>
                      <span className="muted">
                        {new Date(m.playedAt).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <Link className="button-link" to="/">
                Back home
              </Link>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
