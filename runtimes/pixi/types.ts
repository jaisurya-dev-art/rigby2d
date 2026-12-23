// SPDX-License-Identifier: MIT OR Apache-2.0
// Public types of the Rigby2D PixiJS runtime. Type-only: nothing here exists at run time.

import type { Container, Point, Texture, Ticker } from 'pixi.js';

/** The PixiJS namespace the runtime is created for (`import * as PIXI from 'pixi.js'`, or the `PIXI` global). */
export type PixiNamespace = typeof import('pixi.js');

// ---------------------------------------------------------------------------------------------
// The shared JavaScript core (src/core), as far as this runtime's API shows it.
// ---------------------------------------------------------------------------------------------

/** One region of an atlas page. */
export interface AtlasRegion {
  name: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotate: number;
  offsetX: number;
  offsetY: number;
  originalWidth: number;
  originalHeight: number;
  split: number[] | null;
  pad: number[] | null;
  extra: Record<string, string>;
}

/** One page (image file) of an atlas. */
export interface AtlasPage {
  name: string;
  width: number;
  height: number;
  format: string;
  /** Min and mag filter, such as `['Linear', 'Linear']`. */
  filter: string[];
  repeat: string;
  /** Whether the page's image has premultiplied alpha. */
  pma: boolean;
  scale: number | null;
  regions: AtlasRegion[];
  extra: Record<string, string>;
}

/** A parsed `.atlas` file. */
export interface Atlas {
  pages: AtlasPage[];
}

/** A 2D affine matrix: (x, y) maps to (a*x + c*y + tx, b*x + d*y + ty). */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

/** A named part of the skeleton data (bone, slot, skin, animation). */
export interface NamedItem {
  name: string;
}

/** An animation of the skeleton data. */
export interface AnimationData extends NamedItem {
  /** Length in seconds. */
  duration: number;
}

/** The skeleton data from the shared core (bones, slots, skins, constraints, animations). */
export interface SkeletonData {
  bones: NamedItem[];
  slots: NamedItem[];
  skins: NamedItem[];
  animations: AnimationData[];
  events: SkeletonEventData[];
  /** The skin the data is drawn with (`null`: the default skin). Each RigbySkeleton keeps its own. */
  skin?: string | null;
}

/** An event defined in the skeleton, with its default values. */
export interface SkeletonEventData {
  name: string;
  int: number;
  float: number;
  string: string | null;
  audio: string | null;
  volume: number;
  balance: number;
}

/** An event as it fires during playback: its values, and when it fired. */
export interface SkeletonEvent extends SkeletonEventData {
  /** Seconds into the animation. */
  time: number;
}

/** An animation playing on a track. */
export interface TrackEntry {
  track: number;
  /** Index of the animation in the skeleton data. */
  animation: number;
  name: string;
  looping: boolean;
  mixDuration: number;
  mixTime: number;
  /** For queued entries: seconds after the previous one started, or `null` to start when it ends. */
  delay: number | null;
  time: number;
  lastTime: number;
  fresh: boolean;
  /** The track's influence (layers). */
  alpha: number;
  timeScale: number;
  /** The entry being faded out. */
  previous: TrackEntry | null;
  queue: TrackEntry[];
  /** Mix progress in [0, 1]. */
  mix(): number;
}

/** An animation waiting on a track, as `RigbySkeleton.snapshotTracks` reports it. */
export interface QueuedAnimationSnapshot {
  name: string;
  looping: boolean;
  mixDuration: number;
  /** Seconds after the previous one started, or `null` to start when it ends. */
  delay: number | null;
}

/**
 * What a track is playing, in plain values that can be stored (such as in a save file) and given
 * back to `RigbySkeleton.restoreTracks`.
 */
export interface TrackSnapshot {
  track: number;
  name: string;
  looping: boolean;
  /** Seconds played so far. */
  time: number;
  /** Seconds the crossfade into this animation lasted. */
  mixDuration: number;
  /** The track's influence (layers). */
  alpha: number;
  timeScale: number;
  /** Animations queued after this one. */
  queue: QueuedAnimationSnapshot[];
}

/** Callbacks for an AnimationState. */
export interface AnimationListener {
  start?(entry: TrackEntry): void;
  /** The entry was replaced or cleared. */
  end?(entry: TrackEntry): void;
  /** The entry reached its end (every loop, for looping entries). */
  complete?(entry: TrackEntry): void;
  event?(entry: TrackEntry, event: SkeletonEvent): void;
}

