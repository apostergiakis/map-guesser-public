# Map Guesser

Multiplayer street-view guessing with Mapillary imagery and OSM pins — party rooms for anyone, ranked ladder and daily challenge for signed-in players.


**Docs:** [docs/README.md](docs/README.md) (architecture, gameplay, data model, ADRs)

## Play

| Mode | Who | Rules |
| --- | --- | --- |
| **Party** | Guests OK | Host picks rounds, timer, difficulty, movement; share `/r/CODE` |
| **Ranked** | Cognito email account | Locked **5 · 60s · World · Normal · Classic**; personal best on the leaderboard |
| **Daily** | Cognito required | Same locked rules, solo; shared UTC day locations; day leaderboard |

## Stack

- **Web** — Vite + React + Leaflet + MapillaryJS
- **Amplify** — Cognito, AppSync, DynamoDB, Lambdas (live path)
- **Express** — Socket.io + SQLite for local `npm run dev`
- **Shared** — types, scoring, world coords, baked Mapillary ids

## Quick start

**Amplify (preferred)**

```bash
cp .env.example .env   # MAPILLARY_ACCESS_TOKEN=…
npm install
npm run amplify:sandbox
cp amplify_outputs.json apps/web/public/
npm run dev:amplify    # http://localhost:5173
```

Details: [docs/amplify.md](docs/amplify.md), [docs/local-dev.md](docs/local-dev.md).

**Express local**

```bash
npm run build -w @map-guesser/shared
npm run dev            # web :5173 · server :3001
```

## Features

- [x] Create / join rooms, shareable `/r/CODE`, mid-game rejoin
- [x] Party custom settings · Ranked locked rules + leaderboard
- [x] Daily Challenge (UTC day seed, day board, sign-in to start)
- [x] Email/password Cognito (Amplify); guests for party
- [x] Distance scoring, reveal map, rematch; late-join spectate (Party)
- [x] World map pool with baked Mapillary ids (run bake/enrich for faster cold starts)
- [x] Match history with per-round answer replay (signed-in)
- [x] Express admin (`ADMIN_TOKEN`) — Docker/local only
- [x] Report bad imagery (spoiler / blurry / night / broken)
- [x] Pool health dashboard (`/pool-health`)
- [x] Scheduled Mapillary enrich (GitHub Action, weekly)

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Express + Vite |
| `npm run dev:amplify` | Vite against Amplify AppSync |
| `npm run amplify:sandbox` | Deploy Amplify sandbox |
| `npm run bake:mapillary` | Fill missing baked ids for current world coords |
| `npm run enrich:mapillary` | Grow a bake-backed world pool (~1200 coords; override with `TARGET_UNIQUE`) |
| `npm run lint` / `test` / `typecheck` | Quality gates |
| `npm run test:e2e` | Playwright smoke |

## Locations / bake

The world pool lives in `packages/shared/src/world-coords.json`. Baked Mapillary image ids are in `baked-ids.json`. Coverage is not always 100% of the pool — cold starts may still hit live Mapillary for misses. Prefer:

```bash
npm run enrich:mapillary   # rewrite pool to bake-backed coords
npm run bake:mapillary     # fill gaps for the current pool
```

Both need `MAPILLARY_ACCESS_TOKEN` (or comma-separated `MAPILLARY_ACCESS_TOKENS`) in `.env`.

## License

MIT
