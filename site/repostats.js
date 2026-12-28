// SPDX-License-Identifier: MIT OR Apache-2.0
// Rigby2D in numbers, read from GitHub when a page opens. The numbers written in the page stay as
// they are when GitHub can't be reached.

const REPO = 'https://api.github.com/repos/jaisurya-dev-art/rigby2d';
/** The first public release, v0.1.0. */
export const FIRST_RELEASE = Date.UTC(2026, 9, 15);

/** Whole days (UTC) since the first public release. */
export const daysSinceFirstRelease = (now = Date.now()) => Math.floor((now - FIRST_RELEASE) / 86400000);

/** Published releases, and every download of their files. */
export function countReleases(releases) {
  const published = releases.filter((r) => !r.draft);
  const downloads = published.reduce((sum, r) => sum + (r.assets ?? []).reduce((n, a) => n + (a.download_count ?? 0), 0), 0);
  return { releases: published.length, downloads };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return r.json();
}

/** Every release, 100 to a page. */
async function allReleases() {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await getJson(`${REPO}/releases?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** The numbers now: { days, stars, releases, downloads }. Throws when GitHub can't be reached. */
export async function loadRepoStats() {
  const [repo, releases] = await Promise.all([getJson(REPO), allReleases()]);
  return { days: daysSinceFirstRelease(), stars: repo.stargazers_count, ...countReleases(releases) };
}

/** Writes the numbers into the elements marked data-stat="days|stars|releases|downloads". */
export async function showRepoStats(root = document) {
  let stats;
  try {
    stats = await loadRepoStats();
  } catch {
    return;
  }
  for (const el of root.querySelectorAll('[data-stat]')) {
    const value = stats[el.dataset.stat];
    if (Number.isFinite(value)) el.textContent = value.toLocaleString('en-US');
  }
  for (const el of root.querySelectorAll('[data-stat-asof]')) el.textContent = 'Live numbers from GitHub.';
}
