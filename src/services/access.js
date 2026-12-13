// Letting a user into a channel: approve their pending join request, or hand out a one-time invite link.
const { get, all, run } = require('../db');
const { now, DAY, esc } = require('../utils');
const { t } = require('../i18n');
const { url, kb, show, safeSend } = require('../ui');
const channels = require('./channels');

async function isMember(telegram, chatId, userId) {
  try {
    const m = await telegram.getChatMember(chatId, userId);
    return ['member', 'administrator', 'creator'].includes(m.status) || (m.status === 'restricted' && m.is_member);
  } catch {
    return false;
  }
}

/** Returns { status: 'approved' | 'member' | 'link' | 'failed', link? } */
async function grant(telegram, userId, ch) {
  const jr = get(`SELECT * FROM join_requests WHERE channel_id = ? AND user_id = ? AND status = 'pending'`, ch.id, userId);
  if (jr) {
    try {
      await telegram.approveChatJoinRequest(ch.chat_id, userId);
      run(`UPDATE join_requests SET status = 'approved', updated_at = ? WHERE channel_id = ? AND user_id = ?`, now(), ch.id, userId);
      return { status: 'approved' };
    } catch (e) {
      const d = e?.description || '';
      run(`UPDATE join_requests SET status = 'gone', updated_at = ? WHERE channel_id = ? AND user_id = ?`, now(), ch.id, userId);
      if (/USER_ALREADY_PARTICIPANT/i.test(d)) return { status: 'member' };
    }
  }
  if (await isMember(telegram, ch.chat_id, userId)) return { status: 'member' };
  try {
    // The user may be banned from an earlier expiry: lift it so the link works.
    await telegram.unbanChatMember(ch.chat_id, userId, { only_if_banned: true }).catch(() => {});
    // Only one personal link per user and channel is valid at a time.
    for (const old of all(`SELECT link FROM invite_links WHERE channel_id = ? AND user_id = ? AND status = 'active'`, ch.id, userId)) {
      await telegram.revokeChatInviteLink(ch.chat_id, old.link).catch(() => {});
    }
    run(`UPDATE invite_links SET status = 'revoked' WHERE channel_id = ? AND user_id = ? AND status = 'active'`, ch.id, userId);
    const link = await telegram.createChatInviteLink(ch.chat_id, {
      name: `u${userId}`.slice(0, 32),
      member_limit: 1,
      expire_date: now() + DAY,
    });
    run('INSERT OR REPLACE INTO invite_links(link, channel_id, user_id, created_at) VALUES(?, ?, ?, ?)', link.invite_link, ch.id, userId, now());
    return { status: 'link', link: link.invite_link };
  } catch {
    return { status: 'failed' };
  }
}

function message(lang, ch, result) {
  const title = esc(ch.title);
  const open = channels.publicLink(ch);
  if (result.status === 'approved' || result.status === 'member') {
    return { text: t(lang, 'access_granted', { title }), markup: open ? kb([[url(t(lang, 'btn_open_channel'), open)]]) : {} };
  }
  if (result.status === 'link') {
    return { text: t(lang, 'access_link', { title }), markup: kb([[url(t(lang, 'btn_join_now'), result.link)]]) };
  }
  return { text: t(lang, 'access_failed', { title }), markup: {} };
}

/**
 * Grants access and tells the user. When ctx is a button press, the message is edited in place
 * (works even if the user never started the bot), otherwise a new message is sent.
 */
async function deliver(telegram, userId, ch, lang, { ctx = null, prefix = '' } = {}) {
  const result = await grant(telegram, userId, ch);
  const msg = message(lang, ch, result);
  const text = prefix ? `${prefix}\n\n${msg.text}` : msg.text;
  if (ctx?.callbackQuery && ctx.from?.id === userId) await show(ctx, text, msg.markup);
  else await safeSend(telegram, userId, text, msg.markup);
  return result;
}

/** Removes a user from a channel without a permanent ban (so they can request again later). */
async function kick(telegram, ch, userId) {
  try {
    const m = await telegram.getChatMember(ch.chat_id, userId);
    if (['administrator', 'creator'].includes(m.status)) return false;
    if (!['member', 'restricted'].includes(m.status)) return false;
    await telegram.banChatMember(ch.chat_id, userId, { until_date: now() + 60 });
    await telegram.unbanChatMember(ch.chat_id, userId, { only_if_banned: true }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

module.exports = { grant, deliver, message, kick, isMember };
