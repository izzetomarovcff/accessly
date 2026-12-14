// Super-admin panel (o:*): statistics, admins, all channels, withdrawals, users, global settings.
const { Composer } = require('telegraf');
const settings = require('../settings');
const { OWNER_ID, PAGE_SIZE } = require('../config');
const { all, run, val } = require('../db');
const { now, DAY, esc, usd, fmtDate, mention, parseNum, entitiesToHtml, chunk } = require('../utils');
const { t, LANGS, enabledLangs, defaultLang, langLabel } = require('../i18n');
const { btn, kb, show, pager, safeSend, onOff, HTML } = require('../ui');
const users = require('../services/users');
const finance = require('../services/finance');
const crypto = require('../services/cryptopay');
const commands = require('../services/commands');
const system = require('../services/system');
const states = require('./states');

const bot = new Composer();
// Everything here is owner-only.
bot.use((ctx, next) => (ctx.role === 'owner' ? next() : ctx.callbackQuery?.data?.startsWith('o:') ? ctx.answerCbQuery(ctx.t('no_access')) : next()));
const owner = (fn) => (ctx, next) => (ctx.role === 'owner' ? fn(ctx, next) : next());

// ---------- statistics ----------
function ownerStats(ctx) {
  const ts = now();
  const q = (sql, ...p) => val(sql, ...p) || 0;
  const rev = (from) => usd(q('SELECT COALESCE(SUM(gross), 0) AS s FROM earnings WHERE created_at > ?', from));
  const owed =
    q(`SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id != ?`, OWNER_ID) -
    q(`SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE status = 'paid'`) +
    q(`SELECT COALESCE(SUM(amount), 0) AS s FROM ad_ledger WHERE source = 'earnings'`);
  const text = ctx.t('owner_stats', {
    users: q('SELECT COUNT(*) AS c FROM users'),
    today: q('SELECT COUNT(*) AS c FROM users WHERE created_at > ?', ts - DAY),
    week: q('SELECT COUNT(*) AS c FROM users WHERE created_at > ?', ts - 7 * DAY),
    blocked: q('SELECT COUNT(*) AS c FROM users WHERE blocked_bot = 1'),
    admins: q('SELECT COUNT(*) AS c FROM admins WHERE active = 1'),
    channels: q('SELECT COUNT(*) AS c FROM channels WHERE removed = 0'),
    channels_ok: q('SELECT COUNT(*) AS c FROM channels WHERE removed = 0 AND bot_ok = 1 AND active = 1'),
    subs: q(`SELECT COUNT(*) AS c FROM subscriptions WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)`, ts),
    requests: q('SELECT COUNT(*) AS c FROM join_requests'),
    pending_req: q(`SELECT COUNT(*) AS c FROM join_requests WHERE status = 'pending'`),
    rev_today: rev(ts - DAY),
    rev_week: rev(ts - 7 * DAY),
    rev_month: rev(ts - 30 * DAY),
    rev_all: rev(0),
    stars: q(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE status = 'paid' AND method = 'stars'`),
    crypto: usd(q(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE status = 'paid' AND method = 'crypto'`)),
    commission: usd(q('SELECT COALESCE(SUM(commission), 0) AS s FROM earnings')),
    wd_pending: usd(q(`SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE status = 'pending'`)),
    wd_paid: usd(q(`SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE status = 'paid'`)),
    owed: usd(Math.max(0, owed)),
  });
  return show(ctx, text, kb([[btn(ctx.t('btn_refresh'), 'o:stats'), btn(ctx.t('btn_system'), 'o:sys')], [btn(ctx.t('btn_back'), 'home')]]));
}
bot.action('o:stats', ownerStats);

