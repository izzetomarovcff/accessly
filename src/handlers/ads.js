// Ads (ad:*): the owner sends free ads to all users, admins buy ads with their ad balance or earnings.
const { Composer } = require('telegraf');
const settings = require('../settings');
const runtime = require('../runtime');
const { OWNER_ID, PAGE_SIZE } = require('../config');
const { esc, usd, round2, fmtDate, mention, parseNum, entitiesToHtml } = require('../utils');
const { t } = require('../i18n');
const { btn, url, kb, show, pager, safeSend, onOff, HTML } = require('../ui');
const users = require('../services/users');
const ads = require('../services/ads');
const crypto = require('../services/cryptopay');
const states = require('./states');

const bot = new Composer();
const isOwner = (ctx) => ctx.role === 'owner';
const staff = (fn) => (ctx, next) => (ctx.role === 'owner' || ctx.role === 'admin' ? fn(ctx, next) : next());
const ownerOnly = (fn) => (ctx, next) => (ctx.role === 'owner' ? fn(ctx, next) : ctx.callbackQuery ? ctx.answerCbQuery(ctx.t('no_access')) : next());
const back = (ctx, data = 'ad:menu') => [btn(ctx.t('btn_back'), data)];
const kick = () => runtime.kickAds?.();

const STATUS_ICON = { review: '🕓', queued: '⏳', sending: '📤', done: '✅', rejected: '⛔', cancelled: '✖️', draft: '📝' };

/** The ad must exist and belong to the user (the owner may act on any ad). */
function own(ctx, id, { anyForOwner = true } = {}) {
  const ad = ads.getAd(Number(id));
  if (!ad) return null;
  if (ad.author_id === ctx.from.id || (anyForOwner && isOwner(ctx))) return ad;
  return null;
}

function waitText(ctx, sec) {
  return ctx.t('ad_wait', { h: Math.floor(sec / 3600), m: Math.ceil((sec % 3600) / 60) });
}

// ---------- main screen ----------
function menu(ctx) {
  users.clearState(ctx.from.id);
  const id = ctx.from.id;
  const eligible = ads.eligibleCount(id);
  const total = ads.reachableTotal(id);
  const hours = settings.num('ad_user_hours');
  if (isOwner(ctx)) {
    const s = ads.ownerStats();
    return show(
      ctx,
      `${ctx.t('ads_owner_screen', { eligible, total, hours, gap: settings.num('ad_owner_gap_hours'), ...s, sales: usd(s.sales), topups: usd(s.topups) })}\n${ctx.t('ads_optout_line', { n: s.optout })}`,
      kb([
        [btn(ctx.t('btn_ad_new'), 'ad:new')],
        [btn(ctx.t('btn_ad_list', { n: s.review }), 'ad:l:0')],
        [btn(ctx.t('btn_ad_settings'), 'ad:set')],
        [btn(ctx.t('btn_back'), 'home')],
      ]),
    );
  }
  if (!settings.bool('ads_enabled')) return show(ctx, ctx.t('ads_disabled'), kb([[btn(ctx.t('btn_ad_mine'), 'ad:l:0')], [btn(ctx.t('btn_back'), 'home')]]));
  const f = ads.funds(id);
  const price = ads.pricePerUser();
  return show(
    ctx,
    ctx.t('ads_admin_screen', {
      credit: usd(f.credit),
      earnings: usd(f.earnings),
      cpm: usd(settings.num('ad_cpm')),
      eligible,
      total,
      hours,
      cost_all: usd(round2(eligible * price)),
    }),
    kb([
      [btn(ctx.t('btn_ad_new'), 'ad:new')],
      [btn(ctx.t('btn_ad_topup'), 'ad:top'), btn(ctx.t('btn_ad_mine'), 'ad:l:0')],
      [btn(ctx.t('btn_back'), 'home')],
    ]),
  );
}
bot.action('ad:menu', staff(menu));
bot.command('ads', staff(menu));

// ---------- creating ---------
bot.action(
  'ad:new',
  staff((ctx) => {
    if (!isOwner(ctx) && !settings.bool('ads_enabled')) return ctx.answerCbQuery(ctx.t('ads_disabled'), { show_alert: true });
    const wait = ads.waitFor(ctx.from.id);
    if (wait < 0) return ctx.answerCbQuery(ctx.t('ad_busy'), { show_alert: true });
    if (wait > 0) return ctx.answerCbQuery(waitText(ctx, wait), { show_alert: true });
    return states.ask(ctx, ctx.t('ad_prompt_content'), { k: 'ad_c' }, [back(ctx)]);
  }),
);

