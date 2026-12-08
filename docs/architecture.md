# Architecture

Map Guesser is a multiplayer (and solo) street-view guessing game. Players see a Mapillary panorama, drop a pin on a world map, and score by distance from the true location.

## Monorepo layout

```
apps/web          React client (Vite)
apps/server       Express + Socket.io + SQLite (local multiplayer)
packages/shared   Types, scoring, world coords, baked Mapillary ids
amplify/          Gen 2 Cognito, AppSync schema, Lambdas
```

Shared game rules live in `@map-guesser/shared`. Amplify Lambdas and the Express room manager both implement the same phase machine (lobby → starting → round → reveal → final).

## Dual backends

| Mode | Command | Backend |
| --- | --- | --- |
| Local party iteration | `npm run dev` | Express `:3001` + Socket.io + SQLite |
| Amplify / production parity | `npm run dev:amplify` or Hosting | AppSync + DynamoDB + Lambdas + Cognito |

Client selects transport via `VITE_BACKEND=amplify` ([`apps/web/src/backendMode.ts`](../apps/web/src/backendMode.ts), [`apps/web/src/api.ts`](../apps/web/src/api.ts)).

**Live path is Amplify.** Express is for fast local development and is not the Hosting backend.

## Amplify production path

```mermaid
flowchart LR
  Web[apps_web] -->|Cognito_or_API_key| AppSync
  AppSync --> GameAction[game_action_Lambda]
  AppSync --> ViewerToken[viewer_token]
  AppSync --> ResolveLoc[resolve_locations]
  AppSync --> RecordMatch[record_match]
  AppSync --> RecordRanked[record_ranked_score]
  AppSync --> RecordDaily[record_daily_score]
  GameAction --> RoomTable[(Room_Dynamo)]
  TimerTick[timer_tick] --> RoomTable
  RecordMatch --> History[(MatchHistory)]
  RecordRanked --> Leaderboard[(LeaderboardEntry)]
  RecordDaily --> Daily[(DailyScore)]
  Web -->|subscribe_publicState| RoomTable
```

### Key pieces

- **Auth:** Cognito email/password for Ranked, Daily, history, score recording. Party guests use API key + local `playerId`.
- **Rooms:** optimistic concurrency (`version`) across two DynamoDB tables — `RoomPrivate` (no GraphQL model or resolver) holds full engine state; `Room` holds only `publicState`, which clients subscribe to. The public API key can never reach round answers or session secrets (ADR-014).
- **Actions:** Single mutation `gameAction` (`create|join|rejoin|leave|settings|ready|team|start|rematch|guess|viewReady|continue|sync|heartbeat`).
- **Timers:** Client deadline nudge + `timer-tick` Lambda; public `nextDeadlineAt` for sync.
- **Imagery:** `viewer-token` returns Mapillary token when the player is in the room; start resolves locations via bake + optional live Mapillary.

Engine source of truth for Amplify: [`amplify/functions/shared/roomEngine.ts`](../amplify/functions/shared/roomEngine.ts).

## Express local path

```mermaid
flowchart LR
  Web[apps_web] -->|Socket_io| Server[apps_server]
  Server --> Rooms[RoomManager]
  Server --> SQLite[(SQLite)]
  Rooms --> Mapillary[Mapillary_resolve]
```

[`apps/server/src/rooms.ts`](../apps/server/src/rooms.ts) mirrors Amplify room behavior (settings locks, daily/ranked flags, late-join roles). Auth cookies back `/api/me/history` and `/api/me/record-match`.

## Location pipeline

1. **World pool** — `packages/shared/src/world-coords.json` (and landmarks for Easy).
2. **Bake** — `baked-ids.json` maps `lat,lng` → Mapillary `imageId` (`npm run bake:mapillary` / `enrich:mapillary`).
3. **Pick** — `pickLocations` (random) or `pickLocationsForSeed` (Daily `dayKey`); spoiler coords filtered out.
4. **Resolve** — prefer baked ids; validate/replace via Mapillary when a token is available (`resolvePlayableLocations`).
5. **Play** — MapillaryJS viewer + Leaflet guess map.

## Client structure

| Area | Files |
| --- | --- |
| Routing / session | [`apps/web/src/App.tsx`](../apps/web/src/App.tsx) |
| Home / modes | [`Home.tsx`](../apps/web/src/Home.tsx) |
| Lobby | [`Lobby.tsx`](../apps/web/src/Lobby.tsx) |
| Round / final | [`Game.tsx`](../apps/web/src/Game.tsx) |
| History replay | [`History.tsx`](../apps/web/src/History.tsx) |
| Daily board | [`Daily.tsx`](../apps/web/src/Daily.tsx) |
| Amplify API | [`api.amplify.ts`](../apps/web/src/api.amplify.ts) |
| Socket API | [`api.socket.ts`](../apps/web/src/api.socket.ts) |

## Design language

Daylight **cartography**: paper blues, Fraunces + Plus Jakarta Sans, atlas blue accent (`#2a6791`). Avoid purple-gradient / cream-serif AI defaults. See ADR-012.

## Related docs

- [Gameplay](./gameplay.md)
- [Data model](./data-model.md)
- [Amplify ops](./amplify.md)
- [ADRs](./decisions/)