// ---------- technical system status ----------
async function systemScreen(ctx, extra = '') {
  users.clearState(ctx.from.id);
  const s = await system.collect(ctx.telegram);
  const text = ctx.t('system_screen', Object.fromEntries(Object.entries(s).map(([k, v]) => [k, esc(v)]))) + extra;
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_refresh'), 'o:sys'), btn(ctx.t('btn_db_check'), 'o:sysdb')],
      [btn(ctx.t('btn_back'), 'o:stats')],
    ]),
  );
}
bot.action('o:sys', (ctx) => systemScreen(ctx));
bot.command('system', owner((ctx) => systemScreen(ctx)));
bot.action('o:sysdb', (ctx) => {
  const r = system.checkDb();
  const line = ctx.t(r.ok ? 'sys_db_ok' : 'sys_db_bad', { ms: r.ms, result: esc(r.result) });
  return systemScreen(ctx, `\n\n${line}`);
});

// ---------- admins ----------
function adminsList(ctx, page = 0) {
  users.clearState(ctx.from.id);
  const total = val('SELECT COUNT(*) AS c FROM admins') || 0;
  const list = users.listAdmins(PAGE_SIZE, page * PAGE_SIZE);
  const rows = list.map((a) => [
    btn(`${a.active ? '🟢' : '🚫'} ${[a.first_name, a.last_name].filter(Boolean).join(' ') || a.username || a.user_id} · ${a.channels} 📢`, `o:ad:${a.user_id}`),
  ]);
  rows.push(pager(page, total, 'o:admins:'));
  rows.push([btn(ctx.t('btn_add_admin'), 'o:adadd')]);
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, ctx.t('admins_screen', { n: total }), kb(rows));
}
bot.action(/^o:admins:(\d+)$/, (ctx) => adminsList(ctx, Number(ctx.match[1])));
bot.command('admins', owner((ctx) => adminsList(ctx, 0)));

function adminCard(ctx, uid) {
  users.clearState(ctx.from.id);
  const a = users.getAdmin(uid);
  if (!a) return ctx.answerCbQuery(ctx.t('not_found'), { show_alert: true });
  const u = users.getUser(uid) || { id: uid };
  const b = finance.balance(uid);
  const text = ctx.t('admin_card', {
    user: mention(u),
    status: ctx.t(a.active ? 'status_active' : 'status_blocked'),
    since: fmtDate(a.created_at),
    channels: val('SELECT COUNT(*) AS c FROM channels WHERE owner_id = ? AND removed = 0', uid) || 0,
    commission: a.commission === null ? `${settings.num('commission')}% (${ctx.t('default')})` : `${a.commission}%`,
    gross: usd(b.gross),
    net: usd(b.earned),
    available: usd(b.available),
    pending: usd(b.pending),
    paid: usd(b.paid),
    wallet: a.wallet ? `<code>${esc(a.wallet)}</code>` : '—',
  });
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_commission'), `o:adc:${uid}`), btn(ctx.t(a.active ? 'btn_block' : 'btn_unblock'), `o:adb:${uid}`)],
      [btn(ctx.t('btn_channels'), `o:adch:${uid}`)],
      [btn(ctx.t('btn_back'), 'o:admins:0')],
    ]),
  );
}
bot.action(/^o:ad:(\d+)$/, (ctx) => adminCard(ctx, Number(ctx.match[1])));

bot.action(/^o:adb:(\d+)$/, async (ctx) => {
  const uid = Number(ctx.match[1]);
  run('UPDATE admins SET active = 1 - active WHERE user_id = ?', uid);
  await commands.applyFor(ctx.telegram, uid);
  const a = users.getAdmin(uid);
  await safeSend(ctx.telegram, uid, t(users.langOf(uid), a.active ? 'you_unblocked' : 'you_blocked'));
  return adminCard(ctx, uid);
});

bot.action(/^o:adch:(\d+)$/, (ctx) => {
  const uid = Number(ctx.match[1]);
  const list = all('SELECT * FROM channels WHERE owner_id = ? AND removed = 0 ORDER BY id DESC LIMIT 40', uid);
  const rows = list.map((c) => [btn(`${c.bot_ok && c.active ? '🟢' : '🔴'} ${c.title}`, `c:v:${c.id}`)]);
  rows.push([btn(ctx.t('btn_back'), `o:ad:${uid}`)]);
  return show(ctx, ctx.t('admin_channels', { n: list.length }), kb(rows));
});