states.register(
  'ad_c',
  (ctx) => {
    const m = ctx.message;
    let mediaType = null;
    let mediaId = null;
    if (m.photo) [mediaType, mediaId] = ['photo', m.photo[m.photo.length - 1].file_id];
    else if (m.animation) [mediaType, mediaId] = ['animation', m.animation.file_id];
    else if (m.video) [mediaType, mediaId] = ['video', m.video.file_id];
    const raw = mediaType ? m.caption || '' : m.text || '';
    const text = entitiesToHtml(raw, mediaType ? m.caption_entities : m.entities);
    if ((!mediaType && !raw.trim()) || (!mediaType && !m.text) || raw.length > (mediaType ? 1024 : 4096)) {
      return ctx.reply(ctx.t('ad_content_invalid'), HTML);
    }
    const ad = ads.createDraft(ctx.from.id, { mediaType, mediaId, text });
    return states.ask(ctx, ctx.t('ad_prompt_buttons'), { k: 'ad_b', id: ad.id }, [[btn(ctx.t('btn_ad_no_buttons'), `ad:nb:${ad.id}`)]]);
  },
  'admin',
);

states.register(
  'ad_b',
  (ctx, st) => {
    const ad = own(ctx, st.id, { anyForOwner: false });
    if (!ad || ad.status !== 'draft') return menu(ctx);
    const rows = ads.parseButtons(ctx.message.text);
    if (!rows) return ctx.reply(ctx.t('ad_buttons_invalid'), HTML);
    ads.setButtons(ad.id, rows);
    users.clearState(ctx.from.id);
    return preview(ctx, ads.getAd(ad.id));
  },
  'admin',
);

bot.action(
  /^ad:nb:(\d+)$/,
  staff((ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    if (!ad || ad.status !== 'draft') return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    users.clearState(ctx.from.id);
    ads.setButtons(ad.id, []);
    return preview(ctx, ads.getAd(ad.id));
  }),
);

bot.action(
  /^ad:eb:(\d+)$/,
  staff((ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    if (!ad || ad.status !== 'draft') return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    return states.ask(ctx, ctx.t('ad_prompt_buttons'), { k: 'ad_b', id: ad.id }, [[btn(ctx.t('btn_ad_no_buttons'), `ad:nb:${ad.id}`)]]);
  }),
);

/** Shows the ad exactly as users will get it, then the controls below it. */
async function preview(ctx, ad) {
  try {
    await ads.deliver(ctx.telegram, ctx.chat.id, ad);
  } catch (e) {
    ads.cancel(ad.id);
    return ctx.reply(ctx.t('ad_send_error', { error: esc(e.description || e.message) }), { ...HTML, ...kb([back(ctx)]) });
  }
  return controls(ctx, ad);
}

function controls(ctx, ad, reply = true) {
  const eligible = ads.eligibleCount(ctx.from.id);
  const total = ads.reachableTotal(ctx.from.id);
  const hours = settings.num('ad_user_hours');
  const edit = [btn(ctx.t('btn_ad_edit_buttons'), `ad:eb:${ad.id}`), btn(ctx.t('btn_ad_discard'), `ad:del:${ad.id}`)];
  let text;
  let rows;
  if (!ad.paid) {
    text = ctx.t('ad_preview_owner', { eligible, total, hours });
    rows = [[btn(ctx.t('btn_ad_send', { n: eligible }), `ad:go:${ad.id}`)], edit];
  } else {
    const f = ads.funds(ctx.from.id);
    const costAll = round2(eligible * ads.pricePerUser());
    text = ctx.t('ad_preview_admin', {
      eligible,
      total,
      hours,
      cpm: usd(settings.num('ad_cpm')),
      cost_all: usd(costAll),
      credit: usd(f.credit),
      earnings: usd(f.earnings),
      min: usd(settings.num('ad_min_budget')),
    });
    rows = [
      eligible > 0 ? [btn(ctx.t('btn_ad_all', { n: eligible, cost: usd(costAll) }), `ad:all:${ad.id}`)] : null,
      [btn(ctx.t('btn_ad_budget'), `ad:bud:${ad.id}`)],
      edit,
    ];
  }
  const extra = { ...HTML, ...kb(rows) };
  return reply ? ctx.reply(text, extra) : show(ctx, text, kb(rows));
}

