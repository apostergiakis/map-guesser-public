# Map Guesser documentation

Guides for humans and agents working on this repo. Prefer these docs over guessing from chat history.

## Reading order

1. [Architecture](./architecture.md) — packages, dual backends, data flow
2. [Gameplay](./gameplay.md) — modes, round loop, scoring, UI rules
3. [Data model](./data-model.md) — Room, MatchHistory, DailyScore, Leaderboard
4. [Local development](./local-dev.md) — Express vs Amplify, outputs refresh
5. [Decisions (ADRs)](./decisions/) — why we chose what we chose
6. Ops / deploy / QA (existing):
   - [Amplify Gen 2](./amplify.md)
   - [Amplify setup notes](./amplify-setup.md)
   - [Play quality QA](./play-quality-qa.md)

## Repo map (one glance)

| Path | Role |
| --- | --- |
| `apps/web` | Vite + React client (Leaflet, MapillaryJS) |
| `apps/server` | Express + Socket.io + SQLite (local only) |
| `packages/shared` | Types, scoring, world pool, bake ids, seeded picks |
| `amplify/` | Gen 2 auth, data schema, Lambdas |
| `docs/` | This documentation set |
