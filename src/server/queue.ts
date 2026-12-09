import { createHash } from 'node:crypto';
import type { PushSubscription } from 'web-push';
import { localDate, plusDays } from '../schedule.js';
import { diagnosticsWindow, readTimestamp, setTimestamp } from './diagnostics.js';
import { Store, type Event } from './store.js';

const WINDOW = 10 * 60_000;
type Payload = { tag: string; date: string; test?: true; demoAction?: true; dose?: { name: string; instructions: string; time: string; injection: boolean; token?: string } };
export type Sender = (subscription: PushSubscription, payload: Payload, ttl: number) => Promise<unknown>;
export type DeliveryNotice = { reason: 'expired' | 'removed' | 'failed' | 'retry'; code: number };
type Report = (info: DeliveryNotice) => void;
type Job = { endpoint: string; day: string; at: number; state: string; attempts: number; next_at: number };
type Subscriber = { endpoint: string; created: number };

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
const dueAtDeadline = (e: Event) => e.eligibleFrom <= e.at && (e.markedAt === null || e.markedAt > e.at + WINDOW);

// Called inside the planning transaction. The high-water mark and aggregate rows
// commit together; a restart never replays or double-counts the missed deliveries.
function countUnqueuedMisses(db: Store, now: number, today: string, subscribers: Subscriber[], events: (day: string) => Event[]) {
  const previous = readTimestamp(db.raw, 'worker_last_scan') ?? readTimestamp(db.raw, 'worker_last_seen');
  if ((previous === null || previous < now) && subscribers.length) {
    const floor = now - diagnosticsWindow;
    const from = Math.max(previous ?? floor, floor);
    // Edits can withdraw queued work. If the slot is still due at its deadline
    // and that job was never requeued or counted as a failure, it was effectively absent.
    const hasJob = db.raw.prepare(`SELECT 1 FROM jobs WHERE endpoint=? AND day=? AND at=?
      AND (state <> 'cancelled' OR failure_reported=1)`);
    const hasDelivery = db.raw.prepare('SELECT 1 FROM deliveries WHERE endpoint=? AND event_id=?');
    const add = db.raw.prepare('INSERT INTO push_misses (missed_at) VALUES (?)');
    for (let day = localDate(from - WINDOW, db.zone); day <= today; day = plusDays(day, 1)) {
      const grouped = new Map<number, Event[]>();
      for (const e of events(day)) {
        if (e.at + WINDOW <= from || e.at + WINDOW > now || !dueAtDeadline(e)) continue;
        // Without a scan baseline, do not infer a miss from an undo or replacement
        // whose earlier mark may have covered the deadline. We only keep the latest mark.
        if (previous === null && e.markRevision > (e.mark === null ? 0 : 1)) continue;
        const group = grouped.get(e.at) ?? [];
        group.push(e);
        grouped.set(e.at, group);
      }
      for (const [at, group] of grouped) {
        for (const sub of subscribers) {
          if (sub.created <= at && !hasJob.get(sub.endpoint, day, at)
              && group.some(e => !hasDelivery.get(sub.endpoint, e.id))) add.run(at + WINDOW);
        }
      }
    }
  }
  if (previous === null || now >= previous) setTimestamp(db.raw, 'worker_last_scan', now);
  db.raw.prepare('DELETE FROM push_misses WHERE missed_at<=?').run(now - diagnosticsWindow);
}

