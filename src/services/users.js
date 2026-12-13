const { get, all, run, val } = require('../db');
const { OWNER_ID } = require('../config');
const { now } = require('../utils');
const { resolveLang, userLang } = require('../i18n');

const getUser = (id) => get('SELECT * FROM users WHERE id = ?', id);

/** Creates or refreshes a user from a Telegram `from` object. Returns { user, isNew }. */
function touchUser(from) {
  const existing = getUser(from.id);
  const ts = now();
  if (!existing) {
    run(
      `INSERT INTO users(id, username, first_name, last_name, tg_lang, lang, created_at, last_seen)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      from.id,
      from.username ?? null,
      from.first_name ?? null,
      from.last_name ?? null,
      from.language_code ?? null,
      resolveLang(from.language_code),
      ts,
      ts,
    );
    return { user: getUser(from.id), isNew: true };
  }
  run(
    `UPDATE users SET username = ?, first_name = ?, last_name = ?, tg_lang = COALESCE(?, tg_lang), last_seen = ?, blocked_bot = 0
     WHERE id = ?`,
    from.username ?? null,
    from.first_name ?? null,
    from.last_name ?? null,
    from.language_code ?? null,
    ts,
    from.id,
  );
  return { user: getUser(from.id), isNew: false };
}

const langOf = (id) => userLang(getUser(id));

const isOwner = (id) => Number(id) === OWNER_ID;
const getAdmin = (id) => get('SELECT * FROM admins WHERE user_id = ?', id);
const isAdmin = (id) => isOwner(id) || Boolean(get('SELECT 1 AS x FROM admins WHERE user_id = ? AND active = 1', id));

function roleOf(user) {
  if (!user) return 'guest';
  if (isOwner(user.id)) return 'owner';
  if (isAdmin(user.id)) return 'admin';
  if (user.invited) return 'user';
  const hasSubs = val('SELECT COUNT(*) AS c FROM subscriptions WHERE user_id = ?', user.id);
  return hasSubs ? 'user' : 'guest';
}

const setInvited = (id) => run('UPDATE users SET invited = 1 WHERE id = ?', id);

function setLang(id, lang) {
  run('UPDATE users SET lang = ?, lang_manual = 1 WHERE id = ?', lang, id);
}

// ---- conversational state (waiting for a text / media input) ----
function getState(id) {
  const raw = val('SELECT state FROM users WHERE id = ?', id);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
const setState = (id, state) => run('UPDATE users SET state = ? WHERE id = ?', state ? JSON.stringify(state) : null, id);
const clearState = (id) => setState(id, null);

/** Find a user by numeric id or @username among users the bot has seen. */
function findUser(query) {
  const q = String(query || '').trim();
  if (/^\d+$/.test(q)) return getUser(Number(q));
  const uname = q.replace(/^@/, '').replace(/^https?:\/\/t\.me\//, '');
  if (!uname) return null;
  return get('SELECT * FROM users WHERE username = ? COLLATE NOCASE', uname);
}

function addAdmin(userId, addedBy) {
  run(
    `INSERT INTO admins(user_id, added_by, created_at) VALUES(?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET active = 1`,
    userId,
    addedBy,
    now(),
  );
}

const listAdmins = (limit, offset) =>
  all(
    `SELECT a.*, u.username, u.first_name, u.last_name,
       (SELECT COUNT(*) FROM channels c WHERE c.owner_id = a.user_id AND c.removed = 0) AS channels
     FROM admins a LEFT JOIN users u ON u.id = a.user_id
     ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
    limit,
    offset,
  );

module.exports = {
  getUser,
  touchUser,
  langOf,
  isOwner,
  isAdmin,
  getAdmin,
  roleOf,
  setInvited,
  setLang,
  getState,
  setState,
  clearState,
  findUser,
  addAdmin,
  listAdmins,
};
