// Buttons under the join offer: free via invites, Telegram Stars, Crypto Bot.
const { Composer } = require('telegraf');
const runtime = require('../runtime');
const settings = require('../settings');
const { esc, usd } = require('../utils');
const { btn, url, kb, show, sendMedia } = require('../ui');
const channels = require('../services/channels');
const offer = require('../services/offer');
const referrals = require('../services/referrals');
const payments = require('../services/payments');
const subs = require('../services/subs');
const users = require('../services/users');

const bot = new Composer();

function usableOrAlert(ctx, id) {
  const ch = channels.getChannel(id);
  if (channels.usable(ch)) return ch;
  ctx.answerCbQuery(ctx.t('channel_unavailable'), { show_alert: true });
  return null;
}

// Back to the offer (edit in place)
bot.action(/^j:o:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (ch) return offer.render(ctx, ch, ctx.lang);
});

// ---------- channel preview: show the media instead of the offer, "Back" brings the offer back ----------
const MEDIA_TYPES = ['photo', 'video', 'animation'];

/** Puts media into the pressed message (edits it when possible, otherwise replaces the message). */
async function swapToMedia(ctx, { type, fileId, caption, markup }) {
  const m = ctx.callbackQuery?.message;
  const isMedia = m && (m.photo || m.video || m.animation);
  if (isMedia && type && fileId && MEDIA_TYPES.includes(type)) {
    try {
      return await ctx.editMessageMedia({ type, media: fileId, caption, parse_mode: 'HTML' }, markup);
    } catch (e) {
      if (/not modified/i.test(e.description || '')) return null;
    }
  }
  await ctx.deleteMessage().catch(() => {});
  return sendMedia(ctx.telegram, ctx.chat.id, { type, fileId, caption, markup });
}

bot.action(/^j:pv:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (!ch) return;
  if (!offer.hasPreview(ch)) return ctx.answerCbQuery(ctx.t('method_disabled'), { show_alert: true });
  const caption = ch.preview_text || ctx.t('chp_default_caption', { title: esc(ch.title) });
  return swapToMedia(ctx, {
    type: ch.preview_type,
    fileId: ch.preview_id,
    caption,
    markup: kb([[btn(ctx.t('btn_back_to_offer'), `j:pb:${ch.id}`)]]),
  });
});

bot.action(/^j:pb:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (!ch) return;
  const { text, markup } = offer.build(ch, ctx.lang);
  return swapToMedia(ctx, { type: ch.media_type, fileId: ch.media_id, caption: text, markup });
});

// Renew / open the offer as a new message
bot.action(/^j:r:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (ch) return offer.send(ctx.telegram, ctx.chat.id, ch, ctx.lang);
});

// Free access via invites
async function refScreen(ctx, ch) {
  users.setInvited(ctx.from.id);
  const link = referrals.link(runtime.botUsername, ch, ctx.from.id);
  const p = referrals.progress(ctx.from.id, ch);
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(ctx.t('ref_share_text', { title: ch.title }))}`;
  const active = subs.activeSub(ctx.from.id, ch.id);
  const text = ctx.t('ref_screen', {
    title: esc(ch.title),
    need: ch.ref_required,
    have: p.have,
    days: subs.durText(ctx.lang, ch.ref_days),
    link: esc(link),
    bar: progressBar(p.have, ch.ref_required),
  });
  return show(
    ctx,
    active ? `${text}\n\n${ctx.t('ref_already_active')}` : text,
    kb([[url(ctx.t('btn_share'), share)], [btn(ctx.t('btn_refresh'), `j:f:${ch.id}`)], [btn(ctx.t('btn_back'), `j:o:${ch.id}`)]]),
  );
}

function progressBar(have, need) {
  const n = Math.max(1, need);
  const filled = Math.min(10, Math.round((Math.min(have, n) / n) * 10));
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${Math.min(have, n)}/${n}`;
}

bot.action(/^j:f:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (!ch) return;
  if (!ch.ref_enabled) return ctx.answerCbQuery(ctx.t('method_disabled'), { show_alert: true });
  return refScreen(ctx, ch);
});

