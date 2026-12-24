// SPDX-License-Identifier: MIT OR Apache-2.0
// Community demos: rigs people share on rigby2d.com/demos, listed in File > Open demo. The website
// publishes the list (demos/community.json, made from site/community-demos.json) and the projects,
// so a new one shows up in the editor without an update. No DOM: tested under Node.

import { fetchBytes } from './platform.js';

const BASE = 'https://rigby2d.com/demos/';
export const COMMUNITY_DEMOS_URL = `${BASE}community.json`;
export const COMMUNITY_DEMOS_PAGE = `${BASE}#community`;

/** Community demos are remembered (Open recent) under this prefix, apart from Rigby2D's own. */
const PREFIX = 'community/';
export const isCommunityId = (id) => id.startsWith(PREFIX);

const text = (v) => (typeof v === 'string' ? v : '');
const https = (v) => (/^https:\/\//.test(text(v)) ? v : null);
/** A file of the website's demos folder: 'community/klea.rigby'. */
const hosted = (v) => (/^community\/[\w-]+(\.[\w-]+)+$/.test(text(v)) ? `${BASE}${v}` : null);

/**
 * The demos of the website's list, newest first: { id, name, author, authorUrl, description, tags,
 * license, licenseUrl, thumbnail, file, url, page }. `url` is the project to open; without one,
 * `page` is where its author offers it. Entries this editor cannot show are left out.
 */
export function parseCommunityDemos(data) {
  const out = [];
  for (const d of Array.isArray(data?.demos) ? data.demos : []) {
    const url = hosted(d?.file);
    const page = https(d?.download);
    if (!text(d?.id) || !text(d.title) || !text(d.author) || !(url || page)) continue;
    out.push({
      id: PREFIX + d.id,
      name: d.title,
      author: d.author,
      authorUrl: https(d.author_url),
      description: text(d.description),
      tags: Array.isArray(d.tags) ? d.tags.filter((x) => typeof x === 'string') : [],
      license: text(d.license),
      licenseUrl: https(d.license_url),
      thumbnail: hosted(d.thumbnail),
      file: `${d.id}.rigby`,
      url,
      page,
      date: text(d.date),
    });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

/** Downloads the list. Throws when the website cannot be reached. */
export async function fetchCommunityDemos() {
  return parseCommunityDemos(JSON.parse(new TextDecoder().decode(await fetchBytes(COMMUNITY_DEMOS_URL))));
}
