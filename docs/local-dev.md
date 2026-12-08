# Local development

## Prerequisites

- Node 20+
- `MAPILLARY_ACCESS_TOKEN` in `.env` (see `.env.example`)
- For Amplify path: AWS profile (often `<your-amplify-profile>`), region **us-east-1**

## Express + Socket (default)

```bash
cp .env.example .env   # set MAPILLARY_ACCESS_TOKEN
npm install
npm run build -w @map-guesser/shared
npm run dev            # web :5173 · server :3001
```

- No Cognito; cookie sessions for register/login.
- Ranked/Daily flags work locally but leaderboards are stubs / SQLite history only.
- Admin: `ADMIN_TOKEN` (see server env).

## Amplify against sandbox or Hosting schema

```bash
npm run amplify:sandbox
# set MAPILLARY_ACCESS_TOKEN secret on sandbox as needed
cp amplify_outputs.json apps/web/public/amplify_outputs.json
npm run dev:amplify    # VITE_BACKEND=amplify
```

Or point at Hosting’s outputs without sandboxing:

```bash
curl -s https://main.<your-app-id>.amplifyapp.com/amplify_outputs.json \
  -o apps/web/public/amplify_outputs.json
npm run dev:amplify
```

`amplify_outputs.json` is **gitignored**. After backend schema deploys (new models/fields like `DailyScore` or `MatchHistory.rounds`), refresh the public copy or the client will miss models and queries can throw or return empty.

Hard-refresh the browser after replacing outputs so Amplify reconfigures (client is a singleton).

## Useful scripts

| Script | Purpose |
| --- | --- |
| `npm run typecheck` / `test` / `lint` | Quality gates |
| `npm run bake:mapillary` | Fill baked ids for current world coords |
| `npm run enrich:mapillary` | Grow bake-backed pool (multi-token supported) |
| `npm run test:e2e` | Playwright smoke |

## Docs for agents

Start at [docs/README.md](./README.md), then architecture → gameplay → data-model → ADRs.