bot.action(
  /^ad:del:(\d+)$/,
  staff((ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    if (ad && ad.status === 'draft') ads.cancel(ad.id);
    return menu(ctx);
  }),
);

// Owner: free ad goes straight to the queue.
bot.action(
  /^ad:go:(\d+)$/,
  ownerOnly((ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    if (!ad || ad.status !== 'draft') return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    const wait = ads.waitFor(ctx.from.id);
    if (wait !== 0) return ctx.answerCbQuery(wait < 0 ? ctx.t('ad_busy') : waitText(ctx, wait), { show_alert: true });
    if (!ads.eligibleCount(ctx.from.id)) return ctx.answerCbQuery(ctx.t('ad_no_audience'), { show_alert: true });
    ads.submitFree(ad);
    kick();
    return show(ctx, ctx.t('ad_queued', { id: ad.id }), kb([[btn(ctx.t('btn_ad_open'), `ad:v:${ad.id}`)], back(ctx)]));
  }),
);

// Admin: choose reach (everyone available or by budget), then pay.
function confirm(ctx, ad, count) {
  const cost = round2(count * ads.pricePerUser());
  const s = ads.split(ctx.from.id, cost);
  const params = { count, cost: usd(cost), from_credit: usd(s.fromCredit), from_earnings: usd(s.fromEarnings) };
  if (!s.enough) {
    return show(
      ctx,
      `${ctx.t('ad_confirm', params)}\n\n${ctx.t('ad_no_funds', { need: usd(round2(cost - s.total)) })}`,
      kb([[btn(ctx.t('btn_ad_topup'), 'ad:top')], [btn(ctx.t('btn_ad_budget'), `ad:bud:${ad.id}`)], [btn(ctx.t('btn_ad_discard'), `ad:del:${ad.id}`)]]),
    );
  }
  return show(
    ctx,
    ctx.t('ad_confirm', params) + (settings.bool('ad_moderation') ? `\n\n${ctx.t('ad_moderation_note')}` : ''),
    kb([[btn(ctx.t('btn_ad_pay', { cost: usd(cost) }), `ad:pay:${ad.id}:${count}`)], [btn(ctx.t('btn_ad_budget'), `ad:bud:${ad.id}`)], [btn(ctx.t('btn_ad_discard'), `ad:del:${ad.id}`)]]),
  );
}

bot.action(
  /^ad:all:(\d+)$/,
  staff((ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    if (!ad || ad.status !== 'draft' || !ad.paid) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    const n = ads.eligibleCount(ctx.from.id);
    if (!n) return ctx.answerCbQuery(ctx.t('ad_no_audience'), { show_alert: true });
    return confirm(ctx, ad, n);
  }),
);

bot.action(
  /^ad:bud:(\d+)$/,
  staff((ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    if (!ad || ad.status !== 'draft' || !ad.paid) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    const eligible = ads.eligibleCount(ctx.from.id);
    return states.ask(
      ctx,
      ctx.t('ad_prompt_budget', { min: usd(settings.num('ad_min_budget')), cpm: usd(settings.num('ad_cpm')), eligible, cost_all: usd(round2(eligible * ads.pricePerUser())) }),
      { k: 'ad_bud', id: ad.id },
    );
  }),
);

states.register(
  'ad_bud',
  (ctx, st) => {
    const ad = own(ctx, st.id, { anyForOwner: false });
    if (!ad || ad.status !== 'draft') return menu(ctx);
    const budget = parseNum(ctx.message.text);
    const min = settings.num('ad_min_budget');
    if (Number.isNaN(budget) || budget < min || budget > 100000) return ctx.reply(ctx.t('ad_budget_invalid', { min: usd(min) }), HTML);
    const price = ads.pricePerUser();
    const eligible = ads.eligibleCount(ctx.from.id);
    const count = Math.min(price > 0 ? Math.floor(budget / price + 1e-9) : eligible, eligible);
    if (count < 1) return ctx.reply(ctx.t('ad_no_audience'), HTML);
    users.clearState(ctx.from.id);
    return confirm(ctx, ad, count);
  },
  'admin',
);

