import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  MapContainer,
  Marker,
  Polyline,
  TileLayer,
  useMap,
} from "react-leaflet";
import L from "leaflet";
import { formatDistance } from "@map-guesser/shared";
import {
  fetchMatchHistory,
  type MatchHistoryItem,
  type MatchRoundSnapshot,
} from "./api";
import "leaflet/dist/leaflet.css";
import "./Home.css";
import "./Game.css";

const MAP_TILES =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
const MAP_ATTR =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, TomTom, FAO, NOAA, USGS';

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
    map.fitBounds(bounds.pad(0.35), { animate: false, maxZoom: 8 });
  }, [map, points]);
  return null;
}

function RoundReplayMap({ round }: { round: MatchRoundSnapshot }) {
  const points = useMemo(() => {
    const list = [round.actual];
    if (round.guess) list.push(round.guess);
    return list;
  }, [round]);

  return (
    <div className="history-replay__map-wrap">
      <MapContainer
        className="history-replay__map"
        center={[round.actual.lat, round.actual.lng]}
        zoom={3}
        scrollWheelZoom
      >
        <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
        <FitBounds points={points} />
        <Marker
          position={[round.actual.lat, round.actual.lng]}
          icon={markerIcon("#2a6791", "★")}
        />
        {round.guess ? (
          <>
            <Marker
              position={[round.guess.lat, round.guess.lng]}
              icon={markerIcon("#c47a1a")}
            />
            <Polyline
              positions={[
                [round.guess.lat, round.guess.lng],
                [round.actual.lat, round.actual.lng],
              ]}
              pathOptions={{ color: "#2a6791", weight: 2, dashArray: "6 6" }}
            />
          </>
        ) : null}
      </MapContainer>
    </div>
  );
}

function modeLabel(m: MatchHistoryItem): string {
  if (m.daily) return m.dayKey ? `Daily · ${m.dayKey}` : "Daily";
  if (m.ranked) return "Ranked";
  return "Party";
}

export function HistoryPage() {
  const [matches, setMatches] = useState<MatchHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [replay, setReplay] = useState<MatchRoundSnapshot | null>(null);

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
          <p className="home__lede">
            Your last 20 finished games — expand a run to see answers.
          </p>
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
                  {matches.map((m) => {
                    const open = openId === m.id;
                    const rounds = m.rounds ?? [];
                    return (
                      <li key={m.id}>
                        <button
                          type="button"
                          className="history-list__toggle"
                          aria-expanded={open}
                          onClick={() =>
                            setOpenId((cur) => (cur === m.id ? null : m.id))
                          }
                        >
                          <span className="history-list__main">
                            <span>
                              #{m.placed}/{m.playerCount}
                              {m.totalRounds != null
                                ? ` · ${m.totalRounds} rounds`
                                : ""}{" "}
                              · {m.preset} · {m.movement}
                              {" · "}
                              {modeLabel(m)}
                            </span>
                            <strong>{m.totalScore.toLocaleString()} pts</strong>
                            <span className="muted">
                              {new Date(m.playedAt).toLocaleString()}
                            </span>
                          </span>
                          <span className="history-list__chevron" aria-hidden>
                            {open ? "−" : "+"}
                          </span>
                        </button>
                        {open && (
                          <div className="history-rounds">
                            {rounds.length === 0 ? (
                              <p className="muted">
                                No round answers stored for this run (older
                                games).
                              </p>
                            ) : (
                              <ol>
                                {rounds.map((r) => (
                                  <li key={r.index}>
                                    <span>
                                      Round {r.index + 1}
                                      {" · "}
                                      {r.distanceKm != null
                                        ? formatDistance(r.distanceKm)
                                        : "no guess"}
                                    </span>
                                    <strong>{r.score.toLocaleString()} pts</strong>
                                    <button
                                      type="button"
                                      className="secondary history-rounds__map"
                                      onClick={() => setReplay(r)}
                                    >
                                      Map
                                    </button>
                                  </li>
                                ))}
                              </ol>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <Link className="button-link" to="/">
                Back home
              </Link>
            </section>
          </div>
        </div>
      </div>

      {replay && (
        <div
          className="replay-modal"
          role="dialog"
          aria-modal="true"
          aria-label={`Round ${replay.index + 1} map`}
        >
          <div
            className="replay-modal__backdrop"
            onClick={() => setReplay(null)}
          />
          <div className="replay-modal__panel panel">
            <header className="replay-modal__header">
              <div>
                <p className="muted">Round {replay.index + 1}</p>
                <h3>
                  {replay.score.toLocaleString()} pts
                  {replay.distanceKm != null
                    ? ` · ${formatDistance(replay.distanceKm)}`
                    : ""}
                </h3>
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() => setReplay(null)}
              >
                Close
              </button>
            </header>
            <RoundReplayMap round={replay} />
          </div>
        </div>
      )}
    </div>
  );
}
