// Minimal client for Crypto Pay API (@CryptoBot): https://help.crypt.bot/crypto-pay-api
const settings = require('../settings');

const MAIN = 'https://pay.crypt.bot/api/';
const TEST = 'https://testnet-pay.crypt.bot/api/';

const isConfigured = () => Boolean(settings.getSetting('crypto_token'));

async function api(method, params = {}, token = settings.getSetting('crypto_token')) {
  if (!token) throw new Error('CRYPTO_NOT_CONFIGURED');
  const base = settings.bool('crypto_testnet') ? TEST : MAIN;
  const res = await fetch(base + method, {
    method: 'POST',
    headers: { 'Crypto-Pay-API-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.error?.name || json.error?.code || `HTTP_${res.status}`);
  return json.result;
}

const getMe = (token) => api('getMe', {}, token);

function createInvoice({ usd, description, payload, botUsername }) {
  return api('createInvoice', {
    currency_type: 'fiat',
    fiat: 'USD',
    amount: Number(usd).toFixed(2),
    accepted_assets: settings.getSetting('crypto_assets') || undefined,
    description: description.slice(0, 1024),
    payload,
    expires_in: 3600,
    allow_comments: false,
    allow_anonymous: false,
    ...(botUsername ? { paid_btn_name: 'openBot', paid_btn_url: `https://t.me/${botUsername}` } : {}),
  });
}

async function getInvoices(ids) {
  if (!ids.length) return [];
  const res = await api('getInvoices', { invoice_ids: ids.join(','), count: 1000 });
  return res.items || [];
}

const getBalance = () => api('getBalance');

let rateCache = { at: 0, ton: null };
/** USD price of 1 TON (cached 10 min), or null if unavailable. */
async function tonUsd() {
  if (Date.now() - rateCache.at < 600000 && rateCache.ton) return rateCache.ton;
  try {
    const rates = await api('getExchangeRates');
    const r = rates.find((x) => x.source === 'TON' && x.target === 'USD' && x.is_valid);
    rateCache = { at: Date.now(), ton: r ? Number(r.rate) : null };
  } catch {
    rateCache = { at: Date.now(), ton: null };
  }
  return rateCache.ton;
}

module.exports = { isConfigured, api, getMe, createInvoice, getInvoices, getBalance, tonUsd };
