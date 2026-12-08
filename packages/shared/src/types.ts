export type LatLng = {
  lat: number;
  lng: number;
};

/** Curated coords; optional prebaked Mapillary image ids speed up game start. */
export type CuratedLocation = LatLng & { imageId?: string | null };

export type MapPresetId = "world";

export function normalizeMapPreset(
  _value: string | null | undefined,
): MapPresetId {
  return "world";
}

export type GamePhase = "lobby" | "starting" | "round" | "reveal" | "final";

/** Stable team ids `t1`…`t8`, or null when unassigned / teams off. */
export type TeamId = string | null;

/** 0 = timer off; otherwise seconds (presets or custom). */
export type TimerSeconds = number;

/** Classic = full Street View nav; noMove = look around only; nmpz = locked view. */
export type MovementMode = "classic" | "noMove" | "nmpz";

export const MOVEMENT_MODE_LABELS: Record<MovementMode, string> = {
  classic: "Classic",
  noMove: "No move",
  nmpz: "NMPZ",
};

export const TEAM_COUNT_MIN = 2;
export const TEAM_COUNT_MAX = 8;

export const TIMER_PRESETS = [0, 30, 60, 120] as const;
export type TimerPreset = (typeof TIMER_PRESETS)[number];

export const CUSTOM_TIMER_MIN = 10;
export const CUSTOM_TIMER_MAX = 300;

export function clampTeamCount(n: number): number {
  if (!Number.isFinite(n)) return TEAM_COUNT_MIN;
  return Math.min(TEAM_COUNT_MAX, Math.max(TEAM_COUNT_MIN, Math.round(n)));
}

export function teamIdAt(index1Based: number): Exclude<TeamId, null> {
  return `t${index1Based}`;
}

export function teamIndex(teamId: Exclude<TeamId, null>): number {
  const m = /^t(\d+)$/.exec(teamId);
  if (!m) return -1;
  return Number(m[1]) - 1;
}

export function teamIdsForCount(count: number): Exclude<TeamId, null>[] {
  const n = clampTeamCount(count);
  return Array.from({ length: n }, (_, i) => teamIdAt(i + 1));
}

export function isValidTeamId(
  teamId: string | null | undefined,
  teamCount: number,
): teamId is Exclude<TeamId, null> {
  if (!teamId) return false;
  return teamIdsForCount(teamCount).includes(teamId);
}

export function teamLabel(teamId: Exclude<TeamId, null> | string): string {
  const idx = teamIndex(teamId);
  if (idx < 0) return teamId;
  return `Team ${idx + 1}`;
}

/** @deprecated Prefer teamLabel(id). Kept for call sites that indexed red/blue. */
export const TEAM_LABELS: Record<string, string> = Object.fromEntries(
  teamIdsForCount(TEAM_COUNT_MAX).map((id) => [id, teamLabel(id)]),
);

export function isTimerPreset(n: number): n is TimerPreset {
  return (TIMER_PRESETS as readonly number[]).includes(n);
}

/**
 * Normalize timer seconds: 0 stays off; otherwise clamp to custom range.
 * Preset values 30/60/120 pass through unchanged.
 */
export function clampTimerSeconds(n: number): number {
  if (!Number.isFinite(n)) return 60;
  const rounded = Math.round(n);
  if (rounded <= 0) return 0;
  if (isTimerPreset(rounded)) return rounded;
  return Math.min(CUSTOM_TIMER_MAX, Math.max(CUSTOM_TIMER_MIN, rounded));
}

/** Preset round counts shown in the lobby. */
export const ROUND_PRESETS = [3, 5, 7, 10] as const;
export type RoundPreset = (typeof ROUND_PRESETS)[number];

export const CUSTOM_ROUND_MIN = 3;
export const CUSTOM_ROUND_MAX = 10;

export function isRoundPreset(n: number): n is RoundPreset {
  return (ROUND_PRESETS as readonly number[]).includes(n);
}

export function clampTotalRounds(n: number): number {
  if (!Number.isFinite(n)) return 5;
  const rounded = Math.round(n);
  if (isRoundPreset(rounded)) return rounded;
  return Math.min(CUSTOM_ROUND_MAX, Math.max(CUSTOM_ROUND_MIN, rounded));
}

export type PlayerRole = "active" | "queued";

export type PlayerPublic = {
  id: string;
  nickname: string;
  teamId: TeamId;
  ready: boolean;
  connected: boolean;
  totalScore: number;
  /**
   * Mid-match joiners are `queued` (spectate until the next round).
   * Lobby joins and promoted players are `active`.
   */
  role: PlayerRole;
};

export type GuessResult = {
  playerId: string;
  nickname: string;
  teamId: TeamId;
  guess: LatLng | null;
  distanceKm: number | null;
  score: number;
};

/** Returned privately to a player when they lock a guess (before shared reveal). */
export type PersonalGuessResult = {
  guess: LatLng | null;
  distanceKm: number | null;
  score: number;
};

/** Round payload sent to clients. True coords are withheld until reveal. */
export type RoundPublic = {
  index: number;
  totalRounds: number;
  /** Mapillary image id for the street-level viewer */
  imageId: string | null;
  /**
   * Next round's image id — only set during reveal (no answer leak).
   * Clients may preload Mapillary tiles for a faster transition.
   */
  nextImageId?: string | null;
  endsAt: number | null;
  /**
   * False while clients load street view. Timer starts and guesses unlock
   * when this flips true.
   */
  live: boolean;
  guessedPlayerIds: string[];
};

