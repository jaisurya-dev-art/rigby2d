// SPDX-License-Identifier: MIT OR Apache-2.0
// Play mode's controls: which keys drive which state machine inputs, and the values they give.
// Keys are KeyboardEvent.code names ("KeyW", "Space", "ShiftLeft"), so a binding means the same
// place on every keyboard layout. No DOM: unit-tested in Node.
//
// A binding by input type:
// - bool:    { keys: [...], mode: 'hold' | 'toggle' }  (hold: true while a key is down)
// - trigger: { keys: [...] }                           (fires on press)
// - number:  { pos: [...], neg: [...], ramp }          (to the maximum / minimum while held, back
//                                                       to the default on release, in `ramp` seconds)
// - enum:    { keys: { value: [...] } }                (a press sets that value)
// - vector2: { up, down, left, right, ramp }           (a direction, at most length 1)
//
// Bindings the user set are kept in the work file (`doc.playControls`: machine name, then input
// name); exports leave them out. Any input without one gets a guess from its name.
//
// A gamepad (the browser's standard layout) drives the same inputs, guessed from their names too
// (guessPad): sticks for directions and analog numbers, A to jump, X to attack, and so on. Its
// state is fed once a frame with `setPad`; a moved stick wins over the keys.

/** Binding modes of a bool input. */
export const BOOL_MODES = ['hold', 'toggle'];

const LETTER = /^Key([A-Z])$/;
const DIGIT = /^Digit([0-9])$/;
const NAMES = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  ShiftLeft: 'Shift',
  ShiftRight: 'Right Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Right Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Right Alt',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
};

/** The name of a key code for the interface: "KeyW" is "W", "ArrowLeft" is "Left". */
export function keyLabel(code) {
  const m = LETTER.exec(code) ?? DIGIT.exec(code);
  if (m) return m[1];
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F[0-9]{1,2}$/.test(code)) return code;
  return NAMES[code] ?? code;
}