bot.action(
  /^ad:pay:(\d+):(\d+)$/,
  staff(async (ctx) => {
    const ad = own(ctx, ctx.match[1], { anyForOwner: false });
    const count = Number(ctx.match[2]);
    if (!ad || ad.status !== 'draft' || !ad.paid || count > ads.reachableTotal(ctx.from.id)) {
      return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    }
    if (!settings.bool('ads_enabled')) return ctx.answerCbQuery(ctx.t('ads_disabled'), { show_alert: true });
    const wait = ads.waitFor(ctx.from.id);
    if (wait !== 0) return ctx.answerCbQuery(wait < 0 ? ctx.t('ad_busy') : waitText(ctx, wait), { show_alert: true });
    const r = ads.submitPaid(ad, count);
    if (!r.ok) {
      const msg = r.reason === 'funds' ? ctx.t('ad_no_funds', { need: usd(r.need) }) : r.reason === 'min' ? ctx.t('ad_budget_invalid', { min: usd(settings.num('ad_min_budget')) }) : ctx.t('ad_expired');
      return ctx.answerCbQuery(msg.replace(/<[^>]+>/g, ''), { show_alert: true });
    }
    if (r.status === 'review') await sendForReview(ctx.telegram, ads.getAd(ad.id));
    else kick();
    return show(
      ctx,
      ctx.t(r.status === 'review' ? 'ad_submitted_review' : 'ad_queued', { id: ad.id, cost: usd(r.cost) }),
      kb([[btn(ctx.t('btn_ad_open'), `ad:v:${ad.id}`)], back(ctx)]),
    );
  }),
);

async function sendForReview(telegram, ad) {
  const ol = users.langOf(OWNER_ID);
  try {
    await ads.deliver(telegram, OWNER_ID, ad);
  } catch {}
  await safeSend(
    telegram,
    OWNER_ID,
    t(ol, 'ad_review_owner', { id: ad.id, admin: mention(users.getUser(ad.author_id) || { id: ad.author_id }), count: ad.max_users, cost: usd(ad.charged) }),
    kb([[btn(t(ol, 'btn_ad_approve'), `ad:ok:${ad.id}`), btn(t(ol, 'btn_ad_reject'), `ad:rj:${ad.id}`)]]),
  );
}

// ---------- moderation (owner) ----------
bot.action(
  /^ad:ok:(\d+)$/,
  ownerOnly(async (ctx) => {
    const id = Number(ctx.match[1]);
    if (!ads.approve(id)) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    const ad = ads.getAd(id);
    await safeSend(ctx.telegram, ad.author_id, t(users.langOf(ad.author_id), 'ad_approved', { id }));
    kick();
    return card(ctx, id);
  }),
);

bot.action(
  /^ad:rj:(\d+)$/,
  ownerOnly((ctx) => {
    const ad = ads.getAd(Number(ctx.match[1]));
    if (!ad || ad.status !== 'review') return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    return states.ask(ctx, ctx.t('ad_reject_prompt', { id: ad.id }), { k: 'ad_rj', id: ad.id }, [[btn(ctx.t('btn_ad_reject_silent'), `ad:rjx:${ad.id}`)]]);
  }),
);

async function reject(ctx, id, reason) {
  users.clearState(ctx.from.id);
  const r = ads.cancel(id, 'rejected', reason || null);
  if (!r) return menu(ctx);
  const lang = users.langOf(r.ad.author_id);
  await safeSend(ctx.telegram, r.ad.author_id, t(lang, 'ad_rejected', { id, reason: reason ? esc(reason) : '—', refunded: usd(r.refunded) }));
  return card(ctx, id);
}
states.register('ad_rj', (ctx, st) => reject(ctx, st.id, String(ctx.message.text || '').trim().slice(0, 500)), 'owner');
bot.action(/^ad:rjx:(\d+)$/, ownerOnly((ctx) => reject(ctx, Number(ctx.match[1]), '')));

// ---------- list & card ----------
function listScreen(ctx, page) {
  users.clearState(ctx.from.id);
  const author = isOwner(ctx) ? null : ctx.from.id;
  const total = ads.count(author) || 0;
  const items = ads.list(author, PAGE_SIZE, page * PAGE_SIZE);
  const rows = items.map((a) => [btn(`${STATUS_ICON[a.status] || '•'} #${a.id} · ${a.sent}${a.max_users ? `/${a.max_users}` : ''} · ${fmtDate(a.created_at).slice(0, 10)}${a.paid ? ' · 💲' : ''}`, `ad:v:${a.id}`)]);
  rows.push(pager(page, total, 'ad:l:'));
  rows.push(back(ctx));
  return show(ctx, total ? ctx.t('ad_list', { n: total }) : ctx.t('ad_list_empty'), kb(rows));
}
bot.action(/^ad:l:(\d+)$/, staff((ctx) => listScreen(ctx, Number(ctx.match[1]))));

