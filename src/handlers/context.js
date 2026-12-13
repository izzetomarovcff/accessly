// Per-update context: user record, language, role, translation helper, and access gates.
const settings = require('../settings');
const { t, userLang } = require('../i18n');
const users = require('../services/users');

module.exports = async function context(ctx, next) {
  const from = ctx.from;
  if (from && !from.is_bot) {
    const { user, isNew } = users.touchUser(from);
    ctx.user = user;
    ctx.isNewUser = isNew;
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
