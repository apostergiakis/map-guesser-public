const PLAYER_ID_KEY = "map-guesser:playerId";
const NICKNAME_KEY = "map-guesser:nickname";
const LAST_ROOM_KEY = "map-guesser:lastRoom";
const ROOM_SECRET_PREFIX = "map-guesser:session:";

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `p_${Math.random().toString(36).slice(2)}_${Date.now()}`;
}

export function getPlayerId(): string {
  let id = localStorage.getItem(PLAYER_ID_KEY);
  if (!id) {
    id = randomId();
    localStorage.setItem(PLAYER_ID_KEY, id);
  }
  return id;
}

/** Bind guest play identity to a logged-in account id. */
export function setPlayerId(id: string): void {
  localStorage.setItem(PLAYER_ID_KEY, id);
}

/** After logout, mint a fresh guest id (do not reuse Cognito sub). */
export function resetGuestPlayerId(): string {
  const id = randomId();
  localStorage.setItem(PLAYER_ID_KEY, id);
  return id;
}

export function getNickname(): string {
  return localStorage.getItem(NICKNAME_KEY) ?? "";
}

export function setNickname(nickname: string): void {
  localStorage.setItem(NICKNAME_KEY, nickname.trim().slice(0, 20));
}

export function getLastRoom(): string {
  return localStorage.getItem(LAST_ROOM_KEY) ?? "";
}

export function setLastRoom(code: string): void {
  localStorage.setItem(LAST_ROOM_KEY, code.toUpperCase());
}

function secretKey(code: string): string {
  return `${ROOM_SECRET_PREFIX}${code.toUpperCase()}`;
}

/**
 * Per-room session secret proving seat ownership (ADR-009).
 *
 * localStorage, not sessionStorage: the server now refuses to rebind a seat
 * without the current secret, and sessionStorage is per-tab — a browser restart
 * would lock a player out of their own in-progress room. Same trade-off the
 * `playerId` above already makes: a shared browser profile shares seats.
 */
export function getRoomSessionSecret(code: string): string | null {
  try {
    return localStorage.getItem(secretKey(code));
  } catch {
    return null;
  }
}

export function setRoomSessionSecret(code: string, secret: string): void {
  try {
    localStorage.setItem(secretKey(code), secret);
  } catch {
    /* private mode / blocked storage */
  }
}

export function clearRoomSessionSecret(code: string): void {
  try {
    localStorage.removeItem(secretKey(code));
    sessionStorage.removeItem(secretKey(code)); // drop pre-move leftovers
  } catch {
    /* ignore */
  }
}
