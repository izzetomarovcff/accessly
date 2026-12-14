// Builds the Telegraf instance with all handlers (no network calls here).
const { Telegraf } = require('telegraf');
const { BOT_TOKEN } = require('./config');
const context = require('./handlers/context');
const common = require('./handlers/common');
const states = require('./handlers/states');
const system = require('./services/system');

function createBot(token = BOT_TOKEN) {
  const bot = new Telegraf(token, { handlerTimeout: 120_000 });

  bot.use(system.measure);
  bot.use(context);
  bot.use(require('./handlers/events').composer);
  bot.use(common.composer);
  bot.use(require('./handlers/join').composer);
  bot.use(require('./handlers/user').composer);
  bot.use(require('./handlers/channel').composer);
  bot.use(require('./handlers/admin').composer);
  bot.use(require('./handlers/broadcast').composer);
  bot.use(require('./handlers/notifications').composer);
  bot.use(require('./handlers/ads').composer);
  bot.use(require('./handlers/owner').composer);
  bot.use(states.router);
  // Anything else written in private: the role's home screen (strangers get the "buy access" offer).
  bot.on('message', (ctx) => (ctx.chat.type === 'private' ? common.home(ctx) : undefined));

  bot.catch((err, ctx) => {
    system.recordError(ctx.updateType, err);
    console.error(`[${ctx.updateType}]`, err?.description || err?.message || err);
  });
  return bot;
}

module.exports = { createBot };
