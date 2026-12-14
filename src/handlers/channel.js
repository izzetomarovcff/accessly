// Channel settings screens (c:*) — shared by admins (own channels) and the owner (any channel).
const { Composer } = require('telegraf');
const runtime = require('../runtime');
const { get, all, run, val } = require('../db');
const { now, esc, usd, round2, fmtDate, mention, parseNum, entitiesToHtml, stripHtml, chunk } = require('../utils');
const { t, enabledLangs, langLabel } = require('../i18n');
const { btn, styled, BUTTON_STYLES, url, kb, show, sendMedia, onOff, HTML } = require('../ui');
const users = require('../services/users');
const channels = require('../services/channels');
const offer = require('../services/offer');
const subs = require('../services/subs');
const access = require('../services/access');
const referrals = require('../services/referrals');
const crypto = require('../services/cryptopay');
const states = require('./states');

const bot = new Composer();

/** Loads the channel from ctx.match[1] and checks permission. */
function load(ctx, id = Number(ctx.match[1])) {
  const ch = channels.getChannel(id);
  if (!channels.canManage(ctx.from.id, ch)) {
    ctx.answerCbQuery(ctx.t('no_access'), { show_alert: true });
    return null;
  }
  return ch;
}

const backTarget = (ctx, ch) => (ch.owner_id === ctx.from.id ? 'a:ch:0' : 'o:chans:0');

function checklist(lang, ch) {
  const plans = channels.plans(ch.id, true);
  const m = offer.methods(ch);
  const methods = [m.ref && '🎁', m.stars && '⭐', m.crypto && '💎'].filter(Boolean).join(' ');
  const lines = [
    `${ch.bot_ok ? '✅' : '❌'} ${t(lang, 'chk_admin')}`,
    `${ch.can_ban ? '✅' : '⚠️'} ${t(lang, 'chk_ban')}`,
    `${ch.username ? '⚠️' : '✅'} ${t(lang, 'chk_private')}`,
    `${plans.length ? '✅' : '⚠️'} ${t(lang, 'chk_plans', { n: plans.length })}`,
    `${methods ? '✅' : '⚠️'} ${t(lang, 'chk_methods', { list: methods || '—' })}`,
    `${ch.active ? '🟢' : '⏸'} ${t(lang, ch.active ? 'chk_active' : 'chk_paused')}`,
  ];
  return lines.join('\n');
}

const shareUrl = (link) => `https://t.me/share/url?url=${encodeURIComponent(link)}`;

/**
 * Message sent to the admin when a channel is connected or the bot's rights change:
 * status checklist + the "request to join" link to share (once the bot has the rights).
 */
function connectionReport(lang, ch, isNew = false) {
  const head = t(lang, isNew ? 'channel_connected' : 'channel_rechecked', { title: esc(ch.title) });
  let text = `${head}\n\n${checklist(lang, ch)}`;
  if (!(ch.bot_ok && ch.invite_link)) text += `\n\n${t(lang, 'recheck_bad')}`;
  return { text, markup: kb([[btn(t(lang, 'btn_open_settings'), `c:v:${ch.id}`)]]) };
}

