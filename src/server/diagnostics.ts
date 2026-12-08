import type Database from 'better-sqlite3';

export const workerMaxAge = 120_000;
export const diagnosticsWindow = 86_400_000;
type TimestampKey = 'worker_last_seen' | 'worker_last_scan' | 'last_successful_push';

export function readTimestamp(db: Database.Database, key: TimestampKey) {
  const stored = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(key);
  return typeof stored === 'string' && /^\d+$/u.test(stored) && Number.isSafeInteger(Number(stored)) ? Number(stored) : null;
}

export function setTimestamp(db: Database.Database, key: TimestampKey, now: number) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(now));
}

export function workerAlive(lastSeen: string | null, now: number) {
  const age = lastSeen === null ? Infinity : now - Date.parse(lastSeen);
  return age >= 0 && age < workerMaxAge;
}

export function pushDiagnostics(db: Database.Database, now: number) {
  const iso = (key: TimestampKey) => {
    const value = readTimestamp(db, key);
    if (value === null) return null;
    const stamp = new Date(value);
    return Number.isNaN(stamp.getTime()) ? null : stamp.toISOString();
  };
  return {
    workerLastSeen: iso('worker_last_seen'),
    lastSuccessfulPush: iso('last_successful_push'),
    pendingJobs: db.prepare("SELECT count(*) FROM jobs WHERE state='pending'").pluck().get() as number,
    failedJobs24h: db.prepare('SELECT count(*) FROM push_failures WHERE failed_at > ? AND failed_at <= ?').pluck().get(now - diagnosticsWindow, now) as number,
    missedJobs24h: db.prepare('SELECT count(*) FROM push_misses WHERE missed_at > ? AND missed_at <= ?').pluck().get(now - diagnosticsWindow, now) as number,
    activeSubscriptions: db.prepare('SELECT count(*) FROM subscriptions').pluck().get() as number,
  };
}
