# ADR-014: Room public projection vs private Dynamo state

## Status

Accepted

## Date

2026-07-31

## Context

The Amplify `Room` model was readable with the public API key (shipped in every browser via `amplify_outputs.json`). The model also stored full engine `state`, including round answer coordinates and session-secret hashes. Anyone could query `getRoom` / `listRooms` and cheat.

Subscription fan-out already omitted `state` in publish payloads; the GraphQL **query** path did not.

## Decision

Split storage:

1. **`Room` (AppSync model)** — `code`, `version`, `publicState` only. API key may `get` + `listen` (not `list`).
2. **`RoomPrivate` (CDK DynamoDB table, no GraphQL model)** — full engine `state` + OCC `version`. Readable/writable only by granted Lambdas.

`putRoom` writes private first (conditional OCC), then projects public, then publishes.

## Alternatives considered

### Alternative A: Field-level auth hiding `state`
- Pros: Smaller schema change
- Cons: Easy to misconfigure; `list` still enumerates rooms

### Alternative B: Encrypt locations inside `state`
- Pros: One table
- Cons: Crypto on every read; other private fields still leak

### Alternative C: Trust clients not to query `state`
- Pros: None
- Cons: Trivial cheat

## Tradeoffs

Two tables per write; migration orphans need TTL. Strong guarantee: answers have no API surface.

## Reason

1. Public API key is intentional for guests — anything on the model is world-readable.
2. Gen 2 subscriptions need a model for `listen`; private data must not live on that model.

## Consequences

- Lambdas must set `ROOM_PRIVATE_TABLE_NAME`.
- Never re-add a `state` field to public room models.
- See [production-readiness.md](../production-readiness.md) S1.