bot.action(/^o:adc:(\d+)$/, (ctx) => {
  const uid = Number(ctx.match[1]);
  return states.ask(ctx, ctx.t('commission_prompt', { def: settings.num('commission') }), { k: 'adm_comm', uid }, [
    [btn(ctx.t('btn_use_default'), `o:adcd:${uid}`)],
    [btn(ctx.t('btn_back'), `o:ad:${uid}`)],
  ]);
});
bot.action(/^o:adcd:(\d+)$/, (ctx) => {
  const uid = Number(ctx.match[1]);
  run('UPDATE admins SET commission = NULL WHERE user_id = ?', uid);
  return adminCard(ctx, uid);
});
states.register(
  'adm_comm',
  async (ctx, st) => {
    const n = parseNum(ctx.message.text);
    if (Number.isNaN(n) || n < 0 || n > 100) return ctx.reply(ctx.t('invalid_percent'));
    run('UPDATE admins SET commission = ? WHERE user_id = ?', n, st.uid);
    await ctx.reply(ctx.t('saved'));
    return adminCard(ctx, st.uid);
  },
  'owner',
);

async function makeAdmin(ctx, target) {
  users.addAdmin(target.id, ctx.from.id);
  await commands.applyFor(ctx.telegram, target.id);
  const lang = users.langOf(target.id);
  await safeSend(ctx.telegram, target.id, t(lang, 'you_are_admin'), kb([[btn(t(lang, 'btn_open_panel'), 'home')]]));
}

bot.action('o:adadd', (ctx) => states.ask(ctx, ctx.t('add_admin_prompt'), { k: 'add_admin' }, [[btn(ctx.t('btn_back'), 'o:admins:0')]]));
states.register(
  'add_admin',
  async (ctx) => {
    const m = ctx.message;
    let target = null;
    if (m.forward_origin?.type === 'user') target = m.forward_origin.sender_user;
    else if (m.forward_from) target = m.forward_from;
    else if (m.text) target = users.findUser(m.text) || (/^\d+$/.test(m.text.trim()) ? { id: Number(m.text.trim()) } : null);
    if (!target || target.is_bot) return ctx.reply(ctx.t('user_not_found_hint'));
    if (users.isOwner(target.id)) return ctx.reply(ctx.t('already_owner'));
    users.clearState(ctx.from.id);
    if (!users.getUser(target.id) && target.first_name) users.touchUser(target);
    await makeAdmin(ctx, target);
    await ctx.reply(ctx.t('admin_added', { user: mention(users.getUser(target.id) || target) }), HTML);
    return adminCard(ctx, target.id);
  },
  'owner',
);

// From an access request / unauthorized add notification
bot.action(/^o:mk:(\d+)$/, async (ctx) => {
  const uid = Number(ctx.match[1]);
  const u = users.getUser(uid) || { id: uid };
  if (users.isAdmin(uid)) return ctx.answerCbQuery(ctx.t('already_admin'), { show_alert: true });
  await makeAdmin(ctx, u);
  ctx.answerCbQuery(ctx.t('saved'));
  return show(ctx, ctx.t('admin_added', { user: mention(u) }), kb([[btn(ctx.t('btn_open_admin'), `o:ad:${uid}`)]]));
});

