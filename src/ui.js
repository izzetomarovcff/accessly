const { Markup } = require('telegraf');
const { PAGE_SIZE } = require('./config');
const { run } = require('./db');

const btn = (text, data) => Markup.button.callback(text, data);
/** Button colors (Bot API 9.4+): 'success' green, 'primary' blue, 'danger' red; anything else = app default. */
const BUTTON_STYLES = ['success', 'primary', 'danger'];
const styled = (button, style) => (BUTTON_STYLES.includes(style) ? { ...button, style } : button);
const url = (text, link) => Markup.button.url(text, link);
const kb = (rows) => Markup.inlineKeyboard(rows.filter((r) => r && r.length));

const HTML = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };

function isMediaMessage(m) {
  return Boolean(m && (m.photo || m.video || m.animation || m.document));
}

function isIgnorableEditError(e) {
  return /message is not modified/i.test(e?.description || e?.message || '');
}

/**
 * Renders a screen: edits the message the pressed button belongs to, or sends a new one.
 * Media messages get their caption edited when the text fits, otherwise they are replaced.
 */
async function show(ctx, text, markup = {}) {
  const extra = { ...HTML, ...markup };
  const m = ctx.callbackQuery?.message;
  if (m) {
    try {
      if (isMediaMessage(m)) {
        if (text.length <= 1024) return await ctx.editMessageCaption(text, extra);
        await ctx.deleteMessage().catch(() => {});
      } else {
        return await ctx.editMessageText(text, extra);
      }
    } catch (e) {
      if (isIgnorableEditError(e)) return null;
    }
  }
  return ctx.reply(text, extra);
}

/** Sends a message to any chat, swallowing "blocked"/"chat not found" errors. */
async function safeSend(telegram, chatId, text, extra = {}) {
  try {
    return await telegram.sendMessage(chatId, text, { ...HTML, ...extra });
  } catch (e) {
    markBlocked(chatId, e);
    return null;
  }
}

/** Sends a photo/video/animation (or plain text when no media) with caption + keyboard. */
async function sendMedia(telegram, chatId, { type, fileId, caption, markup = {} }) {
  const extra = { ...HTML, ...markup };
  if (type && fileId) {
    const opts = { ...extra, caption };
    if (type === 'photo') return telegram.sendPhoto(chatId, fileId, opts);
    if (type === 'video') return telegram.sendVideo(chatId, fileId, opts);
    if (type === 'animation') return telegram.sendAnimation(chatId, fileId, opts);
  }
  return telegram.sendMessage(chatId, caption, extra);
}

function markBlocked(chatId, e) {
  const code = e?.response?.error_code ?? e?.code;
  if (code === 403 && chatId > 0) run('UPDATE users SET blocked_bot = 1 WHERE id = ?', chatId);
}

/** Paging row: ‹ 1/3 › */
function pager(page, total, prefix) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages <= 1) return [];
  const row = [];
  if (page > 0) row.push(btn('‹', `${prefix}${page - 1}`));
  row.push(btn(`${page + 1}/${pages}`, 'noop'));
  if (page < pages - 1) row.push(btn('›', `${prefix}${page + 1}`));
  return row;
}

const onOff = (v) => (v ? '✅' : '❌');

module.exports = { Markup, btn, styled, BUTTON_STYLES, url, kb, HTML, show, safeSend, sendMedia, markBlocked, pager, onOff, isMediaMessage, PAGE_SIZE };
