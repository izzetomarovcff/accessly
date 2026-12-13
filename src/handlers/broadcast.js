// Broadcasts (b:*): the owner can message any audience, admins — subscribers of their own channels.
const { Composer } = require('telegraf');
const { btn, kb, show, safeSend } = require('../ui');
const users = require('../services/users');
const channels = require('../services/channels');
const broadcast = require('../services/broadcast');
const states = require('./states');

const bot = new Composer();

function allowed(ctx, target) {
  if (ctx.role === 'owner') return true;
  if (ctx.role !== 'admin') return false;
  if (target === 'mine') return true;
  const m = /^ch:(\d+)$/.exec(target);
  return Boolean(m && channels.canManage(ctx.from.id, channels.getChannel(Number(m[1]))));
}

function targetsScreen(ctx) {
  if (ctx.role !== 'owner' && ctx.role !== 'admin') return;
  users.clearState(ctx.from.id);
  const rows = [];
  if (ctx.role === 'owner') {
    rows.push([btn(ctx.t('bc_all'), 'b:t:all'), btn(ctx.t('bc_admins'), 'b:t:admins')]);
    rows.push([btn(ctx.t('bc_subs'), 'b:t:subs'), btn(ctx.t('bc_guests'), 'b:t:guests')]);
  }
  rows.push([btn(ctx.t('bc_mine'), 'b:t:mine')]);
  for (const c of channels.ownedBy(ctx.from.id).slice(0, 20)) rows.push([btn(`📢 ${c.title}`, `b:t:ch:${c.id}`)]);
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, ctx.t('bc_choose'), kb(rows));
}
bot.action(['o:bc', 'a:bc'], targetsScreen);
bot.command('broadcast', targetsScreen);

bot.action(/^b:t:(all|admins|subs|guests|mine|ch:\d+)$/, (ctx) => {
  const target = ctx.match[1];
  if (!allowed(ctx, target)) return ctx.answerCbQuery(ctx.t('no_access'), { show_alert: true });
  const n = broadcast.audience(target, ctx.from.id).length;
  return states.ask(ctx, ctx.t('bc_prompt', { n }), { k: 'bc', target });
});

states.register(
  'bc',
  (ctx, st) => {
    if (!allowed(ctx, st.target)) return;
    const n = broadcast.audience(st.target, ctx.from.id).length;
    users.setState(ctx.from.id, { k: 'bc_ready', target: st.target, chat: ctx.chat.id, mid: ctx.message.message_id });
    return ctx.reply(ctx.t('bc_confirm', { n }), { parse_mode: 'HTML', ...kb([[btn(ctx.t('btn_send'), 'b:go')], [btn(ctx.t('btn_cancel'), 'x')]]) });
  },
  'admin',
);

bot.action('b:go', (ctx) => {
  const st = users.getState(ctx.from.id);
  if (!st || st.k !== 'bc_ready' || !allowed(ctx, st.target)) return ctx.answerCbQuery(ctx.t('bc_expired'), { show_alert: true });
  users.clearState(ctx.from.id);
  const ids = broadcast.audience(st.target, ctx.from.id);
  const t = ctx.t;
  broadcast.run(ctx.telegram, ids, st.chat, st.mid, ({ sent, failed }) =>
    safeSend(ctx.telegram, ctx.from.id, t('bc_done', { sent, failed, total: ids.length })),
  );
  return show(ctx, ctx.t('bc_started', { n: ids.length }), kb([[btn(ctx.t('btn_back'), 'home')]]));
});

module.exports = { composer: bot };
