-- Admins can open /admin to manage members. Promote the first admin with:
--   wrangler d1 execute nb2026 --remote --command "UPDATE users SET role = 'admin' WHERE email = 'you@example.com'"
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin'));
