import assert from 'node:assert/strict';
import { test } from 'node:test';

import { listConstraints } from '../src/core/constraintdata.js';
import { invalidateConstraints } from '../src/core/constraints.js';
import { VERSION_FIELD as V, readSkeletonJson, writeSkeletonJson } from '../src/core/interop.js';
import { Skeleton } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { LIMB_DEFAULTS, buildLimb, findLimbs, limbOf, planLimb, removeLimb } from '../src/editor/limbdepth.js';

// An arm pointing right from the shoulder: upper arm (100 long), forearm (100 long) and a hand, with
// a torso behind it. The forearm is drawn under the sleeve of the upper arm (upper on top), and
// there is an elbow piece and a cuff.
const rig = ({ upperOnTop = true, wrist = false } = {}) =>
  readSkeletonJson({
    skeleton: { [V]: '4.3.0' },
    bones: [
      { name: 'root' },
      { name: 'torso', parent: 'root' },
      { name: 'upper_arm', parent: 'torso', length: 100 },
      { name: 'forearm', parent: 'upper_arm', x: 100, length: 100 },
      { name: 'hand', parent: 'forearm', x: 100, length: 30 },
    ],
    slots: [
      { name: 'body', bone: 'torso', attachment: 'body' },
      ...(wrist ? [{ name: 'wrist', bone: 'forearm', attachment: 'wrist' }] : []),
      ...(upperOnTop
        ? [
            { name: 'forearm', bone: 'forearm', attachment: 'forearm' },
            { name: 'elbow', bone: 'forearm', attachment: 'elbow' },
            { name: 'sleeve', bone: 'upper_arm', attachment: 'sleeve' },
          ]
        : [
            { name: 'sleeve', bone: 'upper_arm', attachment: 'sleeve' },
            { name: 'forearm', bone: 'forearm', attachment: 'forearm' },
            { name: 'elbow', bone: 'forearm', attachment: 'elbow' },
          ]),
      { name: 'cuff', bone: 'forearm', attachment: 'cuff' },
      { name: 'hand', bone: 'hand', attachment: 'hand' },
    ],
    skins: [
      {
        name: 'default',
        attachments: {
          body: { body: { width: 80, height: 200 } },
          ...(wrist ? { wrist: { wrist: { x: 92, width: 20, height: 22 } } } : {}),
          sleeve: { sleeve: { x: 50, width: 110, height: 40 } },
          forearm: { forearm: { x: 50, width: 100, height: 30 } },
          elbow: { elbow: { width: 30, height: 30 } },
          cuff: { cuff: { x: 100, width: 10, height: 30 } },
          hand: { hand: { x: 15, width: 30, height: 30 } },
        },
      },
    ],
  }).skeleton;

/** The arm's plan, layered inside the limb only (not in front of the body: tested on its own). */
const inside = (sk) => ({ ...planLimb(sk, sk.boneIndex('upper_arm')), front: false });

/**
 * Where a joint `span` along a limb `r` thick lands, fully toward the camera: the joints come
 * together by the cosine (the round ends around them keep their shape, `r` is not needed).
 */
function tube(span, r) {
  void r;
  return span * Math.cos((LIMB_DEFAULTS.angle * Math.PI) / 180);
}

const slot = (sk, name) => sk.slots.findIndex((s) => s.name === name);

/** The pose with the limb's control moved by `dx`, `dy` from where it rests. */
function posed(sk, limb, dx = 0, dy = 0) {
  const c = sk.boneIndex(limb.control);
  const setup = sk.bones[c].setup;
  const saved = { ...setup };
  sk.bones[c].setup = { ...setup, x: limb.rest[0] + dx, y: limb.rest[1] + dy };
  invalidateConstraints(sk);
  const pose = new Pose(sk);
  sk.bones[c].setup = saved;
  invalidateConstraints(sk);
  return pose;
}

