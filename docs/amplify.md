# Amplify Gen 2

Map Guesser on Amplify Hosting + AppSync/DynamoDB/Lambda + Cognito.

**Live:** https://main.<your-app-id>.amplifyapp.com

## Modes

| Mode | Auth | Notes |
| --- | --- | --- |
| Party | Optional | Guests OK; custom lobby settings |
| Ranked | Cognito email/password required | Locked 5 / 60s / World / Normal / Classic; writes `LeaderboardEntry` |
| Daily | Cognito required | Same locked rules, solo; UTC `dayKey` seed; writes `DailyScore` |

Google IdP is deferred (not in `amplify/auth/resource.ts`).

## Lambdas vs local

| Mode | Command | Backend |
| --- | --- | --- |
| Local | `npm run dev` | Express + Socket.io + SQLite — **no Lambdas** |
| Amplify | sandbox + `npm run dev:amplify` / Hosting | AppSync → Lambdas (`game-action`, `viewer-token`, `resolve-locations`, `timer-tick`, `record-ranked-score`, `record-match`, `record-daily-score`) |

Cold starts only apply to the Amplify column. The UI shows a loading animation while create/join/start wait.

## Prerequisites

- AWS profile for the **your Amplify IAM user** IAM user (often `<your-amplify-profile>`).
- Region **us-east-1** only.
- Node 20+

## Deploy backend (sandbox)

```bash
npm run amplify:sandbox

echo -n "$MAPILLARY_ACCESS_TOKEN" | AWS_PROFILE=<your-amplify-profile> AWS_REGION=us-east-1 \
  npx ampx sandbox secret set MAPILLARY_ACCESS_TOKEN

cp amplify_outputs.json apps/web/public/amplify_outputs.json
```

## Local UI against sandbox

```bash
npm run dev:amplify   # VITE_BACKEND=amplify → AppSync
# open http://localhost:5173
```

`npm run dev` stays Express + Socket.io for local-only play.

## Tags

Every Amplify Gen 2 stack resource is tagged via CDK in [`amplify/backend.ts`](../amplify/backend.ts):

| Key | Value |
| --- | --- |
| `cbqr-playground` | `true` |
| `Project` | `map-guesser` |
| `ManagedBy` | `amplify-gen2` |

## Hosting

Connect the Git repo in Amplify Console (**us-east-1**). Build uses root [`amplify.yml`](../amplify.yml). Set `MAPILLARY_ACCESS_TOKEN` as a backend secret.

## Auth, Ranked, Daily & history

- Cognito **email/password** — optional for party; required for ranked, daily, and score/history writes.
- Ranked rooms lock settings and call `record-ranked-score` on final.
- Daily rooms lock the same rules, set `daily` + `dayKey`, and call `record-daily-score` on final (best score per user per UTC day).
- Match history for signed-in players (`MatchHistory`, including optional `rounds` answer snapshots).
- Re-bake / enrich Mapillary: `npm run bake:mapillary` · `npm run enrich:mapillary`

## Architecture notes

- `gameAction` mutation → Lambda + DynamoDB `Room` (OCC `version`)
- After each `putRoom`, Lambda publishes `updateRoom` (IAM) so `Room.onUpdate` fans out; client uses a slow `sync` poll only as fallback
- Heartbeat (~15s) + `lastSeenAt`; stale players marked disconnected (~45s) on tick/`sync`
- Per-player `sessionSecret` on create/join/rejoin (friend-tier action auth); ranked rejoin is Cognito-bound
- `timer-tick` every 1m → load/round/reveal deadlines
- `viewerToken` query → Mapillary token if `playerId` ∈ room
- `resolveLocations` (+ inline on start) → Mapillary bake/live image selection
- `record-ranked-score` → `LeaderboardEntry` personal best (in `data` resource group to avoid circular deps)
- `record-match` → `MatchHistory` (placement + optional `rounds` snapshots)
- `record-daily-score` → `DailyScore` best-per-day (`userId#dayKey`)

See also [architecture](./architecture.md), [data model](./data-model.md), and [ADRs](./decisions/).

## Hosting smoke

Full two-browser checklist: [`play-quality-qa.md`](./play-quality-qa.md).

1. Open Hosting URL → create party / ranked → guess → reveal.
2. Confirm street view loads and both clients see the same `Room` updates.
3. Signed-in: leaderboard, daily board (`/daily`), match history (expand for answers).

## Docker / Express

`apps/server` and `docker compose` remain for **local** play and admin (`ADMIN_TOKEN`). Not the primary online path.
