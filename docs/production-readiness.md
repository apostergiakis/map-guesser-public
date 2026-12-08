# Production readiness plan

Assessment date: 2026-07-31 · Reviewed at commit `a533848` · Version `0.5.0`

**Status: not production ready.** One critical defect (S1) makes every round's answer
readable by any unauthenticated client, and there is no CI gate to stop regressions.
Foundations are strong — 12 well-formed ADRs, accurate architecture docs, optimistic
concurrency on room writes, session secrets on the Amplify path, a typed shared package.
The work below is hardening and consolidation, not a rewrite.

Legend: **P0** blocks launch · **P1** before public traffic · **P2** next iteration.

---

## P0 — blocks launch

### S1. Round answers are readable by any unauthenticated client — CRITICAL

`amplify/data/resource.ts:23-26`

`Room` grants `allow.publicApiKey().to(["read"])` with no field-level restriction, and
the `state` field holds `locations[]` — every round's true coordinates. The API key is
public by design (shipped in `/amplify_outputs.json`). So:

```graphql
query { getRoom(code: "ABC123") { state } }   # all answers
query { listRooms { items { code state } } }  # every active room, enumerable
```

`amplify/functions/shared/publish.ts:31` shows this was closed on the *subscription*
path only — the direct query is still open. Verified against the live endpoint: the
`state` selection is authorized (HTTP 200, no auth errors).

Also leaks: every player's `sessionSecretHash`, and room enumeration via `listRooms`.

**Fix (chosen approach):** split private state out of the API-exposed model.

1. Keep `Room` in the schema with `publicState` only — subscriptions need model-level
   read in Gen 2, so `state` cannot stay on this model.
2. Move full engine state to a `RoomPrivate` DynamoDB table defined in `backend.ts`
   (CDK table, *not* in the GraphQL schema) — no resolver, no API surface at all.
3. `dynamo.ts` reads/writes both under one OCC version; only Lambdas touch `RoomPrivate`.
4. Drop `listRooms` exposure (`.to(["read"])` on a model implies list — restrict with a
   custom `roomPublic(code)` query if enumeration must go away entirely).

Tags: `SOC2-CC6.1`, `ISO-A.8.3`, `ISO-A.8.2`

### S2. Express path: complete player impersonation — HIGH

`apps/server/src/sockets.ts:107-160`, `apps/server/src/rooms.ts:376-463`

`playerId` is client-supplied on `room:create` / `join` / `rejoin` with no secret. The
ADR-009 session-secret handshake exists **only** in `amplify/functions/shared/roomEngine.ts`.
Every player id is broadcast to every room member in `room:state`, so any member can
`room:rejoin` as anyone else — submit their guesses, inherit host, or take over the seat.
For signed-in users `playerId` *is* their user id (`auth.ts:146-179`), so the hijacked
score is what gets written to their history.

"Dev only" is not a mitigation: `docs/deploy-ec2.md`, `docs/deploy-lightsail.md`, and
`.github/workflows/docker-ghcr.yml` all ship this backend as a deployable target.

**Fix:** port the session-secret handshake from `roomEngine.ts` into `rooms.ts` (same
hash-on-player design), or — better, see A1 — adopt the shared engine so there is one
implementation to secure.

Tags: `SOC2-CC6.1`, `ISO-A.8.5`

### S3. CORS wildcard with credentials in the shipped container — HIGH

`Dockerfile:24` (`ENV CLIENT_ORIGIN=*`) → `apps/server/src/index.ts:23-33` turns `*` into
`origin: true` with `credentials: true`, reflecting any Origin and allowing credentials.

**Fix:** remove the wildcard default; require an explicit origin list and refuse to boot
in `NODE_ENV=production` without one.

Tags: `SOC2-CC6.6`, `ISO-A.8.20`

### A3. No CI quality gate — HIGH

`.github/workflows/` contains only `docker-ghcr.yml` (builds and pushes `latest` on every
`main` push, running no tests) and the weekly enrich cron.

`npm run lint` **currently fails** — `apps/web/src/Daily.tsx:80`, `react-hooks/set-state-in-effect`.
Nothing catches it.