/** World x range of a slot's shown picture in `pose`. */
function span(sk, pose, name) {
  const s = slot(sk, name);
  const v = pose.worldVertices(sk, s, sk.attachment(s, pose.attachment[s]));
  const xs = v.filter((_, i) => i % 2 === 0);
  const ys = v.filter((_, i) => i % 2 === 1);
  return { x0: Math.min(...xs), x1: Math.max(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

test('a limb is found from its upper bone, with each part in its role', () => {
  const sk = rig();
  const limb = planLimb(sk, sk.boneIndex('upper_arm'));
  assert.equal(limb.kind, 'arm');
  assert.deepEqual([limb.upper, limb.lower, limb.end], ['upper_arm', 'forearm', 'hand']);
  const roles = Object.fromEntries(limb.parts.map((p) => [p.slot, p.role]));
  assert.deepEqual(roles, { forearm: 'lower', elbow: 'joint', sleeve: 'upper', cuff: 'cuff', hand: 'end' });
  assert.equal(planLimb(sk, sk.boneIndex('hand')), null, 'a bone without a lower limb is not a limb');
  assert.deepEqual(findLimbs(sk).map((l) => l.upper), ['upper_arm']);
});

test('building adds a control, two sliders, copies of the upper parts, and keeps the rest pose', () => {
  const sk = rig();
  const before = new Pose(sk);
  const handBefore = [before.world[sk.boneIndex('hand')].tx, before.world[sk.boneIndex('hand')].ty];
  const limb = buildLimb(sk, inside(sk));
  assert.ok(sk.boneIndex(limb.control) >= 0);
  assert.deepEqual(limb.copies, ['forearm-over', 'sleeve-over', 'forearm-over2', 'hand-over'], 'the forearm over the hand, the sleeve over both, the inside of the sleeve, the hand out in front');
  assert.ok(slot(sk, 'hand-over') > slot(sk, 'forearm'), 'the hand out of its sleeve is drawn over it');
  assert.equal(new Pose(sk).color[slot(sk, 'hand-over')][3], 0, 'and hidden at rest');
  assert.ok(slot(sk, 'forearm-over') > slot(sk, 'hand') && slot(sk, 'sleeve-over') > slot(sk, 'forearm-over'));
  const sliders = listConstraints(sk).filter((c) => c.type === 'slider').map((c) => c.name);
  assert.deepEqual(sliders, [limb.constraint, limb.upperConstraint]);
  assert.equal(limbOf(sk, sk.boneIndex('forearm')).name, limb.name, 'the lower bone finds the limb too');
  // The lower limb now sits above the sleeve, and the copy above both.
  assert.ok(slot(sk, 'forearm') > slot(sk, 'sleeve') && slot(sk, 'sleeve-over') > slot(sk, 'cuff'));
  // At rest nothing moves: the copy shows (the sleeve was on top) and covers the forearm as before.
  const rest = posed(sk, limb);
  assert.equal(rest.color[slot(sk, 'sleeve-over')][3], 1);
  const h = sk.boneIndex('hand');
  assert.ok(Math.abs(rest.world[h].tx - handBefore[0]) < 1e-6 && Math.abs(rest.world[h].ty - handBefore[1]) < 1e-6);
  const f = span(sk, rest, 'forearm');
  assert.ok(Math.abs(f.x0 - 100) < 1e-3 && Math.abs(f.x1 - 200) < 1e-3);
});

test('the control swings the forearm: foreshortened, the hand closer and bigger toward the camera', () => {
  const sk = rig();
  const limb = buildLimb(sk, inside(sk));
  const rest = span(sk, posed(sk, limb), 'forearm');
  const toward = posed(sk, limb, limb.reach);
  const near = span(sk, toward, 'forearm');
  const cos = Math.cos((LIMB_DEFAULTS.angle * Math.PI) / 180);
  assert.ok(Math.abs(near.x1 - (100 + tube(100, 15))) < 0.5, `the forearm is foreshortened (${near.x1})`);
  assert.ok(Math.abs(near.x0 - rest.x0) < 1e-3, 'it still starts at the elbow');
  assert.ok(near.h > rest.h, 'the near end is wider');
  const h = sk.boneIndex('hand');
  assert.ok(Math.abs(toward.world[h].tx - (100 + tube(100, 15))) < 0.5, 'the hand rides on the forearm');
  assert.ok(Math.hypot(toward.world[h].c, toward.world[h].d) > 1.08, 'and grows toward the camera');
  const along = Math.hypot(toward.world[h].a, toward.world[h].b);
  const across = Math.hypot(toward.world[h].c, toward.world[h].d);
  assert.ok(along < across - 0.1 && along > 0.8, 'and keeps most of its length, foreshortened a little along the arm');
  assert.equal(toward.color[slot(sk, 'sleeve-over')][3], 0, 'the forearm comes in front of the sleeve');
  assert.ok(toward.color[slot(sk, 'cuff')][3] > 0.99, 'the cuff shows when the forearm points at the camera');
  const deep = (pose) => { const c = span(sk, pose, 'cuff'); return c.x1 - c.x0; };
  const half = posed(sk, limb, limb.reach * 0.3);
  assert.ok(deep(half) > 0.5 && deep(half) < deep(toward) * 0.8, `the cuff opens up from a flat line (${deep(half)} of ${deep(toward)})`);
  const away = posed(sk, limb, -limb.reach);
  assert.ok(span(sk, away, 'forearm').h < rest.h, 'the far end is narrower');
  assert.ok(Math.hypot(away.world[h].c, away.world[h].d) < 0.92, 'the hand shrinks away');
  assert.equal(away.color[slot(sk, 'sleeve-over')][3], 1, 'the sleeve covers the forearm behind it');
  assert.equal(away.color[slot(sk, 'forearm-over')][3], 1, 'and the forearm covers the hand behind it');
  assert.equal(toward.color[slot(sk, 'forearm-over')][3], 0);
  assert.equal(away.color[slot(sk, 'cuff')][3], 0);
  // The elbow piece stays round: it keeps its size, whichever way the forearm swings.
  const e0 = span(sk, posed(sk, limb), 'elbow');
  const e1 = span(sk, toward, 'elbow');
  assert.ok(Math.abs(e1.x1 - e1.x0 - (e0.x1 - e0.x0)) < 1e-3 && Math.abs(e1.h - e0.h) < 1e-3);
});

test('a mesh weighted a little to the limb is not part of it, one weighted mostly to it is', () => {
  const sk = rig();
  const torso = sk.boneIndex('torso');
  const upper = sk.boneIndex('upper_arm');
  // A body bent a little by the arm (as a torso bound to the shoulders is), and a sleeve bound
  // half to the arm and a little less to the body.
  const mesh = (name, weights) => ({
    name,
    type: 'mesh',
    image: name,
    uvs: [0, 0, 1, 0, 1, 1],
    triangles: [0, 1, 2],
    hull: 3,
    width: 10,
    height: 10,
    weights: weights.map((list) => list.map(([bone, weight]) => ({ bone, x: 0, y: 0, weight }))),
  });
  const body = sk.slots[slot(sk, 'body')];
  body.attachments = [mesh('body', [[[torso, 0.9], [upper, 0.1]], [[torso, 1]], [[torso, 0.7], [upper, 0.3]]])];
  const sleeve = sk.slots[slot(sk, 'sleeve')];
  sleeve.attachments = [mesh('sleeve', [[[upper, 0.6], [torso, 0.4]], [[upper, 0.6], [torso, 0.4]], [[upper, 0.4], [torso, 0.6]]])];
  const roles = Object.fromEntries(planLimb(sk, upper).parts.map((p) => [p.slot, p.role]));
  assert.equal(roles.body, undefined, 'the body stays out');
  assert.equal(roles.sleeve, 'upper', 'the sleeve is in');
});

test('a bare forearm shows no sleeve opening, a sleeve does, and the setting decides', () => {
  const bare = rig();
  // No cuff: a bare forearm and a hand.
  bare.removeSlot(slot(bare, 'cuff'));
  const plan = planLimb(bare, bare.boneIndex('upper_arm'));
  assert.equal(plan.opening, false, 'a bare forearm has no opening');
  const insides = (sk, limb) => limb.copies.filter((n) => sk.slots[slot(sk, n)].color[0] < 0.5);
  assert.deepEqual(insides(bare, buildLimb(bare, { ...plan, front: false })), [], 'no dark inside copy');
  const sleeved = rig();
  const withCuff = planLimb(sleeved, sleeved.boneIndex('upper_arm'));
  assert.equal(withCuff.opening, true, 'a forearm with a cuff is a sleeve');
  const shown = rig();
  assert.equal(insides(shown, buildLimb(shown, { ...withCuff, front: false })).length, 1, 'on: the inside of the sleeve');
  assert.equal(insides(sleeved, buildLimb(sleeved, { ...withCuff, opening: false, front: false })).length, 0, 'turned off: none');
});

test('a hand bound partly to the forearm stays on the wrist as the forearm swings', () => {
  const sk = rig();
  const fore = sk.boneIndex('forearm');
  const hand = sk.boneIndex('hand');
  // A hand mesh whose wrist vertex is bound half to the forearm, half to the hand (as skinned
  // characters are), its fingertip to the hand alone.
  const s = slot(sk, 'hand');
  sk.slots[s].attachments = [{
    name: 'hand',
    type: 'mesh',
    image: 'hand',
    uvs: [0, 0, 1, 0, 1, 1],
    triangles: [0, 1, 2],
    hull: 3,
    width: 30,
    height: 30,
    weights: [
      [{ bone: fore, x: 100, y: 0, weight: 0.5 }, { bone: hand, x: 0, y: 0, weight: 0.5 }],
      [{ bone: hand, x: 30, y: 10, weight: 1 }],
      [{ bone: hand, x: 30, y: -10, weight: 1 }],
    ],
  }];
  sk.slots[s].attachment = 'hand';
  const limb = buildLimb(sk, inside(sk));
  const toward = posed(sk, limb, limb.reach);
  const att = sk.slots[s].attachments[0];
  const v = toward.worldVertices(sk, s, att);
  const wrist = toward.world[hand];
  assert.ok(Math.hypot(v[0] - wrist.tx, v[1] - wrist.ty) < 1, `the wrist vertex is at the wrist (${v[0]}, ${v[1]} vs ${wrist.tx}, ${wrist.ty})`);
});

test('parts lifted above the upper limb keep their own order', () => {
  // A leg drawn shin, shoe over it, then the thigh over both: the shin and shoe go above the thigh,
  // the shoe still over the shin (which may have a bare foot drawn on it).
  const box = (x, width, height) => ({ x, width, height });
  const sk = readSkeletonJson({
    skeleton: { [V]: '4.2.0' },
    bones: [
      { name: 'root' },
      { name: 'hips', parent: 'root' },
      { name: 'thigh', parent: 'hips', length: 100 },
      { name: 'shin', parent: 'thigh', x: 100, length: 100 },
      { name: 'foot', parent: 'shin', x: 100, length: 30 },
    ],
    slots: [
      { name: 'body', bone: 'hips', attachment: 'body' },
      { name: 'shin', bone: 'shin', attachment: 'shin' },
      { name: 'shoe', bone: 'foot', attachment: 'shoe' },
      { name: 'thigh', bone: 'thigh', attachment: 'thigh' },
    ],
    skins: [{ name: 'default', attachments: { body: { body: box(0, 80, 200) }, shin: { shin: box(50, 100, 30) }, shoe: { shoe: box(15, 30, 30) }, thigh: { thigh: box(50, 110, 40) } } }],
  }).skeleton;
  buildLimb(sk, { ...planLimb(sk, sk.boneIndex('thigh')), front: false });
  assert.ok(slot(sk, 'thigh') < slot(sk, 'shin'), 'the shin is above the thigh');
  assert.ok(slot(sk, 'shin') < slot(sk, 'shoe'), 'the shoe is still over the shin');
});

test('the elbow or knee piece caps the upper limb as it swings at the camera', () => {
  const sk = rig();
  const limb = buildLimb(sk, inside(sk));
  const rest = span(sk, posed(sk, limb), 'elbow');
  const ends = [limb.reach, -limb.reach].map((dy) => posed(sk, limb, 0, dy));
  const sizes = ends.map((pose) => span(sk, pose, 'elbow').h / rest.h);
  // It grows with the upper limb's end as that comes at the camera, and going away keeps its size
  // (as wide as the forearm it still joins).
  assert.ok(Math.max(...sizes) > 1.05 && Math.abs(Math.min(...sizes) - 1) < 1e-6, `elbow sizes ${sizes}`);
  // Toward the camera it is drawn over the upper limb, as at rest, so the end of the sleeve
  // never shows as a flat edge across it.
  const toward = ends[sizes.indexOf(Math.max(...sizes))];
  const topOf = (att) => Math.max(...sk.slots.map((x, i) => (toward.attachment[i] === att && toward.color[i][3] > 0.5 ? i : -1)));
  assert.ok(topOf('elbow') > topOf('sleeve'), 'the elbow is over the sleeve');
});

test('an arm drawn with the forearm on top keeps it on top at rest and hides it behind when away', () => {
  const sk = rig({ upperOnTop: false });
  const limb = buildLimb(sk, inside(sk));
  assert.equal(posed(sk, limb).color[slot(sk, 'sleeve-over')][3], 0, 'at rest the copy is hidden: the forearm stays on top');
  assert.equal(posed(sk, limb, -limb.reach).color[slot(sk, 'sleeve-over')][3], 1);
});

test('the y of the control swings the upper arm: the forearm keeps its length and direction', () => {
  const sk = rig();
  const limb = buildLimb(sk, inside(sk));
  const pose = posed(sk, limb, 0, limb.reach);
  const cos = Math.cos((LIMB_DEFAULTS.angle * Math.PI) / 180);
  const far = 1 + LIMB_DEFAULTS.perspective * Math.sin((LIMB_DEFAULTS.angle * Math.PI) / 180);
  assert.ok(Math.abs(span(sk, pose, 'sleeve').x1 - (tube(100, 20) + 5 * far)) < 0.5, 'the sleeve shortens to the elbow, its end past the elbow keeps its length');
  const f = span(sk, pose, 'forearm');
  assert.ok(Math.abs(f.x0 - tube(100, 20)) < 0.5 && Math.abs(f.x1 - f.x0 - 100) < 0.5, 'the forearm starts at the new elbow, full length');
  const h = sk.boneIndex('hand');
  assert.ok(Math.abs(pose.world[h].tx - (tube(100, 20) + 100)) < 0.5, 'and the hand comes along');
});

test('the swing holds in any pose: a forearm bent down hangs from the shortened elbow', () => {
  const sk = rig();
  const limb = buildLimb(sk, inside(sk));
  // An animator bends the elbow 90° down; the upper arm then swings at the camera.
  const f = sk.boneIndex('forearm');
  sk.bones[f].setup = { ...sk.bones[f].setup, rotation: -90 };
  const pose = posed(sk, limb, 0, limb.reach);
  const cos = Math.cos((LIMB_DEFAULTS.angle * Math.PI) / 180);
  const fa = span(sk, pose, 'forearm');
  assert.ok(Math.abs(fa.h - 100) < 0.5, 'the forearm still hangs its full length');
  assert.ok(Math.abs((fa.x0 + fa.x1) / 2 - tube(100, 20)) < 0.5, 'below the elbow, now near the shoulder');
});

test('an upper arm drawn under the forearm comes in front when it swings at the camera', () => {
  const sk = rig({ upperOnTop: false });
  const limb = buildLimb(sk, inside(sk));
  const over = limb.copies.filter((n) => n.startsWith('sleeve-over'));
  assert.equal(over.length, 2, 'one copy for each swing');
  const shownIn = (pose) => over.some((n) => pose.color[slot(sk, n)][3] > 0);
  assert.equal(shownIn(posed(sk, limb)), false);
  assert.equal(shownIn(posed(sk, limb, 0, limb.reach)), true);
  assert.equal(shownIn(posed(sk, limb, 0, -limb.reach)), false);
});

test('pointing at the camera, the limb comes in front of the body', () => {
  const sk = rig();
  const limb = buildLimb(sk, planLimb(sk, sk.boneIndex('upper_arm')));
  // Draw the body over the arm and its layering copies (the first two), as a far arm is.
  sk.moveSlot(slot(sk, 'body'), slot(sk, limb.copies[1]));
  const front = (pose) => limb.copies.filter((n) => pose.color[slot(sk, n)][3] > 0 && slot(sk, n) > slot(sk, 'body')).length;
  assert.ok(slot(sk, 'body') < slot(sk, limb.copies.at(-1)), 'the front copies are above the body');
  assert.equal(front(posed(sk, limb)), 0, 'at rest the arm stays behind');
  const up = posed(sk, limb, 0, limb.reach);
  assert.ok(['sleeve', 'forearm', 'hand'].every((n) => limb.copies.some((c) => c.startsWith(n) && up.color[slot(sk, c)][3] > 0 && slot(sk, c) > slot(sk, 'body'))), 'the upper arm at the camera brings the whole arm in front');
  const fore = posed(sk, limb, limb.reach, 0);
  assert.ok(limb.copies.some((c) => c.startsWith('forearm') && fore.color[slot(sk, c)][3] > 0 && slot(sk, c) > slot(sk, 'body')), 'the forearm at the camera comes in front');
  assert.equal(front(posed(sk, limb, -limb.reach, -limb.reach)), 0, 'swinging away it stays behind');
});

test('shading darkens the far side, a rebuild keeps the control, and removing takes it all out', () => {
  const sk = rig();
  const limb = buildLimb(sk, { ...inside(sk), shade: 0.4 });
  const away = posed(sk, limb, -limb.reach);
  assert.ok(away.color[slot(sk, 'forearm')][0] < 0.75, 'the forearm is darker swinging away');
  assert.equal(posed(sk, limb).color[slot(sk, 'forearm')][0], 1);
  const c = sk.boneIndex(limb.control);
  sk.bones[c].setup = { ...sk.bones[c].setup, rotation: 15 };
  const again = buildLimb(sk, { ...limb, angle: 50 });
  assert.equal(again.control, limb.control);
  assert.equal(sk.bones[sk.boneIndex(limb.control)].setup.rotation, 15, 'the control is kept');
  assert.equal(sk.slots.filter((s) => s.name.startsWith('sleeve-over')).length, 1, 'one copy, not two');
  assert.ok(removeLimb(sk, limb.name));
  assert.equal(sk.boneIndex(limb.control), null);
  assert.equal(slot(sk, 'sleeve-over'), -1);
  assert.equal(sk.animations.length, 0);
  assert.equal(listConstraints(sk).length, 0);
});

test('a limb survives the work file and exports as ordinary skeleton data', () => {
  const sk = rig();
  const limb = buildLimb(sk, inside(sk));
  const back = Skeleton.fromObject(JSON.parse(sk.toSnapshot()));
  assert.equal(back.limbs[0].name, limb.name);
  const json = writeSkeletonJson(sk, { version: '4.3' }).json;
  assert.ok(json.constraints.filter((x) => x.type === 'slider').length === 2);
  assert.ok(json.slots.some((s) => s.name === 'sleeve-over'));
  assert.equal(json.limbs, undefined, 'the recipe stays in the work file');
});

/** The pose with the limb's hand handle at (x, y) in the upper arm's space. */
function dragged(sk, limb, x, y) {
  const h = sk.boneIndex(limb.handle);
  const saved = { ...sk.bones[h].setup };
  sk.bones[h].setup = { ...saved, x, y };
  invalidateConstraints(sk);
  const pose = new Pose(sk);
  sk.bones[h].setup = saved;
  invalidateConstraints(sk);
  return pose;
}

test('with drag, the hand follows its handle and comes toward the camera as it nears the elbow', () => {
  const sk = rig();
  const limb = buildLimb(sk, { ...inside(sk), drag: true });
  assert.ok(sk.boneIndex(limb.handle) >= 0 && sk.boneIndex(limb.reachBone) >= 0, 'a handle and a reach bone');
  const h = sk.boneIndex('hand');
  const rest = new Pose(sk);
  assert.ok(Math.abs(rest.world[h].tx - 200) < 1e-3 && Math.abs(rest.world[h].ty) < 1e-3, 'at rest nothing moves');
  const flat = span(sk, rest, 'forearm');
  const least = tube(100, 15);
  for (const d of [90, 70, 50]) {
    if (d < least) continue;
    const pose = dragged(sk, limb, 100 + d, 0);
    assert.ok(Math.abs(pose.world[h].tx - (100 + d)) < 1.5, `the hand lands on the handle at ${d} (${pose.world[h].tx})`);
    assert.ok(span(sk, pose, 'forearm').x1 < flat.x1, 'and the forearm is foreshortened');
  }
  const near = dragged(sk, limb, 100 + least, 0);
  assert.ok(near.color[slot(sk, 'cuff')][3] > 0.99, 'all the way in, the sleeve opening shows');
  const side = dragged(sk, limb, 100, 100);
  assert.ok(Math.abs(side.world[h].tx - 100) < 1e-3 && Math.abs(side.world[h].ty - 100) < 1e-3, 'dragged to the side, the forearm turns to it at full length');
  const dir = (pose) => Math.atan2(pose.world[h].c, pose.world[h].a);
  assert.ok(Math.abs(dir(side) - dir(rest)) < 1e-6, 'and the hand keeps the handle\'s direction instead of turning with the forearm');
  const far = dragged(sk, limb, 260, 0);
  assert.ok(Math.abs(far.world[h].tx - 200) < 1e-3, 'out of reach, the arm stays straight and flat');
  const back = readSkeletonJson(writeSkeletonJson(sk, { version: '4.3' }).json).skeleton;
  const again = (() => {
    const hh = back.boneIndex(limb.handle);
    back.bones[hh].setup = { ...back.bones[hh].setup, x: 160, y: 0 };
    invalidateConstraints(back);
    return new Pose(back);
  })();
  assert.ok(Math.abs(again.world[back.boneIndex('hand')].tx - 160) < 1.5, 'and plays the same after export');
  buildLimb(sk, { ...limb, drag: false });
  assert.ok(sk.boneIndex(limb.handle) === null || sk.boneIndex(limb.handle) < 0, 'turning drag off takes the handle out');
  assert.ok(!listConstraints(sk).some((c) => c.type === 'ik'), 'and its IK');
  removeLimb(sk, limb.name);
  assert.equal(sk.bones.length, 5, 'removing the limb leaves the bones as they were');
});

test('pointing at the camera, you see into the sleeve, and a wrist comes out of it', () => {
  const sk = rig({ wrist: true });
  const plan = inside(sk);
  const roles = Object.fromEntries(plan.parts.map((p) => [p.slot, p.role]));
  assert.equal(roles.wrist, 'wrist', 'a part named wrist is the wrist');
  const limb = buildLimb(sk, plan);
  const inner = limb.copies.find((c) => c.startsWith('forearm-over') && sk.slots[slot(sk, c)].color[0] < 0.5);
  assert.ok(inner, 'a darkened copy of the forearm is the inside');
  const rest = posed(sk, limb);
  assert.equal(rest.color[slot(sk, inner)][3], 0, 'hidden at rest');
  const toward = posed(sk, limb, limb.reach);
  assert.ok(toward.color[slot(sk, inner)][3] > 0.99, 'shown pointing at the camera');
  const hole = span(sk, toward, inner);
  const sleeve = span(sk, toward, 'forearm');
  const mid = (hole.x0 + hole.x1) / 2;
  assert.ok(Math.abs(mid - sleeve.x1) < 2 && hole.x1 - hole.x0 > 5, `an opening centred on the end of the sleeve (${hole.x0}..${hole.x1} in ${sleeve.x0}..${sleeve.x1})`);
  assert.ok(hole.h > sleeve.h && hole.h < sleeve.h * 1.2, 'a little wider than the sleeve, taking in its corners');
  const out = limb.copies.find((c) => c.startsWith('wrist-over'));
  assert.ok(out && toward.color[slot(sk, out)][3] > 0.99 && rest.color[slot(sk, out)][3] === 0, 'the wrist comes out of it only toward the camera');
  assert.ok(slot(sk, out) > slot(sk, inner) && slot(sk, 'hand-over') > slot(sk, out), 'drawn over the inside, under the hand');
});

test('a swing is smooth: nothing shows half see-through, and the round ends keep their shape', () => {
  const sk = rig();
  const limb = buildLimb(sk, planLimb(sk, sk.boneIndex('upper_arm')));
  // Copies switch at once (layer switches): at no point along the swing is one half shown.
  for (let k = 0; k <= 80; k++) {
    const pose = posed(sk, limb, -limb.reach + (2 * limb.reach * k) / 80);
    for (const name of limb.copies) {
      const a = pose.color[slot(sk, name)][3];
      assert.ok(a < 1e-6 || a > 1 - 1e-6, `${name} is ${a} at step ${k}`);
    }
  }
  // Swung part way, the forearm's end around the elbow keeps its shape.
  const before = new Pose(sk);
  const pose = posed(sk, limb, limb.reach * 0.6);
  const f = slot(sk, 'forearm');
  const a = before.worldVertices(sk, f, sk.attachment(f, before.attachment[f]));
  const b = pose.worldVertices(sk, f, sk.attachment(f, pose.attachment[f]));
  for (let i = 0; i < a.length; i += 2) {
    if (a[i] - 100 > 0.01) continue;
    assert.ok(Math.abs(a[i] - b[i]) < 1e-3 && Math.abs(a[i + 1] - b[i + 1]) < 1e-3, 'the elbow end stays round');
  }
});
