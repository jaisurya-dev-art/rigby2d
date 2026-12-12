// SPDX-License-Identifier: MIT OR Apache-2.0
// Screenshot checks for the documentation. Start npm run web:dev first and set RIGBY_URL
// for a non-default port. Review test/ui/shots/docs before copying to docs/images.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('./shots/docs/', import.meta.url));
fs.mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
const errors = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(18000);
await page.addInitScript(() => {
  localStorage.setItem('rigby.nudges', JSON.stringify({ share: { done: true }, star: { done: true }, fund: { done: true } }));
  localStorage.setItem('rigby.welcomed.v2', '1');
  localStorage.setItem('rigby2d.whatsnew.seen', '0.6');
  localStorage.setItem('rigby.prefs', JSON.stringify({ 'interface.language': 'en', 'general.welcome': false }));
});
async function ready() {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
}
async function shot(name, clip) {
  await ready();
  assert.deepEqual(errors, []);
  assert.equal(await page.locator('.nudge, .wn-backdrop').count(), 0, 'Unrelated popup covering ' + name);
  await page.screenshot({ path: dir + name + '.jpg', quality: 93, animations: 'disabled', clip });
  console.log('OK', name);
}
async function demo(id, mode, time) {
  await page.evaluate(async ({ id, mode, time }) => {
    const { app } = window.rigby;
    await app.openDemo(id, false);
    if (!app.doc.slots.length || !app.path?.includes(id)) throw Error(app.statusText());
    app.playing = false;
    app.mode = mode;
    app.time = time;
    app.showBones = true;
    app.deselect();
    app.frameRequest = true;
    app.changed();
  }, { id, mode, time });
  await ready();
}
async function menu(title, sub, name) {
  await page.locator('[data-title="' + title + '"]').click();
  if (sub) await page.locator('.menubar-popup > .submenu[aria-label="' + sub + '"]').hover();
  await ready();
  const clip = await page.evaluate(() => {
    const rects = [...document.querySelectorAll('.popup')].map((el) => el.getBoundingClientRect());
    if (!rects.length || rects.some((r) => r.right > innerWidth || r.bottom > innerHeight)) throw Error('Menu overflow');
    return { x: 0, y: 0, width: Math.ceil(Math.max(...rects.map((r) => r.right))) + 32, height: Math.ceil(Math.max(...rects.map((r) => r.bottom))) + 30 };
  });
  if (sub) assert.equal(await page.locator('.submenu-popup').count(), 1);
  await shot(name, clip);
  if (sub === 'Bones') {
    const slider = page.getByRole('slider', { name: 'Bone size' });
    await slider.press('ArrowLeft');
    assert.equal(await slider.inputValue(), '0.9');
    await slider.press('ArrowRight');
    assert.equal(await slider.inputValue(), '1');
    await page.locator('.submenu-popup').getByText('All bones', { exact: true }).click();
    assert.equal(await page.evaluate(() => window.rigby.app.boneLinks), 'all');
    await page.locator('.submenu-popup').getByText('Selected branch', { exact: true }).click();
  }
  await page.keyboard.press('Escape');
  await page.mouse.move(1400, 875);
}
try {
  await page.goto(process.env.RIGBY_URL || 'http://localhost:1420/');
  await page.waitForFunction(() => window.rigby?.app);
  await ready();
  await page.keyboard.press('Escape');
  await page.locator('.wn-backdrop, .modal-backdrop').first().waitFor({ state: 'hidden' });
  await demo('mammoth', 'animate', 0.85);
  await shot('editor-overview');
  await page.evaluate(() => {
    const marks = [
      ['#menubar', .17, 1.65], ['.workspaces', .5, 1.8], ['#viewbar', .035, -.65],
      ['#center', .18, .44], ['#tree', .78, .29], ['#properties', .8, .15],
      ['#controls', .2, .5], ['#dopesheet', .57, .55], ['#status', .72, .15],
    ];
    for (const [i, [selector, x, y]] of marks.entries()) {
      const r = document.querySelector(selector).getBoundingClientRect();
      const pin = document.createElement('span');
      pin.className = 'tour-number';
      pin.textContent = i + 1;
      pin.style.cssText = 'position:fixed;z-index:999;transform:translate(-50%,-50%);width:29px;height:29px;display:grid;place-items:center;border:2px solid white;border-radius:50%;color:white;background:#1467cf;font:700 16px system-ui;box-shadow:0 2px 7px #0009';
      pin.style.left = r.left + r.width * x + 'px';
      pin.style.top = r.top + r.height * y + 'px';
      document.body.append(pin);
    }
  });
  await shot('interface-tour');
  await page.evaluate(() => document.querySelectorAll('.tour-number').forEach((el) => el.remove()));
  await demo('nila', 'animate', 0.5);
  await page.evaluate(() => {
    const { app } = window.rigby;
    app.setWorkspace('game');
    app.view.panX += 430;
    app.setStatus('');
    app.select({ bone: app.doc.boneIndex('forearm_r') ?? 3 });
    app.changed();
  });
  await menu('File', 'Export', 'file-menu');
  await menu('Edit', 'Keyframes', 'edit-menu');
  await menu('View', 'Bones', 'view-menu');
  await menu('View', 'Timeline', 'timeline-menu');
  await page.evaluate(() => {
    const { app } = window.rigby;
    app.frameRequest = true;
  });
  await page.evaluate(() => {
    const { app } = window.rigby;
    app.mode = 'setup';
    app.deselect();
  });
  await menu('Tools', null, 'tools-menu');
  await page.evaluate(() => {
    const { app } = window.rigby;
    const slot = app.doc.slotIndex('torso');
    app.select({ slot });
    app.meshEdit = { slot, name: app.doc.slots[slot].attachment, mode: 'vertices', radius: 40, strength: 0.5, subtract: false, selected: null };
    app.changed();
  });
  await ready();
  await page.evaluate(() => window.rigby.viewport.frameSelected());
  await shot('mesh-vertices');
  await page.evaluate(() => {
    const { app } = window.rigby;
    app.meshEdit.mode = 'weights';
    app.changed();
  });
  await shot('mesh-weights');
  await page.evaluate(() => {
    const { app } = window.rigby;
    app.meshEdit = null;
    app.setWorkspace('film');
    app.mode = 'animate';
    app.anim = app.doc.animations.findIndex((a) => a.name === 'promo');
    app.time = 4;
    app.deselect();
    app.frameRequest = true;
    app.changed();
  });
  await ready();
  await page.evaluate(() => {
    const { app, viewport } = window.rigby;
    const f = viewport.outputFrame();
    const quad = app.pose().quads(app.doc).flatMap((q) => q.positions);
    viewport.framePoints([...quad, [f.x0, f.y0], [f.x1, f.y1]], 0.77);
  });
  await shot('film-output');
  await demo('scene', 'animate', 1.1);
  await page.evaluate(() => {
    const { app } = window.rigby;
    const actor = app.doc.scene.actors.find((a) => /nila/i.test(a.name)) ?? app.doc.scene.actors[0];
    app.select({ bone: app.doc.boneIndex(actor.bone) });
    app.changed();
  });
  await shot('scene-editor');
  await demo('rigbytron', 'animate', 0.4);
  await page.evaluate(async () => {
    const { applyTheme, builtInTheme } = await import('/src/editor/themes.js');
    applyTheme(builtInTheme('mantis'));
    window.rigby.app.changed();
  });
  await shot('theme-mantis');
  await page.evaluate(async () => {
    const { applyTheme, builtInTheme, DEFAULT_THEME } = await import('/src/editor/themes.js');
    applyTheme(builtInTheme(DEFAULT_THEME));
  });
  // Build the layered example from the NILA demo at rest. Run the real PSD importer and AutoRig.
  await demo('nila', 'setup', 0);
  await page.addScriptTag({ path: 'node_modules/ag-psd/dist/bundle.js' });
  const counts = await page.evaluate(async () => {
    const { app } = window.rigby;
    const { Skeleton } = await import('/src/core/model.js');
    const { Images } = await import('/src/editor/images.js');
    const { importPsd } = await import('/src/editor/io.js');
    const { writePsd } = window.agPsd;
    const doc = app.doc;
    const pose = app.pose();
    const layers = [];
    for (const [i, slot] of doc.slots.entries()) {
      for (const att of slot.attachments) {
        const canvas = app.images.get(att.image);
        if (!canvas) continue;
        let center;
        if (att.type === 'region') center = pose.attachmentWorld(doc, i, att).apply([0, 0]);
        else if (att.type === 'mesh') {
          const { fitAffine } = await import('/src/core/meshgeom.js');
          const xy = pose.worldVertices(doc, i, att);
          const pairs = (v) => Array.from({ length: v.length / 2 }, (_, k) => [v[k * 2], v[k * 2 + 1]]);
          center = fitAffine(pairs(att.uvs), pairs(xy))([0.5, 0.5]);
        } else continue;
        const left = Math.round(center[0] - canvas.width / 2);
        const top = Math.round(-center[1] - canvas.height / 2);
        layers.push({ name: att.image, canvas, left, top, hidden: att.name !== slot.attachment });
      }
    }
    const x = Math.min(...layers.map((l) => l.left));
    const y = Math.min(...layers.map((l) => l.top));
    for (const l of layers) { l.left -= x; l.top -= y; }
    const width = Math.max(...layers.map((l) => l.left + l.canvas.width));
    const height = Math.max(...layers.map((l) => l.top + l.canvas.height));
    const data = writePsd({ width, height, children: layers });
    const fresh = new Skeleton();
    app.images = new Images();
    await importPsd({ name: 'NILA.psd', bytes: new Uint8Array(data) }, fresh, app.images);
    app.loadDocument(fresh, null);
    app.mode = 'setup';
    app.showBones = true;
    app.setStatus('');
    app.changed();
    return [fresh.slots.length, fresh.images.length];
  });
  assert.deepEqual(counts, [72, 72]);
  await shot('psd-imported');
  await page.evaluate(async () => (await import('/src/editor/rigui.js')).openAutoRig(window.rigby.app));
  await ready();
  await page.locator('.autorig-dialog').screenshot({ path: dir + 'autorig-dialog.jpg', quality: 93, animations: 'disabled' });
  await page.locator('[data-tut="autorig:generate"]').click();
  await ready();
  assert.match(await page.locator('#status-text').innerText(), /31 bones, 1 meshes, 4 IK/);
  await shot('autorig-result');

  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.evaluate(async (svg) => {
    const { app } = window.rigby;
    const { Skeleton } = await import('/src/core/model.js');
    const { Images } = await import('/src/editor/images.js');
    const { importSvg } = await import('/src/editor/io.js');
    const fresh = new Skeleton();
    app.images = new Images();
    await importSvg({ name: 'Fox.svg', bytes: new TextEncoder().encode(svg) }, 0, fresh, app.images);
    app.loadDocument(fresh, null);
    app.mode = 'setup';
    app.setWorkspace('game');
    app.showBones = false;
    app.setStatus('');
    app.select({ slot: fresh.slotIndex('Scarf') });
    app.changed();
  }, fs.readFileSync(new URL('../../docs/images/fox.svg', import.meta.url), 'utf8'));
  await ready();
  await page.locator('.order-row[data-group="Ears"]').hover();
  await shot('svg-import');
  const group = page.locator('.order-list');
  const box = await group.boundingBox();
  const tree = await page.locator('#tree').boundingBox();
  assert.ok(box.y >= tree.y && box.y + box.height <= tree.y + tree.height + 1, 'Draw order must fit inside the Tree');
  await shot('slot-group', { x: tree.x, y: box.y - 26, width: tree.width, height: box.height + 30 });
  const eye = page.locator('.order-row[data-group="Ears"] .view-toggle').first();
  await eye.click();
  assert.equal(await page.locator('.order-row[data-group="Ears"] .view-toggle').first().getAttribute('aria-pressed'), 'true');
  await page.locator('.order-row[data-group="Ears"] .view-toggle').first().click();
  await page.mouse.move(1000, 850);
  await page.evaluate(() => {
    const { app } = window.rigby;
    const slot = app.doc.slotIndex('Left ear');
    app.select({ slot });
    app.vectorTool.command({ slot, op: 'start' });
    app.vectorTool.selectAll();
    app.changed();
  });
  await page.locator('.vector-tools').waitFor({state: 'visible'});
  await shot('svg-edit');
  await page.evaluate(() => {
    const { app } = window.rigby;
    app.vectorTool.command({ slot: app.sel.slot, op: 'finish' });
    app.deselect();
    app.doc.bones[0].setup.rotation = 12;
    app.frameRequest = true;
    app.changed();
  });
  await ready();
  const download = page.waitForEvent('download');
  await page.evaluate(() => window.rigby.app.exportPoseSvg());
  const file = await download;
  assert.match(file.suggestedFilename(), /-pose\.svg$/);
  const svg = fs.readFileSync(await file.path(), 'utf8');
  assert.match(svg, /data:image\/svg\+xml/);
  const art = await browser.newPage({ viewport: { width: 660, height: 580 }, deviceScaleFactor: 1.5 });
  await art.setContent('<body style="margin:0;background:#eef3f6;display:grid;place-items:center;height:100vh"><img style="max-height:510px" src="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '"></body>');
  await art.locator('img').evaluate((img) => img.decode());
  await art.screenshot({ path: dir + 'pose-export.jpg', quality: 95 });
  await art.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await demo('nila', 'setup', 0);
  await page.evaluate(async () => {
    const { app } = window.rigby;
    const { layoutStates, machinesOf } = await import('/src/editor/machineedit.js');
    const { starterMachine } = await import('/src/editor/playstarter.js');
    const m = starterMachine(app.doc.animations.map((a) => a.name));
    for (const l of m.layers) layoutStates(l);
    machinesOf(app.doc).push(m);
    app.setWorkspace('game');
    app.showBones = false;
    app.playMode.toggle();
    app.changed();
  });
  await ready();
  await page.keyboard.press('Digit1');
  await page.waitForSelector('#app.play-mode');
  await shot('play-mode');
  await page.evaluate(() => {
    const { app, dock } = window.rigby;
    app.playMode.stop();
    app.mode = 'animate';
    dock.open('machine');
    app.changed();
  });
  await ready();
  const splitter = await page.locator('#split-bottom').boundingBox();
  await page.mouse.move(500, splitter.y + 2);
  await page.mouse.down();
  await page.mouse.move(500, 375, { steps: 5 });
  await page.mouse.up();
  await page.evaluate(() => {
    const { app, machineUi } = window.rigby;
    app.frameRequest = true;
    machineUi.selectItem({ kind: 'state', name: 'idle' });
    app.changed();
  });
  await shot('state-machine-panel');
  await page.evaluate(() => {
    const { app, machineUi } = window.rigby;
    machineUi.preview.start(app.doc, machineUi.selectedMachine(), app.version);
    app.changed();
  });
  await page.waitForFunction(() => window.rigby.machineUi.preview.on);
  await page.evaluate(() => window.rigby.machineUi.preview.travel('base', 'wave'));
  await page.waitForFunction(() => window.rigby.machineUi.preview.pose);
  await page.evaluate(async () => { for (let i = 0; i < 15; i++) await new Promise(requestAnimationFrame); });
  await shot('state-machine-preview');

} finally {
  await browser.close();
}
