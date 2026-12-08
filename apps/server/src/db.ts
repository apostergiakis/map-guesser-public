import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import type { RoomSnapshot } from "./rooms.js";

export type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  nickname: string;
  created_at: number;
};

export type MatchResultRow = {
  id: string;
  user_id: string;
  room_code: string;
  preset: string;
  movement: string;
  total_score: number;
  placed: number;
  player_count: number;
  total_rounds: number | null;
  played_at: number;
  rounds_json: string | null;
  daily: number | null;
  day_key: string | null;
};

export type PublicUser = {
  id: string;
  email: string;
  nickname: string;
};

export type ImageryReportRow = {
  id: string;
  image_id: string;
  reason: string;
  lat: number | null;
  lng: number | null;
  room_code: string | null;
  player_id: string | null;
  created_at: number;
};

export type RoomDb = {
  saveRoom: (snap: RoomSnapshot) => void;
  deleteRoom: (code: string) => void;
  loadAll: () => RoomSnapshot[];
  getRecentImageIds: (limit?: number) => Set<string>;
  rememberImageIds: (ids: string[]) => void;
  recentImageCount: () => number;
  createUser: (opts: {
    email: string;
    passwordHash: string;
    nickname: string;
  }) => UserRow;
  findUserByEmail: (email: string) => UserRow | null;
  findUserById: (id: string) => UserRow | null;
  createSession: (userId: string) => string;
  getUserBySession: (token: string) => UserRow | null;
  deleteSession: (token: string) => void;
  recordMatch: (opts: {
    userId: string;
    roomCode: string;
    preset: string;
    movement: string;
    totalScore: number;
    placed: number;
    playerCount: number;
    totalRounds: number;
    roundsJson?: string | null;
    daily?: boolean;
    dayKey?: string | null;
  }) => void;
  listMatchHistory: (userId: string, limit?: number) => MatchResultRow[];
  recordImageryReport: (opts: {
    imageId: string;
    reason: string;
    lat?: number | null;
    lng?: number | null;
    roomCode?: string | null;
    playerId?: string | null;
  }) => ImageryReportRow;
  listImageryReports: (limit?: number) => ImageryReportRow[];
  listUsers: () => UserRow[];
  updateUser: (
    id: string,
    patch: { email?: string; nickname?: string; passwordHash?: string },
  ) => UserRow | null;
  deleteUser: (id: string) => boolean;
  listRoomCodes: () => Array<{ code: string; updated_at: number }>;
  close: () => void;
};

const RECENT_IMAGE_LIMIT = 200;
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

