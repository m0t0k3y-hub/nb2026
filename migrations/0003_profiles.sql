-- What a member tells the AI assistant about themselves. Read by skills through the
-- get_user_profile MCP tool, only while share_with_ai = 1.
CREATE TABLE profiles (
    google_sub    TEXT PRIMARY KEY REFERENCES users (google_sub) ON DELETE CASCADE,
    nickname      TEXT NOT NULL DEFAULT '',   -- how they want to be addressed
    occupation    TEXT NOT NULL DEFAULT '',   -- work, role, situation
    interests     TEXT NOT NULL DEFAULT '',   -- likes, hobbies
    about         TEXT NOT NULL DEFAULT '',   -- anything else to know up front
    share_with_ai INTEGER NOT NULL DEFAULT 1 CHECK (share_with_ai IN (0, 1)),
    updated_at    INTEGER NOT NULL
);
