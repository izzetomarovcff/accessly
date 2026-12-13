// Updates that don't come from buttons: bot added/removed in chats, join requests, payments.
const { Composer } = require('telegraf');
const { message } = require('telegraf/filters');
const { get, run } = require('../db');
const { OWNER_ID } = require('../config');
const { now, esc, mention } = require('../utils');
const { t } = require('../i18n');
const { btn, kb, safeSend } = require('../ui');
const users = require('../services/users');
const channels = require('../services/channels');
const offer = require('../services/offer');
const subs = require('../services/subs');
const access = require('../services/access');
const payments = require('../services/payments');

const bot = new Composer();

// ---------- bot status in chats ----------
bot.on('my_chat_member', async (ctx) => {
  const upd = ctx.myChatMember;
  const chat = upd.chat;
  const status = upd.new_chat_member.status;

  if (chat.type === 'private') {
    run('UPDATE users SET blocked_bot = ? WHERE id = ?', status === 'kicked' ? 1 : 0, chat.id);
    return;
  }
  if (!['channel', 'supergroup', 'group'].includes(chat.type)) return;

  const existing = channels.byChat(chat.id);
  const from = upd.from;

  if (status === 'administrator') {
    if (existing && !existing.removed) {
      // Already connected: rights changed or re-added — re-check and tell the channel's admin.
      const wasOk = existing.bot_ok;
      const { channel } = await channels.recheck(ctx.telegram, existing);
      if (wasOk !== channel.bot_ok || upd.old_chat_member.status !== 'administrator') await notifyStatus(ctx.telegram, channel);
      return;
    }
    if (!users.isAdmin(from.id)) {
      // Someone who hasn't bought access tried to connect a chat.
      await safeSend(ctx.telegram, from.id, t(users.langOf(from.id), 'not_authorized_channel'));
      const ol = users.langOf(OWNER_ID);
      await safeSend(
        ctx.telegram,
        OWNER_ID,
        t(ol, 'owner_unauthorized_add', { user: mention(users.getUser(from.id) || from), title: esc(chat.title) }),
        kb([[btn(t(ol, 'btn_make_admin'), `o:mk:${from.id}`)]]),
      );
      await ctx.telegram.leaveChat(chat.id).catch(() => {});
      return;
    }
    const { channel } = await channels.registerChat(ctx.telegram, chat, from.id);
    await notifyStatus(ctx.telegram, channel, true);
    return;
  }

  // Bot demoted or removed
  if (existing && !existing.removed) {
    channels.update(existing.id, { bot_ok: 0, can_ban: 0, ...(status === 'left' || status === 'kicked' ? { invite_link: null } : {}) });
    const lang = users.langOf(existing.owner_id);
    await safeSend(ctx.telegram, existing.owner_id, t(lang, 'bot_lost_rights', { title: esc(existing.title) }), kb([[btn(t(lang, 'btn_open_settings'), `c:v:${existing.id}`)]]));
  }
});

async function notifyStatus(telegram, ch, isNew = false) {
  const { connectionReport } = require('./channel');
  const { text, markup } = connectionReport(users.langOf(ch.owner_id), ch, isNew);
  await safeSend(telegram, ch.owner_id, text, markup);
}

// ---------- personal one-time links: only the intended user may use them ----------
bot.on('chat_member', async (ctx) => {
  const upd = ctx.chatMember;
  const joined = ['member', 'restricted'].includes(upd.new_chat_member.status) && ['left', 'kicked'].includes(upd.old_chat_member.status);
  if (!joined || !upd.invite_link?.invite_link) return;
  const rec = get(`SELECT * FROM invite_links WHERE link = ?`, upd.invite_link.invite_link);
  if (!rec) return;
  const ch = channels.getChannel(rec.channel_id);
  if (!ch || ch.removed) return;
  const joiner = upd.new_chat_member.user;
  const ok = joiner.id === rec.user_id || Boolean(subs.activeSub(joiner.id, ch.id));
  run(`UPDATE invite_links SET status = ?, used_by = ?, used_at = ? WHERE link = ?`, ok ? 'used' : 'abused', joiner.id, now(), rec.link);
  await ctx.telegram.revokeChatInviteLink(ch.chat_id, rec.link).catch(() => {});
  if (ok) return;

  // Someone else used the link: remove them and give the rightful user a fresh link.
  await access.kick(ctx.telegram, ch, joiner.id);
  if (subs.activeSub(rec.user_id, ch.id)) {
    const lang = users.langOf(rec.user_id);
    await access.deliver(ctx.telegram, rec.user_id, ch, lang, { prefix: t(lang, 'link_used_by_other', { title: esc(ch.title) }) });
  }
});

// ---------- join requests ----------
bot.on('chat_join_request', async (ctx) => {
  const r = ctx.chatJoinRequest;
  const ch = channels.byChat(r.chat.id);
  if (!channels.usable(ch)) return;
  const ts = now();
  run(
    `INSERT INTO join_requests(channel_id, user_id, status, created_at, updated_at) VALUES(?, ?, 'pending', ?, ?)
     ON CONFLICT(channel_id, user_id) DO UPDATE SET status = 'pending', updated_at = excluded.updated_at`,
    ch.id,
    r.from.id,
    ts,
    ts,
  );
  users.setInvited(r.from.id);

  // Already paid (e.g. left and came back) → let them in right away.
  if (subs.activeSub(r.from.id, ch.id)) return access.deliver(ctx.telegram, r.from.id, ch, ctx.lang);

  try {
    await offer.send(ctx.telegram, r.user_chat_id || r.from.id, ch, ctx.lang);
  } catch (e) {
    console.error('offer send', e.description || e.message);
  }
});

// ---------- Telegram Stars ----------
bot.on('pre_checkout_query', async (ctx) => {
  const q = ctx.preCheckoutQuery;
  const m = /^p(\d+)$/.exec(q.invoice_payload || '');
  const p = m && payments.getPayment(Number(m[1]));
  const ch = p && channels.getChannel(p.channel_id);
  const ok =
    p &&
    ['pending', 'expired'].includes(p.status) &&
    p.method === 'stars' &&
    q.currency === 'XTR' &&
    q.total_amount === p.amount &&
    p.user_id === q.from.id &&
    ch &&
    !ch.removed;
  return ctx.answerPreCheckoutQuery(Boolean(ok), ok ? undefined : ctx.t('pay_invalid'));
});

bot.on(message('successful_payment'), async (ctx) => {
  const sp = ctx.message.successful_payment;
  const m = /^p(\d+)$/.exec(sp.invoice_payload || '');
  if (!m) return;
  const done = payments.markPaid(Number(m[1]), { externalId: sp.telegram_payment_charge_id, asset: 'XTR' });
  if (done) await payments.fulfil(ctx.telegram, done);
});

module.exports = { composer: bot, notifyStatus };
