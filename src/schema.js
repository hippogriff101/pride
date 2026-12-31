// Runs on every boot. Only ever add to this; never drop or rename.
// It's run one statement at a time, split where a line ends in a semicolon, so don't end a comment line with one.
export const SCHEMA = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  hca_id text UNIQUE NOT NULL,
  slack_id text,
  email text,
  first_name text,
  display_name text NOT NULL,
  is_admin boolean NOT NULL DEFAULT false,
  banned_at timestamptz,
  ban_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  quiz_id text NOT NULL,
  run_key text NOT NULL,
  state jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms int,
  score int,
  points int DEFAULT 0,
  flagged boolean NOT NULL DEFAULT false,
  flag_reason text,
  reviewed boolean NOT NULL DEFAULT false,
  ip_hash text
);
CREATE INDEX IF NOT EXISTS runs_board ON runs (quiz_id, status, flagged);
CREATE INDEX IF NOT EXISTS runs_user ON runs (user_id, status);

CREATE TABLE IF NOT EXISTS events (
  id bigserial PRIMARY KEY,
  user_id int REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS visits (
  day date PRIMARY KEY,
  views int NOT NULL DEFAULT 0,
  uniques int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS admin_log (
  id bigserial PRIMARY KEY,
  admin_id int REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  target_user_id int REFERENCES users(id) ON DELETE SET NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Usernames (picked on first sign-in), difficulty per run, feature flags.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS username_changed_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));
ALTER TABLE runs ADD COLUMN IF NOT EXISTS difficulty text NOT NULL DEFAULT 'medium';
CREATE INDEX IF NOT EXISTS runs_board_diff ON runs (quiz_id, difficulty, status, flagged);

-- Referrals and bonus points; points_v lets old runs be re-scored when the formula changes.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS points_v int NOT NULL DEFAULT 1;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS practice int NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by int REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_rewarded boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS users_referral_code ON users (referral_code);
CREATE TABLE IF NOT EXISTS bonus_points (
  id bigserial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount int NOT NULL,
  reason text NOT NULL,
  ref_user_id int REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'ok',
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bonus_user ON bonus_points (user_id, status);

-- Sign-in methods. One player can have a Hack Club and a boykisser.gg login.
ALTER TABLE users ALTER COLUMN hca_id DROP NOT NULL;
CREATE TABLE IF NOT EXISTS identities (
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (user_id, provider)
);
INSERT INTO identities (user_id, provider, subject) SELECT id, 'hca', hca_id FROM users WHERE hca_id IS NOT NULL ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS flags (
  key text PRIMARY KEY,
  state text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by int REFERENCES users(id) ON DELETE SET NULL
);

-- Daily challenge: the UTC day a run is that day's daily, and one go per player per day.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS daily_day date;
CREATE UNIQUE INDEX IF NOT EXISTS runs_daily_once ON runs (user_id, daily_day) WHERE daily_day IS NOT NULL AND user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS runs_daily_board ON runs (daily_day, status, flagged) WHERE daily_day IS NOT NULL;

-- Every email in ADMIN_EMAILS can sign in to the same admin account. The session and the admin log
-- remember which admin email it was, so the log still says who did what.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS admin_email text;
ALTER TABLE admin_log ADD COLUMN IF NOT EXISTS admin_email text;

-- Daily active users: one row per signed-in player per UTC day they used the site.
CREATE TABLE IF NOT EXISTS active_days (
  day date NOT NULL,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (day, user_id)
);
-- The first time this runs, fill in earlier days from what was already recorded: finished runs and sign-ins.
INSERT INTO active_days (day, user_id)
  SELECT DISTINCT d, user_id FROM (
    SELECT (finished_at AT TIME ZONE 'UTC')::date AS d, user_id FROM runs WHERE user_id IS NOT NULL AND finished_at IS NOT NULL
    UNION ALL
    SELECT (created_at AT TIME ZONE 'UTC')::date, user_id FROM events WHERE user_id IS NOT NULL AND kind LIKE 'login:%'
  ) seen WHERE NOT EXISTS (SELECT 1 FROM active_days)
  ON CONFLICT DO NOTHING;

-- Slack bot. users.slack_id (from Hack Club Auth at sign-in) is who to DM. slack_sends is every
-- message the bot has tried to send: target is the channel or member ID, and (target, kind, period)
-- is unique so each deploy note, digest or reminder goes out once however often the server restarts.
ALTER TABLE users ADD COLUMN IF NOT EXISTS slack_id text;
CREATE TABLE IF NOT EXISTS slack_sends (
  id bigserial PRIMARY KEY,
  target text NOT NULL,
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  period text NOT NULL,
  status text NOT NULL DEFAULT 'sending',
  error text,
  attempts int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (target, kind, period)
);
CREATE INDEX IF NOT EXISTS slack_sends_recent ON slack_sends (created_at);

-- What each player wants from the Slack bot. All on to start with; players switch them off on the
-- site or in the bot's Home tab. slack_dm_stopped holds Slack's error when a player can no longer
-- be messaged (their Slack account is gone, say), and is cleared when they next sign in.
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_daily boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_weekly boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_milestones boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS slack_dm_stopped text;
CREATE INDEX IF NOT EXISTS users_slack_id ON users (slack_id) WHERE slack_id IS NOT NULL;
-- True once an admin has set their own slack_id by hand on /admin. Signing in then leaves it alone.
ALTER TABLE users ADD COLUMN IF NOT EXISTS slack_id_fixed boolean NOT NULL DEFAULT false;

-- The points board reads every counted run, and the clean-up looks for old active ones.
CREATE INDEX IF NOT EXISTS runs_points ON runs (user_id, quiz_id, points DESC) INCLUDE (practice, daily_day) WHERE status = 'finished' AND NOT flagged;
CREATE INDEX IF NOT EXISTS runs_active ON runs (started_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS runs_finished ON runs (finished_at) WHERE status = 'finished';

-- Every page load counts the friends a player invited.
CREATE INDEX IF NOT EXISTS users_referred_by ON users (referred_by) WHERE referred_by IS NOT NULL;

-- Which guest browser a run came from (hashed), so only a guest's first daily can move to their account.
-- This and the network hash are cleared from unclaimed guest runs after a day.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS guest_key text;
CREATE INDEX IF NOT EXISTS runs_guest_daily ON runs (guest_key, daily_day) WHERE guest_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS runs_guest_tidy ON runs (started_at) WHERE user_id IS NULL AND ip_hash IS NOT NULL;

-- Things the server makes for itself, like the keys that sign browser notifications.
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);
-- Browsers that asked for the daily reminder. tz is the player's time zone, so it arrives in their evening.
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  tz text NOT NULL DEFAULT 'UTC',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs (user_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS reminded_at timestamptz;

-- Feedback on a release. Signed-in players have one answer per survey, which they can change. Guests'
-- answers have nothing on them about who sent them.
CREATE TABLE IF NOT EXISTS feedback (
  id bigserial PRIMARY KEY,
  survey text NOT NULL,
  user_id int REFERENCES users(id) ON DELETE CASCADE,
  rating int NOT NULL,
  features jsonb NOT NULL DEFAULT '{}',
  fix text NOT NULL DEFAULT '',
  next text NOT NULL DEFAULT '',
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_once ON feedback (survey, user_id) WHERE user_id IS NOT NULL;
`;