// ---------- all channels ----------
function allChannels(ctx, page = 0) {
  users.clearState(ctx.from.id);
  const total = val('SELECT COUNT(*) AS c FROM channels WHERE removed = 0') || 0;
  const list = all(
    `SELECT c.*, u.username AS o_username, u.first_name AS o_first FROM channels c LEFT JOIN users u ON u.id = c.owner_id
     WHERE c.removed = 0 ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    PAGE_SIZE,
    page * PAGE_SIZE,
  );
  const rows = list.map((c) => [btn(`${c.bot_ok && c.active ? '🟢' : '🔴'} ${c.title} · ${c.owner_id === OWNER_ID ? '👑' : c.o_username ? '@' + c.o_username : c.o_first || c.owner_id}`, `c:v:${c.id}`)]);
  rows.push(pager(page, total, 'o:chans:'));
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, ctx.t('all_channels', { n: total }), kb(rows));
}
bot.action(/^o:chans:(\d+)$/, (ctx) => allChannels(ctx, Number(ctx.match[1])));

// ---------- withdrawals ----------
function withdrawalsList(ctx, page = 0) {
  users.clearState(ctx.from.id);
  const total = val(`SELECT COUNT(*) AS c FROM withdrawals WHERE status = 'pending'`) || 0;
  const list = finance.pendingWithdrawals(PAGE_SIZE, page * PAGE_SIZE);
  const rows = list.map((w) => [btn(`#${w.id} · ${usd(w.amount)} · ${w.first_name || w.username || w.admin_id}`, `o:w:${w.id}`)]);
  rows.push(pager(page, total, 'o:wd:'));
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, total ? ctx.t('withdrawals_screen', { n: total }) : ctx.t('withdrawals_empty'), kb(rows));
}
bot.action(/^o:wd:(\d+)$/, (ctx) => withdrawalsList(ctx, Number(ctx.match[1])));
bot.command('withdrawals', owner((ctx) => withdrawalsList(ctx, 0)));

async function withdrawalCard(ctx, id) {
  users.clearState(ctx.from.id);
  const w = finance.getWithdrawal(id);
  if (!w) return ctx.answerCbQuery(ctx.t('not_found'));
  const ton = await crypto.tonUsd();
  const b = finance.balance(w.admin_id);
  const text = ctx.t('withdrawal_card', {
    id: w.id,
    user: mention(users.getUser(w.admin_id) || { id: w.admin_id }),
    amount: usd(w.amount),
    ton: ton ? ` ≈ ${(w.amount / ton).toFixed(2)} TON` : '',
    wallet: esc(w.wallet),
    date: fmtDate(w.created_at),
    status: ctx.t(`wd_${w.status}`),
    earned: usd(b.earned),
    paid: usd(b.paid),
  });
  const rows = w.status === 'pending' ? [[btn(ctx.t('btn_mark_paid'), `o:wp:${w.id}`), btn(ctx.t('btn_reject'), `o:wr:${w.id}`)]] : [];
  rows.push([btn(ctx.t('btn_back'), 'o:wd:0')]);
  return show(ctx, text, kb(rows));
}
bot.action(/^o:w:(\d+)$/, (ctx) => withdrawalCard(ctx, Number(ctx.match[1])));

bot.action(/^o:wp:(\d+)$/, (ctx) => {
  const id = Number(ctx.match[1]);
  const w = finance.getWithdrawal(id);
  if (!w || w.status !== 'pending') return ctx.answerCbQuery(ctx.t('already_processed'), { show_alert: true });
  return states.ask(ctx, ctx.t('wd_tx_prompt', { id, amount: usd(w.amount), wallet: esc(w.wallet) }), { k: 'wd_tx', id }, [
    [btn(ctx.t('btn_paid_no_tx'), `o:wps:${id}`)],
  ]);
});
bot.action(/^o:wr:(\d+)$/, (ctx) => {
  const id = Number(ctx.match[1]);
  const w = finance.getWithdrawal(id);
  if (!w || w.status !== 'pending') return ctx.answerCbQuery(ctx.t('already_processed'), { show_alert: true });
  return states.ask(ctx, ctx.t('wd_reason_prompt', { id }), { k: 'wd_reason', id }, [[btn(ctx.t('btn_reject_no_reason'), `o:wrs:${id}`)]]);
});

