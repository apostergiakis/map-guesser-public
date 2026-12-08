# ADR-005: Cognito for Ranked/Daily; guests for Party

## Status

Accepted

## Date

2026-07-10

## Context

Party play should be frictionless (share a code). Competitive modes need stable identities for leaderboards and anti-impersonation.

## Decision

**Party** allows anonymous/guest `playerId` with API key. **Ranked** and **Daily** require Cognito email/password; server binds `playerId` to Cognito `sub`.

## Alternatives considered

### Alternative A: Cognito for all modes
- Pros: Uniform auth
- Cons: Friction kills casual party sessions

### Alternative B: Magic-link / social only
- Pros: Fewer passwords
- Cons: Email delivery + Google IdP deferred; more setup

### Alternative C: Nickname-only competitive boards
- Pros: Simple
- Cons: Trivial spoofing; no durable ladder

## Tradeoffs

Two auth modes in `gameAction` and client `authMode`. Guests cannot write MatchHistory / Daily / Ranked scores.

## Reason

1. Matches product: casual vs competitive.
2. Cognito integrates with Amplify Gen 2.
3. `sub` as player id blocks API-key impersonation on ranked/daily seats.

## Consequences

- Google IdP explicitly out of scope for now.
- UI must gate Ranked/Daily CTAs when signed out.
- Session secrets still required for guest party seats (ADR-009).
