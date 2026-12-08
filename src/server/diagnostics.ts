import type Database from 'better-sqlite3';

export const workerMaxAge = 120_000;
const dayMs = 86_400_000;

export function setTimestamp(db: Database.Database, key: 'worker_last_seen' | 'last_successful_push', now: number) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(now));
}

export function workerAlive(lastSeen: string | null, now: number) {
  const age = lastSeen === null ? Infinity : now - Date.parse(lastSeen);
  return age >= 0 && age < workerMaxAge;
}

export function pushDiagnostics(db: Database.Database, now: number) {
  const read = db.prepare('SELECT value FROM settings WHERE key=?').pluck();
  const iso = (key: string) => {
    const value = read.get(key);
    if (typeof value !== 'string' || !/^\d+$/u.test(value)) return null;
    const stamp = new Date(Number(value));
    return Number.isNaN(stamp.getTime()) ? null : stamp.toISOString();
  };
  return {
    workerLastSeen: iso('worker_last_seen'),
    lastSuccessfulPush: iso('last_successful_push'),
    pendingJobs: db.prepare("SELECT count(*) FROM jobs WHERE state='pending'").pluck().get() as number,
    failedJobs24h: db.prepare('SELECT count(*) FROM push_failures WHERE failed_at > ? AND failed_at <= ?').pluck().get(now - dayMs, now) as number,
    activeSubscriptions: db.prepare('SELECT count(*) FROM subscriptions').pluck().get() as number,
  };
}
