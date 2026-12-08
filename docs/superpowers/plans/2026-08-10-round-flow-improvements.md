# Round Flow Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give players more time and more spectacle at round reveal, show a
running Party-mode standings board between rounds, and add an opt-in Sudden
Death mode that shortens the timer once someone guesses.

**Architecture:** Map Guesser runs two parallel game engines that must stay
behaviorally identical: `apps/server/src/rooms.ts` (Express/Socket.io, local
dev) and `amplify/functions/shared/roomEngine.ts` (Lambda, production). Engine
changes go in both. UI-only changes (map camera, standings display) go in
`apps/web/src/Game.tsx` / `Game.css` and touch neither engine.

**Tech Stack:** React 19 + Leaflet/react-leaflet (web), Express + Socket.io
(local server), AWS Lambda (Amplify), TypeScript throughout, Vitest.

## Global Constraints

- Both engines (`rooms.ts`, `roomEngine.ts`) must implement identical
  behavior for every server-side change — this is the exact class of bug
  that caused the seat-impersonation security issue fixed earlier in this
  branch (one engine had a guard, the other didn't).
- `npm run typecheck`, `npm run lint`, and `npx vitest run` must stay clean
  after every task.
- No new dependencies — everything needed (Leaflet `flyTo`, existing
  `RoomPublic.players[].totalScore`) is already available.

## Design decisions (defaults chosen, not asked — flag if wrong)

The request left four things open to judgment. Chosen defaults, easy to
override after seeing them live:

1. **Reveal duration:** 20s → **45s** (`REVEAL_AFK_MS` in both engines).
2. **"Move toward the answer, center it":** keep the existing fit-bounds
   view (shows every guess's distance from the answer) for the first
   **1.5s**, then animate (`map.flyTo`) to center and zoom in on the actual
   answer at zoom **13**.
3. **Party-mode standings:** shown during `reveal` phase only when
   `!room.isSolo && !room.ranked && !room.daily` — literally "party mode,"
   per the request. Cumulative `totalScore`, not per-round score (that's
   already shown in the existing per-round results list).
4. **Sudden Death with no timer running** (`timerSeconds` = "Off"): treated
   as infinite time remaining, so the first guess still cuts it to a fresh
   10s window. This follows directly from the stated rule ("unless already
   below 10s") — "no timer" is never below 10s.

---

### Task 1: Bump reveal duration to 45s (both engines)

**Files:**
- Modify: `apps/server/src/rooms.ts:39`
- Modify: `amplify/functions/shared/roomEngine.ts:40`

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new — same constant name, new value. Existing tests in
  `apps/server/src/rooms.test.ts` override `revealAfkMs: 50` explicitly in
  their `createManager()` helper, so they're unaffected by this default
  change.

- [ ] **Step 1: Bump the Express engine's constant**

In `apps/server/src/rooms.ts`, change line 39:

```ts
// Before
export const REVEAL_AFK_MS = 20_000;

// After
/** Keep in sync with amplify/functions/shared/roomEngine.ts (duplicated engines — see docs/production-readiness.md A1). */
export const REVEAL_AFK_MS = 45_000;
```

- [ ] **Step 2: Bump the Amplify engine's constant**

In `amplify/functions/shared/roomEngine.ts`, change line 40:

```ts
// Before
export const REVEAL_AFK_MS = 20_000;

// After
/** Keep in sync with apps/server/src/rooms.ts (duplicated engines — see docs/production-readiness.md A1). */
export const REVEAL_AFK_MS = 45_000;
```

- [ ] **Step 3: Run the existing test suite to confirm nothing broke**

Run: `npx vitest run apps/server/src/rooms.test.ts`
Expected: all existing tests still PASS (they override the constant via
`revealAfkMs` in `createManager()`, so this change doesn't touch them).

- [ ] **Step 4: Commit**

```bash
git add apps/server/src/rooms.ts amplify/functions/shared/roomEngine.ts
git commit -m "feat: extend round-reveal duration from 20s to 45s"
```

---

### Task 2: Animate the reveal map to center on the actual answer

**Files:**
- Modify: `apps/web/src/Game.tsx:764-772` (new component near `FitBounds`)
- Modify: `apps/web/src/Game.tsx:829-837` (mount the new component in `RevealScreen`)

**Interfaces:**
- Consumes: `LatLng` type (already imported in Game.tsx), `useMap` from
  `react-leaflet` (already imported), `reveal.actual: LatLng` (already
  available in `RevealScreen`).
- Produces: `FlyToActual` component — no other task depends on it.

- [ ] **Step 1: Add the `FlyToActual` component right after `FitBounds`**

In `apps/web/src/Game.tsx`, immediately after the existing `FitBounds`
function (ends at line 772), add:

```tsx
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
```

- [ ] **Step 2: Mount it inside the reveal `MapContainer`**

In `RevealScreen` (same file), the `MapContainer` currently reads (lines
830-837):

```tsx
          <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
          <FitBounds points={points} />
          <Marker
```

Change to:

```tsx
          <TileLayer attribution={MAP_ATTR} url={MAP_TILES} />
          <FitBounds points={points} />
          <FlyToActual actual={reveal.actual} />
          <Marker
```

- [ ] **Step 3: Typecheck the web app**

Run: `npm run typecheck -w @map-guesser/web`
Expected: no errors.

- [ ] **Step 4: Verify live in the browser**

Start the dev server (`.claude/launch.json` config `map-guesser-web`, plus
the Express server on :3001 — see the CLIENT_ORIGIN note in
`apps/server/src/index.ts` if CORS complains). Play a solo round through to
reveal. Confirm: the map first shows the fit-bounds view (all guesses + the
actual pin visible), then ~1.5s later smoothly pans/zooms to center on the
actual pin. Screenshot before and after the fly-to to confirm the difference.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/Game.tsx
git commit -m "feat: animate reveal map to center on the actual answer"
```

---

### Task 3: Party-mode running standings between rounds

**Files:**
- Modify: `apps/web/src/Game.tsx:873-923` (inside `RevealScreen`'s `aside.reveal__card`)

**Interfaces:**
- Consumes: `room.players: PlayerPublic[]` (already has `totalScore` —
  confirmed used identically in `FinalScreen` at
  `apps/web/src/Game.tsx:949`), `room.isSolo`, `room.ranked`, `room.daily`
  (all already on `RoomPublic`, already destructured as `room` in
  `RevealScreen`'s props).
- Produces: nothing new — this is a leaf UI addition, no other task depends
  on it. Reuses the existing `.reveal__list` CSS class (no new stylesheet
  rules needed).

- [ ] **Step 1: Compute the sorted standings in `RevealScreen`**

In `apps/web/src/Game.tsx`, inside `RevealScreen` (the function starting at
line 774), add this right after the existing `points` / `lineCount` /
`guessed` declarations (after line 803, before the `useEffect` at line 806):

```tsx
  const showPartyStandings = !room.isSolo && !room.ranked && !room.daily;
  const standings = useMemo(() => {
    if (!showPartyStandings) return [];
    return [...room.players].sort((a, b) => b.totalScore - a.totalScore);
  }, [showPartyStandings, room.players]);
```

- [ ] **Step 2: Render the standings block in the reveal card**

In the same file, the `aside.reveal__card` currently ends its results list
and moves straight to `reveal__actions` (lines 889-901):

```tsx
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
        <div className="reveal__actions">
```

Insert a standings block between the list and the actions div:

```tsx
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
```

- [ ] **Step 3: Give the new heading a touch of its own spacing**

In `apps/web/src/Game.css`, find the existing `.reveal__list` rule (search
for `.reveal__list {`) and add this immediately after its closing brace —
it reuses the list's own styling and only adds heading spacing, so it stays
a two-line addition:

```css
.reveal__standings-title {
  margin: 0.85rem 0 0.35rem;
  font-size: 0.95rem;
}
```

- [ ] **Step 4: Typecheck and lint**

Run: `npm run typecheck -w @map-guesser/web && npx eslint apps/web/src/Game.tsx apps/web/src/Game.css`
Expected: no errors.

- [ ] **Step 5: Verify live in the browser**

Using two browser tabs (or the existing multi-tab pattern from this
session), start a Party room with 2 players, play through a round. Confirm
the "Standings" list appears during reveal, sorted by cumulative score, with
the current player's row marked. Confirm it does **not** appear in a solo
game (`Play solo`) or a Ranked game.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/Game.tsx apps/web/src/Game.css
git commit -m "feat: show running standings during Party-mode reveal"
```

---

### Task 4: Sudden Death mode (shared type)

**Files:**
- Modify: `packages/shared/src/types.ts:174-183` (`RoomSettings`)
- Modify: `packages/shared/src/types.ts:262-284` (`DEFAULT_SETTINGS`, `RANKED_SETTINGS`)
- Modify: `packages/shared/src/types.ts:286-294` (`isRankedSettings`)

**Interfaces:**
- Consumes: nothing new.
- Produces: `RoomSettings.suddenDeath: boolean` — Tasks 5, 6, and 7 all read
  this field from `room.settings.suddenDeath`.

- [ ] **Step 1: Add the field to `RoomSettings`**

In `packages/shared/src/types.ts`, change (lines 174-183):

```ts
// Before
export type RoomSettings = {
  mapPreset: MapPresetId;
  timerSeconds: TimerSeconds;
  teamsEnabled: boolean;
  /** Number of teams when teamsEnabled (2–8). */
  teamCount: number;
  totalRounds: number;
  movement: MovementMode;
  difficulty: DifficultyId;
};

// After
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
```

- [ ] **Step 2: Default it to `false` in both preset objects**

In the same file, `DEFAULT_SETTINGS` (lines 262-270) and `RANKED_SETTINGS`
(lines 273-281) each need `suddenDeath: false` added. `DAILY_SETTINGS`
already spreads `RANKED_SETTINGS`, so it needs no separate edit.

```ts
// Before
export const DEFAULT_SETTINGS: RoomSettings = {
  mapPreset: "world",
  timerSeconds: 60,
  teamsEnabled: false,
  teamCount: 2,
  totalRounds: 5,
  movement: "classic",
  difficulty: "normal",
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
};

// After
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
```

- [ ] **Step 3: Guard `isRankedSettings` the same way it already guards `teamsEnabled`**

In the same file, find `isRankedSettings` (around line 286). It currently
ends its comparison with `settings.teamsEnabled === false`. Add a matching
line right after it:

```ts
    settings.teamsEnabled === false &&
    settings.suddenDeath === false
```

- [ ] **Step 4: Rebuild the shared package**

Run: `npm run build -w @map-guesser/shared`
Expected: builds clean — this is required before the next tasks' typechecks
will see the new field (server/web/amplify all import types from the built
`dist/`).

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts
git commit -m "feat: add suddenDeath field to RoomSettings"
```

---

### Task 5: Sudden Death mode (Express engine)

**Files:**
- Modify: `apps/server/src/rooms.ts:575-587` (`updateSettings` signature + body)
- Modify: `apps/server/src/rooms.ts:748-775` (`submitGuess`)
- Modify: `apps/server/src/rooms.ts:890-909` (new private method near `armRound`)
- Modify: `apps/server/src/sockets.ts:50-59` (`lobby:settings` payload type)
- Test: `apps/server/src/rooms.test.ts`

**Interfaces:**
- Consumes: `RoomSettings.suddenDeath` (Task 4).
- Produces: nothing new — this is the Express half of the mechanic; Task 6
  is the Amplify half and must match this behavior exactly.

- [ ] **Step 1: Write the failing test first**

In `apps/server/src/rooms.test.ts`, add this new `describe` block at the end
of the file (after the existing `describe("seat ownership (ADR-009)", ...)`
block):

```ts
describe("sudden death", () => {
  let manager: RoomManager;

  afterEach(() => {
    manager?.dispose();
  });

  it("cuts the round timer to 10s once a player guesses", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.setReady(room.code, "p1", true);
    manager.setReady(room.code, "p2", true);
    manager.updateSettings(room.code, "p1", { suddenDeath: true, timerSeconds: 60 });
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.markViewReady(room.code, "p2");

    const before = manager.getRoom(room.code)!.endsAt!;
    expect(before - Date.now()).toBeGreaterThan(10_000);

    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });

    const after = manager.getRoom(room.code)!.endsAt!;
    expect(after - Date.now()).toBeLessThanOrEqual(10_000);
    expect(after - Date.now()).toBeGreaterThan(9_000);
  });

  it("never extends the timer past its current value", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.setReady(room.code, "p1", true);
    manager.setReady(room.code, "p2", true);
    manager.updateSettings(room.code, "p1", { suddenDeath: true, timerSeconds: 5 });
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.markViewReady(room.code, "p2");

    const before = manager.getRoom(room.code)!.endsAt!;
    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });
    const after = manager.getRoom(room.code)!.endsAt!;

    expect(after).toBe(before);
  });

  it("does nothing when suddenDeath is off", async () => {
    const created = createManager();
    manager = created.manager;
    const room = manager.createRoom({
      playerId: "p1",
      nickname: "Ada",
      socketId: "s1",
      sessionSecret: "secret-p1",
      isSolo: false,
    });
    manager.joinRoom({
      code: room.code,
      playerId: "p2",
      nickname: "Bob",
      socketId: "s2",
      sessionSecret: "secret-p2",
    });
    manager.setReady(room.code, "p1", true);
    manager.setReady(room.code, "p2", true);
    manager.updateSettings(room.code, "p1", { timerSeconds: 60 });
    await manager.startGame(room.code, "p1");
    manager.markViewReady(room.code, "p1");
    manager.markViewReady(room.code, "p2");

    const before = manager.getRoom(room.code)!.endsAt!;
    manager.submitGuess(room.code, "p1", { lat: 0, lng: 0 });
    const after = manager.getRoom(room.code)!.endsAt!;

    expect(after).toBe(before);
  });
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run apps/server/src/rooms.test.ts -t "sudden death"`
Expected: FAIL — `updateSettings` doesn't accept `suddenDeath` yet (TS error
or the field is silently dropped and the timer never changes).

- [ ] **Step 3: Accept `suddenDeath` in `updateSettings`**

In `apps/server/src/rooms.ts`, change the `updateSettings` signature and
body (lines 575-622):

```ts
  updateSettings(
    code: string,
    playerId: string,
    patch: Partial<{
      mapPreset: MapPresetId;
      timerSeconds: TimerSeconds;
      teamsEnabled: boolean;
      teamCount: number;
      totalRounds: number;
      movement: MovementMode;
      difficulty: DifficultyId;
      suddenDeath: boolean;
    }>,
  ): Room {
```

and, right after the existing `if (patch.teamsEnabled !== undefined) { ... }`
block (just before `this.touch(room);` at the end of the method), add:

```ts
    if (patch.suddenDeath !== undefined) {
      room.settings.suddenDeath = patch.suddenDeath;
    }
```

- [ ] **Step 4: Add the timer-cutting method**

In `apps/server/src/rooms.ts`, immediately after the existing `armRound`
private method (ends at line 909), add:

```ts
  /** Sudden Death: once someone guesses, cut the remaining time to 10s — never extend it. */
  private applySuddenDeath(room: Room): void {
    if (!room.settings.suddenDeath) return;
    if (room.phase !== "round" || !room.roundLive) return;
    const remaining = room.endsAt ? room.endsAt - Date.now() : Infinity;
    if (remaining <= 10_000) return;

    if (room.timerHandle) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    room.endsAt = Date.now() + 10_000;
    room.timerHandle = setTimeout(() => {
      if (room.phase === "round") this.revealRound(room);
    }, 10_000);
  }
```

- [ ] **Step 5: Call it from `submitGuess`**

In `apps/server/src/rooms.ts`, `submitGuess` currently reads (lines 767-773):

```ts
    room.guesses.set(playerId, { playerId, guess });
    const result = this.scoreGuess(room, guess);
    this.touch(room);

    if (this.allConnectedGuessed(room)) {
      this.revealRound(room);
    }
    return { room, result };
```

Change to:

```ts
    room.guesses.set(playerId, { playerId, guess });
    const result = this.scoreGuess(room, guess);
    this.applySuddenDeath(room);
    this.touch(room);

    if (this.allConnectedGuessed(room)) {
      this.revealRound(room);
    }
    return { room, result };
```

- [ ] **Step 6: Thread the field through the socket payload type**

In `apps/server/src/sockets.ts`, the `lobby:settings` payload type (lines
50-59) currently ends with `difficulty?: DifficultyId;`. Add a line after
it:

```ts
      difficulty?: DifficultyId;
      suddenDeath?: boolean;
```

- [ ] **Step 7: Run the tests again to confirm they pass**

Run: `npx vitest run apps/server/src/rooms.test.ts`
Expected: all PASS, including the three new sudden-death tests.

- [ ] **Step 8: Typecheck**

Run: `npm run typecheck -w @map-guesser/server`
Expected: no errors.

- [ ] **Step 9: Commit**

```bash
git add apps/server/src/rooms.ts apps/server/src/sockets.ts apps/server/src/rooms.test.ts
git commit -m "feat: sudden death mode (Express engine)"
```

---

### Task 6: Sudden Death mode (Amplify engine)

**Files:**
- Modify: `amplify/functions/shared/roomEngine.ts:620-666` (`updateSettings`)
- Modify: `amplify/functions/shared/roomEngine.ts:788-815` (`submitGuess`)
- Modify: `amplify/functions/shared/roomEngine.ts` (new function near `armRound`, line 245-259)
- Modify: `amplify/functions/game-action/handler.ts:349-364` (`"settings"` case payload mapping)
- Test: `amplify/functions/shared/roomEngine.test.ts` (create if it doesn't exist — check first)

**Interfaces:**
- Consumes: `RoomSettings.suddenDeath` (Task 4). Must produce identical
  externally-observable behavior to Task 5 — same 10s floor, same
  never-extend guard.
- Produces: nothing new.

- [ ] **Step 1: Check whether an existing test file already covers `roomEngine.ts`**

Run: `ls amplify/functions/shared/*.test.ts`

If a test file exists, add the sudden-death tests there. If not, create
`amplify/functions/shared/roomEngine.test.ts` — it's already covered by
`vitest.config.mts`'s `amplify/**/*.test.ts` include, no config change
needed.

- [ ] **Step 2: Write the failing test**

Add (creating the file with this content if it doesn't exist, or appending
a new `describe` block if it does):

```ts
import { describe, expect, it } from "vitest";
import {
  createRoom,
  joinRoom,
  startGameSync,
  submitGuess,
  updateSettings,
} from "./roomEngine.js";

describe("sudden death", () => {
  it("cuts the round timer to 10s once a player guesses", () => {
    let room = createRoom({
      playerId: "p1",
      nickname: "Ada",
      isSolo: false,
      sessionSecret: "secret-p1",
    });
    room = joinRoom(room, {
      playerId: "p2",
      nickname: "Bob",
      sessionSecret: "secret-p2",
    });
    room = updateSettings(room, "p1", { suddenDeath: true, timerSeconds: 60 });
    room = startGameSync(room, "p1", [
      { lat: 10, lng: 10, imageId: "img-1" },
    ]);

    const before = room.endsAt!;
    expect(before - Date.now()).toBeGreaterThan(10_000);

    const { room: after } = submitGuess(room, "p1", { lat: 0, lng: 0 });

    expect(after.endsAt! - Date.now()).toBeLessThanOrEqual(10_000);
    expect(after.endsAt! - Date.now()).toBeGreaterThan(9_000);
  });

  it("never extends the timer past its current value", () => {
    let room = createRoom({
      playerId: "p1",
      nickname: "Ada",
      isSolo: false,
      sessionSecret: "secret-p1",
    });
    room = joinRoom(room, {
      playerId: "p2",
      nickname: "Bob",
      sessionSecret: "secret-p2",
    });
    room = updateSettings(room, "p1", { suddenDeath: true, timerSeconds: 5 });
    room = startGameSync(room, "p1", [
      { lat: 10, lng: 10, imageId: "img-1" },
    ]);

    const before = room.endsAt;
    const { room: after } = submitGuess(room, "p1", { lat: 0, lng: 0 });

    expect(after.endsAt).toBe(before);
  });
});
```

Before trusting this test code, read `amplify/functions/shared/roomEngine.ts`
for the exact exported signatures of `createRoom`, `joinRoom`,
`startGameSync`, and any existing tests (`amplify/functions/shared/*.test.ts`
if present, or the deleted `dartRoomEngine.test.ts`'s git history via
`git show HEAD~3:amplify/functions/shared/dartRoomEngine.test.ts` for the
calling convention it used against the sibling engine, since that file
tested the same shape of API) — the exact argument shapes for `createRoom`
(does it take `dayKey`/`ranked`/`daily` as required or optional?) and
`startGameSync`'s location array element shape must match what's actually
exported. Adjust the test to match reality before running it — this plan's
sketch may not be byte-exact against the real signatures.

- [ ] **Step 3: Run the test to confirm it fails**

Run: `npx vitest run amplify/functions/shared/roomEngine.test.ts -t "sudden death"`
Expected: FAIL.

- [ ] **Step 4: Accept `suddenDeath` in `updateSettings`**

In `amplify/functions/shared/roomEngine.ts`, change the `updateSettings`
signature (lines 620-632) the same way as Task 5 Step 3 — add
`suddenDeath: boolean;` to the `Partial<{...}>` patch type — and add, right
after the existing `if (patch.teamsEnabled !== undefined) { ... }` block
(before `touch(room);` at the end of the function):

```ts
  if (patch.suddenDeath !== undefined) {
    room.settings.suddenDeath = patch.suddenDeath;
  }
```

- [ ] **Step 5: Add the timer-cutting function**

In `amplify/functions/shared/roomEngine.ts`, immediately after the existing
`armRound` function (ends at line 259), add:

```ts
/** Sudden Death: once someone guesses, cut the remaining time to 10s — never extend it. */
function applySuddenDeath(room: RoomState, now = Date.now()): void {
  if (!room.settings.suddenDeath) return;
  if (room.phase !== "round" || !room.roundLive) return;
  const remaining = room.endsAt ? room.endsAt - now : Infinity;
  if (remaining <= 10_000) return;

  room.endsAt = now + 10_000;
  room.timerKind = "round";
  room.timerDeadline = room.endsAt;
}
```

- [ ] **Step 6: Call it from `submitGuess`**

In `amplify/functions/shared/roomEngine.ts`, `submitGuess` currently reads
(lines 807-813):

```ts
  room.guesses.push({ playerId, guess });
  const result = scoreGuess(room, guess);
  touch(room);

  if (allConnectedGuessed(room)) {
    revealRound(room);
  }
  return { room, result };
```

Change to:

```ts
  room.guesses.push({ playerId, guess });
  const result = scoreGuess(room, guess);
  applySuddenDeath(room);
  touch(room);

  if (allConnectedGuessed(room)) {
    revealRound(room);
  }
  return { room, result };
```

- [ ] **Step 7: Thread the field through the Lambda handler's payload mapping**

In `amplify/functions/game-action/handler.ts`, the `"settings"` case (lines
355-363) maps each payload field individually. Add a line after
`difficulty`:

```ts
        updateSettings(loaded.state, playerId, {
          mapPreset: payload.mapPreset as MapPresetId | undefined,
          timerSeconds: payload.timerSeconds as TimerSeconds | undefined,
          teamsEnabled: payload.teamsEnabled as boolean | undefined,
          teamCount: payload.teamCount as number | undefined,
          totalRounds: payload.totalRounds as number | undefined,
          movement: payload.movement as MovementMode | undefined,
          difficulty: payload.difficulty as DifficultyId | undefined,
          suddenDeath: payload.suddenDeath as boolean | undefined,
        });
```

- [ ] **Step 8: Run the tests to confirm they pass**

Run: `npx vitest run amplify/functions/shared/roomEngine.test.ts`
Expected: all PASS.

- [ ] **Step 9: Typecheck the Amplify backend**

Run: `npm run typecheck:amplify`
Expected: no errors.

- [ ] **Step 10: Commit**

```bash
git add amplify/functions/shared/roomEngine.ts amplify/functions/game-action/handler.ts amplify/functions/shared/roomEngine.test.ts
git commit -m "feat: sudden death mode (Amplify engine)"
```

---

### Task 7: Sudden Death Lobby toggle (web UI)

**Files:**
- Modify: `apps/web/src/Lobby.tsx:38-46` (`onSettings` patch type)
- Modify: `apps/web/src/Lobby.tsx:400-413` (checkbox, next to "Enable teams")

**Interfaces:**
- Consumes: `room.settings.suddenDeath` (Task 4), `onSettings` prop
  (already exists).
- Produces: nothing new — this is the last task, it's the user-facing
  control for everything built in Tasks 4-6.

- [ ] **Step 1: Add the field to the `onSettings` patch type**

In `apps/web/src/Lobby.tsx`, the `Props.onSettings` patch type (lines 38-46)
currently ends with `difficulty?: DifficultyId;`. Add a line after it:

```ts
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
```

- [ ] **Step 2: Add the checkbox next to "Enable teams"**

In the same file, the `{!room.isSolo && (...)}` block (lines 400-413)
currently renders only the "Enable teams" checkbox before the team-count
`<select>`. Add a second checkbox right after it:

```tsx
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
                  <span>Sudden death — first guess cuts the timer to 10s</span>
                </label>

                {room.settings.teamsEnabled && (
```

- [ ] **Step 3: Typecheck and lint**

Run: `npm run typecheck -w @map-guesser/web && npx eslint apps/web/src/Lobby.tsx`
Expected: no errors.

- [ ] **Step 4: Verify live in the browser**

Start a Party room, toggle "Sudden death" on in the Lobby, start the game
with a second player. Confirm the timer visibly jumps down to 10s the
moment either player submits a guess (watch the countdown in the round
HUD). Confirm the checkbox does **not** appear in a solo room, and confirm
it's disabled (matching "Enable teams") in a Ranked/Daily room.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/Lobby.tsx
git commit -m "feat: sudden death Lobby toggle"
```

---

### Task 8: Full verification pass

**Files:** none — this task only runs checks.

- [ ] **Step 1: Full typecheck**

Run: `npm run typecheck`
Expected: clean across shared, server, web, and amplify.

- [ ] **Step 2: Full lint**

Run: `npx eslint .`
Expected: clean.

- [ ] **Step 3: Full test suite**

Run: `npx vitest run`
Expected: all tests pass, including every new test added in Tasks 5 and 6.

- [ ] **Step 4: End-to-end live check of all four features in one session**

Using the dev server and two browser tabs (the pattern already used
throughout this session — `mcp__Claude_Browser__*` tools), run through one
full Party game with Sudden Death enabled and 2 players:
1. Confirm the round timer starts normally.
2. Submit a guess as player 1 — confirm the timer cuts to 10s (Task 7).
3. Let the round reveal — confirm the map does the fit-bounds-then-center
   animation (Task 2), the reveal card shows both per-round results and
   the new "Standings" list (Task 3), and reveal now lasts up to 45s
   instead of 20s (Task 1) if nobody clicks "Next round" early.
4. Repeat with a Ranked or solo room — confirm the Standings list and the
   Sudden Death checkbox are both absent/disabled as designed.

- [ ] **Step 5: Report results**

Summarize pass/fail for each of the 4 checks above. If anything doesn't
match the "Design decisions" defaults stated at the top of this plan,
that's expected — those were judgment calls made to keep this plan
concrete, not confirmed requirements. Flag them for a quick adjustment
rather than treating a mismatch as a bug.

---

## Self-Review

**Spec coverage:**
1. "increase the time... to see the real answer" → Task 1. ✅
2. "move towards the right answer... center it" → Task 2. ✅
3. "leaderboard... party mode... between rounds" → Task 3. ✅
4. "sudden death... party mode... reduces to 10 secs... unless already
   below 10" → Tasks 4-7 (shared type, both engines, UI toggle). ✅

**Placeholder scan:** no TBD/TODO markers; every step has literal code, not
a description of code. The one deliberately-flagged uncertainty is Task 6
Step 2's note that the Amplify engine's exact exported function signatures
must be re-verified against the live file before trusting the test sketch —
that's not a placeholder, it's an explicit instruction to check a
fast-moving file rather than assume this plan's memory of it is exact.

**Type consistency:** `RoomSettings.suddenDeath: boolean` (Task 4) is read
identically in `rooms.ts` (Task 5), `roomEngine.ts` (Task 6), and
`Lobby.tsx` (Task 7) — same field name, same type, no drift.
