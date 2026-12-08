# ADR-003: Mapillary + Leaflet instead of Google Maps/Street View

## Status

Accepted

## Date

2026-07-01

## Context

Street-level imagery and a guess map are core. Google Street View / Maps APIs are expensive and restrictive for a multiplayer hobby product.

## Decision

Use **Mapillary** for panoramas (MapillaryJS) and **Leaflet** with Esri/OSM-style tiles for the guess/reveal maps.

## Alternatives considered

### Alternative A: Google Street View + Maps JavaScript API
- Pros: Coverage quality; familiar UX
- Cons: Cost, billing risk, ToS, key restrictions

### Alternative B: Mapbox / proprietary tiles + custom imagery
- Pros: Polished maps
- Cons: Tile cost; still need street imagery source

### Alternative C: Static photos only (no panorama)
- Pros: Simple
- Cons: Weaker product fantasy vs GeoGuessr-like play

## Tradeoffs

Mapillary coverage and quality vary; we mitigate with a curated world pool and baked image ids. Attribution/UI chrome must be stripped carefully so it does not leak place names.

## Reason

1. Free/low-cost developer access for imagery.
2. Works with our bake/enrich offline-ish pipeline.
3. Leaflet keeps guess maps lightweight.

## Consequences

- `MAPILLARY_ACCESS_TOKEN` required in env / Amplify secrets.
- Cold start may still live-query Mapillary for unbaked coords.
- Spoiler locations (road seals) need denylisting (ADR-011).
