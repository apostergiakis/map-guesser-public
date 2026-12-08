# ADR-008: Late-join spectate with queued role

## Status

Accepted

## Date

2026-07-28

## Context

Friends often open a shared link after a Party match has started. Blocking them entirely is hostile; scoring them mid-round is unfair.

## Decision

Allow mid-match **Party** joins as `role: "queued"` (spectate). Promote to `active` at the next round begin. Exclude queued players from guess/viewReady/scoring/host succession. **Ranked** still blocks mid-match join.

## Alternatives considered

### Alternative A: Block all mid-match joins
- Pros: Simple fairness
- Cons: Bad party UX

### Alternative B: Immediate active with partial score
- Pros: Instant play
- Cons: Distorts totals and reveals

### Alternative C: Soft lobby only until rematch
- Pros: Clear
- Cons: Feels broken when you can see the room

## Tradeoffs

More role checks in the engine. Spectators need clear HUD copy. Host succession must skip queued players.

## Reason

1. Matches “drop into the party” expectations.
2. Preserves fair scoring boundaries.
3. Ranked remains strict for ladder integrity.

## Consequences

- Engine/tests must cover queued → active promotion.
- Client HUD should show spectating state.