/** The dedicated "share ONLY this link" message (null while the bot can't create links). */
function linkMessage(lang, ch) {
  if (!ch.bot_ok || !ch.invite_link) return null;
  let text = `${t(lang, 'channel_share_link', {
    link: esc(ch.invite_link),
    botlink: esc(`https://t.me/${runtime.botUsername}?start=c${ch.id}`),
  })}\n\n${t(lang, 'share_only_this')}`;
  if (ch.username) text += `\n\n${t(lang, 'channel_public_warning', { username: esc(ch.username) })}`;
  return { text, markup: kb([[url(t(lang, 'btn_share_link'), shareUrl(ch.invite_link))]]) };
}

const activeSubsCount = (cid) =>
  val(`SELECT COUNT(*) AS c FROM subscriptions WHERE channel_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`, cid, now()) || 0;

function view(ctx, ch) {
  const revenue = val('SELECT COALESCE(SUM(gross), 0) AS s FROM earnings WHERE channel_id = ?', ch.id) || 0;
  const owner = ch.owner_id !== ctx.from.id ? `\n${ctx.t('ch_owner_line', { user: mention(users.getUser(ch.owner_id) || { id: ch.owner_id }) })}` : '';
  const text = ctx.t('channel_view', {
    title: esc(ch.title),
    type: ctx.t(ch.type === 'channel' ? 'type_channel' : 'type_group'),
    checklist: checklist(ctx.lang, ch),
    subs: activeSubsCount(ch.id),
    revenue: usd(revenue),
  }) + owner;
  const nPlans = channels.plans(ch.id).length;
  return show(
    ctx,
    text,
    kb([
      [btn(ctx.t('btn_media'), `c:m:${ch.id}`), btn(ctx.t('btn_text'), `c:t:${ch.id}`)],
      [btn(ctx.t('btn_plans', { n: nPlans }), `c:p:${ch.id}`), btn(ctx.t('btn_referral'), `c:r:${ch.id}`)],
      [btn(`${onOff(ch.stars_enabled)} ${ctx.t('btn_stars_short')}`, `c:st:${ch.id}`), btn(`${onOff(ch.crypto_enabled)} ${ctx.t('btn_crypto_short')}`, `c:ct:${ch.id}`)],
      [btn(ctx.t('btn_preview'), `c:pv:${ch.id}`), btn(ctx.t('btn_stats'), `c:s:${ch.id}`)],
      [btn(`${onOff(offer.hasPreview(ch))} ${ctx.t('btn_ch_preview')}`, `c:cp:${ch.id}`)],
      [btn(`${onOff(offer.hasMain(ch))} ${ctx.t('btn_ch_main')}`, `c:mc:${ch.id}`)],
      [btn(ctx.t('btn_subscribers'), `c:u:${ch.id}`), btn(ctx.t('btn_links'), `c:l:${ch.id}`)],
      [btn(ctx.t('btn_recheck'), `c:rc:${ch.id}`), btn(ctx.t(ch.active ? 'btn_pause' : 'btn_resume'), `c:tg:${ch.id}`)],
      [btn(ctx.t('btn_remove_channel'), `c:del:${ch.id}`)],
      [btn(ctx.t('btn_back'), backTarget(ctx, ch))],
    ]),
  );
}

const openView = (ctx, id) => {
  const ch = load(ctx, id);
  if (ch) return view(ctx, ch);
};

bot.action(/^c:v:(\d+)$/, (ctx) => openView(ctx));

// ---------- media ----------
bot.action(/^c:m:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  const current = ch.media_type ? ctx.t(`media_${ch.media_type}`) : ctx.t('media_none');
  return states.ask(ctx, ctx.t('media_prompt', { current }), { k: 'ch_media', cid: ch.id }, [
    ch.media_type ? [btn(ctx.t('btn_remove_media'), `c:mr:${ch.id}`)] : null,
    [btn(ctx.t('btn_back'), `c:v:${ch.id}`)],
  ].filter(Boolean));
});

bot.action(/^c:mr:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { media_type: null, media_id: null });
  users.clearState(ctx.from.id);
  ctx.answerCbQuery(ctx.t('saved'));
  return openView(ctx, ch.id);
});

states.register(
  'ch_media',
  async (ctx, st) => {
    const ch = channels.getChannel(st.cid);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const m = ctx.message;
    let type = null;
    let fileId = null;
    if (m.photo) [type, fileId] = ['photo', m.photo[m.photo.length - 1].file_id];
    else if (m.video) [type, fileId] = ['video', m.video.file_id];
    else if (m.animation) [type, fileId] = ['animation', m.animation.file_id];
    if (!type) return ctx.reply(ctx.t('media_invalid'));
    channels.update(ch.id, { media_type: type, media_id: fileId });
    if (m.caption) channels.setCaption(ch.id, 'default', entitiesToHtml(m.caption, m.caption_entities));
    users.clearState(ctx.from.id);
    return ctx.reply(ctx.t(m.caption ? 'media_saved_with_caption' : 'media_saved'), {
      ...HTML,
      ...kb([[btn(ctx.t('btn_preview'), `c:pv:${ch.id}`), btn(ctx.t('btn_back_channel'), `c:v:${ch.id}`)]]),
    });
  },
  'admin',
);

// ---------- caption / text (per language) ----------
function captionLangs(ctx, ch) {
  users.clearState(ctx.from.id);
  const caps = channels.captions(ch);
  const rows = [[btn(`${caps.default ? '✅' : '➕'} ${ctx.t('lang_default_all')}`, `c:tl:${ch.id}:default`)]];
  rows.push(...chunk(enabledLangs().map((c) => btn(`${caps[c] ? '✅' : '▫️'} ${langLabel(c)}`, `c:tl:${ch.id}:${c}`)), 2));
  rows.push([btn(ctx.t('btn_back'), `c:v:${ch.id}`)]);
  return show(ctx, ctx.t('caption_langs', { title: esc(ch.title) }), kb(rows));
}

bot.action(/^c:t:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return captionLangs(ctx, ch);
});

bot.action(/^c:tl:(\d+):([a-z]{2}|default)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  const code = ctx.match[2];
  const caps = channels.captions(ch);
  const label = code === 'default' ? ctx.t('lang_default_all') : langLabel(code);
  const current = caps[code] || `<i>${ctx.t('caption_not_set')}</i>`;
  const limit = ch.media_type ? 1024 : 4096;
  return states.ask(ctx, ctx.t('caption_prompt', { lang: label, current, limit }), { k: 'ch_caption', cid: ch.id, code }, [
    caps[code] ? [btn(ctx.t('btn_reset'), `c:tr:${ch.id}:${code}`)] : null,
    [btn(ctx.t('btn_back'), `c:t:${ch.id}`)],
  ].filter(Boolean));
});

bot.action(/^c:tr:(\d+):([a-z]{2}|default)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.setCaption(ch.id, ctx.match[2], null);
  users.clearState(ctx.from.id);
  ctx.answerCbQuery(ctx.t('saved'));
  return captionLangs(ctx, channels.getChannel(ch.id));
});

states.register(
  'ch_caption',
  async (ctx, st) => {
    const ch = channels.getChannel(st.cid);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const m = ctx.message;
    if (!m.text) return ctx.reply(ctx.t('text_expected'));
    const limit = ch.media_type ? 1024 : 4096;
    if (m.text.length > limit) return ctx.reply(ctx.t('caption_too_long', { limit, len: m.text.length }));
    let html = entitiesToHtml(m.text, m.entities);
    // Validate the HTML by sending it back as the preview; fall back to plain text if Telegram rejects it.
    try {
      await ctx.reply(html, HTML);
    } catch {
      html = esc(m.text);
    }
    channels.setCaption(ch.id, st.code, html);
    users.clearState(ctx.from.id);
    return ctx.reply(ctx.t('caption_saved'), {
      ...HTML,
      ...kb([[btn(ctx.t('btn_preview'), `c:pv:${ch.id}`), btn(ctx.t('btn_text'), `c:t:${ch.id}`)], [btn(ctx.t('btn_back_channel'), `c:v:${ch.id}`)]]),
    });
  },
  'admin',
);

// ---------- plans ----------
function planLine(ctx, p) {
  const prices = [p.stars ? `${p.stars} ⭐` : null, p.usd ? usd(p.usd) : null].filter(Boolean).join(' · ') || '—';
  return `${p.active ? '🟢' : '⏸'} ${subs.durText(ctx.lang, p.days)} — ${prices}`;
}

function plansScreen(ctx, ch) {
  users.clearState(ctx.from.id);
  const list = channels.plans(ch.id);
  const text = ctx.t('plans_screen', { title: esc(ch.title), list: list.length ? list.map((p) => planLine(ctx, p)).join('\n') : ctx.t('plans_empty') });
  const rows = list.map((p) => [btn(planLine(ctx, p), `c:pe:${p.id}`)]);
  rows.push([btn(ctx.t('btn_add_plan'), `c:pa:${ch.id}`)]);
  rows.push([btn(ctx.t('btn_back'), `c:v:${ch.id}`)]);
  return show(ctx, text, kb(rows));
}

bot.action(/^c:p:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return plansScreen(ctx, ch);
});

bot.action(/^c:pa:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  const quick = [7, 30, 90, 180, 365].map((d) => btn(subs.durText(ctx.lang, d), `c:pd:${ch.id}:${d}`));
  return states.ask(ctx, ctx.t('plan_ask_days'), { k: 'plan_days', cid: ch.id }, [
    quick.slice(0, 3),
    [...quick.slice(3), btn(ctx.t('dur_forever'), `c:pd:${ch.id}:0`)],
  ]);
});

function askStars(ctx, cid, days) {
  return states.ask(ctx, ctx.t('plan_ask_stars', { dur: subs.durText(ctx.lang, days) }), { k: 'plan_stars', cid, days }, [
    [btn(ctx.t('btn_skip_method'), `c:pz:${cid}:${days}`)],
  ]);
}

function askUsd(ctx, cid, days, stars) {
  return states.ask(ctx, ctx.t('plan_ask_usd', { dur: subs.durText(ctx.lang, days) }), { k: 'plan_usd', cid, days, stars }, [
    [btn(ctx.t('btn_skip_method'), `c:pu:${cid}:${days}:${stars}`)],
  ]);
}

async function finishPlan(ctx, cid, days, stars, usdPrice) {
  const ch = channels.getChannel(cid);
  if (!channels.canManage(ctx.from.id, ch)) return;
  users.clearState(ctx.from.id);
  if (!stars && !usdPrice) {
    return ctx.reply(ctx.t('plan_need_price'), { ...HTML, ...kb([[btn(ctx.t('btn_add_plan'), `c:pa:${cid}`)], [btn(ctx.t('btn_back'), `c:p:${cid}`)]]) });
  }
  channels.addPlan(cid, days, stars, usdPrice);
  if (ctx.callbackQuery) ctx.answerCbQuery(ctx.t('saved'));
  else await ctx.reply(ctx.t('plan_created'), HTML);
  return plansScreen(ctx, ch);
}

bot.action(/^c:pd:(\d+):(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return askStars(ctx, ch.id, Number(ctx.match[2]));
});
bot.action(/^c:pz:(\d+):(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return askUsd(ctx, ch.id, Number(ctx.match[2]), 0);
});
bot.action(/^c:pu:(\d+):(\d+):(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return finishPlan(ctx, ch.id, Number(ctx.match[2]), Number(ctx.match[3]), 0);
});

states.register(
  'plan_days',
  (ctx, st) => {
    const n = parseNum(ctx.message.text);
    if (!Number.isInteger(n) || n < 0 || n > 3650) return ctx.reply(ctx.t('invalid_number'));
    return askStars(ctx, st.cid, n);
  },
  'admin',
);
states.register(
  'plan_stars',
  (ctx, st) => {
    const n = parseNum(ctx.message.text);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return ctx.reply(ctx.t('invalid_number'));
    return askUsd(ctx, st.cid, st.days, n);
  },
  'admin',
);
states.register(
  'plan_usd',
  (ctx, st) => {
    const n = parseNum(ctx.message.text);
    if (Number.isNaN(n) || n < 0 || n > 100000 || (n > 0 && n < 0.1)) return ctx.reply(ctx.t('invalid_usd'));
    return finishPlan(ctx, st.cid, st.days, st.stars, round2(n));
  },
  'admin',
);

function loadPlan(ctx) {
  const p = channels.getPlan(Number(ctx.match[1]));
  const ch = p && load(ctx, p.channel_id);
  return ch ? { p, ch } : {};
}

function planScreen(ctx, p) {
  users.clearState(ctx.from.id);
  return show(
    ctx,
    ctx.t('plan_view', {
      dur: subs.durText(ctx.lang, p.days),
      stars: p.stars ? `${p.stars} ⭐` : '—',
      usd: p.usd ? usd(p.usd) : '—',
      status: ctx.t(p.active ? 'chk_active' : 'chk_paused'),
      sold: val(`SELECT COUNT(*) AS c FROM payments WHERE plan_id = ? AND status = 'paid'`, p.id) || 0,
    }),
    kb([
      [btn(ctx.t('btn_edit_days'), `c:pf:${p.id}:days`)],
      [btn(ctx.t('btn_edit_stars'), `c:pf:${p.id}:stars`), btn(ctx.t('btn_edit_usd'), `c:pf:${p.id}:usd`)],
      [btn(ctx.t(p.active ? 'btn_pause' : 'btn_resume'), `c:pt:${p.id}`), btn(ctx.t('btn_delete'), `c:px:${p.id}`)],
      [btn(ctx.t('btn_back'), `c:p:${p.channel_id}`)],
    ]),
  );
}

bot.action(/^c:pe:(\d+)$/, (ctx) => {
  const { p } = loadPlan(ctx);
  if (p) return planScreen(ctx, p);
});
bot.action(/^c:pt:(\d+)$/, (ctx) => {
  const { p } = loadPlan(ctx);
  if (!p) return;
  run('UPDATE plans SET active = 1 - active WHERE id = ?', p.id);
  return planScreen(ctx, channels.getPlan(p.id));
});
bot.action(/^c:px:(\d+)$/, (ctx) => {
  const { p, ch } = loadPlan(ctx);
  if (!p) return;
  run('DELETE FROM plans WHERE id = ?', p.id);
  ctx.answerCbQuery(ctx.t('deleted'));
  return plansScreen(ctx, ch);
});
bot.action(/^c:pf:(\d+):(days|stars|usd)$/, (ctx) => {
  const { p } = loadPlan(ctx);
  if (!p) return;
  const field = ctx.match[2];
  return states.ask(ctx, ctx.t(`plan_edit_${field}`), { k: 'plan_field', pid: p.id, field }, [[btn(ctx.t('btn_back'), `c:pe:${p.id}`)]]);
});
states.register(
  'plan_field',
  async (ctx, st) => {
    const p = channels.getPlan(st.pid);
    const ch = p && channels.getChannel(p.channel_id);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const n = parseNum(ctx.message.text);
    const valid =
      st.field === 'usd' ? !Number.isNaN(n) && n >= 0 && n <= 100000 && !(n > 0 && n < 0.1) : Number.isInteger(n) && n >= 0 && n <= (st.field === 'days' ? 3650 : 100000);
    if (!valid) return ctx.reply(ctx.t('invalid_number'));
    const next = { ...p, [st.field]: st.field === 'usd' ? round2(n) : n };
    if (!next.stars && !next.usd) return ctx.reply(ctx.t('plan_need_price'));
    run(`UPDATE plans SET ${st.field} = ? WHERE id = ?`, next[st.field], p.id);
    users.clearState(ctx.from.id);
    await ctx.reply(ctx.t('saved'));
    return planScreen(ctx, channels.getPlan(p.id));
  },
  'admin',
);

// ---------- referral settings ----------
function refScreen(ctx, ch) {
  users.clearState(ctx.from.id);
  return show(
    ctx,
    ctx.t('ref_settings', {
      title: esc(ch.title),
      status: onOff(ch.ref_enabled),
      need: ch.ref_required,
      days: subs.durText(ctx.lang, ch.ref_days),
      invited: referrals.invitedCount(ch.id),
      rewarded: val(`SELECT COUNT(*) AS c FROM subscriptions WHERE channel_id = ? AND source = 'referral'`, ch.id) || 0,
    }),
    kb([
      [btn(`${onOff(ch.ref_enabled)} ${ctx.t('btn_ref_toggle')}`, `c:rt:${ch.id}`)],
      [btn(ctx.t('btn_ref_need', { n: ch.ref_required }), `c:rn:${ch.id}`), btn(ctx.t('btn_ref_days', { dur: subs.durText(ctx.lang, ch.ref_days) }), `c:rd:${ch.id}`)],
      [btn(ctx.t('btn_back'), `c:v:${ch.id}`)],
    ]),
  );
}
bot.action(/^c:r:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return refScreen(ctx, ch);
});
bot.action(/^c:rt:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { ref_enabled: ch.ref_enabled ? 0 : 1 });
  return refScreen(ctx, channels.getChannel(ch.id));
});
bot.action(/^c:r(n|d):(\d+)$/, (ctx) => {
  const ch = load(ctx, Number(ctx.match[2]));
  if (!ch) return;
  const field = ctx.match[1] === 'n' ? 'ref_required' : 'ref_days';
  return states.ask(ctx, ctx.t(field === 'ref_required' ? 'ref_ask_need' : 'ref_ask_days'), { k: 'ref_num', cid: ch.id, field }, [
    [btn(ctx.t('btn_back'), `c:r:${ch.id}`)],
  ]);
});
states.register(
  'ref_num',
  async (ctx, st) => {
    const ch = channels.getChannel(st.cid);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const n = parseNum(ctx.message.text);
    const max = st.field === 'ref_required' ? 1000 : 3650;
    const min = st.field === 'ref_required' ? 1 : 0;
    if (!Number.isInteger(n) || n < min || n > max) return ctx.reply(ctx.t('invalid_number'));
    channels.update(ch.id, { [st.field]: n });
    await ctx.reply(ctx.t('saved'));
    return refScreen(ctx, channels.getChannel(ch.id));
  },
  'admin',
);

// ---------- payment method toggles ----------
bot.action(/^c:st:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { stars_enabled: ch.stars_enabled ? 0 : 1 });
  return openView(ctx, ch.id);
});
bot.action(/^c:ct:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  if (!ch.crypto_enabled && !crypto.isConfigured()) ctx.answerCbQuery(ctx.t('crypto_not_configured_admin'), { show_alert: true });
  channels.update(ch.id, { crypto_enabled: ch.crypto_enabled ? 0 : 1 });
  return openView(ctx, ch.id);
});

// ---------- preview ----------
bot.action(/^c:pv:(\d+)$/, async (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  ctx.answerCbQuery(ctx.t('preview_sent'));
  try {
    await offer.send(ctx.telegram, ctx.chat.id, ch, ctx.lang);
  } catch (e) {
    await ctx.reply(ctx.t('preview_failed', { error: esc(e.description || e.message) }), HTML);
  }
});

// ---------- "View channel" preview for users ----------
const STYLE_ICON = { success: '🟢', primary: '🔵', danger: '🔴', none: '⚪️' };
const styleOf = (ch, field = 'preview_style') => (BUTTON_STYLES.includes(ch[field]) ? ch[field] : 'none');

function previewScreen(ctx, ch) {
  users.clearState(ctx.from.id);
  const style = styleOf(ch);
  const text = ctx.t('chp_screen', {
    title: esc(ch.title),
    status: onOff(offer.hasPreview(ch)),
    media: ch.preview_type ? ctx.t(`media_${ch.preview_type}`) : ctx.t('media_none'),
    color: `${STYLE_ICON[style]} ${ctx.t(`color_${style}`)}`,
  });
  const label = ctx.t(ch.type === 'channel' ? 'btn_view_channel' : 'btn_view_group');
  return show(
    ctx,
    text,
    kb([
      [btn(`${onOff(ch.preview_on)} ${ctx.t('btn_chp_show')}`, `c:cpt:${ch.id}`)],
      [btn(ctx.t('btn_chp_media'), `c:cpm:${ch.id}`), btn(`${STYLE_ICON[style]} ${ctx.t('btn_chp_color')}`, `c:cpc:${ch.id}`)],
      ch.preview_id ? [styled(btn(label, `c:cpv:${ch.id}`), ch.preview_style), btn(ctx.t('btn_remove_media'), `c:cpr:${ch.id}`)] : null,
      [btn(ctx.t('btn_back'), `c:v:${ch.id}`)],
    ]),
  );
}

bot.action(/^c:cp:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return previewScreen(ctx, ch);
});

bot.action(/^c:cpt:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  if (!ch.preview_on && !ch.preview_id) return ctx.answerCbQuery(ctx.t('chp_need_media'), { show_alert: true });
  channels.update(ch.id, { preview_on: ch.preview_on ? 0 : 1 });
  return previewScreen(ctx, channels.getChannel(ch.id));
});

bot.action(/^c:cpm:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  return states.ask(ctx, ctx.t('chp_media_prompt'), { k: 'ch_pmedia', cid: ch.id }, [[btn(ctx.t('btn_back'), `c:cp:${ch.id}`)]]);
});

states.register(
  'ch_pmedia',
  (ctx, st) => {
    const ch = channels.getChannel(st.cid);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const m = ctx.message;
    let type = null;
    let fileId = null;
    if (m.photo) [type, fileId] = ['photo', m.photo[m.photo.length - 1].file_id];
    else if (m.video) [type, fileId] = ['video', m.video.file_id];
    else if (m.animation) [type, fileId] = ['animation', m.animation.file_id];
    if (!type) return ctx.reply(ctx.t('media_invalid'));
    const text = m.caption ? entitiesToHtml(m.caption, m.caption_entities) : null;
    // Turn the button on automatically the first time media is added.
    channels.update(ch.id, { preview_type: type, preview_id: fileId, preview_text: text, ...(ch.preview_id ? {} : { preview_on: 1 }) });
    users.clearState(ctx.from.id);
    return ctx.reply(ctx.t('chp_saved'), { ...HTML, ...kb([[btn(ctx.t('btn_ch_preview'), `c:cp:${ch.id}`)]]) });
  },
  'admin',
);

bot.action(/^c:cpr:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { preview_on: 0, preview_type: null, preview_id: null, preview_text: null });
  return previewScreen(ctx, channels.getChannel(ch.id));
});

// Color pickers: each option is drawn in its own color. p = preview button, m = main channel button.
const COLOR_TARGET = {
  cp: { field: 'preview_style', back: 'c:cp', screen: (ctx, ch) => previewScreen(ctx, ch) },
  mc: { field: 'main_style', back: 'c:mc', screen: (ctx, ch) => mainScreen(ctx, ch) },
};

bot.action(/^c:(cp|mc)c:(\d+)$/, (ctx) => {
  const target = COLOR_TARGET[ctx.match[1]];
  const ch = load(ctx, Number(ctx.match[2]));
  if (!ch) return;
  const cur = styleOf(ch, target.field);
  const opt = (style) => styled(btn(`${cur === style ? '✅ ' : ''}${STYLE_ICON[style]} ${ctx.t(`color_${style}`)}`, `c:${ctx.match[1]}s:${ch.id}:${style}`), style);
  return show(
    ctx,
    ctx.t('chp_color_prompt'),
    kb([[opt('success')], [opt('primary')], [opt('danger')], [opt('none')], [btn(ctx.t('btn_back'), `${target.back}:${ch.id}`)]]),
  );
});

bot.action(/^c:(cp|mc)s:(\d+):(success|primary|danger|none)$/, (ctx) => {
  const target = COLOR_TARGET[ctx.match[1]];
  const ch = load(ctx, Number(ctx.match[2]));
  if (!ch) return;
  channels.update(ch.id, { [target.field]: ctx.match[3] });
  return target.screen(ctx, channels.getChannel(ch.id));
});

// ---------- "Main channel" link button ----------
function mainScreen(ctx, ch) {
  users.clearState(ctx.from.id);
  const style = styleOf(ch, 'main_style');
  return show(
    ctx,
    ctx.t('chm_screen', {
      title: esc(ch.title),
      status: onOff(offer.hasMain(ch)),
      link: ch.main_url ? esc(ch.main_url) : '—',
      color: `${STYLE_ICON[style]} ${ctx.t(`color_${style}`)}`,
    }),
    kb([
      [btn(`${onOff(ch.main_on)} ${ctx.t('btn_chp_show')}`, `c:mct:${ch.id}`)],
      [btn(ctx.t('btn_chm_link'), `c:mcl:${ch.id}`), btn(`${STYLE_ICON[style]} ${ctx.t('btn_chp_color')}`, `c:mcc:${ch.id}`)],
      ch.main_url ? [styled(url(ctx.t('btn_main_channel'), ch.main_url), ch.main_style), btn(ctx.t('btn_chm_remove'), `c:mcr:${ch.id}`)] : null,
      [btn(ctx.t('btn_back'), `c:v:${ch.id}`)],
    ]),
  );
}

bot.action(/^c:mc:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return mainScreen(ctx, ch);
});

bot.action(/^c:mct:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  if (!ch.main_on && !ch.main_url) return ctx.answerCbQuery(ctx.t('chm_need_link'), { show_alert: true });
  channels.update(ch.id, { main_on: ch.main_on ? 0 : 1 });
  return mainScreen(ctx, channels.getChannel(ch.id));
});

bot.action(/^c:mcl:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  return states.ask(ctx, ctx.t('chm_link_prompt'), { k: 'ch_mlink', cid: ch.id }, [[btn(ctx.t('btn_back'), `c:mc:${ch.id}`)]]);
});

/** Accepts https://… links, t.me/… and @username; returns a normalized https URL or null. */
function normalizeLink(raw) {
  const s = String(raw || '').trim();
  const at = /^@([A-Za-z0-9_]{4,32})$/.exec(s);
  if (at) return `https://t.me/${at[1]}`;
  if (/^t\.me\//i.test(s)) return `https://${s}`;
  if (/^https?:\/\/[^\s]+$/i.test(s) && s.length <= 512) return s.replace(/^http:\/\//i, 'https://');
  return null;
}

states.register(
  'ch_mlink',
  (ctx, st) => {
    const ch = channels.getChannel(st.cid);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const link = normalizeLink(ctx.message.text);
    if (!link) return ctx.reply(ctx.t('chm_link_invalid'), HTML);
    // Turn the button on automatically the first time a link is added.
    channels.update(ch.id, { main_url: link, ...(ch.main_url ? {} : { main_on: 1 }) });
    users.clearState(ctx.from.id);
    return ctx.reply(ctx.t('chm_saved'), { ...HTML, ...kb([[btn(ctx.t('btn_ch_main'), `c:mc:${ch.id}`)]]) });
  },
  'admin',
);

bot.action(/^c:mcr:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { main_on: 0, main_url: null });
  return mainScreen(ctx, channels.getChannel(ch.id));
});

