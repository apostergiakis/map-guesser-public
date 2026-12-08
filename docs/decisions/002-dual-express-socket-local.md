# ADR-002: Dual local Express + Socket.io transport

## Status

Accepted

## Date

2026-07-01

## Context

Amplify sandbox deploys and cold starts slow day-to-day UI/game-loop iteration. Developers still need multiplayer locally.

## Decision

Keep an **Express + Socket.io + SQLite** backend for `npm run dev`, selected by the client when `VITE_BACKEND` is not `amplify`.

## Alternatives considered

### Alternative A: Amplify sandbox only
- Pros: One backend; fewer drift bugs
- Cons: Slow feedback; AWS dependency for every tweak

### Alternative B: Mock in-browser rooms
- Pros: Zero server
- Cons: No real multiplayer or Mapillary token path

### Alternative C: Shared staging Amplify only
- Pros: Real infra
- Cons: Contention; offline work blocked

## Tradeoffs

Engine logic can drift between [`roomEngine.ts`](../../amplify/functions/shared/roomEngine.ts) and [`rooms.ts`](../../apps/server/src/rooms.ts). We accept duplication to keep local DX fast.

## Reason

1. Sub-second local reloads for lobby/round UI work.
2. SQLite history/admin without Cognito.
3. Clear transport switch in [`api.ts`](../../apps/web/src/api.ts).

## Consequences

- Features that matter in production must be verified on Amplify.
- When adding room flags (e.g. `daily`), update both engines.
- Leaderboard on Express may stay stubbed.
