#!/usr/bin/env node
/**
 * Build packages/shared/src/world-coords.json from curated urban coordinates.
 * Run: node packages/shared/scripts/build-world-coords.mjs
 */
import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CITIES_BY_REGION } from "./world-cities-data.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, "../src/world-coords.json");
const PRESETS = join(__dirname, "../src/presets.ts");

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function coordKey(lat, lng) {
  return `${round4(lat).toFixed(4)},${round4(lng).toFixed(4)}`;
}

function addCoord(seen, out, lat, lng) {
  const lat4 = round4(lat);
  const lng4 = round4(lng);
  if (lat4 < -90 || lat4 > 90 || lng4 < -180 || lng4 > 180) return false;
  const key = coordKey(lat4, lng4);
  if (seen.has(key)) return false;
  seen.add(key);
  out.push({ lat: lat4, lng: lng4 });
  return true;
}

// Pull coords embedded in presets.ts
const presetsSrc = readFileSync(PRESETS, "utf8");
const presetRe = /\{\s*lat:\s*(-?\d+(?:\.\d+)?),\s*lng:\s*(-?\d+(?:\.\d+)?)\s*\}/g;
const seen = new Set();
const out = [];
let m;
while ((m = presetRe.exec(presetsSrc)) !== null) {
  addCoord(seen, out, parseFloat(m[1]), parseFloat(m[2]));
}

for (const region of Object.values(CITIES_BY_REGION)) {
  for (const [lat, lng] of region) {
    addCoord(seen, out, lat, lng);
  }
}

writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(`Wrote ${out.length} coords (${seen.size} unique) -> ${OUT}`);