// Plan pickers
function planPicker(ctx, ch, method) {
  const list = channels.plans(ch.id, true).filter((p) => (method === 'stars' ? p.stars > 0 : p.usd > 0));
  if (!list.length) return ctx.answerCbQuery(ctx.t('method_disabled'), { show_alert: true });
  if (list.length === 1) return createInvoice(ctx, ch, list[0], method);
  const rows = list.map((p) => [
    btn(
      ctx.t('plan_option', { dur: subs.durText(ctx.lang, p.days), price: method === 'stars' ? `${p.stars} ⭐` : usd(p.usd) }),
      `j:${method === 'stars' ? 'sp' : 'cp'}:${p.id}`,
    ),
  ]);
  rows.push([btn(ctx.t('btn_back'), `j:o:${ch.id}`)]);
  return show(ctx, ctx.t('choose_plan', { title: esc(ch.title) }), kb(rows));
}

bot.action(/^j:s:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (!ch) return;
  if (!ch.stars_enabled) return ctx.answerCbQuery(ctx.t('method_disabled'), { show_alert: true });
  return planPicker(ctx, ch, 'stars');
});

bot.action(/^j:c:(\d+)$/, (ctx) => {
  const ch = usableOrAlert(ctx, Number(ctx.match[1]));
  if (!ch) return;
  if (!ch.crypto_enabled || !settings.getSetting('crypto_token')) return ctx.answerCbQuery(ctx.t('method_disabled'), { show_alert: true });
  return planPicker(ctx, ch, 'crypto');
});

async function createInvoice(ctx, ch, plan, method) {
  const many = channels.plans(ch.id, true).filter((p) => (method === 'stars' ? p.stars > 0 : p.usd > 0)).length > 1;
  const back = many ? `j:${method === 'stars' ? 's' : 'c'}:${ch.id}` : `j:o:${ch.id}`;
  const dur = subs.durText(ctx.lang, plan.days);
  try {
    const payment = payments.createPayment(ctx.from.id, ch, plan, method);
    if (method === 'stars') {
      const link = await payments.starsLink(ctx.telegram, payment, ch, ctx.lang);
      return show(
        ctx,
        ctx.t('pay_stars_screen', { title: esc(ch.title), dur, price: plan.stars }),
        kb([[url(ctx.t('btn_pay_stars', { price: plan.stars }), link)], [btn(ctx.t('btn_back'), back)]]),
      );
    }
    const link = await payments.cryptoLink(payment, ch, ctx.lang, runtime.botUsername);
    return show(
      ctx,
      ctx.t('pay_crypto_screen', { title: esc(ch.title), dur, price: usd(plan.usd), assets: esc(settings.getSetting('crypto_assets')) }),
      kb([
        [url(ctx.t('btn_pay_crypto', { price: usd(plan.usd) }), link)],
        [btn(ctx.t('btn_check_payment'), `j:ck:${payment.id}`)],
        [btn(ctx.t('btn_back'), back)],
      ]),
    );
  } catch (e) {
    console.error('invoice', e.message);
    return ctx.answerCbQuery(ctx.t('pay_error'), { show_alert: true });
  }
}

bot.action(/^j:(sp|cp):(\d+)$/, (ctx) => {
  const plan = channels.getPlan(Number(ctx.match[2]));
  if (!plan || !plan.active) return ctx.answerCbQuery(ctx.t('channel_unavailable'), { show_alert: true });
  const ch = usableOrAlert(ctx, plan.channel_id);
  if (!ch) return;
  const method = ctx.match[1] === 'sp' ? 'stars' : 'crypto';
  if ((method === 'stars' && !plan.stars) || (method === 'crypto' && !plan.usd)) return ctx.answerCbQuery(ctx.t('method_disabled'), { show_alert: true });
  return createInvoice(ctx, ch, plan, method);
});

bot.action(/^j:ck:(\d+)$/, async (ctx) => {
  const p = payments.getPayment(Number(ctx.match[1]));
  if (!p || p.user_id !== ctx.from.id) return ctx.answerCbQuery();
  if (p.status === 'paid') return ctx.answerCbQuery(ctx.t('pay_already_done'), { show_alert: true });
  try {
    const paid = await payments.pollCrypto(ctx.telegram, [p], ctx);
    if (!paid) return ctx.answerCbQuery(ctx.t('pay_not_found'), { show_alert: true });
  } catch (e) {
    console.error('check', e.message);
    return ctx.answerCbQuery(ctx.t('pay_error'), { show_alert: true });
  }
});

module.exports = { composer: bot };
