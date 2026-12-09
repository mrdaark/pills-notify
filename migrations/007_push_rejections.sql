-- Message-specific rejections must not be stored as accepted deliveries.
CREATE TABLE push_rejections (
 endpoint TEXT NOT NULL REFERENCES subscriptions(endpoint) ON DELETE CASCADE,
 event_id TEXT NOT NULL,
 version INTEGER NOT NULL,
 mark_revision INTEGER NOT NULL,
 day TEXT NOT NULL,
 PRIMARY KEY (endpoint,event_id,version,mark_revision)
);
CREATE INDEX push_rejections_day ON push_rejections(day);

-- Keep the public failure metric at one entry per endpoint and slot.
ALTER TABLE jobs ADD COLUMN failure_reported INTEGER NOT NULL DEFAULT 0 CHECK(failure_reported IN (0,1));