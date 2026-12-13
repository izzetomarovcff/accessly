const { get, all, run, tx } = require('../db');
const settings = require('../settings');
const { now, esc, usd, round2, mention, fmtDate } = require('../utils');
const { t } = require('../i18n');
const { OWNER_ID } = require('../config');
const { safeSend } = require('../ui');
const users = require('./users');
const channels = require('./channels');
const subs = require('./subs');
const finance = require('./finance');
const access = require('./access');
const crypto = require('./cryptopay');

const getPayment = (id) => get('SELECT * FROM payments WHERE id = ?', id);

/** Reuses a fresh pending payment for the same user/plan/method so repeated clicks don't pile up. */
function createPayment(userId, ch, plan, method) {
  const fresh = get(
    `SELECT * FROM payments WHERE user_id = ? AND plan_id = ? AND method = ? AND status = 'pending' AND url IS NOT NULL AND created_at > ?`,
    userId,
    plan.id,
    method,
    now() - 1800,
  );
  if (fresh && ((method === 'stars' && fresh.amount === plan.stars) || (method === 'crypto' && fresh.amount === plan.usd))) return fresh;

  const amount = method === 'stars' ? plan.stars : plan.usd;
  const usdValue = method === 'stars' ? round2(plan.stars * settings.num('stars_rate')) : round2(plan.usd);
  const r = run(
    `INSERT INTO payments(user_id, channel_id, plan_id, method, amount, currency, usd, days, created_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId,
    ch.id,
    plan.id,
    method,
    amount,
    method === 'stars' ? 'XTR' : 'USD',
    usdValue,
    plan.days,
    now(),
  );
  return getPayment(Number(r.lastInsertRowid));
}

async function starsLink(telegram, payment, ch, lang) {
  if (payment.url) return payment.url;
  const dur = subs.durText(lang, payment.days);
  const link = await telegram.callApi('createInvoiceLink', {
    title: (ch.title || 'Subscription').slice(0, 32),
    description: t(lang, 'invoice_desc', { title: ch.title, dur }).slice(0, 255),
    payload: `p${payment.id}`,
    currency: 'XTR',
    prices: [{ label: dur.slice(0, 32), amount: payment.amount }],
  });
  run('UPDATE payments SET url = ? WHERE id = ?', link, payment.id);
  return link;
}

async function cryptoLink(payment, ch, lang, botUsername) {
  if (payment.url) return payment.url;
  const inv = await crypto.createInvoice({
    usd: payment.amount,
    description: t(lang, 'invoice_desc', { title: ch.title, dur: subs.durText(lang, payment.days) }),
    payload: `p${payment.id}`,
    botUsername,
  });
  const link = inv.bot_invoice_url || inv.pay_url || inv.mini_app_invoice_url;
  run('UPDATE payments SET url = ?, external_id = ? WHERE id = ?', link, String(inv.invoice_id), payment.id);
  return link;
}

/** Atomically flips a pending payment to paid; returns the payment or null if it was already handled. */
function markPaid(paymentId, { externalId = null, asset = null } = {}) {
  return tx(() => {
    const r = run(
      `UPDATE payments SET status = 'paid', paid_at = ?, external_id = COALESCE(?, external_id), asset = COALESCE(?, asset)
       WHERE id = ? AND status IN ('pending', 'expired')`,
      now(),
      externalId,
      asset,
      paymentId,
    );
    return r.changes ? getPayment(paymentId) : null;
  });
}

/** Everything that happens after money arrives: subscription, earnings, notifications, access. */
async function fulfil(telegram, payment, { ctx = null } = {}) {
  const ch = channels.getChannel(payment.channel_id);
  if (!ch) return;
  const sub = subs.activate({ userId: payment.user_id, channelId: ch.id, days: payment.days, source: payment.method, planId: payment.plan_id });
  const share = finance.recordEarning(payment, ch);

  const buyer = users.getUser(payment.user_id);
  const lang = users.langOf(payment.user_id);
  const amountText = payment.method === 'stars' ? `${payment.amount} ⭐` : usd(payment.amount);
  const until = sub.expires_at ? fmtDate(sub.expires_at) : t(lang, 'dur_forever');
  const prefix = t(lang, 'pay_success', { title: esc(ch.title), until });
  await access.deliver(telegram, payment.user_id, ch, lang, { ctx, prefix });

  const adminLang = users.langOf(ch.owner_id);
  await safeSend(
    telegram,
    ch.owner_id,
    t(adminLang, 'notify_sale', {
      user: mention(buyer),
      title: esc(ch.title),
      amount: amountText,
      dur: subs.durText(adminLang, payment.days),
      net: usd(share.net),
    }),
  );
  if (ch.owner_id !== OWNER_ID && settings.bool('notify_sales')) {
    const ol = users.langOf(OWNER_ID);
    await safeSend(
      telegram,
      OWNER_ID,
      t(ol, 'notify_sale_owner', {
        user: mention(buyer),
        admin: mention(users.getUser(ch.owner_id) || { id: ch.owner_id }),
        title: esc(ch.title),
        amount: amountText,
        commission: usd(share.commission),
      }),
    );
  }
}

const pendingCrypto = () =>
  all(`SELECT * FROM payments WHERE method = 'crypto' AND status = 'pending' AND external_id IS NOT NULL AND created_at > ?`, now() - 7200);

/**
 * Polls Crypto Pay for invoice status. Returns number of newly paid invoices.
 * ctx (optional) is the "Check payment" button press, so the result is shown in place.
 */
async function pollCrypto(telegram, list = pendingCrypto(), ctx = null) {
  if (!crypto.isConfigured()) return 0;
  if (!list.length) return 0;
  const byInvoice = new Map(list.map((p) => [String(p.external_id), p]));
  const items = await crypto.getInvoices([...byInvoice.keys()]);
  let paid = 0;
  for (const inv of items) {
    const p = byInvoice.get(String(inv.invoice_id));
    if (!p) continue;
    if (inv.status === 'paid') {
      const done = markPaid(p.id, { asset: inv.paid_asset || inv.asset || null });
      if (done) {
        paid++;
        await fulfil(telegram, done, { ctx }).catch((e) => console.error('fulfil crypto', e));
      }
    } else if (inv.status === 'expired') {
      run(`UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'`, p.id);
    }
  }
  run(`UPDATE payments SET status = 'expired' WHERE status = 'pending' AND created_at < ?`, now() - 86400);
  return paid;
}

module.exports = { getPayment, createPayment, starsLink, cryptoLink, markPaid, fulfil, pollCrypto };
