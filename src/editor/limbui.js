// SPDX-License-Identifier: MIT OR Apache-2.0
// The bone inspector's limb depth section (limbdepth.js): give an arm or a leg depth, preview and
// key its swing toward or away from the camera, and tune it.

import { Mode } from './app.js';
import * as edit from './edit.js';
import { joinStatus, statusMessage, t } from './i18n.js';
import { ROLES, buildLimb, limbOf, planLimb, removeLimb } from './limbdepth.js';
import { button, checkbox, hint, section } from './ui.js';
import { dragValue, h, select } from './widgets.js';

const ROLE_LABELS = { upper: 'Upper limb', lower: 'Lower limb', end: 'Hand or foot', joint: 'Elbow or knee', cuff: 'Cuff', wrist: 'Wrist or ankle', none: 'Not part of it' };

/** Rebuilds `limb` with `changes`, keeping its control bone (and any keys on it). */
function rebuild(app, limb, changes) {
  try {
    buildLimb(app.doc, { ...limb, ...changes });
  } catch (e) {
    app.setStatus(joinStatus(statusMessage('Could not rebuild the limb depth'), ': ', e.message));
  }
  app.changed();
}

const row = (label, ...content) => [h('label', null, label), h('div', { class: 'cell' }, ...content)];

/** The limb depth section for bone `b`, or null when the bone starts no limb. */
export function limbUi(app, b) {
  const doc = app.doc;
  const setup = app.mode === Mode.Setup;
  const limb = limbOf(doc, b);
  if (!limb) {
    const plan = planLimb(doc, b);
    if (!plan) return null;
    return section(
      t('Limb depth'),
      [
        hint(t('Lets this {kind} swing toward or away from the camera: it foreshortens, the {end} grows, and parts swap in front and behind.', { kind: t(plan.kind === 'leg' ? 'leg' : 'arm'), end: t(plan.kind === 'leg' ? 'foot' : 'hand') })),
        h(
          'div',
          { class: 'buttons' },
          button(t('Add depth'), {
            icon: 'layers',
            disabled: !setup,
            title: setup ? undefined : t('In Setup mode'),
            onclick: () => {
              const built = buildLimb(doc, plan);
              app.setStatus(statusMessage('{bone} has depth: drag its control ({control}) along the limb to swing the lower part, across it to swing the upper part, or key it in an animation', { bone: doc.bones[b].name, control: built.control }));
              app.changed();
            },
          }),
        ),
      ],
      { id: 'limb-depth', open: false },
    );
  }
  const control = doc.boneIndex(limb.control);
  const local = control !== null && control >= 0 ? app.pose().local[control] : null;
  const [restX, restY] = limb.rest ?? [0, 0];
  const clamp1 = (v) => Math.max(-1, Math.min(1, v));
  const lowerAmount = local ? clamp1((local.x - restX) / limb.reach) : 0;
  const upperAmount = local ? clamp1((local.y - restY) / limb.reach) : 0;
  const lowerTo = (v) => local && edit.setBoneLocal(app, control, { ...local, x: restX + v * limb.reach });
  const upperTo = (v) => local && edit.setBoneLocal(app, control, { ...local, y: restY + v * limb.reach });
  const slider = (value, onSet, title) =>
    h('input', { type: 'range', class: 'turn-amount', min: -1, max: 1, step: 0.01, value, title, oninput: (e) => onSet(Number(e.target.value)), ondblclick: () => onSet(0) });
  const sliderTitle = setup ? t('Swings the setup pose (or drag the control bone in the viewport). Away is left, toward the camera is right') : t('Keys the swing at the current frame. Away is left, toward the camera is right');
  const degrees = (v) => h('span', { class: 'small weak' }, `${Math.round(v * limb.angle)}°`);
  const leg = limb.kind === 'leg';
  const roles = [...ROLES, 'none'].map((r) => [r, t(ROLE_LABELS[r])]);
  const parts = limb.parts.map((p, i) =>
    row(
      p.slot,
      select(roles, p.role, (role) => rebuild(app, limb, { parts: role === 'none' ? limb.parts.filter((_, k) => k !== i) : limb.parts.map((q, k) => (k === i ? { ...q, role } : q)) }), { disabled: !setup }),
    ),
  );
  return section(
    t('Limb depth'),
    [
      h(
        'div',
        { class: 'grid' },
        limb.drag
          ? row(t(leg ? 'Shin' : 'Forearm'), button(t('Select handle'), { icon: 'crosshair', onclick: () => app.select({ bone: doc.boneIndex(limb.handle) }) }))
          : row(t(leg ? 'Shin' : 'Forearm'), slider(lowerAmount, lowerTo, sliderTitle), degrees(lowerAmount)),
        row(t(leg ? 'Thigh' : 'Upper arm'), slider(upperAmount, upperTo, sliderTitle), degrees(upperAmount)),
        row(t('Angle'), dragValue(limb.angle, (v) => rebuild(app, limb, { angle: v }), { min: 10, max: 85, speed: 0.5, decimals: 0, suffix: '°', disabled: !setup })),
        row(t('Perspective'), dragValue(limb.perspective, (v) => rebuild(app, limb, { perspective: v }), { min: 0, max: 1, speed: 0.01, decimals: 2, disabled: !setup })),
        row(t(leg ? 'Foot size' : 'Hand size'), dragValue(limb.endScale, (v) => rebuild(app, limb, { endScale: v }), { min: 0, max: 1, speed: 0.01, decimals: 2, disabled: !setup })),
        row(t('Shading'), dragValue(limb.shade ?? 0, (v) => rebuild(app, limb, { shade: v }), { min: 0, max: 0.8, speed: 0.01, decimals: 2, disabled: !setup })),
      ),
      checkbox(t('In front of the body when it points at the camera'), limb.front !== false, (on) => rebuild(app, limb, { front: on }), { disabled: !setup }),
      checkbox(t(leg ? 'See into the trouser leg when it points at the camera' : 'See into the sleeve when it points at the camera'), limb.opening !== false, (on) => rebuild(app, limb, { opening: on }), { disabled: !setup }),
      checkbox(t(leg ? 'Drag the foot to set the depth' : 'Drag the hand to set the depth'), !!limb.drag, (on) => rebuild(app, limb, { drag: on }), { disabled: !setup }),
      limb.drag ? hint(t(leg ? 'Drag the foot handle toward the knee to swing the shin at the camera, or to the side to turn it.' : 'Drag the hand handle toward the elbow to swing the forearm at the camera, or to the side to turn it.')) : null,
      h('div', { class: 'section-title' }, t('Parts')),
      hint(t('Draw what a swing reveals yourself: the {lower} under a sleeve, an {joint} piece, a cuff. Rebuild after changing pictures.', { lower: t(leg ? 'shin' : 'forearm'), joint: t(leg ? 'knee' : 'elbow') })),
      h('div', { class: 'grid' }, parts),
      h(
        'div',
        { class: 'buttons' },
        control !== null && control >= 0 ? button(t('Select control'), { icon: 'crosshair', onclick: () => app.select({ bone: control }) }) : null,
        button(t('Rebuild'), {
          icon: 'refresh-cw',
          disabled: !setup,
          title: t('After changing the pictures or bones: find the parts and measure the limb again'),
          onclick: () => {
            const upper = doc.boneIndex(limb.upper);
            const plan = upper !== null && upper >= 0 ? planLimb(doc, upper) : null;
            if (!plan) return app.setStatus(statusMessage('Could not rebuild the limb depth'));
            const own = new Set(limb.copies ?? []);
            rebuild(app, { ...plan, name: limb.name, front: limb.front, drag: limb.drag, opening: limb.opening, upperOnTop: limb.upperOnTop, lowerOnTop: limb.lowerOnTop, angle: limb.angle, perspective: limb.perspective, endScale: limb.endScale, shade: limb.shade, reach: limb.reach, parts: plan.parts.filter((p) => !own.has(p.slot)) }, {});
          },
        }),
        button(t('Remove'), {
          kind: 'danger',
          icon: 'trash-2',
          disabled: !setup,
          title: t('Removes the control bone, the depth animations, their sliders and the copies. The meshes stay'),
          onclick: () => {
            removeLimb(doc, limb.name);
            app.changed();
          },
        }),
      ),
    ],
    { id: 'limb-depth', open: true },
  );
}