async function finishWithdrawal(ctx, id, status, { tx = null, note = null } = {}) {
  users.clearState(ctx.from.id);
  if (!finance.setWithdrawalStatus(id, status, { tx, note })) return ctx.reply(ctx.t('already_processed'));
  const w = finance.getWithdrawal(id);
  const lang = users.langOf(w.admin_id);
  const key = status === 'paid' ? 'wd_paid_admin' : 'wd_rejected_admin';
  await safeSend(ctx.telegram, w.admin_id, t(lang, key, { id, amount: usd(w.amount), tx: tx ? `<code>${esc(tx)}</code>` : '—', reason: note ? esc(note) : '—' }));
  const msg = ctx.t(status === 'paid' ? 'wd_marked_paid' : 'wd_marked_rejected', { id });
  return show(ctx, msg, kb([[btn(ctx.t('btn_withdrawals', { n: val(`SELECT COUNT(*) AS c FROM withdrawals WHERE status = 'pending'`) }), 'o:wd:0')]]));
}
bot.action(/^o:wps:(\d+)$/, (ctx) => finishWithdrawal(ctx, Number(ctx.match[1]), 'paid'));
bot.action(/^o:wrs:(\d+)$/, (ctx) => finishWithdrawal(ctx, Number(ctx.match[1]), 'rejected'));
states.register('wd_tx', (ctx, st) => finishWithdrawal(ctx, st.id, 'paid', { tx: String(ctx.message.text || '').trim().slice(0, 200) }), 'owner');
states.register('wd_reason', (ctx, st) => finishWithdrawal(ctx, st.id, 'rejected', { note: String(ctx.message.text || '').trim().slice(0, 500) }), 'owner');

// ---------- users ----------
bot.action('o:users', (ctx) => states.ask(ctx, ctx.t('find_user_prompt'), { k: 'find_user' }, [[btn(ctx.t('btn_back'), 'home')]]));
bot.command('users', owner((ctx) => states.ask(ctx, ctx.t('find_user_prompt'), { k: 'find_user' })));

