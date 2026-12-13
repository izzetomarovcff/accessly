// "Invite N friends → join for free" mechanics.
const { get, run, val, tx } = require('../db');
const { now, esc, fmtDate, displayName, mention } = require('../utils');
const { t } = require('../i18n');
const { safeSend } = require('../ui');
const users = require('./users');
const subs = require('./subs');
const access = require('./access');

const link = (botUsername, ch, userId) => `https://t.me/${botUsername}?start=r${ch.id}_${userId}`;

function progress(inviterId, ch) {
  const total = val('SELECT COUNT(*) AS c FROM referrals WHERE inviter_id = ? AND channel_id = ?', inviterId, ch.id) || 0;
  const used = val('SELECT used FROM ref_rewards WHERE inviter_id = ? AND channel_id = ?', inviterId, ch.id) || 0;
  return { total, have: Math.max(0, total - used), need: ch.ref_required };
}

/**
 * Records a referral when a brand-new user arrives via someone's link.
 * Rewards the inviter once they reach the required count.
 */
async function register(telegram, ch, inviterId, invitee) {
  if (!ch.ref_enabled || inviterId === invitee.id) return false;
  const inviter = users.getUser(inviterId);
  if (!inviter) return false;
  const inserted = run(
    'INSERT OR IGNORE INTO referrals(invitee_id, inviter_id, channel_id, created_at) VALUES(?, ?, ?, ?)',
    invitee.id,
    inviterId,
    ch.id,
    now(),
  ).changes;
  if (!inserted) return false;

  const lang = users.langOf(inviterId);
  const rewarded = tx(() => {
    const p = progress(inviterId, ch);
    if (p.have < ch.ref_required) return null;
    run(
      `INSERT INTO ref_rewards(inviter_id, channel_id, used) VALUES(?, ?, ?)
       ON CONFLICT(inviter_id, channel_id) DO UPDATE SET used = used + ?`,
      inviterId,
      ch.id,
      ch.ref_required,
      ch.ref_required,
    );
    return subs.activate({ userId: inviterId, channelId: ch.id, days: ch.ref_days, source: 'referral' });
  });

  if (rewarded) {
    const until = rewarded.expires_at ? fmtDate(rewarded.expires_at) : t(lang, 'dur_forever');
    await access.deliver(telegram, inviterId, ch, lang, { prefix: t(lang, 'ref_reward', { title: esc(ch.title), until }) });
    const al = users.langOf(ch.owner_id);
    await safeSend(
      telegram,
      ch.owner_id,
      t(al, 'notify_ref_reward', {
        user: mention(inviter),
        title: esc(ch.title),
        n: ch.ref_required,
        until: rewarded.expires_at ? fmtDate(rewarded.expires_at) : t(al, 'dur_forever'),
      }),
    );
  } else {
    const p = progress(inviterId, ch);
    await safeSend(telegram, inviterId, t(lang, 'ref_new', { name: esc(displayName(invitee)), have: p.have, need: p.need, title: esc(ch.title) }));
  }
  return true;
}

const invitedCount = (channelId) => val('SELECT COUNT(*) AS c FROM referrals WHERE channel_id = ?', channelId) || 0;
const referredBy = (userId) => get('SELECT * FROM referrals WHERE invitee_id = ?', userId);

module.exports = { link, progress, register, invitedCount, referredBy };
