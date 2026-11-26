// Cau truc co so du lieu (D1 / SQLite). App tu tao bang khi chay lan dau.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     email TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     locked INTEGER NOT NULL DEFAULT 0,
     quota_gen INTEGER,              -- NULL = dung mac dinh
     quota_ana INTEGER,
     created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,    -- chi luu hash cua token, khong luu token goc
     user_id INTEGER NOT NULL,
     expires INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS surveys (
     id TEXT PRIMARY KEY,
     owner_id INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'draft',      -- draft | published | closed
     title TEXT NOT NULL DEFAULT '',
     description TEXT NOT NULL DEFAULT '',
     topic TEXT NOT NULL DEFAULT 'khac',
     visibility TEXT NOT NULL DEFAULT 'public', -- public | link
     anonymous INTEGER NOT NULL DEFAULT 0,
     purpose TEXT NOT NULL DEFAULT '',
     decision TEXT NOT NULL DEFAULT '',
     questions TEXT NOT NULL DEFAULT '[]',
     search_text TEXT NOT NULL DEFAULT '',      -- tieu de + mo ta da bo dau, de tim kiem
     root_id TEXT NOT NULL,                     -- nhom cac phien ban cua cung mot khao sat
     parent_id TEXT,                            -- phien ban truoc
     successor_id TEXT,                         -- phien ban moi (khi da dang)
     hidden INTEGER NOT NULL DEFAULT 0,         -- admin an khoi trang tim kiem
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL,
     published_at INTEGER,
     closed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_surveys_owner ON surveys (owner_id)`,
  `CREATE INDEX IF NOT EXISTS idx_surveys_public ON surveys (status, visibility, hidden)`,
  `CREATE INDEX IF NOT EXISTS idx_surveys_root ON surveys (root_id)`,
  `CREATE TABLE IF NOT EXISTS responses (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     survey_id TEXT NOT NULL,
     user_id INTEGER NOT NULL,
     answers TEXT NOT NULL,
     created INTEGER NOT NULL,
     UNIQUE (survey_id, user_id))`, // moi nguoi chi tra loi 1 lan
  `CREATE INDEX IF NOT EXISTS idx_responses_user ON responses (user_id)`,
  `CREATE TABLE IF NOT EXISTS analyses (survey_id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS analysis_runs (
     id TEXT PRIMARY KEY, survey_id TEXT NOT NULL, user_id INTEGER NOT NULL,
     steps INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     survey_id TEXT NOT NULL,
     user_id INTEGER NOT NULL,
     reason TEXT NOT NULL,
     resolved INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL,
     UNIQUE (survey_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS ai_usage (
     user_id INTEGER NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (user_id, day, kind))`,
  `CREATE TABLE IF NOT EXISTS hits (key TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_hits ON hits (key, ts)`,
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];

// Cot them sau khi da co du lieu that (ALTER TABLE neu thieu)
const COLUMNS = {
  users: [["avatar", "TEXT"], ["google_sub", "TEXT"], ["terms_at", "INTEGER"]],
  responses: [["duration", "INTEGER"]], // thoi gian lam bai (giay)
  sessions: [["via", "TEXT"]],           // cach dang nhap: password | google
};

let ready = false;
export async function ensureSchema(db, topicKeys) {
  if (ready) return;
  await db.batch(SCHEMA.map(sql => db.prepare(sql)));
  const alters = [];
  for (const [table, cols] of Object.entries(COLUMNS)) {
    const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
    const have = new Set(results.map(r => r.name));
    for (const [col, type] of cols) if (!have.has(col)) alters.push(db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`));
  }
  alters.push(db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google ON users (google_sub) WHERE google_sub IS NOT NULL"));
  // Chu de cu (truoc khi chuyen sang nhan su) -> "Khac"
  if (topicKeys) alters.push(db.prepare(`UPDATE surveys SET topic = 'khac' WHERE topic NOT IN (${topicKeys.map(() => "?").join(",")})`).bind(...topicKeys));
  await db.batch(alters);
  ready = true;
}
