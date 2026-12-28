-- Add is_guest column to players table
ALTER TABLE players ADD COLUMN IF NOT EXISTS is_guest BOOLEAN DEFAULT FALSE;

-- Add guest player. The Guest login password is set by scripts/create-auth-users.js
-- (a random password written to a git-ignored local file), not stored here.
INSERT INTO players (name, password, is_commissioner, is_guest)
VALUES ('Guest', '(unused: login is handled by Supabase Auth)', false, true)
ON CONFLICT (name) DO NOTHING;
