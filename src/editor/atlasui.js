// SPDX-License-Identifier: MIT OR Apache-2.0
// File ▸ Export ▸ Atlas options: how the skeleton exports (JSON, binary .skel, scenes) pack their
// texture atlas, with the settings texture packers have (pages, packing, regions, padding, output,
// runtime). Saved with the project (doc.atlasPacking), so every export and `rigby export` use them.
// The settings can also be saved to and loaded from a JSON file, to share them between projects.

import { PACK_CHOICES, PACK_DEFAULTS, PACK_SIZES, isDefaultPacking, readPackOptions } from '../core/atlas.js';
import { estimateAtlas, imageHulls } from './atlaspack.js';
import { usedImages } from './io.js';
import * as platform from './platform.js';
import { h, select } from './widgets.js';
import { button, checkbox, dialog, fieldRow, fields, hint, section } from './ui.js';
import { statusMessage, t, tn } from './i18n.js';

const SCALES = [1, 0.75, 0.5, 0.25];
const pct = (v) => `${Math.round(v * 100)}%`;
const LABELS = {
  packing: { rectangles: tn('Rectangles'), polygons: tn('Polygons (mesh outlines)') },
  effort: { fast: tn('Fast'), normal: tn('Normal'), best: tn('Best (slow)') },
  resample: { auto: tn('Auto (nearest for pixel art)'), smooth: tn('Smooth'), nearest: tn('Nearest'), bilinear: tn('Bilinear'), bicubic: tn('Bicubic'), lanczos3: tn('Lanczos 3') },
  outputFormat: { png: 'PNG', jpg: tn('JPG (no transparency)') },
  repeat: { none: tn('None'), x: 'X', y: 'Y', xy: tn('X and Y') },
  legacy: { auto: tn('Auto (for JSON 3.8)'), on: tn('Always'), off: tn('Never') },
};
const label = (key, v) => (LABELS[key]?.[v] ? t(LABELS[key][v]) : v === 'auto' ? t('Auto (project setting)') : v);

