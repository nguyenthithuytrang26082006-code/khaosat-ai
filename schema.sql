-- Cau truc CSDL (app tu tao bang khi chay lan dau). File nay de tham khao / tao thu cong:
--   npx wrangler d1 execute khaosat-db --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     email TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     locked INTEGER NOT NULL DEFAULT 0,
     quota_gen INTEGER,
     quota_ana INTEGER,
     created INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL,
     expires INTEGER NOT NULL);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS surveys (
     id TEXT PRIMARY KEY,
     owner_id INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'draft',
     title TEXT NOT NULL DEFAULT '',
     description TEXT NOT NULL DEFAULT '',
     topic TEXT NOT NULL DEFAULT 'khac',
     visibility TEXT NOT NULL DEFAULT 'public',
     anonymous INTEGER NOT NULL DEFAULT 0,
     purpose TEXT NOT NULL DEFAULT '',
     decision TEXT NOT NULL DEFAULT '',
     questions TEXT NOT NULL DEFAULT '[]',
     search_text TEXT NOT NULL DEFAULT '',
     root_id TEXT NOT NULL,
     parent_id TEXT,
     successor_id TEXT,
     hidden INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL,
     published_at INTEGER,
     closed_at INTEGER);

CREATE INDEX IF NOT EXISTS idx_surveys_owner ON surveys (owner_id);

CREATE INDEX IF NOT EXISTS idx_surveys_public ON surveys (status, visibility, hidden);

CREATE INDEX IF NOT EXISTS idx_surveys_root ON surveys (root_id);

CREATE TABLE IF NOT EXISTS responses (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     survey_id TEXT NOT NULL,
     user_id INTEGER NOT NULL,
     answers TEXT NOT NULL,
     created INTEGER NOT NULL,
     UNIQUE (survey_id, user_id));

CREATE INDEX IF NOT EXISTS idx_responses_user ON responses (user_id);

CREATE TABLE IF NOT EXISTS analyses (survey_id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS analysis_runs (
     id TEXT PRIMARY KEY, survey_id TEXT NOT NULL, user_id INTEGER NOT NULL,
     steps INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS reports (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     survey_id TEXT NOT NULL,
     user_id INTEGER NOT NULL,
     reason TEXT NOT NULL,
     resolved INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL,
     UNIQUE (survey_id, user_id));

CREATE TABLE IF NOT EXISTS ai_usage (
     user_id INTEGER NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (user_id, day, kind));

CREATE TABLE IF NOT EXISTS hits (key TEXT NOT NULL, ts INTEGER NOT NULL);

CREATE INDEX IF NOT EXISTS idx_hits ON hits (key, ts);

CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
