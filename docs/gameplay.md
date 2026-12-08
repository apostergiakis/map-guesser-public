# Gameplay

## Modes

| Mode | Auth | Rules | Persistence |
| --- | --- | --- | --- |
| **Party** | Guests OK | Host custom: rounds, timer, difficulty, movement, teams | MatchHistory if signed in |
| **Ranked** | Cognito required | Locked **5 · 60s · World · Normal · Classic** | MatchHistory + personal best `LeaderboardEntry` |
| **Daily** | Cognito required to start | Same locked rules as Ranked; **solo**; UTC calendar day | MatchHistory + best-per-day `DailyScore` |

Daily locations are deterministic from `dayKey` (`YYYY-MM-DD` UTC) via `pickLocationsForSeed`. Rematch keeps the same frozen `dayKey` on the room.

## Round lifecycle

```mermaid
stateDiagram-v2
  [*] --> lobby
  lobby --> starting: host_start
  starting --> round: locations_ready
  round --> reveal: all_guessed_or_timer
  reveal --> round: more_rounds
  reveal --> final: last_round
  final --> lobby: rematch
```

1. **Lobby** — settings (locked for Ranked/Daily), ready toggles, share `/r/CODE`.
2. **Starting** — resolve Mapillary locations (may cold-start on Amplify).
3. **Round** — street view loads → `viewReady` → timer arms → pin + submit guess.
4. **Reveal** — true location + scores; host (or solo auto) continues.
5. **Final** — totals, score bars vs perfect run (`MAX_SCORE × rounds`), rematch / leave.

### Late join (Party)

Mid-match joiners get role `queued` (spectate). They are promoted to `active` at the next `beginRound`. Ranked rejects mid-match join. Daily is solo-only.

## Scoring

- Cap per round: `MAX_SCORE = 5000` ([`packages/shared/src/types.ts`](../packages/shared/src/types.ts)).
- Formula: exponential falloff of distance in km (`scoreFromDistanceKm`, default scale ~2000 km for World).
- Skip / no guess → 0.
- Solo final UI shows “Your score” (no `#1`); bars scale to a perfect run, not relative to other players.

## Presence and timers

- Heartbeat / presence stale window (~45s) marks disconnected players.
- Session secret (Amplify): stored per room in `sessionStorage`; required for actions so guests cannot impersonate another `playerId`.
- Ranked/Daily seats bind Cognito `sub` as `playerId`.
- Public `nextDeadlineAt` lets clients nudge `sync` when the HUD hits zero (in addition to server ticks).

## Urgency UI

- **6–10s:** amber timer warning.
- **≤5s:** red timer + rim “tunnel vision” vignette on the round frame (`pointer-events: none`).

## Imagery fairness

Some Mapillary photos contain literal place names (e.g. painted city seals). Those coords are excluded via `SPOILER_LOCATION_KEYS` in [`packages/shared/src/presets.ts`](../packages/shared/src/presets.ts). This is not OCR — add keys when new giveaways appear.

Mapillary attribution chrome is disabled/hidden so UI metadata does not leak place info.

## Daily answer reveal

- **History:** stores your per-round actual + guess after a finished signed-in game.
- **Daily board:** does not store the five spots per score row; recomputes from `dayKey`. Reveals the map after you have a score for that day, or for past UTC days.

## Related

- [Data model](./data-model.md)
- [ADR-006 Ranked rules](./decisions/006-locked-ranked-ruleset.md)
- [ADR-007 Daily Challenge](./decisions/007-daily-challenge-day-seed.md)
- [ADR-011 Spoiler denylist](./decisions/011-spoiler-coord-denylist.md)