/** Opens the atlas options dialog. */
export function openAtlasOptions(app) {
  const doc = app.doc;
  const choice = readPackOptions(doc.atlasPacking);
  const hulls = imageHulls(doc);
  const sizes = usedImages(doc)
    .map((name) => ({ name, canvas: app.images.get(name) }))
    .filter((i) => i.canvas)
    .map(({ name, canvas }) => ({ name, width: canvas.width, height: canvas.height, hull: hulls.get(name) ?? null }));

  const { body, close, setFooter } = dialog({
    title: t('Atlas options'),
    subtitle: t('How JSON, binary .skel and scene exports pack their images. Saved with the project.'),
    className: 'atlas-dialog',
  });

  const set = (key) => (v) => {
    choice[key] = v;
    draw();
  };
  const check = (key, text, title) => checkbox(text, choice[key], set(key), { title });
  const pick = (key) => select(PACK_CHOICES[key].map((v) => [v, label(key, v)]), choice[key], set(key));
  const size = (key) => select(PACK_SIZES.map((s) => [s, `${s} px`]), choice[key], set(key));
  const number = (key, min, max) =>
    h('input', {
      type: 'number',
      class: 'frame-input',
      min,
      max,
      value: choice[key],
      onkeydown: (e) => e.stopPropagation(),
      onchange: (e) => set(key)(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0)))),
    });
  const unit = (text) => h('span', { class: 'ui-field-label' }, text);
  const checks = (...items) => h('div', { class: 'checks' }, ...items.filter(Boolean));

  function draw() {
    const scales = SCALES.includes(choice.scale) ? SCALES : [...SCALES, choice.scale];
    const pages = section(t('Pages'), [
      fields(
        ...fieldRow(t('Max width'), size('maxWidth')),
        ...fieldRow(t('Max height'), size('maxHeight')),
        ...fieldRow(t('Min width'), size('minWidth')),
        ...fieldRow(t('Min height'), size('minHeight')),
      ),
      checks(
        check('pot', t('Power-of-two page sizes (for engines and GPUs that need them)')),
        check('multipleOf4', t('Sides divisible by 4 (for compressed textures)')),
        check('square', t('Square pages')),
      ),
    ], { id: 'atlas-pages' });
    const packing = section(t('Packing'), [
      fields(...fieldRow(t('Packing'), pick('packing')), ...fieldRow(t('Effort'), pick('effort'))),
      checks(
        check('rotation', t('Rotation: images may be turned 90° to fit'), t('Every Rigby2D runtime reads turned images')),
        check('alias', t('Store identical images once')),
      ),
      choice.packing === 'polygons'
        ? hint(t('Images only meshes draw are packed by their mesh outline. The rest pack as rectangles.'))
        : null,
    ], { id: 'atlas-packing' });
    const regions = section(t('Regions'), [
      checks(
        check('stripX', t('Strip empty columns (left and right)'), t('Packs only the visible part of each image, and the runtimes place it back where it was')),
        check('stripY', t('Strip empty rows (top and bottom)')),
      ),
      fields(...fieldRow(t('Alpha threshold'), number('alphaThreshold', 0, 254), unit(t('of 255, counted as empty when stripping')))),
    ], { id: 'atlas-regions', open: false });
    const padding = section(t('Padding'), [
      fields(...fieldRow(t('Padding X'), number('paddingX', 0, 32), unit('px')), ...fieldRow(t('Padding Y'), number('paddingY', 0, 32), unit('px'))),
      checks(
        check('edgePadding', t('Edge padding (also at the page edges)')),
        check('duplicatePadding', t('Duplicate padding (repeat edge pixels into the padding)'), t('Stops seams where filtering reads past an image edge')),
        check('bleed', t('Bleed (transparent pixels take their neighbours’ colour)'), t('Stops dark fringes with linear filtering. Not used with premultiplied alpha')),
      ),
    ], { id: 'atlas-padding', open: false });
    const output = section(t('Output'), [
      fields(
        ...fieldRow(t('Image scale'), select(scales.map((v) => [v, pct(v)]), choice.scale, set('scale'))),
        ...fieldRow(t('Resample'), pick('resample')),
        ...fieldRow(t('Format'), pick('outputFormat')),
        ...(choice.outputFormat === 'jpg' ? fieldRow(t('JPG quality'), number('jpegQuality', 1, 100)) : []),
        ...fieldRow(t('Pixel format'), pick('pixelFormat')),
      ),
      h('div', { class: 'ui-field-label' }, t('Also export at')),
      checks(
        ...[0.75, 0.5, 0.25]
          .filter((v) => v < choice.scale)
          .map((v) =>
            checkbox(`${pct(v)} (@${v}x)`, choice.extraScales.includes(v), (on) => {
              choice.extraScales = on ? [...choice.extraScales, v].sort((a, b) => b - a) : choice.extraScales.filter((x) => x !== v);
              draw();
            }),
          ),
      ),
      checks(
        check('autoScale', t('Auto scale: shrink the images until they fit one page')),
        check('pma', t('Premultiplied alpha'), t('Writes premultiplied pages and marks them pma: true. Turn on only when your engine expects it')),
        check('debug', t('Debug: outline every region in the pages')),
      ),
    ], { id: 'atlas-output', open: false });
    const runtime = section(t('Runtime'), [
      fields(
        ...fieldRow(t('Filter min'), pick('filterMin')),
        ...fieldRow(t('Filter mag'), pick('filterMag')),
        ...fieldRow(t('Repeat'), pick('repeat')),
        ...fieldRow(t('Atlas extension'), select(PACK_CHOICES.atlasExtension.map((v) => [v, `.${v}`]), choice.atlasExtension, set('atlasExtension'))),
        ...fieldRow(t('Old atlas format'), pick('legacy')),
      ),
    ], { id: 'atlas-runtime', open: false });

    // Polygon packing takes longer, so its estimate uses the fast effort.
    const est = estimateAtlas(sizes, choice.packing === 'polygons' ? { ...choice, effort: 'fast' } : choice);
    const px = (w, hh) => `${w}×${hh} px`;
    const upTo = choice.stripX || choice.stripY || choice.alias || choice.autoScale;
    const result = est.error
      ? hint(t('An image is bigger than one page: raise the max page size or lower the scale.'), { tone: 'danger' })
      : !est.pages
        ? hint(t('This project uses no images yet.'))
        : hint(
            est.pages === 1
              ? upTo
                ? t('One page of at most {size}.', { size: px(est.width, est.height) })
                : t('One page of {size}.', { size: px(est.width, est.height) })
              : upTo
                ? t('Up to {count} pages, the first at most {size}.', { count: est.pages, size: px(est.width, est.height) })
                : t('{count} pages, the first {size}.', { count: est.pages, size: px(est.width, est.height) }),
            { tone: est.pages > 1 ? 'warning' : 'muted' },
          );
    const notes = [
      choice.scale !== 1 || choice.extraScales.length ? hint(t('Attachments keep their size in the game: only the textures get smaller.')) : null,
      choice.outputFormat === 'jpg' ? hint(t('JPG pages have no transparency: use them for opaque art, or with a separate alpha.'), { tone: 'warning' }) : null,
    ];
    body.replaceChildren(...[pages, packing, regions, padding, output, runtime, ...notes, result].filter(Boolean));
    setFooter([
      button(t('Save settings…'), { kind: 'ghost', onclick: () => exportSettings().catch(fail) }),
      button(t('Load settings…'), { kind: 'ghost', onclick: () => importSettings().catch(fail) }),
      button(t('Defaults'), { kind: 'ghost', disabled: isDefaultPacking(choice), onclick: () => (Object.assign(choice, readPackOptions(PACK_DEFAULTS)), draw()) }),
      button(t('Cancel'), { onclick: () => close() }),
      button(t('Save'), { kind: 'primary', disabled: !!est.error, onclick: save }),
    ]);
  }

  const fail = (e) => app.setStatus(statusMessage('Atlas settings: {error}', { error: String(e?.message ?? e) }));

  /** Writes the settings to a JSON file, to load into other projects. */
  async function exportSettings() {
    const target = await platform.pickSaveTarget('atlas-settings.json', t('Atlas settings'), 'json', { single: true });
    if (!target) return;
    await target.fs.writeText(target.path, JSON.stringify(readPackOptions(choice), null, 2));
    await target.fs.finish();
    app.setStatus(statusMessage('Atlas settings saved to {path}', { path: target.path }));
  }

  /** Reads settings from a JSON file (anything it leaves out keeps its default). */
  async function importSettings() {
    const [file] = await platform.pickImportFiles(t('Atlas settings'), ['json'], false);
    if (!file) return;
    Object.assign(choice, readPackOptions(JSON.parse(new TextDecoder().decode(file.bytes))));
    draw();
  }

  function save() {
    if (JSON.stringify(readPackOptions(choice)) !== JSON.stringify(readPackOptions(doc.atlasPacking))) {
      doc.atlasPacking = readPackOptions(choice);
      app.changed();
      app.setStatus(statusMessage('Atlas options saved: the next export uses them'));
    }
    close();
  }

  draw();
}