// What users see after pressing the button.
bot.action(/^c:cpv:(\d+)$/, async (ctx) => {
  const ch = load(ctx);
  if (!ch || !ch.preview_id) return;
  await sendMedia(ctx.telegram, ctx.chat.id, {
    type: ch.preview_type,
    fileId: ch.preview_id,
    caption: ch.preview_text || ctx.t('chp_default_caption', { title: esc(ch.title) }),
    markup: kb([[btn(ctx.t('btn_back_to_offer'), `j:pb:${ch.id}`)]]),
  }).catch((e) => ctx.reply(ctx.t('preview_failed', { error: esc(e.description || e.message) }), HTML));
});

// ---------- stats ----------
bot.action(/^c:s:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  const ts = now();
  const q = (sql, ...p) => val(sql, ...p) || 0;
  const paid = (method) => q(`SELECT COUNT(*) AS c FROM payments WHERE channel_id = ? AND status = 'paid' AND method = ?`, ch.id, method);
  const reqs = q('SELECT COUNT(*) AS c FROM join_requests WHERE channel_id = ?', ch.id);
  const buyers = q(`SELECT COUNT(DISTINCT user_id) AS c FROM payments WHERE channel_id = ? AND status = 'paid'`, ch.id);
  const text = ctx.t('channel_stats', {
    title: esc(ch.title),
    active: activeSubsCount(ch.id),
    total: q('SELECT COUNT(*) AS c FROM subscriptions WHERE channel_id = ?', ch.id),
    expired: q(`SELECT COUNT(*) AS c FROM subscriptions WHERE channel_id = ? AND status = 'expired'`, ch.id),
    requests: reqs,
    pending: q(`SELECT COUNT(*) AS c FROM join_requests WHERE channel_id = ? AND status = 'pending'`, ch.id),
    stars_n: paid('stars'),
    stars_sum: q(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE channel_id = ? AND status = 'paid' AND method = 'stars'`, ch.id),
    crypto_n: paid('crypto'),
    crypto_sum: usd(q(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE channel_id = ? AND status = 'paid' AND method = 'crypto'`, ch.id)),
    gross: usd(q('SELECT COALESCE(SUM(gross), 0) AS s FROM earnings WHERE channel_id = ?', ch.id)),
    net: usd(q('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE channel_id = ?', ch.id)),
    today: usd(q('SELECT COALESCE(SUM(gross), 0) AS s FROM earnings WHERE channel_id = ? AND created_at > ?', ch.id, ts - 86400)),
    month: usd(q('SELECT COALESCE(SUM(gross), 0) AS s FROM earnings WHERE channel_id = ? AND created_at > ?', ch.id, ts - 30 * 86400)),
    refs: referrals.invitedCount(ch.id),
    conv: reqs ? `${Math.round((buyers / reqs) * 100)}%` : '—',
  });
  return show(ctx, text, kb([[btn(ctx.t('btn_refresh'), `c:s:${ch.id}`)], [btn(ctx.t('btn_back'), `c:v:${ch.id}`)]]));
});

