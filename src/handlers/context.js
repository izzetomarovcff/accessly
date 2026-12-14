// Per-update context: user record, language, role, translation helper, and access gates.
const settings = require('../settings');
const { t, userLang } = require('../i18n');
const users = require('../services/users');
const notify = require('../services/notify');
const { esc, mention } = require('../utils');

/** Where a brand-new user came from, for the owner's "new user" notification. */
function newUserSource(ctx, lang) {
  const channels = require('../services/channels');
  const chat = ctx.chatJoinRequest?.chat || ctx.chatMember?.chat;
  if (chat) return t(lang, 'n_src_join', { title: esc(channels.byChat(chat.id)?.title || chat.title) });
  const payload = /^\/start\s+(\S+)/.exec(ctx.message?.text || '')?.[1] || '';
  const m = /^([rc])(\d+)/.exec(payload);
  const ch = m && channels.getChannel(Number(m[2]));
  if (ch) return t(lang, m[1] === 'r' ? 'n_src_ref' : 'n_src_botlink', { title: esc(ch.title) });
  return t(lang, 'n_src_start');
}

module.exports = async function context(ctx, next) {
  const from = ctx.from;
  if (from && !from.is_bot) {
    const { user, isNew } = users.touchUser(from);
    ctx.user = user;
    ctx.isNewUser = isNew;
    if (isNew && !users.isOwner(from.id) && !ctx.myChatMember) {
      notify
        .toOwner(ctx.telegram, 'new_user', 'n_new_user', (lang) => ({
          user: mention(user),
          lang: from.language_code || '—',
          source: newUserSource(ctx, lang),
        }))
        .catch(() => {});
    }
  }
  ctx.lang = userLang(ctx.user);
  ctx.t = (key, params) => t(ctx.lang, key, params);
  ctx.role = users.roleOf(ctx.user);

  if (ctx.callbackQuery) {
    const original = ctx.answerCbQuery.bind(ctx);
    ctx.answerCbQuery = (...args) => {
      ctx.state.answered = true;
      return original(...args).catch(() => {});
    };
  }

  const isPrivate = ctx.chat?.type === 'private' || (ctx.callbackQuery && !ctx.chat);
  if (isPrivate && ctx.role !== 'owner') {
    if (ctx.user?.banned) return ctx.callbackQuery ? ctx.answerCbQuery(ctx.t('banned'), { show_alert: true }) : undefined;
    // Payments must always go through, even in maintenance.
    const isPayment = ctx.message?.successful_payment;
    if (settings.bool('maintenance') && !isPayment) {
      return ctx.callbackQuery ? ctx.answerCbQuery(ctx.t('maintenance'), { show_alert: true }) : ctx.reply(ctx.t('maintenance'));
    }
  }

  await next();

  if (ctx.callbackQuery && !ctx.state.answered) await ctx.answerCbQuery();
};
