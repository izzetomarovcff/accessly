const { get, run } = require('./db');

const ALL_LANGS = 'en,az,ru,tr,de,id,hi,ar,be,ca,hr,cs,nl,fi,fr,he,hu,it,kk,ko,ms,nb,fa,pl,pt,ro,sr,sk,es,sv,uk,uz';

const DEFAULTS = {
  default_lang: 'en',
  enabled_langs: ALL_LANGS,
  commission: '10', // platform commission, % of each sale
  stars_rate: '0.013', // USD value of one Telegram Star
  min_withdraw: '10', // USD
  hold_days: '0', // days before an earning becomes withdrawable
  reminder_days: '1', // remind subscribers N days before expiry
  grace_hours: '24', // after expiry the subscriber stays this long and can renew; then removed (0 = remove at once)
  crypto_token: '',
  crypto_testnet: '0',
  crypto_assets: 'USDT,TON,BTC,ETH,LTC,BNB,TRX,USDC',
  sales_text: '{}', // per-language override of the offer shown to strangers
  owner_contact: '', // @username of the owner for the "contact" button
  maintenance: '0',
  notify_sales: '1', // notify the owner about every sale
  ads_enabled: '1', // admins may buy ads
  ad_moderation: '1', // admin ads wait for the owner's approval
  ad_cpm: '2', // USD per 1000 recipients of an admin ad
  ad_user_hours: '24', // a user gets at most one ad per N hours
  ad_gap_hours: '24', // min hours between two ads of the same admin
  ad_owner_gap_hours: '6', // min hours between two owner ads
  ad_min_budget: '1', // USD
  ad_min_topup: '1', // USD
};

const cache = new Map();

function getSetting(key) {
  if (cache.has(key)) return cache.get(key);
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  const value = row ? row.value : DEFAULTS[key] ?? '';
  cache.set(key, value);
  return value;
}

function setSetting(key, value) {
  const v = String(value);
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, v);
  cache.set(key, v);
}

const num = (key) => Number(getSetting(key)) || 0;
const bool = (key) => getSetting(key) === '1';
function json(key) {
  try {
    return JSON.parse(getSetting(key) || '{}');
  } catch {
    return {};
  }
}
const list = (key) =>
  getSetting(key)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

module.exports = { getSetting, setSetting, num, bool, json, list, DEFAULTS, ALL_LANGS };
