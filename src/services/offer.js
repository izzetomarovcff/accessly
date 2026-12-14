// The message a user sees when they request to join a channel: media + caption + payment options.
const { t } = require('../i18n');
const { esc } = require('../utils');
const { btn, url, styled, kb, sendMedia, show } = require('../ui');
const channels = require('./channels');
const crypto = require('./cryptopay');

function methods(ch) {
  const active = channels.plans(ch.id, true);
  return {
    ref: Boolean(ch.ref_enabled && ch.ref_required > 0),
    stars: Boolean(ch.stars_enabled && active.some((p) => p.stars > 0)),
    crypto: Boolean(ch.crypto_enabled && crypto.isConfigured() && active.some((p) => p.usd > 0)),
  };
}

const hasPreview = (ch) => Boolean(ch.preview_on && ch.preview_id);
const hasMain = (ch) => Boolean(ch.main_on && ch.main_url);

function caption(ch, lang) {
  const c = channels.captions(ch);
  return c[lang] || c.default || t(lang, 'offer_default', { title: esc(ch.title) });
}

function build(ch, lang) {
  const m = methods(ch);
  const rows = [];
  if (hasPreview(ch)) {
    const label = t(lang, ch.type === 'channel' ? 'btn_view_channel' : 'btn_view_group');
    rows.push([styled(btn(label, `j:pv:${ch.id}`), ch.preview_style)]);
  }
  if (m.ref) rows.push([btn(t(lang, 'btn_free', { n: ch.ref_required }), `j:f:${ch.id}`)]);
  if (m.stars) rows.push([btn(t(lang, 'btn_stars'), `j:s:${ch.id}`)]);
  if (m.crypto) rows.push([btn(t(lang, 'btn_crypto'), `j:c:${ch.id}`)]);
  const paid = rows.length - (hasPreview(ch) ? 1 : 0);
  if (hasMain(ch)) rows.push([styled(url(t(lang, 'btn_main_channel'), ch.main_url), ch.main_style)]);
  let text = caption(ch, lang);
  if (!paid) text += `\n\n${t(lang, 'offer_unavailable')}`;
  return { text, markup: kb(rows) };
}

/** Sends the offer as a new message (with media when configured). */
function send(telegram, chatId, ch, lang) {
  const { text, markup } = build(ch, lang);
  return sendMedia(telegram, chatId, { type: ch.media_type, fileId: ch.media_id, caption: text, markup });
}

/** Re-renders the offer inside the current message (used by "Back" buttons). */
function render(ctx, ch, lang) {
  const { text, markup } = build(ch, lang);
  return show(ctx, text, markup);
}

module.exports = { methods, hasPreview, hasMain, caption, build, send, render };
