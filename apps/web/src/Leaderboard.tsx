import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchLeaderboard, type LeaderboardRow } from "./api";
import "./Home.css";

export function LeaderboardPage() {
  const [rows, setRows] = useState<LeaderboardRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await fetchLeaderboard(50);
        if (!cancelled) setRows(data);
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

  const topScore = Math.max(rows[0]?.bestScore ?? 1, 1);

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
            Competitive
          </p>
          <h1>Leaderboard</h1>
          <p className="home__lede">
            Best single Ranked game — Party never counts.
          </p>
        </header>
        <div className="home__form-shell">
          <div className="home__bezel">
            <section className="home__card panel">
            {loading && <p className="muted">Loading…</p>}
            {error && <p className="error">{error}</p>}
            {!loading && !error && rows.length === 0 && (
              <p className="muted">No ranked scores yet — be the first.</p>
            )}
            {rows.length > 0 && (
              <ol className="leaderboard">
                {rows.map((r, i) => {
                  const pct = Math.round((r.bestScore / topScore) * 100);
                  return (
                    <li key={r.userId}>
                      <span className="leaderboard__rank">{i + 1}</span>
                      <span className="leaderboard__main">
                        <span className="leaderboard__name">{r.nickname}</span>
                        <span
                          className="leaderboard__bar"
                          role="img"
                          aria-label={`${pct}% of the top score`}
                        >
                          <span
                            className="leaderboard__bar-fill"
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </span>
                      <span className="leaderboard__score">
                        {r.bestScore.toLocaleString()} pts
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            <div className="home__actions" style={{ marginTop: "1rem" }}>
              <Link className="button-link" to="/">
                Back home
              </Link>
            </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
