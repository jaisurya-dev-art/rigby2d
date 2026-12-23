// SPDX-License-Identifier: MIT OR Apache-2.0
//! State machines (docs/state-machines-format.md), a port of `src/core/statemachine.js` that must
//! match it frame by frame. `compile_machine` turns a machine as stored into flat, index-based data;
//! `StateMachine` plays it: inputs, layers of states and transitions, events and pose mixing.
//!
//! ```no_run
//! use rigby_runtime::{load_skeleton, machine::{StateMachine, Value}, Pose};
//! let data = load_skeleton(&std::fs::read("hero.skel").unwrap()).unwrap();
//! let mut pose = Pose::new(&data);
//! let mut machine = StateMachine::new(&data, Some("hero")).unwrap();
//! machine.set("speed", Value::Number(0.7));
//! machine.fire("jump");
//! machine.update(&data, 1.0 / 60.0);
//! machine.apply(&data, &mut pose);
//! for event in machine.drain_events() { /* state changes and event keys */ }
//! ```

use std::cell::Cell;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};

use crate::blend2d::{directional_weights, directions, freeform_weights, triangulate, Directions, Triangulation};
use crate::curve::Curve;
use crate::json::Json;
use crate::model::SkeletonData;
use crate::pose::Pose;
use crate::posemix::{Inertia, Mask, PoseFrame, PoseMix, Source};
use crate::reader::LoadError;
use crate::state::Event;

/// The newest format version this runtime reads.
pub const MACHINE_VERSION: f64 = 1.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InputKind {
    Bool,
    Number,
    Trigger,
    Enum,
    Vector2,
}

