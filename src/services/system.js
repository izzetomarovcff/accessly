// Technical health of the bot for the owner: process, server, database, Telegram/Crypto Pay, background jobs, errors.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { db, val } = require('../db');
const { DB_PATH } = require('../config');
const runtime = require('../runtime');
const crypto = require('./cryptopay');

const ROOT = path.join(__dirname, '..', '..');

// ---------- tracking (filled while the bot runs) ----------
const health = runtime.health;

function recordError(where, err) {
  health.errors.count++;
  health.errors.last = { at: Date.now(), where, msg: String(err?.description || err?.message || err).slice(0, 200) };
}

function recordJob(name, startedMs, error = null) {
  health.jobs[name] = { at: Date.now(), ms: Date.now() - startedMs, ok: !error, err: error ? String(error.message || error).slice(0, 120) : null };
}

/** Middleware: counts handled updates and their processing time. */
async function measure(ctx, next) {
  const t0 = Date.now();
  try {
    await next();
  } finally {
    health.updates.count++;
    health.updates.ms += Date.now() - t0;
  }
}

// ---------- formatting ----------
function dur(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec % 60}s`;
  return `${sec}s`;
}

function size(bytes) {
  if (bytes == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

const pct = (part, total) => (total ? `${Math.round((part / total) * 100)}%` : '—');
const fileSize = (f) => {
  try {
    return fs.statSync(f).size;
  } catch {
    return 0;
  }
};

// ---------- collectors ----------
function gitVersion() {
  try {
    const head = fs.readFileSync(path.join(ROOT, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0, 7);
    const ref = head.slice(5).trim();
    const refFile = path.join(ROOT, '.git', ref);
    if (fs.existsSync(refFile)) return fs.readFileSync(refFile, 'utf8').trim().slice(0, 7);
    const packed = fs.readFileSync(path.join(ROOT, '.git', 'packed-refs'), 'utf8');
    const line = packed.split('\n').find((l) => l.endsWith(` ${ref}`));
    return line ? line.slice(0, 7) : '—';
  } catch {
    return '—';
  }
}

function disk(dir) {
  try {
    const s = fs.statfsSync(dir);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

function backups() {
  try {
    const dir = path.join(ROOT, 'backups');
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^accessly-.*\.db$/.test(f))
      .map((f) => fs.statSync(path.join(dir, f)));
    if (!files.length) return { count: 0, last: null, size: 0 };
    const last = files.reduce((a, b) => (a.mtimeMs > b.mtimeMs ? a : b));
    return { count: files.length, last: last.mtimeMs, size: files.reduce((s, f) => s + f.size, 0) };
  } catch {
    return { count: 0, last: null, size: 0 };
  }
}

async function timed(fn) {
  const t0 = Date.now();
  try {
    const result = await fn();
    return { ok: true, ms: Date.now() - t0, result };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String(e.description || e.message || e).slice(0, 80) };
  }
}

const TABLES = ['users', 'admins', 'channels', 'subscriptions', 'payments', 'join_requests', 'ads', 'ad_deliveries'];

/** Everything shown on the owner's system screen, as display-ready strings. */
async function collect(telegram) {
  const mem = process.memoryUsage();
  const load = os.loadavg();
  const dbFile = path.resolve(DB_PATH);
  const dbSize = fileSize(dbFile);
  const walSize = fileSize(`${dbFile}-wal`);
  const d = disk(path.dirname(dbFile));
  const b = backups();
  const nowMs = Date.now();

  const [tg, hook, cp] = await Promise.all([
    timed(() => telegram.getMe()),
    timed(() => telegram.getWebhookInfo()),
    crypto.isConfigured() ? timed(() => crypto.getMe()) : Promise.resolve(null),
  ]);

  const rows = TABLES.map((tb) => {
    try {
      return `${tb}: ${val(`SELECT COUNT(*) AS c FROM ${tb}`) ?? 0}`;
    } catch {
      return `${tb}: —`;
    }
  }).join(' · ');

  const jobs =
    ['subs', 'crypto', 'ads']
      .map((n) => {
        const j = health.jobs[n];
        if (!j) return `${n}: ⏳`;
        return `${n}: ${j.ok ? '✅' : '❌'} ${dur((nowMs - j.at) / 1000)} · ${j.ms} ms${j.err ? ` · ${j.err}` : ''}`;
      })
      .join('\n') || '—';

  const q = (sql) => val(sql) || 0;
  const last = health.errors.last;
  return {
    version: `${require('../../package.json').version} (${gitVersion()})`,
    node: process.version,
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    pid: process.pid,
    uptime: dur(process.uptime()),
    server_uptime: dur(os.uptime()),
    started: new Date(health.startedAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC',
    rss: size(mem.rss),
    heap: `${size(mem.heapUsed)} / ${size(mem.heapTotal)}`,
    sys_mem: `${size(os.totalmem() - os.freemem())} / ${size(os.totalmem())} (${pct(os.totalmem() - os.freemem(), os.totalmem())})`,
    cpu: `${os.cpus().length} × ${load.map((l) => l.toFixed(2)).join(' / ')}`,
    disk: d ? `${size(d.free)} / ${size(d.total)} (${pct(d.free, d.total)})` : '—',
    db: `${size(dbSize)} + WAL ${size(walSize)}`,
    rows,
    backups: b.count ? `${b.count} · ${size(b.size)} · ${dur((nowMs - b.last) / 1000)}` : '—',
    tg: tg.ok ? `✅ ${tg.ms} ms` : `❌ ${tg.error}`,
    pending: hook.ok ? hook.result.pending_update_count ?? 0 : '—',
    crypto: cp ? (cp.ok ? `✅ ${cp.ms} ms` : `❌ ${cp.error}`) : '➖',
    updates: health.updates.count,
    avg: health.updates.count ? `${Math.round(health.updates.ms / health.updates.count)} ms` : '—',
    jobs,
    ads_queue: q(`SELECT COUNT(*) AS c FROM ads WHERE status IN ('queued', 'sending')`),
    ads_review: q(`SELECT COUNT(*) AS c FROM ads WHERE status = 'review'`),
    crypto_pending: q(`SELECT COUNT(*) AS c FROM payments WHERE method = 'crypto' AND status = 'pending' AND external_id IS NOT NULL`),
    join_pending: q(`SELECT COUNT(*) AS c FROM join_requests WHERE status = 'pending'`),
    errors: health.errors.count,
    last_error: last ? `${dur((nowMs - last.at) / 1000)} · ${last.where}: ${last.msg}` : '—',
  };
}

/** Runs SQLite's quick integrity check. Returns 'ok' or the first problems. */
function checkDb() {
  const t0 = Date.now();
  try {
    const rows = db.prepare('PRAGMA quick_check').all();
    const res = rows.map((r) => Object.values(r)[0]).slice(0, 5).join('; ');
    return { ok: res === 'ok', result: res, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, result: e.message, ms: Date.now() - t0 };
  }
}

module.exports = { recordError, recordJob, measure, collect, checkDb, dur, size };
