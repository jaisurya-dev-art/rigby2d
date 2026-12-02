// SPDX-License-Identifier: MIT OR Apache-2.0
// File ▸ Export ▸ Atlas options: how the skeleton exports (JSON, binary .skel, scenes) pack their
// texture atlas. Saved with the project (doc.atlasPacking), so every export and `rigby export` use them.

import { PACK_DEFAULTS, PACK_SIZES, isDefaultPacking, readPackOptions } from '../core/atlas.js';
import { usedImages } from './io.js';
import { estimateAtlas } from './atlaspack.js';
import { h, select } from './widgets.js';
import { button, checkbox, dialog, fieldRow, fields, hint } from './ui.js';
import { statusMessage, t } from './i18n.js';

const SCALES = [
  [1, '100%'],
  [0.75, '75%'],
  [0.5, '50%'],
  [0.25, '25%'],
];

/** Opens the atlas options dialog. */
export function openAtlasOptions(app) {
  const doc = app.doc;
  const choice = readPackOptions(doc.atlasPacking);
  const sizes = usedImages(doc)
    .map((name) => ({ name, canvas: app.images.get(name) }))
    .filter((i) => i.canvas)
    .map(({ name, canvas }) => ({ name, width: canvas.width, height: canvas.height }));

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

  function draw() {
    const padding = h('input', {
      type: 'number',
      class: 'frame-input',
      min: 0,
      max: 32,
      value: choice.padding,
      onkeydown: (e) => e.stopPropagation(),
      onchange: (e) => set('padding')(Math.max(0, Math.min(32, Math.round(Number(e.target.value) || 0)))),
    });
    const scales = SCALES.some(([v]) => v === choice.scale) ? SCALES : [...SCALES, [choice.scale, `${Math.round(choice.scale * 100)}%`]];
    const main = fields(
      ...fieldRow(t('Max page size'), select(PACK_SIZES.map((s) => [s, `${s} px`]), choice.maxSize, set('maxSize'))),
      ...fieldRow(t('Image scale'), select(scales, choice.scale, set('scale'))),
      ...fieldRow(t('Padding'), padding, h('span', { class: 'ui-field-label' }, 'px')),
    );
    const checks = h(
      'div',
      { class: 'checks' },
      check('trim', t('Trim empty space around each image'), t('Packs only the visible part of each image, and the runtimes place it back where it was')),
      check('pot', t('Power-of-two page sizes (for engines and GPUs that need them)')),
      check('square', t('Square pages')),
      check('pma', t('Premultiplied alpha'), t('Writes premultiplied pages and marks them pma: true. Turn on only when your engine expects it')),
    );
    const est = estimateAtlas(sizes, choice);
    const px = (w, hh) => `${w}×${hh} px`;
    const result = est.error
      ? hint(t('An image is bigger than one page: raise the max page size or lower the scale.'), { tone: 'danger' })
      : !est.pages
        ? hint(t('This project uses no images yet.'))
        : hint(
            est.pages === 1
              ? choice.trim
                ? t('One page of at most {size}.', { size: px(est.width, est.height) })
                : t('One page of {size}.', { size: px(est.width, est.height) })
              : choice.trim
                ? t('Up to {count} pages, the first at most {size}.', { count: est.pages, size: px(est.width, est.height) })
                : t('{count} pages, the first {size}.', { count: est.pages, size: px(est.width, est.height) }),
            { tone: est.pages > 1 ? 'warning' : 'muted' },
          );
    const scaleNote = choice.scale !== 1 ? hint(t('Attachments keep their size in the game: only the textures get smaller.')) : null;
    body.replaceChildren(...[main, checks, scaleNote, result].filter(Boolean));
    setFooter([
      button(t('Defaults'), { kind: 'ghost', disabled: isDefaultPacking(choice), onclick: () => (Object.assign(choice, PACK_DEFAULTS), draw()) }),
      button(t('Cancel'), { onclick: () => close() }),
      button(t('Save'), { kind: 'primary', disabled: !!est.error, onclick: save }),
    ]);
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
