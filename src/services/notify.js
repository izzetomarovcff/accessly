// Notifications for admins (about their channels) and the owner (platform-wide), each switchable per user.
const { get, run } = require('../db');
const { OWNER_ID } = require('../config');
const { t } = require('../i18n');
const { safeSend } = require('../ui');
const users = require('./users');

/** Events about a channel, sent to the admin who owns it. */
const ADMIN_EVENTS = ['join_request', 'new_member', 'sale', 'referral', 'expired', 'left'];
/** Platform-wide events, sent to the owner (super admin). */
const OWNER_EVENTS = ['new_user', 'new_channel', 'sales_all', 'join_all', 'channel_lost', 'ads'];

const DEFAULTS = {
  join_request: 1,
  new_member: 1,
  sale: 1,
  referral: 1,
  expired: 1,
  left: 0,
  new_user: 1,
  new_channel: 1,
  sales_all: 1,
  join_all: 0,
  channel_lost: 1,
  ads: 1,
};

function enabled(userId, event) {
  const row = get('SELECT enabled FROM notify_prefs WHERE user_id = ? AND event = ?', userId, event);
  return row ? Boolean(row.enabled) : Boolean(DEFAULTS[event]);
}

function toggle(userId, event) {
  run(
    `INSERT INTO notify_prefs(user_id, event, enabled) VALUES(?, ?, ?)
     ON CONFLICT(user_id, event) DO UPDATE SET enabled = excluded.enabled`,
    userId,
    event,
    enabled(userId, event) ? 0 : 1,
  );
}

/**
 * Sends a localized notification if the recipient has this event switched on.
 * params may be a function (lang) => params, to localize parts of the message.
 */
async function send(telegram, userId, event, key, params = {}, markup = {}) {
  if (!userId || !enabled(userId, event)) return null;
  const lang = users.langOf(userId);
  const p = typeof params === 'function' ? params(lang) : params;
  return safeSend(telegram, userId, t(lang, key, p), markup);
}

/** A channel event: to the channel's admin, and to the owner (owner event) when the owner is someone else. */
async function channelEvent(telegram, ch, { adminEvent, ownerEvent = null, key, params = {}, markup = {} }) {
  await send(telegram, ch.owner_id, adminEvent, key, params, markup);
  if (ownerEvent && ch.owner_id !== OWNER_ID) await send(telegram, OWNER_ID, ownerEvent, key, params, markup);
}

const toOwner = (telegram, event, key, params, markup) => send(telegram, OWNER_ID, event, key, params, markup);

module.exports = { ADMIN_EVENTS, OWNER_EVENTS, enabled, toggle, send, channelEvent, toOwner };
