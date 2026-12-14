// Admin panel (a:*): own channels, connecting channels, statistics, balance & withdrawals.
const { Composer } = require('telegraf');
const runtime = require('../runtime');
const settings = require('../settings');
const { OWNER_ID, PAGE_SIZE } = require('../config');
const { val, run } = require('../db');
const { now, esc, usd, round2, fmtDate, mention, parseNum, isTonWallet } = require('../utils');
const { t } = require('../i18n');
const { btn, url, kb, show, pager, safeSend, HTML } = require('../ui');
const users = require('../services/users');
const channels = require('../services/channels');
const finance = require('../services/finance');
const crypto = require('../services/cryptopay');
const states = require('./states');

const bot = new Composer();
const isAdminCtx = (ctx) => ctx.role === 'admin' || ctx.role === 'owner';
const guard = (fn) => (ctx, next) => (isAdminCtx(ctx) ? fn(ctx, next) : next());

// ---------- my channels ----------
function channelsList(ctx, page = 0) {
  users.clearState(ctx.from.id);
  const list = channels.ownedBy(ctx.from.id);
  const slice = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const rows = slice.map((c) => [btn(`${c.bot_ok && c.active ? '🟢' : c.active ? '🔴' : '⏸'} ${c.title}`, `c:v:${c.id}`)]);
  rows.push(pager(page, list.length, 'a:ch:'));
  rows.push([btn(ctx.t('btn_add_channel'), 'a:add')]);
  rows.push([btn(ctx.t('btn_back'), 'home')]);
  return show(ctx, list.length ? ctx.t('my_channels', { n: list.length }) : ctx.t('my_channels_empty'), kb(rows));
}
bot.action(/^a:ch:(\d+)$/, guard((ctx) => channelsList(ctx, Number(ctx.match[1]))));
bot.command('channels', guard((ctx) => (ctx.role === 'owner' ? require('./owner').allChannels(ctx, 0) : channelsList(ctx, 0))));

// ---------- add channel ----------
function addChannelScreen(ctx) {
  const rights = 'invite_users+restrict_members+post_messages';
  return states.ask(ctx, ctx.t('add_channel_help'), { k: 'add_channel' }, [
    [url(ctx.t('btn_add_to_channel'), `https://t.me/${runtime.botUsername}?startchannel=true&admin=${rights}`)],
    [url(ctx.t('btn_add_to_group'), `https://t.me/${runtime.botUsername}?startgroup=true&admin=invite_users+restrict_members`)],
  ]);
}
bot.action('a:add', guard(addChannelScreen));
bot.command('addchannel', guard(addChannelScreen));

states.register(
  'add_channel',
  async (ctx) => {
    const m = ctx.message;
    let ref = null;
    if (m.forward_origin?.type === 'channel') ref = m.forward_origin.chat.id;
    else if (m.forward_from_chat) ref = m.forward_from_chat.id;
    else if (m.text) {
      const s = m.text.trim();
      const link = s.match(/^(?:https?:\/\/)?t\.me\/([A-Za-z0-9_]{4,})\/?$/);
      if (/^-?\d+$/.test(s)) ref = Number(s);
      else if (link) ref = `@${link[1]}`;
      else if (/^@[A-Za-z0-9_]{4,}$/.test(s)) ref = s;
    }
    if (!ref) return ctx.reply(ctx.t('add_channel_invalid'));

    const chat = await ctx.telegram.getChat(ref).catch(() => null);
    if (!chat || !['channel', 'supergroup', 'group'].includes(chat.type)) return ctx.reply(ctx.t('add_channel_not_found'));
    const me = await ctx.telegram.getChatMember(chat.id, ctx.from.id).catch(() => null);
    if (!me || !['creator', 'administrator'].includes(me.status)) return ctx.reply(ctx.t('add_channel_not_admin'));

    const res = await channels.registerChat(ctx.telegram, chat, ctx.from.id);
    if (res.foreign) return ctx.reply(ctx.t('add_channel_foreign'));
    users.clearState(ctx.from.id);
    const { connectionReport, linkMessage } = require('./channel');
    if (res.created) await require('./events').notifyNewChannel(ctx.telegram, res.channel);
    const report = connectionReport(ctx.lang, res.channel, true);
    await ctx.reply(report.text, { ...HTML, ...report.markup });
    const link = linkMessage(ctx.lang, res.channel);
    if (link) await ctx.reply(link.text, { ...HTML, ...link.markup });
  },
  'admin',
);

