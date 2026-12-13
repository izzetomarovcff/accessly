const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const usd = (n) => `$${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

function displayName(u) {
  if (!u) return '—';
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  return name || (u.username ? `@${u.username}` : String(u.id));
}

/** Clickable mention of a user, HTML-safe. */
function mention(u) {
  if (!u) return '—';
  const id = u.id ?? u.user_id;
  const uname = u.username ? ` (@${esc(u.username)})` : '';
  return `<a href="tg://user?id=${id}">${esc(displayName(u))}</a>${uname} <code>${id}</code>`;
}

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Parses user-entered numbers like "5", "5.5", "5,5". Returns NaN on garbage. */
function parseNum(text) {
  const s = String(text ?? '').trim().replace(',', '.').replace(/^\$/, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

const ENTITY_TAGS = {
  bold: ['<b>', '</b>'],
  italic: ['<i>', '</i>'],
  underline: ['<u>', '</u>'],
  strikethrough: ['<s>', '</s>'],
  spoiler: ['<tg-spoiler>', '</tg-spoiler>'],
  code: ['<code>', '</code>'],
  blockquote: ['<blockquote>', '</blockquote>'],
  expandable_blockquote: ['<blockquote expandable>', '</blockquote>'],
};

function entityTags(e) {
  if (ENTITY_TAGS[e.type]) return ENTITY_TAGS[e.type];
  if (e.type === 'pre') return e.language ? [`<pre><code class="language-${esc(e.language)}">`, '</code></pre>'] : ['<pre>', '</pre>'];
  if (e.type === 'text_link') return [`<a href="${esc(e.url)}">`, '</a>'];
  if (e.type === 'text_mention') return [`<a href="tg://user?id=${e.user.id}">`, '</a>'];
  return null;
}

/** Converts a Telegram message text + entities into HTML so admins can format captions naturally. */
function entitiesToHtml(text, entities = []) {
  if (!text) return '';
  const list = (entities || [])
    .map((e) => ({ e, tags: entityTags(e), end: e.offset + e.length }))
    .filter((x) => x.tags)
    .sort((a, b) => a.e.offset - b.e.offset || b.e.length - a.e.length);
  let out = '';
  const stack = [];
  let j = 0;
  for (let i = 0; i <= text.length; i++) {
    while (stack.length && stack[stack.length - 1].end <= i) out += stack.pop().close;
    while (j < list.length && list[j].e.offset === i) {
      out += list[j].tags[0];
      stack.push({ end: list[j].end, close: list[j].tags[1] });
      j++;
    }
    if (i < text.length) out += esc(text[i]);
  }
  while (stack.length) out += stack.pop().close;
  return out;
}

const stripHtml = (s) =>
  String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

const isTonWallet = (s) =>
  /^(EQ|UQ|kQ|0Q)[A-Za-z0-9_-]{46}$/.test(s) || /^-?\d:[a-fA-F0-9]{64}$/.test(s) || /^[a-z0-9-]{4,126}\.(ton|t\.me)$/i.test(s);

module.exports = { now, DAY, esc, usd, round2, fmtDate, displayName, mention, chunk, sleep, parseNum, entitiesToHtml, stripHtml, isTonWallet };
