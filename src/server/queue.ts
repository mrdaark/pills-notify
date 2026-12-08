import type { PushSubscription } from 'web-push';
import { localDate, plusDays } from '../schedule.js';
import { setTimestamp } from './diagnostics.js';
import { Store, type Event } from './store.js';

const WINDOW = 10 * 60_000;
type Payload = { tag: string; date: string; test?: true };
export type Sender = (subscription: PushSubscription, payload: Payload, ttl: number) => Promise<unknown>;
export type DeliveryNotice = { reason: 'expired' | 'removed' | 'failed' | 'retry'; code: number };
type Report = (info: DeliveryNotice) => void;
type Job = { endpoint: string; day: string; at: number; state: string; attempts: number; next_at: number };

function status(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return 0;
  const code = error.statusCode;
  return typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599 ? code : 0;
}

export function isGone(error: unknown) {
  return [404, 410].includes(status(error));
}

function retryAfter(error: unknown, now: number): number {
  if (typeof error !== 'object' || !error || !('headers' in error)) return now;
  const headers = error.headers;
  if (!headers || typeof headers !== 'object') return now;
  const raw = Object.entries(headers).find(([name]) => name.toLowerCase() === 'retry-after')?.[1];
  if (typeof raw !== 'string') return now;
  const value = raw.trim();
  if (/^\d+$/u.test(value)) return now + Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? now : date;
}

const eligible = (e: Event) => e.mark === null && e.eligibleFrom <= e.at;
export async function pump(db: Store, now: number, send: Sender, clock: () => number = () => now, report: Report = () => {}, progress: () => void = () => {}) {
  const today = localDate(now, db.zone);
  const yesterday = plusDays(today, -1);
  const endpoints = db.raw.prepare('SELECT endpoint, created FROM subscriptions').all() as { endpoint: string; created: number }[];
  const hasDelivery = db.raw.prepare('SELECT 1 FROM deliveries WHERE endpoint=? AND event_id=?');
  const setState = db.raw.prepare('UPDATE jobs SET state=? WHERE endpoint=? AND day=? AND at=?');
  const insertFailure = db.raw.prepare('INSERT INTO push_failures (failed_at) VALUES (?)');
  const dueForJob = (job: Job, events: Event[]) => events.filter(e =>
    e.at === job.at && eligible(e) && !hasDelivery.get(job.endpoint, e.id),
  );
  const plan = endpoints.length ? [...db.day(yesterday), ...db.day(today)] : [];
  const expiredCount = db.raw.transaction(() => {
    const enqueue = db.raw.prepare(`INSERT INTO jobs(endpoint,day,at,state) VALUES (?,?,?,'pending')
      ON CONFLICT(endpoint,day,at) DO UPDATE SET state='pending',
        attempts=CASE WHEN state='done' THEN 0 ELSE attempts END,
        next_at=CASE WHEN state='done' THEN 0 ELSE next_at END
      WHERE state IN ('cancelled','done')`);
    for (const e of plan) {
      if (!eligible(e) || e.at + WINDOW <= now) continue;
      for (const sub of endpoints) {
        if (sub.created <= e.at && !hasDelivery.get(sub.endpoint, e.id)) enqueue.run(sub.endpoint, e.date, e.at);
      }
    }
    let failed = 0;
    const expired = db.raw.prepare("SELECT * FROM jobs WHERE state='pending' AND at<=? ORDER BY day").all(now - WINDOW) as Job[];
    let cachedDay = '';
    let cachedEvents: Event[] = [];
    for (const job of expired) {
      if (cachedDay !== job.day) {
        cachedDay = job.day;
        cachedEvents = db.day(job.day);
      }
      const stillDue = dueForJob(job, cachedEvents).length > 0;
      setState.run(stillDue ? 'failed' : 'cancelled', job.endpoint, job.day, job.at);
      if (stillDue) { insertFailure.run(now); failed++; }
    }
    db.raw.prepare('DELETE FROM jobs WHERE day<?').run(plusDays(today, -7));
    db.raw.prepare('DELETE FROM deliveries WHERE day<?').run(plusDays(today, -7));
    db.raw.prepare('DELETE FROM push_failures WHERE failed_at<?').run(now - 86_400_000);
    return failed;
  }).immediate();
  for (let i = 0; i < expiredCount; i++) report({ reason: 'expired', code: 0 });

  const jobs = db.raw.prepare("SELECT * FROM jobs WHERE state='pending' AND at<=? AND next_at<=? ORDER BY at").all(now, now) as Job[];
  for (const candidate of jobs) {
    const atNow = clock();
    const deadline = candidate.at + WINDOW;
    if (atNow >= deadline) continue;
    const context = db.raw.transaction(() => {
      const job = db.raw.prepare("SELECT * FROM jobs WHERE endpoint=? AND day=? AND at=? AND state='pending' AND next_at<=?")
        .get(candidate.endpoint, candidate.day, candidate.at, atNow) as Job | undefined;
      if (!job) return null;
      const sub = db.subscription(job.endpoint);
      if (!sub) return null;
      const events = dueForJob(job, db.day(job.day));
      if (!events.length) {
        setState.run('cancelled', job.endpoint, job.day, job.at);
        return null;
      }
      const next = atNow + Math.min(30_000 * 2 ** job.attempts, 180_000);
      db.raw.prepare('UPDATE jobs SET attempts=attempts+1,next_at=? WHERE endpoint=? AND day=? AND at=?')
        .run(next, job.endpoint, job.day, job.at);
      return { sub, events, job };
    }).immediate();
    if (!context) continue;
    progress();
    const { sub, events, job } = context;
    try {
      await send(sub, { tag: `intake-${job.day}-${events[0].time}`, date: job.day }, Math.floor((deadline - atNow) / 1000));
    } catch (error) {
      const code = status(error);
      const finishedAt = clock();
      let reason: DeliveryNotice['reason'];
      if (isGone(error)) {
        db.raw.transaction(() => { insertFailure.run(finishedAt); db.removeSubscription(job.endpoint); }).immediate();
        reason = 'removed';
      } else if (code >= 400 && code < 500 && code !== 408 && code !== 429) {
        db.raw.transaction(() => {
          setState.run('failed', job.endpoint, job.day, job.at);
          insertFailure.run(finishedAt);
        }).immediate();
        reason = 'failed';
      } else {
        const next = Math.min(deadline, retryAfter(error, finishedAt));
        db.raw.prepare('UPDATE jobs SET next_at=max(next_at, ?) WHERE endpoint=? AND day=? AND at=?')
          .run(next, job.endpoint, job.day, job.at);
        reason = 'retry';
      }
      report({ reason, code });
      continue;
    }
    db.raw.transaction(() => {
      setTimestamp(db.raw, 'last_successful_push', clock());
      if (!db.subscription(job.endpoint)) return;
      const insert = db.raw.prepare('INSERT OR IGNORE INTO deliveries VALUES (?,?,?)');
      for (const e of events) insert.run(job.endpoint, e.id, e.date);
      setState.run('done', job.endpoint, job.day, job.at);
    }).immediate();
  }
}