function userCard(ctx, uid) {
  users.clearState(ctx.from.id);
  const u = users.getUser(uid);
  if (!u) return ctx.reply(ctx.t('not_found'));
  const ts = now();
  const text = ctx.t('user_card', {
    user: mention(u),
    role: ctx.t(`role_${users.roleOf(u)}`),
    lang: langLabel(u.lang),
    since: fmtDate(u.created_at),
    seen: fmtDate(u.last_seen),
    subs: val(`SELECT COUNT(*) AS c FROM subscriptions WHERE user_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`, uid, ts) || 0,
    spent: usd(val(`SELECT COALESCE(SUM(usd), 0) AS s FROM payments WHERE user_id = ? AND status = 'paid'`, uid) || 0),
    refs: val('SELECT COUNT(*) AS c FROM referrals WHERE inviter_id = ?', uid) || 0,
    banned: u.banned ? '🚫' : '—',
    blocked: u.blocked_bot ? '⛔️' : '—',
  });
  const rows = [[btn(ctx.t(u.banned ? 'btn_unban' : 'btn_ban'), `o:ub:${uid}`)]];
  if (users.isAdmin(uid)) rows[0].push(btn(ctx.t('btn_open_admin'), `o:ad:${uid}`));
  else rows[0].push(btn(ctx.t('btn_make_admin'), `o:mk:${uid}`));
  rows.push([btn(ctx.t('btn_find_another'), 'o:users'), btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, text, kb(rows));
}
states.register(
  'find_user',
  (ctx) => {
    const m = ctx.message;
    const target = m.forward_origin?.type === 'user' ? users.getUser(m.forward_origin.sender_user.id) : users.findUser(m.text);
    if (!target) return ctx.reply(ctx.t('user_not_found_hint'));
    return userCard(ctx, target.id);
  },
  'owner',
);
bot.action(/^o:ub:(\d+)$/, (ctx) => {
  const uid = Number(ctx.match[1]);
  if (users.isOwner(uid)) return ctx.answerCbQuery();
  run('UPDATE users SET banned = 1 - banned WHERE id = ?', uid);
  return userCard(ctx, uid);
});

// ---------- settings ----------
const SETTING_KEYS = ['commission', 'stars_rate', 'min_withdraw', 'hold_days', 'reminder_days', 'grace_hours', 'owner_contact', 'crypto_token', 'crypto_assets'];

function settingsScreen(ctx) {
  users.clearState(ctx.from.id);
  const s = settings.getSetting;
  const text = `${ctx.t('settings_screen', {
    lang: langLabel(defaultLang()),
    langs: enabledLangs().length,
    commission: s('commission'),
    rate: s('stars_rate'),
    min: usd(settings.num('min_withdraw')),
    hold: s('hold_days'),
    reminders: s('reminder_days') || '—',
    contact: s('owner_contact') ? esc(s('owner_contact')) : '—',
    crypto: crypto.isConfigured() ? '✅' : '❌',
    notify: onOff(require('../services/notify').enabled(OWNER_ID, 'sales_all')),
    maintenance: onOff(settings.bool('maintenance')),
  })}\n${ctx.t('settings_grace_line', { hours: settings.num('grace_hours') })}`;
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_languages'), 'o:lang')],
      [btn(ctx.t('btn_set_commission'), 'o:s:commission'), btn(ctx.t('btn_set_rate'), 'o:s:stars_rate')],
      [btn(ctx.t('btn_set_min'), 'o:s:min_withdraw'), btn(ctx.t('btn_set_hold'), 'o:s:hold_days')],
      [btn(ctx.t('btn_set_reminders'), 'o:s:reminder_days'), btn(ctx.t('btn_set_grace'), 'o:s:grace_hours')],
      [btn(ctx.t('btn_set_contact'), 'o:s:owner_contact')],
      [btn(ctx.t('btn_cryptobot'), 'o:cb'), btn(ctx.t('btn_sales_text'), 'o:sales')],
      [btn(ctx.t('btn_notifications'), 'n:menu'), btn(`${onOff(settings.bool('maintenance'))} ${ctx.t('btn_maintenance')}`, 'o:mt')],
      [btn(ctx.t('btn_back'), 'home')],
    ]),
  );
}
bot.action('o:set', settingsScreen);
bot.command('settings', owner(settingsScreen));

bot.action('o:ns', (ctx) => {
  settings.setSetting('notify_sales', settings.bool('notify_sales') ? '0' : '1');
  return settingsScreen(ctx);
});
bot.action('o:mt', (ctx) => {
  settings.setSetting('maintenance', settings.bool('maintenance') ? '0' : '1');
  return settingsScreen(ctx);
});

bot.action(/^o:s:([a-z_]+)$/, (ctx) => {
  const key = ctx.match[1];
  if (!SETTING_KEYS.includes(key)) return ctx.answerCbQuery();
  const back = key.startsWith('crypto_') ? 'o:cb' : 'o:set';
  const current = key === 'crypto_token' ? (settings.getSetting(key) ? '••••••' : '—') : esc(settings.getSetting(key) || '—');
  return states.ask(ctx, ctx.t(`set_${key}_prompt`, { current }), { k: 'set', key }, [[btn(ctx.t('btn_back'), back)]]);
});

