const fs = require('fs');
const path = require('path');
const settings = require('./settings');

// All official Telegram interface languages + Azerbaijani and Hindi.
const LANGS = [
  { code: 'en', name: 'English', flag: '🇬🇧' },
  { code: 'az', name: 'Azərbaycanca', flag: '🇦🇿' },
  { code: 'ru', name: 'Русский', flag: '🇷🇺' },
  { code: 'tr', name: 'Türkçe', flag: '🇹🇷' },
  { code: 'de', name: 'Deutsch', flag: '🇩🇪' },
  { code: 'id', name: 'Bahasa Indonesia', flag: '🇮🇩' },
  { code: 'hi', name: 'हिन्दी', flag: '🇮🇳' },
  { code: 'ar', name: 'العربية', flag: '🇸🇦' },
  { code: 'be', name: 'Беларуская', flag: '🇧🇾' },
  { code: 'ca', name: 'Català', flag: '🇦🇩' },
  { code: 'hr', name: 'Hrvatski', flag: '🇭🇷' },
  { code: 'cs', name: 'Čeština', flag: '🇨🇿' },
  { code: 'nl', name: 'Nederlands', flag: '🇳🇱' },
  { code: 'fi', name: 'Suomi', flag: '🇫🇮' },
  { code: 'fr', name: 'Français', flag: '🇫🇷' },
  { code: 'he', name: 'עברית', flag: '🇮🇱' },
  { code: 'hu', name: 'Magyar', flag: '🇭🇺' },
  { code: 'it', name: 'Italiano', flag: '🇮🇹' },
  { code: 'kk', name: 'Қазақша', flag: '🇰🇿' },
  { code: 'ko', name: '한국어', flag: '🇰🇷' },
  { code: 'ms', name: 'Bahasa Melayu', flag: '🇲🇾' },
  { code: 'nb', name: 'Norsk (bokmål)', flag: '🇳🇴' },
  { code: 'fa', name: 'فارسی', flag: '🇮🇷' },
  { code: 'pl', name: 'Polski', flag: '🇵🇱' },
  { code: 'pt', name: 'Português (Brasil)', flag: '🇧🇷' },
  { code: 'ro', name: 'Română', flag: '🇷🇴' },
  { code: 'sr', name: 'Српски', flag: '🇷🇸' },
  { code: 'sk', name: 'Slovenčina', flag: '🇸🇰' },
  { code: 'es', name: 'Español', flag: '🇪🇸' },
  { code: 'sv', name: 'Svenska', flag: '🇸🇪' },
  { code: 'uk', name: 'Українська', flag: '🇺🇦' },
  { code: 'uz', name: 'Oʻzbekcha', flag: '🇺🇿' },
];
const LANG_CODES = LANGS.map((l) => l.code);
const ALIASES = { in: 'id', iw: 'he', no: 'nb', nn: 'nb', 'pt-br': 'pt', 'pt-pt': 'pt', 'zh-hans': 'zh', 'zh-hant': 'zh' };

const locales = {};
const dir = path.join(__dirname, '..', 'locales');
for (const file of fs.readdirSync(dir)) {
  if (!file.endsWith('.json')) continue;
  try {
    locales[file.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch (e) {
    console.error(`⚠️ locales/${file} is invalid and was skipped: ${e.message}`);
  }
}

function normalize(code) {
  if (!code) return null;
  const c = String(code).toLowerCase();
  if (ALIASES[c]) return ALIASES[c];
  const base = c.split(/[-_]/)[0];
  return ALIASES[base] || base;
}

const enabledLangs = () => settings.list('enabled_langs').filter((c) => LANG_CODES.includes(c) && locales[c]);

function defaultLang() {
  const d = settings.getSetting('default_lang');
  return LANG_CODES.includes(d) && locales[d] ? d : 'en';
}

/** Language a new user gets: their Telegram interface language if supported and enabled, else the default. */
function resolveLang(tgCode) {
  const n = normalize(tgCode);
  return n && enabledLangs().includes(n) ? n : defaultLang();
}

/** Language to use for a stored user, falling back if their language was disabled. */
function userLang(user) {
  if (!user) return defaultLang();
  if (user.lang && enabledLangs().includes(user.lang)) return user.lang;
  return resolveLang(user.tg_lang);
}

function t(lang, key, params) {
  let s = locales[lang]?.[key] ?? locales.en?.[key] ?? key;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? params[k] : m));
  return s;
}

const langMeta = (code) => LANGS.find((l) => l.code === code) || { code, name: code, flag: '🌐' };
const langLabel = (code) => {
  const l = langMeta(code);
  return `${l.flag} ${l.name}`;
};

module.exports = { LANGS, LANG_CODES, locales, t, normalize, resolveLang, userLang, enabledLangs, defaultLang, langMeta, langLabel };