export function openRoomDb(dataDir = process.env.DATA_DIR || "./data"): RoomDb {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "map-guesser.sqlite");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY,
      json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recent_images (
      image_id TEXT PRIMARY KEY,
      played_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      nickname TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS match_results (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      room_code TEXT NOT NULL,
      preset TEXT NOT NULL,
      movement TEXT NOT NULL,
      total_score INTEGER NOT NULL,
      placed INTEGER NOT NULL,
      player_count INTEGER NOT NULL,
      played_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_match_user_played
      ON match_results(user_id, played_at DESC);
  `);
  try {
    db.exec(`ALTER TABLE match_results ADD COLUMN total_rounds INTEGER`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE match_results ADD COLUMN rounds_json TEXT`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE match_results ADD COLUMN daily INTEGER`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE match_results ADD COLUMN day_key TEXT`);
  } catch {
    // column already exists
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS imagery_reports (
      id TEXT PRIMARY KEY,
      image_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      lat REAL,
      lng REAL,
      room_code TEXT,
      player_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_imagery_reports_created
      ON imagery_reports(created_at DESC);
  `);

  const upsert = db.prepare(
    `INSERT INTO rooms (code, json, updated_at) VALUES (@code, @json, @updated_at)
     ON CONFLICT(code) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
  );
  const del = db.prepare(`DELETE FROM rooms WHERE code = ?`);
  const all = db.prepare(`SELECT json FROM rooms`);

  const insertRecent = db.prepare(
    `INSERT INTO recent_images (image_id, played_at) VALUES (?, ?)
     ON CONFLICT(image_id) DO UPDATE SET played_at = excluded.played_at`,
  );
  const listRecent = db.prepare(
    `SELECT image_id FROM recent_images ORDER BY played_at DESC LIMIT ?`,
  );
  const trimRecent = db.prepare(`
    DELETE FROM recent_images WHERE image_id NOT IN (
      SELECT image_id FROM recent_images ORDER BY played_at DESC LIMIT ?
    )
  `);
  const countRecent = db.prepare(`SELECT COUNT(*) AS n FROM recent_images`);
  const insertReport = db.prepare(
    `INSERT INTO imagery_reports
      (id, image_id, reason, lat, lng, room_code, player_id, created_at)
     VALUES (@id, @image_id, @reason, @lat, @lng, @room_code, @player_id, @created_at)`,
  );
  const listReports = db.prepare(
    `SELECT * FROM imagery_reports ORDER BY created_at DESC LIMIT ?`,
  );

  const insertUser = db.prepare(
    `INSERT INTO users (id, email, password_hash, nickname, created_at)
     VALUES (@id, @email, @password_hash, @nickname, @created_at)`,
  );
  const userByEmail = db.prepare(`SELECT * FROM users WHERE email = ?`);
  const userById = db.prepare(`SELECT * FROM users WHERE id = ?`);
  const insertSession = db.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`,
  );
  const sessionUser = db.prepare(`
    SELECT u.* FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?
  `);
  const deleteSession = db.prepare(`DELETE FROM sessions WHERE token = ?`);
  const insertMatch = db.prepare(`
    INSERT INTO match_results
      (id, user_id, room_code, preset, movement, total_score, placed, player_count, total_rounds, rounds_json, daily, day_key, played_at)
    VALUES
      (@id, @user_id, @room_code, @preset, @movement, @total_score, @placed, @player_count, @total_rounds, @rounds_json, @daily, @day_key, @played_at)
  `);
  const listMatches = db.prepare(`
    SELECT * FROM match_results WHERE user_id = ? ORDER BY played_at DESC LIMIT ?
  `);

  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  return {
    saveRoom(snap) {
      const code = snap.code;
      const existing = pending.get(code);
      if (existing) clearTimeout(existing);
      pending.set(
        code,
        setTimeout(() => {
          pending.delete(code);
          upsert.run({
            code,
            json: JSON.stringify(snap),
            updated_at: Date.now(),
          });
        }, 250),
      );
    },
    deleteRoom(code) {
      const existing = pending.get(code);
      if (existing) clearTimeout(existing);
      pending.delete(code);
      del.run(code);
    },
    loadAll() {
      const rows = all.all() as Array<{ json: string }>;
      const out: RoomSnapshot[] = [];
      for (const row of rows) {
        try {
          out.push(JSON.parse(row.json) as RoomSnapshot);
        } catch {
          /* skip corrupt */
        }
      }
      return out;
    },
    getRecentImageIds(limit = RECENT_IMAGE_LIMIT) {
      const rows = listRecent.all(limit) as Array<{ image_id: string }>;
      return new Set(rows.map((r) => r.image_id));
    },
    rememberImageIds(ids) {
      const now = Date.now();
      const tx = db.transaction((list: string[]) => {
        for (const id of list) {
          if (!id) continue;
          insertRecent.run(id, now);
        }
        trimRecent.run(RECENT_IMAGE_LIMIT);
      });
      tx(ids);
    },
    recentImageCount() {
      const row = countRecent.get() as { n: number };
      return Number(row?.n ?? 0);
    },
    recordImageryReport(opts) {
      const row: ImageryReportRow = {
        id: crypto.randomUUID(),
        image_id: opts.imageId,
        reason: opts.reason,
        lat: opts.lat ?? null,
        lng: opts.lng ?? null,
        room_code: opts.roomCode ?? null,
        player_id: opts.playerId ?? null,
        created_at: Date.now(),
      };
      insertReport.run({
        id: row.id,
        image_id: row.image_id,
        reason: row.reason,
        lat: row.lat,
        lng: row.lng,
        room_code: row.room_code,
        player_id: row.player_id,
        created_at: row.created_at,
      });
      return row;
    },
    listImageryReports(limit = 50) {
      return listReports.all(limit) as ImageryReportRow[];
    },
    createUser({ email, passwordHash, nickname }) {
      const row: UserRow = {
        id: crypto.randomUUID(),
        email: email.toLowerCase().trim(),
        password_hash: passwordHash,
        nickname: nickname.trim().slice(0, 20) || "Player",
        created_at: Date.now(),
      };
      insertUser.run({
        id: row.id,
        email: row.email,
        password_hash: row.password_hash,
        nickname: row.nickname,
        created_at: row.created_at,
      });
      return row;
    },
    findUserByEmail(email) {
      return (userByEmail.get(email.toLowerCase().trim()) as UserRow | undefined) ?? null;
    },
    findUserById(id) {
      return (userById.get(id) as UserRow | undefined) ?? null;
    },
    createSession(userId) {
      const token = crypto.randomBytes(32).toString("hex");
      insertSession.run(token, userId, Date.now() + SESSION_TTL_MS);
      return token;
    },
    getUserBySession(token) {
      if (!token) return null;
      return (
        (sessionUser.get(token, Date.now()) as UserRow | undefined) ?? null
      );
    },
    deleteSession(token) {
      deleteSession.run(token);
    },
    recordMatch(opts) {
      insertMatch.run({
        id: crypto.randomUUID(),
        user_id: opts.userId,
        room_code: opts.roomCode,
        preset: opts.preset,
        movement: opts.movement,
        total_score: opts.totalScore,
        placed: opts.placed,
        player_count: opts.playerCount,
        total_rounds: opts.totalRounds,
        rounds_json: opts.roundsJson ?? null,
        daily: opts.daily ? 1 : 0,
        day_key: opts.dayKey ?? null,
        played_at: Date.now(),
      });
    },
    listMatchHistory(userId, limit = 20) {
      return listMatches.all(userId, limit) as MatchResultRow[];
    },
    listUsers() {
      return db.prepare(`SELECT * FROM users ORDER BY created_at DESC`).all() as UserRow[];
    },
    updateUser(id, patch) {
      const existing = userById.get(id) as UserRow | undefined;
      if (!existing) return null;
      const email = patch.email?.toLowerCase().trim() ?? existing.email;
      const nickname =
        patch.nickname?.trim().slice(0, 20) || existing.nickname;
      const password_hash = patch.passwordHash ?? existing.password_hash;
      db.prepare(
        `UPDATE users SET email = ?, nickname = ?, password_hash = ? WHERE id = ?`,
      ).run(email, nickname, password_hash, id);
      return userById.get(id) as UserRow;
    },
    deleteUser(id) {
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
      db.prepare(`DELETE FROM match_results WHERE user_id = ?`).run(id);
      const info = db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
      return info.changes > 0;
    },
    listRoomCodes() {
      return db
        .prepare(`SELECT code, updated_at FROM rooms ORDER BY updated_at DESC`)
        .all() as Array<{ code: string; updated_at: number }>;
    },
    close() {
      for (const t of pending.values()) clearTimeout(t);
      pending.clear();
      db.close();
    },
  };
}

export function toPublicUser(user: UserRow): PublicUser {
  return { id: user.id, email: user.email, nickname: user.nickname };
}