/** Keys Play mode keeps for itself (stop, pause, a frame step, slow motion, recording): never bound. */
export const RESERVED_KEYS = new Set(['Escape', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9']);

/** Every key a binding uses. */
export function bindingKeys(binding) {
  if (!binding) return [];
  if (binding.keys && !Array.isArray(binding.keys)) return Object.values(binding.keys).flat();
  return [...(binding.keys ?? []), ...(binding.pos ?? []), ...(binding.neg ?? []), ...(binding.up ?? []), ...(binding.down ?? []), ...(binding.left ?? []), ...(binding.right ?? [])];
}

const words = (name) =>
  String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const named = (name, ...options) => words(name).some((w) => options.some((o) => (o.endsWith('*') ? w.startsWith(o.slice(0, -1)) : w === o)));

const AIM_WORDS = ['aim', 'look', 'target', 'face', 'facing', 'head'];

/** An empty binding of an input's type. */
export function emptyBinding(input) {
  switch (input.type) {
    case 'bool':
      return { keys: [], mode: 'hold' };
    case 'trigger':
      return { keys: [] };
    case 'number':
      return { pos: [], neg: [], ramp: 0 };
    case 'enum':
      return { keys: Object.fromEntries((input.values ?? []).map((v) => [v, []])) };
    case 'vector2':
      return { up: [], down: [], left: [], right: [], ramp: 0 };
    default:
      return null;
  }
}

/**
 * Guessed bindings for every input of machine `m` ({ inputs }), by input name: WASD and the arrows
 * move, Space jumps, J attacks, Shift runs, and so on. Each key goes to one input at most; inputs
 * left over get the number keys, in order. Returns { [input name]: binding }.
 */
export function guessBindings(m) {
  const inputs = (m?.inputs ?? []).filter((i) => i && typeof i.name === 'string');
  const used = new Set();
  const out = {};
  const take = (...keys) => {
    const free = keys.filter((k) => !used.has(k));
    for (const k of free) used.add(k);
    return free;
  };
  // A direction input takes WASD, so speed and crouch go elsewhere.
  const hasMove = inputs.some((i) => i.type === 'vector2');
  const order = [...inputs].sort((a, b) => rank(a) - rank(b));
  function rank(i) {
    // Directions first (they take the most keys), then the named actions, then the rest.
    if (i.type === 'vector2') return named(i.name, ...AIM_WORDS) ? 1 : 0;
    if (i.type === 'number') return 2;
    return named(i.name, 'jump', 'attack', 'shoot', 'fire', 'hit', 'punch', 'kick', 'slash', 'crouch', 'duck', 'run', 'sprint', 'dash', 'roll', 'dodge', 'block', 'guard', 'shield', 'interact', 'use') ? 3 : 4;
  }
  for (const input of order) {
    const b = emptyBinding(input);
    if (!b) continue;
    out[input.name] = b;
    const { name, type } = input;
    if (type === 'vector2') {
      if (used.has('KeyW')) Object.assign(b, { up: take('KeyI'), down: take('KeyK'), left: take('KeyJ'), right: take('KeyL') });
      else Object.assign(b, { up: take('KeyW', 'ArrowUp'), down: take('KeyS', 'ArrowDown'), left: take('KeyA', 'ArrowLeft'), right: take('KeyD', 'ArrowRight') });
    } else if (type === 'number') {
      if (named(name, 'speed', 'velocity', 'run*', 'walk*', 'move*', 'throttle')) {
        if (hasMove) b.pos = take('ShiftLeft');
        else Object.assign(b, { pos: take('KeyD', 'ArrowRight'), neg: take('KeyA', 'ArrowLeft') });
        b.ramp = 0.25;
      } else if (named(name, 'x', 'horizontal', 'dir', 'direction', 'turn', 'steer*', 'lean')) {
        Object.assign(b, { pos: take('KeyD', 'ArrowRight'), neg: take('KeyA', 'ArrowLeft'), ramp: 0.15 });
      } else if (named(name, 'y', 'vertical', 'climb*', 'height')) {
        Object.assign(b, { pos: take('KeyW', 'ArrowUp'), neg: take('KeyS', 'ArrowDown'), ramp: 0.15 });
      }
    } else if (type === 'bool' || type === 'trigger') {
      const guess = [
        [['jump*', 'hop'], ['Space']],
        [['attack*', 'shoot*', 'fire', 'punch*', 'slash*', 'strike'], ['KeyJ']],
        [['kick*', 'special', 'skill', 'heavy'], ['KeyU']],
        [['block*', 'guard*', 'shield*', 'defend*', 'parry'], ['KeyK']],
        [['dash*', 'roll*', 'dodge*', 'evade'], ['KeyL']],
        [['crouch*', 'duck*', 'sneak*'], hasMove ? ['KeyC'] : ['KeyS', 'KeyC']],
        [['run*', 'sprint*'], ['ShiftLeft']],
        [['interact*', 'use', 'talk', 'grab*', 'pick*'], ['KeyE']],
        [['hurt', 'hit', 'damage*', 'pain'], ['KeyH']],
        [['die', 'death', 'dead', 'kill*'], ['KeyX']],
      ];
      const found = guess.find(([names]) => named(name, ...names));
      if (found) b.keys = take(...found[1]);
      if (type === 'bool' && named(name, 'crouch*', 'duck*', 'sneak*', 'aim*', 'block*', 'guard*', 'shield*')) b.mode = 'hold';
    }
  }
  // Inputs still without a key: the number keys, 1 to 9, then 0.
  const digits = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'];
  for (const input of inputs) {
    const b = out[input.name];
    if (!b || bindingKeys(b).length) continue;
    if (input.type === 'bool' || input.type === 'trigger') b.keys = take(digits.find((d) => !used.has(d)) ?? '').filter(Boolean);
    // A state with no named action (grounded, armed) is flipped, not held.
    if (input.type === 'bool') b.mode = 'toggle';
    else if (input.type === 'enum') for (const v of input.values ?? []) b.keys[v] = take(digits.find((d) => !used.has(d)) ?? '').filter(Boolean);
    // A number held on its key rises to the top of its range.
    else if (input.type === 'number') {
      b.pos = take(digits.find((d) => !used.has(d)) ?? '').filter(Boolean);
      b.ramp = 0.25;
    }
  }
  return out;
}

const keyList = (v) => (Array.isArray(v) ? v.filter((k) => typeof k === 'string' && k && !RESERVED_KEYS.has(k)) : []);
const ramp = (v) => (Number.isFinite(v) && v > 0 ? Math.min(v, 10) : 0);

/** A stored binding cleaned for `input`, or null when it does not fit the input's type. */
export function readBinding(input, b) {
  if (!b || typeof b !== 'object') return null;
  switch (input.type) {
    case 'bool':
      return { keys: keyList(b.keys), mode: BOOL_MODES.includes(b.mode) ? b.mode : 'hold' };
    case 'trigger':
      return { keys: keyList(b.keys) };
    case 'number':
      return { pos: keyList(b.pos), neg: keyList(b.neg), ramp: ramp(b.ramp) };
    case 'enum': {
      const keys = b.keys && typeof b.keys === 'object' && !Array.isArray(b.keys) ? b.keys : {};
      return { keys: Object.fromEntries((input.values ?? []).map((v) => [v, keyList(keys[v])])) };
    }
    case 'vector2':
      return { up: keyList(b.up), down: keyList(b.down), left: keyList(b.left), right: keyList(b.right), ramp: ramp(b.ramp) };
    default:
      return null;
  }
}

/** The bindings in use for machine `m`: those stored in `stored` (doc.playControls), else guessed. */
export function bindingsFor(m, stored) {
  const guessed = guessBindings(m);
  const own = stored?.[m?.name] ?? {};
  const out = {};
  for (const input of m?.inputs ?? []) {
    if (!input || typeof input.name !== 'string') continue;
    const b = Object.prototype.hasOwnProperty.call(own, input.name) ? readBinding(input, own[input.name]) : null;
    out[input.name] = b ?? guessed[input.name] ?? null;
  }
  return out;
}

/** Whether input `name` of machine `machine` has a binding the user set. */
export function isCustom(stored, machine, name) {
  return !!stored?.[machine] && Object.prototype.hasOwnProperty.call(stored[machine], name);
}

/**
 * The key lists of a binding, as rows to show and edit: { part, value?, keys }. `part` is the
 * binding's field ('keys', 'pos', 'neg', 'up', 'down', 'left', 'right'); enum rows carry `value`.
 */
export function bindingRows(input, b) {
  if (!b) return [];
  switch (input.type) {
    case 'bool':
    case 'trigger':
      return [{ part: 'keys', keys: b.keys }];
    case 'number':
      return [
        { part: 'pos', keys: b.pos },
        { part: 'neg', keys: b.neg },
      ];
    case 'enum':
      return Object.entries(b.keys).map(([value, keys]) => ({ part: 'keys', value, keys }));
    case 'vector2':
      return ['up', 'down', 'left', 'right'].map((part) => ({ part, keys: b[part] }));
    default:
      return [];
  }
}

/** The binding with `code` added to (or, with `remove`, taken from) one row. */
export function withKey(binding, row, code, remove = false) {
  const b = structuredClone(binding);
  const list = row.value !== undefined ? b.keys[row.value] : b[row.part];
  const i = list.indexOf(code);
  if (remove) {
    if (i >= 0) list.splice(i, 1);
  } else if (i < 0 && !RESERVED_KEYS.has(code)) list.push(code);
  return b;
}


/** Standard gamepad buttons (the Gamepad API's standard mapping) and their names. */
export const PAD = Object.freeze({ a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, ls: 10, rs: 11, up: 12, down: 13, left: 14, right: 15 });
const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LS', 'RS', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right'];
/** How far a stick must move before it counts (it is rescaled from there). */
export const DEADZONE = 0.2;

/** The name of gamepad button `index`. */
export const padLabel = (index) => PAD_NAMES[index] ?? `B${index}`;

/**
 * Gamepad bindings for every input of machine `m`, guessed from names: { [input name]: { buttons,
 * stick, axis } }. `buttons` are button indexes (a direction's are the D-pad: up, down, left,
 * right), `stick` is 'left' or 'right', and `axis` how a number reads the stick: 'x', 'y' or
 * 'push' (how far it is pushed). Inputs with nothing are left out.
 */
export function guessPad(m) {
  const inputs = (m?.inputs ?? []).filter((i) => i && typeof i.name === 'string');
  const out = {};
  const usedButtons = new Set();
  const sticks = new Set();
  const button = (...list) => {
    const free = list.filter((b) => !usedButtons.has(b));
    for (const b of free) usedButtons.add(b);
    return free;
  };
  const stick = (prefer) => {
    const s = [prefer, prefer === 'left' ? 'right' : 'left'].find((x) => !sticks.has(x));
    if (s) sticks.add(s);
    return s ?? null;
  };
  const vectors = inputs.filter((i) => i.type === 'vector2').sort((a, b) => Number(named(a.name, ...AIM_WORDS)) - Number(named(b.name, ...AIM_WORDS)));
  for (const input of vectors) {
    const aim = named(input.name, ...AIM_WORDS);
    const s = stick(aim ? 'right' : 'left');
    if (!s) continue;
    out[input.name] = { buttons: s === 'left' ? button(PAD.up, PAD.down, PAD.left, PAD.right) : [], stick: s, axis: null };
  }
  const moveStick = vectors.length ? out[vectors[0].name]?.stick ?? null : null;
  for (const input of inputs) {
    const { name, type } = input;
    if (type === 'number') {
      if (named(name, 'speed', 'velocity', 'run*', 'walk*', 'move*', 'throttle')) {
        // A speed reads how far the move stick is pushed (or the left stick along x, with no move).
        out[name] = moveStick ? { buttons: [], stick: moveStick, axis: 'push' } : { buttons: [], stick: stick('left') ?? 'left', axis: 'x' };
      } else if (named(name, 'x', 'horizontal', 'dir', 'direction', 'turn', 'steer*', 'lean')) out[name] = { buttons: [], stick: moveStick ?? 'left', axis: 'x' };
      else if (named(name, 'y', 'vertical', 'climb*', 'height')) out[name] = { buttons: [], stick: moveStick ?? 'left', axis: 'y' };
    } else if (type === 'bool' || type === 'trigger') {
      const guess = [
        [['jump*', 'hop'], [PAD.a]],
        [['attack*', 'shoot*', 'fire', 'punch*', 'slash*', 'strike'], [PAD.x, PAD.rt]],
        [['kick*', 'special', 'skill', 'heavy'], [PAD.y]],
        [['dash*', 'roll*', 'dodge*', 'evade'], [PAD.b]],
        [['block*', 'guard*', 'shield*', 'defend*', 'parry'], [PAD.lb]],
        [['crouch*', 'duck*', 'sneak*'], [PAD.lt, PAD.ls]],
        [['run*', 'sprint*'], [PAD.rb, PAD.ls]],
        [['interact*', 'use', 'talk', 'grab*', 'pick*'], [PAD.y, PAD.rb]],
      ];
      const found = guess.find(([names]) => named(name, ...names));
      if (!found) continue;
      // The first free button of the list.
      const b = found[1].find((x) => !usedButtons.has(x));
      if (b !== undefined) out[name] = { buttons: button(b), stick: null, axis: null };
    }
  }
  return out;
}

/** A stick's value with the dead zone taken out and rescaled: [x, y] (y up), length at most 1. */
export function stickValue(axes, stick) {
  const i = stick === 'right' ? 2 : 0;
  const x = Number(axes?.[i]) || 0;
  // The Gamepad API's y grows downward.
  const y = -(Number(axes?.[i + 1]) || 0);
  const len = Math.hypot(x, y);
  if (len <= DEADZONE) return [0, 0];
  const k = Math.min(1, (len - DEADZONE) / (1 - DEADZONE)) / len;
  // + 0 turns -0 into 0.
  return [x * k + 0, y * k + 0];
}

const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Moves `from` toward `to` by at most `step`. */
const approach = (from, to, step) => (Math.abs(to - from) <= step ? to : from + Math.sign(to - from) * step);

/**
 * Turns key presses into input changes for one machine. Feed it `keyDown` / `keyUp` (key codes),
 * then call `update(dt)` once a frame: it returns the operations to run on the machine, in the
 * debugger's script form without the frame: ['set', name, value] or ['fire', name].
 */
/** Seconds a press is kept by default when the machine cannot take it yet (InputBuffer). */
export const BUFFER_DEFAULT = 0.15;

/**
 * Input buffering, as games do it: a trigger pressed when no transition can take it yet (in the
 * middle of an attack, say) is fired again every frame for `seconds`, until a transition uses it.
 * The runtimes keep a trigger for one update only, so a game that wants this buffers the same way.
 */
export class InputBuffer {
  constructor(seconds = BUFFER_DEFAULT) {
    this.seconds = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 2) : 0;
    /** Trigger name to seconds left. */
    this.left = new Map();
  }

  /** A trigger was pressed. */
  press(name) {
    if (this.seconds > 0) this.left.set(name, this.seconds);
  }

  /** A transition used the trigger: it is spent. */
  consume(name) {
    this.left.delete(name);
  }

  /** The triggers still waiting, after `dt` seconds passed (the ones out of time are dropped). */
  update(dt) {
    const out = [];
    for (const [name, left] of this.left) {
      if (left - dt <= 0) this.left.delete(name);
      else {
        this.left.set(name, left - dt);
        out.push(name);
      }
    }
    return out;
  }

  clear() {
    this.left.clear();
  }
}