states.register(
  'set',
  async (ctx, st) => {
    const raw = String(ctx.message.text || '').trim();
    const key = st.key;
    let value = null;
    const n = parseNum(raw);
    switch (key) {
      case 'commission':
        if (!Number.isNaN(n) && n >= 0 && n <= 100) value = String(n);
        break;
      case 'stars_rate':
        if (!Number.isNaN(n) && n > 0 && n <= 1) value = String(n);
        break;
      case 'min_withdraw':
        if (!Number.isNaN(n) && n >= 0 && n <= 100000) value = String(n);
        break;
      case 'hold_days':
        if (Number.isInteger(n) && n >= 0 && n <= 90) value = String(n);
        break;
      case 'grace_hours':
        if (Number.isInteger(n) && n >= 0 && n <= 168) value = String(n);
        break;
      case 'reminder_days': {
        if (raw === '0' || raw === '-') value = '';
        else {
          const list = raw.split(/[\s,]+/).map(Number);
          if (list.length && list.every((d) => Number.isInteger(d) && d > 0 && d <= 60)) value = [...new Set(list)].sort((a, b) => b - a).join(',');
        }
        break;
      }
      case 'owner_contact':
        if (raw === '-') value = '';
        else if (/^@?[A-Za-z0-9_]{4,32}$/.test(raw)) value = raw.replace(/^@/, '');
        break;
      case 'crypto_assets': {
        const list = raw.toUpperCase().split(/[\s,]+/).filter(Boolean);
        if (list.length && list.every((a) => /^[A-Z]{2,10}$/.test(a))) value = list.join(',');
        break;
      }
      case 'crypto_token': {
        await ctx.deleteMessage().catch(() => {}); // don't leave the secret in the chat
        try {
          const app = await crypto.getMe(raw);
          value = raw;
          await ctx.reply(ctx.t('crypto_connected', { name: esc(app.name || app.app_id) }), HTML);
        } catch (e) {
          return ctx.reply(ctx.t('crypto_token_invalid', { error: esc(e.message) }), HTML);
        }
        break;
      }
      default:
        return;
    }
    if (value === null) return ctx.reply(ctx.t('invalid_value'));
    settings.setSetting(key, value);
    users.clearState(ctx.from.id);
    if (key !== 'crypto_token') await ctx.reply(ctx.t('saved'));
    return key.startsWith('crypto_') ? cryptoScreen(ctx) : settingsScreen(ctx);
  },
  'owner',
);

// ---------- languages ----------
function langsScreen(ctx) {
  const enabled = enabledLangs();
  const rows = [[btn(ctx.t('btn_default_lang', { lang: langLabel(defaultLang()) }), 'o:ldef')]];
  rows.push(...chunk(LANGS.map((l) => btn(`${enabled.includes(l.code) ? '✅' : '❌'} ${l.flag} ${l.name}`, `o:lt:${l.code}`)), 2));
  rows.push([btn(ctx.t('btn_back'), 'o:set')]);
  return show(ctx, ctx.t('langs_screen', { n: enabled.length, total: LANGS.length, def: langLabel(defaultLang()) }), kb(rows));
}
bot.action('o:lang', langsScreen);

bot.action(/^o:lt:([a-z]{2})$/, async (ctx) => {
  const code = ctx.match[1];
  if (code === defaultLang()) return ctx.answerCbQuery(ctx.t('cant_disable_default'), { show_alert: true });
  const set = new Set(settings.list('enabled_langs'));
  if (set.has(code)) set.delete(code);
  else set.add(code);
  settings.setSetting('enabled_langs', LANGS.map((l) => l.code).filter((c) => set.has(c)).join(','));
  await langsScreen(ctx);
  commands.syncLang(ctx.telegram, code).catch(() => {});
});

bot.action('o:ldef', (ctx) => {
  const rows = chunk(enabledLangs().map((c) => btn(`${c === defaultLang() ? '⭐ ' : ''}${langLabel(c)}`, `o:ld:${c}`)), 2);
  rows.push([btn(ctx.t('btn_back'), 'o:lang')]);
  return show(ctx, ctx.t('default_lang_prompt'), kb(rows));
});
bot.action(/^o:ld:([a-z]{2})$/, async (ctx) => {
  const code = ctx.match[1];
  if (!enabledLangs().includes(code)) return ctx.answerCbQuery();
  settings.setSetting('default_lang', code);
  ctx.answerCbQuery(ctx.t('saved'));
  await langsScreen(ctx);
  commands.syncLang(ctx.telegram, code).catch(() => {});
});