// ---------- subscribers ----------
bot.action(/^c:u:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  users.clearState(ctx.from.id);
  const list = all(
    `SELECT s.*, u.username, u.first_name, u.last_name FROM subscriptions s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.channel_id = ? AND s.status = 'active' AND (s.expires_at IS NULL OR s.expires_at > ?) ORDER BY s.updated_at DESC LIMIT 15`,
    ch.id,
    now(),
  );
  const lines = list.map((s) => `• ${mention({ ...s, id: s.user_id })} — ${s.expires_at ? fmtDate(s.expires_at) : '♾'} (${ctx.t(`src_${s.source}`)})`);
  return show(
    ctx,
    ctx.t('subscribers_screen', { title: esc(ch.title), n: activeSubsCount(ch.id), list: lines.join('\n') || '—' }),
    kb([
      [btn(ctx.t('btn_export_csv'), `c:ux:${ch.id}`), btn(ctx.t('btn_grant'), `c:ug:${ch.id}`)],
      [btn(ctx.t('btn_back'), `c:v:${ch.id}`)],
    ]),
  );
});

bot.action(/^c:ux:(\d+)$/, async (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  const rows = all(
    `SELECT s.*, u.username, u.first_name, u.last_name FROM subscriptions s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.channel_id = ? ORDER BY s.id`,
    ch.id,
  );
  const csvq = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['user_id,username,name,source,status,starts_at,expires_at'];
  for (const s of rows) {
    lines.push(
      [s.user_id, s.username, [s.first_name, s.last_name].filter(Boolean).join(' '), s.source, s.status, fmtDate(s.starts_at), s.expires_at ? fmtDate(s.expires_at) : 'lifetime']
        .map(csvq)
        .join(','),
    );
  }
  ctx.answerCbQuery();
  return ctx.replyWithDocument({ source: Buffer.from('﻿' + lines.join('\n'), 'utf8'), filename: `subscribers_${ch.id}.csv` });
});