export class PlayControls {
  /** `m` is the machine's data ({ inputs }), `bindings` from bindingsFor. */
  constructor(m, bindings, pad = guessPad(m)) {
    this.inputs = (m?.inputs ?? []).filter((i) => i && typeof i.name === 'string' && (bindings[i.name] || pad[i.name]));
    this.bindings = bindings;
    /** Gamepad bindings, from guessPad. */
    this.pad = pad;
    /** The gamepad now: { buttons: [pressed], axes } or null (none connected). */
    this.padState = null;
    /** Buttons that went down since the last update. */
    this.padPressed = new Set();
    /** Keys held now. */
    this.down = new Set();
    /** Keys pressed since the last update (a press and release within one frame still counts). */
    this.pressed = new Set();
    /** The value each input was last given (or its default), by name. */
    this.values = new Map(this.inputs.map((i) => [i.name, defaultOf(i)]));
    /** Every key bound, so a page can tell its own keys from the game's. */
    this.keys = new Set(this.inputs.flatMap((i) => bindingKeys(bindings[i.name])));
  }

  /** Whether `code` drives an input. */
  has(code) {
    return this.keys.has(code);
  }

  keyDown(code) {
    if (!this.down.has(code)) this.pressed.add(code);
    this.down.add(code);
  }

  keyUp(code) {
    this.down.delete(code);
  }

