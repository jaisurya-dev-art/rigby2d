# Rigby2D for PixiJS

Play Rigby2D skeletons in [PixiJS](https://pixijs.com) 8, on WebGL and WebGPU. Animation runs on
the JavaScript runtime, so characters move exactly as in the editor: meshes, weights, skins, IK,
transform, path, physics and slider constraints, clipping, draw order, two-color tint, events, and
layered tracks with crossfades and queues.

Drawing is PixiJS's own. A skeleton is an ordinary `Container` whose attachments are PixiJS meshes
that go through PixiJS's batcher, so it can share draw calls with your sprites. It also works with
everything a display object does: filters, masks, tint, alpha, blend modes, `getBounds()`, pointer
events, render groups and render textures. A whole character with one atlas page is usually a
single mesh.

## Install

Install PixiJS and Rigby2D in your project:

```sh
npm install pixi.js @rigby2d/pixi-js
```

`pixi.js` is a peer dependency: your app installs and controls its PixiJS version. Import the
package directly in your game.

## Use

Export your character from Rigby2D (*File ▸ Export*): the `.skel` or `.json`, the `.atlas` and its
`.png` pages, in one folder.

```ts
import * as PIXI from 'pixi.js';
import { rigbyPixi, type RigbySkeleton, type SkeletonEvent, type TrackEntry } from '@rigby2d/pixi-js';

const { loadRigby, RigbySkeleton } = rigbyPixi(PIXI);

const app = new PIXI.Application();
await app.init({ width: 960, height: 600, preference: 'webgl' }); // or 'webgpu'
document.body.appendChild(app.canvas);

const data = await loadRigby('assets/hero.skel', 'assets/hero.atlas'); // pages load from the atlas's folder
const hero: RigbySkeleton = new RigbySkeleton(data, { animation: 'idle' });
hero.position.set(400, 550);
hero.scale.set(0.5);
hero.on('event', (entry: TrackEntry, event: SkeletonEvent) => console.log(event.name));
app.stage.addChild(hero);
```

## CDN with a pinned version

For a page without a bundler, import PixiJS and Rigby2D as browser ES modules from jsDelivr. Replace
`<version>` with a published package version so deployments use a fixed release:

```html
<script type="module" src="./main.js"></script>
```

```js
// main.js
import * as PIXI from 'https://cdn.jsdelivr.net/npm/pixi.js@8.22.0/+esm';
import { rigbyPixi } from 'https://cdn.jsdelivr.net/npm/@rigby2d/pixi-js@<version>/+esm';

const { loadRigby, RigbySkeleton } = rigbyPixi(PIXI);
const app = new PIXI.Application();
await app.init({ width: 960, height: 600 });
document.body.appendChild(app.canvas);
const hero = new RigbySkeleton(await loadRigby('./assets/hero.skel', './assets/hero.atlas'), { animation: 'idle' });
app.stage.addChild(hero);
```

The runtime never imports `pixi.js` itself: `rigbyPixi(PIXI)` takes the PixiJS your game loads, so
the package has no imports for the CDN to resolve, and it works with any PixiJS 8 URL. Pass the
same PixiJS you load for the game (a second copy would not share its renderer). This URL works only
once the package is published; until then, use the release files below. To use the standalone
release files instead, download `rigby2d-pixi-<version>.mjs` or the script-tag build
`rigby2d-pixi-<version>.js` from the [latest release](https://github.com/jaisurya-dev-art/rigby2d/releases/latest),
or build them with `npm run build:pixi` (writes `dist-pixi/`). These bundles use the PixiJS instance
provided by your app and do not include PixiJS.

The skeleton's origin (usually between the feet) is at the object's position. Skeleton Y points up
and PixiJS's down; the runtime turns it around for you. Skeletons made from the same loaded data
share it and its textures, so a crowd costs one load.

## Loading

| Function | What it does |
| --- | --- |
| `loadRigby(skeleton, atlas)` | Loads a `.skel` or `.json`, its `.atlas` and the atlas pages through `PIXI.Assets` (aliases or URLs), and returns a promise of `RigbyData`. It is `await PIXI.Assets.load([s, a]); getRigby(s, a)`. |
| `getRigby(skeleton, atlas)` | The `RigbyData` for a skeleton and an atlas you already loaded with `PIXI.Assets.load` / `loadBundle` (aliases or URLs), for projects that manage assets with manifests. `rigbyPixi(PIXI)` registers the `Assets` loaders for `.skel` and `.atlas` (the atlas loader also loads its pages, with each page's filter and premultiplied alpha). The same loaded pair gives the same data; throws if not loaded. |
| `parseRigby(skeleton, atlasText, textures)` | The same from memory: `.skel` bytes, JSON text or parsed JSON, the atlas text, and the page textures (page name → `Texture`, as a `Map`, an object or a function). For your own loaders and bundlers. |

**Using Spine's runtime in the same project.** Both runtimes can load `.atlas` (the file format is the same), and a given file is loaded by one loader only. The `.skel` loaders are interchangeable (both give the bytes). For `.atlas`, this runtime's loader has a low priority, so Spine's wins for a plain `.atlas` and nothing changes for existing Spine assets. Ask for this runtime's with `parser: 'rigby-atlas'` in the asset entry (`{ alias: 'hero-atlas', src: 'hero.atlas', parser: 'rigby-atlas' }`); `loadRigby` does it for you. To register no loaders at all, use `rigbyPixi(PIXI, { loaders: false })` and build the data with `parseRigby`.

`RigbyData` has `skeleton`, `atlas`, `pages`, `animationNames` and `skinNames`.

## RigbySkeleton

`new RigbySkeleton(data, options)`. Options: `animation`, `loop` (true), `skin`, `timeScale` (1),
`autoUpdate` (true), `ticker`, `physicsMovement` (0), `roundPixels` (false), `label`.

| Member | What it does |
| --- | --- |
| `play(name, loop = true, mix = 0, track = 0)` | Plays an animation, crossfading over `mix` seconds. Returns the track entry. |
| `queue(name, loop = true, mix = 0.2, track = 0, delay = null)` | Plays `name` after the current animation on `track`. |
| `stop()` | Clears every track and goes back to the setup pose. |
| `state` | The `AnimationState`: `setAnimation(skeleton, track, name, loop, mix)`, `addAnimation`, `clearTrack`, layered tracks. |
| `timeScale` | Speed of this skeleton's animations (1 = real time). |
| `skin`, `setSkin(name)` | This skeleton's skin (`null` for the default). Each skeleton has its own, even when they share data. |
| `animationNames`, `skinNames` | What the skeleton has. |
| `boneNames`, `hasAnimation(name)`, `hasSkin(name)` | What the skeleton has, by name. |
| `animationDuration(name)` | Length in seconds of an animation, or `null` without it. |
| `isPlaying(name?, track?)` | Whether an animation (or anything, without a name) is playing. Not with WebAssembly. |
| `snapshotTracks()`, `restoreTracks(snapshots)` | What each track plays (name, loop, time, mix, alpha, speed, queue) as plain values, for save files; restoring resumes each animation where it was (a crossfade under way is restored as finished). Not with WebAssembly. |
| `update(seconds)` | Advances, poses and redraws. Called by the ticker unless `autoUpdate` is off. |
| `autoUpdate` | Whether it advances with `PIXI.Ticker.shared` (or the `ticker` option, such as `app.ticker`). Turn it off to drive it yourself. |
| `boneTransform(name)` | `{ x, y, rotation, scaleX, scaleY }` of a bone, in the skeleton's coordinates. |
| `boneGlobal(name)` | Where a bone is on screen (global coordinates). |
| `attachToBone(name, child, { rotate, scale })` | Makes any display object follow a bone: weapons, particles, hit boxes, name tags. It is drawn in front of the skeleton. |
| `detachFromBone(child)` | Stops it following. |
| `physicsMovement` | How strongly moving the object drives physics (hair, cloth). 0 = only the animation does, as in the editor; up to 1 = as if the character itself moved that far. Physics is tuned for animation, so start small (0.05) and only with rigs made to be moved around. |
| `resetPhysics()` | Restarts physics from the current pose, after a teleport. |
| `meshCount` | How many meshes the last update drew with. |
| `skeleton`, `pose`, `data` | The skeleton data, its current pose and the loaded data. |

Events: `'start'`, `'end'` and `'complete'` (with the track entry) and `'event'` (entry, event with
`name`, `int`, `float`, `string`, `audio`, `volume`, `balance`).

### State machines

```js
const machine = hero.useStateMachine('hero'); // hero.stateMachineNames lists them
hero.on('stateEnter', (layer, state) => console.log(layer, state));
hero.on('event', (source, e) => sounds[e.name]?.play()); // source: { layer, state }

app.ticker.add(() => {
  machine.set('speed', player.speed);
  machine.set('aim', [aimX, aimY]); // a 2D input
  if (jumpPressed) machine.fire('jump');
});
```

The machine plays the skeleton instead of the tracks until `play()` or `stop()`. It also has `get`,
`travel(layer, state)`, `setState(layer, state, duration)`, `currentState(layer)` and
`transitionOf(layer)`. Events: `'stateEnter'` and `'stateExit'` (layer, state),
`'transitionStart'` and `'transitionEnd'` (layer, from, to). State machines need the JavaScript
core (not the WebAssembly mode).

For clicks, set `eventMode = 'static'`: hit testing uses the meshes' bounds. `getBounds()` and
`getLocalBounds()` work as for any container, for example `hero.scale.set(200 / hero.getLocalBounds().height)`.

## How it draws

Each frame, the runtime walks the draw order (clipping included) and feeds the triangles into
PixiJS meshes. Consecutive attachments that share an atlas page, blend mode and tint go into one
mesh, and every mesh is batched by PixiJS whatever its size. The slot blend modes are PixiJS's own
(`normal`, `add`, `multiply`, `screen`). A slot with a dark color (two-color tint) is drawn with a
small shader of its own, written for both WebGL and WebGPU, and draws outside the batcher.

## WebAssembly (faster)

For crowds, the posing and geometry can run in WebAssembly: the Rust runtime
(`runtimes/rust/rigby-wasm`, the same animation frame for frame) builds each skeleton's triangles in
its own memory, and the meshes copy them from there in one block. Opt in by passing the module:

```js
import { rigbyPixi, loadRigbyWasm } from './rigby2d-pixi-<version>.mjs';
const wasm = await loadRigbyWasm('rigby2d-pixi-<version>.wasm');
const { loadRigby, RigbySkeleton } = rigbyPixi(PIXI, { wasm });
```

Download `rigby2d-pixi-<version>.wasm` (about 450 KB, 150 KB gzipped) with the bundles from the
[latest release](https://github.com/jaisurya-dev-art/rigby2d/releases/latest); use the same version
as the bundle. To build it yourself: `cargo build --release -p rigby-wasm --target
wasm32-unknown-unknown` in `runtimes/rust` (needs `rustup target add wasm32-unknown-unknown`; add
`RUSTFLAGS="-C strip=symbols"` for the smallest file), which writes
`target/wasm32-unknown-unknown/release/rigby_wasm.wasm`.

Time per frame with NILA's `wave` against the official Spine runtime for PixiJS 8 (4.3.13), same
export, PixiJS 8.22, WebGL, Chrome on a desktop PC (update = animation and geometry, render =
PixiJS's render call; each runtime draws in one draw call):

| Characters | JavaScript | WebAssembly | Spine |
| --- | --- | --- | --- |
| 50 | 4.0 ms | 2.1 ms | 2.6 ms |
| 200 | 16.0 ms | 8.5 ms | 10.4 ms |
| 500 | 43.2 ms | 25.0 ms | 30.1 ms |

In WebAssembly mode `play`, `queue`, `stop`, `skin`, `boneTransform`, `attachToBone` and
`meshCount` work as usual; `state`, `pose`, animation events and `physicsMovement` still belong to
the JavaScript runtime and are not driven.

## Notes

- PixiJS 8 only (`Mesh`, `MeshGeometry` and the v8 shader system). The Canvas renderer is not
  supported.
- The example in `examples/pixi.html` plays NILA, Rigbytron and a blurred crowd among PixiJS
  graphics and text, with a star attached to a bone (`npm run web:dev`, then open
  `/examples/pixi.html`; add `?webgpu` for WebGPU).
- The runtime is `runtimes/pixi/rigby-pixi.ts` (shared types in `types.ts`, the typed view of the
  JavaScript core in `core.ts`). Vite loads the source for the browser example, and the Node tests
  load it through `tsx`.
- The npm package, `@rigby2d/pixi-js`, is built from this folder: `npm run build:pixi:npm` (in the
  repository root) writes `runtimes/pixi/dist/` (an ES module and its `.d.ts`), and
  `npm run verify:pixi:npm` checks what `npm pack` would ship. The standalone bundles stay as they
  were (`npm run build:pixi`).
- Releases: `.github/workflows/npm-publish.yml` starts with the app's release, on the same `v<version>`
  tag push as `release.yml`, and publishes `@rigby2d/pixi-js` (the only package for now). The tag
  must match `version` in `runtimes/pixi/package.json`, so bump both together. Publishing requires
  the repository secret `NPM_TOKEN`. To publish the package for an existing app release, use
  "Run workflow" on `develop` and enter the exact package version. Leave it blank to verify only.
- Tests: `node --test test/pixi.test.js` checks the meshes hold exactly the JavaScript runtime's
  triangles, and covers blend modes, per-object skins, two-color tint, events and bone children.
  `test/pixi-wasm.test.js` checks the WebAssembly mode draws the same triangles and UVs (skipped
  when the module isn't built).