// ---------- statistics ----------
function adminStats(ctx) {
  const id = ctx.from.id;
  const ts = now();
  const q = (sql, ...p) => val(sql, ...p) || 0;
  const mine = 'SELECT id FROM channels WHERE owner_id = ? AND removed = 0';
  const text = ctx.t('admin_stats', {
    channels: q('SELECT COUNT(*) AS c FROM channels WHERE owner_id = ? AND removed = 0', id),
    active: q(`SELECT COUNT(*) AS c FROM subscriptions WHERE channel_id IN (${mine}) AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`, id, ts),
    total: q(`SELECT COUNT(*) AS c FROM subscriptions WHERE channel_id IN (${mine})`, id),
    requests: q(`SELECT COUNT(*) AS c FROM join_requests WHERE channel_id IN (${mine})`, id),
    payments: q(`SELECT COUNT(*) AS c FROM payments WHERE channel_id IN (${mine}) AND status = 'paid'`, id),
    refs: q(`SELECT COUNT(*) AS c FROM referrals WHERE channel_id IN (${mine})`, id),
    today: usd(q('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id = ? AND created_at > ?', id, ts - 86400)),
    week: usd(q('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id = ? AND created_at > ?', id, ts - 7 * 86400)),
    month: usd(q('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id = ? AND created_at > ?', id, ts - 30 * 86400)),
    all: usd(q('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id = ?', id)),
  });
  return show(ctx, text, kb([[btn(ctx.t('btn_refresh'), 'a:stats')], [btn(ctx.t('btn_back'), 'home')]]));
}
bot.action('a:stats', guard(adminStats));
bot.command('stats', guard((ctx) => (ctx.role === 'owner' ? require('./owner').ownerStats(ctx) : adminStats(ctx))));

// ---------- balance & withdrawals ----------
async function balanceScreen(ctx) {
  users.clearState(ctx.from.id);
  const b = finance.balance(ctx.from.id);
  const admin = users.getAdmin(ctx.from.id);
  const ton = await crypto.tonUsd();
  const text = ctx.t('balance_screen', {
    gross: usd(b.gross),
    commission: finance.commissionFor(ctx.from.id),
    earned: usd(b.earned),
    hold: usd(b.onHold),
    hold_days: settings.num('hold_days'),
    pending: usd(b.pending),
    paid: usd(b.paid),
    available: usd(b.available),
    ton: ton ? ` ≈ ${(b.available / ton).toFixed(2)} TON` : '',
    wallet: admin?.wallet ? `<code>${esc(admin.wallet)}</code>` : ctx.t('wallet_not_set'),
    min: usd(settings.num('min_withdraw')),
  });
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_withdraw'), 'a:wd')],
      [btn(ctx.t('btn_set_wallet'), 'a:wal'), btn(ctx.t('btn_history'), 'a:wdh')],
      [btn(ctx.t('btn_back'), 'home')],
    ]),
  );
}
bot.action('a:bal', guard(balanceScreen));
bot.command('balance', guard(balanceScreen));

function ensureAdminRow(id) {
  if (!users.getAdmin(id)) users.addAdmin(id, id);
}

bot.action(
  'a:wal',
  guard((ctx) => states.ask(ctx, ctx.t('wallet_prompt'), { k: 'wallet' }, [[btn(ctx.t('btn_back'), 'a:bal')]])),
);
states.register(
  'wallet',
  async (ctx) => {
    const w = String(ctx.message.text || '').trim();
    if (!isTonWallet(w)) return ctx.reply(ctx.t('wallet_invalid'));
    ensureAdminRow(ctx.from.id);
    run('UPDATE admins SET wallet = ? WHERE user_id = ?', w, ctx.from.id);
    users.clearState(ctx.from.id);
    await ctx.reply(ctx.t('wallet_saved'), HTML);
    return balanceScreen(ctx);
  },
  'admin',
);

