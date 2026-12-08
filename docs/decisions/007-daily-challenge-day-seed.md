# ADR-007: Daily Challenge with UTC day seed

## Status

Accepted

## Date

2026-07-31

## Context

We want a shared daily puzzle so players can compare the same five locations without party rooms or matchmaking.

## Decision

Ship **Daily Challenge** as Cognito-gated **solo**, locked Ranked rules, locations from `pickLocationsForSeed(..., dayKey)`, `dayKey = YYYY-MM-DD` UTC. Persist **best score per user per day** in `DailyScore`.

## Alternatives considered

### Alternative A: Party room for daily
- Pros: Social
- Cons: Coordination; unfair if someone starts later with spoilers

### Alternative B: Server-stored fixed location list per day
- Pros: Exact same imagery even after Mapillary replace
- Cons: Extra table/write path; seed already approximates shared picks

### Alternative C: Rolling 24h window from first play
- Pros: Friendly timezones
- Cons: Harder shared board; spoiler asymmetry

## Tradeoffs

Mapillary replace paths can theoretically diverge imagery across players; bake-heavy pools reduce this. Sign-in required to start keeps scoring honest. Guests cannot play Daily for fun in v1.

## Reason

1. One seed → deterministic picks without publishing answers early.
2. Best-per-day matches Ranked’s “personal best” mental model.
3. Solo v1 avoids mid-match join complexity.

## Consequences

- Room flags `daily` + frozen `dayKey`; rematch must not roll the calendar.
- Day board reveals seed spots after play / for past days (not for unplayed today).
- Express mirrors flags; Amplify `recordDailyScore` is source of truth on Hosting.
