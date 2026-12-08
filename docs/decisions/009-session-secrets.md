# ADR-009: Friend-tier session secrets on room actions

## Status

Accepted

## Date

2026-07-20

## Context

Party guests use a client-generated `playerId`. Without a secret, anyone who learns a player id could call `gameAction` as them (guess, leave, etc.).

## Decision

Issue a **session secret** on create/join/rejoin; store only a hash on the player in room state; require the secret on subsequent actions. Client keeps the secret in `sessionStorage` per room code.

## Alternatives considered

### Alternative A: Trust playerId alone
- Pros: Trivial
- Cons: Trivial impersonation

### Alternative B: Cognito for every party guest
- Pros: Strong identity
- Cons: Friction (rejected for Party)

### Alternative C: Short-lived signed JWTs per action
- Pros: Standard
- Cons: Heavier than needed for friend lobbies

## Tradeoffs

Friend-tier, not adversarial security. Secrets lost on cleared storage force rejoin. Legacy rooms without hashes must rejoin.

## Reason

1. Stops casual API-key spoofing of another seat.
2. Works without Cognito for guests.
3. Complements Cognito `sub` checks for Ranked/Daily.

## Consequences

- All mutating actions go through `requireSession` (+ competitive identity when ranked/daily).
- QA checklist includes session-secret rejection cases.
