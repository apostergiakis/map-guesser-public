# ADR-011: Spoiler coordinate denylist over image OCR

## Status

Accepted

## Date

2026-07-31

## Context

Some street photos contain literal place names (e.g. Salt Lake City seal painted on asphalt). That is imagery content, not Mapillary UI. OCR or blurring every frame is expensive and brittle.

## Decision

Maintain a **spoiler denylist** of `locationKey` coords filtered from all difficulty pools (`SPOILER_LOCATION_KEYS`). Add keys when new giveaways are found.

## Alternatives considered

### Alternative A: On-device / server OCR to reject text-heavy images
- Pros: Automatic
- Cons: Cost, latency, false positives, privacy/ops complexity

### Alternative B: Blur center of every panorama
- Pros: Hides some murals
- Cons: Ruins gameplay; still fails for peripheral text

### Alternative C: Ignore and treat as fair clues
- Pros: Zero work
- Cons: Breaks “guess from vibe” fairness for obvious seals

## Tradeoffs

Manual curation; denylist only catches known spots. Players may still see shop signs and language cues (intended GeoGuessr-like play).

## Reason

1. Fixes the concrete SLC giveaway immediately.
2. Zero runtime cost on the hot path.
3. Aligns with bake-pool curation workflows.

## Consequences

- Document how to add keys in gameplay docs.
- Mid-game already-dealt spoilers are not retroactively removed.
