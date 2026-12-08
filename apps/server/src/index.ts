import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { Server } from "socket.io";
import dotenv from "dotenv";
import { registerAdminRoutes } from "./admin.js";
import { registerAuthRoutes } from "./auth.js";
import { resolveCorsOrigins } from "./cors.js";
import { openRoomDb } from "./db.js";
import { createTokenRotator, loadMapillaryTokens } from "./mapillary.js";
import { registerSockets } from "./sockets.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

const PORT = Number(process.env.PORT ?? 3001);
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN ?? "";
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, "../../../data");

// Accepts MAPILLARY_ACCESS_TOKENS (comma-separated) and/or MAPILLARY_ACCESS_TOKEN
// (+ _2.._12) — same contract as scripts/enrich-world-coords.mjs. Rotating across
// every configured token spreads Graph API traffic instead of hammering one key.
const MAPILLARY_TOKENS = loadMapillaryTokens();
const HAS_MAPILLARY = MAPILLARY_TOKENS.length > 0;
const nextMapillaryToken = createTokenRotator(MAPILLARY_TOKENS);

const corsOrigin = resolveCorsOrigins(
  CLIENT_ORIGIN,
  process.env.NODE_ENV === "production",
);

const app = express();
app.disable("x-powered-by");

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  }),
);
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/config", (_req, res) => {
  res.json({
    hasMapillary: HAS_MAPILLARY,
  });
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: corsOrigin, credentials: true },
});

const db = openRoomDb(DATA_DIR);
const manager = registerSockets(io, nextMapillaryToken, db);
registerAuthRoutes(app, db, manager);
registerAdminRoutes(app, db, manager);

const REPORT_REASONS = new Set([
  "spoiler",
  "blurry",
  "night",
  "broken",
  "other",
]);

app.post("/api/imagery-reports", (req, res) => {
  const imageId = String(req.body?.imageId ?? "").trim();
  const reason = String(req.body?.reason ?? "").trim();
  if (!imageId || !REPORT_REASONS.has(reason)) {
    res.status(400).json({ error: "imageId and valid reason required" });
    return;
  }
  const latRaw = req.body?.lat;
  const lngRaw = req.body?.lng;
  const lat =
    latRaw == null || latRaw === ""
      ? null
      : Number(latRaw);
  const lng =
    lngRaw == null || lngRaw === ""
      ? null
      : Number(lngRaw);
  if (
    (lat != null && !Number.isFinite(lat)) ||
    (lng != null && !Number.isFinite(lng))
  ) {
    res.status(400).json({ error: "Invalid lat/lng" });
    return;
  }
  const row = db.recordImageryReport({
    imageId,
    reason,
    lat,
    lng,
    roomCode: req.body?.roomCode
      ? String(req.body.roomCode).trim().toUpperCase()
      : null,
    playerId: req.body?.playerId ? String(req.body.playerId).trim() : null,
  });
  res.status(201).json({
    ok: true,
    report: {
      id: row.id,
      imageId: row.image_id,
      reason: row.reason,
      lat: row.lat,
      lng: row.lng,
      roomCode: row.room_code,
      playerId: row.player_id,
      createdAt: row.created_at,
    },
  });
});

app.get("/api/imagery-reports", (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
  const rows = db.listImageryReports(limit);
  res.json({
    reports: rows.map((row) => ({
      id: row.id,
      imageId: row.image_id,
      reason: row.reason,
      lat: row.lat,
      lng: row.lng,
      roomCode: row.room_code,
      playerId: row.player_id,
      createdAt: row.created_at,
    })),
  });
});

app.get("/api/pool-health", (_req, res) => {
  res.json({
    recentImageCount: db.recentImageCount(),
    reportCount: db.listImageryReports(1_000).length,
  });
});

app.get("/api/mapillary/viewer-token", (req, res) => {
  if (!HAS_MAPILLARY) {
    res.status(503).json({ error: "Mapillary not configured" });
    return;
  }
  const playerId = String(req.header("x-player-id") ?? "");
  const roomCode = String(req.header("x-room-code") ?? "");
  if (!playerId || !roomCode) {
    res.status(400).json({ error: "Missing x-player-id or x-room-code" });
    return;
  }
  if (!manager.hasPlayerInRoom(roomCode, playerId)) {
    res.status(403).json({ error: "Not a member of this room" });
    return;
  }
  // Each new viewer session picks up the next token in rotation; the client
  // keeps using it for the lifetime of that MapillaryJS viewer.
  res.json({ accessToken: nextMapillaryToken() });
});

const webDist = path.resolve(__dirname, "../../web/dist");
app.use(express.static(webDist));
app.get(/^(?!\/api)(?!\/socket\.io).*/, (req, res, next) => {
  if (req.method !== "GET") return next();
  res.sendFile(path.join(webDist, "index.html"), (err) => {
    if (err) next();
  });
});

httpServer.listen(PORT, () => {
  console.log(`Map Guesser server listening on :${PORT}`);
  console.log(`SQLite data dir: ${DATA_DIR}`);
  if (HAS_MAPILLARY) {
    console.log(
      `Mapillary: ${MAPILLARY_TOKENS.length} token(s) configured, rotating`,
    );
  } else {
    console.warn(
      "Warning: no Mapillary token set (MAPILLARY_ACCESS_TOKEN or MAPILLARY_ACCESS_TOKENS) — street imagery will be unavailable (free token: https://www.mapillary.com/dashboard/developers)",
    );
  }
});
