// SPDX-License-Identifier: MIT OR Apache-2.0
// Right panel: properties of the current selection.

import { identityTransform, transformEquals } from '../core/math.js';
import { BLEND_MODES, INHERIT_MODES, findAttachment, makeAttachment, makeBone, uniqueName, vertexCount } from '../core/model.js';
import { FPS, Mode, selBone, selSlot } from './app.js';
import * as edit from './edit.js';
import { inferSequence, sequenceFrameName } from '../core/sequence.js';
import { constraintUi } from './constraintui.js';
import { actorUi, depthUi } from './sceneui.js';
import { bindMesh, generateFromImage, meshLocks, regionToMesh, setMeshLocks, unbindMesh } from './meshtool.js';
import { editWeights } from './meshdata.js';
import { confirmDialog } from './platform.js';
import { limitBones, mirrorWeights, normalizeWeights, pruneWeights, setWeight, smoothWeights } from './weightops.js';
import { MESH_DEFAULTS } from '../core/meshgen.js';
import { eventUi, skinUi } from './skineventui.js';
import { dragValue, h, select, textField } from './widgets.js';
import { button, hint, iconButton, section, toggleButton } from './ui.js';
import { FPS_PRESETS, SIZE_PRESETS, formatFps, hexToRgba, rgbaToHex } from './output.js';
import { posesUi } from './poseui.js';
import { vectorUi } from './vectorui.js';
import { turnUi } from './turnui.js';
import { limbUi } from './limbui.js';
import { weldUi } from './weldui.js';
import { weightTableUi } from './weighttable.js';
import { weldsOf } from './weld.js';
import { shapingSlider } from './corrective.js';
import { warpUi } from './warpui.js';
import { effectsUi, filmProjectUi, particlesUi } from './filmfxui.js';
import { has } from './workspaces.js';
import { sounds } from './audio.js';
import { openLipSync } from './lipsyncui.js';
import { joinStatus, statusMessage, t, tn } from './i18n.js';
import { shortcutLabel } from './keymap.js';
import { noteOffFrameKeys } from './timeline.js';
import { colorButton } from './colorpicker.js';
import { filterFields } from './inspectorfind.js';

/** What the Find box above the panel holds. It stays while the selection changes. */
let query = '';

/**
 * The Find box, above the panel's scrolling content. It is outside `el`, which waits to be rebuilt
 * while a field in it is being edited, so the values keep following while something is searched.
 */
function findBox(app, el) {
  let box = el.parentElement?.querySelector('.inspector-search');
  if (!box) {
    const set = (v) => {
      query = v;
      render(app, el);
      el.scrollTop = 0;
    };
    box = h('input', {
      type: 'search',
      class: 'inspector-search',
      spellcheck: false,
      oninput: (e) => set(e.target.value),
      onkeydown: (e) => {
        e.stopPropagation();
        if (e.key !== 'Escape') return;
        // Escape clears the search, then leaves the box.
        if (!query) return e.target.blur();
        e.preventDefault();
        set('');
      },
    });
    el.before(box);
  }
  box.placeholder = t('Find a setting');
  box.setAttribute('aria-label', t('Find a setting'));
  if (box.value !== query) box.value = query;
}

