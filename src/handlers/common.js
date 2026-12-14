// /start, home screens per role, language picker, help, cancel.
const { Composer } = require('telegraf');
const settings = require('../settings');
const runtime = require('../runtime');
const { OWNER_ID } = require('../config');
const { val, run } = require('../db');
const { now, esc, usd, mention, chunk, displayName } = require('../utils');
const { t, enabledLangs, langLabel } = require('../i18n');
const { btn, url, kb, show, safeSend } = require('../ui');
const users = require('../services/users');
const channels = require('../services/channels');
const offer = require('../services/offer');
const referrals = require('../services/referrals');
const finance = require('../services/finance');
const commands = require('../services/commands');
const ads = require('../services/ads');

const bot = new Composer();

/** t.me link of the owner, or null when the owner has no username (tg://user buttons can fail on privacy). */
function ownerContactUrl() {
  const u = (settings.getSetting('owner_contact') || runtime.ownerUsername || '').replace(/^@/, '').trim();
  return u ? `https://t.me/${u}` : null;
}

/** Shows whether the user gets ads; pressing it switches. */
const adsToggle = (ctx) => btn(ctx.t(ads.isOptedOut(ctx.from.id) ? 'btn_ads_state_off' : 'btn_ads_state_on'), 'ad:tg');

async function ownerHome(ctx) {
  const ts = Math.floor(Date.now() / 1000);
  const stats = {
    users: val('SELECT COUNT(*) AS c FROM users'),
    admins: val('SELECT COUNT(*) AS c FROM admins WHERE active = 1'),
    channels: val('SELECT COUNT(*) AS c FROM channels WHERE removed = 0'),
    subs: val(`SELECT COUNT(*) AS c FROM subscriptions WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)`, ts),
  };
  const wd = val(`SELECT COUNT(*) AS c FROM withdrawals WHERE status = 'pending'`);
  const text = ctx.t('owner_panel', { name: esc(ctx.from.first_name), ...stats, pending: wd });
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_stats'), 'o:stats'), btn(ctx.t('btn_admins'), 'o:admins:0')],
      [btn(ctx.t('btn_all_channels'), 'o:chans:0'), btn(ctx.t('btn_withdrawals', { n: wd }), 'o:wd:0')],
      [btn(ctx.t('btn_users'), 'o:users'), btn(ctx.t('btn_broadcast'), 'o:bc')],
      [btn(ctx.t('btn_my_channels'), 'a:ch:0'), btn(ctx.t('btn_add_channel'), 'a:add')],
      [btn(ctx.t('btn_settings'), 'o:set'), btn(ctx.t('btn_notifications'), 'n:menu')],
      [btn(ctx.t('btn_ads'), 'ad:menu'), btn(ctx.t('btn_language'), 'l:menu')],
    ]),
  );
}

async function adminHome(ctx) {
  const mine = channels.ownedBy(ctx.from.id);
  const b = finance.balance(ctx.from.id);
  const subs = val(
    `SELECT COUNT(*) AS c FROM subscriptions s JOIN channels c ON c.id = s.channel_id
     WHERE c.owner_id = ? AND c.removed = 0 AND s.status = 'active' AND (s.expires_at IS NULL OR s.expires_at > ?)`,
    ctx.from.id,
    Math.floor(Date.now() / 1000),
  );
  const text = ctx.t('admin_panel', { name: esc(ctx.from.first_name), channels: mine.length, subs, balance: usd(b.available) });
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_my_channels'), 'a:ch:0'), btn(ctx.t('btn_add_channel'), 'a:add')],
      [btn(ctx.t('btn_stats'), 'a:stats'), btn(ctx.t('btn_balance'), 'a:bal')],
      [btn(ctx.t('btn_broadcast'), 'a:bc'), btn(ctx.t('btn_notifications'), 'n:menu')],
      [btn(ctx.t('btn_ads'), 'ad:menu'), btn(ctx.t('btn_language'), 'l:menu')],
      [btn(ctx.t('btn_help'), 'help')],
    ]),
  );
}

async function userHome(ctx) {
  return show(
    ctx,
    ctx.t('user_home', { name: esc(ctx.from.first_name) }),
    kb([
      [btn(ctx.t('btn_my_subs'), 'u:subs'), btn(ctx.t('btn_invite'), 'u:inv')],
      [btn(ctx.t('btn_language'), 'l:menu'), btn(ctx.t('btn_help'), 'help')],
      [adsToggle(ctx)],
    ]),
  );
}

