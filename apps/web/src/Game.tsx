import { useEffect, useMemo, useRef, useState } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Polyline,
  useMap,
  useMapEvents,
} from "react-leaflet";
import L from "leaflet";
import { Viewer, type ViewerNavigationEdgeEvent } from "mapillary-js";
import { ReportImageryControl } from "./ReportImagery";
import type {
  LatLng,
  RoundHistoryEntry,
  RoomPublic,
} from "@map-guesser/shared";
import {
  formatDistance,
  MAX_SCORE,
  teamIndex,
  teamLabel,
} from "@map-guesser/shared";
import { useCountdown } from "./useCountdown";
import { ScoringHelp } from "./ScoringHelp";
import "leaflet/dist/leaflet.css";
import "mapillary-js/dist/mapillary.css";
import "./Game.css";

/** English / romanized labels worldwide (OSM default tiles use local scripts). */
const MAP_TILES =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
const MAP_ATTR =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, TomTom, FAO, NOAA, USGS';

function StreetCompass({ bearingDeg }: { bearingDeg: number | null }) {
  const rotation = bearingDeg == null ? 0 : -bearingDeg;
  const upright = bearingDeg == null ? 0 : bearingDeg;
  const labelStyle = { transform: `rotate(${upright}deg)` };
  return (
    <div
      className="street-compass"
      role="img"
      aria-label={
        bearingDeg == null
          ? "Compass"
          : `Facing ${Math.round(((bearingDeg % 360) + 360) % 360)} degrees from north`
      }
    >
      <div className="street-compass__view" aria-hidden>
        <span className="street-compass__view-mark" />
      </div>
      <div
        className="street-compass__rose"
        style={{ transform: `rotate(${rotation}deg)` }}
        aria-hidden
      >
        <span className="street-compass__slot street-compass__slot--n">
          <span className="street-compass__cardinal street-compass__cardinal--n" style={labelStyle}>
            N
          </span>
        </span>
        <span className="street-compass__slot street-compass__slot--e">
          <span className="street-compass__cardinal" style={labelStyle}>
            E
          </span>
        </span>
        <span className="street-compass__slot street-compass__slot--s">
          <span className="street-compass__cardinal" style={labelStyle}>
            S
          </span>
        </span>
        <span className="street-compass__slot street-compass__slot--w">
          <span className="street-compass__cardinal" style={labelStyle}>
            W
          </span>
        </span>
        <span className="street-compass__hub" />
        <span className="street-compass__needle" />
      </div>
    </div>
  );
}

