// SPDX-License-Identifier: MIT OR Apache-2.0
// Interface translations. Text is written in English in the code and wrapped in t('…'); each
// language maps the English text to its translation (i18n/<code>.js). Missing entries show the
// English text, so a partly translated language still works. `{name}` placeholders are filled
// from t(text, { name }). No DOM here: tests run it under Node.

import ja from './i18n/ja.js';
import zh from './i18n/zh-CN.js';
import zh_tw from './i18n/zh-TW.js';
import ko from './i18n/ko.js';
import es from './i18n/es.js';
import pt from './i18n/pt-BR.js';
import ru from './i18n/ru.js';
import it from './i18n/it.js';
import id from './i18n/id.js';

/** [code, name in its own language]. */
export const LANGUAGES = [
  ['en', 'English'],
  ['ja', '日本語'],
  ['zh-CN', '简体中文'],
  ['zh-TW', '繁體中文'],
  ['ko', '한국어'],
  ['es', 'Español'],
  ['pt-BR', 'Português (Brasil)'],
  ['ru', 'Русский'],
  ['it', 'Italiano'],
  ['id', 'Bahasa Indonesia'],
];

export const TABLES = { ja, 'zh-CN': zh, 'zh-TW': zh_tw, ko, es, 'pt-BR': pt, ru, it, id };

let current = 'en';
let table = null;

/** The language matching a browser language list (navigator.languages), or English. */
export function languageFor(preferred = []) {
  for (const tag of preferred) {
    const lower = String(tag).toLowerCase();
    const exact = LANGUAGES.find(([code]) => code.toLowerCase() === lower);
    if (exact) return exact[0];
    const parts = lower.split('-');
    if (parts[0] === 'in') return 'id'; // legacy ISO code for Indonesian, still reported by some systems
    if (parts[0] === 'zh') {
      const script = parts.find((part) => part === 'hans' || part === 'hant');
      if (script) return script === 'hant' ? 'zh-TW' : 'zh-CN';
      const region = parts.find((part) => ['cn', 'sg', 'tw', 'hk', 'mo'].includes(part));
      if (region) return ['tw', 'hk', 'mo'].includes(region) ? 'zh-TW' : 'zh-CN';
    }
    const base = LANGUAGES.find(([code]) => code.split('-')[0] === lower.split('-')[0]);
    if (base) return base[0];
  }
  return 'en';
}

export function setLanguage(code) {
  current = TABLES[code] ? code : 'en';
  table = TABLES[current] ?? null;
  if (typeof document !== 'undefined') document.documentElement.lang = current;
}

export function language() {
  return current;
}

/**
 * Marks English text kept in a table built when a module loads (before the language is chosen):
 * returns it unchanged, so the table stays English, and the place that shows it calls t(). The
 * translation test collects these texts too.
 */
export function tn(text) {
  return text;
}

/**
 * `text` in the interface language, with `{name}` placeholders filled from `vars`. A word written
 * `word(s)` after a number placeholder takes the number: "{count} key(s)" reads "1 key" or "3 keys".
 */
export function t(text, vars) {
  const s = table?.[text] ?? text;
  return vars ? s.replace(/\{(\w+)\}([^{}]*?)\b(\w+)\(s\)/g, (m, k, between, word) => (k in vars ? `{${k}}${between}${Number(vars[k]) === 1 ? word : `${word}s`}` : m)).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}

/** Records the arguments now and translates the status when the editor displays it. */
export function statusMessage(text, vars) {
  const args = vars && Object.entries(vars);
  return () => t(text, args && Object.fromEntries(args.map(([key, value]) => [key, renderStatus(value)])));
}

/** Combines status text and translated fragments in display order. */
export function joinStatus(...parts) {
  return () => parts.map(renderStatus).join('');
}

export function renderStatus(message) {
  return typeof message === 'function' ? message() : message;
}
