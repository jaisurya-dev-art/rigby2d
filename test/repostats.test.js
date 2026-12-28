// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { countReleases, daysSinceFirstRelease, showRepoStats } from '../site/repostats.js';

const el = (dataset, textContent) => ({ dataset, textContent });
const page = () => {
  const stats = [el({ stat: 'days' }, '74'), el({ stat: 'stars' }, '790'), el({ stat: 'releases' }, '21'), el({ stat: 'downloads' }, '49,000')];
  const asof = [el({}, 'Numbers as of December 28, 2026, from GitHub.')];
  return { stats, asof, querySelectorAll: (q) => (q === '[data-stat]' ? stats : asof) };
};
const withFetch = async (fake, run) => {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try { await run(); } finally { globalThis.fetch = real; }
};

test('days are counted from the first public release', () => {
  assert.equal(daysSinceFirstRelease(Date.UTC(2026, 9, 15, 13)), 0);
  assert.equal(daysSinceFirstRelease(Date.UTC(2026, 11, 28, 9)), 74);
});

test('drafts are left out and every file is counted', () => {
  assert.deepEqual(countReleases([
    { assets: [{ download_count: 3 }, { download_count: 4 }] },
    { assets: [] },
    { draft: true, assets: [{ download_count: 100 }] },
  ]), { releases: 2, downloads: 7 });
});

test('the page shows the numbers from GitHub, across pages of releases', async () => {
  const full = Array.from({ length: 100 }, () => ({ assets: [{ download_count: 500 }] }));
  const p = page();
  await withFetch(async (url) => ({
    ok: true,
    json: async () => (!url.includes('/releases') ? { stargazers_count: 1234 } : url.endsWith('page=1') ? full : [{ assets: [{ download_count: 1 }] }]),
  }), () => showRepoStats(p));
  assert.deepEqual(p.stats.slice(1).map((e) => e.textContent), ['1,234', '101', '50,001']);
  assert.equal(p.asof[0].textContent, 'Live numbers from GitHub.');
});

test('the written numbers stay when GitHub refuses or is offline', async () => {
  for (const fake of [async () => ({ ok: false, status: 403 }), async () => { throw new TypeError('offline'); }]) {
    const p = page();
    await withFetch(fake, () => showRepoStats(p));
    assert.deepEqual(p.stats.map((e) => e.textContent), ['74', '790', '21', '49,000']);
    assert.match(p.asof[0].textContent, /December 28/);
  }
});
