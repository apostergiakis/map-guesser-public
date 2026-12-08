import { useSyncExternalStore } from "react";

// A single shared clock, ticked by one interval regardless of how many
// useCountdown consumers are mounted. getSnapshot must return a value
// that's stable between store notifications -- returning `Date.now()`
// directly from getSnapshot broke that contract (every call disagreed with
// the last), which React's consistency check detected as a "tearing" store
// and answered by re-rendering it into an actual infinite loop ("Maximum
// update depth exceeded"), crashing the whole round screen. Caching the
// clock here and only advancing it from the interval callback keeps
// getSnapshot's return value stable within a render pass.
let currentNow = Date.now();
const listeners = new Set<() => void>();
let intervalId: number | null = null;

function tick() {
  currentNow = Date.now();
  listeners.forEach((listener) => listener());
}

function subscribe(callback: () => void) {
  listeners.add(callback);
  if (intervalId == null) {
    // The clock was frozen while nothing was subscribed (e.g. the lobby or
    // final screen, which mount no countdown) — resync before ticking again
    // so the first render after a gap doesn't read a stale `currentNow`.
    currentNow = Date.now();
    intervalId = window.setInterval(tick, 250);
  }
  return () => {
    listeners.delete(callback);
    if (listeners.size === 0 && intervalId != null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  };
}

function getSnapshot() {
  return currentNow;
}

/** Seconds remaining until `endsAt`, or null when no timer. */
export function useCountdown(endsAt: number | null): number | null {
  const now = useSyncExternalStore(subscribe, getSnapshot);

  if (!endsAt) return null;
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}
