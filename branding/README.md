# Rigby2D brand assets

The Rigby2D name, logo, lockups and icons in this folder, and the Rigbytron and NILA characters, are
proprietary trademarks and brand assets of the Rigby2D project.
They are **not** covered by the MIT or Apache 2.0 licenses that apply to the source code. See
[TRADEMARKS.md](../TRADEMARKS.md) for what is allowed.

| File | Use |
| --- | --- |
| `rigby2d-lockup-dark.svg` | Product signature on a charcoal background (documentation, README) |
| `rigby2d-lockup-transparent.svg` | Product signature for dark surfaces |
| `rigby2d-mark.svg` | The R mark alone |
| `rigby2d-icon-dark.svg` | App icon and favicon source |
| `rigby2d-icon-256.png` | Rendered app icon |
| `icons/rigby-icons.js` | The editor's interface icon set ("Rigby line"), drawn by `src/editor/icons.js` |
| `rigbytron/rigbytron.rigby` | Rigbytron, the mascot: rig and animations (`hold`, `release`), a Rigby2D work file. A demo project under *File ▸ Open demo* |
| `rigbytron/thumbnail.png` | Rigbytron's card in the Open demo picker (480×360) |
| `rigbytron/export/` | Rigbytron exported for the runtime (`.skel`, `.json`, `.atlas`, `.png`), for the Godot demo |
| `scene/scene.rigby`, `scene/thumbnail.png` | The scene demo (NILA meets Rigbytron) and its card |
| `nila/nila.rigby` | NILA, the female mascot: layered meshes, physics, face poses, voiceover with viseme lip-sync, and the `idle`, `wave` and 70-second `promo` animations. A demo project under *File ▸ Open demo* |
| `nila/thumbnail.png` | NILA's card in the Open demo picker (480×360) |

Use the lockups on charcoal or near-black backgrounds, keep clear space of at least a quarter of
the icon height around them, and do not recolor, stretch or rearrange their parts.

The browser editor bundles the demo projects. The desktop app does not: it downloads them from the
website (`demos/` there) when one is opened, so the signed app contains no character artwork.
