import type { Express, Request, Response } from "express";
import bcrypt from "bcryptjs";
import type { RoomDb } from "./db.js";
import { toPublicUser } from "./db.js";
import type { RoomManager } from "./rooms.js";

function requireAdmin(req: Request, res: Response): boolean {
  const expected = process.env.ADMIN_TOKEN?.trim();
  if (!expected) {
    res.status(503).json({ error: "ADMIN_TOKEN not configured on server" });
    return false;
  }
  const got =
    String(req.header("x-admin-token") ?? "") ||
    String(req.query.token ?? "");
  if (got !== expected) {
    res.status(401).json({ error: "Invalid admin token" });
    return false;
  }
  return true;
}

export function registerAdminRoutes(
  app: Express,
  db: RoomDb,
  manager: RoomManager,
): void {
  app.get("/api/admin/users", (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json({
      users: db.listUsers().map((u) => ({
        ...toPublicUser(u),
        createdAt: u.created_at,
      })),
    });
  });

  app.post("/api/admin/users", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const nickname = String(req.body?.nickname ?? "").trim().slice(0, 20);
      const password = String(req.body?.password ?? "");
      if (!email || !nickname || password.length < 8) {
        res.status(400).json({ error: "email, nickname, password (8+) required" });
        return;
      }
      if (db.findUserByEmail(email)) {
        res.status(409).json({ error: "Email already exists" });
        return;
      }
      const user = db.createUser({
        email,
        nickname,
        passwordHash: await bcrypt.hash(password, 10),
      });
      res.json({ user: toPublicUser(user) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Create failed",
      });
    }
  });

  app.patch("/api/admin/users/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const patch: { email?: string; nickname?: string; passwordHash?: string } =
      {};
    if (req.body?.email) patch.email = String(req.body.email);
    if (req.body?.nickname) patch.nickname = String(req.body.nickname);
    if (req.body?.password) {
      patch.passwordHash = await bcrypt.hash(String(req.body.password), 10);
    }
    const user = db.updateUser(req.params.id, patch);
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ user: toPublicUser(user) });
  });

  app.delete("/api/admin/users/:id", (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!db.deleteUser(req.params.id)) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ ok: true });
  });

  app.get("/api/admin/rooms", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const persisted = db.listRoomCodes();
    const live = manager
      ? // expose live codes via iterating — RoomManager has no list; use persisted + note
        persisted
      : persisted;
    res.json({
      rooms: live.map((r) => ({
        code: r.code,
        updatedAt: r.updated_at,
        live: Boolean(manager.getRoom(r.code)),
      })),
    });
  });

  app.delete("/api/admin/rooms/:code", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const code = req.params.code.toUpperCase();
    manager.forceDeleteRoom(code);
    db.deleteRoom(code);
    res.json({ ok: true });
  });

  app.get("/api/admin/matches", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const users = db.listUsers();
    const matches = users.flatMap((u) =>
      db.listMatchHistory(u.id, 50).map((m) => ({
        id: m.id,
        userId: u.id,
        email: u.email,
        nickname: u.nickname,
        roomCode: m.room_code,
        preset: m.preset,
        movement: m.movement,
        totalScore: m.total_score,
        placed: m.placed,
        playerCount: m.player_count,
        playedAt: m.played_at,
      })),
    );
    matches.sort((a, b) => b.playedAt - a.playedAt);
    res.json({ matches: matches.slice(0, 100) });
  });
}
