# ADR-006: Locked Ranked ruleset and personal-best leaderboard

## Status

Accepted

## Date

2026-07-12

## Context

A fair ladder needs comparable games. Custom timers/rounds would make “best score” meaningless.

## Decision

Ranked games use a **locked ruleset** (`RANKED_SETTINGS`: 5 rounds, 60s, World, Normal, Classic, no teams). Leaderboard stores each user’s **best single ranked game** (`LeaderboardEntry`), not Elo.

## Alternatives considered

### Alternative A: Elo / MMR seasons
- Pros: Skill-relative ranking
- Cons: More product/systems work; needs matchmaking

### Alternative B: Allow custom ranked settings
- Pros: Flexibility
- Cons: Incomparable scores

### Alternative C: Aggregate lifetime points
- Pros: Encourages play volume
- Cons: Rewards grinding over accuracy

## Tradeoffs

No skill-based matchmaking yet. Rematches and many games only improve the board if the score beats the previous best (with room-code dedupe).

## Reason

1. Simple to explain and implement.
2. Easy to verify eligibility via `isRankedSettings`.
3. Defers Elo/seasons without blocking a competitive mode.

## Consequences

- Settings mutations throw when `room.ranked`.
- `recordRankedScore` rejects non-ranked / non-final rooms.
- Daily reuses the same locked rules (ADR-007) but a separate board.
