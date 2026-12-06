-- Who last changed the profile: 'web' (the /profile page) or 'ai' (the update_user_profile tool).
ALTER TABLE profiles ADD COLUMN updated_via TEXT NOT NULL DEFAULT 'web' CHECK (updated_via IN ('web', 'ai'));
