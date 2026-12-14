// Builds the downloadable logo files (rigby2d.com/brand/) from the R mark and the lockup: an SVG
// and a PNG for every variant, into this folder. The wordmark is outlined from Inter (outline.py),
// so the SVGs look the same without the font installed.
// node branding/logos/build.mjs   (needs Python with fontTools and brotli, and Playwright)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const font = path.join(repo, 'promo/fonts/InterVariable.woff2');
const fontFile = fs.existsSync(font) ? font : process.env.RIGBY_INTER;
const word = JSON.parse(execFileSync('python', ['-I', path.join(here, 'outline.py'), fontFile], { encoding: 'utf8' }));

// The R: the bowl, the leg and the foot (the small triangle), in the mark's 96 x 96 space.
const BOWL = 'M9 5.5H60C73 5.5 85.5 12 85.5 28C85.5 45 76 57 62 58H45V46C45 41 43 37 39 35L18 33L12 31L9 30Z';
const LEG = 'M9 37L69.5 94H9Z';
const FOOT = 'M62 65V94H89Z';

/** The colours of each version: bowl, leg, foot, and the wordmark's "Rigby" and "2D". */
const COLOURS = {
  dark: { bowl: '#F4F4F5', leg: '#B5D3E7', foot: '#7BA7C7', rigby: '#F4F4F5', twoD: '#7BA7C7' },
  light: { bowl: '#141619', leg: '#3F6E91', foot: '#7BA7C7', rigby: '#141619', twoD: '#3F6E91' },
};

/** The R in colour. */
const colourR = (c) => `<path fill="${c.foot}" d="${FOOT}"/><path fill="${c.leg}" d="${LEG}"/><path fill="${c.bowl}" d="${BOWL}"/>`;

/** The R in one colour: drawn like the colour R (the leg overlaps the foot), with a thin gap cut
 *  into the foot along the leg's edge, so the overlap still reads without the colours. */
const monoR = (fill, id) =>
  `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="96" height="96"><rect width="96" height="96" fill="#fff"/><path d="${LEG}" fill="#000" stroke="#000" stroke-width="5" stroke-linejoin="miter"/></mask></defs>` +
  `<path fill="${fill}" d="${FOOT}" mask="url(#${id})"/><path fill="${fill}" d="${LEG}"/><path fill="${fill}" d="${BOWL}"/>`;

