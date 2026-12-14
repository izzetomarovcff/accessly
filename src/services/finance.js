const { get, all, run, val } = require('../db');
const settings = require('../settings');
const { now, DAY, round2 } = require('../utils');
const { isOwner, getAdmin } = require('./users');

/** Commission % taken by the platform from an admin's sales. */
function commissionFor(adminId) {
  if (isOwner(adminId)) return 0;
  const a = getAdmin(adminId);
  return a && a.commission !== null && a.commission !== undefined ? Number(a.commission) : settings.num('commission');
}

function recordEarning(payment, channel) {
  const pct = commissionFor(channel.owner_id);
  const gross = round2(payment.usd);
  const commission = round2((gross * pct) / 100);
  run(
    `INSERT OR IGNORE INTO earnings(admin_id, channel_id, payment_id, gross, commission, net, created_at)
     VALUES(?, ?, ?, ?, ?, ?, ?)`,
    channel.owner_id,
    channel.id,
    payment.id,
    gross,
    commission,
    round2(gross - commission),
    now(),
  );
  return { gross, commission, net: round2(gross - commission), pct };
}

function balance(adminId) {
  const cutoff = now() - settings.num('hold_days') * DAY;
  const earned = val('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id = ?', adminId) || 0;
  const matured = val('SELECT COALESCE(SUM(net), 0) AS s FROM earnings WHERE admin_id = ? AND created_at <= ?', adminId, cutoff) || 0;
  const gross = val('SELECT COALESCE(SUM(gross), 0) AS s FROM earnings WHERE admin_id = ?', adminId) || 0;
  const pending = val(`SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE admin_id = ? AND status = 'pending'`, adminId) || 0;
  const paid = val(`SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE admin_id = ? AND status = 'paid'`, adminId) || 0;
  // Spent on ads from the sales balance (spends are negative, refunds positive).
  const ads = -(val(`SELECT COALESCE(SUM(amount), 0) AS s FROM ad_ledger WHERE admin_id = ? AND source = 'earnings'`, adminId) || 0);
  return {
    gross: round2(gross),
    earned: round2(earned),
    onHold: round2(earned - matured),
    pending: round2(pending),
    paid: round2(paid),
    ads: round2(ads),
    available: Math.max(0, round2(matured - pending - paid - ads)),
  };
}

function createWithdrawal(adminId, amount, wallet) {
  const r = run('INSERT INTO withdrawals(admin_id, amount, wallet, created_at) VALUES(?, ?, ?, ?)', adminId, round2(amount), wallet, now());
  return getWithdrawal(Number(r.lastInsertRowid));
}

const getWithdrawal = (id) => get('SELECT * FROM withdrawals WHERE id = ?', id);

function setWithdrawalStatus(id, status, { tx = null, note = null } = {}) {
  const r = run(`UPDATE withdrawals SET status = ?, tx = ?, note = ?, processed_at = ? WHERE id = ? AND status = 'pending'`, status, tx, note, now(), id);
  return r.changes > 0;
}

const pendingWithdrawals = (limit, offset) =>
  all(
    `SELECT w.*, u.username, u.first_name, u.last_name FROM withdrawals w LEFT JOIN users u ON u.id = w.admin_id
     WHERE w.status = 'pending' ORDER BY w.created_at ASC LIMIT ? OFFSET ?`,
    limit,
    offset,
  );

const withdrawalHistory = (adminId, limit = 15) =>
  all('SELECT * FROM withdrawals WHERE admin_id = ? ORDER BY id DESC LIMIT ?', adminId, limit);

module.exports = { commissionFor, recordEarning, balance, createWithdrawal, getWithdrawal, setWithdrawalStatus, pendingWithdrawals, withdrawalHistory };