function card(ctx, id) {
  const ad = own(ctx, id);
  if (!ad) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
  const text = ctx.t('ad_card', {
    id: ad.id,
    status: `${STATUS_ICON[ad.status] || ''} ${ctx.t(`ad_st_${ad.status}`)}`,
    author: mention(users.getUser(ad.author_id) || { id: ad.author_id }),
    sent: ad.sent,
    failed: ad.failed,
    target: ad.max_users || '∞',
    charged: ad.paid ? usd(ad.charged) : ctx.t('ad_free'),
    refunded: usd(ad.refunded),
    created: fmtDate(ad.created_at),
    note: ad.note ? `\n💬 ${esc(ad.note)}` : '',
  });
  const rows = [[btn(ctx.t('btn_ad_preview'), `ad:pv:${ad.id}`)]];
  if (ad.status === 'review' && isOwner(ctx)) rows.push([btn(ctx.t('btn_ad_approve'), `ad:ok:${ad.id}`), btn(ctx.t('btn_ad_reject'), `ad:rj:${ad.id}`)]);
  if (['review', 'queued'].includes(ad.status)) rows.push([btn(ctx.t('btn_ad_cancel'), `ad:cx:${ad.id}`)]);
  if (ad.status === 'sending') rows.push([btn(ctx.t('btn_ad_stop'), `ad:cx:${ad.id}`)]);
  rows.push([btn(ctx.t('btn_ad_refresh'), `ad:v:${ad.id}`)]);
  rows.push(back(ctx, 'ad:l:0'));
  return show(ctx, text, kb(rows));
}
bot.action(/^ad:v:(\d+)$/, staff((ctx) => card(ctx, Number(ctx.match[1]))));

bot.action(
  /^ad:pv:(\d+)$/,
  staff(async (ctx) => {
    const ad = own(ctx, ctx.match[1]);
    if (!ad) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    await ads.deliver(ctx.telegram, ctx.chat.id, ad).catch(() => {});
    return ctx.answerCbQuery();
  }),
);

bot.action(
  /^ad:cx:(\d+)$/,
  staff(async (ctx) => {
    const ad = own(ctx, ctx.match[1]);
    if (!ad || !ads.ACTIVE.includes(ad.status)) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    const r = ads.cancel(ad.id);
    if (!r) return ctx.answerCbQuery(ctx.t('ad_expired'), { show_alert: true });
    if (ad.author_id !== ctx.from.id) {
      await safeSend(ctx.telegram, ad.author_id, t(users.langOf(ad.author_id), 'ad_cancelled_by_owner', { id: ad.id, sent: r.ad.sent, refunded: usd(r.refunded) }));
    }
    await ctx.answerCbQuery(ctx.t('ad_cancelled', { sent: r.ad.sent, refunded: usd(r.refunded) }), { show_alert: true });
    return card(ctx, ad.id);
  }),
);

// ---------- turning ads off/on (any user) ----------
/** Swaps the off/on button on the ad message the user pressed. */
function swapButton(ctx, off) {
  const rows = ctx.callbackQuery?.message?.reply_markup?.inline_keyboard;
  if (!rows) return null;
  const from = off ? 'ad:off' : 'ad:on';
  const next = rows.map((r) =>
    r.map((b) => (b.callback_data === from ? { text: ctx.t(off ? 'btn_ads_on' : 'btn_ads_off'), callback_data: off ? 'ad:on' : 'ad:off' } : b)),
  );
  return ctx.editMessageReplyMarkup({ inline_keyboard: next }).catch(() => {});
}

bot.action('ad:off', async (ctx) => {
  ads.setOptOut(ctx.from.id, true);
  await ctx.answerCbQuery(ctx.t('ads_off_done'), { show_alert: true });
  return swapButton(ctx, true);
});
bot.action('ad:on', async (ctx) => {
  ads.setOptOut(ctx.from.id, false);
  await ctx.answerCbQuery(ctx.t('ads_on_done'), { show_alert: true });
  return swapButton(ctx, false);
});
// Toggle from the home screen of users and guests.
bot.action('ad:tg', async (ctx) => {
  const off = !ads.isOptedOut(ctx.from.id);
  ads.setOptOut(ctx.from.id, off);
  await ctx.answerCbQuery(ctx.t(off ? 'ads_off_done' : 'ads_on_done'), { show_alert: true });
  return require('./common').home(ctx);
});