#[derive(Clone, Debug)]
pub struct InputData {
    pub name: String,
    pub kind: InputKind,
    /// The first value slot (a vector2 owns two: x, then y).
    pub slot: usize,
    pub min: f64,
    pub max: f64,
    pub values: Vec<String>,
    pub default: Vec<f64>,
    /// Seconds a fired trigger waits for a transition (0: only the next update).
    pub buffer: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StateKind {
    Animation,
    Blend1d,
    Blend2d,
    Direct,
    Empty,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sync {
    Normalized,
    Markers,
    None,
}

#[derive(Clone, Debug)]
pub struct PointData {
    pub animation: usize,
    /// 1D position.
    pub at: f64,
    /// 2D position.
    pub at2: [f64; 2],
    /// A direct blend's weight input.
    pub input: usize,
}

#[derive(Clone, Debug)]
pub struct StateData {
    pub name: String,
    pub index: usize,
    pub kind: StateKind,
    pub group: Option<usize>,
    /// The groups containing the state, outermost first.
    pub groups: Vec<usize>,
    pub speed: f64,
    pub speed_input: Option<usize>,
    pub looping: bool,
    pub animation: Option<usize>,
    pub input: Option<usize>,
    pub points: Vec<PointData>,
    pub sync: Sync,
    pub directional: bool,
    at: Vec<[f64; 2]>,
    triangulation: Triangulation,
    directions: Directions,
    pub enter: Vec<Action>,
    pub exit: Vec<Action>,
    pub transitions: Vec<usize>,
}

#[derive(Clone, Debug)]
pub struct GroupData {
    pub name: String,
    pub parent: Option<usize>,
    pub entry: usize,
    pub transitions: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum From {
    Any,
    Group(usize),
    State(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Interrupt {
    None,
    Source,
    Target,
    SourceThenTarget,
    TargetThenSource,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CondKind {
    Value,
    Y,
    Length,
}

#[derive(Clone, Debug)]
pub struct Condition {
    kind: CondKind,
    slot: usize,
    op: u8,
    value: f64,
}

#[derive(Clone, Debug)]
pub enum Action {
    SetInput { input: usize, value: Vec<f64> },
    Fire { input: usize },
    Event { name: String, int: Option<i64>, float: Option<f64>, string: Option<String> },
}

#[derive(Clone, Debug)]
pub struct TransitionData {
    /// Index in the layer's list (-1 for `set_state`).
    pub index: isize,
    pub from: From,
    pub to: usize,
    pub conditions: Vec<Condition>,
    pub exit_time: Option<f64>,
    /// The part of the source, in normalized time, in which it may fire.
    pub window: Option<(f64, f64)>,
    /// Its share in a random pick among the weighted transitions that may fire (0: not random).
    pub weight: f64,
    /// Whether a random pick may take it twice in a row.
    pub repeat: bool,
    pub duration: f64,
    pub normalized_duration: bool,
    pub offset: f64,
    pub curve: Curve,
    pub smooth: bool,
    pub inertialize: bool,
    pub sync_markers: bool,
    pub interrupt: Interrupt,
    pub ordered: bool,
    pub self_: bool,
    pub actions: Vec<Action>,
}

#[derive(Clone, Debug)]
pub struct LayerData {
    pub name: String,
    pub additive: bool,
    pub weight: f64,
    pub weight_input: Option<usize>,
    pub mask: Option<Mask>,
    pub entry: usize,
    pub states: Vec<StateData>,
    pub groups: Vec<GroupData>,
    pub transitions: Vec<TransitionData>,
    pub any: Vec<usize>,
}

/// A compiled machine.
#[derive(Clone, Debug)]
pub struct MachineData {
    pub name: String,
    pub inputs: Vec<InputData>,
    pub slots: usize,
    pub layers: Vec<LayerData>,
}

impl MachineData {
    pub fn input(&self, name: &str) -> Option<&InputData> {
        self.inputs.iter().find(|i| i.name == name)
    }
}

fn fail<T>(what: String) -> Result<T, LoadError> {
    Err(LoadError(format!("state machine: {what}")))
}

/// Names of the machines stored with the skeleton.
pub fn machine_names(sk: &SkeletonData) -> Vec<String> {
    sk.state_machines.as_ref().map_or(Vec::new(), |sm| sm.get("machines").as_array().iter().filter_map(|m| m.get("name").as_str().map(str::to_string)).collect())
}

/// Compiles machine `name` (the first when None) of the skeleton.
pub fn compile_machine(sk: &SkeletonData, name: Option<&str>) -> Result<MachineData, LoadError> {
    let Some(sm) = sk.state_machines.as_ref() else { return fail("the skeleton has no state machines".into()) };
    let version = sm.get("version").as_f64().unwrap_or(1.0);
    if version > MACHINE_VERSION {
        return fail(format!("the state machines use format version {version}; this runtime reads up to {MACHINE_VERSION}"));
    }
    let list = sm.get("machines").as_array();
    let m = match name {
        None => list.first(),
        Some(n) => list.iter().find(|m| m.get("name").as_str() == Some(n)),
    };
    let Some(m) = m else { return fail(format!("no state machine named '{}'", name.unwrap_or(""))) };
    compile(m, sk)
}

fn compile(m: &Json, sk: &SkeletonData) -> Result<MachineData, LoadError> {
    let animation_of = |n: &Json| -> Result<usize, LoadError> {
        let n = n.as_str().unwrap_or("");
        sk.animations.iter().position(|a| a.name == n).map_or_else(|| fail(format!("unknown animation '{n}'")), Ok)
    };
    let mut inputs: Vec<InputData> = Vec::new();
    let mut slots = 0;
    for def in m.get("inputs").as_array() {
        let name = def.get("name").as_str().unwrap_or("").to_string();
        let kind = match def.get("type").as_str() {
            Some("bool") => InputKind::Bool,
            Some("number") => InputKind::Number,
            Some("trigger") => InputKind::Trigger,
            Some("enum") => InputKind::Enum,
            Some("vector2") => InputKind::Vector2,
            other => return fail(format!("input '{name}' has an unknown type {other:?}")),
        };
        let mut input = InputData { name, kind, slot: slots, min: f64::NEG_INFINITY, max: f64::INFINITY, values: Vec::new(), default: vec![0.0], buffer: 0.0 };
        match kind {
            InputKind::Number => {
                input.min = def.get("min").as_f64().unwrap_or(f64::NEG_INFINITY);
                input.max = def.get("max").as_f64().unwrap_or(f64::INFINITY);
                input.default = vec![clamp(def.get("default").as_f64().unwrap_or(0.0), input.min, input.max)];
            }
            InputKind::Bool => input.default = vec![if def.get("default").as_bool() == Some(true) { 1.0 } else { 0.0 }],
            InputKind::Enum => {
                input.values = def.get("values").as_array().iter().map(|v| v.as_str().unwrap_or("").to_string()).collect();
                input.default = vec![match def.get("default").as_str() {
                    None => 0.0,
                    Some(d) => input.values.iter().position(|v| v == d).map_or(-1.0, |i| i as f64),
                }];
            }
            InputKind::Vector2 => {
                let d = def.get("default").as_array();
                input.default = if d.len() == 2 { vec![d[0].as_f64().unwrap_or(0.0), d[1].as_f64().unwrap_or(0.0)] } else { vec![0.0, 0.0] };
            }
            InputKind::Trigger => input.buffer = def.get("buffer").as_f64().unwrap_or(0.0),
        }
        slots += if kind == InputKind::Vector2 { 2 } else { 1 };
        inputs.push(input);
    }
    let input_of = |n: &Json| -> Result<Option<usize>, LoadError> {
        match n.as_str() {
            None => Ok(None),
            Some(n) => inputs.iter().position(|i| i.name == n).map_or_else(|| fail(format!("unknown input '{n}'")), |i| Ok(Some(i))),
        }
    };
    let actions = |list: &Json, on: Option<&str>| -> Result<Vec<Action>, LoadError> {
        let mut out = Vec::new();
        for a in list.as_array() {
            if on.is_some() && a.get("on").as_str() != on {
                continue;
            }
            match a.get("type").as_str() {
                Some("event") => out.push(Action::Event {
                    name: a.get("name").as_str().unwrap_or("").to_string(),
                    int: a.get("int").as_f64().map(|v| v as i64),
                    float: a.get("float").as_f64(),
                    string: a.get("string").as_str().map(str::to_string),
                }),
                Some("fire") => out.push(Action::Fire { input: input_of(a.get("input"))?.unwrap_or(0) }),
                _ => {
                    let Some(i) = input_of(a.get("input"))? else { return fail("an action has no input".into()) };
                    out.push(Action::SetInput { input: i, value: input_value_json(&inputs[i], a.get("value")) });
                }
            }
        }
        Ok(out)
    };

    let mut layers = Vec::new();
    for l in m.get("layers").as_array() {
        let groups_json = l.get("groups").as_array();
        let states_json = l.get("states").as_array();
        let group_index = |n: &str| groups_json.iter().position(|g| g.get("name").as_str() == Some(n));
        let state_index = |n: &str| states_json.iter().position(|s| s.get("name").as_str() == Some(n));
        let leaf = |n: &str| -> Result<usize, LoadError> {
            let mut n = n.to_string();
            for _ in 0..=groups_json.len() {
                if let Some(s) = state_index(&n) {
                    return Ok(s);
                }
                let Some(g) = group_index(&n) else { break };
                n = groups_json[g].get("entry").as_str().unwrap_or("").to_string();
            }
            fail(format!("unknown state '{n}'"))
        };
        let mut groups = Vec::new();
        for g in groups_json {
            let name = g.get("name").as_str().unwrap_or("").to_string();
            let parent = match g.get("parent").as_str() {
                Some(p) => Some(group_index(p).map_or_else(|| fail(format!("unknown group '{p}'")), Ok)?),
                None => None,
            };
            let entry = leaf(&name)?;
            groups.push(GroupData { name, parent, entry, transitions: Vec::new() });
        }
        let mut states = Vec::new();
        for (index, s) in states_json.iter().enumerate() {
            let kind = match s.get("type").as_str() {
                Some("animation") => StateKind::Animation,
                Some("blend1d") => StateKind::Blend1d,
                Some("blend2d") => StateKind::Blend2d,
                Some("direct") => StateKind::Direct,
                Some("empty") => StateKind::Empty,
                other => return fail(format!("state has an unknown type {other:?}")),
            };
            let group = match s.get("group").as_str() {
                Some(g) => Some(group_index(g).map_or_else(|| fail(format!("unknown group '{g}'")), Ok)?),
                None => None,
            };
            let sync = match s.get("sync").as_str() {
                Some("normalized") => Sync::Normalized,
                Some("markers") => Sync::Markers,
                Some("none") => Sync::None,
                _ => {
                    if kind == StateKind::Direct {
                        Sync::None
                    } else {
                        Sync::Normalized
                    }
                }
            };
            let mut st = StateData {
                name: s.get("name").as_str().unwrap_or("").to_string(),
                index,
                kind,
                group,
                groups: Vec::new(),
                speed: s.get("speed").as_f64().unwrap_or(1.0),
                speed_input: input_of(s.get("speedInput"))?,
                looping: s.get("loop").as_bool().unwrap_or(true),
                animation: None,
                input: None,
                points: Vec::new(),
                sync,
                directional: s.get("mode").as_str() == Some("directional"),
                at: Vec::new(),
                triangulation: Triangulation::default(),
                directions: Directions::default(),
                enter: actions(s.get("actions"), Some("enter"))?,
                exit: actions(s.get("actions"), Some("exit"))?,
                transitions: Vec::new(),
            };
            let point = |p: &Json| -> Result<PointData, LoadError> { Ok(PointData { animation: animation_of(p.get("animation"))?, at: 0.0, at2: [0.0, 0.0], input: 0 }) };
            match kind {
                StateKind::Animation => st.animation = Some(animation_of(s.get("animation"))?),
                StateKind::Blend1d => {
                    st.input = input_of(s.get("input"))?;
                    for p in s.get("points").as_array() {
                        st.points.push(PointData { at: p.get("at").as_f64().unwrap_or(0.0), ..point(p)? });
                    }
                    // Sorted by position; equal positions keep file order (the sort is stable).
                    st.points.sort_by(|a, b| a.at.partial_cmp(&b.at).unwrap_or(std::cmp::Ordering::Equal));
                }
                StateKind::Blend2d => {
                    st.input = input_of(s.get("input"))?;
                    for p in s.get("points").as_array() {
                        let at = p.get("at").as_array();
                        let at2 = [at.first().and_then(Json::as_f64).unwrap_or(0.0), at.get(1).and_then(Json::as_f64).unwrap_or(0.0)];
                        st.points.push(PointData { at2, ..point(p)? });
                    }
                    st.at = st.points.iter().map(|p| p.at2).collect();
                    if st.directional {
                        st.directions = directions(&st.at);
                    } else {
                        st.triangulation = triangulate(&st.at);
                    }
                }
                StateKind::Direct => {
                    for p in s.get("points").as_array() {
                        let Some(input) = input_of(p.get("input"))? else { return fail("a direct blend point has no input".into()) };
                        st.points.push(PointData { input, ..point(p)? });
                    }
                }
                StateKind::Empty => {}
            }
            if matches!(kind, StateKind::Blend1d | StateKind::Blend2d) && (st.input.is_none() || st.points.is_empty()) {
                return fail(format!("blend state '{}' needs an input and points", st.name));
            }
            states.push(st);
        }
        for s in states.iter_mut() {
            let mut chain = Vec::new();
            let mut g = s.group;
            while let Some(gi) = g {
                chain.insert(0, gi);
                g = groups[gi].parent;
            }
            s.groups = chain;
        }
        let mut any = Vec::new();
        let mut transitions = Vec::new();
        for (i, t) in l.get("transitions").as_array().iter().enumerate() {
            let from_name = t.get("from").as_str().unwrap_or("");
            let from = if from_name == "any" {
                any.push(i);
                From::Any
            } else if let Some(g) = group_index(from_name) {
                groups[g].transitions.push(i);
                From::Group(g)
            } else if let Some(s) = state_index(from_name) {
                states[s].transitions.push(i);
                From::State(s)
            } else {
                return fail(format!("unknown state '{from_name}'"));
            };
            let mut conditions = Vec::new();
            for c in t.get("conditions").as_array() {
                let Some(ii) = input_of(c.get("input"))? else { return fail("a condition has no input".into()) };
                let input = &inputs[ii];
                let op = op_code(c.get("op").as_str());
                let (kind, op, value) = match input.kind {
                    InputKind::Bool => (CondKind::Value, 0, if c.get("value").as_bool() == Some(false) { 0.0 } else { 1.0 }),
                    InputKind::Trigger => (CondKind::Value, 0, 1.0),
                    InputKind::Number => (CondKind::Value, op, c.get("value").as_f64().unwrap_or(0.0)),
                    InputKind::Enum => (CondKind::Value, op, c.get("value").as_str().and_then(|v| input.values.iter().position(|x| x == v)).map_or(-1.0, |i| i as f64)),
                    InputKind::Vector2 => (
                        match c.get("component").as_str() {
                            Some("y") => CondKind::Y,
                            Some("length") => CondKind::Length,
                            _ => CondKind::Value,
                        },
                        op,
                        c.get("value").as_f64().unwrap_or(0.0),
                    ),
                };
                conditions.push(Condition { kind, slot: input.slot, op, value });
            }
            let curve_json = t.get("curve");
            let curve = match curve_json.as_array() {
                [a, b, c, d] => Curve::Bezier([a.as_f64().unwrap_or(0.0), b.as_f64().unwrap_or(0.0), c.as_f64().unwrap_or(1.0), d.as_f64().unwrap_or(1.0)]),
                _ => Curve::Linear,
            };
            transitions.push(TransitionData {
                index: i as isize,
                from,
                to: leaf(t.get("to").as_str().unwrap_or(""))?,
                conditions,
                exit_time: t.get("exitTime").as_f64(),
                window: match t.get("window").as_array() {
                    [a, b] => Some((a.as_f64().unwrap_or(0.0), b.as_f64().unwrap_or(1.0))),
                    _ => None,
                },
                weight: t.get("weight").as_f64().unwrap_or(0.0),
                repeat: t.get("repeat").as_bool().unwrap_or(true),
                duration: t.get("duration").as_f64().unwrap_or(0.0),
                normalized_duration: t.get("durationUnit").as_str() == Some("normalized"),
                offset: t.get("offset").as_f64().unwrap_or(0.0),
                curve,
                smooth: curve_json.as_str() == Some("smooth"),
                inertialize: t.get("mode").as_str() == Some("inertialize"),
                sync_markers: t.get("syncMarkers").as_bool().unwrap_or(false),
                interrupt: match t.get("interrupt").as_str() {
                    Some("source") => Interrupt::Source,
                    Some("target") => Interrupt::Target,
                    Some("sourceThenTarget") => Interrupt::SourceThenTarget,
                    Some("targetThenSource") => Interrupt::TargetThenSource,
                    _ => Interrupt::None,
                },
                ordered: t.get("orderedInterruption").as_bool().unwrap_or(true),
                self_: t.get("self").as_bool().unwrap_or(false),
                actions: actions(t.get("actions"), None)?,
            });
        }
        let mask = if l.get("mask").is_object() {
            let mj = l.get("mask");
            let d = mj.get("default").as_f64().unwrap_or(1.0);
            let mut bones = vec![d; sk.bones.len()];
            let mut slot_w = vec![d; sk.slots.len()];
            for (n, w) in mj.get("bones").entries() {
                if let Some(i) = sk.bones.iter().position(|b| &b.name == n) {
                    bones[i] = w.as_f64().unwrap_or(d);
                }
            }
            for (n, w) in mj.get("slots").entries() {
                if let Some(i) = sk.slots.iter().position(|s| &s.name == n) {
                    slot_w[i] = w.as_f64().unwrap_or(d);
                }
            }
            let constraints = mj.get("constraints").entries().iter().map(|(n, w)| (n.clone(), w.as_f64().unwrap_or(d))).collect();
            Some(Mask { default: d, bones, slots: slot_w, constraints })
        } else {
            None
        };
        if states.is_empty() {
            return fail("a layer has no states".into());
        }
        layers.push(LayerData {
            name: l.get("name").as_str().unwrap_or("").to_string(),
            additive: l.get("mode").as_str() == Some("additive"),
            weight: l.get("weight").as_f64().unwrap_or(1.0),
            weight_input: input_of(l.get("weightInput"))?,
            mask,
            entry: leaf(l.get("entry").as_str().unwrap_or(""))?,
            states,
            groups,
            transitions,
            any,
        });
    }
    Ok(MachineData { name: m.get("name").as_str().unwrap_or("").to_string(), inputs, slots, layers })
}

fn op_code(op: Option<&str>) -> u8 {
    match op {
        Some("==") => 0,
        Some("!=") => 1,
        Some("<") => 2,
        Some("<=") => 3,
        Some(">") => 4,
        _ => 5,
    }
}

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

fn input_value_json(input: &InputData, v: &Json) -> Vec<f64> {
    match input.kind {
        InputKind::Bool => vec![if json_truthy(v) { 1.0 } else { 0.0 }],
        InputKind::Number => vec![clamp(v.as_f64().unwrap_or(0.0), input.min, input.max)],
        InputKind::Enum => vec![v.as_str().and_then(|s| input.values.iter().position(|x| x == s)).map_or(-1.0, |i| i as f64)],
        InputKind::Vector2 => {
            let a = v.as_array();
            vec![a.first().and_then(Json::as_f64).unwrap_or(0.0), a.get(1).and_then(Json::as_f64).unwrap_or(0.0)]
        }
        InputKind::Trigger => vec![1.0],
    }
}

fn json_truthy(v: &Json) -> bool {
    match v {
        Json::Null => false,
        Json::Bool(b) => *b,
        Json::Num(n) => *n != 0.0 && !n.is_nan(),
        Json::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn condition_holds(c: &Condition, v: &[f64]) -> bool {
    let x = match c.kind {
        CondKind::Length => v[c.slot].hypot(v[c.slot + 1]),
        CondKind::Y => v[c.slot + 1],
        CondKind::Value => v[c.slot],
    };
    match c.op {
        0 => x == c.value,
        1 => x != c.value,
        2 => x < c.value,
        3 => x <= c.value,
        4 => x > c.value,
        _ => x >= c.value,
    }
}

fn transition_curve(tr: &TransitionData, t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    if tr.smooth {
        return t * t * (3.0 - 2.0 * t);
    }
    match tr.curve {
        Curve::Bezier(_) => tr.curve.ease(t, 0),
        _ => t,
    }
}

// ---- Playback ----

/// An input value as `set` takes it and `get` gives it.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Bool(bool),
    Number(f64),
    Enum(String),
    Vector([f64; 2]),
}

/// What a state machine reports, in order (drain them with `drain_events`). Layers and states are
/// indices; `MachineData` has their names.
#[derive(Clone, Debug, PartialEq)]
pub enum MachineEvent {
    StateEnter { layer: usize, state: usize },
    StateExit { layer: usize, state: usize },
    TransitionStart { layer: usize, from: usize, to: usize },
    TransitionEnd { layer: usize, from: usize, to: usize },
    Event { layer: usize, state: usize, event: Event },
}

#[derive(Clone, Debug)]
struct Track {
    state: usize,
    time: f64,
    last_time: f64,
    phase: f64,
    last_phase: f64,
    point_times: Vec<f64>,
    last_point_times: Vec<f64>,
    weights: Vec<f64>,
    n0: f64,
    n1: f64,
    fresh: bool,
}

#[derive(Clone, Debug)]
struct Active {
    tr: TransitionData,
    source: Track,
    source_state: usize,
    elapsed: f64,
    duration: f64,
    frozen: bool,
    frame: Option<PoseFrame>,
    inertia: Option<Inertia>,
}

#[derive(Clone, Debug)]
struct Layer {
    current: Option<Track>,
    transition: Option<Active>,
    result: Option<PoseFrame>,
    prev_result: Option<PoseFrame>,
    result_dt: f64,
    travel: Option<Vec<usize>>,
}

struct Marker {
    time: f64,
    name: String,
}

/// The seed the next machine gets.
static NEXT_SEED: AtomicU32 = AtomicU32::new(1);

/// One character's state machine.
pub struct StateMachine {
    pub data: Rc<MachineData>,
    values: Vec<f64>,
    trigger_stamp: Vec<f64>,
    /// Per slot: the seconds a fired trigger still waits for a transition (its buffer).
    trigger_left: Vec<f64>,
    /// Per slot: whether a transition used the trigger (kept until it is fired again).
    trigger_used: Vec<bool>,
    seed: u32,
    /// The random generator's state.
    random: Cell<u32>,
    /// Per layer and transition: true for the last one picked at random among those with its `from`.
    picked: Vec<Vec<Cell<bool>>>,
    updates: f64,
    /// Seconds since the last `apply`, simulated by physics constraints then.
    pub physics_delta: f64,
    mix: PoseMix,
    inertial: bool,
    markers: Vec<Vec<Marker>>,
    durations: Vec<f64>,
    layers: Vec<Layer>,
    started: bool,
    events: Vec<MachineEvent>,
}

impl StateMachine {
    /// The machine `name` (the first when None) of the skeleton.
    pub fn new(sk: &SkeletonData, name: Option<&str>) -> Result<StateMachine, LoadError> {
        Ok(StateMachine::from_data(sk, Rc::new(compile_machine(sk, name)?)))
    }

    /// A machine from compiled data (shared by every character that plays it).
    pub fn from_data(sk: &SkeletonData, data: Rc<MachineData>) -> StateMachine {
        let markers = sk
            .animations
            .iter()
            .map(|a| {
                let mut list: Vec<Marker> = a.markers.iter().map(|m| Marker { time: m.time, name: m.name.clone() }).collect();
                list.sort_by(|x, y| x.time.partial_cmp(&y.time).unwrap_or(std::cmp::Ordering::Equal));
                list
            })
            .collect();
        let inertial = data.layers.iter().any(|l| l.transitions.iter().any(|t| t.inertialize));
        let mut m = StateMachine {
            values: vec![0.0; data.slots],
            trigger_stamp: vec![-1.0; data.slots],
            trigger_left: vec![0.0; data.slots],
            trigger_used: vec![false; data.slots],
            seed: NEXT_SEED.fetch_add(1, Ordering::Relaxed),
            random: Cell::new(0),
            picked: Vec::new(),
            updates: 0.0,
            physics_delta: 0.0,
            mix: PoseMix::default(),
            inertial,
            markers,
            durations: sk.animations.iter().map(|a| a.duration).collect(),
            layers: Vec::new(),
            started: false,
            events: Vec::new(),
            data,
        };
        m.reset();
        m
    }

    /// Back to the start: default inputs, every layer at its entry (entered on the next update).
    pub fn reset(&mut self) {
        let data = Rc::clone(&self.data);
        for input in &data.inputs {
            for (k, v) in input.default.iter().enumerate() {
                self.values[input.slot + k] = *v;
            }
        }
        self.trigger_stamp.fill(-1.0);
        self.trigger_left.fill(0.0);
        self.trigger_used.fill(false);
        self.random.set(self.seed);
        self.picked = data.layers.iter().map(|l| vec![Cell::new(false); l.transitions.len()]).collect();
        self.layers = data.layers.iter().map(|_| Layer { current: None, transition: None, result: None, prev_result: None, result_dt: 0.0, travel: None }).collect();
        self.started = false;
    }

    /// Starts the random picks from `seed`: the same seed, inputs and updates give the same picks in
    /// every runtime. `reset` starts from it again. Without one, each machine made gets the next number.
    pub fn set_seed(&mut self, seed: u32) {
        self.seed = seed;
        self.random.set(seed);
    }

    /// The next random number, 0 up to 1 (mulberry32, as every runtime).
    fn next_random(&self) -> f64 {
        let mut x = self.random.get().wrapping_add(0x6d2b79f5);
        self.random.set(x);
        x = (x ^ (x >> 15)).wrapping_mul(x | 1);
        x ^= x.wrapping_add((x ^ (x >> 7)).wrapping_mul(x | 61));
        (x ^ (x >> 14)) as f64 / 4294967296.0
    }

    /// Picks one of `list` (transitions with a weight that may fire now) by weight.
    fn pick(&self, li: usize, mut list: Vec<usize>) -> usize {
        let d = &self.data.layers[li];
        let picked = &self.picked[li];
        let first = &d.transitions[list[0]];
        // One that does not repeat sits out when it was the last one picked, if there is another.
        if list.len() > 1 {
            list.retain(|&i| d.transitions[i].repeat || !picked[i].get());
        }
        let mut chosen = list[list.len() - 1];
        if list.len() > 1 {
            let mut total = 0.0;
            for &i in &list {
                total += d.transitions[i].weight;
            }
            let mut r = self.next_random() * total;
            for &i in &list {
                r -= d.transitions[i].weight;
                if r < 0.0 {
                    chosen = i;
                    break;
                }
            }
        }
        for (i, t) in d.transitions.iter().enumerate() {
            if t.from == first.from {
                picked[i].set(i == chosen);
            }
        }
        chosen
    }

    /// Takes the events reported since the last call.
    pub fn drain_events(&mut self) -> Vec<MachineEvent> {
        std::mem::take(&mut self.events)
    }

    fn input_index(&self, name: &str) -> Option<usize> {
        self.data.inputs.iter().position(|i| i.name == name)
    }

    /// Sets an input. False, changing nothing, for an unknown input or a value of the wrong kind.
    /// A trigger takes `Value::Bool(true)` (the same as `fire`).
    pub fn set(&mut self, name: &str, value: Value) -> bool {
        let Some(i) = self.input_index(name) else { return false };
        let data = Rc::clone(&self.data);
        let input = &data.inputs[i];
        let v: Vec<f64> = match (input.kind, &value) {
            (InputKind::Bool, Value::Bool(b)) => vec![if *b { 1.0 } else { 0.0 }],
            (InputKind::Number, Value::Number(n)) if n.is_finite() => vec![clamp(*n, input.min, input.max)],
            (InputKind::Trigger, Value::Bool(true)) => return self.fire(name),
            (InputKind::Enum, Value::Enum(s)) => match input.values.iter().position(|x| x == s) {
                Some(k) => vec![k as f64],
                None => return false,
            },
            (InputKind::Vector2, Value::Vector(v)) if v[0].is_finite() && v[1].is_finite() => vec![v[0], v[1]],
            _ => return false,
        };
        for (k, x) in v.iter().enumerate() {
            self.values[input.slot + k] = *x;
        }
        true
    }

    /// An input's value (a trigger: whether it is set), or None if unknown.
    pub fn get(&self, name: &str) -> Option<Value> {
        let input = &self.data.inputs[self.input_index(name)?];
        let v = self.values[input.slot];
        Some(match input.kind {
            InputKind::Bool | InputKind::Trigger => Value::Bool(v != 0.0),
            InputKind::Enum => Value::Enum(input.values.get(v as usize).cloned().unwrap_or_default()),
            InputKind::Vector2 => Value::Vector([v, self.values[input.slot + 1]]),
            InputKind::Number => Value::Number(v),
        })
    }

    /// Fires a trigger: it stays set until the end of the next update or, with a buffer, until a
    /// transition uses it or the buffer's seconds have passed. False if not a trigger.
    pub fn fire(&mut self, name: &str) -> bool {
        let Some(i) = self.input_index(name) else { return false };
        let input = &self.data.inputs[i];
        if input.kind != InputKind::Trigger {
            return false;
        }
        self.set_trigger(i, self.updates);
        true
    }

    /// Sets a trigger, for update `stamp` and as long after it as its buffer lasts.
    fn set_trigger(&mut self, input: usize, stamp: f64) {
        let (slot, buffer) = (self.data.inputs[input].slot, self.data.inputs[input].buffer);
        self.values[slot] = 1.0;
        self.trigger_stamp[slot] = stamp;
        self.trigger_left[slot] = buffer;
        self.trigger_used[slot] = false;
    }

    /// Index of a layer by name.
    pub fn layer_index(&self, name: &str) -> Option<usize> {
        self.data.layers.iter().position(|l| l.name == name)
    }

    /// Name of a layer's current state (the target while a transition blends).
    pub fn current_state(&self, layer: usize) -> Option<&str> {
        let d = self.data.layers.get(layer)?;
        let l = &self.layers[layer];
        Some(&d.states[l.current.as_ref().map_or(d.entry, |t| t.state)].name)
    }

    /// The transition blending on a layer: (from, to, progress 0..1).
    pub fn transition_of(&self, layer: usize) -> Option<(&str, &str, f64)> {
        let d = self.data.layers.get(layer)?;
        let l = &self.layers[layer];
        let t = l.transition.as_ref()?;
        Some((&d.states[t.source_state].name, &d.states[l.current.as_ref()?.state].name, (t.elapsed / t.duration).min(1.0)))
    }

    fn layer_weight(&self, layer: usize) -> f64 {
        let d = &self.data.layers[layer];
        match d.weight_input {
            None => d.weight,
            Some(i) => d.weight * self.values[self.data.inputs[i].slot].clamp(0.0, 1.0),
        }
    }

    fn notify(&mut self, e: MachineEvent) {
        self.events.push(e);
    }

    /// Advances by `dt` seconds: plays states, fires events and takes transitions.
    pub fn update(&mut self, sk: &SkeletonData, dt: f64) {
        let data = Rc::clone(&self.data);
        self.physics_delta += dt;
        if !self.started {
            self.started = true;
            for li in 0..self.layers.len() {
                self.enter(sk, li, data.layers[li].entry, 0.0);
            }
        }
        for li in 0..self.layers.len() {
            // 1. Advance.
            let mut cur = self.layers[li].current.take().unwrap();
            self.advance(li, &mut cur, dt);
            self.layers[li].current = Some(cur);
            if let Some(mut tr) = self.layers[li].transition.take() {
                tr.elapsed += dt;
                if !tr.frozen {
                    self.advance(li, &mut tr.source, dt);
                }
                self.layers[li].transition = Some(tr);
            }
            // 2. Events: the source's, then the target's.
            if self.layer_weight(li) > 0.0 {
                if let Some(mut tr) = self.layers[li].transition.take() {
                    if !tr.frozen {
                        self.fire_events(sk, li, &mut tr.source);
                    }
                    self.layers[li].transition = Some(tr);
                }
                let mut cur = self.layers[li].current.take().unwrap();
                self.fire_events(sk, li, &mut cur);
                self.layers[li].current = Some(cur);
            } else {
                if let Some(tr) = self.layers[li].transition.as_mut() {
                    tr.source.fresh = false;
                }
                self.layers[li].current.as_mut().unwrap().fresh = false;
            }
            // 3. Finish.
            let done = self.layers[li].transition.as_ref().is_some_and(|t| t.elapsed >= t.duration);
            if done {
                let tr = self.layers[li].transition.take().unwrap();
                let to = self.layers[li].current.as_ref().unwrap().state;
                self.notify(MachineEvent::TransitionEnd { layer: li, from: tr.source_state, to });
                self.exit(sk, li, tr.source_state);
            }
            // 4. Choose (or take the next step of a travel).
            if let Some(travel) = self.layers[li].travel.clone() {
                let step = &data.layers[li].transitions[travel[0]];
                if self.layers[li].transition.is_none() && exit_time_met(step, self.layers[li].current.as_ref().unwrap(), &data.layers[li]) {
                    let rest: Vec<usize> = travel[1..].to_vec();
                    self.layers[li].travel = if rest.is_empty() { None } else { Some(rest) };
                    self.take(sk, li, step.clone());
                }
            } else if let Some(next) = self.choose(li) {
                let tr = data.layers[li].transitions[next].clone();
                // The triggers it waited for are spent (before its actions, which may fire them again).
                for c in &tr.conditions {
                    self.trigger_used[c.slot] = true;
                }
                self.take(sk, li, tr);
            }
        }
        // Triggers set before this update reset now, unless their buffer keeps them waiting.
        for input in &data.inputs {
            if input.kind != InputKind::Trigger {
                continue;
            }
            let stamp = self.trigger_stamp[input.slot];
            if stamp >= 0.0 && stamp <= self.updates {
                self.trigger_left[input.slot] -= dt;
                if self.trigger_left[input.slot] > 0.0 && !self.trigger_used[input.slot] {
                    continue;
                }
                self.values[input.slot] = 0.0;
                self.trigger_stamp[input.slot] = -1.0;
            }
        }
        self.updates += 1.0;
    }

    fn new_track(&self, layer: usize, state: usize) -> Track {
        let n = self.data.layers[layer].states[state].points.len();
        Track { state, time: 0.0, last_time: 0.0, phase: 0.0, last_phase: 0.0, point_times: Vec::new(), last_point_times: Vec::new(), weights: vec![0.0; n], n0: 0.0, n1: 0.0, fresh: true }
    }

    fn enter(&mut self, sk: &SkeletonData, layer: usize, state: usize, offset: f64) {
        let data = Rc::clone(&self.data);
        let mut track = self.new_track(layer, state);
        self.weigh(layer, &mut track);
        self.seek(layer, &mut track, offset);
        self.layers[layer].current = Some(track);
        self.notify(MachineEvent::StateEnter { layer, state });
        self.run_actions(sk, &data.layers[layer].states[state].enter, layer, state);
    }

    fn exit(&mut self, sk: &SkeletonData, layer: usize, state: usize) {
        let data = Rc::clone(&self.data);
        self.notify(MachineEvent::StateExit { layer, state });
        self.run_actions(sk, &data.layers[layer].states[state].exit, layer, state);
    }

    /// The first transition of the layer that may fire now.
    fn choose(&self, li: usize) -> Option<usize> {
        let d = &self.data.layers[li];
        let l = &self.layers[li];
        let current = l.current.as_ref().unwrap();
        let cur_state = &d.states[current.state];
        let active = l.transition.as_ref();
        let able = |i: usize, track: &Track| -> bool {
            let tr = &d.transitions[i];
            // While a picked transition blends, the others of its pick stay out.
            let out = active.is_some_and(|a| a.tr.index >= 0 && (a.tr.index == tr.index || (tr.weight > 0.0 && a.tr.weight > 0.0 && tr.from == a.tr.from)));
            !out && self.can_take(tr, current.state, track, d)
        };
        let check = |list: &[usize], track: &Track, limit: usize| -> Option<usize> {
            let k = list[..limit].iter().position(|&i| able(i, track))?;
            if d.transitions[list[k]].weight > 0.0 {
                // A weight: one of the weighted transitions that may fire now is picked at random.
                return Some(self.pick(li, list[k..limit].iter().copied().filter(|&i| d.transitions[i].weight > 0.0 && able(i, track)).collect()));
            }
            Some(list[k])
        };
        if let Some(found) = check(&d.any, current, d.any.len()) {
            return Some(found);
        }
        let Some(active) = active else {
            for &g in &cur_state.groups {
                let list = &d.groups[g].transitions;
                if let Some(found) = check(list, current, list.len()) {
                    return Some(found);
                }
            }
            return check(&cur_state.transitions, current, cur_state.transitions.len());
        };
        let source = || -> Option<usize> {
            if active.frozen {
                return None;
            }
            let list = &d.states[active.source_state].transitions;
            let at = list.iter().position(|&i| i as isize == active.tr.index);
            let limit = match at {
                Some(at) if active.tr.ordered => at,
                _ => list.len(),
            };
            check(list, &active.source, limit)
        };
        let target = || check(&cur_state.transitions, current, cur_state.transitions.len());
        match active.tr.interrupt {
            Interrupt::Source => source(),
            Interrupt::Target => target(),
            Interrupt::SourceThenTarget => source().or_else(target),
            Interrupt::TargetThenSource => target().or_else(source),
            Interrupt::None => None,
        }
    }

    fn can_take(&self, tr: &TransitionData, current: usize, track: &Track, d: &LayerData) -> bool {
        if !matches!(tr.from, From::State(_)) && !tr.self_ && tr.to == current {
            return false;
        }
        if !tr.conditions.iter().all(|c| condition_holds(c, &self.values)) {
            return false;
        }
        exit_time_met(tr, track, d) && window_open(tr, track, d)
    }

    /// Walks a layer to `state` (a state or group name) along the fewest transitions, ignoring
    /// their conditions. False, changing nothing, when there is no path.
    pub fn travel(&mut self, layer: &str, state: &str) -> bool {
        let Some(li) = self.layer_index(layer) else { return false };
        let d = &self.data.layers[li];
        let Some(goal) = resolve(d, state) else { return false };
        let start = self.layers[li].current.as_ref().map_or(d.entry, |t| t.state);
        if start == goal {
            self.layers[li].travel = None;
            return true;
        }
        let mut came: Vec<Option<Option<(usize, usize)>>> = vec![None; d.states.len()];
        came[start] = Some(None);
        let mut queue = std::collections::VecDeque::from([start]);
        while let Some(s) = queue.pop_front() {
            let st = &d.states[s];
            let mut lists: Vec<&[usize]> = vec![&d.any];
            lists.extend(st.groups.iter().map(|&g| d.groups[g].transitions.as_slice()));
            lists.push(&st.transitions);
            for list in lists {
                for &i in list {
                    let tr = &d.transitions[i];
                    if !matches!(tr.from, From::State(_)) && !tr.self_ && tr.to == s {
                        continue;
                    }
                    if came[tr.to].is_some() {
                        continue;
                    }
                    came[tr.to] = Some(Some((s, i)));
                    if tr.to == goal {
                        let mut path = Vec::new();
                        let mut at = goal;
                        while let Some(Some((prev, t))) = came[at] {
                            path.insert(0, t);
                            at = prev;
                        }
                        self.layers[li].travel = Some(path);
                        return true;
                    }
                    queue.push_back(tr.to);
                }
            }
        }
        false
    }

    /// Switches a layer to `state` (a state or group name) now: a cut, or a crossfade over
    /// `duration` seconds. Cancels a travel. False for an unknown layer or state.
    pub fn set_state(&mut self, sk: &SkeletonData, layer: &str, state: &str, duration: f64) -> bool {
        let Some(li) = self.layer_index(layer) else { return false };
        let data = Rc::clone(&self.data);
        let Some(to) = resolve(&data.layers[li], state) else { return false };
        self.layers[li].travel = None;
        if !self.started {
            self.started = true;
            for other in 0..self.layers.len() {
                self.enter(sk, other, if other == li { to } else { data.layers[other].entry }, 0.0);
            }
            return true;
        }
        let tr = TransitionData { to, duration: duration.max(0.0), ..forced() };
        self.take(sk, li, tr);
        true
    }

    fn take(&mut self, sk: &SkeletonData, li: usize, tr: TransitionData) {
        let from = self.layers[li].current.take().unwrap();
        let old = self.layers[li].transition.take();
        if let Some(old) = &old {
            self.notify(MachineEvent::TransitionEnd { layer: li, from: old.source_state, to: from.state });
            self.exit(sk, li, old.source_state);
        }
        self.notify(MachineEvent::TransitionStart { layer: li, from: from.state, to: tr.to });
        self.run_actions(sk, &tr.actions, li, from.state);
        let duration = if tr.normalized_duration { tr.duration * self.track_length(li, &from) } else { tr.duration };
        self.enter(sk, li, tr.to, tr.offset);
        if tr.sync_markers {
            let mut track = self.layers[li].current.take().unwrap();
            self.sync_to_markers(li, &from, &mut track);
            self.layers[li].current = Some(track);
        }
        let from_state = from.state;
        if duration > 0.0 && tr.inertialize {
            self.layers[li].transition = Some(Active { tr, source: from, source_state: from_state, elapsed: 0.0, duration, frozen: true, frame: None, inertia: None });
        } else if duration > 0.0 {
            let frame = if old.is_some() { self.layers[li].result.clone() } else { None };
            self.layers[li].transition = Some(Active { tr, source: from, source_state: from_state, elapsed: 0.0, duration, frozen: old.is_some(), frame, inertia: None });
        } else {
            let to = tr.to;
            self.notify(MachineEvent::TransitionEnd { layer: li, from: from_state, to });
            self.exit(sk, li, from_state);
        }
    }

    fn run_actions(&mut self, sk: &SkeletonData, actions: &[Action], layer: usize, state: usize) {
        for a in actions {
            match a {
                Action::Event { name, int, float, string } => {
                    let def = sk.events.iter().find(|d| &d.name == name);
                    let event = Event {
                        name: name.clone(),
                        time: 0.0,
                        loop_index: 0,
                        int: int.or(def.map(|d| d.int)).unwrap_or(0),
                        float: float.or(def.map(|d| d.float)).unwrap_or(0.0),
                        string: string.clone().or_else(|| def.and_then(|d| d.string.clone())),
                        audio: def.and_then(|d| d.audio.clone()),
                        volume: def.map_or(1.0, |d| d.volume),
                        balance: def.map_or(0.0, |d| d.balance),
                    };
                    self.notify(MachineEvent::Event { layer, state, event });
                }
                Action::SetInput { input, value } => {
                    let slot = self.data.inputs[*input].slot;
                    for (k, v) in value.iter().enumerate() {
                        self.values[slot + k] = *v;
                    }
                }
                Action::Fire { input } => {
                    // Fired during this update: set until the end of the next one (and its buffer starts then).
                    self.set_trigger(*input, self.updates + 1.0);
                }
            }
        }
    }

    /// Resets `pose` to the setup pose, applies every layer in order and updates world transforms
    /// (constraints and physics included). Call after `update`.
    pub fn apply(&mut self, sk: &SkeletonData, pose: &mut Pose) {
        let data = Rc::clone(&self.data);
        pose.reset(sk);
        let dt = self.physics_delta;
        pose.physics_delta = dt;
        self.physics_delta = 0.0;
        for li in 0..self.layers.len() {
            let Some(cur) = self.layers[li].current.take() else { continue };
            let additive = data.layers[li].additive;
            self.mix.begin(pose);
            let mut tr = self.layers[li].transition.take();
            match tr.as_mut() {
                Some(t) if t.tr.inertialize => {
                    self.contribute(sk, li, pose, &cur, 1.0, additive);
                    if t.inertia.is_none() {
                        let l = &self.layers[li];
                        t.inertia = Some(Inertia::begin(&self.mix.result, l.result.as_ref(), l.prev_result.as_ref(), l.result_dt, t.duration));
                    }
                    t.inertia.as_ref().unwrap().apply(&mut self.mix.result, t.elapsed);
                }
                Some(t) => {
                    let w = transition_curve(&t.tr, t.elapsed / t.duration);
                    if !t.frozen {
                        self.contribute(sk, li, pose, &t.source, 1.0 - w, additive);
                    } else if let Some(frame) = &t.frame {
                        self.mix.add(Source::Frame(frame), 1.0 - w);
                    }
                    self.contribute(sk, li, pose, &cur, w, additive);
                }
                None => self.contribute(sk, li, pose, &cur, 1.0, additive),
            }
            self.layers[li].transition = tr;
            self.layers[li].current = Some(cur);
            let l = &mut self.layers[li];
            if self.inertial {
                std::mem::swap(&mut l.prev_result, &mut l.result);
                l.result_dt = dt;
                // `result` now holds the frame from two applies ago: reused as storage.
            }
            l.result.get_or_insert_with(PoseFrame::default).copy_frame(&self.mix.result);
            let weight = self.layer_weight(li);
            self.mix.write(pose, sk, weight, data.layers[li].mask.as_ref());
        }
        pose.update_world(sk);
    }

    fn contribute(&mut self, sk: &SkeletonData, li: usize, pose: &mut Pose, track: &Track, a: f64, additive: bool) {
        if !(a > 0.0) {
            return;
        }
        let st = &self.data.layers[li].states[track.state];
        if st.kind == StateKind::Animation {
            let Some(anim) = st.animation else { return };
            self.mix.base.restore(pose);
            pose.apply_mode(sk, anim, sample_time(self.durations[anim], track.time, st.looping), 1.0, additive);
            self.mix.add(Source::Pose(pose), a);
            return;
        }
        for (i, p) in st.points.iter().enumerate() {
            let w = track.weights[i];
            if !(w > 0.0) {
                continue;
            }
            let d = self.durations[p.animation];
            let time = if st.sync == Sync::Normalized { track.phase * d } else { track.point_times[i] };
            self.mix.base.restore(pose);
            pose.apply_mode(sk, p.animation, sample_time(d, time, st.looping), 1.0, additive);
            self.mix.add(Source::Pose(pose), a * w);
        }
    }

    fn weigh(&self, li: usize, track: &mut Track) {
        let st = &self.data.layers[li].states[track.state];
        let w = &mut track.weights;
        match st.kind {
            StateKind::Blend1d => {
                let x = self.values[self.data.inputs[st.input.unwrap()].slot];
                blend1d_weights(&st.points, x, w);
            }
            StateKind::Blend2d => {
                let slot = self.data.inputs[st.input.unwrap()].slot;
                let (x, y) = (self.values[slot], self.values[slot + 1]);
                if st.directional {
                    directional_weights(&st.directions, x, y, w);
                } else {
                    freeform_weights(&st.at, &st.triangulation, x, y, w);
                }
            }
            StateKind::Direct => {
                let mut sum = 0.0;
                for (i, p) in st.points.iter().enumerate() {
                    let v = self.values[self.data.inputs[p.input].slot].clamp(0.0, 1.0);
                    w[i] = v;
                    sum += v;
                }
                if sum > 1.0 {
                    w.iter_mut().for_each(|x| *x /= sum);
                }
            }
            _ => {}
        }
    }

    fn seek(&self, li: usize, track: &mut Track, n: f64) {
        let st = &self.data.layers[li].states[track.state];
        let length = self.track_length(li, track);
        track.phase = n;
        track.last_phase = n;
        track.time = n * length;
        track.last_time = track.time;
        if !st.points.is_empty() && st.sync != Sync::Normalized {
            track.point_times = st.points.iter().map(|p| n * self.durations[p.animation]).collect();
            if st.sync == Sync::Markers {
                self.align_points(li, track);
            }
            track.last_point_times = track.point_times.clone();
        }
        track.n0 = n;
        track.n1 = n;
    }

    fn speed_of(&self, st: &StateData) -> f64 {
        match st.speed_input {
            None => st.speed,
            Some(i) => st.speed * self.values[self.data.inputs[i].slot],
        }
    }

    fn advance(&self, li: usize, track: &mut Track, dt: f64) {
        self.weigh(li, track);
        let st = &self.data.layers[li].states[track.state];
        let step = dt * self.speed_of(st);
        track.n0 = track.n1;
        track.last_time = track.time;
        track.last_phase = track.phase;
        track.time += step;
        let length = self.track_length(li, track);
        if !st.points.is_empty() && st.sync == Sync::Normalized {
            if length > 0.0 {
                track.phase += step / length;
            }
            track.n1 = if length > 0.0 { track.phase } else { 1.0 };
            return;
        }
        if !st.points.is_empty() {
            for i in 0..track.point_times.len() {
                track.last_point_times[i] = track.point_times[i];
                track.point_times[i] += step;
            }
            if st.sync == Sync::Markers {
                self.align_points(li, track);
            }
        }
        track.n1 = if length > 0.0 { track.time / length } else { 1.0 };
    }

    fn track_length(&self, li: usize, track: &Track) -> f64 {
        let st = &self.data.layers[li].states[track.state];
        if st.kind == StateKind::Animation {
            return st.animation.map_or(0.0, |a| self.durations[a]);
        }
        let (mut sum, mut wsum) = (0.0, 0.0);
        for (i, p) in st.points.iter().enumerate() {
            let w = track.weights[i];
            if w > 0.0 {
                sum += w * self.durations[p.animation];
                wsum += w;
            }
        }
        if wsum > 0.0 {
            sum / wsum
        } else {
            0.0
        }
    }

    /// The animation a track follows, its clock and its point (None for an animation state).
    fn leader_of(&self, li: usize, track: &Track) -> Option<(usize, f64, Option<usize>)> {
        let st = &self.data.layers[li].states[track.state];
        if st.kind == StateKind::Animation {
            return st.animation.map(|a| (a, track.time, None));
        }
        let i = heaviest(&track.weights)?;
        let animation = st.points[i].animation;
        let time = if st.sync == Sync::Normalized { track.phase * self.durations[animation] } else { track.point_times[i] };
        Some((animation, time, Some(i)))
    }

    fn marker_phase(&self, animation: usize, time: f64, looping: bool) -> Option<(&str, f64)> {
        let list = &self.markers[animation];
        if list.is_empty() {
            return None;
        }
        let d = self.durations[animation];
        let t = sample_time(d, time, looping);
        let mut k: isize = -1;
        for (i, m) in list.iter().enumerate() {
            if m.time <= t {
                k = i as isize;
            }
        }
        let (from, to, k) = if k < 0 {
            if !looping {
                return None;
            }
            let k = list.len() - 1;
            (list[k].time - d, list[0].time, k)
        } else {
            let k = k as usize;
            let to = if k + 1 < list.len() {
                list[k + 1].time
            } else if looping {
                list[0].time + d
            } else {
                d
            };
            (list[k].time, to, k)
        };
        Some((&list[k].name, if to > from { (t - from) / (to - from) } else { 0.0 }))
    }

    fn marker_time(&self, animation: usize, name: &str, f: f64, looping: bool) -> Option<f64> {
        let list = &self.markers[animation];
        let q = list.iter().position(|m| m.name == name)?;
        let d = self.durations[animation];
        let from = list[q].time;
        let to = if q + 1 < list.len() {
            list[q + 1].time
        } else if looping {
            list[0].time + d
        } else {
            d
        };
        Some(from + f * (to - from))
    }

    fn sync_to_markers(&self, li: usize, from: &Track, track: &mut Track) {
        let states = &self.data.layers[li].states;
        let (Some(src), Some(dst)) = (self.leader_of(li, from), self.leader_of(li, track)) else { return };
        let Some((name, f)) = self.marker_phase(src.0, src.1, states[from.state].looping) else { return };
        let Some(time) = self.marker_time(dst.0, name, f, states[track.state].looping) else { return };
        let d = self.durations[dst.0];
        if !(d > 0.0) {
            return;
        }
        self.seek(li, track, time / d);
    }

    fn align_points(&self, li: usize, track: &mut Track) {
        let Some((animation, time, point)) = self.leader_of(li, track) else { return };
        let st = &self.data.layers[li].states[track.state];
        let d = self.durations[animation];
        let phase = self.marker_phase(animation, time, st.looping);
        for (i, p) in st.points.iter().enumerate() {
            if Some(i) == point {
                continue;
            }
            let t = phase.and_then(|(name, f)| self.marker_time(p.animation, name, f, st.looping));
            track.point_times[i] = match t {
                Some(t) => t,
                None => {
                    if d > 0.0 {
                        (time / d) * self.durations[p.animation]
                    } else {
                        0.0
                    }
                }
            };
        }
    }

    fn fire_events(&mut self, sk: &SkeletonData, li: usize, track: &mut Track) {
        let data = Rc::clone(&self.data);
        let st = &data.layers[li].states[track.state];
        let fresh = track.fresh;
        track.fresh = false;
        let (animation, from, to) = if st.kind == StateKind::Animation {
            let Some(a) = st.animation else { return };
            (a, track.last_time, track.time)
        } else if !st.points.is_empty() {
            let Some(i) = heaviest(&track.weights) else { return };
            let animation = st.points[i].animation;
            if st.sync != Sync::Normalized {
                (animation, track.last_point_times[i], track.point_times[i])
            } else {
                let d = self.durations[animation];
                (animation, track.last_phase * d, track.phase * d)
            }
        } else {
            return;
        };
        let Some(anim) = sk.animations.get(animation) else { return };
        if anim.events.is_empty() || to < from {
            return;
        }
        let d = anim.duration;
        let state = track.state;
        let fire = |s: &mut StateMachine, t0: f64, t1: f64, loop_index: i64, inclusive: bool| {
            for e in &anim.events {
                if (e.time > t0 || (inclusive && e.time == t0)) && e.time <= t1 {
                    let def = sk.events.iter().find(|x| x.name == e.name);
                    let event = Event {
                        name: e.name.clone(),
                        time: e.time,
                        loop_index,
                        int: e.int.or(def.map(|x| x.int)).unwrap_or(0),
                        float: e.float.or(def.map(|x| x.float)).unwrap_or(0.0),
                        string: e.string.clone().or_else(|| def.and_then(|x| x.string.clone())),
                        audio: def.and_then(|x| x.audio.clone()),
                        volume: e.volume.or(def.map(|x| x.volume)).unwrap_or(1.0),
                        balance: e.balance.or(def.map(|x| x.balance)).unwrap_or(0.0),
                    };
                    s.notify(MachineEvent::Event { layer: li, state, event });
                }
            }
        };
        if !st.looping || d <= 0.0 {
            fire(self, from, to.min(d), 0, fresh);
            return;
        }
        let start_loop = (from.max(0.0) / d).floor() as i64;
        let end_loop = (to / d).floor() as i64;
        for lp in start_loop..=end_loop {
            let t0 = if lp == start_loop { from - lp as f64 * d } else { 0.0 };
            let t1 = if lp == end_loop { to - lp as f64 * d } else { d };
            fire(self, t0, t1, lp, if lp == start_loop { fresh } else { true });
        }
    }
}

/// The transition `set_state` makes up: no conditions, a linear crossfade, no actions.
fn forced() -> TransitionData {
    TransitionData {
        index: -1,
        from: From::Any,
        to: 0,
        conditions: Vec::new(),
        exit_time: None,
        window: None,
        weight: 0.0,
        repeat: true,
        duration: 0.0,
        normalized_duration: false,
        offset: 0.0,
        curve: Curve::Linear,
        smooth: false,
        inertialize: false,
        sync_markers: false,
        interrupt: Interrupt::None,
        ordered: true,
        self_: true,
        actions: Vec::new(),
    }
}

fn resolve(d: &LayerData, name: &str) -> Option<usize> {
    d.states.iter().position(|s| s.name == name).or_else(|| d.groups.iter().find(|g| g.name == name).map(|g| g.entry))
}

fn exit_time_met(tr: &TransitionData, track: &Track, d: &LayerData) -> bool {
    let Some(e) = tr.exit_time else { return true };
    if d.states[track.state].looping && e < 1.0 {
        return (track.n0 - e).floor() < (track.n1 - e).floor();
    }
    track.n1 >= e
}

/// Whether some of what `track` played in the last update is inside the transition's window.
fn window_open(tr: &TransitionData, track: &Track, d: &LayerData) -> bool {
    let Some((start, mut end)) = tr.window else { return true };
    let mut lo = track.n0.min(track.n1);
    let mut hi = track.n0.max(track.n1);
    if d.states[track.state].looping {
        end += (hi - start).floor();
    } else {
        lo = lo.clamp(0.0, 1.0);
        hi = hi.clamp(0.0, 1.0);
        if hi < start {
            return false;
        }
    }
    end > lo || end >= hi
}

fn sample_time(d: f64, time: f64, looping: bool) -> f64 {
    if looping && d > 0.0 {
        return ((time % d) + d) % d;
    }
    if time < 0.0 {
        0.0
    } else if time > d {
        d
    } else {
        time
    }
}

fn heaviest(w: &[f64]) -> Option<usize> {
    let mut best: Option<usize> = None;
    for (i, &v) in w.iter().enumerate() {
        if v > 0.0 && best.map_or(true, |b| v > w[b]) {
            best = Some(i);
        }
    }
    best
}

/// 1D blend weights for input `x` over points sorted by `at`.
pub fn blend1d_weights(points: &[PointData], x: f64, out: &mut [f64]) {
    out.fill(0.0);
    let n = points.len();
    if x <= points[0].at {
        out[0] = 1.0;
        return;
    }
    if x >= points[n - 1].at {
        out[n - 1] = 1.0;
        return;
    }
    for i in 0..n - 1 {
        let (a, b) = (points[i].at, points[i + 1].at);
        if x == a {
            out[i] = 1.0;
            return;
        }
        if x < b {
            let t = (x - a) / (b - a);
            out[i] = 1.0 - t;
            out[i + 1] = t;
            return;
        }
    }
    out[n - 1] = 1.0;
}
