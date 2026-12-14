const { get, all, run } = require('../db');
const { now } = require('../utils');
const { isOwner, isAdmin } = require('./users');
const { BOT_TOKEN } = require('../config');

const BOT_ID = Number(BOT_TOKEN.split(':')[0]);

const getChannel = (id) => get('SELECT * FROM channels WHERE id = ?', id);
const byChat = (chatId) => get('SELECT * FROM channels WHERE chat_id = ?', chatId);

function captions(ch) {
  try {
    return JSON.parse(ch.captions || '{}');
  } catch {
    return {};
  }
}

function setCaption(id, lang, html) {
  const ch = getChannel(id);
  const c = captions(ch);
  if (html) c[lang] = html;
  else delete c[lang];
  run('UPDATE channels SET captions = ? WHERE id = ?', JSON.stringify(c), id);
}

function update(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  run(`UPDATE channels SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => fields[k]), id);
}

const plans = (channelId, activeOnly = false) =>
  all(`SELECT * FROM plans WHERE channel_id = ? ${activeOnly ? 'AND active = 1' : ''} ORDER BY days = 0, days ASC, id ASC`, channelId);
const getPlan = (id) => get('SELECT * FROM plans WHERE id = ?', id);

function addPlan(channelId, days, stars, usd) {
  return Number(run('INSERT INTO plans(channel_id, days, stars, usd, created_at) VALUES(?, ?, ?, ?, ?)', channelId, days, stars, usd, now()).lastInsertRowid);
}

const ownedBy = (ownerId) => all('SELECT * FROM channels WHERE owner_id = ? AND removed = 0 ORDER BY id DESC', ownerId);

/** Whether the user may manage the channel: owner of the bot, or the admin who connected it. */
function canManage(userId, ch) {
  return Boolean(ch) && !ch.removed && (isOwner(userId) || ch.owner_id === userId);
}

/**
 * Inspects the bot's rights in a chat. Returns { isAdmin, canInvite, canBan }.
 */
async function checkRights(telegram, chatId) {
  try {
    const me = await telegram.getChatMember(chatId, BOT_ID);
    const isAdmin = me.status === 'administrator';
    return { isAdmin, canInvite: isAdmin && Boolean(me.can_invite_users), canBan: isAdmin && Boolean(me.can_restrict_members) };
  } catch {
    return { isAdmin: false, canInvite: false, canBan: false };
  }
}

/** Creates (or recreates) the bot's own "request to join" invite link. */
async function ensureInviteLink(telegram, ch, force = false) {
  if (ch.invite_link && !force) return ch.invite_link;
  if (force && ch.invite_link) await telegram.revokeChatInviteLink(ch.chat_id, ch.invite_link).catch(() => {});
  const link = await telegram.createChatInviteLink(ch.chat_id, { name: 'Accessly', creates_join_request: true });
  update(ch.id, { invite_link: link.invite_link });
  return link.invite_link;
}

/** Creates the join-request link, retrying once (rights can take a moment to apply); logs failures. */
async function ensureLinkLogged(telegram, ch) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await ensureInviteLink(telegram, ch);
    } catch (e) {
      console.error(`[channel ${ch.chat_id}] join link attempt ${attempt} failed:`, e.description || e.message);
      if (attempt === 1) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return null;
}

/**
 * Registers a chat for an admin (or re-checks an existing one).
 * Returns { channel, rights, created, foreign } — foreign = owned by another admin.
 */
async function registerChat(telegram, chat, ownerId) {
  const rights = await checkRights(telegram, chat.id);
  let ch = byChat(chat.id);
  let created = false;
  if (ch && !ch.removed && ch.owner_id !== ownerId && !isOwner(ownerId)) {
    return { channel: ch, rights, created: false, foreign: true };
  }
  if (!ch) {
    run(
      'INSERT INTO channels(chat_id, owner_id, title, username, type, created_at) VALUES(?, ?, ?, ?, ?, ?)',
      chat.id,
      ownerId,
      chat.title ?? null,
      chat.username ?? null,
      chat.type,
      now(),
    );
    created = true;
  } else if (ch.removed) {
    run('UPDATE channels SET removed = 0, active = 1, owner_id = ?, invite_link = NULL WHERE id = ?', ownerId, ch.id);
    created = true;
  }
  ch = byChat(chat.id);
  update(ch.id, {
    title: chat.title ?? ch.title,
    username: chat.username ?? null,
    type: chat.type,
    bot_ok: rights.isAdmin && rights.canInvite ? 1 : 0,
    can_ban: rights.canBan ? 1 : 0,
  });
  if (rights.canInvite) await ensureLinkLogged(telegram, byChat(chat.id));
  return { channel: byChat(chat.id), rights, created, foreign: false };
}

async function recheck(telegram, ch) {
  const chat = await telegram.getChat(ch.chat_id).catch(() => null);
  const rights = await checkRights(telegram, ch.chat_id);
  update(ch.id, {
    title: chat?.title ?? ch.title,
    username: chat?.username ?? null,
    bot_ok: rights.isAdmin && rights.canInvite ? 1 : 0,
    can_ban: rights.canBan ? 1 : 0,
  });
  if (rights.canInvite) await ensureLinkLogged(telegram, getChannel(ch.id));
  return { channel: getChannel(ch.id), rights };
}

/** Channel accepts new subscribers: connected, rights OK, not paused, owner admin not blocked. */
const usable = (ch) => Boolean(ch && !ch.removed && ch.active && ch.bot_ok && isAdmin(ch.owner_id));

/** Public link to open the channel if it has a username. */
const publicLink = (ch) => (ch.username ? `https://t.me/${ch.username}` : null);

module.exports = {
  getChannel,
  byChat,
  captions,
  setCaption,
  update,
  plans,
  getPlan,
  addPlan,
  ownedBy,
  canManage,
  checkRights,
  ensureInviteLink,
  ensureLinkLogged,
  registerChat,
  recheck,
  publicLink,
  usable,
};
