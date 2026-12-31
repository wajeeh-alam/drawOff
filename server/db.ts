import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL || "file:local.db";
const token = process.env.TURSO_AUTH_TOKEN;


export const db = createClient({ url, ...(token ? { authToken: token } : {}) });

export async function initDb() {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS stats (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      visits INTEGER NOT NULL DEFAULT 0,
      total_playtime_seconds INTEGER NOT NULL DEFAULT 0
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ratings (
      player_key TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      rating INTEGER NOT NULL,
      games INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )
  `);
  await db.execute(`CREATE INDEX IF NOT EXISTS ratings_by_rating ON ratings (rating DESC)`);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS rated_matches (
      match_id TEXT PRIMARY KEY,
      left_key TEXT NOT NULL,
      right_key TEXT NOT NULL,
      outcome TEXT NOT NULL,
      left_before INTEGER NOT NULL,
      left_after INTEGER NOT NULL,
      right_before INTEGER NOT NULL,
      right_after INTEGER NOT NULL,
      played_at INTEGER NOT NULL
    )
  `);

  // Acquisition: see channels.ts. `visitor` is the same hash as `player_key`.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS visitors (
      visitor TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      campaign TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL
    )
  `);
  await db.execute(`CREATE TABLE IF NOT EXISTS visits (visitor TEXT NOT NULL, at INTEGER NOT NULL)`);
  await db.execute(`CREATE INDEX IF NOT EXISTS visits_by_visitor ON visits (visitor, at)`);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS plays (
      round_id TEXT NOT NULL,
      visitor TEXT NOT NULL,
      role TEXT NOT NULL,
      played_at INTEGER NOT NULL,
      PRIMARY KEY (round_id, visitor)
    )
  `);
  await db.execute(`CREATE INDEX IF NOT EXISTS plays_by_visitor ON plays (visitor, played_at)`);

  await db.execute(
    `INSERT OR IGNORE INTO stats (id, visits, total_playtime_seconds) VALUES (1, 0, 0)`
  );
}