  /** Lets go of every key (the window lost focus). */
  releaseAll() {
    this.down.clear();
  }

  /** The gamepad's state this frame ({ buttons: [pressed], axes }), or null when there is none. */
  setPad(state) {
    const was = this.padState?.buttons ?? [];
    if (state) state.buttons.forEach((on, i) => on && !was[i] && this.padPressed.add(i));
    this.padState = state;
  }

  /** The operations for this frame. */
  update(dt) {
    const ops = [];
    const any = (keys) => keys.some((k) => this.down.has(k));
    const hit = (keys) => keys.some((k) => this.pressed.has(k));
    const pad = this.padState;
    const held = (i) => !!pad?.buttons[i];
    for (const input of this.inputs) {
      const p = this.pad[input.name] ?? null;
      const b = this.bindings[input.name] ?? emptyBinding(input);
      const last = this.values.get(input.name);
      const padDown = !!p && p.buttons.some(held);
      const padHit = !!p && p.buttons.some((i) => this.padPressed.has(i));
      let next = last;
      switch (input.type) {
        case 'trigger':
          if (hit(b.keys) || padHit) ops.push(['fire', input.name]);
          continue;
        case 'bool':
          // Hold: the other value from the default while a key or button is down (a tap that came
          // and went between two frames still counts for one).
          next = b.mode === 'toggle' ? (hit(b.keys) || padHit ? !last : last) : b.keys.length || p?.buttons.length ? (any(b.keys) || hit(b.keys) || padDown || padHit) !== !!input.default : last;
          break;
        case 'enum': {
          const v = Object.entries(b.keys).find(([, keys]) => hit(keys));
          if (v) next = v[0];
          break;
        }
        case 'number': {
          if (!b.pos.length && !b.neg.length && !p?.stick) break;
          const base = clamp(finite(input.default, 0), finite(input.min, -Infinity), finite(input.max, Infinity));
          const hi = finite(input.max, base + 1);
          const lo = finite(input.min, base - 1);
          // A stick moved out of its dead zone gives the value itself (analog).
          const [sx, sy] = p?.stick && pad ? stickValue(pad.axes, p.stick) : [0, 0];
          const a = p?.axis === 'push' ? Math.hypot(sx, sy) : p?.axis === 'y' ? sy : sx;
          if (a !== 0) {
            next = a > 0 ? base + a * (hi - base) : base + a * (base - lo);
            break;
          }
          const dir = (any(b.pos) ? 1 : 0) - (any(b.neg) ? 1 : 0);
          const target = dir > 0 ? hi : dir < 0 ? lo : base;
          next = b.ramp > 0 ? approach(last, target, (Math.max(hi - base, base - lo, 1e-9) / b.ramp) * dt) : target;
          break;
        }
        case 'vector2': {
          // The D-pad counts as the four keys.
          const [pu, pd, pl, pr] = p?.stick === 'left' ? p.buttons.map(held) : [false, false, false, false];
          let x = (any(b.right) || pr ? 1 : 0) - (any(b.left) || pl ? 1 : 0);
          let y = (any(b.up) || pu ? 1 : 0) - (any(b.down) || pd ? 1 : 0);
          const len = Math.hypot(x, y);
          if (len > 1) {
            x /= len;
            y /= len;
          }
          if (![b.up, b.down, b.left, b.right].some((k) => k.length) && !p) break;
          const stick = p?.stick && pad ? stickValue(pad.axes, p.stick) : [0, 0];
          if (stick[0] || stick[1]) {
            next = stick;
            break;
          }
          if (b.ramp > 0) {
            const step = dt / b.ramp;
            x = approach(last[0], x, step);
            y = approach(last[1], y, step);
          }
          next = [x, y];
          break;
        }
        default:
          continue;
      }
      if (!same(next, last)) {
        this.values.set(input.name, next);
        ops.push(['set', input.name, Array.isArray(next) ? next.slice() : next]);
      }
    }
    this.pressed.clear();
    this.padPressed.clear();
    return ops;
  }
}

function defaultOf(input) {
  switch (input.type) {
    case 'bool':
      return !!input.default;
    case 'number':
      return clamp(finite(input.default, 0), finite(input.min, -Infinity), finite(input.max, Infinity));
    case 'enum':
      return input.default ?? input.values?.[0] ?? null;
    case 'vector2':
      return Array.isArray(input.default) ? input.default.slice(0, 2) : [0, 0];
    default:
      return null;
  }
}

function same(a, b) {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}