export function render(app, el) {
  findBox(app, el);
  const finding = !!query.trim();
  const b = selBone(app.sel);
  const s = selSlot(app.sel);
  const k = app.sel?.constraint;
  const [kind, selection] =
    k !== undefined
      ? [t('Constraint'), () => constraintUi(app, k)]
      : app.sel?.skin !== undefined
        ? [t('Skin'), () => skinUi(app, app.sel.skin)]
        : app.sel?.event !== undefined
          ? [t('Event'), () => eventUi(app, app.sel.event)]
          : b !== null
            ? [app.selectedBones().length > 1 ? t('Bone ({count} selected)', { count: app.selectedBones().length }) : t('Bone'), () => boneUi(app, b)]
            : s !== null
              ? [t('Slot'), () => slotUi(app, s)]
              : [null, null];
  // With something selected, tabs switch between it and the project settings (textures, pixel
  // grid, output...), which would otherwise only show with nothing selected. The Project tab stays
  // until the selection changes.
  const key = JSON.stringify(app.sel ?? null);
  if (app.projectTab && app.projectTab !== key) app.projectTab = null;
  const showProject = !selection || app.projectTab === key;
  const tabs = selection && !finding
    ? h(
        'div',
        { class: 'segmented inspector-tabs' },
        h('button', { class: showProject ? '' : 'active', onclick: () => ((app.projectTab = null), app.changed()) }, kind),
        h('button', { class: showProject ? 'active' : '', title: t('Project settings: name, textures, pixel grid, output'), onclick: () => ((app.projectTab = key), app.changed()) }, t('Project')),
      )
    : null;
  // A search looks through both tabs.
  const content = finding ? [selection?.(), projectUi(app)] : showProject ? projectUi(app) : selection();
  // The mesh being edited stays on top while bones are selected for binding or painting.
  const mesh = meshUi(app);
  el.replaceChildren(...[mesh, tabs, content, finding ? h('h2') : null, posesUi(app)].flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  if (finding && !filterFields(el, query)) {
    el.append(
      h('div', { class: 'small weak' }, t('No setting matches “{query}”.', { query: query.trim() })),
      h('div', { class: 'buttons' }, button(t('Clear search'), { onclick: () => ((query = ''), render(app, el)) })),
    );
  }
}

const row = (label, ...content) => [h('label', null, label), h('div', { class: 'cell' }, ...content)];

/** Display names of the bone inherit and slot blend modes (the values stay the format's names). */
const MODE_LABELS = {
  normal: tn('Normal'),
  onlyTranslation: tn('Only translation'),
  noRotationOrReflection: tn('No rotation or reflection'),
  noScale: tn('No scale'),
  noScaleOrReflection: tn('No scale or reflection'),
  additive: tn('Additive'),
  multiply: tn('Multiply'),
  screen: tn('Screen'),
};

const KEY_STATE_TITLES = {
  none: tn('Not keyed at this frame. Click to key.'),
  changed: tn('Changed but not keyed. Click to key (or press K).'),
  keyed: tn('Keyed at this frame. Click to key again.'),
};

/** Key button: green = no key, orange = unkeyed change, red = keyed at this frame. */
function keyMarker(app, bone, channel) {
  if (app.mode !== Mode.Animate) return null;
  const state = edit.channelState(app, bone, channel);
  const b = iconButton('diamond', { size: 'sm', title: t(KEY_STATE_TITLES[state]), onclick: () => edit.keyChannels(app, app.selectedBones().length ? app.selectedBones() : [bone], [channel]) });
  b.classList.add('keybtn', state);
  return b;
}

function boneUi(app, b) {
  const setupMode = app.mode === Mode.Setup;
  const bone = app.doc.bones[b];
  const props = [
    ...row(
      t('Name'),
      textField(bone.name, (name) => {
        if (name) edit.renameBone(app, b, name);
      }, { disabled: !setupMode }),
    ),
  ];
  if (b === 0) {
    props.push(...row(t('Parent'), t('(none)')));
  } else {
    const options = app.doc.bones.map((x, i) => [i, x.name]).filter(([i]) => !app.doc.isDescendant(i, b));
    props.push(
      ...row(
        t('Parent'),
        select(options, bone.parent ?? 0, (i) => {
          if (i !== bone.parent) edit.reparentBoneKeepWorld(app, b, i);
        }, { disabled: !setupMode }),
      ),
    );
  }
  props.push(
    ...row(
      t('Length'),
      dragValue(bone.length, (v) => {
        bone.length = v;
        app.changed();
      }, { speed: 0.5, min: 0, disabled: !setupMode }),
    ),
    ...row(t('Color'), boneColorUi(app, b)),
    ...row(
      t('Inherit'),
      select(INHERIT_MODES.map((m) => [m, t(MODE_LABELS[m] ?? m)]), bone.inherit ?? 'normal', (m) => {
        bone.inherit = m;
        app.changed();
      }, { disabled: !setupMode }),
    ),
  );

  const local = app.pose().local[b];
  const field = (key, opts) =>
    dragValue(local[key], (v) => {
      const local = { ...app.pose().local[b], [key]: v };
      if (!transformEquals(local, app.pose().local[b])) edit.setBoneLocal(app, b, local);
    }, opts);
  const pos = { speed: 0.5, decimals: 2 };
  const scl = { speed: 0.01, decimals: 3 };

  return [
    actorUi(app, b),
    h('h2', null, app.selectedBones().length > 1 ? t('Bone ({count} selected)', { count: app.selectedBones().length }) : t('Bone')),
    h('div', { class: 'grid' }, props),
    depthUi(app, b),
    h('hr'),
    h('strong', null, setupMode ? t('Setup pose') : app.autoKey ? t('Pose at current frame (auto key on)') : t('Pose at current frame')),
    h(
      'div',
      { class: 'grid three' },
      h('label', null, t('Rotation')),
      h('div', { class: 'cell' }, field('rotation', { ...pos, suffix: '°' })),
      keyMarker(app, b, 'rotate') ?? h('span'),
      h('label', null, t('Position')),
      h('div', { class: 'cell' }, field('x', { ...pos, prefix: 'x ' }), field('y', { ...pos, prefix: 'y ' })),
      keyMarker(app, b, 'translate') ?? h('span'),
      h('label', null, t('Scale')),
      h('div', { class: 'cell' }, field('scale_x', { ...scl, prefix: 'x ' }), field('scale_y', { ...scl, prefix: 'y ' })),
      keyMarker(app, b, 'scale') ?? h('span'),
      h('label', null, t('Shear')),
      h('div', { class: 'cell' }, field('shear_x', { ...pos, prefix: 'x ', suffix: '°' }), field('shear_y', { ...pos, prefix: 'y ', suffix: '°' })),
      keyMarker(app, b, 'shear') ?? h('span'),
    ),
    h(
      'div',
      { class: 'buttons' },
      !setupMode ? button(t('Key all'), { icon: 'diamond', shortcut: shortcutLabel(app.keymap, 'key.transforms'), onclick: () => edit.keySelection(app) }) : null,
      setupMode ? button(t('Child bone'), { icon: 'plus', onclick: () => edit.addChildBone(app, b) }) : null,
      setupMode && b !== 0 ? button(t('Delete'), { kind: 'danger', icon: 'trash-2', onclick: () => edit.deleteSelection(app) }) : null,
    ),
    turnUi(app, b),
    limbUi(app, b),
    warpUi(app, b),
    effectsUi(app, { bone: bone.name }),
    particlesUi(app, b),
  ];
}

/**
 * The color the bone is drawn with in the viewport (stored in the skeleton file, as in Spine).
 * Applies to every selected bone; × goes back to the default color.
 */
function boneColorUi(app, b) {
  const bones = app.selectedBones().includes(b) ? app.selectedBones() : [b];
  const hex = app.doc.bones[b].color;
  const set = (value) => {
    for (const i of bones) app.doc.bones[i].color = value;
    app.changed();
  };
  return h(
    'span',
    { class: 'bone-color' },
    colorButton(hex ? `#${hex.slice(0, 6)}` : '#6ec8e6', {
      label: t('Bone color'),
      title: t('Color of the bone in the viewport'),
      onInput: (v) => set(`${v.slice(1)}ff`),
    }),
    hex ? iconButton('x', { size: 'sm', title: t('Back to the default bone color'), onclick: () => set(null) }) : null,
  );
}

const toHex = (c) => `#${c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
const fromHex = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function slotUi(app, s) {
  const setupMode = app.mode === Mode.Setup;
  const slot = app.doc.slots[s];
  const pose = app.pose();
  const tint = setupMode ? slot.color : pose.color[s];
  const color = colorButton(toHex(tint), {
    label: t('Slot color'),
    onInput: (v) => edit.setSlotTint(app, s, 'rgb', fromHex(v)),
  });
  const alpha = dragValue(tint[3], (v) => edit.setSlotTint(app, s, 'alpha', v),
    { speed: 0.005, min: 0, max: 1, decimals: 2, prefix: 'a ' });

  const out = [
    h('h2', null, t('Slot')),
    h(
      'div',
      { class: 'grid' },
      row(
        t('Name'),
        textField(slot.name, (name) => {
          if (name) edit.renameSlot(app, s, name);
        }, { disabled: !setupMode }),
      ),
      row(
        t('Bone'),
        select(app.doc.bones.map((x, i) => [i, x.name]), slot.bone, (i) => {
          if (i !== slot.bone) edit.setSlotBoneKeepWorld(app, s, i);
        }, { disabled: !setupMode, tut: 'slot-bone' }),
      ),
      row(t('Tint'), color, alpha),
      row(
        t('Blend'),
        select(BLEND_MODES.map((m) => [m, t(MODE_LABELS[m] ?? m)]), slot.blend ?? 'normal', (m) => {
          slot.blend = m;
          app.changed();
        }, { disabled: !setupMode }),
      ),
    ),
    h('hr'),
    h('strong', null, t('Attachments')),
    h('div', { class: 'small weak' }, t('Pick which image is visible. In animate mode this sets a key.')),
  ];

  const visible = pose.attachment[s];
  const radio = (value, label) =>
    h(
      'label',
      { class: 'radio' },
      h('input', {
        type: 'radio',
        name: `att-${s}`,
        checked: visible === value,
        onchange: () => edit.setSlotAttachment(app, s, value),
      }),
      ` ${label}`,
    );
  const skinAtts = app.doc.skin ? app.doc.skinAttachments(s, app.doc.skin) : [];
  const names = [...new Set([...skinAtts, ...slot.attachments].map((a) => a.name))];
  out.push(radio(null, t('(none)')), ...names.map((n) => radio(n, skinAtts.some((a) => a.name === n) ? `${n}  [${app.doc.skin}]` : n)));
  if (setupMode && app.doc.images.length) {
    out.push(
      select(app.doc.images.map((i) => [i.name, i.name]), undefined, (name) => {
        const img = app.doc.images.find((i) => i.name === name);
        addToSlot(app, s, (attName) => makeAttachment(attName, name, identityTransform(), img.width, img.height), name);
      }, { placeholder: app.doc.skin ? t("Add image to skin '{skin}'…", { skin: app.doc.skin }) : t('Add image to this slot…') }),
    );
  }
  if (setupMode) {
    out.push(
      select([['boundingbox', t('Bounding box')], ['clipping', t('Clipping')], ['point', t('Point')], ['path', t('Path')]], undefined, (type) => {
        addToSlot(app, s, (attName) => makeShape(app, s, type, attName), type);
      }, { placeholder: t('Add shape…') }),
    );
  }

  const att = visible === null ? undefined : app.doc.attachment(s, visible);
  if (att && !att.offset) {
    const source = app.doc.meshSource(s, att);
    out.push(
      h('hr'),
      h('strong', null, `${att.type}: ${visible}`),
      h(
        'div',
        { class: 'grid' },
        att.type === 'mesh' || att.type === 'linkedmesh'
          ? row(t('Image'), select(app.doc.images.map((i) => [i.name, i.name]), att.image, (name) => ((att.image = name), app.changed()), { disabled: !setupMode }))
          : null,
        source ? row(t('Vertices'), source.weights ? t('{count} (weighted)', { count: vertexCount(source) }) : String(vertexCount(source))) : null,
        source?.triangles ? row(t('Triangles'), String(source.triangles.length / 3)) : null,
        att.type === 'linkedmesh' ? row(t('Parent'), `${att.parent}${att.skin ? ` (${att.skin})` : ''}`) : null,
        att.type === 'linkedmesh'
          ? row('', h('label', { class: 'check', title: t('Use the deform keys of the parent mesh') }, h('input', { type: 'checkbox', disabled: !setupMode, checked: att.deform !== false, onchange: (e) => ((att.deform = e.target.checked), app.changed()) }), ' ' + t('Inherit deform')))
          : null,
      ),
      att.type === 'mesh' && setupMode && app.doc.images.length
        ? select(app.doc.images.map((i) => [i.name, i.name]), undefined, (image) => {
            const img = app.doc.images.find((i) => i.name === image);
            addToSlot(app, s, (name) => ({ name, type: 'linkedmesh', image, parent: att.name, skin: null, deform: true, width: img?.width ?? att.width, height: img?.height ?? att.height }), image); // named after its image, like exported linked meshes
            app.setStatus(statusMessage("Linked mesh added: it shares this mesh's shape and weights with another image"));
          }, { placeholder: t('Linked mesh with image…') })
        : null,
      att.type === 'mesh' || att.type === 'linkedmesh' ? sequenceUi(app, s, att, setupMode) : null,
      att.type === 'clipping'
        ? h(
            'div',
            { class: 'grid' },
            row(
              t('Clip until'),
              select([['', '(end of draw order)'], ...app.doc.slots.map((sl, i) => [String(i), sl.name])], att.end === null || att.end === undefined || att.end === s ? '' : String(att.end), (v) => {
                att.end = v === '' ? null : Number(v);
                app.changed();
              }, { disabled: !setupMode }),
            ),
            row(
              '',
              h(
                'label',
                { class: 'check', title: t('Shows only what lies outside the mask, cutting a hole in the art it clips') },
                h('input', {
                  type: 'checkbox',
                  disabled: !setupMode,
                  checked: !!att.inverse,
                  onchange: (e) => {
                    if (e.target.checked) att.inverse = true;
                    else delete att.inverse;
                    app.changed();
                  },
                }),
                ' ' + t('Inverse'),
              ),
            ),
            setupMode
              ? row('', button(t('Trace from art'), { icon: 'wand', title: t('Reshapes the mask to the outline of the art it clips, traced from the image'), onclick: () => edit.traceClipMask(app, s) }))
              : null,
          )
        : null,
      att.type === 'path'
        ? h(
            'div',
            { class: 'grid' },
            row('', h('label', { class: 'check' }, h('input', { type: 'checkbox', disabled: !setupMode, checked: !!att.closed, onchange: (e) => ((att.closed = e.target.checked), app.changed()) }), ' Closed')),
            row('', h('label', { class: 'check' }, h('input', { type: 'checkbox', disabled: !setupMode, checked: att.constantSpeed !== false, onchange: (e) => ((att.constantSpeed = e.target.checked), app.changed()) }), ' ' + t('Constant speed'))),
          )
        : null,
      setupMode && ['boundingbox', 'clipping', 'path'].includes(att.type)
        ? h(
            'div',
            { class: 'buttons' },
            app.shapeEdit?.slot === s && app.shapeEdit?.name === visible
              ? button(t('Finish editing'), { kind: 'primary', icon: 'check', onclick: () => ((app.shapeEdit = null), app.changed()) })
              : button(t('Edit shape'), { icon: 'pencil', onclick: () => ((app.shapeEdit = { slot: s, name: visible, selected: null }), (app.meshEdit = null), app.changed()) }),
            h(
              'span',
              { class: 'small weak' },
              att.type === 'path' ? ' ' + t('Drag points or handles (Alt: unlinked), click to add, Delete removes.') : ' ' + t('Drag vertices, click to add on the nearest edge, Delete removes.'),
            ),
          )
        : null,
      setupMode ? h('div', { class: 'buttons' }, button(t('Remove {type}', { type: att.type }), { kind: 'danger', icon: 'trash-2', onclick: () => removeAttachment(app, s, att) })) : null,
      att.type === 'mesh' && !(app.meshEdit?.slot === s && app.meshEdit?.name === visible)
        ? h('div', { class: 'buttons' }, button(setupMode ? t('Edit mesh') : t('Deform mesh'), { icon: 'pencil', onclick: () => startMeshEdit(app, s, visible) }))
        : att.type === 'linkedmesh'
          ? h('div', { class: 'small weak' }, t('Linked meshes share their parent mesh: edit the parent.'))
          : null,
    );
  }
  if (att && att.offset) {
    const num = (obj, key, opts) =>
      dragValue(obj[key], (v) => {
        obj[key] = v;
        app.changed();
      }, opts);
    const pos = { speed: 0.5, decimals: 2 };
    const scl = { speed: 0.01, decimals: 3 };
    out.push(
      h('hr'),
      h('strong', null, t('Image placement: {image}', { image: visible })),
      h(
        'div',
        { class: 'grid' },
        row(
          t('Image'),
          select(app.doc.images.map((i) => [i.name, i.name]), att.image, (name) => {
            att.image = name;
            app.changed();
          }),
        ),
        row(t('Position'), num(att.offset, 'x', { ...pos, prefix: 'x ' }), num(att.offset, 'y', { ...pos, prefix: 'y ' })),
        row(t('Rotation'), num(att.offset, 'rotation', { ...pos, suffix: '°' })),
        row(t('Scale'), num(att.offset, 'scale_x', { ...scl, prefix: 'x ' }), num(att.offset, 'scale_y', { ...scl, prefix: 'y ' })),
        row(t('Size'), num(att, 'width', { ...pos, prefix: 'w ', min: 0 }), num(att, 'height', { ...pos, prefix: 'h ', min: 0 })),
      ),
      sequenceUi(app, s, att, setupMode),
      h(
        'div',
        { class: 'buttons' },
        h(
          'button',
          {
            onclick: () => {
              const img = app.doc.images.find((i) => i.name === att.image);
              if (img) {
                att.width = img.width;
                att.height = img.height;
                app.changed();
              }
            },
          },
          t('Reset size'),
        ),
        setupMode
          ? button(t('Convert to mesh'), {
              icon: 'grid-2x2',
              title: t('Replace this image with a mesh you can reshape and bind to bones'),
              onclick: () => {
                regionToMesh(app.doc, s, att);
                startMeshEdit(app, s, att.name);
              },
            })
          : null,
        setupMode
          ? button(t('Remove image'), { kind: 'danger', icon: 'trash-2', onclick: () => removeAttachment(app, s, att) })
          : null,
      ),
    );
  }
  const vector = vectorUi(app, s);
  if (vector) {
    if (app.vectorEdit?.slot === s && setupMode) return [vector];
    out.splice(1, 0, vector);
  }
  if (setupMode) out.push(h('div', { class: 'buttons' }, button(t('Delete slot'), { kind: 'danger', icon: 'trash-2', onclick: () => edit.deleteSelection(app) })));
  out.push(effectsUi(app, { slot: slot.name }));
  return out;
}

function projectUi(app) {
  return [
    h('h2', null, t('Project')),
    h(
      'div',
      { class: 'grid' },
      row(
        t('Name'),
        textField(app.doc.name, (v) => {
          app.doc.name = v;
          app.changed();
        }),
      ),
      row(t('Textures'), textureFilterSelect(app)),
      row(t('Pixel grid'), pixelGridSelect(app)),
    ),
    app.doc.skins.length
      ? h(
          'div',
          { class: 'grid' },
          row(
            t('Skin'),
            select([['', 'default'], ...app.doc.skins.map((k) => [k.name, k.name])], app.doc.skin ?? '', (name) => {
              app.doc.skin = name || null;
              app.changed();
            }),
          ),
        )
      : null,
    app.doc.header
      ? h('div', { class: 'small weak' }, t('Imported from skeleton JSON {version}. Export again with File ▸ Export ▸ JSON + atlas.', { version: app.doc.header.version ?? '' }))
      : null,
    has(app, 'output') ? h('hr') : null,
    has(app, 'output') ? outputUi(app) : null,
    has(app, 'audio') ? audioUi(app) : null,
    filmProjectUi(app),
    h('hr'),
    section(t('Rig'), [
      h('div', { class: 'small' }, t('{bones} bones · {slots} slots · {skins} skins', { bones: app.doc.bones.length, slots: app.doc.slots.length, skins: app.doc.skins.length + 1 })),
      h('div', { class: 'small' }, t('{ik} IK constraints · {events} events · {animations} animations', { ik: app.doc.ik.length, events: app.doc.events.length, animations: app.doc.animations.length })),
    ]),
    section(
      t('Images ({count})', { count: app.doc.images.length }),
      app.doc.images.length
        ? h('div', { class: 'image-list small' }, app.doc.images.map((img) => h('div', null, h('span', null, img.name), h('span', { class: 'weak' }, `${img.width}×${img.height}`))))
        : h('p', { class: 'small weak' }, t('Use File ▸ Import ▸ PSD, SVG or PNG images to add art.')),
      { id: 'project-images', open: app.doc.images.length <= 12 },
    ),
  ];
}

/**
 * Weight tools for a bound mesh (#55): smooth, normalize, prune, limit bones per vertex, an exact
 * weight for the paint bone, and mirror. They work on the selected vertices, or all when none are.
 */
function weightToolsUi(app, e, att, paintBone) {
  const doc = app.doc;
  const picked = e.selection?.size ? new Set(e.selection) : null;
  const set = (key, value) => {
    e[key] = value;
    app.changed();
  };
  const run = (label, fn) => {
    const { removed, result } = editWeights(doc, e.slot, att, (state) => fn(state));
    const count = picked ? picked.size : att.uvs.length / 2;
    app.setStatus(joinStatus(
      statusMessage('{tool}: {count} vertices', { tool: label, count: result ?? count }),
      removed ? joinStatus('; ', statusMessage('removed {count} deform timeline(s)', { count: removed })) : '',
    ));
    app.changed();
  };
  const axisOf = (points) => {
    const xs = points.map((p) => p[0]);
    return (Math.min(...xs) + Math.max(...xs)) / 2;
  };
  const prune = e.pruneBelow ?? 0.05;
  const limit = e.maxBones ?? 4;
  const exact = e.exactWeight ?? 1;
  return [
    h('div', { class: 'section-title' }, t('Weight tools')),
    h('div', { class: 'small weak' }, picked ? t('On the {count} selected vertices.', { count: picked.size }) : t('On the whole mesh. Select vertices in Vertices mode to change only those.')),
    h(
      'div',
      { class: 'buttons' },
      button(t('Smooth'), { icon: 'spline', title: t('Blends each vertex with its neighbours, softening hard edges between bones'), onclick: () => run(t('Smooth'), (s) => smoothWeights(s.weights, s.triangles, 0.5, 1, picked)) }),
      button(t('Normalize'), { title: t('Makes every vertex add up to 100%'), onclick: () => run(t('Normalize'), (s) => normalizeWeights(s.weights, picked)) }),
    ),
    h(
      'div',
      { class: 'grid' },
      row(
        t('Prune below'),
        h('span', { class: 'weight-tool' },
          dragValue(prune, (v) => set('pruneBelow', v), { speed: 0.005, min: 0.001, max: 0.5, decimals: 3 }),
          button(t('Prune'), { title: t('Removes weights smaller than this, so vertices follow fewer bones'), onclick: () => run(t('Prune'), (s) => pruneWeights(s.weights, prune, picked)) }),
        ),
      ),
      row(
        t('Bones per vertex'),
        h('span', { class: 'weight-tool' },
          dragValue(limit, (v) => set('maxBones', Math.round(v)), { speed: 0.05, min: 1, max: 8, decimals: 0 }),
          button(t('Limit'), { title: t('Keeps only the heaviest bones of each vertex, for engines with a limit'), onclick: () => run(t('Limit'), (s) => limitBones(s.weights, limit, picked)) }),
        ),
      ),
      row(
        t('Exact weight'),
        h('span', { class: 'weight-tool' },
          dragValue(exact, (v) => set('exactWeight', v), { speed: 0.01, min: 0, max: 1, decimals: 2 }),
          button(t('Set'), {
            disabled: paintBone === undefined,
            title: t('Gives the paint bone exactly this weight. The other bones share the rest.'),
            onclick: () => run(t('Exact weight'), (s) => setWeight(s.weights, paintBone, exact, picked)),
          }),
        ),
      ),
    ),
    h(
      'div',
      { class: 'buttons' },
      button(t('Mirror right to left'), {
        title: t('Copies the weights of the right half onto the left half, swapping left and right bones by name'),
        onclick: () => run(t('Mirror'), (s) => mirrorWeights(s.points, s.weights, doc.bones.map((b) => b.name), axisOf(s.points), true, picked)),
      }),
      button(t('Mirror left to right'), {
        title: t('Copies the weights of the left half onto the right half, swapping left and right bones by name'),
        onclick: () => run(t('Mirror'), (s) => mirrorWeights(s.points, s.weights, doc.bones.map((b) => b.name), axisOf(s.points), false, picked)),
      }),
    ),
  ];
}

/** How images are sampled when scaled: smooth, or sharp for pixel art. Also written to exported atlases. */
function textureFilterSelect(app) {
  const el = select(
    [
      ['linear', t('Smooth (linear)')],
      ['nearest', t('Pixel art (nearest)')],
    ],
    app.doc.textureFilter,
    (v) => {
      app.doc.textureFilter = v;
      app.changed();
    },
  );
  el.title = t('How images are drawn when scaled. Pixel art keeps every pixel sharp in the viewport, in renders and in exported atlases (filter: Nearest).');
  return el;
}

/**
 * Pixel grid for pixel art: the viewport and renders draw the skeleton at the art's pixel size and
 * scale it up sharp, so rotated parts stay on the pixel grid. The value is world units per pixel.
 */
function pixelGridSelect(app) {
  const el = select(
    [
      ['0', t('Off')],
      ['1', t('On: 1 unit per pixel')],
      ['2', t('On: 2 units per pixel')],
      ['3', t('On: 3 units per pixel')],
      ['4', t('On: 4 units per pixel')],
    ],
    String(app.doc.pixelGrid || 0),
    (v) => {
      app.doc.pixelGrid = Number(v);
      if (app.doc.pixelGrid > 0) app.doc.textureFilter = 'nearest';
      app.changed();
    },
  );
  el.title = t('Draws the skeleton at the art\'s pixel size and scales it up, so rotated and bent parts stay on the pixel grid. Use 2 to 4 for art imported at 2x to 4x.');
  return el;
}

/** Film: audio tracks of the current animation (offset and volume). */
function audioUi(app) {
  const anim = app.currentAnimation();
  const tracks = anim ? app.doc.audio.filter((tr) => tr.animation === anim.name) : [];
  return [
    h('hr'),
    h('strong', null, `${t('Audio')}${anim ? ` · ${anim.name}` : ''}`),
    tracks.map((tr) =>
      h(
        'div',
        { class: 'grid' },
        row(sounds.get(tr.sound) ? tr.sound : t('{sound} (missing)', { sound: tr.sound }), iconButton('trash-2', { size: 'sm', title: t('Remove this track'), onclick: () => ((app.doc.audio = app.doc.audio.filter((x) => x !== tr)), app.changed()) })),
        row(t('Starts at'), dragValue(tr.offset, (v) => ((tr.offset = v), app.changed()), { speed: 0.01, decimals: 3, suffix: ' s' })),
        row(t('Volume'), dragValue(tr.volume * 100, (v) => ((tr.volume = Math.max(0, v) / 100), app.changed()), { speed: 1, min: 0, max: 400, decimals: 0, suffix: ' %' })),
      ),
    ),
    h(
      'div',
      { class: 'buttons' },
      h('button', { disabled: !anim, onclick: () => app.importAudio() }, t('Import audio…')),
      h('button', { disabled: !tracks.length, 'data-tut': 'lipsync', title: t('Key mouth shapes (visemes) from the speech in a track'), onclick: () => openLipSync(app) }, t('Lip-sync…')),
    ),
    h('div', { class: 'small weak' }, t('Tracks play with the timeline. Lip-sync keys a mouth slot shape by shape from the speech, and face controls can also follow loudness.')),
  ];
}

/** Output settings: frame rate, frame size, background and framing for rendering. */
function outputUi(app) {
  const s = app.doc.settings;
  const set = (change) => {
    Object.assign(s, change);
    app.changed();
    if ('fps' in change) noteOffFrameKeys(app);
  };
  const fpsValue = FPS_PRESETS.includes(s.fps) ? s.fps : 'custom';
  const sizeValue = SIZE_PRESETS.find(([w, hgt]) => w === s.width && hgt === s.height) ? `${s.width}x${s.height}` : 'custom';
  return h(
    'div',
    null,
    h('strong', null, t('Output')),
    h(
      'div',
      { class: 'grid' },
      row(
        t('Frame rate'),
        select([...FPS_PRESETS.map((f) => [f, `${formatFps(f)} fps`]), ['custom', t('Custom')]], fpsValue, (v) => v !== 'custom' && set({ fps: v })),
        dragValue(s.fps, (v) => set({ fps: v }), { speed: 0.1, min: 1, max: 240, decimals: 3, suffix: ' fps' }),
      ),
      row(
        t('Size'),
        select([...SIZE_PRESETS.map(([w, hgt, label]) => [`${w}x${hgt}`, `${w}×${hgt} ${t(label)}`]), ['custom', t('Custom')]], sizeValue, (v) => {
          if (v === 'custom') return;
          const [w, hgt] = v.split('x').map(Number);
          set({ width: w, height: hgt });
        }),
      ),
      row(
        '',
        dragValue(s.width, (v) => set({ width: Math.round(v) }), { speed: 1, min: 16, max: 16384, decimals: 0, suffix: ' px' }),
        dragValue(s.height, (v) => set({ height: Math.round(v) }), { speed: 1, min: 16, max: 16384, decimals: 0, suffix: ' px' }),
      ),
      row(
        t('Background'),
        h('label', null, h('input', { type: 'checkbox', checked: !s.background, onchange: (e) => set({ background: e.target.checked ? null : [0, 0, 0, 1] }) }), ' ', t('Transparent')),
        s.background ? colorButton(rgbaToHex(s.background), { label: t('Background'), onInput: (v) => set({ background: hexToRgba(v) }) }) : null,
      ),
      row(
        t('Framing'),
        select(
          [
            ['auto', t('Fit the animation')],
            ['fixed', t('Fixed')],
            ['camera', t("Follow the 'camera' bone")],
          ],
          s.frame?.camera ? 'camera' : s.frame ? 'fixed' : 'auto',
          (v) => {
            if (v === 'auto') set({ frame: null });
            else if (v === 'camera') {
              // A root-level bone named camera; its rest position is the current frame center.
              const f = app.viewport?.outputFrame() ?? { cx: 0, cy: 0, scale: 1 };
              if (!app.doc.bones.some((b) => b.name === 'camera')) app.doc.bones.push(makeBone('camera', 0, { ...identityTransform(), x: f.cx, y: f.cy }, 100));
              set({ frame: { x: f.cx, y: f.cy, scale: f.scale, camera: true } });
            }
            else {
              const f = app.viewport?.outputFrame();
              set({ frame: f ? { x: f.cx, y: f.cy, scale: f.scale } : { x: 0, y: 0, scale: 1 } });
            }
            app.showFrame = true;
          },
        ),
      ),
      s.frame
        ? [
            row(
              t('Center'),
              dragValue(s.frame.x, (v) => set({ frame: { ...s.frame, x: v } }), { speed: 1, decimals: 1 }),
              dragValue(s.frame.y, (v) => set({ frame: { ...s.frame, y: v } }), { speed: 1, decimals: 1 }),
            ),
            row(t('Units / pixel'), dragValue(s.frame.scale, (v) => set({ frame: { ...s.frame, scale: v } }), { speed: 0.005, min: 0.001, max: 1000, decimals: 3 })),
            row(
              '',
              h(
                'button',
                {
                  title: t('Frame what the viewport shows'),
                  onclick: () => {
                    if (app.viewport) set({ frame: app.viewport.frameFromView() });
                    app.showFrame = true;
                  },
                },
                t('Use the current view'),
              ),
            ),
          ]
        : null,
    ),
    h('div', { class: 'small weak' }, t('Used when rendering image sequences and video. View ▸ Show output frame shows the framed area.')),
  );
}

/** Remembered between meshes, so a whole character can be meshed with the same settings. */
const generateOptions = { ...MESH_DEFAULTS };

/** "Generate from image": a mesh traced from the image's alpha, regenerated live as the settings change. */
function generateUi(app, e, att) {
  const o = generateOptions;
  const run = () => {
    const r = generateFromImage(app, e.slot, att, o, e.made ?? []);
    if (!r) {
      app.setStatus(statusMessage('Generate mesh: the image has no pixels above the alpha threshold'));
      app.changed();
      return;
    }
    e.made = r.made;
    // The slot may have moved down when earlier extra meshes were removed.
    e.slot = app.doc.slots.findIndex((s) => s.attachments.includes(att) || s.attachment === att.name);
    const shapes =
      r.islands < 2 ? ''
      : o.islands === 'split' ? statusMessage('{count} shapes, one mesh each', { count: (r.meshes ?? [r]).length })
      : o.islands === 'merge' ? statusMessage('{count} shapes in one mesh', { count: r.shapes })
      : statusMessage('used the largest of {count} separate shapes', { count: r.islands });
    const locked = Object.keys(r.locked ?? {}).length;
    app.setStatus(joinStatus(
      statusMessage('Generated {vertices} vertices ({hull} on the outline), {triangles} triangles', { vertices: r.points.length, hull: r.hull, triangles: r.triangles.length / 3 }),
      shapes ? joinStatus('; ', shapes) : '',
      locked ? joinStatus('; ', statusMessage('kept {count} locked vertex(es)', { count: locked })) : '',
      r.removed ? joinStatus('; ', statusMessage('removed {count} deform timeline(s)', { count: r.removed })) : '',
    ));
    app.changed();
  };
  // After the first generate, changing a setting regenerates (live preview); before it, nothing changes.
  const live = (key, transform = (v) => v) => (v) => {
    o[key] = transform(v);
    if (e.generated) run();
  };
  return [
    h('div', { class: 'section-title' }, t('Generate from image')),
    h(
      'div',
      { class: 'grid' },
      row(t('Outline points'), dragValue(o.points, live('points', Math.round), { min: 3, max: 400, decimals: 0, speed: 0.25 })),
      row(t('Alpha threshold'), dragValue(o.threshold, live('threshold', Math.round), { min: 1, max: 254, decimals: 0 })),
      row(t('Expand'), dragValue(o.expand, live('expand', Math.round), { min: -30, max: 30, decimals: 0, speed: 0.2, suffix: ' px' })),
      row(t('Smoothing'), dragValue(o.smoothing, live('smoothing', Math.round), { min: 0, max: 6, decimals: 0, speed: 0.1 })),
      row(t('Interior'), select([['none', t('None')], ['low', t('Low')], ['medium', t('Medium')], ['high', t('High')]], o.interior, live('interior'))),
      row(t('Min. angle'), dragValue(o.minAngle, live('minAngle', (v) => Math.round(v)), { min: 0, max: 30, decimals: 0, speed: 0.2, suffix: '°' })),
      row(t('Shapes'), select([['largest', t('Largest only')], ['merge', t('All, one mesh')], ['split', t('All, one mesh each')]], o.islands, live('islands'))),
      row('', h('label', { class: 'check', title: t('Trace inner contours and leave transparent holes out of the mesh') }, h('input', { type: 'checkbox', checked: !!o.holes, onchange: (ev) => live('holes')(ev.target.checked) }), ' ' + t('Detect holes'))),
    ),
    h('div', { class: 'small weak' }, t('Min. angle 0 is off. Above 0, points are added until no triangle is thinner. Locked vertices (squares) and vertices you moved stay put.')),
    h(
      'div',
      { class: 'buttons' },
      button(t('Generate mesh'), { kind: 'primary', icon: 'sparkles', title: t('Trace the image outline, simplify it to the number of points, fill the inside and triangulate. Replaces this mesh and keeps its weights.'), onclick: () => ((e.generated = true), run()) }),
      h('button', { title: t('Back to the default settings'), onclick: () => (Object.assign(o, MESH_DEFAULTS), app.changed()) }, t('Reset')),
    ),
  ];
}

export function startMeshEdit(app, slot, name) {
  app.meshEdit = { slot, name, mode: 'vertices', radius: 40, strength: 0.5, subtract: false, selected: null };
  app.changed();
}

/** Mesh editing controls, shown while a mesh is being edited. */
/** Opens the animation a slider plays, at the time it plays now, to edit the shape on screen. */
function openShape(app, slider) {
  app.setTime(slider.time);
  app.anim = slider.animation;
  app.selectedKeys.clear();
  app.changed();
}

function meshUi(app) {
  const e = app.meshEdit;
  if (!e) return null;
  const att = app.doc.attachment(e.slot, e.name);
  if (!att || att.type !== 'mesh') return null;
  if (app.mode === Mode.Animate) {
    const slider = app.currentAnimation() ? shapingSlider(app.doc, app.pose(), app.currentAnimation(), e.slot, e.name) : null;
    return [
      h('h2', null, t('Deform mesh: {name}', { name: e.name })),
      h('div', { class: 'small weak' }, t('Drag vertices to key them at this frame, or drag a box to move several together. The keys show in the dopesheet as the deform row.')),
      slider ? hint(t('The slider {slider} sets this shape. Edit it in the animation {animation}', { slider: slider.name, animation: app.doc.animations[slider.animation].name })) : null,
      slider ? h('div', { class: 'buttons' }, button(t('Edit this shape there'), { icon: 'crosshair', title: t('Opens that animation at the same bend'), onclick: () => openShape(app, slider) })) : null,
      weldsOf(app.doc, e.slot, att).length ? h('div', { class: 'small weak' }, t('Welded vertices are keyed on both meshes, and both keep the same key times and easing.')) : null,
      h('div', { class: 'buttons' }, button(t('Finish editing'), { kind: 'primary', icon: 'check', onclick: () => ((app.meshEdit = null), app.changed()) })),
      h('hr'),
    ];
  }
  const doc = app.doc;
  const set = (key, value) => {
    e[key] = value;
    app.changed();
  };
  const mode = (id, label) => h('button', { class: e.mode === id ? 'active' : '', onclick: () => set('mode', id) }, label);
  const bound = att.weights ? [...new Set(att.weights.flatMap((v) => v.map((w) => w.bone)))].sort((x, y) => x - y) : [];
  const selectedBones = app.selectedBones();
  const paintBone = app.paintBone();
  const out = [
    h('h2', null, t('Mesh: {name}', { name: e.name })),
    h('div', { class: 'grid' }, row(t('Slot'), doc.slots[e.slot].name), row(t('Vertices'), att.weights ? t('{count} (outline {outline}), weighted', { count: att.uvs.length / 2, outline: att.hull }) : t('{count} (outline {outline})', { count: att.uvs.length / 2, outline: att.hull }))),
    h('div', { class: 'buttons' }, h('span', { class: 'segmented' }, mode('vertices', t('Vertices')), mode('weights', t('Weights'))), button(t('Finish editing'), { kind: 'primary', icon: 'check', onclick: () => (app.finishMeshEdit(), app.changed()) })),
  ];
  if (e.mode === 'vertices') {
    out.push(h('div', { class: 'small weak' }, t('Click inside to add a vertex, or on the outline to extend it. Drag moves vertices, Ctrl+drag a box selects several, Delete removes them.')));
    const locks = meshLocks(doc, e.slot, e.name);
    const picked = [...(e.selection ?? [])];
    const allLocked = picked.length > 0 && picked.every((i) => locks.has(i));
    out.push(
      h(
        'div',
        { class: 'buttons' },
        button(allLocked ? t('Unlock selected') : t('Lock selected'), { icon: allLocked ? 'lock-open' : 'lock', disabled: !picked.length, title: t('Locked vertices keep their place when the mesh is generated again (moving a vertex locks it too)'), onclick: () => app.viewport?.meshTool.toggleLockSelected() }),
        h('button', { disabled: !locks.size, title: t('Unlock every vertex of this mesh'), onclick: () => (setMeshLocks(doc, e.slot, e.name, []), app.changed()) }, t('Unlock all ({count})', { count: locks.size })),
      ),
    );
    if (att.weights) out.push(weightTableUi(app, e, att));
    out.push(weldUi(app, e, att));
    out.push(...generateUi(app, e, att));
  } else {
    const bindLabel = selectedBones.length === 1 ? t('Bind to 1 selected bone') : t('Bind to {count} selected bones', { count: selectedBones.length });
    const confirmChange = async (label) => {
      if (att.weights && !(await confirmDialog(t('Change the binding of "{name}"? Its current weights will be lost.', { name: e.name }), label))) return false;
      return app.doc === doc && app.meshEdit === e && doc.attachment(e.slot, e.name) === att;
    };
    out.push(
      h('div', { class: 'small weak' }, t('Ctrl+click bones in the viewport or tree to select them for binding.')),
      selectedBones.length ? h('div', { class: 'small' }, selectedBones.map((i) => doc.bones[i].name).join(', ')) : null,
      h(
        'div',
        { class: 'buttons' },
        selectedBones.length ? h(
          'button',
          {
            title: t('Weights each vertex to the nearest of the selected bones'),
            onclick: async () => {
              if (!(await confirmChange(bindLabel))) return;
              const removed = bindMesh(doc, e.slot, att, selectedBones);
              e.bone = selectedBones.includes(paintBone) ? paintBone : selectedBones[0];
              app.setStatus(joinStatus(
                selectedBones.length === 1 ? statusMessage('Bound to 1 bone') : statusMessage('Bound to {count} bones', { count: selectedBones.length }),
                removed ? joinStatus('; ', statusMessage('removed {count} deform timeline(s)', { count: removed })) : '',
              ));
              app.changed();
            },
          },
          bindLabel,
        ) : null,
        att.weights
          ? h(
              'button',
              {
                onclick: async () => {
                  if (!(await confirmChange(t('Unbind')))) return;
                  unbindMesh(doc, e.slot, att);
                  app.resetTestPose();
                },
              },
              t('Unbind'),
            )
          : null,
      ),
    );
    if (att.weights) {
      // The bones the mesh uses come first, then the rest (painting with one of those adds it).
      const choices = [...bound, ...doc.bones.keys()].filter((i, k, all) => all.indexOf(i) === k).map((i) => [i, `${bound.includes(i) ? '● ' : ''}${doc.bones[i].name}`]);
      out.push(
        h(
          'div',
          { class: 'grid' },
          row(t('Paint bone'), select(choices, paintBone, (v) => set('bone', Number(v)))),
          row(t('Brush'), dragValue(e.radius ?? 40, (v) => set('radius', v), { speed: 0.5, min: 2, max: 400, suffix: ' px', decimals: 0 })),
          row(t('Strength'), dragValue(e.strength ?? 0.5, (v) => set('strength', v), { speed: 0.01, min: 0.01, max: 1, decimals: 2 })),
          row(
            t('Mode'),
            h('span', { class: 'segmented' },
              h('button', { class: e.subtract ? '' : 'active', onclick: () => set('subtract', false) }, t('Add')),
              h('button', { class: e.subtract ? 'active' : '', onclick: () => set('subtract', true) }, t('Subtract')),
            ),
          ),
        ),
        h('div', { class: 'small weak' }, t('Drag over the mesh to paint (Shift subtracts). Colors show the paint bone: red = full weight, blue = none. ● marks bones the mesh uses.')),
        bound.length === 1 ? h('div', { class: 'small weak' }, t('To reduce the only influence, paint another bone first.')) : null,
        weightTableUi(app, e, att),
        ...weightToolsUi(app, e, att, paintBone),
        h('div', { class: 'section-title' }, t('Test pose')),
        h(
          'div',
          { class: 'buttons test-pose' },
          toggleButton(t('Wiggle'), app.wiggle.on, (on) => ((app.wiggle.on = on), app.changed()), { icon: 'waves', title: t('Swing the paint bone back and forth while you paint') }),
          dragValue(app.wiggle.angle, (v) => ((app.wiggle.angle = v), app.changed()), { speed: 0.5, min: 1, max: 90, suffix: '°', decimals: 0 }),
          button(t('Reset'), { icon: 'rotate-cw', disabled: !app.testPose.size && !app.wiggle.on, title: t('Back to the setup pose'), onclick: () => app.resetTestPose() }),
        ),
        h('div', { class: 'small weak' }, t('Alt+drag a bone to try a pose while you paint: the mesh bends as it will in animation. The setup pose does not change.')),
      );
    }
  }
  out.push(h('hr'));
  return out;
}

/** Adds an attachment to a slot: to the active skin when one is active, else the default skin. */
function addToSlot(app, s, make, base) {
  const doc = app.doc;
  const slot = doc.slots[s];
  const skin = doc.skin ? doc.findSkin(doc.skin) : null;
  let list = slot.attachments;
  if (skin) {
    let entry = skin.slots.find((e) => e.slot === s);
    if (!entry) skin.slots.push((entry = { slot: s, attachments: [] }));
    list = entry.attachments;
  }
  const name = uniqueName(base, (n) => list.some((a) => a.name === n) || !!findAttachment(slot, n));
  list.push(make(name));
  if (!slot.attachment) slot.attachment = name;
  app.changed();
}

/** Removes an attachment from whichever skin holds it. */
function removeAttachment(app, s, att) {
  const doc = app.doc;
  const slot = doc.slots[s];
  const lists = [slot.attachments, ...doc.skins.flatMap((k) => k.slots.filter((e) => e.slot === s).map((e) => e.attachments))];
  for (const list of lists) {
    const i = list.indexOf(att);
    if (i >= 0) list.splice(i, 1);
  }
  if (slot.attachment === att.name && !doc.attachment(s, att.name)) slot.attachment = slot.attachments[0]?.name ?? null;
  if (app.meshEdit?.slot === s && app.meshEdit?.name === att.name) app.meshEdit = null;
  app.changed();
}

/** A new shape attachment around the slot's bone, sized to stay visible at the current zoom. */
function makeShape(app, s, type, name) {
  const size = 50 / Math.max(0.05, app.view.zoom);
  if (type === 'point') return { name, type: 'point', offset: identityTransform() };
  if (type === 'path') {
    const pts = [[0, 0], [size * 2, 0]];
    const vertices = [];
    pts.forEach((p, i) => {
      const d = (i === 0 ? 1 : -1) * size * 0.66;
      vertices.push(p[0] - d, p[1], p[0], p[1], p[0] + d, p[1]);
    });
    return { name, type: 'path', image: name, vertexCount: 6, vertices, closed: false, constantSpeed: true, lengths: [size * 2, size * 4] };
  }
  const square = [-size, size, size, size, size, -size, -size, -size];
  const att = { name, type, image: name, vertexCount: 4, vertices: square };
  if (type === 'clipping') att.end = null;
  return att;
}

const SEQUENCE_MODES = [
  ['hold', tn('Hold')],
  ['once', tn('Once')],
  ['loop', tn('Loop')],
  ['pingpong', tn('Ping-pong')],
  ['onceReverse', tn('Once reverse')],
  ['loopReverse', tn('Loop reverse')],
  ['pingpongReverse', tn('Ping-pong reverse')],
];

/** Sequence keys of an attachment in the current animation (created when `create`). */
export function sequenceKeys(app, s, att, create = false) {
  const anim = app.currentAnimation();
  if (!anim) return null;
  const doc = app.doc;
  const skin = doc.slots[s].attachments.includes(att) ? 'default' : doc.skin ?? 'default';
  anim.extra ??= {};
  const slotName = doc.slots[s].name;
  if (!create) return anim.extra.attachments?.[skin]?.[slotName]?.[att.name]?.sequence ?? null;
  const timelines = (((anim.extra.attachments ??= {})[skin] ??= {})[slotName] ??= {})[att.name] ??= {};
  return (timelines.sequence ??= []);
}

/** Image sequence settings (Setup) or sequence keys (Animate) of a region or mesh. */
function sequenceUi(app, s, att, setupMode) {
  const doc = app.doc;
  if (setupMode) {
    const seq = att.sequence;
    const toggle = h(
      'label',
      { class: 'check', title: t('Show numbered images (name01, name02, …) one at a time') },
      h('input', {
        type: 'checkbox',
        checked: !!seq,
        onchange: (e) => {
          if (e.target.checked) {
            // "guy-01" is a frame of the sequence "guy-": the frames are named from that base.
            const found = inferSequence(att.image ?? att.name, (n) => !!app.images.get(n));
            if (found) {
              att.image = found.base;
              att.sequence = { count: found.count };
              if (found.start !== 1) att.sequence.start = found.start;
              if (found.digits) att.sequence.digits = found.digits;
              if (found.setup) att.sequence.setup = found.setup;
            } else att.sequence = { count: 2 };
          } else {
            // Back to a single image: the frame that was showing.
            const shown = sequenceFrameName(att, att.sequence.setup ?? 0);
            delete att.sequence;
            if (app.images.get(shown)) att.image = shown;
          }
          app.changed();
        },
      }),
      ' ' + t('Image sequence'),
    );
    if (!seq) return h('div', { class: 'buttons' }, toggle);
    const set = (key, v, def) => {
      if (v === def) delete seq[key];
      else seq[key] = v;
      app.changed();
    };
    const count = seq.count ?? 1;
    const frames = Array.from({ length: count }, (_, i) => sequenceFrameName(att, i));
    const found = frames.filter((n) => app.images.get(n)).length;
    return [
      h('div', { class: 'buttons' }, toggle),
      h(
        'div',
        { class: 'grid' },
        row(t('Frames'), dragValue(count, (v) => set('count', Math.max(1, Math.round(v)), undefined), { speed: 0.1, min: 1, decimals: 0 })),
        row(t('Start'), dragValue(seq.start ?? 1, (v) => set('start', Math.round(v), 1), { speed: 0.1, min: 0, decimals: 0 })),
        row(t('Digits'), dragValue(seq.digits ?? 0, (v) => set('digits', Math.max(0, Math.round(v)), 0), { speed: 0.05, min: 0, max: 8, decimals: 0 })),
        row(t('Setup frame'), dragValue(seq.setup ?? 0, (v) => set('setup', Math.min(count - 1, Math.max(0, Math.round(v))), 0), { speed: 0.1, decimals: 0 })),
        row(t('Images'), t('{first} … {last} ({found} of {count} found)', { first: frames[0], last: frames.at(-1), found, count })),
      ),
    ];
  }
  if (!att.sequence) return null;
  const anim = app.currentAnimation();
  if (!anim) return null;
  const time = Math.round(app.time * FPS) / FPS;
  const keys = sequenceKeys(app, s, att) ?? [];
  let current = null;
  let delay = 0;
  for (const k of keys) {
    if ((k.time ?? 0) > time + 1e-6) break;
    current = k;
    delay = k.delay ?? delay;
  }
  const state = { mode: current?.mode ?? 'hold', index: current?.index ?? 0, delay: delay || 1 / FPS };
  const keyed = !!current && Math.abs((current.time ?? 0) - time) < 5e-4;
  const write = (changes) => {
    const v = { ...state, ...changes };
    const list = sequenceKeys(app, s, att, true);
    let k = list.find((x) => Math.abs((x.time ?? 0) - time) < 5e-4);
    if (!k) {
      k = { time };
      list.push(k);
      list.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
    }
    k.time = time;
    if (v.mode === 'hold') delete k.mode;
    else k.mode = v.mode;
    if (v.index) k.index = v.index;
    else delete k.index;
    k.delay = v.delay;
    app.changed();
  };
  return [
    h('strong', null, t('Sequence')),
    h(
      'div',
      { class: 'grid' },
      row(t('Mode'), select(SEQUENCE_MODES.map(([v, l]) => [v, t(l)]), state.mode, (v) => write({ mode: v }))),
      row(t('Frame'), dragValue(state.index, (v) => write({ index: Math.max(0, Math.round(v)) }), { speed: 0.1, min: 0, max: (att.sequence.count ?? 1) - 1, decimals: 0 })),
      row(t('Frame time'), dragValue(state.delay, (v) => write({ delay: Math.max(0, v) }), { speed: 0.001, min: 0, decimals: 3, suffix: ' s' })),
      row('', (() => { const k = iconButton('diamond', { size: 'sm', title: t('Key at frame {frame}', { frame: Math.round(time * FPS) }), onclick: () => write({}) }); k.classList.add('keybtn', keyed ? 'keyed' : 'none'); return k; })(), h('span', { class: 'small weak' }, t('Key at frame {frame}', { frame: Math.round(time * FPS) }))),
    ),
  ];
}
