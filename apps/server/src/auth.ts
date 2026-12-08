import type { Express, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { matchRoundsForPlayer } from "@map-guesser/shared";
import type { RoomDb, PublicUser } from "./db.js";
import { toPublicUser } from "./db.js";
import type { RoomManager } from "./rooms.js";

const COOKIE = "map_guesser_session";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function setSessionCookie(res: Response, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`,
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  );
}

export function registerAuthRoutes(
  app: Express,
  db: RoomDb,
  manager: RoomManager,
): void {
  const requireUser = (req: Request, res: Response): PublicUser | null => {
    const token = readCookie(req, COOKIE);
    const user = token ? db.getUserBySession(token) : null;
    if (!user) {
      res.status(401).json({ error: "Not logged in" });
      return null;
    }
    return toPublicUser(user);
  };

  app.post("/api/auth/register", async (req, res) => {
    try {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const password = String(req.body?.password ?? "");
      const nickname = String(req.body?.nickname ?? "").trim().slice(0, 20);
      if (!EMAIL_RE.test(email)) {
        res.status(400).json({ error: "Valid email required" });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: "Password must be at least 8 characters" });
        return;
      }
      if (!nickname) {
        res.status(400).json({ error: "Nickname required" });
        return;
      }
      if (db.findUserByEmail(email)) {
        res.status(409).json({ error: "Email already registered" });
        return;
      }
      const passwordHash = await bcrypt.hash(password, 10);
      const user = db.createUser({ email, passwordHash, nickname });
      const token = db.createSession(user.id);
      setSessionCookie(res, token);
      res.json({ user: toPublicUser(user) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Register failed",
      });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const password = String(req.body?.password ?? "");
      const user = db.findUserByEmail(email);
      if (!user || !(await bcrypt.compare(password, user.password_hash))) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }
      const token = db.createSession(user.id);
      setSessionCookie(res, token);
      res.json({ user: toPublicUser(user) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Login failed",
      });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) db.deleteSession(token);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get("/api/auth/me", (req, res) => {
    const token = readCookie(req, COOKIE);
    const user = token ? db.getUserBySession(token) : null;
    res.json({ user: user ? toPublicUser(user) : null });
  });

  app.get("/api/me/history", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const rows = db.listMatchHistory(user.id, 20).map((r) => {
      let rounds = null;
      if (r.rounds_json) {
        try {
          rounds = JSON.parse(r.rounds_json);
        } catch {
          rounds = null;
        }
      }
      return {
        id: r.id,
        roomCode: r.room_code,
        preset: r.preset,
        movement: r.movement,
        totalScore: r.total_score,
        placed: r.placed,
        playerCount: r.player_count,
        totalRounds: r.total_rounds ?? null,
        playedAt: r.played_at,
        daily: Boolean(r.daily),
        dayKey: r.day_key ?? null,
        rounds,
      };
    });
    res.json({ matches: rows });
  });

  app.post("/api/me/record-match", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const code = String(req.body?.code ?? "").trim().toUpperCase();
    const room = manager.getRoom(code);
    if (!room || room.phase !== "final") {
      res.status(400).json({ error: "No finished game for that room" });
      return;
    }
    const player = room.players.get(user.id);
    if (!player) {
      res.status(403).json({ error: "You were not in that game" });
      return;
    }
    const ranked = [...room.players.values()].sort(
      (a, b) => b.totalScore - a.totalScore,
    );
    const placed = ranked.findIndex((p) => p.id === user.id) + 1;
    const rounds = matchRoundsForPlayer(room.roundHistory, user.id);
    db.recordMatch({
      userId: user.id,
      roomCode: room.code,
      preset: room.settings.mapPreset,
      movement: room.settings.movement ?? "classic",
      totalScore: player.totalScore,
      placed,
      playerCount: ranked.length,
      totalRounds: room.settings.totalRounds,
      roundsJson: rounds.length > 0 ? JSON.stringify(rounds) : null,
      daily: Boolean(room.daily),
      dayKey: room.daily ? room.dayKey ?? null : null,
    });
    res.json({ ok: true, placed, totalScore: player.totalScore });
  });
}
