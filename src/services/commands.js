// Bot menu commands: English command names, descriptions in the user's language, different per role.
const { LANGS, t, enabledLangs, defaultLang, userLang } = require('../i18n');
const { OWNER_ID } = require('../config');
const { all } = require('../db');
const users = require('./users');

const COMMANDS = {
  owner: ['start', 'panel', 'stats', 'system', 'admins', 'channels', 'withdrawals', 'users', 'settings', 'notifications', 'broadcast', 'ads', 'language', 'help'],
  admin: ['start', 'panel', 'channels', 'addchannel', 'stats', 'balance', 'withdraw', 'notifications', 'broadcast', 'ads', 'language', 'help'],
  user: ['start', 'subscriptions', 'invite', 'language', 'help'],
};

const list = (role, lang) => COMMANDS[role].map((c) => ({ command: c, description: t(lang, `cmd_${c}`).slice(0, 256) }));

/** Default (everyone) commands, localized per Telegram client language. */
async function setupDefaults(telegram) {
  const enabled = enabledLangs();
  await telegram.setMyCommands(list('user', defaultLang()));
  for (const { code } of LANGS) {
    if (enabled.includes(code)) await telegram.setMyCommands(list('user', code), { language_code: code }).catch(() => {});
    else await telegram.deleteMyCommands({ language_code: code }).catch(() => {});
  }
}

/** Re-syncs the default command list of one language after it was enabled/disabled or made default. */
async function syncLang(telegram, code) {
  if (enabledLangs().includes(code)) await telegram.setMyCommands(list('user', code), { language_code: code }).catch(() => {});
  else await telegram.deleteMyCommands({ language_code: code }).catch(() => {});
  await telegram.setMyCommands(list('user', defaultLang())).catch(() => {});
}

/** Per-chat commands for a single user based on their role and chosen language. */
async function applyFor(telegram, userId) {
  const user = users.getUser(userId);
  const role = users.roleOf(user || { id: userId });
  const scope = { type: 'chat', chat_id: userId };
  const lang = userLang(user);
  try {
    if (role === 'owner' || role === 'admin') await telegram.setMyCommands(list(role, lang), { scope });
    else if (user?.lang_manual) await telegram.setMyCommands(list('user', lang), { scope });
    else await telegram.deleteMyCommands({ scope });
  } catch {
    // chat not reachable yet (user never opened the bot) — ignore
  }
}

async function setupAll(telegram) {
  await setupDefaults(telegram);
  await applyFor(telegram, OWNER_ID);
  for (const a of all('SELECT user_id FROM admins')) await applyFor(telegram, a.user_id);
}

module.exports = { COMMANDS, setupDefaults, syncLang, applyFor, setupAll };
