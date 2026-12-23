// SPDX-License-Identifier: MIT OR Apache-2.0
//! Golden tests: the Rust runtime must reproduce the JavaScript runtime (src/core) frame by frame.
//! Golden files come from `tests/golden/generate.mjs`; `tests/golden/*.golden.json` are checked
//! in, and more can be given with the `RIGBY_GOLDEN_DIR` environment variable.

use rigby_runtime::json::Json;
use rigby_runtime::machine::{MachineEvent, StateMachine, Value};
use rigby_runtime::reader::read_skeleton_json;
use rigby_runtime::scene::{load_scene, scene_draw_list};
use rigby_runtime::{load_skeleton, AnimationState, Pose, SkeletonData, StateEventKind};
use std::path::{Path, PathBuf};

const DT: f64 = 1.0 / 30.0;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap()
}

fn golden_files() -> Vec<PathBuf> {
    let mut dirs = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden")];
    if let Ok(extra) = std::env::var("RIGBY_GOLDEN_DIR") {
        dirs.push(PathBuf::from(extra));
    }
    let mut files = Vec::new();
    for dir in dirs {
        for e in std::fs::read_dir(&dir).unwrap_or_else(|_| panic!("cannot read {}", dir.display())) {
            let p = e.unwrap().path();
            if p.to_string_lossy().ends_with(".golden.json") {
                files.push(p);
            }
        }
    }
    files.sort();
    files
}

struct Worst {
    world: f64,
    positions: f64,
    color: f64,
    at: String,
}

fn close(a: f64, b: f64, rel: f64) -> f64 {
    if a == b || (a.is_nan() && b.is_nan()) {
        return 0.0;
    }
    (a - b).abs() / 1f64.max(a.abs()).max(b.abs()) / rel
}

/// Plays one scenario the way generate.mjs does, returning per-frame state.
fn replay(sk: &SkeletonData, scenario: &Json, worst: &mut Worst, label: &str) -> Vec<String> {
    let mut problems = Vec::new();
    let kind = scenario.str_or("kind", "");
    let animation = scenario.str_or("animation", "");
    let mut pose = Pose::new(sk);
    pose.skin = scenario.get("skin").as_str().and_then(|s| sk.find_skin(s));
    let mut state = AnimationState::new();
    let frames = scenario.get("frames").as_array();
    let (steps, every) = match kind {
        "setup" => (1, 1),
        "mix" => (45, 2),
        "skin" => (20, 5),
        _ => (frames.len() * 3, 3),
    };
    let names: Vec<&str> = animation.split(['>', '+']).collect();
    let setup = |state: &mut AnimationState, i: usize| match kind {
        "loop" | "skin" if i == 0 => {
            state.set_animation(sk, 0, animation, true, 0.0);
        }
        "mix" => {
            if i == 0 {
                state.set_animation(sk, 0, names[0], true, 0.0);
            }
            if i == 12 {
                state.set_animation(sk, 0, names[1], true, 0.25);
                if state.set_animation(sk, 1, names[2], false, 0.0).is_some() {
                    state.current_mut(1).unwrap().alpha = 0.5;
                }
                state.add_animation(sk, 0, names[0], true, 0.2, Some(0.5));
            }
        }
        _ => {}
    };
    setup(&mut state, 0);
    let mut events: Vec<String> = Vec::new();
    let mut f = 0;
    for i in 1..=steps {
        setup(&mut state, i);
        state.update(sk, DT);
        state.apply(sk, &mut pose);
        for e in state.drain_events() {
            let name = &sk.animations[e.animation].name;
            match e.kind {
                StateEventKind::Event(ev) => events.push(format!("{}:{}@{}", e.track, ev.name, js_number(ev.time))),
                StateEventKind::Complete => events.push(format!("{}:complete:{}", e.track, name)),
                _ => {}
            }
        }
        if i % every != 0 {
            continue;
        }
        let Some(expected) = frames.get(f) else { break };
        f += 1;
        let at = format!("{label} {kind} '{animation}' frame {f}");
        let world: Vec<f64> = expected.get("world").as_array().iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect();
        for (b, m) in pose.world.iter().enumerate() {
            for (k, v) in [m.a, m.b, m.c, m.d, m.tx, m.ty].into_iter().enumerate() {
                let e = close(v, world[b * 6 + k], 1.0);
                if e > worst.world {
                    worst.world = e;
                    worst.at = format!("{at}, bone {} value {k}: rust {v} js {}", sk.bones[b].name, world[b * 6 + k]);
                }
            }
        }
        let order: Vec<usize> = expected.get("drawOrder").as_array().iter().map(|v| v.as_f64().unwrap() as usize).collect();
        if order != pose.draw_order {
            problems.push(format!("{at}: draw order differs"));
        }
        let quads = pose.quads(sk);
        let expected_quads = expected.get("quads").as_array();
        if quads.len() != expected_quads.len() {
            problems.push(format!("{at}: {} drawables, expected {}", quads.len(), expected_quads.len()));
            continue;
        }
        for (q, e) in quads.iter().zip(expected_quads) {
            if q.slot != e.num("slot", -1.0) as usize || sk.name(q.image) != e.str_or("image", "") {
                problems.push(format!("{at}: slot {} shows '{}', expected slot {} '{}'", sk.slots[q.slot].name, sk.name(q.image), e.num("slot", -1.0), e.str_or("image", "")));
                continue;
            }
            let pos = e.get("positions").as_array();
            if pos.len() != q.positions.len() {
                problems.push(format!("{at}: slot {} has {} positions, expected {}", sk.slots[q.slot].name, q.positions.len(), pos.len()));
                continue;
            }
            for (k, v) in q.positions.iter().enumerate() {
                let err = close(*v, pos[k].as_f64().unwrap_or(f64::NAN), 1.0);
                if err > worst.positions {
                    worst.positions = err;
                }
            }
            for (k, v) in q.color.iter().enumerate() {
                let err = close(*v, e.get("color").as_array()[k].as_f64().unwrap_or(f64::NAN), 1.0);
                if err > worst.color {
                    worst.color = err;
                }
            }
        }
        let expected_events: Vec<String> = expected.get("events").as_array().iter().map(|v| v.as_str().unwrap_or("").to_string()).collect();
        if expected_events != events {
            problems.push(format!("{at}: events {events:?}, expected {expected_events:?}"));
        }
        events.clear();
    }
    problems
}

