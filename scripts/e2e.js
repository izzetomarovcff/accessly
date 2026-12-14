// End-to-end scenario against a mocked Telegram API (no network).
// Run: npm test
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const dbFile = path.join(os.tmpdir(), `accessly_e2e_${Date.now()}.db`);
process.env.DB_PATH = dbFile;
process.env.BOT_TOKEN = '1000:TEST';
process.env.OWNER_ID = '9000';

const { createBot } = require('../src/bot');
const runtime = require('../src/runtime');
const settings = require('../src/settings');
const db = require('../src/db');
const scheduler = require('../src/services/scheduler');

const OWNER = 9000;
const ADMIN = 111;
const BUYER = 222;
const CHAT = -100500;
const BOT_ID = 1000;

// ---------------- mock Telegram ----------------
const calls = [];
let msgId = 1;
let linkN = 1;
const members = {}; // `${chat}:${user}` -> status
const problems = [];

function checkText(method, text, payload) {
  if (!text) return;
  if (/\{[a-z_]+\}/.test(text)) problems.push(`${method}: unreplaced placeholder in: ${text.slice(0, 120)}`);
  if (/undefined|NaN|\[object Object\]/.test(text)) problems.push(`${method}: suspicious value in: ${text.slice(0, 160)}`);
  if (payload.parse_mode === 'HTML') {
    for (const tag of ['b', 'i', 'u', 's', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler']) {
      const open = (text.match(new RegExp(`<${tag}(\\s[^>]*)?>`, 'g')) || []).length;
      const close = (text.match(new RegExp(`</${tag}>`, 'g')) || []).length;
      if (open !== close) problems.push(`${method}: unbalanced <${tag}> in: ${text.slice(0, 120)}`);
    }
  }
}

function checkKeyboard(method, payload) {
  const kb = payload.reply_markup?.inline_keyboard;
  if (!kb) return;
  for (const row of kb)
    for (const b of row) {
      if (b.callback_data && Buffer.byteLength(b.callback_data) > 64) problems.push(`${method}: callback_data too long: ${b.callback_data}`);
      if (!b.text) problems.push(`${method}: empty button text`);
      if (/\{[a-z_]+\}/.test(b.text)) problems.push(`${method}: unreplaced placeholder in button: ${b.text}`);
    }
}

async function callApi(method, payload = {}) {
  calls.push({ method, payload });
  checkText(method, payload.text ?? payload.caption, payload);
  checkKeyboard(method, payload);
  switch (method) {
    case 'getMe':
      return { id: BOT_ID, is_bot: true, first_name: 'Accessly', username: 'accessly_test_bot' };
    case 'sendMessage':
    case 'sendPhoto':
    case 'sendVideo':
    case 'sendAnimation':
    case 'sendDocument':
    case 'copyMessage':
      return { message_id: msgId++, date: 0, chat: { id: payload.chat_id, type: 'private' }, text: payload.text };
    case 'getChatMember': {
      if (payload.user_id === BOT_ID) return { status: 'administrator', can_invite_users: true, can_restrict_members: true, user: { id: BOT_ID } };
      return { status: members[`${payload.chat_id}:${payload.user_id}`] || 'left', user: { id: payload.user_id } };
    }
    case 'getChat':
      return { id: payload.chat_id, type: 'channel', title: 'Premium Signals' };
    case 'createChatInviteLink':
      return { invite_link: `https://t.me/+link${linkN++}` };
    case 'createInvoiceLink':
      return 'https://t.me/$invoice123';
    default:
      return true;
  }
}

const bot = createBot('1000:TEST');
// Telegraf creates a new Telegram client per update, so patch the prototype.
require('telegraf').Telegram.prototype.callApi = callApi;
bot.botInfo = { id: BOT_ID, is_bot: true, first_name: 'Accessly', username: 'accessly_test_bot' };
runtime.botUsername = 'accessly_test_bot';

// ---------------- update helpers ----------------
let updateId = 1;
const users = {
  [OWNER]: { id: OWNER, is_bot: false, first_name: 'Owner', username: 'boss', language_code: 'az' },
  [ADMIN]: { id: ADMIN, is_bot: false, first_name: 'Ali', username: 'ali', language_code: 'en' },
  [BUYER]: { id: BUYER, is_bot: false, first_name: 'Ivan', language_code: 'ru' },
};
const user = (id, lang = 'en') => users[id] || (users[id] = { id, is_bot: false, first_name: `U${id}`, language_code: lang });
const privateChat = (id) => ({ id, type: 'private', first_name: user(id).first_name });

const send = (from, text, extra = {}) => {
  const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
  return bot.handleUpdate({
    update_id: updateId++,
    message: { message_id: msgId++, date: 0, from: user(from), chat: privateChat(from), text, entities, ...extra },
  });
};
const press = (from, data, message = null) =>
  bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: String(updateId),
      from: user(from),
      chat_instance: '1',
      data,
      message: message || { message_id: msgId++, date: 0, chat: privateChat(from), text: 'x' },
    },
  });

