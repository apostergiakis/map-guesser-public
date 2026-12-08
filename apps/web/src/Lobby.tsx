import { useState } from "react";
import type {
  DifficultyId,
  MovementMode,
  RoomPublic,
  TeamId,
  TimerSeconds,
} from "@map-guesser/shared";
import {
  CUSTOM_ROUND_MAX,
  CUSTOM_ROUND_MIN,
  CUSTOM_TIMER_MAX,
  CUSTOM_TIMER_MIN,
  DIFFICULTY_LABELS,
  MOVEMENT_MODE_LABELS,
  ROUND_PRESETS,
  SUDDEN_DEATH_MS,
  TEAM_COUNT_MAX,
  TEAM_COUNT_MIN,
  TIMER_PRESETS,
  clampTimerSeconds,
  clampTotalRounds,
  isRoundPreset,
  isTimerPreset,
  teamIdsForCount,
  teamIndex,
  teamLabel,
} from "@map-guesser/shared";
import { usesAmplifyBackend } from "./backendMode";
import { ScoringHelp } from "./ScoringHelp";
import "./Lobby.css";

type Props = {
  room: RoomPublic;
  playerId: string;
  error: string | null;
  starting: boolean;
  rematchLobby?: boolean;
  onSettings: (patch: {
    mapPreset?: RoomPublic["settings"]["mapPreset"];
    timerSeconds?: TimerSeconds;
    teamsEnabled?: boolean;
    teamCount?: number;
    totalRounds?: number;
    movement?: MovementMode;
    difficulty?: DifficultyId;
    suddenDeath?: boolean;
  }) => void;
  onReady: (ready: boolean) => void;
  onTeam: (teamId: Exclude<TeamId, null>) => void;
  onStart: () => void;
  onLeave: () => void;
};

function teamClass(teamId: string): string {
  const i = teamIndex(teamId);
  return i >= 0 ? `team team--i${i}` : "team";
}

