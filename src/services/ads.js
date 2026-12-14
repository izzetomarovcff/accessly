// Ads: the owner advertises for free, admins pay per recipient. Every user gets at most one ad
// per `ad_user_hours`, authors wait `ad_gap_hours` between ads, and one campaign is sent at a time.
const { get, all, run, val, tx } = require('../db');
const settings = require('../settings');
const { OWNER_ID } = require('../config');
const { now, round2, sleep, usd, mention } = require('../utils');
const { t } = require('../i18n');
const { btn, url, kb, sendMedia, markBlocked, safeSend } = require('../ui');
const users = require('./users');
const finance = require('./finance');
const notify = require('./notify');

const HOUR = 3600;
const ACTIVE = ['review', 'queued', 'sending'];

const getAd = (id) => get('SELECT * FROM ads WHERE id = ?', id);
const isOwnerAd = (ad) => !ad.paid;

/** USD per single recipient of a paid ad. */
const pricePerUser = () => settings.num('ad_cpm') / 1000;

// ---------- buttons ----------
const BTN_URL = /^(https?:\/\/[^\s]+|tg:\/\/[^\s]+)$/i;

/**
 * Parses buttons, one row per line, buttons in a row separated by "|":
 *   Website - https://example.com | Channel - https://t.me/example
 * Returns rows of { text, url } or null when the input is invalid.
 */
