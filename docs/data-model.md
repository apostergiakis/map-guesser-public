# Data model

## Room (Dynamo / in-memory Express)

Persisted Amplify record:

| Field | Purpose |
| --- | --- |
| `code` | Primary key |
| `version` | OCC for concurrent writes |
| `state` | Full `RoomState` JSON (engine) |
| `publicState` | `RoomPublic` JSON for subscriptions |

### Notable `RoomPublic` / state flags

| Field | Meaning |
| --- | --- |
| `settings` | Preset, timer, rounds, movement, difficulty, teams |
| `phase` | `lobby` \| `starting` \| `round` \| `reveal` \| `final` |
| `ranked` | Competitive playlist; settings locked |
| `daily` | Daily Challenge; solo; settings locked |
| `dayKey` | UTC `YYYY-MM-DD` frozen on create when `daily` |
| `roundHistory` | Finished rounds with actual + all players’ results |
| `playedImageIds` | Rematch exclusion (ignored for seeded Daily resolve) |
| `nextDeadlineAt` | Client timer sync hint |

Internal fields (not in public projection): session secret hashes, timer kind, etc.

## MatchHistory

One row per signed-in user per finished room (`id = userId#roomCode`).

| Field | Notes |
| --- | --- |
| `preset`, `movement` | From settings |
| `totalScore`, `placed`, `playerCount`, `totalRounds` | Placement & score |
| `ranked`, `daily`, `dayKey` | Mode tags |
| `rounds` | JSON array of `MatchRoundSnapshot` (this player’s view) |
| `playedAt` | ISO datetime |
| GSI | `matchHistoryByUser(userId, playedAt)` |

### `MatchRoundSnapshot`

```ts
{
  index: number;
  actual: { lat: number; lng: number };
  imageId: string | null;
  score: number;
  distanceKm: number | null;
  guess: { lat: number; lng: number } | null;
}
```

Built by `matchRoundsForPlayer` from `roundHistory`. Older rows may omit `rounds`.

Express mirrors this in SQLite `match_results.rounds_json` (+ `daily`, `day_key`).

## LeaderboardEntry

Ranked personal best (one row per Cognito user):

| Field | Notes |
| --- | --- |
| `userId` | PK |
| `bestScore`, `bestAt`, `gamesPlayed` | Ladder stats |
| `lastRoomCode` | Dedupes re-records of the same finished room |

Written by `recordRankedScore` only when `room.ranked` + locked settings + `phase === final`.

## DailyScore

Best score per user per UTC day:

| Field | Notes |
| --- | --- |
| `id` | `userId#dayKey` |
| `dayKey`, `score`, `nickname`, `roomCode`, `playedAt` | Day board |
| GSI | `dailyScoresByDay(dayKey, score)` |

Written by `recordDailyScore`. Keeps the higher score if the user retries. Day’s five locations are **not** stored here — recomputed from `dayKey` seed (see gameplay).

## Auth modes (Amplify Data)

| Resource | Public API key | Authenticated |
| --- | --- | --- |
| Room read / subscribe | yes | yes |
| `gameAction` | yes (party) | yes (ranked/daily) |
| Leaderboard / DailyScore read | yes | yes |
| MatchHistory read | — | owner / authenticated |
| `recordMatch` / `recordRankedScore` / `recordDailyScore` | — | yes |

## Related

- Schema: [`amplify/data/resource.ts`](../amplify/data/resource.ts)
- Types: [`packages/shared/src/types.ts`](../packages/shared/src/types.ts)
- [ADR-010 match answers](./decisions/010-persist-match-answers.md)