function markerIcon(color: string, label?: string): L.DivIcon {
  const safe = (label ?? "").replace(/[^A-Za-z0-9★]/g, "").slice(0, 2);
  return L.divIcon({
    className: "gp-marker",
    html: `<div class="gp-marker__dot" style="--m:${color}">${safe ? `<span>${safe}</span>` : ""}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

type Props = {
  mapillaryToken: string;
  tokenError?: string | null;
  onRetryToken?: () => void;
  hasMapillary?: boolean;
  error?: string | null;
  room: RoomPublic;
  playerId: string;
  rankedPb?: { improved: boolean; bestScore: number } | null;
  dailyResult?: {
    improved: boolean;
    bestScore: number;
    place?: number;
    total?: number;
    dayKey?: string;
  } | null;
  onGuess: (guess: LatLng | null) => void;
  onViewReady: () => void;
  onContinue: () => void;
  onRematch: () => void;
  onLeave: () => void;
};

export function GameView({
  mapillaryToken,
  tokenError,
  onRetryToken,
  hasMapillary = true,
  error,
  room,
  playerId,
  rankedPb = null,
  dailyResult = null,
  onGuess,
  onViewReady,
  onContinue,
  onRematch,
  onLeave,
}: Props) {
  if (room.phase === "final") {
    return (
      <FinalScreen
        room={room}
        playerId={playerId}
        rankedPb={rankedPb}
        dailyResult={dailyResult}
        onRematch={onRematch}
        onLeave={onLeave}
      />
    );
  }

  if (room.phase === "reveal" && room.lastReveal) {
    return (
      <RevealScreen
        key={`${room.round?.index ?? 0}-${room.lastReveal.actual.lat}-${room.lastReveal.actual.lng}`}
        room={room}
        playerId={playerId}
        mapillaryToken={mapillaryToken}
        onContinue={onContinue}
      />
    );
  }

  if (room.phase === "round" && room.round) {
    return (
      <RoundScreen
        key={room.round.index}
        room={room}
        playerId={playerId}
        mapillaryToken={mapillaryToken}
        tokenError={tokenError}
        onRetryToken={onRetryToken}
        hasMapillary={hasMapillary}
        error={error}
        onGuess={onGuess}
        onViewReady={onViewReady}
      />
    );
  }

  return null;
}

/** Hidden Mapillary viewer to warm CDN tiles for the next round during reveal. */
function NextRoundPreload({
  imageId,
  accessToken,
}: {
  imageId: string;
  accessToken: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !imageId || !accessToken) return;
    let cancelled = false;
    let viewer: Viewer | null = null;
    void (async () => {
      try {
        viewer = new Viewer({
          container: el,
          accessToken,
          imageId,
          component: {
            cover: false,
            bearing: false,
            attribution: false,
            zoom: false,
            direction: false,
            sequence: false,
            keyboard: false,
          },
        });
        if (cancelled) {
          viewer.remove();
          viewer = null;
        }
      } catch {
        /* preload is best-effort */
      }
    })();
    return () => {
      cancelled = true;
      try {
        viewer?.remove();
      } catch {
        /* ignore */
      }
    };
  }, [imageId, accessToken]);

  return (
    <div
      className="round__preload"
      aria-hidden
      ref={containerRef}
      style={{
        position: "fixed",
        width: 1,
        height: 1,
        opacity: 0,
        pointerEvents: "none",
        overflow: "hidden",
        left: -9999,
        top: 0,
      }}
    />
  );
}

function MapillaryViewer({
  imageId,
  accessToken,
  movement,
  onImageryReady,
}: {
  imageId: string;
  accessToken: string;
  movement: RoomPublic["settings"]["movement"];
  onImageryReady?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const loadedIdRef = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [bearingDeg, setBearingDeg] = useState<number | null>(null);
  const mode = movement ?? "classic";
  const onImageryReadyRef = useRef(onImageryReady);
  // Handler refs so a reused viewer (image swap without remount) can .off()
  // the previous round's stale closures before adding this round's.
  const spatialEdgesHandlerRef = useRef<
    ((event: ViewerNavigationEdgeEvent) => void) | null
  >(null);
  const sequenceEdgesHandlerRef = useRef<
    ((event: ViewerNavigationEdgeEvent) => void) | null
  >(null);
  const imageHandlerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    onImageryReadyRef.current = onImageryReady;
  }, [onImageryReady]);

  useEffect(() => {
    if (ready) onImageryReadyRef.current?.();
  }, [ready]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !imageId || !accessToken) return;

    let cancelled = false;
    let failSafe = 0;

    // Classic mode is the only one that shows navigation arrows (direction +
    // sequence components) — noMove/nmpz deactivate both, so there's nothing
    // to wait for there. In classic mode, don't call the image "ready" (and
    // don't let it drive the round timer's markViewReady) until the arrows'
    // own data has actually resolved — the MapillaryJS "image" event fires
    // once the core image is current, which is *before* spatialedges /
    // sequenceedges report `cached: true`. Gating readiness on the earlier
    // event is exactly why arrows appeared late/missing and why the round
    // timer started before the view was genuinely usable.
    const needsEdges = mode !== "noMove" && mode !== "nmpz";
    let imageLoaded = false;
    let spatialCached = !needsEdges;
    let sequenceCached = !needsEdges;

    const markReady = () => {
      if (!cancelled) setReady(true);
    };

    const maybeMarkReady = () => {
      if (imageLoaded && spatialCached && sequenceCached) markReady();
    };

    // spatialedges/sequenceedges only fire on *change* — if they were already
    // resolved for this image before we attached our listener (e.g. the
    // viewer's internal graph had already computed them), no further event
    // would ever arrive and we'd wait forever. Read the current status
    // directly as a fallback whenever the image itself becomes current.
    const checkCurrentEdges = (viewer: Viewer) => {
      if (!needsEdges) return;
      void viewer
        .getImage()
        .then((image) => {
          if (cancelled) return;
          if (image.spatialEdges.cached) {
            spatialCached = true;
            maybeMarkReady();
          }
          if (image.sequenceEdges.cached) {
            sequenceCached = true;
            maybeMarkReady();
          }
        })
        .catch(() => {
          /* viewer may be mid-transition */
        });
    };

    const handleImageLoaded = (viewer: Viewer) => {
      imageLoaded = true;
      maybeMarkReady();
      checkCurrentEdges(viewer);
    };

    const onSpatialEdges = (event: ViewerNavigationEdgeEvent) => {
      if (event.status.cached) {
        spatialCached = true;
        maybeMarkReady();
      }
    };

    const onSequenceEdges = (event: ViewerNavigationEdgeEvent) => {
      if (event.status.cached) {
        sequenceCached = true;
        maybeMarkReady();
      }
    };

    const bindNavigationEdges = (viewer: Viewer) => {
      if (!needsEdges) return;
      if (spatialEdgesHandlerRef.current) {
        viewer.off("spatialedges", spatialEdgesHandlerRef.current);
      }
      if (sequenceEdgesHandlerRef.current) {
        viewer.off("sequenceedges", sequenceEdgesHandlerRef.current);
      }
      spatialEdgesHandlerRef.current = onSpatialEdges;
      sequenceEdgesHandlerRef.current = onSequenceEdges;
      viewer.on("spatialedges", onSpatialEdges);
      viewer.on("sequenceedges", onSequenceEdges);
    };

    // Reused viewers (image swap without remount) accumulate stale "image"
    // listeners otherwise — each round would add one more.
    const bindImageLoaded = (viewer: Viewer) => {
      if (imageHandlerRef.current) {
        viewer.off("image", imageHandlerRef.current);
      }
      const handler = () => handleImageLoaded(viewer);
      imageHandlerRef.current = handler;
      viewer.on("image", handler);
    };

    const syncBearing = async (viewer: Viewer) => {
      try {
        const pov = await viewer.getPointOfView();
        if (!cancelled) setBearingDeg(pov.bearing);
      } catch {
        /* viewer may be mid-transition */
      }
    };

    const onBearing = (event: { bearing: number }) => {
      if (!cancelled) setBearingDeg(event.bearing);
    };

    const applyComponentOptions = (viewer: Viewer) => {
      const nmpz = mode === "nmpz";
      const noMove = mode === "noMove" || nmpz;
      try {
        // Hide chrome that can leak place/capture metadata.
        viewer.deactivateComponent("bearing");
        viewer.deactivateComponent("attribution");
        viewer.deactivateComponent("cache");
        if (nmpz) {
          viewer.deactivateComponent("zoom");
          viewer.deactivateComponent("direction");
          viewer.deactivateComponent("sequence");
          viewer.deactivateComponent("keyboard");
        } else if (noMove) {
          viewer.activateComponent("zoom");
          viewer.deactivateComponent("direction");
          viewer.deactivateComponent("sequence");
          viewer.activateComponent("keyboard");
        } else {
          viewer.activateComponent("zoom");
          viewer.activateComponent("direction");
          viewer.activateComponent("sequence");
          viewer.activateComponent("keyboard");
        }
      } catch {
        /* component API may throw if not ready */
      }
    };

    const bindBearing = (viewer: Viewer) => {
      viewer.off("bearing", onBearing);
      viewer.on("bearing", onBearing);
      void syncBearing(viewer);
    };

    const mount = async () => {
      setReady(false);

      if (viewerRef.current && loadedIdRef.current !== imageId) {
        const viewer = viewerRef.current;
        bindImageLoaded(viewer);
        // Longer than before: gating on edge data legitimately needs a
        // little more time than gating on the raw image event did.
        failSafe = window.setTimeout(markReady, 6000);
        try {
          await viewer.moveTo(imageId);
          loadedIdRef.current = imageId;
          applyComponentOptions(viewer);
          bindBearing(viewer);
          bindNavigationEdges(viewer);
          handleImageLoaded(viewer);
        } catch {
          viewer.remove();
          viewerRef.current = null;
          loadedIdRef.current = null;
        }
        if (viewerRef.current) return;
      }

      if (viewerRef.current && loadedIdRef.current === imageId) {
        applyComponentOptions(viewerRef.current);
        bindBearing(viewerRef.current);
        bindNavigationEdges(viewerRef.current);
        handleImageLoaded(viewerRef.current);
        return;
      }

      if (viewerRef.current) {
        viewerRef.current.remove();
        viewerRef.current = null;
        loadedIdRef.current = null;
      }

      el.replaceChildren();
      const nmpz = mode === "nmpz";
      const noMove = mode === "noMove" || nmpz;
      const viewer = new Viewer({
        accessToken,
        container: el,
        imageId,
        component: {
          cover: false,
          bearing: false,
          attribution: false,
          cache: false,
          zoom: !nmpz,
          direction: !noMove,
          sequence: !noMove,
          keyboard: !nmpz,
        },
      });

      viewer.on("image", () => {
        applyComponentOptions(viewer);
        bindBearing(viewer);
        bindNavigationEdges(viewer);
        handleImageLoaded(viewer);
      });
      failSafe = window.setTimeout(() => {
        applyComponentOptions(viewer);
        bindBearing(viewer);
        markReady();
      }, 6000);

      if (cancelled) {
        window.clearTimeout(failSafe);
        viewer.remove();
        return;
      }

      viewerRef.current = viewer;
      loadedIdRef.current = imageId;
      bindBearing(viewer);
    };

    void mount();

    return () => {
      cancelled = true;
      window.clearTimeout(failSafe);
      if (viewerRef.current) {
        viewerRef.current.off("bearing", onBearing);
      }
    };
  }, [imageId, accessToken, mode]);

  useEffect(() => {
    return () => {
      if (viewerRef.current) {
        viewerRef.current.remove();
        viewerRef.current = null;
        loadedIdRef.current = null;
      }
    };
  }, []);

  return (
    <div
      className={`round__street-wrap ${mode === "nmpz" ? "round__street-wrap--nmpz" : ""}`}
    >
      <div ref={containerRef} className="round__sv-map" />
      {ready && <StreetCompass bearingDeg={bearingDeg} />}
      {!ready && (
        <div className="load-veil" role="status" aria-live="polite">
          <div className="load-mark" aria-hidden>
            <span className="load-mark__ring" />
            <span className="load-mark__ring load-mark__ring--delay" />
            <span className="load-mark__needle" />
          </div>
          <p>Loading street view…</p>
        </div>
      )}
    </div>
  );
}

function RoundScreen({
  room,
  playerId,
  mapillaryToken,
  tokenError,
  onRetryToken,
  hasMapillary,
  error,
  onGuess,
  onViewReady,
}: {
  room: RoomPublic;
  playerId: string;
  mapillaryToken: string;
  tokenError?: string | null;
  onRetryToken?: () => void;
  hasMapillary: boolean;
  error?: string | null;
  onGuess: (guess: LatLng | null) => void;
  onViewReady: () => void;
}) {
  const round = room.round!;
  const live = Boolean(round.live);
  const me = room.players.find((p) => p.id === playerId);
  const spectating = me?.role === "queued";
  const [pin, setPin] = useState<LatLng | null>(null);
  const [mapOpen, setMapOpen] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 720px)").matches
      : true,
  );
  const [viewerRetry, setViewerRetry] = useState(0);
  const left = useCountdown(live ? round.endsAt : null);
  const alreadyGuessed = round.guessedPlayerIds.includes(playerId);
  const movement = room.settings.movement ?? "classic";
  const signaledKey = useRef<string | null>(null);

  const canShowStreet =
    Boolean(round.imageId) && Boolean(mapillaryToken);
  const canGuess = live && !alreadyGuessed && !spectating;

  const signalViewReady = () => {
    const key = `${round.index}:${round.imageId ?? "none"}`;
    if (signaledKey.current === key || live) return;
    signaledKey.current = key;
    onViewReady();
  };

  useEffect(() => {
    signaledKey.current = null;
  }, [round.index, round.imageId]);

  useEffect(() => {
    if (!live && !canShowStreet) {
      signalViewReady();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, canShowStreet, round.index, round.imageId]);

  return (
    <div
      className={[
        "round",
        mapOpen && live ? "round--guess-open" : "",
        left !== null && left <= 10
          ? "round--urgency"
          : left !== null && left <= 15
            ? "round--warn"
            : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {left !== null && left <= 15 ? (
        <div
          className={`round__tunnel${left <= 10 ? " round__tunnel--danger" : " round__tunnel--warn"}`}
          aria-hidden
        />
      ) : null}
      <div className="round__street">
        {canShowStreet ? (
          <MapillaryViewer
            key={`${round.index}-${round.imageId}-${movement}-${viewerRetry}`}
            imageId={round.imageId!}
            accessToken={mapillaryToken}
            movement={movement}
            onImageryReady={signalViewReady}
          />
        ) : (
          <div className="round__missing panel">
            <h2>No street imagery for this round</h2>
            <p className="muted">
              {tokenError
                ? tokenError
                : mapillaryToken
                  ? "Mapillary had no coverage near this spot — still drop a pin, or skip and score zero."
                  : hasMapillary
                    ? "Fetching imagery token…"
                    : "Set MAPILLARY_ACCESS_TOKEN or MAPILLARY_ACCESS_TOKENS on the server (free at mapillary.com/dashboard/developers)."}
            </p>
            <div className="round__missing-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  onRetryToken?.();
                  setViewerRetry((n) => n + 1);
                }}
              >
                Retry
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!canGuess}
                onClick={() => onGuess(null)}
              >
                Skip round
              </button>
              <a
                className="muted"
                href="https://www.mapillary.com/dashboard/developers"
                target="_blank"
                rel="noreferrer"
              >
                Mapillary token docs
              </a>
            </div>
          </div>
        )}
      </div>

      {!live && (
        <div className="round__boot" role="status" aria-live="polite">
          <div className="round__boot-card panel">
            <div className="load-mark" aria-hidden>
              <span className="load-mark__ring" />
              <span className="load-mark__ring load-mark__ring--delay" />
              <span className="load-mark__needle" />
            </div>
            <div className="round__boot-copy">
              <strong>Loading street view…</strong>
              <p className="muted">
                {room.isSolo
                  ? "Timer starts when the image is ready."
                  : "Timer starts when everyone’s view is ready."}
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="round__hud panel">
        <div className="round__hud-main">
          <div className="round__hud-primary">
            <span className="round__hud-round">
              {round.index + 1}/{round.totalRounds}
            </span>
            <div className="round__hud-meta">
              <span className="round__hud-chip">
                {movement === "classic"
                  ? "Classic"
                  : movement === "noMove"
                    ? "No move"
                    : "NMPZ"}
              </span>
              {room.ranked ? (
                <span className="round__hud-chip">Ranked</span>
              ) : null}
              {spectating ? (
                <span className="round__hud-chip">Spectating</span>
              ) : null}
            </div>
          </div>
          {error ? <p className="round__error">{error}</p> : null}
          {spectating ? (
            <p className="round__personal round__hud-status">
              <span className="round__personal-score">Watching</span>
              <span className="muted">
                Play from round {Math.min(round.index + 2, round.totalRounds)}
              </span>
            </p>
          ) : !live ? (
            <p className="muted round__hud-status">Waiting for imagery…</p>
          ) : (
            <p className="muted round__hud-status">
              {alreadyGuessed
                ? room.isSolo
                  ? "Guess locked"
                  : "Locked · waiting"
                : pin
                  ? "Pin set — submit"
                  : "Explore, then open Guess"}
            </p>
          )}
        </div>
        <div className="round__hud-right">
          {left !== null && (
            <span
              className={`timer ${left <= 5 ? "timer--danger" : left <= 10 ? "timer--low" : ""}`}
              aria-live={left <= 5 ? "assertive" : "off"}
            >
              {left}
              <span className="timer__unit">s</span>
            </span>
          )}
          {!spectating && (
            <button
              type="button"
              className={`round__guess-toggle${mapOpen ? " round__guess-toggle--open" : ""}`}
              disabled={!live}
              onClick={() => setMapOpen((v) => !v)}
            >
              {mapOpen ? "Hide" : "Guess"}
            </button>
          )}
        </div>
      </div>

      {!spectating && (
      <div
        className={`round__guess ${mapOpen && live ? "round__guess--open" : ""}`}
        aria-hidden={!(mapOpen && live)}
      >
        <div className="round__guess-sheet">
          <button
            type="button"
            className="round__guess-handle"
            aria-label={mapOpen ? "Collapse guess map" : "Expand guess map"}
            disabled={!live}
            onClick={() => setMapOpen((v) => !v)}
          />
          <MapContainer
            className="round__guess-map"
            center={[20, 0]}
            zoom={2}
            worldCopyJump
            scrollWheelZoom
          >
            <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
            <InvalidateOnOpen open={mapOpen && live} />
            <GuessClick alreadyGuessed={!canGuess} onPick={setPin} />
            {pin && <Marker position={[pin.lat, pin.lng]} icon={markerIcon("#2a6791")} />}
          </MapContainer>
          <div className="round__guess-actions">
            <button
              type="button"
              className="round__submit"
              disabled={!canGuess || !pin}
              onClick={() => pin && onGuess(pin)}
            >
              {alreadyGuessed ? "Guessed" : pin ? "Submit guess" : "Place a pin"}
            </button>
          </div>
        </div>
      </div>
      )}

      {live && round.imageId ? (
        <ReportImageryControl
          imageId={round.imageId}
          roomCode={room.code}
          playerId={playerId}
        />
      ) : null}

      {live && <ScoreStrip room={room} playerId={playerId} />}
    </div>
  );
}

function GuessClick({
  alreadyGuessed,
  onPick,
}: {
  alreadyGuessed: boolean;
  onPick: (p: LatLng) => void;
}) {
  useMapEvents({
    click(e) {
      if (alreadyGuessed) return;
      onPick({ lat: e.latlng.lat, lng: e.latlng.lng });
    },
  });
  return null;
}

function InvalidateOnOpen({ open }: { open: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => map.invalidateSize(), 50);
    return () => window.clearTimeout(id);
  }, [map, open]);
  return null;
}

function FitBounds({ points }: { points: LatLng[] }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng]));
    map.fitBounds(bounds.pad(0.2), { animate: true, duration: 0.75 });
  }, [map, points]);
  return null;
}

/** After the initial fit-bounds view settles, swoop in on the real answer. */
function FlyToActual({ actual }: { actual: LatLng }) {
  const map = useMap();
  useEffect(() => {
    const id = window.setTimeout(() => {
      map.flyTo([actual.lat, actual.lng], 13, { duration: 1.4 });
    }, 1500);
    return () => window.clearTimeout(id);
  }, [map, actual.lat, actual.lng]);
  return null;
}

function RevealScreen({
  room,
  playerId,
  mapillaryToken,
  onContinue,
}: {
  room: RoomPublic;
  playerId: string;
  mapillaryToken: string;
  onContinue: () => void;
}) {
  const reveal = room.lastReveal!;
  const myResult = reveal.results.find((r) => r.playerId === playerId);
  const canContinue = room.isSolo || room.hostId === playerId;
  const autoContinueIn = useCountdown(room.nextDeadlineAt);
  const isLastRound =
    (room.round?.index ?? 0) + 1 >= (room.round?.totalRounds ?? room.settings.totalRounds);
  const nextImageId = room.round?.nextImageId ?? null;
  const revealImageId =
    room.roundHistory[room.roundHistory.length - 1]?.imageId ?? null;

  const points = useMemo(() => {
    const list: LatLng[] = [reveal.actual];
    for (const r of reveal.results) {
      if (r.guess) list.push(r.guess);
    }
    return list;
  }, [reveal]);

  const [lineCount, setLineCount] = useState(0);
  const guessed = reveal.results.filter((r) => r.guess);
  const revealKey = `${reveal.actual.lat},${reveal.actual.lng}:${guessed.length}`;

  const showPartyStandings = !room.isSolo && !room.ranked && !room.daily;
  const standings = useMemo(() => {
    if (!showPartyStandings) return [];
    return [...room.players].sort((a, b) => b.totalScore - a.totalScore);
  }, [showPartyStandings, room.players]);

  useEffect(() => {
    let i = 0;
    const id = window.setInterval(() => {
      i += 1;
      setLineCount(i);
      if (i >= guessed.length) window.clearInterval(id);
    }, 180);
    return () => window.clearInterval(id);
  }, [guessed.length, revealKey]);

  // No client-side trigger here: both room engines already auto-advance on
  // this exact same deadline server-side (the AFK timer that `nextDeadlineAt`
  // is reporting) and push the resulting room update to every client. A
  // client-initiated `continueReveal` at the same instant can only ever lose
  // that race — the server has usually already moved the room out of
  // "reveal" by the time the request arrives, so it comes back as a
  // spurious "Not in reveal" error on the next round. The label below is
  // display-only, reflecting the same deadline the server is acting on.

  const visibleLines = Math.min(lineCount, guessed.length);

  return (
    <div className="reveal">
      {nextImageId && mapillaryToken ? (
        <NextRoundPreload imageId={nextImageId} accessToken={mapillaryToken} />
      ) : null}
      <div className="reveal__map-layer">
        <MapContainer
          className="reveal__map"
          center={[reveal.actual.lat, reveal.actual.lng]}
          zoom={3}
          scrollWheelZoom
        >
          <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
          <FitBounds points={points} />
          <FlyToActual actual={reveal.actual} />
          <Marker
            position={[reveal.actual.lat, reveal.actual.lng]}
            icon={markerIcon("#2a6791", "★")}
          />
          {reveal.results.map((r) =>
            r.guess ? (
              <Marker
                key={r.playerId}
                position={[r.guess.lat, r.guess.lng]}
                icon={markerIcon(
                  r.playerId === playerId ? "#2a6791" : "#7a8b99",
                  r.nickname.slice(0, 1).toUpperCase(),
                )}
              />
            ) : null,
          )}
          {guessed.slice(0, visibleLines).map((r) =>
            r.guess ? (
              <Polyline
                key={`line-${r.playerId}`}
                positions={[
                  [r.guess.lat, r.guess.lng],
                  [reveal.actual.lat, reveal.actual.lng],
                ]}
                pathOptions={{
                  color: r.playerId === playerId ? "#2a6791" : "#7a8b99",
                  weight: 2,
                  opacity: 0.85,
                }}
              />
            ) : null,
          )}
        </MapContainer>
      </div>

      <aside className="reveal__card panel">
        <p className="muted">
          Round {(room.round?.index ?? 0) + 1} of {room.settings.totalRounds}
        </p>
        <h2>Round results</h2>
        <div className="reveal__you">
          <span className="reveal__you-label">You</span>
          <strong className="reveal__you-score">
            {(myResult?.score ?? 0).toLocaleString()} pts
          </strong>
          <span className="reveal__you-meta">
            {myResult?.distanceKm != null
              ? formatDistance(myResult.distanceKm)
              : "no guess"}
          </span>
        </div>
        <ul className="reveal__list">
          {reveal.results.map((r) => (
            <li key={r.playerId} className={r.playerId === playerId ? "me" : undefined}>
              <span>{r.nickname}</span>
              <span>
                {formatDistance(r.distanceKm)}
                {" · "}
                {r.score.toLocaleString()} pts
              </span>
            </li>
          ))}
        </ul>
        {showPartyStandings && (
          <>
            <h3 className="reveal__standings-title">Standings</h3>
            <ul className="reveal__list">
              {standings.map((p, i) => (
                <li key={p.id} className={p.id === playerId ? "me" : undefined}>
                  <span>
                    {i + 1}. {p.nickname}
                  </span>
                  <span>{p.totalScore.toLocaleString()} pts</span>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="reveal__actions">
          {canContinue ? (
            <button onClick={onContinue}>
              {isLastRound ? "See final scores" : "Next round"}
            </button>
          ) : (
            <p className="muted">Waiting for host to continue…</p>
          )}
          {room.isSolo && canContinue && autoContinueIn != null && (
            <p className="muted">
              Auto-continues in {autoContinueIn}s…
            </p>
          )}
          {revealImageId ? (
            <ReportImageryControl
              imageId={revealImageId}
              lat={reveal.actual.lat}
              lng={reveal.actual.lng}
              roomCode={room.code}
              playerId={playerId}
              compact={false}
            />
          ) : null}
        </div>
      </aside>
    </div>
  );
}

function FinalScreen({
  room,
  playerId,
  rankedPb,
  dailyResult,
  onRematch,
  onLeave,
}: {
  room: RoomPublic;
  playerId: string;
  rankedPb?: { improved: boolean; bestScore: number } | null;
  dailyResult?: {
    improved: boolean;
    bestScore: number;
    place?: number;
    total?: number;
    dayKey?: string;
  } | null;
  onRematch: () => void;
  onLeave: () => void;
}) {
  const ranked = [...room.players].sort((a, b) => b.totalScore - a.totalScore);
  const isHost = room.hostId === playerId;
  const me = room.players.find((p) => p.id === playerId);
  const myPlace = ranked.findIndex((p) => p.id === playerId) + 1;
  const winner = ranked[0];
  const solo = Boolean(room.isSolo) || ranked.length === 1;
  const multi = !solo;
  /** Perfect run = MAX_SCORE per round — bars show how close you got, not vs #1. */
  const scoreCap = Math.max(
    MAX_SCORE * Math.max(1, room.settings.totalRounds),
    1,
  );
  const roundCap = MAX_SCORE;
  const history = room.roundHistory ?? [];
  const [openId, setOpenId] = useState<string | null>(playerId);
  const [replay, setReplay] = useState<{
    entry: RoundHistoryEntry;
    focusPlayerId: string;
  } | null>(null);
  const [showAll, setShowAll] = useState(false);

  const gapToFirst =
    me && winner && me.id !== winner.id
      ? Math.max(0, winner.totalScore - me.totalScore)
      : 0;

  return (
    <div className="final">
      <section className="panel final__card" aria-labelledby="final-heading">
        <header className="final__hero">
          <p className="final__eyebrow">
            {room.daily
              ? `Daily · ${room.dayKey ?? "UTC"}`
              : room.ranked
                ? "Ranked"
                : solo
                  ? "Solo"
                  : "Party"}
            <span aria-hidden="true"> / </span>
            Match over
          </p>
          <h2 id="final-heading" className="final__place">
            {multi && myPlace > 0 ? (
              <>
                <span className="final__place-hash">#{myPlace}</span>
                <span className="final__place-of"> of {ranked.length}</span>
              </>
            ) : (
              "Your score"
            )}
          </h2>
          <p className="final__score-line">
            <span className="final__score">
              {(me?.totalScore ?? 0).toLocaleString()}
            </span>
            <span className="final__score-unit">pts</span>
          </p>
          {multi && winner ? (
            <p className="final__context muted">
              {me?.id === winner.id ? (
                <>You took first{me ? ` as ${me.nickname}` : ""}.</>
              ) : (
                <>
                  {winner.nickname} leads with{" "}
                  {winner.totalScore.toLocaleString()} pts
                  {gapToFirst > 0
                    ? ` / you trailed by ${gapToFirst.toLocaleString()}`
                    : ""}
                  .
                </>
              )}
            </p>
          ) : (
            <p className="final__context muted">
              Of {scoreCap.toLocaleString()} possible this run.
            </p>
          )}
        </header>

        {room.ranked && rankedPb ? (
          <p
            className={`final__pb${rankedPb.improved ? " final__pb--new" : ""}`}
            role="status"
          >
            <span className="final__pb-label">
              {rankedPb.improved ? "New personal best" : "Personal best"}
            </span>
            <span className="final__pb-value">
              {rankedPb.bestScore.toLocaleString()} pts
              {me && !rankedPb.improved
                ? ` / this run ${me.totalScore.toLocaleString()}`
                : ""}
            </span>
          </p>
        ) : null}

        {room.daily && dailyResult ? (
          <p
            className={`final__pb${dailyResult.improved ? " final__pb--new" : ""}`}
            role="status"
          >
            <span className="final__pb-label">
              {dailyResult.place != null && dailyResult.total != null
                ? `#${dailyResult.place} of ${dailyResult.total} today`
                : dailyResult.improved
                  ? "New day best"
                  : "Day best"}
            </span>
            <span className="final__pb-value">
              {dailyResult.bestScore.toLocaleString()} pts
              {me && !dailyResult.improved
                ? ` / this run ${me.totalScore.toLocaleString()}`
                : ""}
            </span>
          </p>
        ) : null}

        {room.settings.teamsEnabled && room.teamScores.length > 0 && (
          <div className="final__teams" aria-label="Team scores">
            {[...room.teamScores]
              .sort((a, b) => b.score - a.score)
              .map((t) => {
                const i = teamIndex(t.teamId);
                return (
                  <div
                    key={t.teamId}
                    className={`team-card${i >= 0 ? ` team-card--i${i}` : ""}`}
                  >
                    <strong>{t.name}</strong>
                    <span>{t.score.toLocaleString()}</span>
                  </div>
                );
              })}
          </div>
        )}

        <div className="final__standings">
          <h3 className="final__standings-title">
            {multi ? "Standings" : "Breakdown"}
          </h3>
          <ol className="final__list">
            {ranked.map((p, i) => {
              const open = openId === p.id;
              const isMe = p.id === playerId;
              const barPct = Math.min(
                100,
                Math.round((p.totalScore / scoreCap) * 100),
              );
              return (
                <li
                  key={p.id}
                  className={`final__player${isMe ? " me" : ""}${open ? " final__player--open" : ""}`}
                >
                  <button
                    type="button"
                    className={`final__row${multi ? "" : " final__row--solo"}`}
                    onClick={() => setOpenId(open ? null : p.id)}
                    aria-expanded={open}
                    aria-controls={`final-rounds-${p.id}`}
                  >
                    {multi ? (
                      <span className="final__rank" aria-hidden="true">
                        {i + 1}
                      </span>
                    ) : null}
                    <span className="final__row-main">
                      <span className="final__name">
                        {p.nickname}
                        {isMe && multi ? (
                          <span className="final__you"> you</span>
                        ) : null}
                        {p.teamId ? (
                          <span className="muted">
                            {" "}
                            ({teamLabel(p.teamId)})
                          </span>
                        ) : null}
                      </span>
                      <span
                        className="final__bar"
                        role="img"
                        aria-label={`${barPct}% of a perfect ${scoreCap.toLocaleString()} points`}
                      >
                        <span
                          className="final__bar-fill"
                          style={{ width: `${barPct}%` }}
                        />
                      </span>
                    </span>
                    <strong className="final__total">
                      {p.totalScore.toLocaleString()}
                    </strong>
                    <span className="final__chevron" aria-hidden="true">
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                        <path
                          d={open ? "M2 8L6 4L10 8" : "M2 4L6 8L10 4"}
                          stroke="currentColor"
                          strokeWidth="1.75"
                          strokeLinecap="square"
                        />
                      </svg>
                    </span>
                  </button>
                  {open && (
                    <ul
                      id={`final-rounds-${p.id}`}
                      className="final__rounds"
                    >
                      {history.length === 0 ? (
                        <li className="muted">No round breakdown</li>
                      ) : (
                        history.map((h) => {
                          const r = h.results.find((x) => x.playerId === p.id);
                          const score = r?.score ?? 0;
                          const roundPct = Math.round(
                            (score / roundCap) * 100,
                          );
                          const canMap =
                            h.actual != null &&
                            Number.isFinite(h.actual.lat) &&
                            Number.isFinite(h.actual.lng) &&
                            !(h.actual.lat === 0 && h.actual.lng === 0);
                          return (
                            <li key={h.index}>
                              <span className="final__round-label">
                                R{h.index + 1}
                              </span>
                              <span
                                className="final__round-bar"
                                role="img"
                                aria-label={`${score.toLocaleString()} of ${roundCap.toLocaleString()} points`}
                              >
                                <span
                                  className="final__round-bar-fill"
                                  style={{ width: `${roundPct}%` }}
                                />
                              </span>
                              <span className="final__round-meta">
                                <span className="final__round-score">
                                  {score.toLocaleString()}
                                </span>
                                <span className="muted">
                                  {r?.distanceKm != null
                                    ? formatDistance(r.distanceKm)
                                    : "no pin"}
                                </span>
                                {canMap ? (
                                  <button
                                    type="button"
                                    className="linkish final__map-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setShowAll(false);
                                      setReplay({
                                        entry: h,
                                        focusPlayerId: p.id,
                                      });
                                    }}
                                  >
                                    Map
                                  </button>
                                ) : null}
                              </span>
                            </li>
                          );
                        })
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </div>

        <details className="final__scoring">
          <summary>How scoring works</summary>
          <ScoringHelp compact />
        </details>

        <div className="final__actions">
          {isHost && (
            <button type="button" onClick={onRematch}>
              Rematch
            </button>
          )}
          <button type="button" className="secondary" onClick={onLeave}>
            {isHost ? "Leave" : "Back home"}
          </button>
        </div>
        {!isHost && !room.isSolo ? (
          <p className="muted final__wait">
            Waiting on the host for a rematch. Share{" "}
            <strong>{room.code}</strong> if someone dropped.
          </p>
        ) : null}
      </section>

      {replay && (
        <div
          className="replay-modal"
          role="dialog"
          aria-modal="true"
          aria-label={`Round ${replay.entry.index + 1} map`}
        >
          <div className="replay-modal__backdrop" onClick={() => setReplay(null)} />
          <div className="replay-modal__panel panel">
            <header className="replay-modal__header">
              <div>
                <p className="muted">Round {replay.entry.index + 1}</p>
                <h3>Guess replay</h3>
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() => setReplay(null)}
              >
                Close
              </button>
            </header>
            <label className="replay-modal__toggle">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(e) => setShowAll(e.target.checked)}
              />
              <span>Show all players</span>
            </label>
            <ReplayMap
              entry={replay.entry}
              focusPlayerId={replay.focusPlayerId}
              showAll={showAll}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ReplayMap({
  entry,
  focusPlayerId,
  showAll,
}: {
  entry: RoundHistoryEntry;
  focusPlayerId: string;
  showAll: boolean;
}) {
  const results = showAll
    ? entry.results.filter((r) => r.guess)
    : entry.results.filter((r) => r.playerId === focusPlayerId && r.guess);

  const points = useMemo(() => {
    const list: LatLng[] = [entry.actual];
    for (const r of results) {
      if (r.guess) list.push(r.guess);
    }
    return list;
  }, [entry.actual, results]);

  return (
    <div className="replay-modal__map-wrap">
      <MapContainer
        className="replay-modal__map"
        center={[entry.actual.lat, entry.actual.lng]}
        zoom={3}
        scrollWheelZoom
      >
        <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
        <FitBounds points={points} />
        <Marker
          position={[entry.actual.lat, entry.actual.lng]}
          icon={markerIcon("#2a6791", "★")}
        />
        {results.map((r) =>
          r.guess ? (
            <Marker
              key={r.playerId}
              position={[r.guess.lat, r.guess.lng]}
              icon={markerIcon(
                r.playerId === focusPlayerId ? "#2a6791" : "#7a8b99",
                r.nickname.slice(0, 1).toUpperCase(),
              )}
            />
          ) : null,
        )}
        {results.map((r) =>
          r.guess ? (
            <Polyline
              key={`line-${r.playerId}`}
              positions={[
                [r.guess.lat, r.guess.lng],
                [entry.actual.lat, entry.actual.lng],
              ]}
              pathOptions={{
                color: r.playerId === focusPlayerId ? "#2a6791" : "#7a8b99",
                weight: 2,
                opacity: 0.85,
              }}
            />
          ) : null,
        )}
      </MapContainer>
      <ul className="replay-modal__legend">
        {results.length === 0 ? (
          <li className="muted">No pin this round</li>
        ) : (
          results.map((r) => (
            <li key={r.playerId}>
              <strong>{r.nickname}</strong>
              <span className="muted">
                {r.distanceKm != null ? formatDistance(r.distanceKm) : "—"} ·{" "}
                {r.score.toLocaleString()} pts
              </span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

function pastRoundsScore(
  history: RoundHistoryEntry[],
  playerId: string,
): number {
  let total = 0;
  for (const round of history) {
    const mine = round.results.find((r) => r.playerId === playerId);
    if (mine) total += mine.score;
  }
  return total;
}

function ScoreStrip({ room, playerId }: { room: RoomPublic; playerId: string }) {
  // Past, fully-revealed rounds only — derived from roundHistory rather
  // than room.players[].totalScore so this can't ever depend on exactly
  // when each engine happens to update that field (both currently only
  // bump it once a round is fully revealed, same as roundHistory, but that
  // timing isn't a contract either engine documents or tests). Also
  // nothing to show yet during round 1.
  if (room.roundHistory.length === 0) return null;

  const ranked = room.players
    .map((p) => ({ ...p, pastScore: pastRoundsScore(room.roundHistory, p.id) }))
    .filter((p) => p.connected || p.pastScore > 0)
    .sort((a, b) => b.pastScore - a.pastScore)
    .slice(0, 5);

  return (
    <aside className="score-strip panel">
      {ranked.map((p) => (
        <div key={p.id} className={p.id === playerId ? "me" : undefined}>
          <span>{p.nickname}</span>
          <strong>{p.pastScore}</strong>
        </div>
      ))}
      {room.settings.teamsEnabled &&
        room.teamScores.map((t) => {
          const i = teamIndex(t.teamId);
          const pastScore = room.players
            .filter((p) => p.teamId === t.teamId)
            .reduce(
              (sum, p) => sum + pastRoundsScore(room.roundHistory, p.id),
              0,
            );
          return (
            <div
              key={t.teamId}
              className={`team-mini${i >= 0 ? ` team-mini--i${i}` : ""}`}
            >
              <span>{t.name}</span>
              <strong>{pastScore}</strong>
            </div>
          );
        })}
    </aside>
  );
}