/// Formats a number like JavaScript's `String(n)` for the values events use.
fn js_number(v: f64) -> String {
    if v == v.trunc() && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

#[test]
fn matches_the_javascript_runtime() {
    let root = repo_root();
    let files = golden_files();
    assert!(!files.is_empty(), "no golden files");
    let mut failures = Vec::new();
    for file in files {
        let golden = Json::parse(&std::fs::read_to_string(&file).unwrap()).unwrap();
        if golden.has("scene") || golden.has("machine") {
            continue; // see scenes_match_the_javascript_runtime and machines_match_the_javascript_runtime
        }
        let label = golden.str_or("label", "?").to_string();
        let source = root.join(golden.str_or("file", ""));
        let sk = match load_skeleton(&std::fs::read(&source).unwrap_or_else(|_| panic!("missing {}", source.display()))) {
            Ok(sk) => sk,
            Err(e) => {
                failures.push(format!("{label}: load failed: {e}"));
                continue;
            }
        };
        let mut worst = Worst { world: 0.0, positions: 0.0, color: 0.0, at: String::new() };
        let mut problems = Vec::new();
        for scenario in golden.get("scenarios").as_array() {
            problems.extend(replay(&sk, scenario, &mut worst, &label));
        }
        println!("{label}: max relative error world {:.2e}, positions {:.2e}, color {:.2e}", worst.world, worst.positions, worst.color);
        // Tolerances: float operations happen in a slightly different order than in JavaScript.
        if worst.world > 1e-6 {
            failures.push(format!("{label}: world error {:.2e} at {}", worst.world, worst.at));
        }
        if worst.positions > 1e-6 || worst.color > 1e-9 {
            failures.push(format!("{label}: drawable error positions {:.2e}, color {:.2e}", worst.positions, worst.color));
        }
        for p in problems.iter().take(8) {
            failures.push(p.clone());
        }
        if problems.len() > 8 {
            failures.push(format!("{label}: … {} more problems", problems.len() - 8));
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// Largest relative difference between a pose's world matrices and recorded ones.
fn world_error(pose: &Pose, expected: &Json) -> (f64, usize) {
    let world: Vec<f64> = expected.as_array().iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect();
    let mut worst = (0.0, 0);
    for (b, m) in pose.world.iter().enumerate() {
        for (k, v) in [m.a, m.b, m.c, m.d, m.tx, m.ty].into_iter().enumerate() {
            let e = close(v, world.get(b * 6 + k).copied().unwrap_or(f64::NAN), 1.0);
            if e > worst.0 {
                worst = (e, b);
            }
        }
    }
    worst
}

#[test]
fn scenes_match_the_javascript_runtime() {
    let root = repo_root();
    let mut failures = Vec::new();
    let mut checked = 0;
    for file in golden_files() {
        let golden = Json::parse(&std::fs::read_to_string(&file).unwrap()).unwrap();
        if !golden.has("scene") {
            continue;
        }
        checked += 1;
        let label = golden.str_or("label", "?").to_string();
        let manifest = root.join(golden.str_or("scene", ""));
        let dir = manifest.parent().unwrap().to_path_buf();
        let mut player = match load_scene(&std::fs::read(&manifest).unwrap_or_else(|_| panic!("missing {}", manifest.display())), |f| std::fs::read(dir.join(f))) {
            Ok(p) => p,
            Err(e) => {
                failures.push(format!("{label}: load failed: {e}"));
                continue;
            }
        };
        let (mut worst_world, mut worst_pos, mut at) = (0.0f64, 0.0f64, String::new());
        for shot in golden.get("shots").as_array() {
            let name = shot.str_or("shot", "");
            player.play(name, true);
            let frames = shot.get("frames").as_array();
            let mut f = 0;
            for i in 1.. {
                player.update(DT);
                if i % 3 != 0 {
                    continue;
                }
                let Some(expected) = frames.get(f) else { break };
                f += 1;
                let here = format!("{label} '{name}' frame {f}");
                if close(player.time, expected.num("time", f64::NAN), 1.0) > 1e-9 {
                    failures.push(format!("{here}: time {} expected {}", player.time, expected.num("time", f64::NAN)));
                }
                let (e, b) = world_error(&player.pose, expected.get("stage"));
                if e > worst_world {
                    worst_world = e;
                    at = format!("{here}, stage bone {}", player.stage.bones[b].name);
                }
                let layers: Vec<(f64, f64)> = scene_draw_list(&player.stage, &player.scene, &player.pose).iter().map(|l| (l.slot as f64, l.actor.map_or(-1.0, |a| a as f64))).collect();
                let want: Vec<(f64, f64)> = expected.get("layers").as_array().iter().map(|l| (l.as_array()[0].as_f64().unwrap(), l.as_array()[1].as_f64().unwrap())).collect();
                if layers != want {
                    failures.push(format!("{here}: draw list {layers:?}, expected {want:?}"));
                }
                for a in expected.get("actors").as_array() {
                    let id = a.str_or("id", "");
                    let Some(c) = player.characters.iter().find(|c| c.id == id) else {
                        failures.push(format!("{here}: no character '{id}'"));
                        continue;
                    };
                    let (e, b) = world_error(&c.pose, a.get("world"));
                    if e > worst_world {
                        worst_world = e;
                        at = format!("{here}, {id} bone {}", c.data.bones[b].name);
                    }
                    if a.get("quads").is_null() {
                        continue;
                    }
                    let quads = c.pose.quads(&c.data);
                    let want = a.get("quads").as_array();
                    if quads.len() != want.len() {
                        failures.push(format!("{here}: {id} has {} drawables, expected {}", quads.len(), want.len()));
                        continue;
                    }
                    for (q, w) in quads.iter().zip(want) {
                        if c.data.name(q.image) != w.str_or("image", "") {
                            failures.push(format!("{here}: {id} slot {} shows '{}', expected '{}'", q.slot, c.data.name(q.image), w.str_or("image", "")));
                            continue;
                        }
                        for (k, v) in q.positions.iter().enumerate() {
                            worst_pos = worst_pos.max(close(*v, w.get("positions").as_array().get(k).and_then(|x| x.as_f64()).unwrap_or(f64::NAN), 1.0));
                        }
                    }
                }
            }
            if f != frames.len() {
                failures.push(format!("{label} '{name}': {f} of {} frames played", frames.len()));
            }
        }
        println!("{label}: max relative error world {worst_world:.2e} ({at}), positions {worst_pos:.2e}");
        if worst_world > 1e-6 || worst_pos > 1e-6 {
            failures.push(format!("{label}: world error {worst_world:.2e} at {at}, positions {worst_pos:.2e}"));
        }
    }
    assert!(checked > 0, "no scene golden files");
    failures.truncate(12);
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// Rigby extension blocks (docs/state-machines-format.md) after the skeleton data load; other
/// trailing bytes are still an error.
#[test]
fn skel_extension_blocks_are_skipped() {
    let root = repo_root();
    for file in ["branding/rigbytron/export/rigbytron.skel", "test/fixtures/sample-4.2.skel"] {
        let bytes = std::fs::read(root.join(file)).unwrap();
        let payload = br#"{"version":1,"machines":[]}"#;
        let mut with_block = bytes.clone();
        with_block.extend_from_slice(b"RGBY\x01");
        with_block.push(payload.len() as u8);
        with_block.extend_from_slice(payload);
        with_block.extend_from_slice(b"RGBY\x63\x02\x00\x00"); // an unknown kind is skipped
        let plain = load_skeleton(&bytes).unwrap();
        let extended = load_skeleton(&with_block).unwrap_or_else(|e| panic!("{file}: {e}"));
        assert_eq!(plain.bones.len(), extended.bones.len(), "{file}");
        let mut junk = bytes.clone();
        junk.extend_from_slice(&[1, 2, 3]);
        assert!(load_skeleton(&junk).is_err(), "{file}: junk after the data must fail");
        let mut short = bytes.clone();
        short.extend_from_slice(b"RGBY\x01\x10{");
        assert!(load_skeleton(&short).is_err(), "{file}: a cut block must fail");
    }
}

fn base64(text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0);
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

/// Replays machine.mjs's script, comparing every frame with `frames`.
fn replay_machine(sk: &SkeletonData, golden: &Json, frames: &[Json], label: &str) -> Vec<String> {
    let mut problems = Vec::new();
    let mut machine = match StateMachine::new(sk, golden.get("machine").as_str()) {
        Ok(m) => m,
        Err(e) => return vec![format!("{label}: {e}")],
    };
    if let Some(seed) = golden.get("seed").as_f64() {
        machine.set_seed(seed as u32);
    }
    let data = machine.data.clone();
    let mut pose = Pose::new(sk);
    let dt = golden.num("dt", DT);
    let (mut world_worst, mut pos_worst, mut color_worst) = (0.0f64, 0.0f64, 0.0f64);
    let mut world_at = String::new();
    for (f, expected) in frames.iter().enumerate() {
        for op in golden.get("script").as_array() {
            let op = op.as_array();
            if op[0].as_f64() != Some(f as f64) {
                continue;
            }
            let name = op[2].as_str().unwrap_or("");
            let ok = match op[1].as_str().unwrap_or("") {
                "set" => {
                    let value = match &op[3] {
                        Json::Bool(b) => Value::Bool(*b),
                        Json::Num(n) => Value::Number(*n),
                        Json::Str(s) => Value::Enum(s.clone()),
                        Json::Arr(a) => Value::Vector([a[0].as_f64().unwrap(), a[1].as_f64().unwrap()]),
                        _ => panic!("bad value"),
                    };
                    machine.set(name, value)
                }
                "fire" => machine.fire(name),
                "travel" => machine.travel(name, op[3].as_str().unwrap_or("")),
                _ => machine.set_state(sk, name, op[3].as_str().unwrap_or(""), op[4].as_f64().unwrap_or(0.0)),
            };
            if !ok {
                problems.push(format!("{label}: script op failed at frame {f}"));
            }
        }
        machine.update(sk, golden.get("steps").get(&f.to_string()).as_f64().unwrap_or(dt));
        machine.apply(sk, &mut pose);
        let at = format!("{label} frame {f}");
        let log: Vec<String> = machine
            .drain_events()
            .into_iter()
            .map(|e| {
                let layer = |l: usize| &data.layers[l];
                match e {
                    MachineEvent::StateEnter { layer: l, state } => format!("enter {}/{}", layer(l).name, layer(l).states[state].name),
                    MachineEvent::StateExit { layer: l, state } => format!("exit {}/{}", layer(l).name, layer(l).states[state].name),
                    MachineEvent::TransitionStart { layer: l, from, to } => format!("start {} {}>{}", layer(l).name, layer(l).states[from].name, layer(l).states[to].name),
                    MachineEvent::TransitionEnd { layer: l, from, to } => format!("end {} {}>{}", layer(l).name, layer(l).states[from].name, layer(l).states[to].name),
                    MachineEvent::Event { layer: l, state, event } => format!(
                        "event {}/{} {} {} {} {} {}",
                        layer(l).name,
                        layer(l).states[state].name,
                        event.name,
                        event.int,
                        js_number(event.float),
                        event.string.unwrap_or_default(),
                        event.loop_index
                    ),
                }
            })
            .collect();
        let expected_log: Vec<String> = expected.get("log").as_array().iter().map(|v| v.as_str().unwrap_or("").to_string()).collect();
        if log != expected_log {
            problems.push(format!("{at}: callbacks {log:?}, expected {expected_log:?}"));
        }
        for (l, want) in expected.get("states").as_array().iter().enumerate() {
            let want = want.as_str().unwrap_or("");
            let parts: Vec<&str> = want.split(' ').collect();
            let state = machine.current_state(l).unwrap_or("");
            let ok = match machine.transition_of(l) {
                None => parts.len() == 1 && parts[0] == state,
                Some((from, to, p)) => parts.len() == 3 && parts[0] == state && parts[1] == format!("{from}>{to}") && (parts[2].parse::<f64>().unwrap_or(f64::NAN) - p).abs() < 1e-9,
            };
            if !ok {
                problems.push(format!("{at}: layer {l} is '{state}' {:?}, expected '{want}'", machine.transition_of(l)));
            }
        }
        let world: Vec<f64> = expected.get("world").as_array().iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect();
        for (b, m) in pose.world.iter().enumerate() {
            for (k, v) in [m.a, m.b, m.c, m.d, m.tx, m.ty].into_iter().enumerate() {
                let e = close(v, world[b * 6 + k], 1.0);
                if e > world_worst {
                    world_worst = e;
                    world_at = format!("{at}, bone {} value {k}: rust {v} js {}", sk.bones[b].name, world[b * 6 + k]);
                }
            }
        }
        let order: Vec<usize> = expected.get("drawOrder").as_array().iter().map(|v| v.as_f64().unwrap() as usize).collect();
        if order != pose.draw_order {
            problems.push(format!("{at}: draw order {:?}, expected {order:?}", pose.draw_order));
        }
        let quads = pose.quads(sk);
        let expected_quads = expected.get("quads").as_array();
        if quads.len() != expected_quads.len() {
            problems.push(format!("{at}: {} drawables, expected {}", quads.len(), expected_quads.len()));
            continue;
        }
        for (q, e) in quads.iter().zip(expected_quads) {
            if q.slot != e.num("slot", -1.0) as usize || sk.name(q.image) != e.str_or("image", "") {
                problems.push(format!("{at}: slot {} shows '{}', expected '{}'", sk.slots[q.slot].name, sk.name(q.image), e.str_or("image", "")));
                continue;
            }
            for (k, v) in q.positions.iter().enumerate() {
                pos_worst = pos_worst.max(close(*v, e.get("positions").as_array()[k].as_f64().unwrap_or(f64::NAN), 1.0));
            }
            for (k, v) in q.color.iter().enumerate() {
                color_worst = color_worst.max(close(*v, e.get("color").as_array()[k].as_f64().unwrap_or(f64::NAN), 1.0));
            }
        }
    }
    println!("{label}: max relative error world {world_worst:.2e}, positions {pos_worst:.2e}, color {color_worst:.2e}");
    if world_worst > 1e-9 {
        problems.push(format!("{label}: world error {world_worst:.2e} at {world_at}"));
    }
    if pos_worst > 1e-9 || color_worst > 1e-9 {
        problems.push(format!("{label}: drawable error positions {pos_worst:.2e}, color {color_worst:.2e}"));
    }
    problems
}

#[test]
fn machines_match_the_javascript_runtime() {
    let mut failures = Vec::new();
    let mut checked = 0;
    for file in golden_files() {
        let golden = Json::parse(&std::fs::read_to_string(&file).unwrap()).unwrap();
        if !golden.has("machine") {
            continue;
        }
        checked += 1;
        let label = file.file_name().unwrap().to_string_lossy().to_string();
        match read_skeleton_json(golden.get("skeleton")) {
            Ok(sk) => failures.extend(replay_machine(&sk, &golden, golden.get("frames").as_array(), &format!("{label} (json)"))),
            Err(e) => failures.push(format!("{label}: load failed: {e}")),
        }
        match load_skeleton(&base64(golden.str_or("skel", ""))) {
            Ok(sk) => failures.extend(replay_machine(&sk, &golden, golden.get("skelFrames").as_array(), &format!("{label} (skel)"))),
            Err(e) => failures.push(format!("{label}: .skel load failed: {e}")),
        }
    }
    assert!(checked > 0, "no machine golden files");
    let shown: Vec<String> = failures.iter().take(12).cloned().collect();
    assert!(failures.is_empty(), "\n{}\n({} problems)", shown.join("\n"), failures.len());
}