async function startWithdraw(ctx) {
  const b = finance.balance(ctx.from.id);
  const admin = users.getAdmin(ctx.from.id);
  const min = settings.num('min_withdraw');
  if (!admin?.wallet) return states.ask(ctx, ctx.t('wallet_prompt_first'), { k: 'wallet' }, [[btn(ctx.t('btn_back'), 'a:bal')]]);
  if (b.available < min || b.available <= 0) {
    return ctx.callbackQuery
      ? ctx.answerCbQuery(ctx.t('withdraw_too_low', { min: usd(min), available: usd(b.available) }), { show_alert: true })
      : ctx.reply(ctx.t('withdraw_too_low', { min: usd(min), available: usd(b.available) }));
  }
  return states.ask(ctx, ctx.t('withdraw_prompt', { available: usd(b.available), min: usd(min) }), { k: 'wd_amount' }, [
    [btn(ctx.t('btn_withdraw_all', { amount: usd(b.available) }), `a:wdc:${Math.round(b.available * 100)}`)],
  ]);
}
bot.action('a:wd', guard(startWithdraw));
bot.command('withdraw', guard(startWithdraw));

function confirmWithdraw(ctx, amount) {
  const b = finance.balance(ctx.from.id);
  const min = settings.num('min_withdraw');
  if (amount < min || amount > b.available + 0.001) return ctx.reply(ctx.t('withdraw_invalid_amount', { min: usd(min), available: usd(b.available) }));
  const admin = users.getAdmin(ctx.from.id);
  users.clearState(ctx.from.id);
  return show(
    ctx,
    ctx.t('withdraw_confirm', { amount: usd(amount), wallet: esc(admin.wallet) }),
    kb([[btn(ctx.t('btn_confirm'), `a:wdok:${Math.round(amount * 100)}`)], [btn(ctx.t('btn_cancel'), 'a:bal')]]),
  );
}

states.register(
  'wd_amount',
  (ctx) => {
    const n = parseNum(ctx.message.text);
    if (Number.isNaN(n)) return ctx.reply(ctx.t('invalid_usd'));
    return confirmWithdraw(ctx, round2(n));
  },
  'admin',
);
bot.action(/^a:wdc:(\d+)$/, guard((ctx) => confirmWithdraw(ctx, Number(ctx.match[1]) / 100)));

bot.action(
  /^a:wdok:(\d+)$/,
  guard(async (ctx) => {
    const amount = Number(ctx.match[1]) / 100;
    const b = finance.balance(ctx.from.id);
    const admin = users.getAdmin(ctx.from.id);
    if (!admin?.wallet || amount > b.available + 0.001 || amount < settings.num('min_withdraw')) {
      return ctx.answerCbQuery(ctx.t('withdraw_invalid_amount', { min: usd(settings.num('min_withdraw')), available: usd(b.available) }), { show_alert: true });
    }
    const w = finance.createWithdrawal(ctx.from.id, amount, admin.wallet);
    const ol = users.langOf(OWNER_ID);
    const ton = await crypto.tonUsd();
    await safeSend(
      ctx.telegram,
      OWNER_ID,
      t(ol, 'owner_new_withdrawal', {
        id: w.id,
        user: mention(ctx.user),
        amount: usd(amount),
        ton: ton ? ` ≈ ${(amount / ton).toFixed(2)} TON` : '',
        wallet: esc(w.wallet),
      }),
      kb([[btn(t(ol, 'btn_mark_paid'), `o:wp:${w.id}`), btn(t(ol, 'btn_reject'), `o:wr:${w.id}`)]]),
    );
    return show(ctx, ctx.t('withdraw_created', { id: w.id, amount: usd(amount) }), kb([[btn(ctx.t('btn_back'), 'a:bal')]]));
  }),
);

bot.action(
  'a:wdh',
  guard((ctx) => {
    const list = finance.withdrawalHistory(ctx.from.id);
    const icon = { pending: '⏳', paid: '✅', rejected: '❌' };
    const lines = list.map(
      (w) =>
        `${icon[w.status]} #${w.id} · ${usd(w.amount)} · ${fmtDate(w.created_at)}${w.tx ? `\n   🔗 <code>${esc(w.tx)}</code>` : ''}${w.note ? `\n   💬 ${esc(w.note)}` : ''}`,
    );
    return show(ctx, ctx.t('withdraw_history', { list: lines.join('\n') || '—' }), kb([[btn(ctx.t('btn_back'), 'a:bal')]]));
  }),
);

module.exports = { composer: bot, addChannelScreen, channelsList, adminStats, balanceScreen };