export function Lobby({
  room,
  playerId,
  error,
  starting,
  rematchLobby = false,
  onSettings,
  onReady,
  onTeam,
  onStart,
  onLeave,
}: Props) {
  const me = room.players.find((p) => p.id === playerId);
  const isHost = room.hostId === playerId;
  const connected = room.players.filter((p) => p.connected);
  const allReady =
    room.isSolo ||
    connected.every((p) => p.ready || p.id === room.hostId);
  const locked = starting || room.phase === "starting";
  const settingsLocked =
    locked || Boolean(room.ranked) || Boolean(room.daily);
  const [copied, setCopied] = useState(false);
  const [timerMode, setTimerMode] = useState<"preset" | "custom">(() =>
    isTimerPreset(room.settings.timerSeconds) ? "preset" : "custom",
  );
  const totalRounds = room.settings.totalRounds;
  const [roundsMode, setRoundsMode] = useState<"preset" | "custom">(() =>
    isRoundPreset(totalRounds) ? "preset" : "custom",
  );
  /**
   * Raw text of the custom timer/rounds inputs while being edited, decoupled
   * from the room settings they mirror. `onSettings` round-trips through the
   * server (and gets clamped there too), so if these inputs were controlled
   * directly by `room.settings.*` every keystroke would send a request,
   * and the server's clamped-to-minimum echo would stomp the field back to
   * the floor before the next character landed — e.g. typing "45" got
   * clamped to "10" after the first "4". `null` means "not being edited,
   * follow the server value"; committing (blur/Enter) clears it.
   */
  const [timerDraft, setTimerDraft] = useState<string | null>(null);
  const [roundsDraft, setRoundsDraft] = useState<string | null>(null);

  // Sync UI mode when host settings change from the server (React “adjust state while rendering”).
  const [prevTimerSeconds, setPrevTimerSeconds] = useState(
    room.settings.timerSeconds,
  );
  const [prevTotalRounds, setPrevTotalRounds] = useState(totalRounds);
  if (room.settings.timerSeconds !== prevTimerSeconds) {
    setPrevTimerSeconds(room.settings.timerSeconds);
    setTimerMode(
      isTimerPreset(room.settings.timerSeconds) ? "preset" : "custom",
    );
  }
  if (totalRounds !== prevTotalRounds) {
    setPrevTotalRounds(totalRounds);
    setRoundsMode(isRoundPreset(totalRounds) ? "preset" : "custom");
  }

  const timerSeconds = room.settings.timerSeconds;
  const teamOptions = teamIdsForCount(room.settings.teamCount ?? 2);

  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/r/${room.code}`
      : `/r/${room.code}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const selectValue =
    timerMode === "custom" || !isTimerPreset(timerSeconds)
      ? "custom"
      : String(timerSeconds);

  const roundsSelectValue =
    roundsMode === "custom" || !isRoundPreset(totalRounds)
      ? "custom"
      : String(totalRounds);

  return (
    <div className="lobby">
      <header className="lobby__header shell">
        <div className="panel lobby__header-inner">
          <div>
            <p className="lobby__label">
              {room.isSolo ? "Solo lobby" : "Room code"}
            </p>
            <h2 className="lobby__code">
              {room.isSolo ? "Practice" : room.code}
            </h2>
          </div>
          <div className="lobby__header-actions">
            {!room.isSolo && (
              <button className="secondary" onClick={() => void copyLink()} disabled={locked}>
                {copied ? "Copied" : "Copy link"}
              </button>
            )}
            <button
              type="button"
              className="ghost"
              onClick={onLeave}
              disabled={room.phase === "starting"}
            >
              Leave
            </button>
          </div>
        </div>
        {!room.isSolo && (
          <p className="lobby__invite muted">
            {rematchLobby
              ? "Rematch lobby — same room code. Ready up and the host starts again."
              : null}
            {!rematchLobby ? (
              <>
                Friends open the link (or enter code <strong>{room.code}</strong>{" "}
                on the home screen), pick a nickname, and join. Host starts when
                everyone is ready.
              </>
            ) : (
              <>
                {" "}
                Share <strong>{room.code}</strong> for anyone who dropped.
              </>
            )}
          </p>
        )}
      </header>

      {locked && (
        <div className="lobby__boot" role="status" aria-live="polite">
          <div className="lobby__boot-card panel">
            <div className="load-mark" aria-hidden>
              <span className="load-mark__ring" />
              <span className="load-mark__ring load-mark__ring--delay" />
              <span className="load-mark__needle" />
            </div>
            <div className="lobby__boot-copy">
              <strong>Scouting locations…</strong>
              <p className="muted">
                {usesAmplifyBackend()
                  ? "Waking Mapillary resolver (Lambda cold start can take ~5–15s)."
                  : "Using prebaked Mapillary coverage when available. Hang tight."}
              </p>
              <div className="load-bar" aria-hidden>
                <span className="load-bar__fill" />
              </div>
            </div>
          </div>
        </div>
      )}

      <div className={`lobby__grid ${locked ? "lobby__grid--dim" : ""}`}>
        <div className="shell">
          <section className="panel lobby__settings">
            <h3>
              {room.daily
                ? "Daily settings"
                : room.ranked
                  ? "Competitive settings"
                  : "Settings"}
            </h3>
            {(room.ranked || room.daily) && (
              <p className="lobby__locked-chip" aria-label="Locked rules">
                <span>5</span>
                <span>60s</span>
                <span>World</span>
                <span>Normal</span>
                <span>Classic</span>
              </p>
            )}

            <label className="field">
              <span>Difficulty</span>
              <select
                disabled={!isHost || settingsLocked}
                value={room.settings.difficulty ?? "normal"}
                onChange={(e) =>
                  onSettings({
                    difficulty: e.target.value as DifficultyId,
                  })
                }
              >
                {Object.entries(DIFFICULTY_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Rounds</span>
              <select
                disabled={!isHost || settingsLocked}
                value={roundsSelectValue}
                onChange={(e) => {
                  const v = e.target.value;
                  setRoundsDraft(null);
                  if (v === "custom") {
                    setRoundsMode("custom");
                    const next = isRoundPreset(totalRounds)
                      ? 6
                      : clampTotalRounds(totalRounds);
                    onSettings({ totalRounds: next });
                    return;
                  }
                  setRoundsMode("preset");
                  onSettings({ totalRounds: Number(v) });
                }}
              >
                {ROUND_PRESETS.map((n) => (
                  <option key={n} value={n}>
                    {n} rounds
                  </option>
                ))}
                <option value="custom">Custom…</option>
              </select>
            </label>

            {(roundsMode === "custom" || !isRoundPreset(totalRounds)) && (
              <label className="field">
                <span>
                  Custom rounds ({CUSTOM_ROUND_MIN}–{CUSTOM_ROUND_MAX})
                </span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={CUSTOM_ROUND_MIN}
                  max={CUSTOM_ROUND_MAX}
                  disabled={!isHost || settingsLocked}
                  value={roundsDraft ?? totalRounds}
                  onChange={(e) => setRoundsDraft(e.target.value)}
                  onBlur={() => {
                    if (roundsDraft == null) return;
                    const trimmed = roundsDraft.trim();
                    if (trimmed !== "") {
                      const parsed = Number(trimmed);
                      if (Number.isFinite(parsed)) {
                        onSettings({ totalRounds: clampTotalRounds(parsed) });
                      }
                    }
                    setRoundsDraft(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />
              </label>
            )}

            <label className="field">
              <span>Round timer</span>
              <select
                disabled={!isHost || settingsLocked}
                value={selectValue}
                onChange={(e) => {
                  const v = e.target.value;
                  setTimerDraft(null);
                  if (v === "custom") {
                    setTimerMode("custom");
                    const next =
                      isTimerPreset(timerSeconds) && timerSeconds > 0
                        ? 45
                        : clampTimerSeconds(
                            timerSeconds > 0 ? timerSeconds : 45,
                          );
                    onSettings({ timerSeconds: next });
                    return;
                  }
                  setTimerMode("preset");
                  onSettings({ timerSeconds: Number(v) });
                }}
              >
                {TIMER_PRESETS.map((s) => (
                  <option key={s} value={s}>
                    {s === 0 ? "Off" : `${s} seconds`}
                  </option>
                ))}
                <option value="custom">Custom…</option>
              </select>
            </label>

            {(timerMode === "custom" || !isTimerPreset(timerSeconds)) &&
              timerSeconds > 0 && (
                <label className="field">
                  <span>
                    Custom seconds ({CUSTOM_TIMER_MIN}–{CUSTOM_TIMER_MAX})
                  </span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={CUSTOM_TIMER_MIN}
                    max={CUSTOM_TIMER_MAX}
                    disabled={!isHost || settingsLocked}
                    value={timerDraft ?? timerSeconds}
                    onChange={(e) => setTimerDraft(e.target.value)}
                    onBlur={() => {
                      if (timerDraft == null) return;
                      const trimmed = timerDraft.trim();
                      if (trimmed !== "") {
                        const parsed = Number(trimmed);
                        if (Number.isFinite(parsed)) {
                          onSettings({
                            timerSeconds: clampTimerSeconds(parsed),
                          });
                        }
                      }
                      setTimerDraft(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                  />
                </label>
              )}

            <label className="field">
              <span>Movement</span>
              <select
                disabled={!isHost || settingsLocked}
                value={room.settings.movement ?? "classic"}
                onChange={(e) =>
                  onSettings({
                    movement: e.target.value as MovementMode,
                  })
                }
              >
                {Object.entries(MOVEMENT_MODE_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            {!room.isSolo && (
              <>
                <label className="lobby__toggle">
                  <input
                    type="checkbox"
                    disabled={!isHost || settingsLocked}
                    checked={room.settings.teamsEnabled}
                    onChange={(e) =>
                      onSettings({ teamsEnabled: e.target.checked })
                    }
                  />
                  <span>Enable teams</span>
                </label>

                <label className="lobby__toggle">
                  <input
                    type="checkbox"
                    disabled={!isHost || settingsLocked}
                    checked={room.settings.suddenDeath}
                    onChange={(e) =>
                      onSettings({ suddenDeath: e.target.checked })
                    }
                  />
                  <span>
                    Sudden death — first guess cuts the timer to{" "}
                    {Math.round(SUDDEN_DEATH_MS / 1000)}s
                  </span>
                </label>

                {room.settings.teamsEnabled && (
                  <label className="field">
                    <span>Team count</span>
                    <select
                      disabled={!isHost || settingsLocked}
                      value={room.settings.teamCount ?? 2}
                      onChange={(e) =>
                        onSettings({ teamCount: Number(e.target.value) })
                      }
                    >
                      {Array.from(
                        { length: TEAM_COUNT_MAX - TEAM_COUNT_MIN + 1 },
                        (_, i) => TEAM_COUNT_MIN + i,
                      ).map((n) => (
                        <option key={n} value={n}>
                          {n} teams
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}

            {isHost ? (
              <button disabled={!allReady || locked} onClick={onStart}>
                {locked ? "Starting…" : "Start game"}
              </button>
            ) : (
              <button
                className={me?.ready ? "secondary" : undefined}
                disabled={locked}
                onClick={() => onReady(!me?.ready)}
              >
                {me?.ready ? "Unready" : "Ready up"}
              </button>
            )}
            {error && <p className="error">{error}</p>}
            <ScoringHelp />
          </section>
        </div>

        <div className="shell">
          <section className="panel lobby__players">
            <h3>Players ({connected.length})</h3>
            <ul>
              {room.players.map((p) => (
                <li key={p.id} className={!p.connected ? "dim" : undefined}>
                  <span>
                    {p.nickname}
                    {p.id === room.hostId ? " / host" : ""}
                    {p.role === "queued" ? " / next round" : ""}
                    {!p.connected ? " / away" : ""}
                  </span>
                  <span className="lobby__badges">
                    {room.settings.teamsEnabled && p.teamId && (
                      <span className={teamClass(p.teamId)}>
                        {teamLabel(p.teamId)}
                      </span>
                    )}
                    {(p.ready || p.id === room.hostId) && (
                      <span className="ready">ready</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>

            {room.settings.teamsEnabled && me && (
              <div
                className="lobby__teams"
                style={{
                  gridTemplateColumns: `repeat(${Math.min(teamOptions.length, 4)}, 1fr)`,
                }}
              >
                {teamOptions.map((id) => (
                  <button
                    key={id}
                    className={me.teamId === id ? undefined : "secondary"}
                    disabled={locked}
                    onClick={() => onTeam(id)}
                  >
                    Join {teamLabel(id)}
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