**Fix:** add `.github/workflows/ci.yml` — `typecheck`, `lint`, `test`,
`npm audit --audit-level=high` — on PR and `main`; make the image push depend on it.
Fix the `Daily.tsx` lint error.

### S5. 26 high-severity dependency advisories — HIGH

Includes `react-router` 7.18.2 — RSC-mode CSRF bypass, GHSA-qwww-vcr4-c8h2. No Dependabot,
no audit gate.

**Fix:** resolve the react-router advisory, `npm audit fix` the rest, enable Dependabot,
add the audit step from A3.

Tags: `SOC2-CC7.1`, `ISO-A.8.8`

---

## P1 — before public traffic

### S4. Mapillary token released on a membership-only check — HIGH

`amplify/functions/viewer-token/handler.ts:33`, `apps/server/src/index.ts:137-153`

Player ids appear in public room state, so any client can claim any seat and collect the
token. Blast radius is your Mapillary quota and billing.

**Fix:** require the session secret (Amplify) / session cookie or secret (Express); rate
limit per player per room. Tags: `SOC2-CC6.1`

### S6. Cross-user reads of match history — MEDIUM

`amplify/data/resource.ts:74-77` — `allow.authenticated().to(["read"])` sits alongside the
owner rule, so any signed-in user can list everyone's history. `ImageReport` read
(`:125-128`) similarly exposes reporter `playerId`s.

**Fix:** drop the blanket `authenticated()` read; owner rule is sufficient. Reports become
create-only for clients, read via an admin path. Tags: `GDPR-Art.32`, `SOC2-CC6.1`, `ISO-A.8.3`

### S7. Weak admin authentication — MEDIUM

`apps/server/src/admin.ts:13-20` — token accepted via `?token=` (lands in access logs,
proxy logs, `Referer`), compared with `!==` (not constant-time), no rate limit or lockout.

**Fix:** header only, `crypto.timingSafeEqual`, rate limited, and only mount the routes
when `ADMIN_TOKEN` is set. Tags: `SOC2-CC6.1`, `ISO-A.8.2`

### S8. No rate limiting or brute-force protection — MEDIUM

`/api/auth/login` (`auth.ts:84`) accepts unlimited attempts; `/api/imagery-reports` POST is
unauthenticated and unbounded; `gameAction` has no per-caller throttle.

**Fix:** `express-rate-limit` on auth + report + token routes; AppSync usage-plan or WAF
rate rule, plus a per-room action counter in room state. Tags: `SOC2-CC6.1`, `ISO-A.8.5`

### S9. Internal error messages returned to clients — MEDIUM

`auth.ts:78,97`, `admin.ts:59`, `game-action/handler.ts:499-501` return raw `err.message`.

**Fix:** log server-side with a request id, return a generic message. Tags: `ISO-A.8.15`

### A1. Two full implementations of the same game engine — HIGH (architecture)

`apps/server/src/rooms.ts` (1021 lines) and `amplify/functions/shared/roomEngine.ts`
(861 lines) implement the same phase machine, scoring, and late-join rules twice. They
have already diverged — session secrets and presence tracking exist only in the Amplify
version, which is exactly why S2 exists.

**Fix:** the Amplify engine is already pure functions. Move it to `packages/shared`, make
`rooms.ts` a thin socket + timer adapter over it. Net **deletion** of ~800 lines, and S2
and A2 both close as a side effect.

### A2. The production engine has zero tests — HIGH

`vitest.config.mts:6-9` includes `packages/**` and `apps/server/**` only. All 42 passing
tests cover the *dev* backend and shared scoring; nothing covers `amplify/functions/**`.

**Fix:** after A1 the shared engine tests cover both paths. Add `amplify/**/*.test.ts` to
the vitest include, and characterization tests for `game-action` auth branches
(session-secret rejection, ranked identity mismatch, OCC retry).

### A6. Express has no graceful shutdown — MEDIUM

`apps/server/src/index.ts:164` — no `SIGTERM`/`SIGINT` handler. `db.saveRoom` debounces
writes 250ms (`db.ts:240-250`), so in-flight room saves are dropped on container stop and
`db.close()` never runs, leaving the WAL uncheckpointed.

