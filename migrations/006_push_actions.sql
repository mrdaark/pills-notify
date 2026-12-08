CREATE TABLE push_actions (
 token_hash BLOB PRIMARY KEY NOT NULL,
 endpoint TEXT NOT NULL REFERENCES subscriptions(endpoint) ON DELETE CASCADE,
 event_id TEXT NOT NULL,
 version INTEGER NOT NULL,
 mark_revision INTEGER NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX push_actions_expiry ON push_actions(expires_at);
CREATE INDEX push_actions_endpoint ON push_actions(endpoint);
