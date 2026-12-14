// SPDX-License-Identifier: MIT OR Apache-2.0
// Audio tracks as sound events for game exports (#55). Each track becomes an event definition with
// the sound's file as its `audio`, keyed on its animation where the sound starts, so a runtime that
// plays event audio plays it in time. The sounds are written to an `audio` folder next to the export.
// Workspaces never change exports: this runs for every skeleton export, whichever workspace is on.

import { Skeleton } from '../core/model.js';

/** The folder, next to the exported skeleton, that holds the sounds (also the skeleton's `audio` field). */
export const SOUND_FOLDER = 'audio';

/** The event name for a sound file: its name without the extension. */
function eventName(sound) {
  return sound.replace(/\.[^.]+$/, '') || sound;
}

/**
 * A copy of `doc` with its audio tracks turned into sound events. `available` says which sounds have
 * data to write (sound name -> anything truthy). Returns { doc, sounds (names to write), warnings }.
 * The original document is not changed. A document without audio tracks is returned as it is.
 */
export function withSoundEvents(doc, available) {
  const tracks = (doc.audio ?? []).filter((t) => available.has(t.sound));
  if (!tracks.length) return { doc, sounds: [], warnings: [] };
  const out = Skeleton.fromObject(JSON.parse(JSON.stringify(doc.toObject())));
  const warnings = [];
  const sounds = new Set();
  const byName = new Map(out.events.map((e) => [e.name, e]));
  const eventFor = (sound) => {
    let name = eventName(sound);
    // Reuse an event that already plays this sound; otherwise never change an existing event.
    while (byName.has(name) && byName.get(name).audio !== sound) name = `${name} sound`;
    if (!byName.has(name)) {
      const def = { name, int: 0, float: 0, string: null, audio: sound, volume: 1, balance: 0 };
      out.events.push(def);
      byName.set(name, def);
    }
    return name;
  };
  for (const t of tracks) {
    const anim = out.animations.find((a) => a.name === t.animation);
    if (!anim) continue;
    if (t.offset < 0 || t.offset > anim.duration) {
      warnings.push(`sound ${t.sound} in '${anim.name}' starts outside the animation, not exported as an event`);
      continue;
    }
    const key = { time: t.offset, name: eventFor(t.sound) };
    if (t.volume !== 1) key.volume = t.volume;
    anim.events.push(key);
    anim.events.sort((a, b) => a.time - b.time);
    sounds.add(t.sound);
  }
  if (sounds.size) out.header = { ...(out.header ?? {}), audio: `./${SOUND_FOLDER}/` };
  return { doc: out, sounds: [...sounds], warnings };
}
