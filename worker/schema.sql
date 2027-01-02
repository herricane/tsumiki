-- D1 schema for the Japanese learning app (standalone Cloudflare build).
--
-- Apply with:
--   npx wrangler d1 execute japanese-learning --remote --file=schema.sql
--   npx wrangler d1 execute japanese-learning --local  --file=schema.sql
--
-- Every learner-data table carries user_id; all queries in the Worker
-- are scoped by it, so users are fully isolated. Timestamps are Unix
-- epoch milliseconds. Course content is static and ships with the web
-- bundle — only progress and auth state live here.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);

-- Browser sessions. Only the HMAC hash of the cookie token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- Legacy email one-time codes (sign-in retired, routes answer 410).
-- Table kept so account deletion can clean old rows.
CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  ip_hash TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_otp_email_created ON otp_codes(email, created_at);
CREATE INDEX IF NOT EXISTS idx_otp_ip_created ON otp_codes(ip_hash, created_at);

-- One-time admin login links (see scripts/create-login-link.mjs).
-- Only the HMAC hash of the token is stored; a link works once.
CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

-- Password-reset tokens (emailed link). Only the HMAC hash is
-- stored; single use, 30 minute TTL, sessions revoked on reset.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_password_reset_user
  ON password_reset_tokens(user_id);

-- One row per user: total XP (level is derived), study streak, the
-- last local study date, gamification settings and counters.
CREATE TABLE IF NOT EXISTS progress (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  xp INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  last_study_date TEXT,
  daily_goal_xp INTEGER NOT NULL DEFAULT 50,
  sound_enabled INTEGER NOT NULL DEFAULT 1,
  romaji_pref TEXT NOT NULL DEFAULT 'auto',
  interleave_review INTEGER NOT NULL DEFAULT 1,
  srs_review_total INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  perfect_total INTEGER NOT NULL DEFAULT 0,
  daily_goal_days_total INTEGER NOT NULL DEFAULT 0,
  daily_goal_last_date TEXT,
  current_combo INTEGER NOT NULL DEFAULT 0,
  reviewed_mistakes_total INTEGER NOT NULL DEFAULT 0,
  writing_practice_total INTEGER NOT NULL DEFAULT 0,
  best_combo INTEGER NOT NULL DEFAULT 0,
  listen_correct_total INTEGER NOT NULL DEFAULT 0,
  speak_total INTEGER NOT NULL DEFAULT 0,
  early_days_total INTEGER NOT NULL DEFAULT 0,
  early_last_date TEXT,
  late_days_total INTEGER NOT NULL DEFAULT 0,
  late_last_date TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lesson_status (
  user_id TEXT NOT NULL REFERENCES users(id),
  lesson_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'skipped')),
  best_score INTEGER NOT NULL DEFAULT 0,
  best_total INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, lesson_id)
);

-- The mistake book: one row per exercise answered wrong, keyed by a
-- stable exercise key, storing the full exercise JSON so review
-- sessions can replay it even after course content updates.
CREATE TABLE IF NOT EXISTS mistakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  exercise_key TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  exercise_json TEXT NOT NULL,
  wrong_count INTEGER NOT NULL DEFAULT 1,
  last_wrong_at INTEGER NOT NULL,
  -- Clear streak: leaves the book after two first-try corrects on
  -- different local dates; any new wrong answer resets both.
  correct_streak INTEGER NOT NULL DEFAULT 0,
  last_correct_date TEXT,
  UNIQUE (user_id, exercise_key)
);
CREATE INDEX IF NOT EXISTS idx_mistakes_user_recent
  ON mistakes(user_id, last_wrong_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS daily_xp (
  user_id TEXT NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, date)
);

-- One row per achievement that has reached at least bronze; rank is
-- the highest of the nine tiers (1=青铜 .. 9=英杰) and never demotes.
CREATE TABLE IF NOT EXISTS achievements (
  user_id TEXT NOT NULL REFERENCES users(id),
  achievement_id TEXT NOT NULL,
  rank INTEGER NOT NULL DEFAULT 1,
  refresh_count INTEGER NOT NULL DEFAULT 0,
  unlocked_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, achievement_id)
);

CREATE TABLE IF NOT EXISTS unit_celebrations (
  user_id TEXT NOT NULL REFERENCES users(id),
  unit_id TEXT NOT NULL,
  celebrated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, unit_id)
);

-- Spaced-repetition schedule, one row per introduced knowledge point.
-- stage indexes the interval ladder 1/3/7/14/30/60 days; due_date is
-- a learner-local YYYY-MM-DD.
CREATE TABLE IF NOT EXISTS knowledge_points (
  user_id TEXT NOT NULL REFERENCES users(id),
  kp_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('kana', 'word', 'grammar')),
  label TEXT NOT NULL,
  stage INTEGER NOT NULL DEFAULT 0,
  interval_days INTEGER NOT NULL DEFAULT 1,
  due_date TEXT NOT NULL,
  correct_count INTEGER NOT NULL DEFAULT 0,
  wrong_count INTEGER NOT NULL DEFAULT 0,
  introduced_at INTEGER NOT NULL,
  last_reviewed_at INTEGER,
  updated_at INTEGER NOT NULL,
  -- Set when the point vanishes from the client catalog; history is
  -- preserved and the row un-retires if the point reappears (B3).
  retired_at INTEGER,
  PRIMARY KEY (user_id, kp_id)
);
CREATE INDEX IF NOT EXISTS idx_kp_user_due
  ON knowledge_points(user_id, due_date, stage);

CREATE TABLE IF NOT EXISTS unit_tests (
  user_id TEXT NOT NULL REFERENCES users(id),
  unit_id TEXT NOT NULL,
  best_score INTEGER NOT NULL DEFAULT 0,
  best_total INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_score INTEGER NOT NULL DEFAULT 0,
  last_total INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, unit_id)
);

-- Abuse-guard attempt records (login failures, registrations).
-- Identifiers are HMAC hashes of email/IP, never raw values;
-- rows are pruned after 7 days.
CREATE TABLE IF NOT EXISTS auth_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  identifier_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_kind_id_time
  ON auth_attempts(kind, identifier_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip_time
  ON auth_attempts(ip_hash, created_at);

-- Progressive login-failure cooldown per (email, IP) pair hash.
CREATE TABLE IF NOT EXISTS login_failures (
  pair_hash TEXT PRIMARY KEY,
  fail_count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- In-app question feedback ("题目有问题？"): category + optional note
-- with question context; status open -> resolved/ignored by maintainer.
CREATE TABLE IF NOT EXISTS question_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL CHECK (category IN ('wrong_answer','wrong_audio','unclear','other')),
  note TEXT NOT NULL DEFAULT '',
  exercise_key TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  exercise_type TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  expected_answer TEXT NOT NULL DEFAULT '',
  audio_text TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','ignored')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_question_reports_status_time
  ON question_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_question_reports_user_time
  ON question_reports(user_id, created_at DESC);
