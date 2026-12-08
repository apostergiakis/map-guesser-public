# ADR-001: Amplify Gen 2 for production multiplayer

## Status

Accepted

## Date

2026-07-01

## Context

We need hosted multiplayer with auth, realtime fan-out, and managed infra without operating our own always-on game servers for production.

## Decision

Use **AWS Amplify Gen 2** (Cognito, AppSync, DynamoDB, Lambdas) as the production backend and Amplify Hosting for the web app.

## Alternatives considered

### Alternative A: Always-on Express + Socket.io (EC2/Lightsail)
- Pros: Familiar Node model; low latency sockets; simple mental model
- Cons: Ops burden, scaling presence, TLS/deploy, cold vs warm capacity planning

### Alternative B: Third-party realtime (Firebase / Supabase realtime)
- Pros: Fast to start; hosted auth
- Cons: Weaker fit for custom room OCC + Mapillary secrets; vendor game-loop limits

### Alternative C: Custom WebSocket service on ECS/Fargate
- Pros: Full control
- Cons: Highest build + ops cost for a small product

## Tradeoffs

We accept AppSync/Lambda cold starts and Dynamo OCC retries in exchange for managed auth, subscriptions, and Hosting CI. Local Express remains for iteration (ADR-002).

## Reason

1. Fits Cognito + public guest API key split for Party vs Ranked.
2. Hosting pipeline deploys frontend and backend together.
3. Dynamo room documents map cleanly to our room state JSON.

## Consequences

- Production bugs must be reproduced with `dev:amplify` or Hosting.
- Schema changes require Amplify deploy + refreshed `amplify_outputs.json` locally.
- Timer reliability needs client deadline nudge + `timer-tick`, not only sockets.
