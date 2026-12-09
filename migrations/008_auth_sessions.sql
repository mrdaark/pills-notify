CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);

CREATE TABLE auth_identity (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL
);

CREATE TABLE auth_throttle (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  until_at INTEGER NOT NULL,
  failures INTEGER NOT NULL CHECK(failures > 0)
);
