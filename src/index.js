const { OWNER_ID } = require('./config');
const runtime = require('./runtime');
const commands = require('./services/commands');
const scheduler = require('./services/scheduler');
const { createBot } = require('./bot');

const bot = createBot();

async function main() {
  const me = await bot.telegram.getMe();
  runtime.botUsername = me.username;
  try {
    runtime.ownerUsername = (await bot.telegram.getChat(OWNER_ID)).username || '';
  } catch {
    // the owner hasn't started the bot yet
  }
  await commands.setupAll(bot.telegram).catch((e) => console.error('setMyCommands:', e.message));
  scheduler.start(bot.telegram);
  console.log(`✅ Accessly is running as @${me.username} (owner ${OWNER_ID})`);
  await bot.launch({
    allowedUpdates: ['message', 'callback_query', 'my_chat_member', 'chat_member', 'chat_join_request', 'pre_checkout_query'],
  });
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});

process.on('unhandledRejection', (e) => {
  require('./services/system').recordError('unhandled', e);
  console.error('Unhandled rejection:', e);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