export async function pump(db: Store, now: number, send: Sender, clock: () => number = () => now, report: Report = () => {}, progress: () => void = () => {}) {
  const today = localDate(now, db.zone);
  const yesterday = plusDays(today, -1);
  const hasDelivery = db.raw.prepare('SELECT 1 FROM deliveries WHERE endpoint=? AND event_id=?');
  const hasRejection = db.raw.prepare('SELECT 1 FROM push_rejections WHERE endpoint=? AND event_id=? AND version=? AND mark_revision=?');
  const hasOutcome = (endpoint: string, e: Event) => hasDelivery.get(endpoint, e.id)
    || hasRejection.get(endpoint, e.id, e.version, e.markRevision);
  const setState = db.raw.prepare('UPDATE jobs SET state=? WHERE endpoint=? AND day=? AND at=?');
  const insertFailure = db.raw.prepare('INSERT INTO push_failures (failed_at) VALUES (?)');
  const flagFailure = db.raw.prepare('UPDATE jobs SET failure_reported=1 WHERE endpoint=? AND day=? AND at=? AND failure_reported=0');
  // Call inside the transaction that records the outcome. A partial failure is
  // visible immediately but later rejections, expiry or removal don't recount the slot.
  const recordFailure = (job: Job, at: number) => {
    if (flagFailure.run(job.endpoint, job.day, job.at).changes) insertFailure.run(at);
  };
  const dueForJob = (job: Job, events: Event[]) => events.filter(e =>
    e.at === job.at && eligible(e) && !hasOutcome(job.endpoint, e),
  );
  const expiredCount = db.raw.transaction(() => {
    const endpoints = db.raw.prepare('SELECT endpoint, created FROM subscriptions').all() as Subscriber[];
    const days = new Map<string, Event[]>();
    const events = (day: string) => {
      const cached = days.get(day);
      if (cached) return cached;
      const result = db.day(day);
      days.set(day, result);
      return result;
    };
    countUnqueuedMisses(db, now, today, endpoints, events);
    const plan = endpoints.length ? [...events(yesterday), ...events(today)] : [];
    const enqueue = db.raw.prepare(`INSERT INTO jobs(endpoint,day,at,state) VALUES (?,?,?,'pending')
      ON CONFLICT(endpoint,day,at) DO UPDATE SET state='pending',
        attempts=CASE WHEN state='done' THEN 0 ELSE attempts END,
        next_at=CASE WHEN state='done' THEN 0 ELSE next_at END
      WHERE state IN ('cancelled','done')`);
    for (const e of plan) {
      if (!eligible(e) || e.at + WINDOW <= now) continue;
      for (const sub of endpoints) {
        if (sub.created <= e.at && !hasOutcome(sub.endpoint, e)) enqueue.run(sub.endpoint, e.date, e.at);
      }
    }
    let failed = 0;
    const expired = db.raw.prepare("SELECT * FROM jobs WHERE state='pending' AND at<=? ORDER BY day").all(now - WINDOW) as Job[];
    for (const job of expired) {
      const stillDue = events(job.day).some(e => e.at === job.at && dueAtDeadline(e) && !hasOutcome(job.endpoint, e));
      setState.run(stillDue ? 'failed' : 'cancelled', job.endpoint, job.day, job.at);
      if (stillDue) { recordFailure(job, job.at + WINDOW); failed++; }
    }
    db.raw.prepare('DELETE FROM jobs WHERE day<?').run(plusDays(today, -7));
    db.raw.prepare('DELETE FROM deliveries WHERE day<?').run(plusDays(today, -7));
    db.raw.prepare('DELETE FROM push_rejections WHERE day<?').run(plusDays(today, -7));
    db.raw.prepare('DELETE FROM push_failures WHERE failed_at<?').run(now - diagnosticsWindow);
    db.raw.prepare('DELETE FROM push_actions WHERE expires_at<=?').run(now);
    return failed;
  }).immediate();
  for (let i = 0; i < expiredCount; i++) report({ reason: 'expired', code: 0 });

  const insertRejection = db.raw.prepare(`INSERT OR IGNORE INTO push_rejections (endpoint,event_id,version,mark_revision,day)
    SELECT endpoint,?,?,?,? FROM subscriptions WHERE endpoint=? AND created<=?`);
  const deleteAction = db.raw.prepare('DELETE FROM push_actions WHERE token_hash=?');
  const defer = db.raw.prepare('UPDATE jobs SET next_at=max(next_at, ?) WHERE endpoint=? AND day=? AND at=?');
  const jobs = db.raw.prepare("SELECT * FROM jobs WHERE state='pending' AND at<=? AND next_at<=? ORDER BY at").all(now, now) as Job[];
  slots: for (const candidate of jobs) {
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
    const { sub, events, job } = context;
    const record = db.raw.transaction((sent: Event[]) => {
      setTimestamp(db.raw, 'last_successful_push', clock());
      if (!db.subscription(job.endpoint)) return;
      const insert = db.raw.prepare('INSERT OR IGNORE INTO deliveries VALUES (?,?,?)');
      for (const e of sent) insert.run(job.endpoint, e.id, e.date);
    });
    try {
      if (sub.detailed) {
        // Send one encrypted payload per occurrence, so a button never marks a group.
        // Persist each acceptance before sending the next, preserving partial successes on retries.
        for (const planned of events) {
          const sentAt=clock();
          if(sentAt>=deadline) break;
          const current=db.raw.transaction(()=>{
            const device=db.subscription(job.endpoint);
            if(!device?.detailed)return null;
            const row=dueForJob(job,db.day(job.day)).find(e=>e.id===planned.id&&e.version===planned.version&&e.markRevision===planned.markRevision);
            if(!row)return undefined;
            const instructions=row.dose.trim();
            const fits=Array.from(instructions).length<=280;
            const token=fits?db.issuePushAction(job.endpoint,row,sentAt):undefined;
            return {device,row,instructions:fits?instructions:'Открой расписание, чтобы прочитать инструкцию.',token};
          }).immediate();
          if(current===null)break;
          if(!current)continue;
          const {device,row,instructions,token}=current;
          const key=createHash('sha256').update(row.id).digest('hex').slice(0,40);
          progress();
          try {
            await send(device,{tag:`dose-${key}`,date:job.day,dose:{name:row.name,instructions,time:row.time,injection:row.injection,...(token?{token}:{})}},Math.floor((deadline-sentAt)/1000));
          } catch (error) {
            const code=status(error), failedAt=clock();
            const retryAt = retryAfter(error, failedAt);
            const backoff = retryAt > failedAt;
            // Only 413 unambiguously rejects this message rather than the subscription.
            // A future Retry-After makes even a 413 temporary.
            if (code === 413) {
              if (backoff) {
                defer.run(Math.min(deadline, retryAt), job.endpoint, job.day, job.at);
                report({ reason: 'retry', code });
                continue slots;
              }
              db.raw.transaction(() => {
                if (insertRejection.run(row.id, row.version, row.markRevision, row.date, job.endpoint, row.at).changes) {
                  recordFailure(job, failedAt);
                }
                if (token) deleteAction.run(createHash('sha256').update(token).digest());
              }).immediate();
              report({ reason: 'failed', code });
              continue;
            }
            // Honor provider backoff and endpoint errors. Isolated transient failures
            // need not starve other occurrences in the same slot.
            if (!(code===0 || code===408 || code>=500) || backoff) throw error;
            report({reason:'retry',code});
            continue;
          }
          record.immediate([row]);
        }
      } else {
        progress();
        await send(sub, { tag: `intake-${job.day}-${events[0].time}`, date: job.day }, Math.floor((deadline - atNow) / 1000));
        record.immediate(events);
      }
    } catch (error) {
      const code = status(error);
      const finishedAt = clock();
      const retryAt = retryAfter(error, finishedAt);
      let reason: DeliveryNotice['reason'];
      if (isGone(error)) {
        db.raw.transaction(() => { recordFailure(job, finishedAt); db.removeSubscription(job.endpoint); }).immediate();
        reason = 'removed';
      } else if (code >= 400 && code < 500 && code !== 408 && code !== 429 && !(code === 413 && retryAt > finishedAt)) {
        db.raw.transaction(() => {
          setState.run('failed', job.endpoint, job.day, job.at);
          recordFailure(job, finishedAt);
        }).immediate();
        reason = 'failed';
      } else {
        defer.run(Math.min(deadline, retryAt), job.endpoint, job.day, job.at);
        reason = 'retry';
      }
      report({ reason, code });
      continue;
    }
    db.raw.transaction(() => {
      if (!db.subscription(job.endpoint)) return;
      // Done means the slot has no remaining work, not that every push was accepted.
      // A schedule/preference change may leave an occurrence for the next scan.
      if(!dueForJob(job,db.day(job.day)).length)
        setState.run('done', job.endpoint, job.day, job.at);
    }).immediate();
  }
}