function parseButtons(raw) {
  const lines = String(raw || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length || lines.length > 6) return null;
  const rows = [];
  for (const line of lines) {
    const parts = line.split('|').map((p) => p.trim()).filter(Boolean);
    if (!parts.length || parts.length > 3) return null;
    const row = [];
    for (const p of parts) {
      const m = /^(.+?)\s+[-–—]\s+(\S+)$/.exec(p);
      if (!m) return null;
      const text = m[1].trim();
      let link = m[2].trim();
      if (/^t\.me\//i.test(link)) link = `https://${link}`;
      if (!text || text.length > 64 || !BTN_URL.test(link) || link.length > 512) return null;
      row.push({ text, url: link });
    }
    rows.push(row);
  }
  return rows;
}

/** The ad's URL buttons plus a "turn off ads" button in the recipient's language. */
const markup = (ad, lang) => {
  const rows = JSON.parse(ad.buttons || '[]').map((r) => r.map((b) => url(b.text, b.url)));
  rows.push([btn(t(lang, 'btn_ads_off'), 'ad:off')]);
  return kb(rows);
};

/** Sends the ad itself (media + caption + URL buttons) to one chat. */
const deliver = (telegram, chatId, ad) =>
  sendMedia(telegram, chatId, { type: ad.media_type, fileId: ad.media_id, caption: ad.text, markup: markup(ad, users.langOf(chatId)) });

// ---------- opt-out ----------
const isOptedOut = (userId) => Boolean(get('SELECT 1 AS x FROM ad_optout WHERE user_id = ?', userId));
function setOptOut(userId, off) {
  if (off) run('INSERT OR IGNORE INTO ad_optout(user_id, created_at) VALUES(?, ?)', userId, now());
  else run('DELETE FROM ad_optout WHERE user_id = ?', userId);
}
const optOutCount = () => val('SELECT COUNT(*) AS c FROM ad_optout') || 0;

// ---------- drafts ----------
function createDraft(authorId, { mediaType = null, mediaId = null, text = '' }) {
  run(`DELETE FROM ads WHERE author_id = ? AND status = 'draft'`, authorId);
  const r = run(
    `INSERT INTO ads(author_id, paid, media_type, media_id, text, created_at) VALUES(?, ?, ?, ?, ?, ?)`,
    authorId,
    users.isOwner(authorId) ? 0 : 1,
    mediaType,
    mediaId,
    text,
    now(),
  );
  return getAd(Number(r.lastInsertRowid));
}

const setButtons = (id, rows) => run(`UPDATE ads SET buttons = ? WHERE id = ? AND status = 'draft'`, JSON.stringify(rows || []), id);

// ---------- audience ----------
function audienceSql(ad) {
  return `FROM users u WHERE u.blocked_bot = 0 AND u.banned = 0 AND u.id != ? AND u.id != ?
    AND NOT EXISTS (SELECT 1 FROM ad_optout o WHERE o.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM ad_deliveries d WHERE d.user_id = u.id AND (d.sent_at > ? OR d.ad_id = ?))`;
}
const audienceParams = (authorId, adId = 0) => [authorId, OWNER_ID, now() - settings.num('ad_user_hours') * HOUR, adId];

/** Users who can receive an ad right now (not in the per-user cooldown). */
const eligibleCount = (authorId, adId = 0) => val(`SELECT COUNT(*) AS c ${audienceSql()}`, ...audienceParams(authorId, adId)) || 0;
const reachableTotal = (authorId) =>
  val(
    `SELECT COUNT(*) AS c FROM users u WHERE blocked_bot = 0 AND banned = 0 AND id != ? AND id != ?
       AND NOT EXISTS (SELECT 1 FROM ad_optout o WHERE o.user_id = u.id)`,
    authorId,
    OWNER_ID,
  ) || 0;

function nextBatch(ad, limit) {
  return all(`SELECT u.id ${audienceSql()} ORDER BY u.last_seen DESC LIMIT ?`, ...audienceParams(ad.author_id, ad.id), limit).map((r) => r.id);
}

// ---------- limits ----------
/** Seconds until the author may start another ad, 0 when allowed. Also blocks while an ad is still running. */
function waitFor(authorId) {
  if (val(`SELECT COUNT(*) AS c FROM ads WHERE author_id = ? AND status IN ('review', 'queued', 'sending')`, authorId)) return -1;
  const gap = settings.num(users.isOwner(authorId) ? 'ad_owner_gap_hours' : 'ad_gap_hours') * HOUR;
  const last = val(`SELECT MAX(created_at) AS m FROM ads WHERE author_id = ? AND status IN ('done', 'sending', 'queued', 'review')`, authorId);
  return last && gap ? Math.max(0, last + gap - now()) : 0;
}

// ---------- balance ----------
function credit(adminId) {
  return round2(val(`SELECT COALESCE(SUM(amount), 0) AS s FROM ad_ledger WHERE admin_id = ? AND source = 'credit'`, adminId) || 0) || 0;
}

/** What the admin can spend on ads: topped-up ad balance first, then the sales balance. */
function funds(adminId) {
  const c = credit(adminId);
  const e = finance.balance(adminId).available;
  return { credit: c, earnings: e, total: round2(c + e) };
}

function split(adminId, cost) {
  const f = funds(adminId);
  const fromCredit = round2(Math.min(f.credit, cost));
  const fromEarnings = round2(cost - fromCredit);
  return { ...f, fromCredit, fromEarnings, enough: fromEarnings <= f.earnings + 1e-9 };
}

/**
 * Charges a paid ad for `count` recipients and submits it. Returns { ok, status } or { ok: false, reason }.
 */
function submitPaid(ad, count) {
  return tx(() => {
    const fresh = getAd(ad.id);
    if (!fresh || fresh.status !== 'draft') return { ok: false, reason: 'state' };
    const price = pricePerUser();
    const cost = round2(count * price);
    if (count < 1 || cost < settings.num('ad_min_budget') - 1e-9) return { ok: false, reason: 'min' };
    const s = split(ad.author_id, cost);
    if (!s.enough) return { ok: false, reason: 'funds', need: round2(cost - s.total) };
    const ts = now();
    if (s.fromCredit > 0) run(`INSERT INTO ad_ledger(admin_id, amount, source, kind, ad_id, created_at) VALUES(?, ?, 'credit', 'spend', ?, ?)`, ad.author_id, -s.fromCredit, ad.id, ts);
    if (s.fromEarnings > 0) run(`INSERT INTO ad_ledger(admin_id, amount, source, kind, ad_id, created_at) VALUES(?, ?, 'earnings', 'spend', ?, ?)`, ad.author_id, -s.fromEarnings, ad.id, ts);
    const status = settings.bool('ad_moderation') ? 'review' : 'queued';
    run(`UPDATE ads SET status = ?, max_users = ?, price = ?, charged = ?, created_at = ? WHERE id = ?`, status, count, price, cost, ts, ad.id);
    return { ok: true, status, cost };
  });
}

function submitFree(ad) {
  const r = run(`UPDATE ads SET status = 'queued', created_at = ? WHERE id = ? AND status = 'draft'`, now(), ad.id);
  return r.changes > 0;
}

/** Returns unspent money of a paid ad: first to the sources it came from (earnings, then ad balance). */
function refund(ad, amount) {
  amount = round2(Math.min(amount, ad.charged - ad.refunded));
  if (!ad.paid || amount <= 0) return 0;
  const spentEarnings = -(val(`SELECT COALESCE(SUM(amount), 0) AS s FROM ad_ledger WHERE ad_id = ? AND source = 'earnings'`, ad.id) || 0);
  const toEarnings = round2(Math.min(spentEarnings, amount));
  const toCredit = round2(amount - toEarnings);
  const ts = now();
  if (toEarnings > 0) run(`INSERT INTO ad_ledger(admin_id, amount, source, kind, ad_id, created_at) VALUES(?, ?, 'earnings', 'refund', ?, ?)`, ad.author_id, toEarnings, ad.id, ts);
  if (toCredit > 0) run(`INSERT INTO ad_ledger(admin_id, amount, source, kind, ad_id, created_at) VALUES(?, ?, 'credit', 'refund', ?, ?)`, ad.author_id, toCredit, ad.id, ts);
  run('UPDATE ads SET refunded = refunded + ? WHERE id = ?', amount, ad.id);
  return amount;
}

/** Cancels an ad that hasn't been sent yet (or stops a running one); refunds what wasn't used. */
function cancel(id, status = 'cancelled', note = null) {
  return tx(() => {
    const ad = getAd(id);
    if (!ad || !['draft', ...ACTIVE].includes(ad.status)) return null;
    run(`UPDATE ads SET status = ?, note = COALESCE(?, note), finished_at = ? WHERE id = ?`, status, note, now(), id);
    const back = refund(ad, ad.charged - ad.sent * ad.price);
    return { ad: getAd(id), refunded: back };
  });
}

function approve(id) {
  return run(`UPDATE ads SET status = 'queued' WHERE id = ? AND status = 'review'`, id).changes > 0;
}

// ---------- sending ----------
let sending = false;

/** Sends the next queued ad (or resumes an interrupted one). Called by the scheduler. */
async function tick(telegram, { pause = 40 } = {}) {
  if (sending) return;
  const ad = get(`SELECT * FROM ads WHERE status IN ('sending', 'queued') ORDER BY CASE status WHEN 'sending' THEN 0 ELSE 1 END, id LIMIT 1`);
  if (!ad) return;
  sending = true;
  try {
    await sendAd(telegram, ad, pause);
  } finally {
    sending = false;
  }
}

async function sendAd(telegram, ad, pause) {
  run(`UPDATE ads SET status = 'sending', started_at = COALESCE(started_at, ?) WHERE id = ?`, now(), ad.id);
  let { sent, failed } = ad;
  for (;;) {
    const left = ad.max_users ? ad.max_users - sent : 200;
    if (left <= 0) break;
    const ids = nextBatch(ad, Math.min(200, left));
    if (!ids.length) break;
    for (const uid of ids) {
      if (getAd(ad.id).status !== 'sending') return; // stopped meanwhile (refund was done by cancel)
      run('INSERT OR IGNORE INTO ad_deliveries(ad_id, user_id, sent_at) VALUES(?, ?, ?)', ad.id, uid, now());
      let ok = false;
      try {
        await deliver(telegram, uid, ad);
        ok = true;
      } catch (e) {
        if (e?.response?.error_code === 429) {
          await sleep((e.response.parameters?.retry_after || 5) * 1000);
          try {
            await deliver(telegram, uid, ad);
            ok = true;
          } catch (e2) {
            markBlocked(uid, e2);
          }
        } else markBlocked(uid, e);
      }
      if (ok) sent++;
      else {
        failed++;
        // A failed delivery doesn't put the user into the cooldown; keep a marker so this ad skips them.
        run('UPDATE ad_deliveries SET sent_at = 0 WHERE ad_id = ? AND user_id = ?', ad.id, uid);
      }
      run('UPDATE ads SET sent = ?, failed = ? WHERE id = ?', sent, failed, ad.id);
      if (pause) await sleep(pause);
    }
  }
  const done = tx(() => {
    const cur = getAd(ad.id);
    if (cur.status !== 'sending') return null;
    run(`UPDATE ads SET status = 'done', finished_at = ? WHERE id = ?`, now(), ad.id);
    const back = refund(cur, cur.charged - sent * cur.price);
    return { ad: getAd(ad.id), refunded: back };
  });
  if (done) await reportDone(telegram, done.ad, done.refunded);
}

async function reportDone(telegram, ad, refunded) {
  const lang = users.langOf(ad.author_id);
  const spent = round2(ad.charged - ad.refunded);
  const key = ad.paid ? 'ad_done_paid' : 'ad_done_free';
  await safeSend(telegram, ad.author_id, t(lang, key, { id: ad.id, sent: ad.sent, failed: ad.failed, spent: usd(spent), refunded: usd(refunded) }));
  if (ad.paid) {
    await notify.toOwner(telegram, 'ads', 'n_ad_done', {
      id: ad.id,
      admin: mention(users.getUser(ad.author_id) || { id: ad.author_id }),
      sent: ad.sent,
      spent: usd(spent),
    });
  }
}

// ---------- top-ups ----------
const getTopup = (id) => get('SELECT * FROM topups WHERE id = ?', id);

function createTopup(adminId, method, amountUsd) {
  const amount = method === 'stars' ? Math.ceil(amountUsd / settings.num('stars_rate')) : round2(amountUsd);
  const r = run('INSERT INTO topups(admin_id, method, amount, usd, created_at) VALUES(?, ?, ?, ?, ?)', adminId, method, amount, round2(amountUsd), now());
  return getTopup(Number(r.lastInsertRowid));
}

/** Marks a top-up paid and credits the ad balance exactly once. Returns the top-up or null. */
function completeTopup(id, externalId = null) {
  return tx(() => {
    const r = run(
      `UPDATE topups SET status = 'paid', paid_at = ?, external_id = COALESCE(?, external_id) WHERE id = ? AND status IN ('pending', 'expired')`,
      now(),
      externalId,
      id,
    );
    if (!r.changes) return null;
    const tp = getTopup(id);
    run(`INSERT OR IGNORE INTO ad_ledger(admin_id, amount, source, kind, topup_id, created_at) VALUES(?, ?, 'credit', 'topup', ?, ?)`, tp.admin_id, tp.usd, tp.id, now());
    return tp;
  });
}

async function topupDone(telegram, tp) {
  const lang = users.langOf(tp.admin_id);
  await safeSend(telegram, tp.admin_id, t(lang, 'topup_done', { amount: usd(tp.usd), balance: usd(credit(tp.admin_id)) }));
  if (!users.isOwner(tp.admin_id)) {
    await notify.toOwner(telegram, 'ads', 'n_topup', {
      admin: mention(users.getUser(tp.admin_id) || { id: tp.admin_id }),
      amount: usd(tp.usd),
      method: tp.method === 'stars' ? `${tp.amount} ⭐` : '💎 Crypto Bot',
    });
  }
}

async function pollTopups(telegram, list = null, cryptoApi = require('./cryptopay')) {
  if (!cryptoApi.isConfigured()) return 0;
  const pending = list || all(`SELECT * FROM topups WHERE method = 'crypto' AND status = 'pending' AND external_id IS NOT NULL AND created_at > ?`, now() - 7200);
  if (!pending.length) return 0;
  const byInvoice = new Map(pending.map((p) => [String(p.external_id), p]));
  const items = await cryptoApi.getInvoices([...byInvoice.keys()]);
  let paid = 0;
  for (const inv of items) {
    const tp = byInvoice.get(String(inv.invoice_id));
    if (!tp) continue;
    if (inv.status === 'paid') {
      const done = completeTopup(tp.id);
      if (done) {
        paid++;
        await topupDone(telegram, done);
      }
    } else if (inv.status === 'expired') run(`UPDATE topups SET status = 'expired' WHERE id = ? AND status = 'pending'`, tp.id);
  }
  run(`UPDATE topups SET status = 'expired' WHERE status = 'pending' AND created_at < ?`, now() - 86400);
  return paid;
}

// ---------- statistics ----------
function ownerStats() {
  const q = (sql, ...p) => val(sql, ...p) || 0;
  return {
    sales: round2(-q(`SELECT COALESCE(SUM(amount), 0) AS s FROM ad_ledger WHERE kind IN ('spend', 'refund')`)),
    topups: round2(q(`SELECT COALESCE(SUM(usd), 0) AS s FROM topups WHERE status = 'paid'`)),
    review: q(`SELECT COUNT(*) AS c FROM ads WHERE status = 'review'`),
    running: q(`SELECT COUNT(*) AS c FROM ads WHERE status IN ('queued', 'sending')`),
    delivered: q(`SELECT COALESCE(SUM(sent), 0) AS s FROM ads`),
    optout: optOutCount(),
  };
}

const list = (authorId, limit, offset) =>
  authorId
    ? all(`SELECT * FROM ads WHERE author_id = ? AND status != 'draft' ORDER BY id DESC LIMIT ? OFFSET ?`, authorId, limit, offset)
    : all(`SELECT * FROM ads WHERE status != 'draft' ORDER BY CASE status WHEN 'review' THEN 0 ELSE 1 END, id DESC LIMIT ? OFFSET ?`, limit, offset);
const count = (authorId) =>
  authorId ? val(`SELECT COUNT(*) AS c FROM ads WHERE author_id = ? AND status != 'draft'`, authorId) : val(`SELECT COUNT(*) AS c FROM ads WHERE status != 'draft'`);

module.exports = {
  ACTIVE,
  getAd,
  isOwnerAd,
  pricePerUser,
  parseButtons,
  markup,
  deliver,
  isOptedOut,
  setOptOut,
  createDraft,
  setButtons,
  eligibleCount,
  reachableTotal,
  waitFor,
  credit,
  funds,
  split,
  submitPaid,
  submitFree,
  refund,
  cancel,
  approve,
  tick,
  getTopup,
  createTopup,
  completeTopup,
  topupDone,
  pollTopups,
  ownerStats,
  list,
  count,
};
