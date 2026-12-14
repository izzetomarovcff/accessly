// Notification preferences (n:*): admins pick channel events, the owner also platform-wide events.
const { Composer } = require('telegraf');
const { btn, kb, show, onOff } = require('../ui');
const notify = require('../services/notify');

const bot = new Composer();

function screen(ctx) {
  if (ctx.role !== 'owner' && ctx.role !== 'admin') return;
  const id = ctx.from.id;
  const row = (ev) => [btn(`${onOff(notify.enabled(id, ev))} ${ctx.t(`nt_${ev}`)}`, `n:t:${ev}`)];
  const rows = notify.ADMIN_EVENTS.map(row);
  let text = ctx.t('notif_screen');
  if (ctx.role === 'owner') {
    rows.push(...notify.OWNER_EVENTS.map(row));
    text += `\n\n${ctx.t('notif_owner_hint')}`;
  }
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, text, kb(rows));
}

bot.action('n:menu', screen);
bot.command('notifications', screen);
bot.action(/^n:t:([a-z_]+)$/, (ctx) => {
  const ev = ctx.match[1];
  const allowed = [...notify.ADMIN_EVENTS, ...(ctx.role === 'owner' ? notify.OWNER_EVENTS : [])];
  if ((ctx.role !== 'owner' && ctx.role !== 'admin') || !allowed.includes(ev)) return ctx.answerCbQuery();
  notify.toggle(ctx.from.id, ev);
  return screen(ctx);
});

module.exports = { composer: bot };