// ---------- top-up of the ad balance (admins) ----------
const TOPUP_PRESETS = [5, 10, 25, 50, 100];

function topupScreen(ctx) {
  users.clearState(ctx.from.id);
  const min = settings.num('ad_min_topup');
  const presets = TOPUP_PRESETS.filter((n) => n >= min);
  const rows = [presets.slice(0, 3).map((n) => btn(`$${n}`, `ad:tp:${n}`)), presets.slice(3).map((n) => btn(`$${n}`, `ad:tp:${n}`))];
  rows.push([btn(ctx.t('btn_ad_topup_other'), 'ad:tpc')]);
  rows.push(back(ctx));
  return show(ctx, ctx.t('topup_screen', { credit: usd(ads.credit(ctx.from.id)), min: usd(min) }), kb(rows));
}
bot.action('ad:top', staff(topupScreen));

bot.action('ad:tpc', staff((ctx) => states.ask(ctx, ctx.t('topup_prompt', { min: usd(settings.num('ad_min_topup')) }), { k: 'ad_tp' }, [back(ctx, 'ad:top')])));

function validTopup(n) {
  return !Number.isNaN(n) && n >= settings.num('ad_min_topup') && n > 0 && n <= 10000;
}

function methodScreen(ctx, amount) {
  const stars = Math.ceil(amount / settings.num('stars_rate'));
  const rows = [[btn(ctx.t('btn_topup_stars', { stars }), `ad:tm:s:${amount}`)]];
  if (crypto.isConfigured()) rows.push([btn(ctx.t('btn_topup_crypto'), `ad:tm:c:${amount}`)]);
  rows.push(back(ctx, 'ad:top'));
  return show(ctx, ctx.t('topup_method', { amount: usd(amount) }), kb(rows));
}

states.register(
  'ad_tp',
  (ctx) => {
    const n = round2(parseNum(ctx.message.text));
    if (!validTopup(n)) return ctx.reply(ctx.t('topup_invalid', { min: usd(settings.num('ad_min_topup')) }), HTML);
    users.clearState(ctx.from.id);
    return methodScreen(ctx, n);
  },
  'admin',
);

bot.action(
  /^ad:tp:(\d+(?:\.\d{1,2})?)$/,
  staff((ctx) => {
    const n = Number(ctx.match[1]);
    if (!validTopup(n)) return ctx.answerCbQuery();
    return methodScreen(ctx, n);
  }),
);

bot.action(
  /^ad:tm:([sc]):(\d+(?:\.\d{1,2})?)$/,
  staff(async (ctx) => {
    const amount = Number(ctx.match[2]);
    if (!validTopup(amount)) return ctx.answerCbQuery();
    const method = ctx.match[1] === 's' ? 'stars' : 'crypto';
    const tp = ads.createTopup(ctx.from.id, method, amount);
    let link;
    try {
      if (method === 'stars') {
        link = await ctx.telegram.callApi('createInvoiceLink', {
          title: ctx.t('topup_invoice_title').slice(0, 32),
          description: ctx.t('topup_invoice_desc', { amount: usd(amount) }).slice(0, 255),
          payload: `t${tp.id}`,
          currency: 'XTR',
          prices: [{ label: usd(amount), amount: tp.amount }],
        });
        require('../db').run('UPDATE topups SET url = ? WHERE id = ?', link, tp.id);
      } else {
        const inv = await crypto.createInvoice({
          usd: amount,
          description: ctx.t('topup_invoice_desc', { amount: usd(amount) }),
          payload: `t${tp.id}`,
          botUsername: runtime.botUsername,
        });
        link = inv.bot_invoice_url || inv.pay_url || inv.mini_app_invoice_url;
        require('../db').run('UPDATE topups SET url = ?, external_id = ? WHERE id = ?', link, String(inv.invoice_id), tp.id);
      }
    } catch (e) {
      console.error('topup invoice', e.description || e.message);
      return ctx.answerCbQuery(ctx.t('pay_error'), { show_alert: true });
    }
    const rows = [[url(method === 'stars' ? ctx.t('btn_topup_stars', { stars: tp.amount }) : ctx.t('btn_topup_crypto'), link)]];
    if (method === 'crypto') rows.push([btn(ctx.t('btn_check_payment'), `ad:tk:${tp.id}`)]);
    rows.push(back(ctx, 'ad:top'));
    return show(ctx, ctx.t('topup_pay', { amount: usd(amount) }), kb(rows));
  }),
);

