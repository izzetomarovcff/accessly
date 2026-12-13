// Text/media input routing for multi-step dialogs ("send me the new caption", etc.).
const { Composer } = require('telegraf');
const users = require('../services/users');
const { btn, kb, show } = require('../ui');

const handlers = {};

/** role: 'owner' | 'admin' | null (anyone) */
function register(name, fn, role = null) {
  handlers[name] = { fn, role };
}

/** Puts the user into an input state and shows the prompt with a Cancel button. */
function ask(ctx, text, state, rows = []) {
  users.setState(ctx.from.id, state);
  return show(ctx, text, kb([...rows, [btn(ctx.t('btn_cancel'), 'x')]]));
}

const router = new Composer();
router.on('message', async (ctx, next) => {
  if (ctx.chat?.type !== 'private' || ctx.message.successful_payment) return next();
  const st = users.getState(ctx.from.id);
  const h = st && handlers[st.k];
  if (!h) return next();
  if (h.role === 'owner' && ctx.role !== 'owner') return next();
  if (h.role === 'admin' && ctx.role !== 'owner' && ctx.role !== 'admin') return next();
  return h.fn(ctx, st);
});

module.exports = { register, ask, router };
