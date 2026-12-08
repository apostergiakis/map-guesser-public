# Play quality QA (two-browser Hosting)

Manual checklist against Amplify Hosting (`https://main.<your-app-id>.amplifyapp.com` or current branch URL). Use two browsers (or one normal + one private window).

## Setup

1. Open Hosting URL in Browser A and Browser B.
2. Browser A: create a multiplayer room; note the room code / invite link.
3. Browser B: join via link or code + nickname.

## Real-time fan-out (subscription)

- [ ] After B joins, A sees B in the player list within ~1s (not waiting for a ~12s poll).
- [ ] Ready toggles, settings changes, and team picks appear on both clients quickly.
- [ ] DevTools Network: AppSync subscription traffic present; `gameAction` `sync` polls are sparse (~12s), not every 2.5s.

## Presence / disconnects

- [ ] Close Browser B’s tab (do not click Leave).
- [ ] Within ~45–60s, B shows as disconnected / away on A (or host can start without B blocking forever once stale).
- [ ] Intentional Leave on B removes them without waiting for the stale window.

## Timers

- [ ] Start a short round (e.g. 30s). When the HUD timer hits 0, reveal begins within a few seconds (client deadline nudge + server `applyDueTimers`).
- [ ] If everyone AFKs on reveal, the next round / advance still happens near the public `nextDeadlineAt` (not only on the 1m EventBridge tick).

## Session secrets (friend-tier)

- [ ] In Browser B DevTools, call `gameAction` / host-only action with A’s `playerId` but **without** A’s `sessionSecret` → rejected.
- [ ] Normal play with the secret stored in `sessionStorage` (`map-guesser:session:<CODE>`) still works after refresh + rejoin.

## Ship polish (smoke)

- [ ] Lobby shows short “how to join” copy and Copy link works.
- [ ] Shared link preview (Slack/iMessage/OG debugger) shows Map Guesser title + description.
- [ ] In-round action errors surface in the round HUD (not only on the lobby/home).
- [ ] Phone-width viewport: no horizontal overflow; lobby controls tappable; HUD respects safe areas.
