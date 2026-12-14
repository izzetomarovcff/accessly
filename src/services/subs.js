const { get, all, run } = require('../db');
const { now, DAY } = require('../utils');
const { t } = require('../i18n');

/** Active subscription of a user in a channel (lifetime or not yet expired). */
const activeSub = (userId, channelId) =>
  get(
    `SELECT * FROM subscriptions WHERE user_id = ? AND channel_id = ? AND status = 'active'
       AND (expires_at IS NULL OR expires_at > ?) ORDER BY id DESC LIMIT 1`,
    userId,
    channelId,
    now(),
  );

/** Ended subscription still in its grace period (the user is still in the channel and may renew). */
const graceSub = (userId, channelId) =>
  get(`SELECT * FROM subscriptions WHERE user_id = ? AND channel_id = ? AND status = 'grace' ORDER BY id DESC LIMIT 1`, userId, channelId);

/**
 * Starts or extends a subscription. days = 0 means lifetime.
 * Extending an active one adds the days to its current expiry. Renewing during the grace period
 * continues from the old expiry, so the grace time isn't free.
 */
function activate({ userId, channelId, days, source, planId = null }) {
  const ts = now();
  const cur = activeSub(userId, channelId) || graceSub(userId, channelId);
  if (cur) {
    if (cur.expires_at === null) return cur;
    const base = cur.status === 'grace' ? cur.expires_at : Math.max(cur.expires_at, ts);
    let expires = days > 0 ? base + days * DAY : null;
    if (expires !== null && expires <= ts) expires = ts + days * DAY;
    run(
      `UPDATE subscriptions SET status = 'active', expires_at = ?, reminded = 0, source = ?, plan_id = ?, updated_at = ? WHERE id = ?`,
      expires,
      source,
      planId,
      ts,
      cur.id,
    );
    return get('SELECT * FROM subscriptions WHERE id = ?', cur.id);
  }
  const expires = days > 0 ? ts + days * DAY : null;
  const r = run(
    `INSERT INTO subscriptions(user_id, channel_id, source, plan_id, starts_at, expires_at, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    userId,
    channelId,
    source,
    planId,
    ts,
    expires,
    ts,
    ts,
  );
  return get('SELECT * FROM subscriptions WHERE id = ?', r.lastInsertRowid);
}

const userSubs = (userId) =>
  all(
    `SELECT s.*, c.title, c.username, c.chat_id FROM subscriptions s JOIN channels c ON c.id = s.channel_id
     WHERE s.user_id = ? AND c.removed = 0 ORDER BY s.status = 'active' DESC, s.updated_at DESC LIMIT 30`,
    userId,
  );

const getSub = (id) => get('SELECT * FROM subscriptions WHERE id = ?', id);

function durText(lang, days) {
  if (!days) return t(lang, 'dur_forever');
  if (days % 365 === 0) return t(lang, 'dur_years', { n: days / 365 });
  if (days % 30 === 0) return t(lang, 'dur_months', { n: days / 30 });
  return t(lang, 'dur_days', { n: days });
}

module.exports = { activeSub, graceSub, activate, userSubs, getSub, durText };
