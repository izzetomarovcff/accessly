// Background jobs: subscription expiry + reminders, crypto payment polling, sending ads.
const { all, run } = require('../db');
const settings = require('../settings');
const { now, DAY, esc, fmtDate } = require('../utils');
const { t } = require('../i18n');
const { btn, kb, safeSend } = require('../ui');
const users = require('./users');
const channels = require('./channels');
const access = require('./access');
const payments = require('./payments');
const notify = require('./notify');
const ads = require('./ads');
const runtime = require('../runtime');
const system = require('./system');
const { mention } = require('../utils');

/**
 * Subscription end, in two steps:
 * 1. expiry: the subscriber is told to renew by a deadline and stays in the channel (grace period);
 * 2. deadline passed without renewal: removed from the channel.
 * With grace_hours = 0 both happen at once.
 */
async function expireSubs(telegram) {
  const grace = settings.num('grace_hours') * 3600;
  const ts = now();
  const due = all(
    `SELECT s.*, c.title, c.chat_id, c.removed FROM subscriptions s JOIN channels c ON c.id = s.channel_id
     WHERE (s.status = 'active' AND s.expires_at IS NOT NULL AND s.expires_at <= ?)
        OR (s.status = 'grace' AND s.expires_at + ? <= ?) LIMIT 200`,
    ts,
    grace,
    ts,
  );
  for (const s of due) {
    if (s.status === 'active' && grace > 0 && s.expires_at + grace > ts && !s.removed) {
      // Only if nothing changed meanwhile (e.g. renewed a moment ago).
      const r = run(`UPDATE subscriptions SET status = 'grace', updated_at = ? WHERE id = ? AND status = 'active' AND expires_at = ?`, ts, s.id, s.expires_at);
      if (!r.changes) continue;
      const lang = users.langOf(s.user_id);
      const left = s.expires_at + grace - ts;
      await safeSend(
        telegram,
        s.user_id,
        t(lang, 'sub_grace', { title: esc(s.title), deadline: fmtDate(s.expires_at + grace), hours: Math.max(1, Math.round(left / 3600)) }),
        kb([[btn(t(lang, 'btn_renew'), `j:r:${s.channel_id}`)]]),
      );
      continue;
    }
    const r = run(`UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ? AND status = ? AND expires_at = ?`, ts, s.id, s.status, s.expires_at);
    if (!r.changes) continue;
    if (s.removed) continue;
    const ch = channels.getChannel(s.channel_id);
    const removed = await access.kick(telegram, ch, s.user_id);
    await notify.channelEvent(telegram, ch, {
      adminEvent: 'expired',
      key: 'n_expired',
      params: { user: mention(users.getUser(s.user_id) || { id: s.user_id }), title: esc(s.title), removed: removed ? '✅' : '—' },
    });
    const lang = users.langOf(s.user_id);
    await safeSend(telegram, s.user_id, t(lang, 'sub_expired', { title: esc(s.title) }), kb([[btn(t(lang, 'btn_renew'), `j:r:${s.channel_id}`)]]));
  }
}

async function remind(telegram) {
  const days = settings
    .list('reminder_days')
    .map(Number)
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  if (!days.length) return;
  const max = days[days.length - 1];
  const soon = all(
    `SELECT s.*, c.title FROM subscriptions s JOIN channels c ON c.id = s.channel_id
     WHERE s.status = 'active' AND s.expires_at IS NOT NULL AND s.expires_at > ? AND s.expires_at <= ? AND c.removed = 0`,
    now(),
    now() + max * DAY,
  );
  for (const s of soon) {
    const left = s.expires_at - now();
    const threshold = days.find((d) => left <= d * DAY);
    if (!threshold || (s.reminded && s.reminded <= threshold)) continue;
    run('UPDATE subscriptions SET reminded = ? WHERE id = ?', threshold, s.id);
    const lang = users.langOf(s.user_id);
    await safeSend(
      telegram,
      s.user_id,
      t(lang, 'sub_reminder', { title: esc(s.title), date: fmtDate(s.expires_at), days: Math.max(1, Math.ceil(left / DAY)) }),
      kb([[btn(t(lang, 'btn_renew'), `j:r:${s.channel_id}`)]]),
    );
  }
}

function guard(name, fn) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    const t0 = Date.now();
    try {
      await fn();
      system.recordJob(name, t0);
    } catch (e) {
      system.recordJob(name, t0, e);
      system.recordError(`job:${name}`, e);
      console.error(`[job:${name}]`, e.message);
    } finally {
      busy = false;
    }
  };
}

function start(telegram) {
  const subsJob = guard('subs', async () => {
    await expireSubs(telegram);
    await remind(telegram);
  });
  const cryptoJob = guard('crypto', async () => {
    await payments.pollCrypto(telegram);
    await ads.pollTopups(telegram);
  });
  const adsJob = guard('ads', () => ads.tick(telegram));
  runtime.kickAds = () => setImmediate(adsJob);
  setInterval(adsJob, 15 * 1000);
  setInterval(subsJob, 60 * 1000);
  setInterval(cryptoJob, 20 * 1000);
  setTimeout(subsJob, 5000);
  setTimeout(cryptoJob, 8000);
}

module.exports = { start, expireSubs, remind };
