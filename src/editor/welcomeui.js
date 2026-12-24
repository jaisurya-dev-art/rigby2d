// SPDX-License-Identifier: MIT OR Apache-2.0
// The welcome screen after the splash (Help ▸ Welcome screen). The side starts a project and links to
// help; the main part has the recent work first, then examples and news. Someone new gets the first
// lesson in place of an empty recent list. "Show at startup" is a preference (General).

import { isCommunityId } from './communitydemos.js';
import { DEMOS } from './demos.js';
import { openDemoPicker } from './demoui.js';
import { LINKS, VERSION } from './helpui.js';
import { language, statusMessage, t } from './i18n.js';
import { isDesktop, openExternal, saveDownload } from './platform.js';
import { ago, recentProjects, splitPath } from './recent.js';
import { newScene } from './sceneui.js';
import { engineIcon, icon } from './icons.js';
import { COMMUNITY_URL, DEVLOG_URL, cachedNews, fetchNews, isNew, markSeen } from './news.js';
import { h } from './widgets.js';
import { button, checkbox, closeButton, dialog } from './ui.js';
import { brandMark } from './brandmark.js';

/** Game starters, made by the website build (site/vite.config.js) from runtimes/phaser/starter. */
export const STARTERS = [
  {
    id: 'phaser',
    file: 'rigby2d-phaser-starter.zip',
    url: 'https://rigby2d.com/starters/rigby2d-phaser-starter.zip',
    name: 'Phaser game starter',
    description: 'A small Phaser game with NILA: move her with the arrow keys, wave with Space, switch moods with crossfades. Unzip and follow its README.',
  },
];

/** Recent projects listed before "Show all". */
const RECENT_SHOWN = 6;

