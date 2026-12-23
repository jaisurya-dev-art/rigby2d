// SPDX-License-Identifier: MIT OR Apache-2.0
// Interface translations (i18n.js): every text the editor passes through t() is translated in
// every language, translations keep their {placeholders}, and the language follows the system.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PREFS, validPref } from '../src/editor/prefs.js';
import { LANGUAGES, TABLES, joinStatus, languageFor, renderStatus, setLanguage, statusMessage, t } from '../src/editor/i18n.js';

const root = new URL('../src/editor/', import.meta.url);

/** English texts the editor translates: t('…') and tn('…') calls, Preferences rows and the migration report. */
function sourceTexts() {
  const files = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).isDirectory()) {
        if (f !== 'i18n') walk(p);
      } else if (p.endsWith('.js') && !p.endsWith('i18n.js')) files.push(p);
    }
  };
  walk(fileURLToPath(root)); // decodes the path (spaces) on every platform
  const out = new Set();
  const literal = /\b(?:tn?|statusMessage)\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")/g;
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(literal)) out.add((m[1] ?? m[2]).replace(/\\(['"])/g, '$1'));
    if (f.endsWith('prefsui.js')) {
      for (const m of s.matchAll(/row\(\s*'((?:\\.|[^'\\])*)',\s*(?:'((?:\\.|[^'\\])*)'|"([^"]*)"|null)/g)) {
        out.add(m[1]);
        if (m[2] ?? m[3]) out.add((m[2] ?? m[3]).replace(/\\'/g, "'"));
      }
      for (const m of s.matchAll(/^ {4}label: '([^']*)'/gm)) out.add(m[1]);
    }
    if (f.endsWith('migration.js')) for (const m of s.matchAll(/\['\w+', '([^']*)', '\w+'/g)) out.add(m[1]);
    if (f.endsWith('migrationui.js')) for (const m of s.matchAll(/\w+: '([^']*)'/g)) if (/^[A-Z]/.test(m[1])) out.add(m[1]);
    if (f.endsWith('welcomeui.js')) for (const m of s.matchAll(/(?:name|description): '([^']*)'/g)) out.add(m[1]);
  }
  return [...out].filter(Boolean);
}

// These languages are kept complete; missing texts in the other languages show in English.
const COMPLETE = ['zh-CN', 'zh-TW', 'ru', 'it'];

test('every interface text is translated in the complete languages', () => {
  const texts = sourceTexts();
  assert.ok(texts.length > 200, `found ${texts.length} texts`);
  for (const code of COMPLETE) {
    const missing = texts.filter((k) => !(k in TABLES[code]));
    assert.deepEqual(missing, [], `${code} is missing translations`);
  }
});

test('translations keep their placeholders', () => {
  for (const [code, table] of Object.entries(TABLES)) {
    for (const [en, tr] of Object.entries(table)) {
      const want = (en.match(/\{\w+\}/g) ?? []).sort();
      assert.deepEqual((tr.match(/\{\w+\}/g) ?? []).sort(), want, `${code}: ${en}`);
    }
  }
});

test('Italian covers the complete catalogs and the editor’s dynamic labels', () => {
  const keys = new Set([
    ...COMPLETE.filter((code) => code !== 'it').flatMap((code) => Object.keys(TABLES[code])),
    'Log', // index.html data-i18n
    'Shadow', 'Snow', 'Sparks', // film effects illustration in whatsnewart.js
  ]);
  assert.deepEqual([...keys].filter((key) => !Object.hasOwn(TABLES.it, key)), []);
  assert.deepEqual(Object.values(TABLES.it).filter((value) => !value.trim() || /\w+\(s\)/.test(value)), []);
});

test('the language follows the system and falls back to English', () => {
  assert.equal(languageFor(['ja-JP']), 'ja');
  assert.equal(languageFor(['pt-PT', 'en']), 'pt-BR');
  assert.equal(languageFor(['zh-Hans-CN']), 'zh-CN');
  assert.equal(languageFor(['zh-TW']), 'zh-TW');
  assert.equal(languageFor(['zh-Hant-TW']), 'zh-TW');
  assert.equal(languageFor(['zh-Hant']), 'zh-TW');
  assert.equal(languageFor(['zh-Hans']), 'zh-CN');
  assert.equal(languageFor(['it-IT', 'en']), 'it');
  assert.equal(languageFor(['id-ID']), 'id');
  assert.equal(languageFor(['in-ID']), 'id'); // legacy code some systems still report
  assert.deepEqual(LANGUAGES.find(([code]) => code === 'id'), ['id', 'Bahasa Indonesia']);
  assert.deepEqual(LANGUAGES.find(([code]) => code === 'it'), ['it', 'Italiano']);
  assert.equal(languageFor(['fr-FR', 'de']), 'en');
  setLanguage('es');
  assert.equal(t('Save'), 'Guardar');
  assert.equal(t('Saved {file}', { file: 'a.rigby' }), 'Guardado: a.rigby');
  assert.equal(t('Not a known text'), 'Not a known text');
  setLanguage('id');
  assert.equal(t('Save'), 'Simpan');
  assert.equal(t('Saved {file}', { file: 'a.rigby' }), 'Tersimpan: a.rigby');
  assert.equal(t('Unknown label: {name}', { name: 'Walk' }), 'Unknown label: Walk');
  setLanguage('it');
  assert.equal(t('Save'), 'Salva');
  assert.equal(t('Unknown label: {name}', { name: 'Walk' }), 'Unknown label: Walk');
  setLanguage('en');
  assert.equal(t('Saved {file}', { file: 'a.rigby' }), 'Saved a.rigby');
});

test('every language in the menu can be saved as the interface language', () => {
  const codes = LANGUAGES.map(([code]) => code);
  assert.deepEqual(PREFS['interface.language'].options, ['', ...codes]);
  for (const code of codes) assert.equal(validPref('interface.language', code), code);
});

test('saved statuses retranslate their text while keeping the original arguments', () => {
  const args = { file: 'a.rigby' };
  const saved = statusMessage('Saved {file}', args);
  const status = joinStatus(statusMessage('{what} with warnings: {warnings}', { what: saved, warnings: 'Missing image' }), ' [a.rigby]');
  args.file = 'b.rigby';
  try {
    setLanguage('en');
    assert.equal(renderStatus(status), 'Saved a.rigby with warnings: Missing image [a.rigby]');
    setLanguage('zh-CN');
    assert.equal(renderStatus(status), t('{what} with warnings: {warnings}', { what: t('Saved {file}', { file: 'a.rigby' }), warnings: 'Missing image' }) + ' [a.rigby]');
    setLanguage('it');
    assert.equal(renderStatus(status), 'File salvato: a.rigby con avvisi: Missing image [a.rigby]');
    assert.equal(renderStatus('Plain script output'), 'Plain script output');
  } finally {
    setLanguage('en');
  }
});

test('Italian counters work with zero, one and several items', () => {
  try {
    setLanguage('it');
    for (const count of [0, 1, 3]) {
      assert.equal(t('{count} key(s) selected', { count }), `Keyframe selezionati: ${count}`);
    }
    assert.equal(t('{animations} animation(s), {frames} frame(s).', { animations: 1, frames: 61 }), 'Animazioni: 1, fotogrammi: 61.');
  } finally {
    setLanguage('en');
  }
});

test('a word written word(s) after a number placeholder takes the number', () => {
  setLanguage('en');
  assert.equal(t('{count} key(s) selected', { count: 1 }), '1 key selected');
  assert.equal(t('{count} key(s) selected', { count: 3 }), '3 keys selected');
  assert.equal(t('{count} key(s) selected', { count: 0 }), '0 keys selected');
  assert.equal(t('{animations} animation(s), {frames} frame(s).', { animations: 1, frames: 61 }), '1 animation, 61 frames.');
  assert.equal(t('Save the pose of the {count} selected bone(s)', { count: 1 }), 'Save the pose of the 1 selected bone');
  // Text without a number before it is left alone.
  assert.equal(t('Show the attachment(s)', {}), 'Show the attachment(s)');
});
