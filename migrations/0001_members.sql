-- Members of the website. Anyone listed here with status 'active' may connect to MCP.
CREATE TABLE users (
    google_sub    TEXT PRIMARY KEY,               -- Google's stable account id ("sub" claim)
    email         TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at    INTEGER NOT NULL,               -- unix seconds
    last_login_at INTEGER NOT NULL
);

-- Website login sessions. Only the SHA-256 of the cookie token is stored.
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    google_sub TEXT NOT NULL REFERENCES users (google_sub) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL                   -- unix seconds
);
CREATE INDEX sessions_by_user ON sessions (google_sub);
