# Tools

The same tools run through the MCP server and the command line:

```bash
npx rigby tools                          # list them
npx rigby call sample_pose --help        # arguments of one tool
npx rigby call sample_pose --path hero.rigby --animation walk --time 0.5
```

Tools name bones, slots, animations and constraints by **name**. Most editing tools take `output` to save to a new
file. Without it they change the file in place, so keep a copy or use `output` first.

| Task | MCP tool | Command |
| --- | --- | --- |
| See what is in a file | `inspect_project`, `describe_rig`, `describe_animation` | `rigby inspect`, `rigby rig`, `rigby animation` |
| Check a file | `validate_project`, `lint_animations` | `rigby validate` |
| World positions at a time | `sample_pose`, `world_to_local` | `rigby pose` |
| PSD to a project | `autorig` with `psd_file` | `rigby import-psd`, `rigby autorig` |
| Preview AutoRig's guesses | `detect_parts` | `rigby autorig --dry-run` |
| Rig layered art | `autorig` | `rigby autorig` |
| Bones | `add_bone`, `set_bone_setup`, `rename_bone` | `rigby call ...` |
| Meshes and weights | `make_mesh`, `auto_weight`, `smooth_weights` | `rigby call ...` |
| IK, physics and others | `add_constraint`, `set_constraint`, `set_constraint_key` | `rigby call ...` |
| Animate | `add_animation`, `set_bone_key`, `set_attachment_key`, `set_ik_target_key`, `set_event_key` | `rigby call ...` |
| Many edits at once | `batch_edit` | `rigby call batch_edit --args-file edits.json` |
| Reuse an animation | `map_bones`, `retarget_animation` | `rigby call ...` |
| Anything else | `run_script` (Python) | `rigby run` |
| Export for a game | `convert_project`, `export_sprite_sheet`, `export_defold_model` | `rigby export` |
| Render to look at it | none | `rigby render hero.rigby -a walk --out walk.gif` |

A good order: `inspect_project`, `describe_rig`, edit with `batch_edit`, `validate_project`, `lint_animations`, then
`sample_pose` or a render.

`batch_edit` runs its operations in order and saves only if all of them work:

```json
{
  "path": "hero.rigby",
  "output": "hero-nod.rigby",
  "operations": [
    { "op": "add_animation", "name": "nod" },
    { "op": "set_bone_key", "animation": "nod", "bone": "head", "channel": "rotate", "time": 0, "value": 0, "curve": "easeInOut" },
    { "op": "set_bone_key", "animation": "nod", "bone": "head", "channel": "rotate", "time": 0.4, "value": -12, "curve": "easeInOut" },
    { "op": "set_bone_key", "animation": "nod", "bone": "head", "channel": "rotate", "time": 0.8, "value": 0 }
  ]
}
```

Setup guides: https://rigby2d.com/docs/mcp.html and https://rigby2d.com/docs/cli.html