**Fix:** on `SIGTERM`, stop the listener, flush pending save timers, `db.close()`, exit.

### A5. `npm install` instead of `npm ci` in builds — MEDIUM

`Dockerfile:12`, `amplify.yml:6`. Builds are non-reproducible and can pick up new
transitive versions silently. The inline comment blames lockfile desync — that is a
one-time lockfile fix, not a per-build cost. Note `enrich-mapillary.yml` already uses
`npm ci` successfully, so the lockfile is sound. Tags: `SOC2-CC8.1`, `ISO-A.8.32`

### A4. DynamoDB full-table `Scan` on hot paths — MEDIUM

`amplify/functions/shared/dynamo.ts:115-133`. `listAllRooms()` runs on **every room
creation** (`game-action/handler.ts:246`, only to count rooms and gather codes) and on
every `timer-tick`. Cost and latency scale linearly with active rooms.

**Fix:** drop the scan from `create` — the OCC `attribute_not_exists` put already handles
code collisions, and the 200-room cap can be a counter item. Give `timer-tick` a GSI on
the next-deadline timestamp so it reads only rooms with due timers.

### A10. Observability is `console.log` — MEDIUM

No structured logging, error tracking, metrics, or alarms.

**Fix minimum:** CloudWatch alarms on Lambda errors/throttles and AppSync 5xx; a request
id threaded through log lines; an alarm on the AppSync API key expiry
(`data/resource.ts:221` — 365 days, a hard outage when it lapses).

### S10, S11. Security headers and session lifecycle — LOW

No `helmet`/CSP/HSTS on the Express path. `sessions` rows are never pruned and tokens are
stored in plaintext (`db.ts:338-341`).

**Fix:** `helmet` with a CSP allowing Mapillary + tile hosts; a periodic
`DELETE FROM sessions WHERE expires_at < ?`; store a hash of the token, not the token.

---

## P2 — next iteration

- **A8.** `Game.tsx` is 1401 lines / 29 hooks and `App.tsx` 1034 / 27. Split the round,
  reveal, and final views and extract the Mapillary viewer lifecycle when next touched.
- **A9.** Dead API surface: `updateSettings` accepts `mapPreset` then hardcodes
  `"world"` (`rooms.ts:535`, mirrored in `roomEngine.ts`). Honor it or delete the arg
  from the payload type and the GraphQL schema.
- **A7.** `db.ts:144-163` runs four `ALTER TABLE` statements in `catch {}` blocks that
  swallow *every* error, so a real migration failure is invisible. Gate on
  `PRAGMA table_info` or a `user_version` counter.
- **E2E coverage.** One Playwright smoke test (`apps/web/e2e/smoke.spec.ts`), not wired
  into any workflow. Add a multiplayer two-context test and run it in CI.
- **Hygiene.** Delete the 0-byte junk file at the repo root whose name contains an
  invisible private-use Unicode character (`\357\207\200 map-guesser.db`).

---

## ADR gaps

The existing 12 ADRs are consistent and genuinely useful — status, date, context,
decision, alternatives, tradeoffs, consequences, and the architecture doc's diagrams match
the code. Three decisions are undocumented:

- **ADR-013 — dual engine implementations.** A1 is the largest unexplained structural
  choice in the repo. Either document why the duplication is deliberate, or record the
  consolidation.
- **ADR-014 — Room public/private state split.** Record the S1 fix and why `state` can
  never live on an API-exposed model.
- **ADR-009 amendment.** It scopes itself "friend-tier, not adversarial" — a fair call —
  but should state plainly that the Express path implements none of it (S2).

---

## Suggested order

1. S1, S3, A3 + the `Daily.tsx` lint error, S5 — the launch blockers.
2. A1 (engine consolidation), which closes S2 and A2.
3. S4, S6, S7, S8, S9 — auth and abuse hardening.
4. A4, A5, A6, A10, S10, S11 — operability.
5. P2 + ADRs 013/014.

Steps 1–2 are the difference between "cheatable by anyone with curl" and "a fair game".
