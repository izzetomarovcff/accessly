// Copies one message to many users, respecting Telegram's ~30 msg/s limit.
const { all } = require('../db');
const { now, sleep } = require('../utils');
const { markBlocked } = require('../ui');

function audience(target, ownerId = null) {
  switch (target) {
    case 'all':
      return all('SELECT id FROM users WHERE blocked_bot = 0 AND banned = 0').map((r) => r.id);
    case 'admins':
      return all('SELECT user_id AS id FROM admins WHERE active = 1').map((r) => r.id);
    case 'subs':
      return all(`SELECT DISTINCT user_id AS id FROM subscriptions WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)`, now()).map(
        (r) => r.id,
      );
    case 'guests':
      return all(
        `SELECT id FROM users u WHERE blocked_bot = 0 AND banned = 0 AND invited = 0
           AND NOT EXISTS (SELECT 1 FROM admins a WHERE a.user_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id)`,
      ).map((r) => r.id);
    default: {
      // "ch:<id>" → active subscribers of one channel; "mine" → of all channels of ownerId
      if (target.startsWith('ch:')) {
        return all(
          `SELECT DISTINCT user_id AS id FROM subscriptions WHERE channel_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`,
          Number(target.slice(3)),
          now(),
        ).map((r) => r.id);
      }
      if (target === 'mine') {
        return all(
          `SELECT DISTINCT s.user_id AS id FROM subscriptions s JOIN channels c ON c.id = s.channel_id
           WHERE c.owner_id = ? AND c.removed = 0 AND s.status = 'active' AND (s.expires_at IS NULL OR s.expires_at > ?)`,
          ownerId,
          now(),
        ).map((r) => r.id);
      }
      return [];
    }
  }
}

/** Runs in the background; calls onDone({ sent, failed }) when finished. */
function run(telegram, ids, fromChatId, messageId, onDone) {
  (async () => {
    let sent = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        await telegram.copyMessage(id, fromChatId, messageId);
        sent++;
      } catch (e) {
        if (e?.response?.error_code === 429) {
          await sleep((e.response.parameters?.retry_after || 5) * 1000);
          try {
            await telegram.copyMessage(id, fromChatId, messageId);
            sent++;
            continue;
          } catch {}
        }
        markBlocked(id, e);
        failed++;
      }
      await sleep(40);
    }
    await onDone({ sent, failed });
  })().catch((e) => console.error('broadcast', e));
}

module.exports = { audience, run };