bot.action(/^c:ug:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return states.ask(ctx, ctx.t('grant_prompt'), { k: 'ch_grant', cid: ch.id }, [[btn(ctx.t('btn_back'), `c:u:${ch.id}`)]]);
});

states.register(
  'ch_grant',
  async (ctx, st) => {
    const ch = channels.getChannel(st.cid);
    if (!channels.canManage(ctx.from.id, ch)) return;
    const [who, daysRaw] = String(ctx.message.text || '').trim().split(/\s+/);
    const days = parseNum(daysRaw ?? '');
    const target = users.findUser(who) || (/^\d+$/.test(who || '') ? { id: Number(who) } : null);
    if (!target || !Number.isInteger(days) || days < 0 || days > 3650) return ctx.reply(ctx.t('grant_invalid'));
    users.clearState(ctx.from.id);
    const sub = subs.activate({ userId: target.id, channelId: ch.id, days, source: 'manual' });
    const lang = users.langOf(target.id);
    const until = sub.expires_at ? fmtDate(sub.expires_at) : t(lang, 'dur_forever');
    const result = await access.deliver(ctx.telegram, target.id, ch, lang, { prefix: t(lang, 'grant_user_notice', { title: esc(ch.title), until }) });
    const extra = result.status === 'link' ? `\n\n${ctx.t('grant_link_for_admin', { link: esc(result.link) })}` : '';
    return ctx.reply(ctx.t('grant_done', { user: mention(target), until }) + extra, {
      ...HTML,
      ...kb([[btn(ctx.t('btn_back_channel'), `c:v:${ch.id}`)]]),
    });
  },
  'admin',
);

