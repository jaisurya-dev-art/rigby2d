// SPDX-License-Identifier: MIT OR Apache-2.0
// The agent skills in skills/: their examples load in the real loader without losing anything, the
// tools and commands they name exist, and the Python helper agrees with src/core about what is valid.
// When a test here fails after a format change, update the skill.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { COMMANDS } from '../src/cli/main.js';
import { BONE_CHANNELS, SLOT_CHANNELS } from '../src/core/animation.js';
import { autoRig } from '../src/core/autorig.js';
import { classify } from '../src/core/bodyparts.js';
import { ATTACHMENT_TYPES, BLEND_MODES, FORMAT, INHERIT_MODES, Skeleton } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { alphaBounds, layerCenter, layerName } from '../src/editor/pngset.js';
import { unzip } from '../src/editor/zip.js';
import { encodePng } from '../src/mcp/png.js';
import { projectTools } from '../src/mcp/registry.js';
import { Workspace, loadProject } from '../src/mcp/tools.js';

const REPO = path.resolve(fileURLToPath(import.meta.url), '../..');
const SKILLS = path.join(REPO, 'skills');
const SKILL = path.join(SKILLS, 'rigby2d');
const SCRIPT = path.join(SKILL, 'scripts/rigby_file.py');
const read = (file) => fs.readFileSync(path.join(SKILL, file), 'utf8').replaceAll('\r\n', '\n');
const jsonBlocks = (file) => [...read(file).matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
const copy = (o) => JSON.parse(JSON.stringify(o));

const PYTHON = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))']).status === 0);
const python = { skip: PYTHON ? false : 'Python 3.8 or newer is not installed' };
const py = (...args) => {
  const r = spawnSync(PYTHON, ['-B', SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
};
/** Runs Python code with the script imported as `rf` and `input` parsed from stdin; returns what it prints, parsed. */
const inPython = (code, input = null) => {
  const r = spawnSync(PYTHON, ['-B', '-c', `import sys, json\nsys.path.insert(0, sys.argv[1])\nimport rigby_file as rf\ndata = json.load(sys.stdin)\n${code}`, path.dirname(SCRIPT)], { encoding: 'utf8', input: JSON.stringify(input), maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rigby-skill-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A small rig that uses every example's kind of data. */
function sample() {
  return {
    format: FORMAT,
    name: 'sample',
    bones: [{ name: 'root' }, { name: 'a', parent: 0, length: 100 }, { name: 'b', parent: 1, x: 100, length: 100 }, { name: 'target', parent: 0, x: 200 }],
    slots: [
      { name: 'one', bone: 1, attachment: 'hand_open', attachments: [{ name: 'hand_open', width: 8, height: 8 }, { name: 'hand_fist', width: 8, height: 8 }] },
      { name: 'two', bone: 0, attachment: 'arm', attachments: [{ name: 'arm', type: 'mesh', width: 8, height: 8, uvs: [0, 1, 1, 1, 1, 0], triangles: [0, 1, 2], hull: 3, vertices: [0, 0, 8, 0, 8, 8] }] },
      { name: 'three', bone: 0, attachment: 'soft', attachments: [{ name: 'soft', type: 'mesh', image: 'arm', uvs: [0, 1, 1, 1, 1, 0], triangles: [0, 1, 2], hull: 3, weights: [[{ bone: 1, x: 0, y: 0, weight: 1 }], [{ bone: 1, x: 8, y: 0, weight: 0.5 }, { bone: 2, x: 8, y: 0, weight: 0.5 }], [{ bone: 2, x: 8, y: 8, weight: 1 }]] }] },
    ],
    skins: [{ name: 'knight', slots: [{ slot: 0, attachments: [{ name: 'hand_open', image: 'hand_fist', width: 8, height: 8 }] }] }],
    ik: [{ name: 'ik', order: 0, bones: [1, 2], target: 3 }],
    events: [{ name: 'footstep' }],
    images: ['arm', 'hand_fist', 'hand_open'].map((name) => ({ name, width: 8, height: 8 })),
    animations: [
      {
        name: 'x',
        duration: 1,
        bones: [{ bone: 1, rotate: [{ time: 0, value: 0 }, { time: 1, value: 5 }] }],
        slots: [{ slot: 0, attachment: [{ time: 0, value: 'hand_fist' }], color: [{ time: 0, value: [1, 1, 1, 0.5] }] }],
        deform: [{ skin: null, slot: 1, attachment: 'arm', keys: [{ time: 0, value: { offset: 0, vertices: [1, 2] } }] }],
        drawOrder: [{ time: 0, value: [{ slot: 0, offset: 1 }] }],
        ik: [{ constraint: 0, keys: [{ time: 0, value: { mix: 1 } }] }],
        events: [{ time: 0.5, name: 'footstep' }],
      },
    ],
  };
}

/** Every key and value of `part` is also in `whole`. */
function assertKept(part, whole, where) {
  if (part === null || typeof part !== 'object') return assert.deepEqual(whole, part, where);
  if (Array.isArray(part)) assert.equal(whole?.length, part.length, `${where}: length`);
  for (const k of Object.keys(part)) {
    assert.ok(whole && k in whole, `${where}.${k} is not read by Rigby2D`);
    assertKept(part[k], whole[k], `${where}.${k}`);
  }
}

test('skills: every skill has valid front matter, and its links lead somewhere', () => {
  for (const { name: dir } of fs.readdirSync(SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const text = fs.readFileSync(path.join(SKILLS, dir, 'SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
    const front = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(front, `${dir}: front matter`);
    const fields = Object.fromEntries(front[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    assert.match(fields.name, /^[a-z0-9-]{1,64}$/);
    assert.ok(fields.description.length > 40 && fields.description.length <= 1024, `${dir}: description length`);
    assert.doesNotMatch(fields.description, /: |[<>]/, `${dir}: the description must stay plain YAML text`);
    assert.ok(text.split('\n').length < 500, `${dir}: keep SKILL.md short, details go in references/`);
  }
  const files = ['SKILL.md', ...fs.readdirSync(path.join(SKILL, 'references')).map((f) => `references/${f}`)];
  for (const file of files) {
    for (const [, link] of read(file).matchAll(/\]\(([^)#]+)[^)]*\)/g)) if (!link.startsWith('http')) assert.ok(fs.existsSync(path.join(SKILL, path.dirname(file), link)), `${file} links to ${link}`);
    if (file !== 'SKILL.md') assert.ok(read('SKILL.md').includes(file), `SKILL.md mentions ${file}`);
  }
});

test('skills: the examples load, and no key in them is ignored', () => {
  const load = (doc, where) => {
    const sk = Skeleton.fromObject(copy(doc));
    assert.equal(sk.validate(), null, where);
    return sk.toObject();
  };
  const [smallest] = jsonBlocks('SKILL.md');
  assertKept(smallest, load(smallest, 'smallest project'), 'smallest project');

  const isBone = (o) => Array.isArray(o) && o[0].name === 'root';
  const seen = new Set();
  for (const block of jsonBlocks('references/project-json.md')) {
    const doc = sample();
    let kind;
    if (isBone(block)) [kind, doc.bones, doc.slots, doc.skins, doc.ik, doc.animations] = ['bones', block, [], [], [], []];
    else if (block.bone !== undefined) [kind, doc.slots[0]] = ['slot', block];
    else if (block.type === 'mesh') [kind, doc.slots[1].attachments[0]] = ['mesh', block];
    else if (block.slots) [kind, doc.skins] = ['skin', [block]];
    else if (block.target !== undefined) [kind, doc.ik[0]] = ['ik', block];
    else if (block.extra) [kind, doc.extra] = ['extra', block.extra];
    else if (Array.isArray(block) && 'int' in block[0]) [kind, doc.events] = ['events', block];
    else if (Array.isArray(block) && 'width' in block[0]) [kind, doc.images] = ['images', block];
    assert.ok(kind, `an example this test does not know: ${JSON.stringify(block).slice(0, 80)}`);
    seen.add(kind);
    for (const k of Object.keys(doc)) if (Array.isArray(doc[k]) && !doc[k].length) delete doc[k];
    assertKept(doc, load(doc, kind), kind);
  }
  assert.deepEqual([...seen].sort(), ['bones', 'events', 'extra', 'ik', 'images', 'mesh', 'skin', 'slot']);

  const [animation] = jsonBlocks('references/animation.md');
  const doc = { ...sample(), animations: [animation] };
  assertKept(doc, load(doc, 'animation'), 'animation');
});

test('skills: what the text says about bones, meshes, keys and draw order is what the runtime does', () => {
  const blocks = jsonBlocks('references/project-json.md');
  // "hip points up, and its child sits at the tip of the bone."
  const bones = new Pose(Skeleton.fromObject({ bones: blocks[0] }));
  assert.ok(Math.abs(bones.world[2].apply([0, 0])[0]) < 1e-9 && Math.abs(bones.world[2].apply([0, 0])[1] - 420) < 1e-9);
  // The mesh example's bones agree about every shared vertex, so nothing moves in the setup pose.
  const mesh = blocks.find((b) => b.type === 'mesh');
  const rig = new Pose(Skeleton.fromObject({ bones: [{ name: 'a' }, { name: 'b', parent: 0, x: 100 }] }));
  for (const v of mesh.weights) {
    const at = v.map((w) => rig.world[w.bone].apply([w.x, w.y]));
    for (const p of at) assert.deepEqual(p, at[0]);
  }
  // Before a channel's first key: the setup pose. Rotation takes no shortest path.
  const doc = sample();
  doc.ik = [];
  doc.animations[0].bones[0].rotate = [{ time: 0.5, value: 170 }, { time: 1, value: -170 }];
  const sk = Skeleton.fromObject(doc);
  const at = (time) => {
    const pose = new Pose(sk);
    pose.apply(sk, sk.animations[0], time, 1);
    return pose.local[1].rotation;
  };
  assert.equal(at(0.25), 0);
  assert.ok(Math.abs(at(0.75)) < 1e-9);
});

test('skills: the tools, commands and part names they mention exist', async () => {
  const tools = new Set(projectTools(await Workspace.open([tmp])).map((t) => t.name));
  const all = ['SKILL.md', 'references/tools.md', 'references/project-json.md', 'references/animation.md'].map(read).join('\n');
  const column = [...read('references/tools.md').matchAll(/^\| [^|]+ \| ([^|]+) \|/gm)].flatMap((m) => [...m[1].matchAll(/`([a-z_]+)`/g)].map((x) => x[1])).filter((n) => n !== 'psd_file');
  assert.ok(column.length > 25);
  for (const name of column) assert.ok(tools.has(name), `no MCP tool named ${name}`);
  for (const [, name] of all.matchAll(/rigby call ([a-z_]+)/g)) assert.ok(tools.has(name), `no MCP tool named ${name}`);
  const commands = new Set(Object.keys(COMMANDS));
  for (const [, name] of all.matchAll(/`(?:npx )?rigby ([a-z][a-z-]*)/g)) assert.ok(commands.has(name), `no command rigby ${name}`);

  const roles = { Head: ['head', 'neck', 'hair', 'ear'], Face: ['eye', 'pupil', 'brow', 'nose', 'mouth', 'jaw'], Body: ['torso', 'pelvis'], Arm: ['upperarm', 'forearm', 'hand', 'arm'], Leg: ['thigh', 'shin', 'foot', 'leg'], Other: ['tail', 'wing'] };
  for (const [row, expected] of Object.entries(roles)) {
    const names = [...read('references/artwork.md').match(new RegExp(`^\\| ${row} \\| (.+) \\|$`, 'm'))[1].matchAll(/`(\w+)`/g)].map((m) => m[1]);
    for (const n of names) assert.ok(expected.includes(classify(n)?.role), `AutoRig does not read '${n}' as ${row}`);
  }
  for (const n of ['upperarm_l', 'L UpperArm', 'Left Upper Arm']) assert.deepEqual(classify(n), { role: 'upperarm', side: 'l', index: null });
});

test('skills: the batch_edit example runs', async () => {
  const example = jsonBlocks('references/tools.md')[0];
  const file = path.join(tmp, 'batch.json');
  fs.writeFileSync(file, JSON.stringify({ skeleton: { spine: '4.3.0' }, bones: [{ name: 'root' }, { name: 'head', parent: 'root' }] }));
  const tool = projectTools(await Workspace.open([tmp])).find((t) => t.name === 'batch_edit');
  await tool.handler({ ...example, path: file, output: path.join(tmp, 'batch-out.json') });
  const { doc } = await loadProject(path.join(tmp, 'batch-out.json'));
  assert.equal(doc.animations[0].duration, 0.8);
});

test('skills: rigby_file.py knows the same names as src/core', python, () => {
  const lists = inPython('print(json.dumps([rf.FORMAT, rf.ATTACHMENT_TYPES, rf.BLEND_MODES, rf.INHERIT_MODES, list(rf.BONE_CHANNELS), list(rf.SLOT_CHANNELS), sorted(rf.TOP_LEVEL)]))');
  const source = fs.readFileSync(path.join(REPO, 'src/core/model.js'), 'utf8');
  const writer = source.slice(source.indexOf('function writeSkeleton('));
  const top = new Set(['format', 'name', 'bones', 'slots', ...[...writer.matchAll(/\bout\.(\w+) = /g)].map((m) => m[1])]);
  assert.deepEqual(lists, [FORMAT, ATTACHMENT_TYPES, BLEND_MODES, INHERIT_MODES, BONE_CHANNELS, SLOT_CHANNELS, [...top].sort()]);
});

const CHECK = 'print(json.dumps([[c.errors, c.warnings] for c in (rf.Checker(d).run() for d in data)]))';

test('skills: rigby_file.py accepts good projects and names what is wrong in bad ones', python, () => {
  const broken = (change) => {
    const doc = sample();
    change(doc);
    return doc;
  };
  const cases = [
    [/must come after its parent/, (d) => (d.bones[1].parent = 2)],
    [/'parent' must be an index/, (d) => (d.bones[1].parent = 'root')],
    [/name 'a' is used twice/, (d) => (d.bones[2].name = 'a')],
    [/'bone' is 9, but there are only 4/, (d) => (d.slots[0].bone = 9)],
    [/a region needs 'width'/, (d) => delete d.slots[0].attachments[0].width],
    [/not in time order/, (d) => d.animations[0].bones[0].rotate.reverse()],
    [/needs a 'duration'/, (d) => delete d.animations[0].duration],
    [/'value' must be a list of 2 numbers/, (d) => (d.animations[0].bones[0].translate = [{ time: 0, value: 4 }])],
    [/uses a vertex that does not exist/, (d) => (d.slots[1].attachments[0].triangles = [0, 1, 7])],
    [/vertices need 6/, (d) => d.slots[1].attachments[0].vertices.pop()],
    [/second bone must be a child/, (d) => (d.ik[0].bones = [2, 1])],
  ];
  const results = inPython(CHECK, [sample(), ...cases.map(([, change]) => broken(change))]);
  assert.deepEqual(results[0], [[], []]);
  cases.forEach(([pattern], i) => assert.match(results[i + 1][0].join('\n'), pattern));
  const warned = [
    [/unknown key 'zoom'/, (d) => (d.zoom = 1)],
    [/no 'attachment', so it starts empty/, (d) => delete d.slots[0].attachment],
    [/shows 'gone'/, (d) => (d.slots[0].attachment = 'gone')],
    [/not defined in 'events'/, (d) => (d.events = [])],
    [/after the animation's end/, (d) => (d.animations[0].duration = 0.6)],
    [/read as linear/, (d) => (d.animations[0].bones[0].rotate[0].curve = 'easeIn')],
    [/target follows its own chain/, (d) => (d.bones[3].parent = 2)],
  ];
  inPython(CHECK, warned.map(([, change]) => broken(change))).forEach(([errors, warnings], i) => {
    assert.deepEqual(errors, []);
    assert.match(warnings.join('\n'), warned[i][0]);
  });
});

test('skills: rigby_file.py never passes a project the loader refuses, and never crashes', python, () => {
  // Every value of the sample replaced by wrong ones, one at a time.
  const variants = [];
  const visit = (node, keys) => {
    for (const k of Object.keys(node)) {
      for (const wrong of [null, 'text', -1, 1.5, 99, [], {}, [null], [{}], true]) {
        const doc = sample();
        keys.reduce((o, key) => o[key], doc)[k] = wrong;
        variants.push({ doc, where: [...keys, k].join('.') });
      }
      if (node[k] && typeof node[k] === 'object') visit(node[k], [...keys, k]);
    }
  };
  visit(sample(), []);
  assert.ok(variants.length > 1000);
  const results = inPython(CHECK, variants.map((v) => v.doc));
  let refused = 0;
  const missed = [];
  variants.forEach(({ doc, where }, i) => {
    let problem;
    try {
      problem = Skeleton.fromObject(copy(doc)).validate();
    } catch (e) {
      problem = e.message;
    }
    if (!problem) return;
    refused++;
    const value = JSON.stringify(where.split('.').reduce((o, k) => o?.[k], doc));
    if (!results[i][0].length) missed.push(`${where} = ${value}: ${problem}`);
  });
  assert.deepEqual(missed, [], 'Rigby2D refuses these and the script says nothing');
  assert.ok(refused > 300);
});

test('skills: rigby_file.py builds a project from PNG layers as the editor does, and AutoRig rigs it', python, async () => {
  const [W, H] = [200, 400];
  const parts = { torso: [70, 120, 60, 120], head: [70, 30, 60, 80], upperarm_l: [130, 125, 20, 60], forearm_l: [130, 180, 20, 60], hand_l: [128, 236, 24, 20], thigh_l: [102, 235, 25, 75], shin_l: [102, 305, 25, 75], foot_l: [102, 375, 40, 25] };
  const art = path.join(tmp, 'art');
  fs.mkdirSync(art);
  const layers = Object.entries(parts).map(([name, [x0, y0, w, h]], i) => {
    const data = new Uint8Array(W * H * 4);
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.set([(x * 7) & 255, (y * 5) & 255, i * 30, (x + y) % 3 ? 255 : 90], (y * W + x) * 4);
    const file = `${i + 1}_${name}.png`;
    fs.writeFileSync(path.join(art, file), encodePng({ width: W, height: H, data }));
    return { file, name, bounds: alphaBounds(data, W, H) };
  });
  const out = path.join(tmp, 'hero.rigby');
  const made = py('layers', art, out);
  assert.equal(made.code, 0, made.out);
  const p = await loadProject(out);
  assert.deepEqual(p.doc.slots.map((s) => s.name), layers.map((l) => l.name));
  layers.forEach((l, i) => {
    assert.equal(layerName(l.file), l.name);
    const a = p.doc.slots[i].attachments[0];
    assert.deepEqual([a.offset.x, a.offset.y], layerCenter(l.bounds, W, H));
    assert.deepEqual([a.width, a.height], [l.bounds.width, l.bounds.height]);
  });
  const validate = projectTools(await Workspace.open([tmp])).find((t) => t.name === 'validate_project');
  const report = await validate.handler({ path: out });
  assert.deepEqual([report.valid ?? report.structuredContent?.valid, p.images.length], [true, layers.length]);
  const rig = autoRig(p.doc, () => null);
  for (const bone of ['head', 'upperarm_l', 'forearm_l', 'thigh_l', 'shin_l']) assert.ok(p.doc.boneIndex(bone) !== null, `${bone}: ${JSON.stringify(rig.warnings)}`);

  // Never over an existing file, unless asked.
  assert.equal(py('layers', art, out).code, 1);
  assert.equal(py('layers', art, out, '--force').code, 0);
});

test('skills: rigby_file.py unpacks and packs a project without changing it', python, () => {
  const source = path.join(REPO, 'branding/rigbytron/rigbytron.rigby');
  const [folder, out] = [path.join(tmp, 'robot'), path.join(tmp, 'robot.rigby')];
  assert.equal(py('unpack', source, folder).code, 0);
  assert.equal(py('pack', folder, out).code, 0);
  const [a, b] = [source, out].map((f) => unzip(new Uint8Array(fs.readFileSync(f))));
  assert.deepEqual([...b.keys()].sort(), [...a.keys()].sort());
  for (const [name, bytes] of a) assert.ok(Buffer.from(bytes).equals(Buffer.from(b.get(name))), name);

  // A project with errors is not written.
  const project = path.join(folder, 'project.json');
  const doc = JSON.parse(fs.readFileSync(project, 'utf8'));
  doc.bones[1].parent = 9999;
  fs.writeFileSync(project, JSON.stringify(doc));
  const bad = py('pack', folder, path.join(tmp, 'bad.rigby'));
  assert.equal(bad.code, 1);
  assert.match(bad.out, /nothing was written/);
  assert.ok(!fs.existsSync(path.join(tmp, 'bad.rigby')));
});
