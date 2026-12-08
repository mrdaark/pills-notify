CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, source TEXT UNIQUE, spec TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS versions (
 course_id TEXT NOT NULL REFERENCES courses(id), revision INTEGER NOT NULL, effective INTEGER NOT NULL, eligible_from INTEGER NOT NULL,
 spec TEXT NOT NULL, PRIMARY KEY(course_id, revision), UNIQUE(course_id, effective)
);
CREATE TABLE IF NOT EXISTS marks (
 id TEXT PRIMARY KEY, date TEXT NOT NULL, course_id TEXT NOT NULL REFERENCES courses(id),
 status TEXT NOT NULL CHECK(status IN ('taken','skipped')), marked_at INTEGER NOT NULL, event TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS marks_date ON marks(date);
CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY, value TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
 endpoint TEXT NOT NULL REFERENCES subscriptions(endpoint) ON DELETE CASCADE,
 day TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','cancelled','done','failed')),
 attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(endpoint, day, at)
);
CREATE INDEX IF NOT EXISTS jobs_day ON jobs(day);
CREATE TABLE IF NOT EXISTS deliveries (
 endpoint TEXT NOT NULL REFERENCES subscriptions(endpoint) ON DELETE CASCADE,
 event_id TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY(endpoint,event_id)
);