/** Tracks of animations, crossfades, queues and events (the shared core's AnimationState). */
export interface AnimationState {
  /** Track entries by track index (empty tracks are `undefined`). */
  tracks: Array<TrackEntry | undefined>;
  /** Playback speed multiplier for every track. */
  speed: number;
  listeners: AnimationListener[];
  physicsDelta: number;
  /** The base track's entry. */
  readonly current: TrackEntry | null;
  /** Adds a listener; returns a function that removes it. */
  addListener(listener: AnimationListener): () => void;
  play(skeleton: SkeletonData, name: string, looping: boolean, mix?: number): boolean;
  setAnimation(skeleton: SkeletonData, track: number, name: string, looping: boolean, mix?: number): TrackEntry | null;
  addAnimation(skeleton: SkeletonData, track: number, name: string, looping: boolean, mix?: number, delay?: number | null): TrackEntry | null;
  clearTrack(track: number): void;
  stop(): void;
  currentTime(): number | null;
  update(skeleton: SkeletonData, dt: number): void;
  apply(skeleton: SkeletonData, pose: Pose): void;
}

/** A state machine input's value: a bool, a number, an enum value's name or a 2D vector. */
export type MachineValue = boolean | number | string | [number, number];

/** Callbacks for a StateMachine (layer and state names). */
export interface MachineListener {
  stateEnter?(layer: string, state: string): void;
  stateExit?(layer: string, state: string): void;
  transitionStart?(layer: string, from: string, to: string): void;
  transitionEnd?(layer: string, from: string, to: string): void;
  event?(layer: string, state: string, event: SkeletonEvent): void;
}

/** Plays a skeleton by states, transitions and inputs (the shared core's StateMachine). */
export interface StateMachine {
  /** Sets an input (a trigger: `true`). Returns false for an unknown input or a value of the wrong kind. */
  set(name: string, value: MachineValue): boolean;
  /** An input's value, or `undefined` for an unknown input. */
  get(name: string): MachineValue | undefined;
  /** Fires a trigger: it stays set until the end of the next update, or until its buffer (set in the editor) runs out or a transition uses it. */
  fire(name: string): boolean;
  /** Name of a layer's current state (by layer index or name; the target while a transition blends). */
  currentState(layer?: number | string): string | null;
  /** The transition blending on a layer, or `null`. */
  transitionOf(layer?: number | string): { from: string; to: string; progress: number } | null;
  /** Starts the random picks from `seed` (a whole number): the same seed, inputs and updates give the same picks. Without one, every character picks differently. */
  setSeed(seed: number): void;
  /** Walks the shortest path of transitions to `state`, taking each as soon as its conditions allow. */
  travel(layer: number | string, state: string): boolean;
  /** Jumps to `state`, crossfading over `duration` seconds. */
  setState(layer: number | string, state: string, duration?: number): boolean;
  /** Back to the default inputs and entry states. */
  reset(): void;
  /** Adds a listener; returns a function that removes it. */
  addListener(listener: MachineListener): () => void;
  update(dt: number): void;
  apply(pose: Pose): void;
}

/** Where a state machine event came from (the second argument is the event). */
export interface MachineEventSource {
  layer: string;
  state: string;
}