// ---------- Crypto Bot ----------
async function cryptoScreen(ctx) {
  users.clearState(ctx.from.id);
  let status = ctx.t('crypto_status_off');
  let balance = '';
  if (crypto.isConfigured()) {
    try {
      const app = await crypto.getMe();
      status = ctx.t('crypto_status_on', { name: esc(app.name || app.app_id) });
      const bal = await crypto.getBalance();
      balance = bal
        .filter((b) => Number(b.available) > 0 || Number(b.onhold) > 0)
        .map((b) => `• ${b.currency_code}: ${b.available}${Number(b.onhold) ? ` (+${b.onhold})` : ''}`)
        .join('\n');
    } catch (e) {
      status = ctx.t('crypto_status_error', { error: esc(e.message) });
    }
  }
  return show(
    ctx,
    ctx.t('crypto_screen', {
      status,
      testnet: onOff(settings.bool('crypto_testnet')),
      assets: esc(settings.getSetting('crypto_assets')),
      balance: balance || '—',
    }),
    kb([
      [btn(ctx.t('btn_set_token'), 'o:s:crypto_token'), btn(ctx.t('btn_set_assets'), 'o:s:crypto_assets')],
      [btn(`${onOff(settings.bool('crypto_testnet'))} ${ctx.t('btn_testnet')}`, 'o:cbt')],
      crypto.isConfigured() ? [btn(ctx.t('btn_remove_token'), 'o:cbr')] : null,
      [btn(ctx.t('btn_back'), 'o:set')],
    ]),
  );
}
bot.action('o:cb', cryptoScreen);
bot.action('o:cbt', (ctx) => {
  settings.setSetting('crypto_testnet', settings.bool('crypto_testnet') ? '0' : '1');
  return cryptoScreen(ctx);
});
bot.action('o:cbr', (ctx) => {
  settings.setSetting('crypto_token', '');
  return cryptoScreen(ctx);
});

// ---------- sales text for strangers ----------
function salesScreen(ctx) {
  users.clearState(ctx.from.id);
  const texts = settings.json('sales_text');
  const rows = [[btn(`${texts.default ? '✅' : '➕'} ${ctx.t('lang_default_all')}`, 'o:sl:default')]];
  rows.push(...chunk(enabledLangs().map((c) => btn(`${texts[c] ? '✅' : '▫️'} ${langLabel(c)}`, `o:sl:${c}`)), 2));
  rows.push([btn(ctx.t('btn_back'), 'o:set')]);
  return show(ctx, ctx.t('sales_screen'), kb(rows));
}
bot.action('o:sales', salesScreen);
bot.action(/^o:sl:([a-z]{2}|default)$/, (ctx) => {
  const code = ctx.match[1];
  const texts = settings.json('sales_text');
  const label = code === 'default' ? ctx.t('lang_default_all') : langLabel(code);
  const current = texts[code] || `<i>${ctx.t('sales_builtin')}</i>`;
  return states.ask(ctx, ctx.t('sales_prompt', { lang: label, current }), { k: 'sales_text', code }, [
    texts[code] ? [btn(ctx.t('btn_reset'), `o:slr:${code}`)] : null,
    [btn(ctx.t('btn_back'), 'o:sales')],
  ].filter(Boolean));
});
bot.action(/^o:slr:([a-z]{2}|default)$/, (ctx) => {
  const texts = settings.json('sales_text');
  delete texts[ctx.match[1]];
  settings.setSetting('sales_text', JSON.stringify(texts));
  return salesScreen(ctx);
});
states.register(
  'sales_text',
  async (ctx, st) => {
    const m = ctx.message;
    if (!m.text) return ctx.reply(ctx.t('text_expected'));
    let html = entitiesToHtml(m.text, m.entities);
    try {
      await ctx.reply(html, HTML);
    } catch {
      html = esc(m.text);
    }
    const texts = settings.json('sales_text');
    texts[st.code] = html;
    settings.setSetting('sales_text', JSON.stringify(texts));
    users.clearState(ctx.from.id);
    await ctx.reply(ctx.t('saved'));
    return salesScreen(ctx);
  },
  'owner',
);

module.exports = { composer: bot, ownerStats, allChannels, adminsList, withdrawalsList };