// ---------- links ----------
function linksScreen(ctx, ch) {
  let text = ctx.t('links_screen', {
    title: esc(ch.title),
    link: ch.invite_link ? esc(ch.invite_link) : ctx.t('link_missing'),
    botlink: esc(`https://t.me/${runtime.botUsername}?start=c${ch.id}`),
  });
  text += `\n\n${ctx.t('share_only_this')}`;
  if (ch.username) text += `\n\n${ctx.t('channel_public_warning', { username: esc(ch.username) })}`;
  return show(
    ctx,
    text,
    kb([
      ch.invite_link ? [url(ctx.t('btn_share_link'), shareUrl(ch.invite_link))] : null,
      [btn(ctx.t('btn_regenerate'), `c:lr:${ch.id}`)],
      [btn(ctx.t('btn_back'), `c:v:${ch.id}`)],
    ]),
  );
}
bot.action(/^c:l:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (ch) return linksScreen(ctx, ch);
});
bot.action(/^c:lr:(\d+)$/, async (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  try {
    await channels.ensureInviteLink(ctx.telegram, ch, true);
    ctx.answerCbQuery(ctx.t('saved'));
  } catch (e) {
    ctx.answerCbQuery(ctx.t('link_failed'), { show_alert: true });
  }
  return linksScreen(ctx, channels.getChannel(ch.id));
});

