const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { DB_PATH } = require('./config');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY,
  username    TEXT,
  first_name  TEXT,
  last_name   TEXT,
  tg_lang     TEXT,
  lang        TEXT,
  lang_manual INTEGER NOT NULL DEFAULT 0,
  invited     INTEGER NOT NULL DEFAULT 0,
  banned      INTEGER NOT NULL DEFAULT 0,
  blocked_bot INTEGER NOT NULL DEFAULT 0,
  state       TEXT,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);

CREATE TABLE IF NOT EXISTS admins (
  user_id    INTEGER PRIMARY KEY,
  added_by   INTEGER,
  commission REAL,
  active     INTEGER NOT NULL DEFAULT 1,
  wallet     TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id        INTEGER NOT NULL UNIQUE,
  owner_id       INTEGER NOT NULL,
  title          TEXT,
  username       TEXT,
  type           TEXT,
  invite_link    TEXT,
  media_type     TEXT,
  media_id       TEXT,
  captions       TEXT NOT NULL DEFAULT '{}',
  ref_enabled    INTEGER NOT NULL DEFAULT 1,
  ref_required   INTEGER NOT NULL DEFAULT 3,
  ref_days       INTEGER NOT NULL DEFAULT 7,
  stars_enabled  INTEGER NOT NULL DEFAULT 1,
  crypto_enabled INTEGER NOT NULL DEFAULT 1,
  active         INTEGER NOT NULL DEFAULT 1,
  bot_ok         INTEGER NOT NULL DEFAULT 0,
  can_ban        INTEGER NOT NULL DEFAULT 0,
  removed        INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channels_owner ON channels(owner_id);

CREATE TABLE IF NOT EXISTS plans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  days       INTEGER NOT NULL,
  stars      INTEGER NOT NULL DEFAULT 0,
  usd        REAL NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plans_channel ON plans(channel_id);

CREATE TABLE IF NOT EXISTS join_requests (
  channel_id INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  status     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  channel_id INTEGER NOT NULL,
  source     TEXT NOT NULL,
  plan_id    INTEGER,
  starts_at  INTEGER NOT NULL,
  expires_at INTEGER,
  status     TEXT NOT NULL DEFAULT 'active',
  reminded   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, channel_id);
CREATE INDEX IF NOT EXISTS idx_subs_status ON subscriptions(status, expires_at);

CREATE TABLE IF NOT EXISTS payments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  channel_id  INTEGER NOT NULL,
  plan_id     INTEGER NOT NULL,
  method      TEXT NOT NULL,
  amount      REAL NOT NULL,
  currency    TEXT NOT NULL,
  usd         REAL NOT NULL,
  days        INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  external_id TEXT,
  url         TEXT,
  asset       TEXT,
  created_at  INTEGER NOT NULL,
  paid_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, method);
CREATE INDEX IF NOT EXISTS idx_payments_channel ON payments(channel_id);

CREATE TABLE IF NOT EXISTS earnings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id   INTEGER NOT NULL,
  channel_id INTEGER NOT NULL,
  payment_id INTEGER NOT NULL UNIQUE,
  gross      REAL NOT NULL,
  commission REAL NOT NULL,
  net        REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_earnings_admin ON earnings(admin_id);

CREATE TABLE IF NOT EXISTS withdrawals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id     INTEGER NOT NULL,
  amount       REAL NOT NULL,
  wallet       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  tx           TEXT,
  note         TEXT,
  created_at   INTEGER NOT NULL,
  processed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_admin ON withdrawals(admin_id, status);

CREATE TABLE IF NOT EXISTS referrals (
  invitee_id INTEGER PRIMARY KEY,
  inviter_id INTEGER NOT NULL,
  channel_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_referrals_inviter ON referrals(inviter_id, channel_id);

CREATE TABLE IF NOT EXISTS ref_rewards (
  inviter_id INTEGER NOT NULL,
  channel_id INTEGER NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (inviter_id, channel_id)
);

CREATE TABLE IF NOT EXISTS invite_links (
  link       TEXT PRIMARY KEY,
  channel_id INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active',
  used_by    INTEGER,
  created_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_invite_links_user ON invite_links(channel_id, user_id, status);

CREATE TABLE IF NOT EXISTS notify_prefs (
  user_id INTEGER NOT NULL,
  event   TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  PRIMARY KEY (user_id, event)
);

-- Ads: owner ads are free, admin ads are paid per recipient from the ad balance or earnings.
CREATE TABLE IF NOT EXISTS ads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id   INTEGER NOT NULL,
  paid        INTEGER NOT NULL DEFAULT 0,
  media_type  TEXT,
  media_id    TEXT,
  text        TEXT NOT NULL DEFAULT '',
  buttons     TEXT NOT NULL DEFAULT '[]',
  max_users   INTEGER,
  price       REAL NOT NULL DEFAULT 0,
  charged     REAL NOT NULL DEFAULT 0,
  refunded    REAL NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'draft',
  sent        INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ads_status ON ads(status, id);
CREATE INDEX IF NOT EXISTS idx_ads_author ON ads(author_id, id);

CREATE TABLE IF NOT EXISTS ad_deliveries (
  ad_id   INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (ad_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ad_deliveries_user ON ad_deliveries(user_id, sent_at);

-- Money movements of admins for ads. source: 'credit' (topped-up ad balance) or 'earnings' (sales balance).
CREATE TABLE IF NOT EXISTS ad_ledger (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id   INTEGER NOT NULL,
  amount     REAL NOT NULL,
  source     TEXT NOT NULL,
  kind       TEXT NOT NULL,
  ad_id      INTEGER,
  topup_id   INTEGER UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ad_ledger_admin ON ad_ledger(admin_id, source);

-- Users who turned ads off.
CREATE TABLE IF NOT EXISTS ad_optout (
  user_id    INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS topups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id    INTEGER NOT NULL,
  method      TEXT NOT NULL,
  amount      REAL NOT NULL,
  usd         REAL NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  external_id TEXT,
  url         TEXT,
  created_at  INTEGER NOT NULL,
  paid_at     INTEGER
);

CREATE TABLE IF NOT EXISTS access_requests (
  user_id    INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);
`);

// Columns added after the first release (CREATE TABLE IF NOT EXISTS doesn't change existing tables).
function addColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
// "View channel" button under the offer: media shown to users before they buy.
addColumn('channels', 'preview_on', 'INTEGER NOT NULL DEFAULT 0');
addColumn('channels', 'preview_type', 'TEXT');
addColumn('channels', 'preview_id', 'TEXT');
addColumn('channels', 'preview_text', 'TEXT');
addColumn('channels', 'preview_style', "TEXT NOT NULL DEFAULT 'success'");
// "Main channel" link button at the end of the offer.
addColumn('channels', 'main_on', 'INTEGER NOT NULL DEFAULT 0');
addColumn('channels', 'main_url', 'TEXT');
addColumn('channels', 'main_style', "TEXT NOT NULL DEFAULT 'success'");

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

const get = (sql, ...p) => stmt(sql).get(...p);
const all = (sql, ...p) => stmt(sql).all(...p);
const run = (sql, ...p) => stmt(sql).run(...p);
const val = (sql, ...p) => {
  const row = get(sql, ...p);
  return row ? Object.values(row)[0] : undefined;
};

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { db, get, all, run, val, tx };
