# ADR-012: Cartography visual language with atlas blue accent

## Status

Accepted

## Date

2026-07-25

## Context

The product is a map game. Generic AI UI (purple gradients, cream+serif+terracotta, dark glow) would feel off-brand. An earlier “night signal” taste pass was reverted in favor of daylight cartography.

## Decision

Use a **daylight cartography** system: cool paper backgrounds, Fraunces + Plus Jakarta Sans, ink slate, and an **atlas blue** accent (`#2a6791` / `#1f4f72`) aligned with map chrome. Party/Ranked/Daily mode rails stay differentiated (slate / blue / amber).

## Alternatives considered

### Alternative A: Teal “trail” accent (earlier cartography)
- Pros: Distinctive
- Cons: Less map-native; user preference shifted to blue

### Alternative B: Dark neon / purple competitive UI
- Pros: “Gamey”
- Cons: Conflicts with paper-map fantasy; AI-default look

### Alternative C: Strict newspaper/brutalist zero-radius
- Pros: Strong editorial voice
- Cons: Poor fit with soft map HUD and Leaflet

## Tradeoffs

Hardcoded color leftovers can drift from CSS variables; keep accents on tokens where possible. Design archives may still show teal.

## Reason

1. Matches OSM/map tile aesthetics.
2. User direction: move off green/teal toward blue.
3. Preserves cartography wow structure without night-mode clutter.

## Consequences

- Urgency red/amber remain distinct from accent blue.
- Future UI should extend tokens in [`styles.css`](../../apps/web/src/styles.css), not invent a third palette.
