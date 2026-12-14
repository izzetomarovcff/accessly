// Validates locales: every key of en.json exists everywhere with the same {placeholders},
// HTML tags are balanced, and every key used in the code exists in en.json.
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'locales');
const en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8'));
const ph = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
const tags = (s) => (String(s).match(/<\/?(b|i|u|s|code|pre|a|blockquote|tg-spoiler)\b/g) || []).length;
let problems = 0;
const report = (msg) => {
  problems++;
  console.log(msg);
};

// 1) keys referenced in code
const srcFiles = [];
(function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.js')) srcFiles.push(p);
  }
})(path.join(__dirname, '..', 'src'));
const dynamic = {
  media_: ['photo', 'video', 'animation'],
  src_: ['stars', 'crypto', 'referral', 'manual'],
  wd_: ['pending', 'paid', 'rejected'],
  role_: ['owner', 'admin', 'user', 'guest'],
  plan_edit_: ['days', 'stars', 'usd'],
};
const used = new Set();
for (const f of srcFiles) {
  const code = fs.readFileSync(f, 'utf8');
  // literals passed to t()/ctx.t(), including ternaries inside the call
  for (const m of code.matchAll(/\bt\(([^()]|\([^()]*\))*?\)/g)) {
    for (const k of m[0].matchAll(/'([a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z]+)'/g)) used.add(k[1]);
  }
  for (const m of code.matchAll(/'(help_(?:owner|admin|user|guest))'/g)) used.add(m[1]);
}
for (const [prefix, vals] of Object.entries(dynamic)) vals.forEach((v) => used.add(prefix + v));
const { COMMANDS } = { COMMANDS: require('../src/services/commands').COMMANDS };
Object.values(COMMANDS).flat().forEach((c) => used.add(`cmd_${c}`));
['commission', 'stars_rate', 'min_withdraw', 'hold_days', 'reminder_days', 'owner_contact', 'crypto_token', 'crypto_assets'].forEach((k) =>
  used.add(`set_${k}_prompt`),
);
const ignore = new Set(['r', 'grace_hours', 'review', 'ad_owner_gap_hours', 'channel', 'ref_required', 'commission', 'default', 'stars', 'crypto', 'usd', 'days', 'mine', 'all', 'paid', 'rejected', 'pending', 'expired', 'active', 'manual', 'referral']);
for (const k of used) if (!(k in en) && !ignore.has(k)) report(`en.json: missing key used in code: ${k}`);

// 2) translations
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json')) {
  let loc;
  try {
    loc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch (e) {
    report(`${file}: invalid JSON — ${e.message}`);
    continue;
  }
  for (const [k, v] of Object.entries(en)) {
    if (!(k in loc)) report(`${file}: missing ${k}`);
    else if (ph(loc[k]) !== ph(v)) report(`${file}: placeholders differ in ${k}: ${ph(loc[k])} vs ${ph(v)}`);
    else if (tags(loc[k]) !== tags(v)) report(`${file}: HTML tag count differs in ${k}`);
    else if (k.startsWith('cmd_') && loc[k].length > 256) report(`${file}: ${k} too long`);
  }
  for (const k of Object.keys(loc)) if (!(k in en)) report(`${file}: extra key ${k}`);
}

console.log(problems ? `\n❌ ${problems} problem(s)` : '\n✅ Locales OK');
process.exit(problems ? 1 : 0);
