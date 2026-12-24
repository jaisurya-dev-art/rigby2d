// SPDX-License-Identifier: MIT OR Apache-2.0
// File > Open demo: demo projects as cards with a thumbnail; choosing one opens it. One tab has
// Rigby2D's own demos, the other the ones the community shares on the website (communitydemos.js).

import { COMMUNITY_DEMOS_PAGE, fetchCommunityDemos } from './communitydemos.js';
import { DEMOS, DEMOS_REMOTE, DEMO_LICENSE_URL } from './demos.js';
import { openExternal } from './platform.js';
import { h } from './widgets.js';
import { button, dialog, segmented } from './ui.js';
import { t } from './i18n.js';

/** The tab shown last, and the community's demos once downloaded (both kept for the session). */
let tab = 'rigby';
let community = null;

const thumbnail = (src) => h('img', { src: src ?? '', alt: '', width: 480, height: 360, loading: 'lazy', onerror: (e) => (e.target.style.visibility = 'hidden') });

export function openDemoPicker(app) {
  const { el, body, close } = dialog({
    title: t('Open demo'),
    subtitle: t('Demo projects to explore and learn from. Opening one keeps your project file untouched, and Save keeps a copy of the demo.') + (DEMOS_REMOTE ? ' ' + t('Demos download from the Rigby2D website when you open them.') : ''),
    className: 'modal-wide demo-picker',
    footer: [button(t('Cancel'), { onclick: () => close() })],
  });
  let error = null;
  const show = (next) => {
    tab = next;
    if (tab === 'community' && !community) load();
    draw();
  };
  const draw = () => {
    body.replaceChildren(
      segmented([['rigby', t('Rigby2D demos')], ['community', t('Community')]], tab, show),
      ...(tab === 'community' ? communityTab() : rigbyTab()),
    );
  };
  const load = async () => {
    error = null;
    try {
      community = await fetchCommunityDemos();
    } catch (e) {
      error = e;
    }
    // The window may be closed, or on the other tab, by the time it arrives.
    if (el.isConnected && tab === 'community') draw();
  };

  const rigbyTab = () => [
    // The demos are Rigby2D demo content, not open source like the editor: say so where they are picked.
    h(
      'div',
      { class: 'demo-license', role: 'note' },
      h('span', { class: 'demo-license-mark', 'aria-hidden': 'true' }, '©'),
      h('p', null, h('b', null, t('Demo content © Rigby2D. ')), t('Free to open, study and modify to learn Rigby2D, and to show in tutorials with credit. Not for use in your own games, apps or films, or for AI training.')),
      button(t('Demo license'), { kind: 'ghost', size: 'sm', icon: 'external-link', onclick: () => openExternal(DEMO_LICENSE_URL) }),
    ),
    h(
      'div',
      { class: 'demo-grid' },
      DEMOS.map((d) =>
        h(
          'button',
          { class: 'demo-card', 'data-demo': d.id, onclick: () => (close(), app.openDemo(d.id)) },
          thumbnail(d.thumbnail),
          h('strong', null, d.name),
          h('span', { class: 'small weak' }, t(d.description)),
        ),
      ),
    ),
  ];

  const communityTab = () => [
    h(
      'div',
      { class: 'demo-community' },
      h('p', { class: 'small weak' }, t('Rigs people made in Rigby2D and share for others to learn from. Each has the license its author chose: credit them when you use it.')),
      button(t('Share yours'), { kind: 'ghost', size: 'sm', icon: 'external-link', onclick: () => openExternal(COMMUNITY_DEMOS_PAGE) }),
    ),
    error
      ? h('div', { class: 'demo-message', role: 'alert' }, h('p', null, t('Could not load the community demos. Check the internet connection.')), button(t('Try again'), { onclick: () => (load(), draw()) }))
      : !community
        ? h('div', { class: 'demo-message', role: 'status' }, h('p', { class: 'weak' }, t('Loading…')))
        : h('div', { class: 'demo-grid' }, community.map(communityCard)),
  ];

  /** The author and the license are links of their own, so they sit beside the button, not in it. */
  const communityCard = (d) =>
    h(
      'div',
      { class: 'demo-card demo-card-community', 'data-demo': d.id },
      h(
        'button',
        { class: 'demo-card-open', onclick: () => (d.url ? (close(), app.openCommunityDemo(d)) : openExternal(d.page)) },
        thumbnail(d.thumbnail),
        h('strong', null, d.name),
        h('span', { class: 'small weak' }, d.description),
        d.tags.length ? h('span', { class: 'demo-tags' }, d.tags.map((x) => h('i', null, x))) : null,
      ),
      h(
        'div',
        { class: 'demo-credit small' },
        d.authorUrl ? link(t('by {author}', { author: d.author }), d.authorUrl) : h('span', null, t('by {author}', { author: d.author })),
        d.licenseUrl ? link(d.license, d.licenseUrl) : h('span', null, d.license),
      ),
    );
  const link = (label, url) => h('button', { class: 'link', title: url, onclick: () => openExternal(url) }, label);

  show(tab);
}
