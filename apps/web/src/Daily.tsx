import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  MapContainer,
  Marker,
  TileLayer,
  useMap,
} from "react-leaflet";
import L from "leaflet";
import {
  pickLocationsForSeed,
  RANKED_SETTINGS,
  utcDayKey,
} from "@map-guesser/shared";
import {
  fetchDailyLeaderboard,
  fetchMe,
  type DailyLeaderboardRow,
} from "./api";
import "leaflet/dist/leaflet.css";
import "./Home.css";
import "./Game.css";

const MAP_TILES =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
const MAP_ATTR =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, TomTom, FAO, NOAA, USGS';

function shiftDayKey(dayKey: string, delta: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  return dt.toISOString().slice(0, 10);
}

function markerIcon(color: string, label = "") {
  return L.divIcon({
    className: "guess-marker",
    html: `<span style="--m:${color}">${label}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function FitBounds({
  points,
}: {
  points: Array<{ lat: number; lng: number }>;
}) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng]));
    map.fitBounds(bounds.pad(0.4), { animate: false, maxZoom: 4 });
  }, [map, points]);
  return null;
}

export function DailyPage() {
  const { dayKey: paramDay } = useParams();
  const today = utcDayKey();
  const dayKey =
    paramDay && /^\d{4}-\d{2}-\d{2}$/.test(paramDay) ? paramDay : today;
  const [rows, setRows] = useState<DailyLeaderboardRow[]>([]);
  const [userId, setUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void fetchMe().then((me) => {
      if (!cancelled) setUserId(me?.id ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Inside the async body, not the effect body: a synchronous setState here
      // triggers a cascading render (react-hooks/set-state-in-effect).
      setLoading(true);
      setError(null);
      try {
        const data = await fetchDailyLeaderboard(dayKey, 50);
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
  }, [dayKey]);

  const topScore = Math.max(rows[0]?.score ?? 1, 1);
  const isToday = dayKey === today;
  const playedToday =
    Boolean(userId) && rows.some((r) => r.userId === userId);
  const canRevealAnswers = !isToday || playedToday;

  const daySpots = useMemo(() => {
    if (!canRevealAnswers) return [];
    return pickLocationsForSeed(
      "world",
      RANKED_SETTINGS.totalRounds,
      dayKey,
      RANKED_SETTINGS.difficulty,
    );
  }, [canRevealAnswers, dayKey]);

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
            Daily Challenge
          </p>
          <h1>{isToday ? "Today’s board" : dayKey}</h1>
          <p className="home__lede">
            Same five World spots for everyone · best score wins the day.
          </p>
        </header>
        <div className="home__form-shell">
          <div className="home__bezel">
            <section className="home__card panel">
              <div className="home__actions" style={{ marginBottom: "1rem" }}>
                <Link
                  className="button-link secondary"
                  to={`/daily/${shiftDayKey(dayKey, -1)}`}
                >
                  Previous day
                </Link>
                {!isToday ? (
                  <Link className="button-link secondary" to="/daily">
                    Today
                  </Link>
                ) : null}
                {!isToday && dayKey < today ? (
                  <Link
                    className="button-link secondary"
                    to={`/daily/${shiftDayKey(dayKey, 1)}`}
                  >
                    Next day
                  </Link>
                ) : null}
              </div>
              {loading && <p className="muted">Loading…</p>}
              {error && <p className="error">{error}</p>}
              {!loading && !error && rows.length === 0 && (
                <p className="muted">No scores yet for this day.</p>
              )}
              {rows.length > 0 && (
                <ol className="leaderboard">
                  {rows.map((r, i) => {
                    const pct = Math.round((r.score / topScore) * 100);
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
                          {r.score.toLocaleString()} pts
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}

              {canRevealAnswers && daySpots.length > 0 ? (
                <div className="daily-answers">
                  <h2 className="home__recent-title">Day’s five spots</h2>
                  <p className="muted" style={{ marginTop: 0 }}>
                    Seeded from {dayKey}
                    {isToday
                      ? " · unlocked after you submit a score"
                      : " · past day"}
                    .
                  </p>
                  <ol className="daily-answers__list">
                    {daySpots.map((loc, i) => (
                      <li key={`${loc.lat},${loc.lng}`}>
                        Round {i + 1}: {loc.lat.toFixed(2)}, {loc.lng.toFixed(2)}
                      </li>
                    ))}
                  </ol>
                  <div className="daily-answers__map-wrap">
                    <MapContainer
                      className="daily-answers__map"
                      center={[20, 0]}
                      zoom={1}
                      scrollWheelZoom={false}
                    >
                      <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
                      <FitBounds points={daySpots} />
                      {daySpots.map((loc, i) => (
                        <Marker
                          key={`${loc.lat},${loc.lng}`}
                          position={[loc.lat, loc.lng]}
                          icon={markerIcon("#2a6791", String(i + 1))}
                        />
                      ))}
                    </MapContainer>
                  </div>
                </div>
              ) : isToday ? (
                <p className="muted" style={{ marginTop: "1rem" }}>
                  Play today’s challenge to unlock the five answer pins.
                </p>
              ) : null}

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