const last = (method, chatId) => [...calls].reverse().find((c) => c.method === method && (chatId === undefined || c.payload.chat_id === chatId));
const lastTextTo = (chatId) =>
  [...calls].reverse().find((c) => ['sendMessage', 'editMessageText', 'editMessageCaption', 'sendPhoto'].includes(c.method) && (c.payload.chat_id === chatId || c.payload.chat_id === undefined));
const buttons = (c) => (c?.payload?.reply_markup?.inline_keyboard || []).flat().map((b) => b.callback_data || b.url);
const step = (name) => console.log(`• ${name}`);
// Messages sent to chatId after the calls index `from` whose text includes `needle`.
const sentSince = (from, chatId, needle) =>
  calls.slice(from).filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId && String(c.payload.text || '').includes(needle));
const mark = () => calls.length;

(async () => {
  // 1. Owner start
  step('owner /start → owner panel (in Azerbaijani: owner TG language is az)');
  await send(OWNER, '/start');
  assert(buttons(last('sendMessage', OWNER)).includes('o:stats'));

  // 2. Stranger
  step('stranger /start → sales offer');
  await send(ADMIN, '/start');
  assert(buttons(last('sendMessage', ADMIN)).includes('g:req'));
  step('stranger writes anything → sales offer again');
  await send(ADMIN, 'hello');
  assert(buttons(last('sendMessage', ADMIN)).includes('g:req'));

  step('owner is notified about every new bot user');
  assert(sentSince(0, OWNER, '🆕').length >= 1, 'owner got new-user notification');

  step('stranger requests access → owner notified');
  await press(ADMIN, 'g:req');
  assert(buttons(last('sendMessage', OWNER)).includes(`o:mk:${ADMIN}`));

  step('owner makes them admin');
  await press(OWNER, `o:mk:${ADMIN}`);
  assert(db.get('SELECT * FROM admins WHERE user_id = ?', ADMIN));
  assert(calls.some((c) => c.method === 'setMyCommands' && c.payload.scope?.chat_id === ADMIN));

  step('admin /start → admin panel');
  await send(ADMIN, '/start');
  assert(buttons(last('sendMessage', ADMIN)).includes('a:add'));

  // 3. Unauthorized user adds bot → leaves
  step('stranger adds bot to a chat → bot leaves');
  await bot.handleUpdate({
    update_id: updateId++,
    my_chat_member: {
      chat: { id: -100999, type: 'channel', title: 'Spam' },
      from: user(777),
      date: 0,
      old_chat_member: { status: 'left', user: bot.botInfo },
      new_chat_member: { status: 'administrator', user: bot.botInfo, can_invite_users: true },
    },
  });
  assert(calls.some((c) => c.method === 'leaveChat' && c.payload.chat_id === -100999));

  // 4. Admin connects channel
  step('admin adds bot to channel → registered + checklist');
  let m0 = mark();
  await bot.handleUpdate({
    update_id: updateId++,
    my_chat_member: {
      chat: { id: CHAT, type: 'channel', title: 'Premium Signals' },
      from: user(ADMIN),
      date: 0,
      old_chat_member: { status: 'left', user: bot.botInfo },
      new_chat_member: { status: 'administrator', user: bot.botInfo, can_invite_users: true, can_restrict_members: true },
    },
  });
  const ch = db.get('SELECT * FROM channels WHERE chat_id = ?', CHAT);
  assert(ch && ch.owner_id === ADMIN && ch.bot_ok === 1 && ch.invite_link);
  const report = last('sendMessage', ADMIN);
  assert(report.payload.text.includes(ch.invite_link), 'admin receives the join link');
  assert(buttons(report).some((b) => b.startsWith('https://t.me/share/url')), 'share button');
  assert(report.payload.text.includes('⚠️'), 'link message warns to share only this link');
  const statusMsg = calls.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === ADMIN).slice(-2)[0];
  assert(buttons(statusMsg).includes(`c:v:${ch.id}`), 'status message with settings button sent first');
  assert(calls.some((c) => c.method === 'createChatInviteLink' && c.payload.creates_join_request === true), 'join-request type link');
  assert(sentSince(m0, OWNER, 'Premium Signals').some((c) => c.payload.text.includes('📢')), 'owner notified about new channel');

  step('notification settings: admin sees channel events only, owner also platform events');
  await press(ADMIN, 'n:menu');
  let nb = buttons(lastTextTo(ADMIN));
  assert(nb.includes('n:t:join_request') && nb.includes('n:t:sale') && !nb.includes('n:t:new_user'));
  await press(OWNER, 'n:menu');
  nb = buttons(lastTextTo(OWNER));
  assert(nb.includes('n:t:new_user') && nb.includes('n:t:sales_all') && nb.includes('n:t:sale'));
  await press(ADMIN, 'n:t:new_user'); // not allowed for admins
  assert(!db.get(`SELECT 1 FROM notify_prefs WHERE user_id = ? AND event = 'new_user'`, ADMIN));
  await press(ADMIN, 'n:t:left'); // off by default → on
  assert.strictEqual(db.get(`SELECT enabled FROM notify_prefs WHERE user_id = ? AND event = 'left'`, ADMIN).enabled, 1);
  await send(ADMIN, '/notifications');
  assert(buttons(last('sendMessage', ADMIN)).includes('n:t:expired'));

  // 5. Plans
  step('admin creates plan 30d / 100⭐ / $2.50');
  await press(ADMIN, `c:pa:${ch.id}`);
  await press(ADMIN, `c:pd:${ch.id}:30`);
  await send(ADMIN, '100');
  await send(ADMIN, '2.5');
  const plan = db.get('SELECT * FROM plans WHERE channel_id = ?', ch.id);
  assert(plan && plan.days === 30 && plan.stars === 100 && plan.usd === 2.5);

  step('admin sets formatted caption + media');
  await press(ADMIN, `c:tl:${ch.id}:default`);
  await send(ADMIN, 'Welcome VIP & friends', { entities: [{ type: 'bold', offset: 0, length: 7 }] });
  const caps = JSON.parse(db.get('SELECT captions FROM channels WHERE id = ?', ch.id).captions);
  assert.strictEqual(caps.default, '<b>Welcome</b> VIP &amp; friends');
  await press(ADMIN, `c:m:${ch.id}`);
  await send(ADMIN, '', { text: undefined, photo: [{ file_id: 'small' }, { file_id: 'BIGPHOTO' }] });
  assert.strictEqual(db.get('SELECT media_id FROM channels WHERE id = ?', ch.id).media_id, 'BIGPHOTO');

  step('channel screens render');
  for (const d of ['v', 's', 'u', 'l', 'r', 'p', 't', 'pv', 'ux']) await press(ADMIN, `c:${d}:${ch.id}`);
  await press(ADMIN, `c:pe:${plan.id}`);

  // 6. Join request
  step('join request → offer with media + buttons (in Russian)');
  m0 = mark();
  await bot.handleUpdate({
    update_id: updateId++,
    chat_join_request: { chat: { id: CHAT, type: 'channel', title: 'Premium Signals' }, from: user(BUYER), user_chat_id: BUYER, date: 0 },
  });
  const offerMsg = last('sendPhoto', BUYER);
  assert(offerMsg, 'offer sent as photo');
  assert(buttons(offerMsg).includes(`j:f:${ch.id}`) && buttons(offerMsg).includes(`j:s:${ch.id}`));
  assert(!buttons(offerMsg).includes(`j:c:${ch.id}`), 'crypto hidden when not configured');
  assert(sentSince(m0, ADMIN, '📥').length === 1, 'admin notified about join request');
  assert(sentSince(m0, OWNER, '📥').length === 0, 'owner join_all is off by default');

  step('buyer picks Stars → invoice link');
  const photoMsg = { message_id: 5000, date: 0, chat: privateChat(BUYER), photo: [{ file_id: 'BIGPHOTO' }], caption: 'x' };
  await press(BUYER, `j:s:${ch.id}`, photoMsg);
  assert(calls.some((c) => c.method === 'createInvoiceLink' && c.payload.currency === 'XTR' && c.payload.prices[0].amount === 100));
  assert(last('editMessageCaption'));

  step('pre-checkout + successful payment → approved, notified, earnings');
  const pay = db.get('SELECT * FROM payments WHERE user_id = ?', BUYER);
  await bot.handleUpdate({
    update_id: updateId++,
    pre_checkout_query: { id: 'pcq1', from: user(BUYER), currency: 'XTR', total_amount: 100, invoice_payload: `p${pay.id}` },
  });
  assert.strictEqual(last('answerPreCheckoutQuery').payload.ok, true);
  await send(BUYER, '', {
    text: undefined,
    successful_payment: { currency: 'XTR', total_amount: 100, invoice_payload: `p${pay.id}`, telegram_payment_charge_id: 'ch_1', provider_payment_charge_id: '' },
  });
  assert(calls.some((c) => c.method === 'approveChatJoinRequest' && c.payload.user_id === BUYER));
  const sub = db.get('SELECT * FROM subscriptions WHERE user_id = ? AND channel_id = ?', BUYER, ch.id);
  assert(sub && sub.status === 'active' && sub.expires_at > Date.now() / 1000 + 29 * 86400);
  const earn = db.get('SELECT * FROM earnings WHERE payment_id = ?', pay.id);
  assert.strictEqual(earn.gross, 1.3);
  assert.strictEqual(earn.net, 1.17);
  assert(sentSince(0, ADMIN, '1.17').length === 1, 'admin sale notification');
  assert(sentSince(0, OWNER, 'Premium Signals').some((c) => c.payload.text.includes('💰')), 'owner sees platform sale');

  step('admin switches off sale notifications → no message on the next sale');
  await press(ADMIN, 'n:t:sale');
  assert.strictEqual(require('../src/services/notify').enabled(ADMIN, 'sale'), false);
  await press(ADMIN, 'n:t:sale');

  step('duplicate successful_payment is ignored');
  const before = db.val('SELECT COUNT(*) AS c FROM earnings');
  await send(BUYER, '', { text: undefined, successful_payment: { currency: 'XTR', total_amount: 100, invoice_payload: `p${pay.id}`, telegram_payment_charge_id: 'ch_1' } });
  assert.strictEqual(db.val('SELECT COUNT(*) AS c FROM earnings'), before);

  step('buyer (now a subscriber) sees user menu and subscriptions');
  await send(BUYER, '/start');
  assert(buttons(last('sendMessage', BUYER)).includes('u:subs'));
  await press(BUYER, 'u:subs');
  await press(BUYER, `u:s:${sub.id}`);

  // 7. Referrals
  step('referrals: 3 new users via buyer link → free access reward');
  db.run('UPDATE channels SET ref_required = 3, ref_days = 7 WHERE id = ?', ch.id);
  for (const id of [301, 302, 303]) await send(id, `/start r${ch.id}_${BUYER}`);
  assert.strictEqual(db.val('SELECT COUNT(*) AS c FROM referrals WHERE inviter_id = ?', BUYER), 3);
  const sub2 = db.get('SELECT * FROM subscriptions WHERE id = ?', sub.id);
  assert(sub2.expires_at >= sub.expires_at + 7 * 86400 - 5, 'referral reward extended subscription');
  assert(last('sendMessage', ADMIN).payload.text.includes('🎁'), 'admin notified about referral reward');
  step('existing user via ref link is not counted');
  await send(OWNER, `/start r${ch.id}_${BUYER}`);
  assert.strictEqual(db.val('SELECT COUNT(*) AS c FROM referrals WHERE inviter_id = ?', BUYER), 3);
  await press(301, `j:f:${ch.id}`);

  // 8. Withdrawals
  step('admin sets wallet and withdraws; owner pays');
  settings.setSetting('min_withdraw', '1');
  await press(ADMIN, 'a:bal');
  await press(ADMIN, 'a:wal');
  await send(ADMIN, 'not-a-wallet');
  await send(ADMIN, 'UQ' + 'A'.repeat(46));
  assert(db.get('SELECT wallet FROM admins WHERE user_id = ?', ADMIN).wallet.startsWith('UQ'));
  await press(ADMIN, 'a:wd');
  await press(ADMIN, 'a:wdc:117');
  await press(ADMIN, 'a:wdok:117');
  const wd = db.get('SELECT * FROM withdrawals WHERE admin_id = ?', ADMIN);
  assert(wd && wd.amount === 1.17 && wd.status === 'pending');
  assert(buttons(last('sendMessage', OWNER)).includes(`o:wp:${wd.id}`));
  step('double withdrawal is blocked (balance is 0)');
  await press(ADMIN, 'a:wdok:117');
  assert.strictEqual(db.val('SELECT COUNT(*) AS c FROM withdrawals'), 1);
  await press(OWNER, `o:wp:${wd.id}`);
  await send(OWNER, 'tx_hash_abc');
  assert.strictEqual(db.get('SELECT status FROM withdrawals WHERE id = ?', wd.id).status, 'paid');
  assert(last('sendMessage', ADMIN).payload.text.includes('tx_hash_abc'));

  // 9. Owner screens
  step('owner screens');
  for (const d of ['o:stats', 'o:admins:0', `o:ad:${ADMIN}`, 'o:chans:0', 'o:wd:0', 'o:set', 'o:lang', 'o:ldef', 'o:cb', 'o:sales', `o:w:${wd.id}`])
    await press(OWNER, d);
  await press(OWNER, 'o:lt:fr');
  assert(!settings.list('enabled_langs').includes('fr'));
  await press(OWNER, 'o:s:commission');
  await send(OWNER, '15');
  assert.strictEqual(settings.getSetting('commission'), '15');
  await press(OWNER, 'o:users');
  await send(OWNER, String(BUYER));
  await press(OWNER, `o:adc:${ADMIN}`);
  await send(OWNER, '5');
  assert.strictEqual(db.get('SELECT commission FROM admins WHERE user_id = ?', ADMIN).commission, 5);
  step('non-owner cannot use owner actions');
  await press(ADMIN, 'o:set');
  await press(ADMIN, `o:mk:${BUYER}`);
  assert(!db.get('SELECT 1 AS x FROM admins WHERE user_id = ?', BUYER));
  step('other admin cannot manage this channel');
  await press(BUYER, `c:v:${ch.id}`);
  assert.strictEqual(last('answerCallbackQuery').payload.show_alert, true);

  // 10. Commands / language / help
  step('language switch + help + commands for every role');
  await press(BUYER, 'l:s:en');
  assert.strictEqual(db.get('SELECT lang FROM users WHERE id = ?', BUYER).lang, 'en');
  for (const id of [OWNER, ADMIN, BUYER, 999]) await send(id, '/help');
  for (const cmd of ['/stats', '/channels', '/admins', '/withdrawals', '/settings', '/users', '/broadcast', '/language']) await send(OWNER, cmd);
  for (const cmd of ['/stats', '/channels', '/addchannel', '/balance', '/withdraw', '/broadcast']) await send(ADMIN, cmd);
  for (const cmd of ['/subscriptions', '/invite']) await send(BUYER, cmd);

  // 11. Broadcast
  step('owner broadcast to all users');
  const copiesBefore = calls.filter((c) => c.method === 'copyMessage').length;
  await press(OWNER, 'b:t:all');
  await send(OWNER, 'Big news!');
  await press(OWNER, 'b:go');
  await new Promise((r) => setTimeout(r, 600));
  assert(calls.filter((c) => c.method === 'copyMessage').length - copiesBefore >= 5);

  // 12. Expiry + reminders
  step('reminder then expiry → kicked + renew button');
  members[`${CHAT}:${BUYER}`] = 'member';
  db.run('UPDATE subscriptions SET expires_at = ? WHERE id = ?', Math.floor(Date.now() / 1000) + 3600, sub.id);
  await scheduler.remind(bot.telegram);
  assert(buttons(last('sendMessage', BUYER)).includes(`j:r:${ch.id}`));
  db.run('UPDATE subscriptions SET expires_at = ? WHERE id = ?', Math.floor(Date.now() / 1000) - 1, sub.id);
  m0 = mark();
  await scheduler.expireSubs(bot.telegram);
  assert(sentSince(m0, ADMIN, '⌛️').some((c) => c.payload.text.includes('✅')), 'admin notified: subscription ended, user removed');
  assert(calls.some((c) => c.method === 'banChatMember' && c.payload.user_id === BUYER));
  assert(calls.some((c) => c.method === 'unbanChatMember' && c.payload.user_id === BUYER));
  assert.strictEqual(db.get('SELECT status FROM subscriptions WHERE id = ?', sub.id).status, 'expired');
  await press(BUYER, `j:r:${ch.id}`);

  step('manual grant by admin → one-time link');
  members[`${CHAT}:${BUYER}`] = 'left';
  await press(ADMIN, `c:ug:${ch.id}`);
  await send(ADMIN, `${BUYER} 0`);
  assert(db.get(`SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' AND expires_at IS NULL`, BUYER));
  const personal = db.get(`SELECT * FROM invite_links WHERE user_id = ? AND status = 'active'`, BUYER);
  assert(personal, 'personal one-time link recorded');
  assert(calls.some((c) => c.method === 'createChatInviteLink' && c.payload.member_limit === 1 && c.payload.name === `u${BUYER}`));

  step('someone else uses the personal link → removed, owner of the link gets a new one');
  const chatMember = (uid, link) =>
    bot.handleUpdate({
      update_id: updateId++,
      chat_member: {
        chat: { id: CHAT, type: 'channel', title: 'Premium Signals' },
        from: user(uid),
        date: 0,
        old_chat_member: { status: 'left', user: user(uid) },
        new_chat_member: { status: 'member', user: user(uid) },
        invite_link: { invite_link: link, creator: bot.botInfo, creates_join_request: false, is_primary: false, is_revoked: false, member_limit: 1 },
      },
    });
  members[`${CHAT}:888`] = 'member';
  m0 = mark();
  await chatMember(888, personal.link);
  assert(sentSince(m0, ADMIN, '👋').length === 0, 'intruder is not announced as a new member');
  assert.strictEqual(db.get('SELECT status FROM invite_links WHERE link = ?', personal.link).status, 'abused');
  assert(calls.some((c) => c.method === 'banChatMember' && c.payload.user_id === 888), 'intruder removed');
  const fresh = db.get(`SELECT * FROM invite_links WHERE user_id = ? AND status = 'active'`, BUYER);
  assert(fresh && fresh.link !== personal.link, 'new personal link issued');
  assert(last('sendMessage', BUYER).payload.text.includes('⚠️'));

  step('rightful user joins with the new link → marked used');
  m0 = mark();
  await chatMember(BUYER, fresh.link);
  assert(sentSince(m0, ADMIN, '👋').length === 1, 'admin notified about new member');

  step('member leaves by themselves → admin notified (switched on earlier)');
  m0 = mark();
  await bot.handleUpdate({
    update_id: updateId++,
    chat_member: {
      chat: { id: CHAT, type: 'channel', title: 'Premium Signals' },
      from: user(BUYER),
      date: 0,
      old_chat_member: { status: 'member', user: user(BUYER) },
      new_chat_member: { status: 'left', user: user(BUYER) },
    },
  });
  assert(sentSince(m0, ADMIN, '🚪').length === 1);

  step('someone joins via a non-bot link → admin warned');
  m0 = mark();
  await bot.handleUpdate({
    update_id: updateId++,
    chat_member: {
      chat: { id: CHAT, type: 'channel', title: 'Premium Signals' },
      from: user(999),
      date: 0,
      old_chat_member: { status: 'left', user: user(999) },
      new_chat_member: { status: 'member', user: user(999) },
    },
  });
  assert(sentSince(m0, ADMIN, '👋').some((c) => c.payload.text.includes('⚠️')));
  assert.strictEqual(db.get('SELECT status FROM invite_links WHERE link = ?', fresh.link).status, 'used');

  step('crypto: owner connects Crypto Pay, user pays via CryptoBot, check button grants access');
  const invoices = {};
  global.fetch = async (url, opts) => {
    const method = url.split('/').pop();
    const body = JSON.parse(opts.body || '{}');
    let result;
    if (method === 'getMe') result = { app_id: 1, name: 'Accessly Pay' };
    else if (method === 'createInvoice') {
      const id = Object.keys(invoices).length + 1;
      invoices[id] = { invoice_id: id, status: 'active', amount: body.amount, payload: body.payload, bot_invoice_url: `https://t.me/CryptoBot?start=IV${id}` };
      result = invoices[id];
    } else if (method === 'getInvoices') result = { items: body.invoice_ids.split(',').map((i) => invoices[i]).filter(Boolean) };
    else if (method === 'getBalance') result = [{ currency_code: 'USDT', available: '12.5', onhold: '0' }];
    else if (method === 'getExchangeRates') result = [{ is_valid: true, source: 'TON', target: 'USD', rate: '5.0' }];
    return { json: async () => ({ ok: true, result }), status: 200 };
  };
  await press(OWNER, 'o:s:crypto_token');
  await send(OWNER, '12345:AAAtoken');
  assert.strictEqual(settings.getSetting('crypto_token'), '12345:AAAtoken');
  await press(OWNER, 'o:cb');
  const cryptoBuyer = 404;
  await bot.handleUpdate({
    update_id: updateId++,
    chat_join_request: { chat: { id: CHAT, type: 'channel', title: 'Premium Signals' }, from: user(cryptoBuyer), user_chat_id: cryptoBuyer, date: 0 },
  });
  assert(buttons(last('sendPhoto', cryptoBuyer)).includes(`j:c:${ch.id}`));
  await press(cryptoBuyer, `j:c:${ch.id}`, photoMsg);
  const cp = db.get(`SELECT * FROM payments WHERE user_id = ? AND method = 'crypto'`, cryptoBuyer);
  assert(cp && cp.external_id === '1' && cp.url.includes('CryptoBot'));
  await press(cryptoBuyer, `j:ck:${cp.id}`, photoMsg);
  assert.strictEqual(db.get('SELECT status FROM payments WHERE id = ?', cp.id).status, 'pending');
  invoices[1].status = 'paid';
  invoices[1].paid_asset = 'TON';
  await press(cryptoBuyer, `j:ck:${cp.id}`, photoMsg);
  assert.strictEqual(db.get('SELECT status FROM payments WHERE id = ?', cp.id).status, 'paid');
  assert(calls.some((c) => c.method === 'approveChatJoinRequest' && c.payload.user_id === cryptoBuyer));
  assert(db.get('SELECT * FROM earnings WHERE payment_id = ?', cp.id).net === 2.37); // $2.50 − 5% admin commission (0.13)
  await press(ADMIN, 'a:bal');

  step('maintenance mode blocks non-owners');
  settings.setSetting('maintenance', '1');
  await send(ADMIN, '/start');
  assert(last('sendMessage', ADMIN).payload.text.includes('🛠'));
  settings.setSetting('maintenance', '0');

  step('bot removed from channel → admin notified, owner alerted');
  m0 = mark();
  await bot.handleUpdate({
    update_id: updateId++,
    my_chat_member: {
      chat: { id: CHAT, type: 'channel', title: 'Premium Signals' },
      from: user(ADMIN),
      date: 0,
      old_chat_member: { status: 'administrator', user: bot.botInfo },
      new_chat_member: { status: 'left', user: bot.botInfo },
    },
  });
  assert.strictEqual(db.get('SELECT bot_ok FROM channels WHERE id = ?', ch.id).bot_ok, 0);
  assert(sentSince(m0, OWNER, 'Premium Signals').length === 1, 'owner alerted about lost channel');

  if (problems.length) {
    console.log('\n❌ Output problems:');
    for (const p of [...new Set(problems)]) console.log('  -', p);
    process.exitCode = 1;
  } else {
    console.log(`\n✅ E2E passed (${calls.length} API calls)`);
  }
})()
  .catch((e) => {
    console.error('\n❌ E2E failed:', e);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      db.db.close();
      for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });
    } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 50);
  });
