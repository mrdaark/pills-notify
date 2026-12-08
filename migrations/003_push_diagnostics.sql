CREATE TABLE push_failures (
  failed_at INTEGER NOT NULL
);
CREATE INDEX push_failures_recent ON push_failures(failed_at);