async function guestHome(ctx) {
  const custom = settings.json('sales_text');
  const text = custom[ctx.lang] || custom.default || ctx.t('sales_default', { name: esc(ctx.from.first_name) });
  const contact = ownerContactUrl();
  return show(
    ctx,
    text,
    kb([
      contact ? [url(ctx.t('btn_contact_owner'), contact)] : null,
      [btn(ctx.t('btn_request_access'), 'g:req')],
      [btn(ctx.t('btn_language'), 'l:menu'), adsToggle(ctx)],
    ]),
  );
}

function home(ctx) {
  if (ctx.user) users.clearState(ctx.from.id);
  if (ctx.role === 'owner') return ownerHome(ctx);
  if (ctx.role === 'admin') return adminHome(ctx);
  if (ctx.role === 'user') return userHome(ctx);
  return guestHome(ctx);
}

// ---------- /start with deep links ----------
bot.start(async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  users.clearState(ctx.from.id);
  const payload = ctx.payload || '';

  let m = payload.match(/^r(\d+)_(\d+)$/);
  if (m) {
    const ch = channels.getChannel(Number(m[1]));
    if (channels.usable(ch)) {
      users.setInvited(ctx.from.id);
      if (ctx.isNewUser) await referrals.register(ctx.telegram, ch, Number(m[2]), ctx.user).catch((e) => console.error('ref', e));
      return offer.send(ctx.telegram, ctx.chat.id, ch, ctx.lang);
    }
  }
  m = payload.match(/^c(\d+)$/);
  if (m) {
    const ch = channels.getChannel(Number(m[1]));
    if (channels.usable(ch)) {
      users.setInvited(ctx.from.id);
      return offer.send(ctx.telegram, ctx.chat.id, ch, ctx.lang);
    }
  }
  if (payload === 'add' && (ctx.role === 'admin' || ctx.role === 'owner')) {
    return require('./admin').addChannelScreen(ctx);
  }
  ctx.role = users.roleOf(users.getUser(ctx.from.id));
  await commands.applyFor(ctx.telegram, ctx.from.id).catch(() => {});
  return home(ctx);
});

bot.command(['panel', 'menu'], (ctx) => home(ctx));
bot.command('cancel', (ctx) => home(ctx));
bot.action('home', (ctx) => home(ctx));
bot.action('x', (ctx) => home(ctx));
bot.action('noop', (ctx) => ctx.answerCbQuery());

// ---------- language ----------
function langMenu(ctx) {
  const rows = chunk(
    enabledLangs().map((c) => btn(`${c === ctx.lang ? '✅ ' : ''}${langLabel(c)}`, `l:s:${c}`)),
    2,
  );
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, ctx.t('choose_language'), kb(rows));
}
bot.command('language', langMenu);
bot.action('l:menu', langMenu);
bot.action(/^l:s:([a-z]{2})$/, async (ctx) => {
  const code = ctx.match[1];
  if (!enabledLangs().includes(code)) return ctx.answerCbQuery();
  users.setLang(ctx.from.id, code);
  ctx.lang = code;
  ctx.t = (k, p) => t(code, k, p);
  await ctx.answerCbQuery(t(code, 'language_set'));
  await commands.applyFor(ctx.telegram, ctx.from.id);
  return home(ctx);
});

// ---------- help ----------
function help(ctx) {
  const key = { owner: 'help_owner', admin: 'help_admin', user: 'help_user', guest: 'help_guest' }[ctx.role];
  return show(ctx, ctx.t(key), kb([[btn(ctx.t('btn_back'), 'home')]]));
}
bot.help(help);
bot.action('help', help);

// ---------- guest: request to buy access ----------
bot.action('g:req', async (ctx) => {
  const last = val('SELECT created_at FROM access_requests WHERE user_id = ?', ctx.from.id);
  if (last && now() - last < 86400) return ctx.answerCbQuery(ctx.t('request_already'), { show_alert: true });
  run(
    'INSERT INTO access_requests(user_id, created_at) VALUES(?, ?) ON CONFLICT(user_id) DO UPDATE SET created_at = excluded.created_at',
    ctx.from.id,
    now(),
  );
  const ol = users.langOf(OWNER_ID);
  await safeSend(
    ctx.telegram,
    OWNER_ID,
    t(ol, 'owner_access_request', { user: mention(ctx.user), lang: langLabel(ctx.lang) }),
    kb([[btn(t(ol, 'btn_make_admin'), `o:mk:${ctx.from.id}`)]]),
  );
  return ctx.answerCbQuery(ctx.t('request_sent'), { show_alert: true });
});

module.exports = { composer: bot, home, ownerHome, adminHome, userHome, guestHome, help, langMenu, ownerContactUrl, displayName };
