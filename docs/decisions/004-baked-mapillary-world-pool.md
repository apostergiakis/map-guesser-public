# ADR-004: Baked Mapillary ids and curated world pool

## Status

Accepted

## Date

2026-07-15

## Context

Live Mapillary Graph lookups at round start are slow and flaky (timeouts). Multiplayer start must not depend on resolving every image from scratch.

## Decision

Maintain a **curated world coordinate pool** (`world-coords.json`) and a **bake table** (`baked-ids.json`) mapping `lat,lng` → Mapillary `imageId`. Prefer baked ids at resolve time; enrich/bake scripts grow coverage offline.

## Alternatives considered

### Alternative A: Live-only resolve every start
- Pros: Always fresh coverage
- Cons: Latency, rate limits, failed starts

### Alternative B: Ship only fully pre-validated image ids (no lat pool)
- Pros: Fastest start
- Cons: Harder geographic spread; stale ids

### Alternative C: Third-party location dataset with imagery bundled
- Pros: Offline
- Cons: Rights/size; not Mapillary-native

## Tradeoffs

Bake coverage is incomplete; some rounds still hit live API. Enrich depends on Mapillary availability. Pool curation is manual/scripted work.

## Reason

1. Most starts can skip live search when bake hits.
2. Geographic spread algorithms still work on lat/lng pools.
3. Scripts (`bake:mapillary`, `enrich:mapillary`) are operable offline from the game path.

## Consequences

- Prefer enrich when Mapillary recovers; multi-token rotation supported but does not fix API hangs.
- Daily/Ranked still use the same pool + seed/random pickers.