bot.action(
  /^ad:tk:(\d+)$/,
  staff(async (ctx) => {
    const tp = ads.getTopup(Number(ctx.match[1]));
    if (!tp || tp.admin_id !== ctx.from.id) return ctx.answerCbQuery();
    if (tp.status === 'pending') await ads.pollTopups(ctx.telegram, [tp]).catch((e) => console.error('topup poll', e.message));
    const fresh = ads.getTopup(tp.id);
    if (fresh.status !== 'paid') return ctx.answerCbQuery(ctx.t('topup_not_paid'), { show_alert: true });
    return menu(ctx);
  }),
);

// ---------- settings (owner) ----------
const NUM_KEYS = {
  ad_cpm: { min: 0, max: 1000 },
  ad_user_hours: { min: 0, max: 720, int: true },
  ad_gap_hours: { min: 0, max: 720, int: true },
  ad_owner_gap_hours: { min: 0, max: 720, int: true },
  ad_min_budget: { min: 0, max: 100000 },
  ad_min_topup: { min: 0.1, max: 10000 },
};

function settingsScreen(ctx) {
  users.clearState(ctx.from.id);
  const n = settings.num;
  return show(
    ctx,
    ctx.t('ad_settings', {
      enabled: onOff(settings.bool('ads_enabled')),
      moderation: onOff(settings.bool('ad_moderation')),
      cpm: usd(n('ad_cpm')),
      hours: n('ad_user_hours'),
      gap: n('ad_gap_hours'),
      owner_gap: n('ad_owner_gap_hours'),
      min_budget: usd(n('ad_min_budget')),
      min_topup: usd(n('ad_min_topup')),
    }),
    kb([
      [btn(`${onOff(settings.bool('ads_enabled'))} ${ctx.t('btn_ad_enabled')}`, 'ad:st:ads_enabled')],
      [btn(`${onOff(settings.bool('ad_moderation'))} ${ctx.t('btn_ad_moderation')}`, 'ad:st:ad_moderation')],
      [btn(ctx.t('btn_ad_cpm'), 'ad:se:ad_cpm'), btn(ctx.t('btn_ad_user_hours'), 'ad:se:ad_user_hours')],
      [btn(ctx.t('btn_ad_gap'), 'ad:se:ad_gap_hours'), btn(ctx.t('btn_ad_owner_gap'), 'ad:se:ad_owner_gap_hours')],
      [btn(ctx.t('btn_ad_min_budget'), 'ad:se:ad_min_budget'), btn(ctx.t('btn_ad_min_topup'), 'ad:se:ad_min_topup')],
      back(ctx),
    ]),
  );
}
bot.action('ad:set', ownerOnly(settingsScreen));

bot.action(
  /^ad:st:(ads_enabled|ad_moderation)$/,
  ownerOnly((ctx) => {
    const key = ctx.match[1];
    settings.setSetting(key, settings.bool(key) ? '0' : '1');
    return settingsScreen(ctx);
  }),
);

bot.action(
  /^ad:se:([a-z_]+)$/,
  ownerOnly((ctx) => {
    const key = ctx.match[1];
    if (!NUM_KEYS[key]) return ctx.answerCbQuery();
    return states.ask(ctx, ctx.t(`ad_set_${key}`, { current: esc(settings.getSetting(key)) }), { k: 'ad_se', key }, [back(ctx, 'ad:set')]);
  }),
);

states.register(
  'ad_se',
  (ctx, st) => {
    const spec = NUM_KEYS[st.key];
    if (!spec) return;
    const n = parseNum(ctx.message.text);
    if (Number.isNaN(n) || n < spec.min || n > spec.max || (spec.int && !Number.isInteger(n))) return ctx.reply(ctx.t('invalid_value'));
    settings.setSetting(st.key, String(n));
    users.clearState(ctx.from.id);
    return settingsScreen(ctx);
  },
  'owner',
);

module.exports = { composer: bot, menu };