/** A skeleton's current pose (the shared core's Pose). */
export interface Pose {
  /** World transform of every bone. */
  world: Affine[];
  /** Where the object is (with `physicsMovement`), or `null`. */
  placement: Affine | null;
  drawOrder: number[];
  setToSetup(skeleton: SkeletonData): void;
  resetPhysics(): void;
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

/**
 * The atlas page textures for `parseRigby`: a `Map` or an object by page name, or a function that
 * returns each page's texture (a missing texture skips the page).
 */
export type PageTextures =
  | Map<string, Texture>
  | Record<string, Texture | undefined>
  | ((pageName: string, page: AtlasPage) => Texture | null | undefined);

/** A skeleton for `parseRigby`: `.skel` bytes, JSON text, or parsed JSON. */
export type SkeletonSource = ArrayBuffer | Uint8Array | string | object;

/**
 * Loaded skeleton data, shared by every RigbySkeleton made from it: the skeleton, its atlas and a
 * PixiJS texture per atlas page.
 */
export interface RigbyData {
  /** The skeleton data (bones, slots, skins, constraints, animations). */
  readonly skeleton: SkeletonData;
  /** The parsed atlas. */
  readonly atlas: Atlas;
  /** Atlas page name -> PixiJS Texture. */
  readonly pages: Map<string, Texture>;
  /** Names of the animations. */
  readonly animationNames: string[];
  /** Names of the skins. */
  readonly skinNames: string[];
}

/** The `RigbyData` class: use it for `instanceof`. */
export interface RigbyDataConstructor {
  new (skeleton: SkeletonData, atlas: Atlas, pages: Map<string, Texture>): RigbyData;
  readonly prototype: RigbyData;
}

// ---------------------------------------------------------------------------------------------
// RigbySkeleton
// ---------------------------------------------------------------------------------------------

export interface RigbySkeletonOptions {
  /** An animation to start playing. */
  animation?: string;
  /** Whether `animation` loops (true). */
  loop?: boolean;
  /** The skin (`null`: the default skin). */
  skin?: string | null;
  /** Speed of the skeleton's animations (1). */
  timeScale?: number;
  /** Whether it advances with the ticker by itself (true). */
  autoUpdate?: boolean;
  /** A ticker of your own, such as `app.ticker`, instead of `Ticker.shared`. */
  ticker?: Ticker;
  /** How strongly moving the object drives physics (0 = only the animation does). */
  physicsMovement?: number;
  /** Rounds vertex positions to whole pixels (false). */
  roundPixels?: boolean;
  /** The container's label ("RigbySkeleton"). */
  label?: string;
}

/** A bone's position in the skeleton's coordinates (PixiJS axes). */
export interface BoneTransform {
  x: number;
  y: number;
  /** Radians. */
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export interface AttachToBoneOptions {
  /** Whether the child turns with the bone (true). */
  rotate?: boolean;
  /** Whether the child scales with the bone (true). */
  scale?: boolean;
}

/**
 * A playing skeleton: a PixiJS Container whose children are the meshes of the skeleton's
 * attachments. Emits `'start'`, `'end'` and `'complete'` (with the track entry) and `'event'`
 * (entry, event) as its animations play.
 */
export interface RigbySkeleton extends Container {
  /** The loaded data this skeleton was made from. */
  readonly data: RigbyData;
  /** The skeleton data. */
  readonly skeleton: SkeletonData;
  /** The current pose. */
  readonly pose: Pose;
  /** The AnimationState: tracks, crossfades, queues. */
  readonly state: AnimationState;
  /** Speed multiplier for this skeleton's animations (1 = real time). */
  timeScale: number;
  /** How strongly moving the object drives physics (0 = only the animation does). */
  physicsMovement: number;
  roundPixels: boolean;
  /** How many meshes the last update drew with. */
  readonly meshCount: number;
  /** Whether it advances with its ticker by itself. */
  autoUpdate: boolean;
  /** This skeleton's skin (`null` for the default). */
  skin: string | null;
  readonly animationNames: string[];
  readonly skinNames: string[];
  /** Names of the skeleton's bones. */
  readonly boneNames: string[];
  /** Whether the skeleton has an animation called `name`. */
  hasAnimation(name: string): boolean;
  /** Whether the skeleton has a skin called `name`. */
  hasSkin(name: string): boolean;
  /**
   * Whether animation `name` is playing (on `track`, or on any track when omitted). Without a
   * name: whether anything is playing. Throws with WebAssembly.
   */
  isPlaying(name?: string, track?: number): boolean;
  /** What every track is playing now, as plain values. Throws with WebAssembly. */
  snapshotTracks(): TrackSnapshot[];
  /**
   * Replaces what is playing with `snapshots` (from `snapshotTracks`): each animation resumes at
   * the time it had, with its queue. Animations the skeleton does not have are skipped, and a crossfade that was under way is
   * restored as finished. Throws with WebAssembly.
   */
  restoreTracks(snapshots: readonly TrackSnapshot[]): this;
  /** Length in seconds of animation `name`, or `null` without that animation. */
  animationDuration(name: string): number | null;
  /** Plays `name` on `track`, crossfading over `mix` seconds. Returns the track entry (not with WebAssembly). */
  play(name: string, loop?: boolean, mix?: number, track?: number): TrackEntry | null | undefined;
  /** Plays `name` after the current animation on `track`. Returns the queued entry (not with WebAssembly). */
  queue(name: string, loop?: boolean, mix?: number, track?: number, delay?: number | null): TrackEntry | null | undefined;
  /** Stops every track and goes back to the setup pose. */
  stop(): this;
  /** The state machine playing the skeleton (see `useStateMachine`), or `null`. */
  readonly machine: StateMachine | null;
  /** Names of the skeleton's state machines. */
  readonly stateMachineNames: string[];
  /**
   * Lets state machine `name` (the first when omitted) play the skeleton instead of the tracks,
   * and returns it. Emits `'stateEnter'` and `'stateExit'` (layer, state), `'transitionStart'` and
   * `'transitionEnd'` (layer, from, to) and `'event'` (MachineEventSource, event). `play()` and
   * `stop()` go back to the tracks. Throws with WebAssembly.
   */
  useStateMachine(name?: string): StateMachine;
  setSkin(name: string | null): this;
  /** Advances by `seconds`, poses and redraws. */
  update(seconds: number): void;
  /** Restarts physics from the current pose, after a teleport. */
  resetPhysics(): this;
  /** Where bone `name` is, in this object's coordinates, or `null` without that bone. */
  boneTransform(name: string, out?: Partial<BoneTransform>): BoneTransform | null;
  /** Where bone `name` is on screen (global coordinates), or `null`. */
  boneGlobal(name: string, out?: Point): Point | null;
  /** Makes `child` follow bone `name`. Returns the child. */
  attachToBone<T extends Container>(name: string, child: T, options?: AttachToBoneOptions): T;
  /** Stops `child` following its bone. Returns the child. */
  detachFromBone<T extends Container>(child: T): T;
}

/** The `RigbySkeleton` class. */
export interface RigbySkeletonConstructor {
  new (data: RigbyData, options?: RigbySkeletonOptions): RigbySkeleton;
  readonly prototype: RigbySkeleton;
}

// ---------------------------------------------------------------------------------------------
// WebAssembly core
// ---------------------------------------------------------------------------------------------

/** What the WebAssembly module (runtimes/rust/rigby-wasm) exports. */
export interface RigbyWasmExports {
  memory: WebAssembly.Memory;
  alloc(length: number): number;
  dealloc(pointer: number, length: number): void;
  data_load(skelPtr: number, skelLen: number, atlasPtr: number, atlasLen: number): number;
  error_ptr(): number;
  error_len(): number;
  inst_new(data: number): number;
  inst_free(handle: number): void;
  inst_set_animation(handle: number, track: number, ptr: number, len: number, loop: number, mix: number): unknown;
  inst_add_animation(handle: number, track: number, ptr: number, len: number, loop: number, mix: number, delay: number): unknown;
  inst_stop(handle: number): void;
  inst_set_skin(handle: number, ptr: number, len: number): unknown;
  inst_update(handle: number, dt: number): number;
  inst_bone_world(handle: number, bone: number): number;
}

/** The module for `rigbyPixi(PIXI, { wasm })`, from `loadRigbyWasm`. */
export interface RigbyWasm {
  exports: RigbyWasmExports;
  /** Typed views of the module's memory (refreshed when it grows). */
  views(): { u32: Uint32Array; f32: Float32Array; f64: Float64Array };
  load(skeleton: Uint8Array, atlasText: string): number;
  create(data: number): number;
  free(instance: number): void;
  setAnimation(instance: number, track: number, name: string, loop: boolean, mix: number): unknown;
  addAnimation(instance: number, track: number, name: string, loop: boolean, mix: number, delay: number | null): unknown;
  stop(instance: number): void;
  setSkin(instance: number, name: string | null): unknown;
  /** Advances, poses and builds geometry; returns the batch table's index in the u32 view. */
  update(instance: number, dt: number): number;
  boneWorld(instance: number, bone: number): Affine | null;
}

/** Where `loadRigbyWasm` reads the module from. */
export type WasmSource = string | URL | Response | ArrayBuffer | ArrayBufferView | WebAssembly.Module;

// ---------------------------------------------------------------------------------------------
// The runtime
// ---------------------------------------------------------------------------------------------

export interface RigbyPixiOptions {
  /** The WebAssembly core, from `loadRigbyWasm`: posing and geometry then run in WebAssembly. */
  wasm?: RigbyWasm | null;
  /**
   * Registers the PixiJS `Assets` loaders for `.skel` and `.atlas` files (once per PIXI). Pass `false`
   * to register none, for example to leave `.skel` and `.atlas` entirely to another runtime. Then load
   * the files yourself and build the data with `parseRigby`. @default true
   */
  loaders?: boolean;
}

/** What `rigbyPixi(PIXI)` returns. */
export interface RigbyPixiRuntime {
  /**
   * The skeleton data for a skeleton (`.skel` or `.json`) and a `.atlas` already loaded with
   * `Assets.load` / `Assets.loadBundle` (asset aliases or URLs). Made once per pair, then shared.
   * Throws if either is not loaded. The `.atlas` loader has a low priority: when another runtime's
   * (Spine's) is installed, ask for this one with `parser: 'rigby-atlas'` in the asset entry.
   */
  getRigby(skeleton: string, atlas: string): RigbyData;
  /**
   * Loads a skeleton, its `.atlas` and the atlas pages with `Assets.load`, then returns the data:
   * `await loadRigby(s, a)` is `await Assets.load([s, a]); getRigby(s, a)`, with the atlas
   * loaded by this runtime's loader even when another `.atlas` loader is installed.
   */
  loadRigby(skeleton: string, atlas: string): Promise<RigbyData>;
  /** Builds skeleton data from what is already in memory. */
  parseRigby(skeleton: SkeletonSource, atlasText: string, textures: PageTextures): RigbyData;
  RigbySkeleton: RigbySkeletonConstructor;
  RigbyData: RigbyDataConstructor;
}