export type GameLocation = LatLng & {
  imageId: string | null;
};

export type DifficultyId = "easy" | "normal" | "hard";

export type RoomSettings = {
  mapPreset: MapPresetId;
  timerSeconds: TimerSeconds;
  teamsEnabled: boolean;
  /** Number of teams when teamsEnabled (2–8). */
  teamCount: number;
  totalRounds: number;
  movement: MovementMode;
  difficulty: DifficultyId;
  /** Party-only: once any player guesses, cut the round timer to 10s (never extends it). */
  suddenDeath: boolean;
};

export type TeamScore = {
  teamId: Exclude<TeamId, null>;
  name: string;
  score: number;
};

/** One finished round kept for final breakdown + map replay. */
export type RoundHistoryEntry = {
  index: number;
  actual: LatLng;
  imageId: string | null;
  results: GuessResult[];
};

/** Compact per-round snapshot stored on MatchHistory (one player's view). */
export type MatchRoundSnapshot = {
  index: number;
  actual: LatLng;
  imageId: string | null;
  score: number;
  distanceKm: number | null;
  guess: LatLng | null;
};

/** Build history rounds for one player from room roundHistory. */
export function matchRoundsForPlayer(
  history: RoundHistoryEntry[] | null | undefined,
  playerId: string,
): MatchRoundSnapshot[] {
  if (!history?.length) return [];
  return history.map((h) => {
    const mine = h.results.find((r) => r.playerId === playerId);
    return {
      index: h.index,
      actual: { lat: h.actual.lat, lng: h.actual.lng },
      imageId: h.imageId ?? null,
      score: mine?.score ?? 0,
      distanceKm: mine?.distanceKm ?? null,
      guess: mine?.guess ? { lat: mine.guess.lat, lng: mine.guess.lng } : null,
    };
  });
}

export type RoomPublic = {
  code: string;
  hostId: string;
  phase: GamePhase;
  settings: RoomSettings;
  players: PlayerPublic[];
  round: RoundPublic | null;
  lastReveal: {
    actual: LatLng;
    results: GuessResult[];
  } | null;
  /** Per-round results accumulated through the game (for final breakdown). */
  roundHistory: RoundHistoryEntry[];
  teamScores: TeamScore[];
  isSolo: boolean;
  /** Competitive mode — locked settings; eligible for leaderboard. */
  ranked: boolean;
  /** Daily Challenge — solo, locked Ranked rules, shared day seed. */
  daily: boolean;
  /** UTC calendar day `YYYY-MM-DD` when `daily` (frozen on create). */
  dayKey: string | null;
  /**
   * Next server deadline (load / round / reveal AFK), ms since epoch.
   * Used by Amplify clients to nudge `sync` when the UI countdown hits zero.
   */
  nextDeadlineAt: number | null;
};

export const DIFFICULTY_LABELS: Record<DifficultyId, string> = {
  easy: "Easy — landmarks",
  normal: "Normal",
  hard: "Hard — no move default",
};

/**
 * How long the reveal phase stays up before auto-advancing. Single source of
 * truth for both room engines (their own server-side fallback timer) and the
 * web client (solo's client-side auto-continue) — previously duplicated
 * separately in each, which is how solo ended up auto-continuing after a
 * hardcoded 4s while party reveal used this value.
 */
export const REVEAL_AFK_MS = 30_000;

/**
 * Sudden Death: once any player guesses, the round timer is cut to this
 * floor (never extended). Single source of truth for both room engines and
 * the Lobby toggle's copy.
 */
export const SUDDEN_DEATH_MS = 20_000;

export const DEFAULT_SETTINGS: RoomSettings = {
  mapPreset: "world",
  timerSeconds: 60,
  teamsEnabled: false,
  teamCount: 2,
  totalRounds: 5,
  movement: "classic",
  difficulty: "normal",
  suddenDeath: false,
};

/** Locked competitive ruleset — only these games write the leaderboard. */
export const RANKED_SETTINGS: RoomSettings = {
  mapPreset: "world",
  timerSeconds: 60,
  teamsEnabled: false,
  teamCount: 2,
  totalRounds: 5,
  movement: "classic",
  difficulty: "normal",
  suddenDeath: false,
};

/** Daily Challenge uses the same locked rules as Ranked. */
export const DAILY_SETTINGS: RoomSettings = { ...RANKED_SETTINGS };

export function isRankedSettings(settings: RoomSettings): boolean {
  return (
    settings.mapPreset === RANKED_SETTINGS.mapPreset &&
    settings.timerSeconds === RANKED_SETTINGS.timerSeconds &&
    settings.totalRounds === RANKED_SETTINGS.totalRounds &&
    settings.movement === RANKED_SETTINGS.movement &&
    settings.difficulty === RANKED_SETTINGS.difficulty &&
    settings.teamsEnabled === false &&
    settings.suddenDeath === false
  );
}

/** UTC calendar day key for Daily Challenge (`YYYY-MM-DD`). */
export function utcDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function isValidDayKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Cap of remembered Mapillary ids per room (cross-game exclusion). */
export const MAX_PLAYED_IMAGE_IDS = 200;

export const MAX_SCORE = 5000;