export function openWelcome(app, { tutorials, whatsNew, onClose } = {}) {
  const { el, close } = dialog({ title: t('Welcome to Rigby2D'), className: 'welcome', backdropClass: 'welcome-backdrop', bare: true, onClose });
  const run = (fn) => async () => {
    close();
    await fn();
  };

  /** A row of the side: an icon, a label and, for a few, a short detail. */
  const action = (glyph, label, fn, { detail = null, title = null, external = false } = {}) =>
    h('button', { class: 'welcome-action', title, onclick: external ? fn : run(fn) }, typeof glyph === 'string' ? icon(glyph, 17) : glyph, h('span', null, label), detail ? h('small', null, detail) : null);
  /** A titled part of the main area, with an optional link beside the title. */
  const section = (title, link, ...content) => h('section', { class: 'welcome-section' }, h('div', { class: 'welcome-section-head' }, h('h3', null, title), link), ...content);

  // Recent work: the newest few, the rest behind "Show all".
  const recent = recentProjects();
  const lessons = tutorials?.progress();
  const recentRow = (entry) => {
    const demo = entry.kind === 'demo';
    const { name, folder } = demo ? { name: entry.name ?? entry.id, folder: isCommunityId(entry.id) ? t('Community') : t('Demo') } : splitPath(entry.path);
    const thumbnail = demo && DEMOS.find((d) => d.id === entry.id)?.thumbnail;
    return h(
      'button',
      { class: 'welcome-recent', title: entry.path ?? name, onclick: run(() => app.openRecent(entry)) },
      h('span', { class: 'welcome-recent-icon' }, thumbnail ? h('img', { src: thumbnail, alt: '' }) : icon(demo ? 'layers' : 'file-text', 17)),
      h('span', { class: 'welcome-recent-text' }, h('b', null, name), h('small', null, `${ago(entry.time)} · ${folder}`)),
    );
  };
  const recentGrid = h('div', { class: 'welcome-recents' }, recent.slice(0, RECENT_SHOWN).map(recentRow));
  const showAll = h('button', { class: 'link', onclick: () => (recentGrid.replaceChildren(...recent.map(recentRow)), showAll.remove(), recentGrid.children[RECENT_SHOWN].focus()) }, t('Show all'));
  const newcomer = !recent.length && lessons && !lessons.done;
  const first = newcomer
    ? h(
        'section',
        { class: 'welcome-lesson' },
        h('span', { class: 'welcome-lesson-mark' }, icon('graduation-cap', 26)),
        h('div', null, h('h3', null, t('New to Rigby2D?')), h('p', null, t('The first lesson shows you around in four minutes. The next ones take you from a drawing to a moving character.'))),
        h('div', { class: 'welcome-lesson-buttons' }, button(t('Start the first lesson'), { kind: 'primary', onclick: run(() => tutorials.tour()) }), button(t('All lessons'), { kind: 'ghost', onclick: run(() => tutorials.open()) })),
      )
    : section(t('Recent'), recent.length > RECENT_SHOWN ? showAll : null, recent.length ? recentGrid : h('p', { class: 'weak' }, t('Projects you open or save appear here.')));

  /** An example: a thumbnail, or an art tile with an engine's logo. */
  const card = ({ img, engine, tag, title, text, fn }) =>
    h(
      'button',
      { class: 'welcome-card', title: text, onclick: run(fn) },
      img
        ? h('img', { src: img, alt: '', loading: 'lazy', onerror: (e) => (e.target.style.visibility = 'hidden') })
        : h('div', { class: 'welcome-card-art' }, engineIcon(engine, 40)),
      h('b', null, title),
      h('small', null, tag),
    );

  const examples = [
    ...DEMOS.slice(0, 4 - STARTERS.length).map((d) => card({ img: d.thumbnail, tag: t('Demo'), title: d.name, text: t(d.description), fn: () => app.openDemo(d.id) })),
    ...STARTERS.map((s) =>
      card({
        engine: s.id,
        tag: t('Game starter'),
        title: t(s.name),
        text: t(s.description),
        fn: async () => {
          const saved = await saveDownload(s.url, s.file).catch((e) => app.setStatus(statusMessage('Could not download {file}: {error}', { file: s.file, error: e.message })));
          if (saved) app.setStatus(statusMessage('Saved {file}', { file: saved }));
        },
      }),
    ),
  ];

  // What's new: the newest devlog posts, from the last copy at once, then fresh from the website.
  const news = h('div', { class: 'welcome-news-list' });
  const newsRow = section(t('News'), h('button', { class: 'link', onclick: () => openExternal(DEVLOG_URL) }, t('Devlog')), news);
  newsRow.hidden = true;
  const drawNews = (latest) => {
    // Posts written for one language show only to people using the editor in it.
    const items = (latest?.items ?? []).filter((i) => !i.lang || i.lang === language()).slice(0, 3);
    newsRow.hidden = !items.length;
    if (!items.length) return;
    news.replaceChildren(
      ...items.map((item) =>
        h(
          'button',
          { class: 'welcome-post', title: item.title, onclick: () => openExternal(item.url) },
          item.image ? h('img', { src: item.image, alt: '', onerror: (e) => e.target.remove() }) : null,
          h('span', { class: 'welcome-post-text' }, h('b', null, item.title), h('small', null, item.date, isNew(item) ? h('span', { class: 'welcome-new' }, t('New')) : null)),
        ),
      ),
    );
  };
  drawNews(cachedNews());
  fetchNews().then((latest) => {
    drawNews(latest);
    markSeen(latest?.updated);
  });

  const show = checkbox(t('Show this at startup'), app.prefs.get('general.welcome'), (on) => app.prefs.set('general.welcome', on));

  const version = VERSION ? `${t('Version')} ${VERSION}` : t('Development build');
  const progress = lessons?.done ? `${lessons.done}/${lessons.total}` : null;

  el.append(
    h(
      'aside',
      { class: 'welcome-side' },
      h('div', { class: 'welcome-brand' }, brandMark(34), h('div', null, h('b', null, 'Rigby2D'), h('small', null, version))),
      h(
        'nav',
        { 'aria-label': t('Start') },
        action('gamepad-2', t('New game project'), () => app.newDocument('game'), { title: t('An empty project for a game character: bones, meshes, skins and animations for the runtimes.') }),
        action('clapperboard', t('New film project'), () => app.newDocument('film'), { title: t('An empty film project: 4K output, a camera, audio and lip-sync, rendered to video.') }),
        action('users', t('New scene'), () => newScene(app), { title: t('Several characters on one stage, with clips, parallax and a camera.') }),
        action('folder-open', t('Open…'), () => app.openDialog(), { title: t('A .rigby work file, or a skeleton .json / .skel') }),
      ),
      h(
        'nav',
        { 'aria-label': t('Learn') },
        h('h4', null, t('Learn')),
        tutorials ? action('graduation-cap', t('Tutorials'), () => tutorials.open(), { title: t('Lessons from drawing to moving character'), detail: progress }) : null,
        action('play', t('Videos on YouTube'), () => openExternal(LINKS.videos), { external: true, title: t('The beginner series, one episode at a time') }),
        action('book-open', t('Documentation'), () => openExternal(LINKS.docs), { external: true, title: 'rigby2d.com/docs' }),
        whatsNew ? action('sparkles', t("What's new"), () => whatsNew(), { title: version }) : action('sparkles', t("What's new"), () => openExternal(LINKS.releaseNotes), { external: true, title: version }),
      ),
      h(
        'nav',
        { class: 'welcome-links', 'aria-label': t('Community') },
        h('h4', null, t('Community')),
        action(engineIcon('discord', 17), t('Join our Discord'), () => openExternal(COMMUNITY_URL), { external: true, title: t('Show your work, get help, and hear about every release first.') }),
        action('star', t('Star on GitHub'), () => openExternal(LINKS.repo), { external: true, title: t('Help other animators find Rigby2D') }),
      ),
    ),
    h(
      'main',
      { class: 'welcome-main' },
      h('header', { class: 'welcome-head' }, h('h2', null, t('Welcome to Rigby2D')), closeButton(close)),
      h('div', { class: 'welcome-body' }, first, section(t('Examples'), h('button', { class: 'link', onclick: run(() => openDemoPicker(app)) }, t('All demos')), h('div', { class: 'welcome-cards' }, examples)), newsRow),
      h('footer', { class: 'welcome-foot' }, show, isDesktop ? null : h('small', { class: 'weak' }, t('Tip: the desktop app adds backups, detachable panels and auto-update.'))),
    ),
  );
  (newcomer ? el.querySelector('.welcome-lesson button') : (el.querySelector('.welcome-recent') ?? el.querySelector('.welcome-action')))?.focus();
  return close;
}