const svg = (w, h, title, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${title}">${body}</svg>\n`;

const mark = (body, title) => svg(96, 96, title, body);
const lockup = (c, title) => svg(440, 164, title, `<g transform="translate(32 23)">${colourR(c)}</g><path fill="${c.rigby}" d="${word.Rigby}"/><path fill="${c.twoD}" d="${word['2D']}"/>`);

/** [file, svg, PNG size of the longer side]. */
const FILES = [
  ['rigby2d-r', mark(colourR(COLOURS.dark), 'Rigby2D R logo'), 1024],
  ['rigby2d-r-light', mark(colourR(COLOURS.light), 'Rigby2D R logo'), 1024],
  ['rigby2d-logo', lockup(COLOURS.dark, 'Rigby2D'), 2048],
  ['rigby2d-logo-light', lockup(COLOURS.light, 'Rigby2D'), 2048],
  ['rigby2d-r-white', mark(monoR('#FFFFFF', 'gap'), 'Rigby2D R logo, white'), 1024],
  ['rigby2d-r-black', mark(monoR('#000000', 'gap'), 'Rigby2D R logo, black'), 1024],
];

// "Made with Rigby2D": a badge, a splash screen and a credit line, for projects made with Rigby2D.
// The small text is outlined from Inter too (text.py).
const text = (t, weight, size, tracking) => JSON.parse(execFileSync('python', ['-I', path.join(here, 'text.py'), fontFile, t, String(weight), String(size), String(tracking)], { encoding: 'utf8' }));
const WORD_CAP = 94 - 43.07;
/** The R with its top left at (x, y), h high. */
const placeR = (body, x, y, h) => { const k = h / 88.5; return `<g transform="translate(${x - 9 * k} ${y - 5.5 * k}) scale(${k})">${body}</g>`; };
/** The wordmark with its origin at x and its baseline at y, capH as its cap height. */
const placeWord = (c, x, y, capH) => { const k = capH / WORD_CAP; return `<g transform="translate(${x - 150 * k} ${y - 94 * k}) scale(${k})"><path fill="${c.rigby}" d="${word.Rigby}"/><path fill="${c.twoD}" d="${word['2D']}"/></g>`; };
const placeText = (t, fill, x, y) => `<path fill="${fill}" transform="translate(${x} ${y})" d="${t.d}"/>`;

/** Colours of the made-with files: tile, tile edge, small text, credit text, R and wordmark. */
const MADE = {
  dark: { tile: '#0A0A0B', edge: 'rgba(244,244,245,0.14)', eyebrow: '#7BA7C7', text: '#F4F4F5', r: colourR(COLOURS.dark), word: COLOURS.dark },
  light: { tile: '#F4F4F5', edge: 'rgba(20,22,25,0.12)', eyebrow: '#3F6E91', text: '#141619', r: colourR(COLOURS.light), word: COLOURS.light },
  white: { tile: 'none', edge: '#FFFFFF', eyebrow: '#FFFFFF', text: '#FFFFFF', r: monoR('#FFFFFF', 'gap'), word: { rigby: '#FFFFFF', twoD: '#FFFFFF' } },
  black: { tile: 'none', edge: '#000000', eyebrow: '#000000', text: '#000000', r: monoR('#000000', 'gap'), word: { rigby: '#000000', twoD: '#000000' } },
};

/** A rounded rectangle as path data. */
const roundRect = (x, y, w, h, r) => `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
const BADGE_EYEBROW = text('MADE WITH', 600, 11, 0.2);
/** The badge: the R beside "MADE WITH" over the wordmark, on its own tile. */
const badge = (m) => {
  const rH = 40, wordCap = 18.2, gap = 7.5;
  const top = 14 + (rH - (BADGE_EYEBROW.cap + gap + wordCap)) / 2;
  const tx = 18 + (rH * 80) / 88.5 + 14;
  const wordW = (277 * wordCap) / WORD_CAP;
  const w = tx + Math.max(BADGE_EYEBROW.width, wordW) + 22, h = 68;
  return svg(w, h, 'Made with Rigby2D',
    // The edge is a 1-unit ring drawn as a fill, so the crop to the drawing's bounds keeps all of it.
    `<path fill-rule="evenodd" fill="${m.edge}" d="${roundRect(0, 0, w, h, 16)}${roundRect(1, 1, w - 2, h - 2, 15)}"/>` +
    (m.tile === 'none' ? '' : `<path fill="${m.tile}" d="${roundRect(1, 1, w - 2, h - 2, 15)}"/>`) +
    placeR(m.r, 18, 14, rH) + placeText(BADGE_EYEBROW, m.eyebrow, tx, top + BADGE_EYEBROW.cap) + placeWord(m.word, tx, top + BADGE_EYEBROW.cap + gap + wordCap, wordCap));
};

const SPLASH_EYEBROW = text('MADE WITH', 600, 44, 0.28);
/** The splash: "MADE WITH" over the full logo, centred; with a background for a 1920 x 1080 screen. */
const splash = (m, background) => {
  const W = 1920, H = 1080, lockH = 212, gap = 66, k = lockH / 88.5, lockW = 383.12 * k;
  const top = (H - (SPLASH_EYEBROW.cap + gap + lockH)) / 2;
  const lx = (W - lockW) / 2, ly = top + SPLASH_EYEBROW.cap + gap;
  const logo = `<g transform="translate(${lx - 41 * k} ${ly - 28.5 * k}) scale(${k})"><g transform="translate(32 23)">${m.r}</g><path fill="${m.word.rigby}" d="${word.Rigby}"/><path fill="${m.word.twoD}" d="${word['2D']}"/></g>`;
  return svg(W, H, 'Made with Rigby2D', (background ? `<rect width="${W}" height="${H}" fill="${m.tile}"/>` : '') + placeText(SPLASH_EYEBROW, m.eyebrow, (W - SPLASH_EYEBROW.width) / 2, top + SPLASH_EYEBROW.cap) + logo);
};

const CREDIT_TEXT = text('Made with', 450, 17, 0);
/** The credit line: "Made with", the R and the wordmark on one baseline. */
const credit = (m) => {
  const base = 20, cap = 12.9, rH = 22, rx = CREDIT_TEXT.width + 12;
  const wx = rx + (rH * 80) / 88.5 + 9;
  return svg(wx + (277 * cap) / WORD_CAP + 4, 30, 'Made with Rigby2D', placeText(CREDIT_TEXT, m.text, 0, base) + placeR(m.r, rx, base - cap / 2 - rH / 2, rH) + placeWord(m.word, wx, base, cap));
};

for (const v of ['dark', 'light', 'white', 'black']) {
  const suffix = v === 'dark' ? '' : `-${v}`;
  FILES.push([`made-with-rigby2d-badge${suffix}`, badge(MADE[v]), 1200]);
  FILES.push([`made-with-rigby2d-credit${suffix}`, credit(MADE[v]), 1200]);
}
FILES.push(['made-with-rigby2d-splash', splash(MADE.dark, true), 1920]);
FILES.push(['made-with-rigby2d-splash-light', splash(MADE.light, true), 1920]);
FILES.push(['made-with-rigby2d-stacked', splash(MADE.dark, false), 1920]);
FILES.push(['made-with-rigby2d-stacked-light', splash(MADE.light, false), 1920]);

// Every file is cropped to the logo itself: the viewBox is the drawing's exact bounds (no padding),
// and the PNG is that box on a transparent background.
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, source, long] of FILES) {
  await page.setContent(`<html><body style="margin:0">${source}</body></html>`);
  const b = await page.evaluate(() => {
    const r = document.querySelector('svg').getBBox();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const r2 = (v) => Math.round(v * 100) / 100;
  const [x, y, w, h] = [r2(b.x), r2(b.y), r2(b.w), r2(b.h)];
  const k = long / Math.max(w, h);
  const [pw, ph] = [Math.round(w * k), Math.round(h * k)];
  const cropped = source.replace(/width="[\d.]+" height="[\d.]+" viewBox="[^"]+"/, `width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}"`);
  fs.writeFileSync(path.join(here, `${name}.svg`), cropped);
  await page.setViewportSize({ width: pw, height: ph });
  await page.setContent(`<html><body style="margin:0;background:transparent">${cropped.replace(`width="${w}" height="${h}"`, `width="${pw}" height="${ph}"`)}</body></html>`);
  await page.screenshot({ path: path.join(here, `${name}.png`), omitBackground: true, clip: { x: 0, y: 0, width: pw, height: ph } });
  console.log(`${name}.svg (${w} x ${h}), ${name}.png (${pw} x ${ph})`);
}
await browser.close();
