// Subscriber-facing screens (u:*): my subscriptions, invite friends.
const { Composer } = require('telegraf');
const { all } = require('../db');
const { esc, fmtDate } = require('../utils');
const { btn, kb, show } = require('../ui');
const channels = require('../services/channels');
const subs = require('../services/subs');
const access = require('../services/access');

const bot = new Composer();

function subsScreen(ctx) {
  const list = subs.userSubs(ctx.from.id);
  if (!list.length) return show(ctx, ctx.t('subs_empty'), kb([[btn(ctx.t('btn_back'), 'home')]]));
  const ts = Math.floor(Date.now() / 1000);
  const lines = list.map((s) => {
    const active = s.status === 'active' && (!s.expires_at || s.expires_at > ts);
    const until = s.expires_at ? fmtDate(s.expires_at) : ctx.t('dur_forever');
    return `${active ? '🟢' : s.status === 'grace' ? '🟡' : '⚪️'} <b>${esc(s.title)}</b>\n   ${ctx.t(active ? 'sub_until' : 'sub_ended', { date: until })}`;
  });
  const rows = list.map((s) => [btn(`${s.title}`, `u:s:${s.id}`)]);
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, `${ctx.t('subs_title')}\n\n${lines.join('\n\n')}`, kb(rows));
}
bot.action('u:subs', subsScreen);
bot.command('subscriptions', subsScreen);

bot.action(/^u:s:(\d+)$/, (ctx) => {
  const s = subs.getSub(Number(ctx.match[1]));
  if (!s || s.user_id !== ctx.from.id) return ctx.answerCbQuery();
  const ch = channels.getChannel(s.channel_id);
  if (!ch) return ctx.answerCbQuery();
  const active = s.status === 'active' && (!s.expires_at || s.expires_at > Math.floor(Date.now() / 1000));
  const rows = [];
  if (active) rows.push([btn(ctx.t('btn_get_link'), `u:gl:${s.id}`)]);
  if (channels.usable(ch)) rows.push([btn(ctx.t(active ? 'btn_extend' : 'btn_renew'), `j:r:${ch.id}`)]);
  rows.push([btn(ctx.t('btn_back'), 'u:subs')]);
  return show(
    ctx,
    ctx.t('sub_view', {
      title: esc(ch.title),
      status: ctx.t(active ? 'sub_active' : 'sub_inactive'),
      since: fmtDate(s.starts_at),
      until: s.expires_at ? fmtDate(s.expires_at) : ctx.t('dur_forever'),
      source: ctx.t(`src_${s.source}`),
    }),
    kb(rows),
  );
});

bot.action(/^u:gl:(\d+)$/, async (ctx) => {
  const s = subs.getSub(Number(ctx.match[1]));
  if (!s || s.user_id !== ctx.from.id) return ctx.answerCbQuery();
  const ch = channels.getChannel(s.channel_id);
  if (!subs.activeSub(ctx.from.id, s.channel_id) || !ch || ch.removed) return ctx.answerCbQuery(ctx.t('sub_inactive'), { show_alert: true });
  if (await access.isMember(ctx.telegram, ch.chat_id, ctx.from.id)) return ctx.answerCbQuery(ctx.t('already_member'), { show_alert: true });
  return access.deliver(ctx.telegram, ctx.from.id, ch, ctx.lang, { ctx });
});

// Invite friends: channels the user has interacted with that have the referral program on.
function inviteScreen(ctx) {
  const list = all(
    `SELECT DISTINCT c.* FROM channels c
     WHERE c.removed = 0 AND c.ref_enabled = 1 AND c.active = 1 AND (
       c.id IN (SELECT channel_id FROM join_requests WHERE user_id = ?) OR
       c.id IN (SELECT channel_id FROM subscriptions WHERE user_id = ?) OR
       c.id IN (SELECT channel_id FROM referrals WHERE invitee_id = ? OR inviter_id = ?))`,
    ctx.from.id,
    ctx.from.id,
    ctx.from.id,
    ctx.from.id,
  ).filter(channels.usable);
  if (!list.length) return show(ctx, ctx.t('invite_empty'), kb([[btn(ctx.t('btn_back'), 'home')]]));
  const rows = list.map((c) => [btn(`🎁 ${c.title}`, `j:f:${c.id}`)]);
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, ctx.t('invite_choose'), kb(rows));
}
bot.action('u:inv', inviteScreen);
bot.command('invite', inviteScreen);

module.exports = { composer: bot };
