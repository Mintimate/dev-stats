// Container-only implementation of the JSON Blob operations used by the Agents.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PUBLIC_ANALYSIS_RATE_LIMIT_PREFIX, REFRESH_LEASE_PREFIX } from '../agents/_cache';
import { EVIDENCE_CACHE_PREFIX } from '../agents/chat/_evidence-cache';

function openDatabase() {
  const dir = process.env.DEV_STATS_DATA_DIR || '/app/data';
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'dev-stats.sqlite'), { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS blobs (
      store TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      discard_at INTEGER,
      PRIMARY KEY (store, key)
    );
    CREATE INDEX IF NOT EXISTS expiry ON blobs(discard_at) WHERE discard_at IS NOT NULL;
  `);
  const purge = db.prepare('DELETE FROM blobs WHERE discard_at <= ?');
  purge.run(Date.now());
  return {
    db,
    purge,
    nextPurge: Date.now() + 60_000,
    read: db.prepare(`SELECT value FROM blobs WHERE store = ? AND key = ?
                      AND (discard_at IS NULL OR discard_at > ?)`),
    list: db.prepare(`SELECT key FROM blobs WHERE store = ? AND substr(key, 1, length(?)) = ?
                      AND (discard_at IS NULL OR discard_at > ?) ORDER BY key`),
    remove: db.prepare('DELETE FROM blobs WHERE store = ? AND key = ?'),
    // A single statement must elect the winner even when two clients observe a missing lease.
    write: db.prepare(`INSERT INTO blobs(store, key, value, discard_at) VALUES (?, ?, ?, ?)
                       ON CONFLICT(store, key) DO UPDATE
                       SET value = excluded.value, discard_at = excluded.discard_at
                       WHERE ? = 0 OR blobs.discard_at <= ?`),
  };
}

let database: ReturnType<typeof openDatabase> | undefined;

export function closeDatabase() {
  database?.db.close();
  database = undefined;
}

// Analysis and ranking expiry controls freshness only. Their stale snapshots
// and leaderboard tombstones must remain available for public profiles.
function discardAt(key: string, value: unknown): number | null {
  if (!key.startsWith(REFRESH_LEASE_PREFIX) && !key.startsWith(PUBLIC_ANALYSIS_RATE_LIMIT_PREFIX)
      && !key.startsWith(`${EVIDENCE_CACHE_PREFIX}/`)) return null;
  if (!value || typeof value !== 'object' || !('expiresAt' in value)) return null;
  return typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt) ? value.expiresAt : null;
}

type ReadOptions = { consistency?: 'strong' | 'eventual' };

export function getStore(name: string) {
  const sql = database ??= openDatabase();
  return {
    async get(key: string, options: ReadOptions & { type?: 'text' | 'json' } = {}) {
      const row = sql.read.get(name, key, Date.now());
      if (!row) return null;
      const text = String(row.value);
      return options.type === 'json' ? JSON.parse(text) : text;
    },
    async list({ prefix = '' }: ReadOptions & { prefix?: string } = {}) {
      const rows = sql.list.all(name, prefix, prefix, Date.now());
      return { blobs: rows.map(row => ({ key: String(row.key) })) };
    },
    async setJSON(key: string, value: unknown, options: { onlyIfNew?: boolean; cacheControl?: string } = {}) {
      const now = Date.now();
      if (now >= sql.nextPurge) {
        sql.purge.run(now);
        sql.nextPurge = now + 60_000;
      }
      const result = sql.write.run(name, key, JSON.stringify(value), discardAt(key, value), options.onlyIfNew ? 1 : 0, now);
      if (!result.changes) throw new Error('Precondition failed: blob already exists');
    },
    async delete(key: string) {
      sql.remove.run(name, key);
    },
  };
}
