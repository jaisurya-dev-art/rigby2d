// SPDX-License-Identifier: MIT OR Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const windows = config.app.windows;
const autoplay = '--autoplay-policy=no-user-gesture-required';
const gpu = '--force_high_performance_gpu';
const disabled = '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection';

test('main and splash retain autoplay and default disabled features when requesting the GPU', () => {
  for (const label of ['main', 'splash']) {
    const args = windows.find((win) => win.label === label)?.additionalBrowserArgs?.split(/\s+/);
    assert.ok(args?.includes(autoplay), `${label}: sound may play without a prior click`);
    assert.ok(args.includes(gpu), `${label}: high-performance GPU preference`);
    assert.ok(args.includes(disabled), `${label}: default disabled features`);
  }
});

test('detached panels share the main and splash WebView2 argument string, including autoplay', () => {
  const source = readFileSync(new URL('../src/editor/panelsync.js', import.meta.url), 'utf8');
  const panelArgs = /opts\.additionalBrowserArgs\s*=\s*(['"])(.*?)\1/.exec(source)?.[2];
  assert.ok(panelArgs?.split(/\s+/).includes(autoplay), 'detached panel sound may play without a prior click');
  for (const label of ['main', 'splash']) {
    assert.equal(panelArgs, windows.find((win) => win.label === label).additionalBrowserArgs, `${label}: shared browser environment`);
  }
});
