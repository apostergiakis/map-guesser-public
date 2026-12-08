# ADR-010: Persist match answers; recompute Daily spots from seed

## Status

Accepted

## Date

2026-07-31

## Context

Players want to revisit where they were and what they guessed. Storing full imagery is unnecessary; answers are tiny. Daily already has a shared seed.

## Decision

1. **MatchHistory.rounds** — store compact `MatchRoundSnapshot[]` (actual, imageId, score, distance, guess) per finished signed-in game.
2. **Daily** — do **not** store the five spots on each `DailyScore` row; **recompute** via `pickLocationsForSeed(dayKey)` for the day board reveal.

## Alternatives considered

### Alternative A: Store nothing; only totals
- Pros: Minimal schema
- Cons: No replay; weak history UX

### Alternative B: Store Daily locations on every DailyScore
- Pros: Exact post-Mapillary-replace pins
- Cons: Duplication; larger writes; still need spoiler policy

### Alternative C: Store only imageIds
- Pros: Smaller
- Cons: Lose map pins without Mapillary lookup

## Tradeoffs

History rows before this change lack `rounds`. Daily reveal is seed-accurate for picks, not guaranteed identical to every client’s Mapillary replacement path.

## Reason

1. ~1KB/game is negligible in Dynamo.
2. Seed recomputation keeps DailyScore lean and shared.
3. Replay maps need lat/lng, not just scores.

## Consequences

- Schema + Express SQLite columns for `rounds` / `daily` / `dayKey`.
- History UI expands rounds; Daily UI unlocks map after play / past days.
- Hosting deploy required for AppSync to expose new MatchHistory fields.