// ---------- re-check, pause, remove ----------
bot.action(/^c:rc:(\d+)$/, async (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  const { channel } = await channels.recheck(ctx.telegram, ch);
  ctx.answerCbQuery(ctx.t(channel.bot_ok ? 'recheck_ok' : 'recheck_bad'), { show_alert: !channel.bot_ok });
  await view(ctx, channel);
  const link = linkMessage(ctx.lang, channel);
  if (link) await ctx.reply(link.text, { ...HTML, ...link.markup });
});
bot.action(/^c:tg:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { active: ch.active ? 0 : 1 });
  return openView(ctx, ch.id);
});
bot.action(/^c:del:(\d+)$/, (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  return show(
    ctx,
    ctx.t('remove_confirm', { title: esc(ch.title) }),
    kb([[btn(ctx.t('btn_yes_remove'), `c:dl:${ch.id}`)], [btn(ctx.t('btn_back'), `c:v:${ch.id}`)]]),
  );
});
bot.action(/^c:dl:(\d+)$/, async (ctx) => {
  const ch = load(ctx);
  if (!ch) return;
  channels.update(ch.id, { removed: 1, active: 0, bot_ok: 0, invite_link: null });
  if (ch.invite_link) await ctx.telegram.revokeChatInviteLink(ch.chat_id, ch.invite_link).catch(() => {});
  await ctx.telegram.leaveChat(ch.chat_id).catch(() => {});
  ctx.answerCbQuery(ctx.t('channel_removed'));
  return show(ctx, ctx.t('channel_removed'), kb([[btn(ctx.t('btn_back'), backTarget(ctx, ch))]]));
});

module.exports = { composer: bot, checklist, connectionReport, linkMessage, view, openView };
