# SPDX-License-Identifier: MIT OR Apache-2.0
"""State machines (``docs/state-machines-format.md``): 2D blend weights, layer mixing,
inertialization, compiling a stored machine and playing it.

A port of the Rust runtime's ``blend2d.rs``, ``posemix.rs`` and ``machine.rs`` (themselves ports of
``src/core``); ``tests/test_golden.py`` checks it frame by frame.

    machine = StateMachine(sk, "hero")
    machine.set("speed", 0.7)
    machine.fire("jump")

    # Every frame:
    machine.update(dt)
    machine.apply(pose)
    for e in machine.drain_events(): ...
"""

import math
from collections import deque

from .curve import ease
from .mathx import clamp, js_round
from .reader import LoadError
from .state import Event

MACHINE_VERSION = 1.0

_TAU = math.pi * 2.0
_INF = float("inf")
_NAN = float("nan")


def _finite(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and not math.isnan(v) and not math.isinf(v)


def _num(v, default):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else default


def _str(v):
    return v if isinstance(v, str) else None


def _bool(v, default):
    return v if isinstance(v, bool) else default


def _list(v):
    return v if isinstance(v, list) else []


def _dict(v):
    return v if isinstance(v, dict) else {}


def _stable_sort(items, key):
    """Sorts by ``key``, keeping the given order on ties (Python's sort is stable)."""
    items.sort(key=key)


# ---- 2D blends ------------------------------------------------------------------------------------


def _cross(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _in_circle(a, b, c, d):
    ax, ay = a[0] - d[0], a[1] - d[1]
    bx, by = b[0] - d[0], b[1] - d[1]
    cx, cy = c[0] - d[0], c[1] - d[1]
    return (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay)


def _centre(pts, t):
    return ((pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3.0, (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3.0)


def _inside(pts, t, p, eps):
    s = -1.0 if _cross(pts[t[0]], pts[t[1]], pts[t[2]]) < 0 else 1.0
    return _cross(pts[t[0]], pts[t[1]], p) * s > eps and _cross(pts[t[1]], pts[t[2]], p) * s > eps and _cross(pts[t[2]], pts[t[0]], p) * s > eps


def _overlaps(pts, s, t, eps):
    for a, b in ((s[0], s[1]), (s[1], s[2]), (s[2], s[0])):
        for c, d in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            d1 = _cross(pts[a], pts[b], pts[c])
            d2 = _cross(pts[a], pts[b], pts[d])
            d3 = _cross(pts[c], pts[d], pts[a])
            d4 = _cross(pts[c], pts[d], pts[b])
            if ((d1 > eps and d2 < -eps) or (d1 < -eps and d2 > eps)) and ((d3 > eps and d4 < -eps) or (d3 < -eps and d4 > eps)):
                return True
    return _inside(pts, s, _centre(pts, t), eps) or _inside(pts, t, _centre(pts, s), eps)


def triangulate(pts):
    """A freeform blend's triangles and hull edges (point indices): ``(triangles, edges)``.

    The triples i < j < k whose circumcircle holds no other point, skipping those that overlap one
    already taken; hull edges are those of exactly one triangle. Without a triangle, the edges join
    the points in order along their line.
    """
    n = len(pts)
    triangles, edges = [], []
    if n == 0:
        return triangles, edges
    scale = 0.0
    for p in pts:
        scale = max(scale, abs(p[0] - pts[0][0]), abs(p[1] - pts[0][1]))
    area_eps = 1e-12 * scale * scale
    circle_eps = 1e-9 * scale ** 4
    for i in range(n):
        for j in range(i + 1, n):
            for k in range(j + 1, n):
                area = _cross(pts[i], pts[j], pts[k])
                if not abs(area) > area_eps:
                    continue
                sign = -1.0 if area < 0 else 1.0
                if any(m != i and m != j and m != k and _in_circle(pts[i], pts[j], pts[k], pts[m]) * sign > circle_eps for m in range(n)):
                    continue
                tri = (i, j, k)
                if any(_overlaps(pts, t, tri, area_eps) for t in triangles):
                    continue
                triangles.append(tri)
    if triangles:
        order = []
        counts = {}
        for a, b, c in triangles:
            for e in ((a, b), (b, c), (a, c)):
                if e not in counts:
                    order.append(e)
                    counts[e] = 0
                counts[e] += 1
        edges = [e for e in order if counts[e] == 1]
    elif n >= 2:
        far, best = 0, -1.0
        for i in range(1, n):
            d = (pts[0][0] - pts[i][0]) ** 2 + (pts[0][1] - pts[i][1]) ** 2
            if d > best:
                best, far = d, i
        if best > 0:
            dx = pts[far][0] - pts[0][0]
            dy = pts[far][1] - pts[0][1]
            along = [((p[0] - pts[0][0]) * dx + (p[1] - pts[0][1]) * dy, i) for i, p in enumerate(pts)]
            along.sort()
            for s in range(len(along) - 1):
                if along[s + 1][0] > along[s][0]:
                    edges.append((along[s][1], along[s + 1][1]))
    return triangles, edges


def freeform_weights(pts, prep, x, y, out):
    """Freeform weights for input (x, y), written into ``out``: barycentric in the first triangle
    that holds it; outside, linear along the nearest hull edge (the first on a tie)."""
    for i in range(len(out)):
        out[i] = 0.0
    if not pts:
        return
    triangles, edges = prep
    for a, b, c in triangles:
        pa, pb, pc = pts[a], pts[b], pts[c]
        d = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1])
        l1 = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / d
        l2 = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / d
        l3 = 1.0 - l1 - l2
        if l1 >= -1e-9 and l2 >= -1e-9 and l3 >= -1e-9:
            w1, w2, w3 = max(l1, 0.0), max(l2, 0.0), max(l3, 0.0)
            s = w1 + w2 + w3
            out[a] = w1 / s
            out[b] = w2 / s
            out[c] = w3 / s
            return
    if not edges:
        out[0] = 1.0
        return
    best = _INF
    pick = edges[0]
    at = 0.0
    for e in edges:
        pa, pb = pts[e[0]], pts[e[1]]
        dx = pb[0] - pa[0]
        dy = pb[1] - pa[1]
        length = dx * dx + dy * dy
        t = ((x - pa[0]) * dx + (y - pa[1]) * dy) / length if length > 0 else 0.0
        t = 0.0 if t < 0 else 1.0 if t > 1 else t
        ex = pa[0] + dx * t - x
        ey = pa[1] + dy * t - y
        d = ex * ex + ey * ey
        if d < best:
            best, pick, at = d, e, t
    out[pick[0]] += 1.0 - at
    out[pick[1]] += at


def _angle_of(x, y):
    a = math.atan2(y, x)
    return a + _TAU if a < 0 else a


def directions(pts):
    """A directional blend: ``(origin, dirs)`` with the origin point (the first at [0, 0], or None)
    and the others as ``(index, angle, radius)`` sorted by angle."""
    origin = None
    for i, p in enumerate(pts):
        if p[0] == 0.0 and p[1] == 0.0:
            origin = i
            break
    dirs = [(i, _angle_of(p[0], p[1]), math.hypot(p[0], p[1])) for i, p in enumerate(pts) if i != origin]
    dirs.sort(key=lambda d: (d[1], d[0]))
    return origin, dirs


def directional_weights(prep, x, y, out):
    """Directional weights for input (x, y), written into ``out``."""
    for i in range(len(out)):
        out[i] = 0.0
    origin, dirs = prep
    length = math.hypot(x, y)
    if not dirs or (length == 0 and origin is not None):
        if origin is not None:
            out[origin] = 1.0
        elif out:
            out[0] = 1.0
        return
    a = _angle_of(x, y)
    m = len(dirs)
    k = m - 1
    for i, d in enumerate(dirs):
        if d[1] <= a:
            k = i
    p = dirs[k]
    q = dirs[(k + 1) % m]
    t = 0.0
    if m > 1:
        span = q[1] - p[1]
        if span <= 0:
            span += _TAU
        d = a - p[1]
        if d < 0:
            d += _TAU
        t = min(d / span, 1.0) if span > 0 else 0.0
    r = (1.0 - t) * p[2] + t * q[2]
    reach = (min(length / r, 1.0) if r > 0 else 1.0) if origin is not None else 1.0
    out[p[0]] += reach * (1.0 - t)
    out[q[0]] += reach * t
    if origin is not None:
        out[origin] += 1.0 - reach


# ---- layer mixing ---------------------------------------------------------------------------------


class PoseFrame(object):
    """The animatable part of a pose: what a state machine layer reads and writes."""

    __slots__ = ("local", "inherit", "attachment", "color", "dark", "draw_order", "sequence", "deform", "ik", "constraint_state")

    def __init__(self, src=None):
        if src is None:
            self.local = []
            self.inherit = []
            self.attachment = []
            self.color = []
            self.dark = []
            self.draw_order = []
            self.sequence = []
            self.deform = {}
            self.ik = []
            self.constraint_state = []
        else:
            self.copy(src)

    def copy(self, src):
        """Copies a pose or another frame."""
        self.local = [list(t) for t in src.local]
        self.inherit = list(src.inherit)
        self.attachment = list(src.attachment)
        self.color = [list(c) for c in src.color]
        self.dark = [list(d) if d is not None else None for d in src.dark]
        self.draw_order = list(src.draw_order)
        self.sequence = list(src.sequence)
        self.deform = dict((k, list(v)) for k, v in src.deform.items())
        self.ik = [list(s) for s in src.ik]
        self.constraint_state = [list(s) for s in src.constraint_state]

    def restore(self, pose):
        """Writes this frame into ``pose``."""
        pose.local = [list(t) for t in self.local]
        pose.inherit = list(self.inherit)
        pose.attachment = list(self.attachment)
        pose.color = [list(c) for c in self.color]
        pose.dark = [list(d) if d is not None else None for d in self.dark]
        pose.draw_order = list(self.draw_order)
        pose.sequence = list(self.sequence)
        pose.deform = dict((k, list(v)) for k, v in self.deform.items())
        pose.ik = [list(s) for s in self.ik]
        pose.constraint_state = [list(s) for s in self.constraint_state]


class PoseMix(object):
    """Accumulates a layer's result R = B + sum(w * (P - B)); discrete values come from the heaviest P."""

    def __init__(self):
        self.base = PoseFrame()
        self.result = PoseFrame()
        self.best = 0.0

    def begin(self, pose):
        """Starts from the pose below the layer."""
        self.base.copy(pose)
        self.result.copy(self.base)
        self.best = 0.0

    def add(self, src, w):
        """Adds ``w * (src - B)``; ``src`` is a pose or a frame."""
        if not w > 0:
            return
        b = self.base
        r = self.result
        for i, rl in enumerate(r.local):
            s, bl = src.local[i], b.local[i]
            for f in range(7):
                rl[f] += w * (s[f] - bl[f])
        for i, rc in enumerate(r.color):
            s, bc = src.color[i], b.color[i]
            for k in range(4):
                rc[k] += w * (s[k] - bc[k])
            rd, sd, bd = r.dark[i], src.dark[i], b.dark[i]
            if rd is not None and sd is not None and bd is not None:
                for k in range(3):
                    rd[k] += w * (sd[k] - bd[k])
        # Deform: a missing entry is no deformation (zeros).
        for key, s in src.deform.items():
            bv = b.deform.get(key)
            rv = r.deform.get(key)
            if rv is None:
                rv = list(bv) if bv is not None else [0.0] * len(s)
                r.deform[key] = rv
            for j in range(len(s)):
                rv[j] += w * (s[j] - (bv[j] if bv is not None else 0.0))
        for key, bv in b.deform.items():
            if key in src.deform:
                continue
            rv = r.deform.get(key)
            if rv is None:
                continue
            for j in range(len(bv)):
                rv[j] -= w * bv[j]
        for i, rk in enumerate(r.ik):
            rk[0] += w * (src.ik[i][0] - b.ik[i][0])
            rk[1] += w * (src.ik[i][1] - b.ik[i][1])
        for i, rs in enumerate(r.constraint_state):
            s, bs = src.constraint_state[i], b.constraint_state[i]
            for k in range(len(rs)):
                rs[k] += w * (s[k] - bs[k])
        # Discrete values: from the heaviest contribution (the first on a tie).
        if w > self.best:
            self.best = w
            r.inherit = list(src.inherit)
            r.attachment = list(src.attachment)
            r.sequence = list(src.sequence)
            r.draw_order = list(src.draw_order)
            for i, rk in enumerate(r.ik):
                rk[2] = src.ik[i][2]
                rk[3] = src.ik[i][3]
                rk[4] = src.ik[i][4]

    def write(self, pose, sk, weight, mask):
        """Moves ``pose`` from B toward R by ``weight`` times each value's mask weight."""
        b = self.base
        r = self.result
        for i, rl in enumerate(r.local):
            k = weight * (mask.bones[i] if mask is not None else 1.0)
            bl = b.local[i]
            pose.local[i] = [bl[f] + k * (rl[f] - bl[f]) for f in range(7)]
            pose.inherit[i] = r.inherit[i] if k >= 0.5 else b.inherit[i]
        for i, rc in enumerate(r.color):
            k = weight * (mask.slots[i] if mask is not None else 1.0)
            take = k >= 0.5
            bc = b.color[i]
            pose.color[i] = [bc[j] + k * (rc[j] - bc[j]) for j in range(4)]
            rd, bd = r.dark[i], b.dark[i]
            if rd is not None and bd is not None:
                pose.dark[i] = [bd[j] + k * (rd[j] - bd[j]) for j in range(3)]
            else:
                d = rd if take else bd
                pose.dark[i] = list(d) if d is not None else None
            pose.attachment[i] = r.attachment[i] if take else b.attachment[i]
            pose.sequence[i] = r.sequence[i] if take else b.sequence[i]
        pose.draw_order = list(r.draw_order if weight >= 0.5 else b.draw_order)
        deform = {}
        for source in (b.deform, r.deform):
            for key in source:
                if key in deform:
                    continue
                k = weight * (mask.slots[key[0]] if mask is not None else 1.0)
                rv, bv = r.deform.get(key), b.deform.get(key)
                n = len(rv) if rv is not None else len(bv) if bv is not None else 0
                out = []
                for j in range(n):
                    x = bv[j] if bv is not None else 0.0
                    out.append(x + k * ((rv[j] if rv is not None else 0.0) - x))
                deform[key] = out
        pose.deform = deform
        for i, rk in enumerate(r.ik):
            k = weight * (mask.named(sk.ik[i].name if i < len(sk.ik) else "") if mask is not None else 1.0)
            bk = b.ik[i]
            src = rk if k >= 0.5 else bk
            pose.ik[i] = [bk[0] + k * (rk[0] - bk[0]), bk[1] + k * (rk[1] - bk[1]), src[2], src[3], src[4]]
        for i, rs in enumerate(r.constraint_state):
            k = weight * (mask.named(sk.constraints[i].name if i < len(sk.constraints) else "") if mask is not None else 1.0)
            bs = b.constraint_state[i]
            pose.constraint_state[i] = [bs[j] + k * (rs[j] - bs[j]) for j in range(len(rs))]


class Mask(object):
    """A layer's mask, compiled: weights by bone and slot, and by constraint name."""

    __slots__ = ("default", "bones", "slots", "constraints")

    def __init__(self, default, bones, slots, constraints):
        self.default = default
        self.bones = bones
        self.slots = slots
        self.constraints = constraints

    def named(self, name):
        for n, w in self.constraints:
            if n == name:
                return w
        return self.default


def _gap(d, angle):
    return d - 360.0 * js_round(d / 360.0) if angle else d


class _Layout(object):
    __slots__ = ("bones", "slots", "dark", "deform", "ik", "constraints", "count")


def _walk(frame, layout, create, f):
    """Visits each value of ``layout`` in ``frame``: ``f(index, value)`` may return a new value. A
    value the frame lacks is visited as None. A missing deform entry is zeros; with ``create`` it is
    added."""
    i = 0
    for b in range(layout.bones):
        if b < len(frame.local):
            t = frame.local[b]
            for k in range(7):
                n = f(i, t[k])
                if n is not None:
                    t[k] = n
                i += 1
        else:
            for k in range(7):
                f(i, None)
                i += 1
    for s in range(layout.slots):
        if s < len(frame.color):
            c = frame.color[s]
            for k in range(4):
                n = f(i, c[k])
                if n is not None:
                    c[k] = n
                i += 1
        else:
            for k in range(4):
                f(i, None)
                i += 1
        if layout.dark[s]:
            d = frame.dark[s] if s < len(frame.dark) else None
            if d is not None:
                for k in range(3):
                    n = f(i, d[k])
                    if n is not None:
                        d[k] = n
                    i += 1
            else:
                for k in range(3):
                    f(i, None)
                    i += 1
    for key, length in layout.deform:
        if create and key not in frame.deform:
            frame.deform[key] = [0.0] * length
        v = frame.deform.get(key)
        if v is not None and len(v) == length:
            for k in range(length):
                n = f(i, v[k])
                if n is not None:
                    v[k] = n
                i += 1
        elif v is not None:
            for k in range(length):
                f(i, None)
                i += 1
        else:
            for k in range(length):
                f(i, 0.0)
                i += 1
    for k in range(layout.ik):
        if k < len(frame.ik):
            s = frame.ik[k]
            n = f(i, s[0])
            if n is not None:
                s[0] = n
            n = f(i + 1, s[1])
            if n is not None:
                s[1] = n
        else:
            f(i, None)
            f(i + 1, None)
        i += 2
    for k in range(layout.constraints):
        if k >= len(frame.constraint_state):
            continue
        s = frame.constraint_state[k]
        for j in range(len(s)):
            n = f(i + j, s[j])
            if n is not None:
                s[j] = n
        i += len(s)


def _deform_order(key):
    return (key[0], key[1] if key[1] is not None else "")


def _layout_of(target, prev):
    layout = _Layout()
    layout.bones = len(target.local)
    layout.slots = len(target.color)
    layout.ik = len(target.ik)
    layout.constraints = len(target.constraint_state)
    layout.dark = [target.dark[i] is not None and (prev is None or (i < len(prev.dark) and prev.dark[i] is not None)) for i in range(layout.slots)]
    layout.deform = [(k, len(target.deform[k])) for k in sorted(target.deform, key=_deform_order)]
    if prev is not None:
        more = [k for k in prev.deform if k not in target.deform]
        layout.deform.extend((k, len(prev.deform[k])) for k in sorted(more, key=_deform_order))
    count = [0]

    def counter(i, v):
        count[0] += 1
        return None

    _walk(PoseFrame(target), layout, False, counter)
    layout.count = count[0]
    return layout


def _flatten(frame, layout):
    out = [0.0] * layout.count

    def store(i, v):
        out[i] = v if v is not None else _NAN
        return None

    _walk(PoseFrame(frame), layout, False, store)
    return out


class Inertia(object):
    """Inertialization: the gap between the pose a layer had shown and the target fades out along a
    quintic."""

    def __init__(self, target, prev, prev2, dt, t1):
        """``target``: the layer's result from the target alone, at the start. ``prev``, ``prev2``: the
        layer's last two results (None when none), ``dt`` the seconds between them, ``t1`` the duration."""
        layout = self.layout = _layout_of(target, prev)
        t = _flatten(target, layout)
        p = _flatten(prev, layout) if prev is not None else None
        q = _flatten(prev2, layout) if dt > 0 and prev2 is not None else None
        coef = self.coef = []
        for i in range(layout.count):
            c = [0.0] * 8
            coef.append(c)
            angle = i < layout.bones * 7 and i % 7 == 2
            x0 = _gap(p[i] - t[i], angle) if p is not None else 0.0
            v0 = _gap(p[i] - q[i], angle) / dt if p is not None and q is not None else 0.0
            if not _finite(x0):
                x0 = 0.0
            if not _finite(v0):
                v0 = 0.0
            sign = 1.0
            if x0 < 0:
                x0 = -x0
                v0 = -v0
                sign = -1.0
            if v0 > 0:
                v0 = 0.0
            tt = t1
            if v0 < 0:
                tt = min(tt, -5.0 * x0 / v0)
            if not tt > 0 or (x0 == 0 and v0 == 0):
                continue
            a0 = (-8.0 * v0 * tt - 20.0 * x0) / (tt * tt)
            c[0] = x0
            c[1] = v0
            c[2] = a0
            c[3] = -(a0 * tt * tt + 6.0 * v0 * tt + 12.0 * x0) / (2.0 * tt ** 5)
            c[4] = (3.0 * a0 * tt * tt + 16.0 * v0 * tt + 30.0 * x0) / (2.0 * tt ** 4)
            c[5] = -(3.0 * a0 * tt * tt + 12.0 * v0 * tt + 20.0 * x0) / (2.0 * tt ** 3)
            c[6] = tt
            c[7] = sign

    def _offset(self, i, t):
        c = self.coef[i]
        if not t < c[6]:
            return 0.0
        x = c[3] * t ** 5 + c[4] * t ** 4 + c[5] * t ** 3 + (c[2] / 2.0) * t * t + c[1] * t + c[0]
        return c[7] * x

    def apply(self, frame, t):
        """Adds the offsets at time ``t`` to ``frame`` (the target's result now)."""
        offset = self._offset
        _walk(frame, self.layout, True, lambda i, v: v + offset(i, t) if v is not None else None)


# ---- compiled machines ----------------------------------------------------------------------------

BOOL, NUMBER, TRIGGER, ENUM, VECTOR2 = "bool", "number", "trigger", "enum", "vector2"
ANIMATION, BLEND1D, BLEND2D, DIRECT, EMPTY = "animation", "blend1d", "blend2d", "direct", "empty"
SYNC_NORMALIZED, SYNC_MARKERS, SYNC_NONE = "normalized", "markers", "none"
_OPS = {"==": 0, "!=": 1, "<": 2, "<=": 3, ">": 4}


def _fail(what):
    return LoadError("state machine: " + what)


class InputData(object):
    __slots__ = ("name", "kind", "slot", "min", "max", "values", "default", "buffer")


class PointData(object):
    __slots__ = ("animation", "at", "at2", "input")

    def __init__(self, animation):
        self.animation = animation
        self.at = 0.0
        self.at2 = (0.0, 0.0)
        self.input = 0


class StateData(object):
    __slots__ = ("name", "index", "kind", "group", "groups", "speed", "speed_input", "looping", "animation", "input", "points", "sync", "directional",
                 "at", "triangulation", "directions", "enter", "exit", "transitions")


class GroupData(object):
    __slots__ = ("name", "parent", "entry", "transitions")


class TransitionData(object):
    """``frm`` is ``("any",)``, ``("group", index)`` or ``("state", index)``."""

    __slots__ = ("index", "frm", "to", "conditions", "exit_time", "window", "weight", "repeat", "duration", "normalized_duration", "offset", "curve", "smooth", "inertialize",
                 "sync_markers", "interrupt", "ordered", "self", "actions")

    def __init__(self):
        self.index = -1
        self.frm = ("any",)
        self.to = 0
        self.conditions = []
        self.exit_time = None
        self.window = None
        self.weight = 0.0
        self.repeat = True
        self.duration = 0.0
        self.normalized_duration = False
        self.offset = 0.0
        self.curve = None
        self.smooth = False
        self.inertialize = False
        self.sync_markers = False
        self.interrupt = None
        self.ordered = True
        self.self = True
        self.actions = []


class LayerData(object):
    __slots__ = ("name", "additive", "weight", "weight_input", "mask", "entry", "states", "groups", "transitions", "any")


class MachineData(object):
    """A compiled machine (shared by every character that plays it)."""

    __slots__ = ("name", "inputs", "slots", "layers")


def machine_names(sk):
    """Names of the machines stored with the skeleton."""
    sm = getattr(sk, "state_machines", None)
    if not isinstance(sm, dict):
        return []
    return [m["name"] for m in _list(sm.get("machines")) if isinstance(m, dict) and isinstance(m.get("name"), str)]


def compile_machine(sk, name=None):
    """Compiles machine ``name`` (the first when None) of the skeleton. Raises ``LoadError``."""
    sm = getattr(sk, "state_machines", None)
    if not isinstance(sm, dict):
        raise _fail("the skeleton has no state machines")
    version = _num(sm.get("version"), 1.0)
    if version > MACHINE_VERSION:
        raise _fail("the state machines use format version %r; this runtime reads up to %r" % (version, MACHINE_VERSION))
    machines = [m for m in _list(sm.get("machines")) if isinstance(m, dict)]
    m = None
    if name is None:
        m = machines[0] if machines else None
    else:
        for x in machines:
            if x.get("name") == name:
                m = x
                break
    if m is None:
        raise _fail("no state machine named '%s'" % (name or ""))
    return _Compiler(sk).compile(m)


def _truthy(v):
    if v is None:
        return False
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v != 0 and not math.isnan(v)
    if isinstance(v, str):
        return len(v) > 0
    return True


class _Compiler(object):

    def __init__(self, sk):
        self.sk = sk
        self.inputs = []

    def animation_of(self, n):
        name = n if isinstance(n, str) else ""
        a = self.sk.find_animation(name)
        if a is None:
            raise _fail("unknown animation '%s'" % name)
        return a

    def input_of(self, n):
        if not isinstance(n, str):
            return None
        for i, x in enumerate(self.inputs):
            if x.name == n:
                return i
        raise _fail("unknown input '%s'" % n)

    def input_value(self, input_, v):
        if input_.kind == BOOL:
            return [1.0 if _truthy(v) else 0.0]
        if input_.kind == NUMBER:
            return [clamp(_num(v, 0.0), input_.min, input_.max)]
        if input_.kind == ENUM:
            return [float(input_.values.index(v)) if isinstance(v, str) and v in input_.values else -1.0]
        if input_.kind == VECTOR2:
            a = _list(v)
            return [_num(a[0], 0.0) if len(a) > 0 else 0.0, _num(a[1], 0.0) if len(a) > 1 else 0.0]
        return [1.0]

    def actions(self, lst, on):
        out = []
        for a in _list(lst):
            if not isinstance(a, dict):
                continue
            if on is not None and a.get("on") != on:
                continue
            kind = a.get("type")
            if kind == "event":
                iv = a.get("int")
                out.append(("event", _str(a.get("name")) or "", int(iv) if _finite(iv) else None, float(a["float"]) if _finite(a.get("float")) else None,
                            _str(a.get("string"))))
            elif kind == "fire":
                i = self.input_of(a.get("input"))
                out.append(("fire", i if i is not None else 0))
            else:
                i = self.input_of(a.get("input"))
                if i is None:
                    raise _fail("an action has no input")
                out.append(("set", i, self.input_value(self.inputs[i], a.get("value"))))
        return out

    def compile(self, m):
        slots = 0
        for d in _list(m.get("inputs")):
            inp = InputData()
            inp.name = _str(d.get("name")) or ""
            kind = d.get("type")
            if kind not in (BOOL, NUMBER, TRIGGER, ENUM, VECTOR2):
                raise _fail("input '%s' has an unknown type" % inp.name)
            inp.kind = kind
            inp.slot = slots
            inp.min = -_INF
            inp.max = _INF
            inp.values = []
            inp.default = [0.0]
            # Seconds a fired trigger waits for a transition (0: only the next update).
            inp.buffer = _num(d.get("buffer"), 0.0) if kind == TRIGGER else 0.0
            if kind == NUMBER:
                inp.min = _num(d.get("min"), -_INF)
                inp.max = _num(d.get("max"), _INF)
                inp.default = [clamp(_num(d.get("default"), 0.0), inp.min, inp.max)]
            elif kind == BOOL:
                inp.default = [1.0 if d.get("default") is True else 0.0]
            elif kind == ENUM:
                inp.values = [v if isinstance(v, str) else "" for v in _list(d.get("values"))]
                dv = d.get("default")
                inp.default = [0.0 if not isinstance(dv, str) else float(inp.values.index(dv)) if dv in inp.values else -1.0]
            elif kind == VECTOR2:
                dv = _list(d.get("default"))
                inp.default = [_num(dv[0], 0.0), _num(dv[1], 0.0)] if len(dv) == 2 else [0.0, 0.0]
            slots += 2 if kind == VECTOR2 else 1
            self.inputs.append(inp)
        data = MachineData()
        data.name = _str(m.get("name")) or ""
        data.inputs = self.inputs
        data.slots = slots
        data.layers = [self.layer(l) for l in _list(m.get("layers"))]
        return data

    def layer(self, l):
        sk = self.sk
        groups_json = [g for g in _list(l.get("groups"))]
        states_json = [s for s in _list(l.get("states"))]

        def group_index(n):
            for i, g in enumerate(groups_json):
                if isinstance(g, dict) and g.get("name") == n:
                    return i
            return None

        def state_index(n):
            for i, s in enumerate(states_json):
                if isinstance(s, dict) and s.get("name") == n:
                    return i
            return None

        def leaf(n):
            for _ in range(len(groups_json) + 1):
                s = state_index(n)
                if s is not None:
                    return s
                g = group_index(n)
                if g is None:
                    break
                n = _str(groups_json[g].get("entry")) or ""
            raise _fail("unknown state '%s'" % n)

        layer = LayerData()
        layer.groups = []
        for g in groups_json:
            gd = GroupData()
            gd.name = _str(g.get("name")) or ""
            gd.parent = None
            parent = _str(g.get("parent"))
            if parent is not None:
                gd.parent = group_index(parent)
                if gd.parent is None:
                    raise _fail("unknown group '%s'" % parent)
            gd.entry = leaf(gd.name)
            gd.transitions = []
            layer.groups.append(gd)
        layer.states = []
        for index, s in enumerate(states_json):
            kind = s.get("type")
            if kind not in (ANIMATION, BLEND1D, BLEND2D, DIRECT, EMPTY):
                raise _fail("state has an unknown type")
            st = StateData()
            st.name = _str(s.get("name")) or ""
            st.index = index
            st.kind = kind
            st.group = None
            group = _str(s.get("group"))
            if group is not None:
                st.group = group_index(group)
                if st.group is None:
                    raise _fail("unknown group '%s'" % group)
            st.groups = []
            sync = s.get("sync")
            st.sync = sync if sync in (SYNC_NORMALIZED, SYNC_MARKERS, SYNC_NONE) else (SYNC_NONE if kind == DIRECT else SYNC_NORMALIZED)
            st.speed = _num(s.get("speed"), 1.0)
            st.speed_input = self.input_of(s.get("speedInput"))
            st.looping = _bool(s.get("loop"), True)
            st.animation = None
            st.input = None
            st.points = []
            st.directional = s.get("mode") == "directional"
            st.at = []
            st.triangulation = None
            st.directions = None
            st.enter = self.actions(s.get("actions"), "enter")
            st.exit = self.actions(s.get("actions"), "exit")
            st.transitions = []
            if kind == ANIMATION:
                st.animation = self.animation_of(s.get("animation"))
            elif kind == BLEND1D:
                st.input = self.input_of(s.get("input"))
                for p in _list(s.get("points")):
                    pd = PointData(self.animation_of(p.get("animation")))
                    pd.at = _num(p.get("at"), 0.0)
                    st.points.append(pd)
                # Sorted by position; equal positions keep file order (the sort is stable).
                _stable_sort(st.points, lambda p: p.at)
            elif kind == BLEND2D:
                st.input = self.input_of(s.get("input"))
                for p in _list(s.get("points")):
                    pd = PointData(self.animation_of(p.get("animation")))
                    at = _list(p.get("at"))
                    pd.at2 = (_num(at[0], 0.0) if len(at) > 0 else 0.0, _num(at[1], 0.0) if len(at) > 1 else 0.0)
                    st.points.append(pd)
                st.at = [p.at2 for p in st.points]
                if st.directional:
                    st.directions = directions(st.at)
                else:
                    st.triangulation = triangulate(st.at)
            elif kind == DIRECT:
                for p in _list(s.get("points")):
                    i = self.input_of(p.get("input"))
                    if i is None:
                        raise _fail("a direct blend point has no input")
                    pd = PointData(self.animation_of(p.get("animation")))
                    pd.input = i
                    st.points.append(pd)
            if kind in (BLEND1D, BLEND2D) and (st.input is None or not st.points):
                raise _fail("blend state '%s' needs an input and points" % st.name)
            layer.states.append(st)
        for st in layer.states:
            g = st.group
            while g is not None:
                st.groups.insert(0, g)
                g = layer.groups[g].parent
        layer.any = []
        layer.transitions = []
        for i, t in enumerate(_list(l.get("transitions"))):
            tr = TransitionData()
            tr.index = i
            from_name = _str(t.get("from")) or ""
            g, s = group_index(from_name), state_index(from_name)
            if from_name == "any":
                layer.any.append(i)
                tr.frm = ("any",)
            elif g is not None:
                layer.groups[g].transitions.append(i)
                tr.frm = ("group", g)
            elif s is not None:
                layer.states[s].transitions.append(i)
                tr.frm = ("state", s)
            else:
                raise _fail("unknown state '%s'" % from_name)
            for c in _list(t.get("conditions")):
                ii = self.input_of(c.get("input"))
                if ii is None:
                    raise _fail("a condition has no input")
                inp = self.inputs[ii]
                op = _OPS.get(c.get("op"), 5)
                component = 0
                v = c.get("value")
                if inp.kind == BOOL:
                    op, value = 0, 0.0 if v is False else 1.0
                elif inp.kind == TRIGGER:
                    op, value = 0, 1.0
                elif inp.kind == NUMBER:
                    value = _num(v, 0.0)
                elif inp.kind == ENUM:
                    value = float(inp.values.index(v)) if isinstance(v, str) and v in inp.values else -1.0
                else:
                    comp = c.get("component")
                    component = 1 if comp == "y" else 2 if comp == "length" else 0
                    value = _num(v, 0.0)
                tr.conditions.append((component, inp.slot, op, value))
            curve = t.get("curve")
            if isinstance(curve, list) and len(curve) == 4:
                tr.curve = (_num(curve[0], 0.0), _num(curve[1], 0.0), _num(curve[2], 1.0), _num(curve[3], 1.0))
            tr.to = leaf(_str(t.get("to")) or "")
            et = t.get("exitTime")
            tr.exit_time = float(et) if isinstance(et, (int, float)) and not isinstance(et, bool) else None
            window = t.get("window")
            if isinstance(window, list) and len(window) == 2:
                tr.window = (_num(window[0], 0.0), _num(window[1], 1.0))
            tr.weight = _num(t.get("weight"), 0.0)
            tr.repeat = _bool(t.get("repeat"), True)
            tr.duration = _num(t.get("duration"), 0.0)
            tr.normalized_duration = t.get("durationUnit") == "normalized"
            tr.offset = _num(t.get("offset"), 0.0)
            tr.smooth = curve == "smooth"
            tr.inertialize = t.get("mode") == "inertialize"
            tr.sync_markers = _bool(t.get("syncMarkers"), False)
            interrupt = t.get("interrupt")
            tr.interrupt = interrupt if interrupt in ("source", "target", "sourceThenTarget", "targetThenSource") else None
            tr.ordered = _bool(t.get("orderedInterruption"), True)
            tr.self = _bool(t.get("self"), False)
            tr.actions = self.actions(t.get("actions"), None)
            layer.transitions.append(tr)
        layer.mask = None
        mj = l.get("mask")
        if isinstance(mj, dict):
            d = _num(mj.get("default"), 1.0)
            bones = [d] * len(sk.bones)
            slots = [d] * len(sk.slots)
            for n, w in _dict(mj.get("bones")).items():
                b = sk.find_bone(n)
                if b is not None:
                    bones[b] = _num(w, d)
            for n, w in _dict(mj.get("slots")).items():
                s = sk.find_slot(n)
                if s is not None:
                    slots[s] = _num(w, d)
            constraints = [(n, _num(w, d)) for n, w in _dict(mj.get("constraints")).items()]
            layer.mask = Mask(d, bones, slots, constraints)
        if not layer.states:
            raise _fail("a layer has no states")
        layer.name = _str(l.get("name")) or ""
        layer.additive = l.get("mode") == "additive"
        layer.weight = _num(l.get("weight"), 1.0)
        layer.weight_input = self.input_of(l.get("weightInput"))
        layer.entry = leaf(_str(l.get("entry")) or "")
        return layer


# ---- playback -------------------------------------------------------------------------------------

# Machine event kinds (MachineEvent.kind).
STATE_ENTER, STATE_EXIT, TRANSITION_START, TRANSITION_END, MACHINE_EVENT = "enter", "exit", "start", "end", "event"


class MachineEvent(object):
    """What a state machine reports, in order. ``layer``, ``state``, ``frm`` and ``to`` are indices
    (``MachineData`` has their names); ``event`` is an ``Event`` for kind ``MACHINE_EVENT``."""

    __slots__ = ("kind", "layer", "state", "frm", "to", "event")

    def __init__(self, kind, layer, state=None, frm=None, to=None, event=None):
        self.kind = kind
        self.layer = layer
        self.state = state
        self.frm = frm
        self.to = to
        self.event = event

    def __repr__(self):
        return "<MachineEvent %s layer %d>" % (self.kind, self.layer)


class _Track(object):
    __slots__ = ("state", "time", "last_time", "phase", "last_phase", "point_times", "last_point_times", "weights", "n0", "n1", "fresh")

    def __init__(self, state, points):
        self.state = state
        self.time = 0.0
        self.last_time = 0.0
        self.phase = 0.0
        self.last_phase = 0.0
        self.point_times = []
        self.last_point_times = []
        self.weights = [0.0] * points
        self.n0 = 0.0
        self.n1 = 0.0
        self.fresh = True


class _Active(object):
    __slots__ = ("tr", "source", "source_state", "elapsed", "duration", "frozen", "frame", "inertia")

    def __init__(self, tr, source, duration, frozen, frame):
        self.tr = tr
        self.source = source
        self.source_state = source.state
        self.elapsed = 0.0
        self.duration = duration
        self.frozen = frozen
        self.frame = frame
        self.inertia = None


class _Layer(object):
    __slots__ = ("current", "transition", "result", "prev_result", "result_dt", "travel")

    def __init__(self):
        self.current = None
        self.transition = None
        self.result = None
        self.prev_result = None
        self.result_dt = 0.0
        self.travel = None


def _forced(to, duration):
    """The transition ``set_state`` makes up: no conditions, a linear crossfade, no actions."""
    tr = TransitionData()
    tr.to = to
    tr.duration = duration
    return tr


def _resolve(d, name):
    for i, s in enumerate(d.states):
        if s.name == name:
            return i
    for g in d.groups:
        if g.name == name:
            return g.entry
    return None


def _exit_time_met(tr, track, d):
    e = tr.exit_time
    if e is None:
        return True
    if d.states[track.state].looping and e < 1.0:
        return math.floor(track.n0 - e) < math.floor(track.n1 - e)
    return track.n1 >= e


def _window_open(tr, track, d):
    """Whether some of what ``track`` played in the last update is inside the transition's window."""
    if tr.window is None:
        return True
    start, end = tr.window
    lo = min(track.n0, track.n1)
    hi = max(track.n0, track.n1)
    if d.states[track.state].looping:
        end += math.floor(hi - start)
    else:
        lo = clamp(lo, 0.0, 1.0)
        hi = clamp(hi, 0.0, 1.0)
        if hi < start:
            return False
    return end > lo or end >= hi


def _sample_time(d, time, looping):
    if looping and d > 0:
        return math.fmod(math.fmod(time, d) + d, d)
    return 0.0 if time < 0 else d if time > d else time


def _heaviest(w):
    best = None
    for i, v in enumerate(w):
        if v > 0 and (best is None or v > w[best]):
            best = i
    return best


def _transition_curve(tr, t):
    t = clamp(t, 0.0, 1.0)
    if tr.smooth:
        return t * t * (3.0 - 2.0 * t)
    return ease(tr.curve, t, 0) if tr.curve is not None else t


def blend1d_weights(points, x, out):
    """1D blend weights for input ``x`` over points sorted by ``at``."""
    for i in range(len(out)):
        out[i] = 0.0
    n = len(points)
    if x <= points[0].at:
        out[0] = 1.0
        return
    if x >= points[n - 1].at:
        out[n - 1] = 1.0
        return
    for i in range(n - 1):
        a, b = points[i].at, points[i + 1].at
        if x == a:
            out[i] = 1.0
            return
        if x < b:
            t = (x - a) / (b - a)
            out[i] = 1.0 - t
            out[i + 1] = t
            return
    out[n - 1] = 1.0


class StateMachine(object):
    """One character's state machine."""

    # The seed the next machine gets.
    _next_seed = 1

    def __init__(self, sk, machine=None):
        """``machine``: a name (the first machine when None) or compiled ``MachineData``, shared by
        every character that plays it. Raises ``LoadError``."""
        self.sk = sk
        self.data = machine if isinstance(machine, MachineData) else compile_machine(sk, machine)
        data = self.data
        self.markers = []
        for a in sk.animations:
            lst = list(getattr(a, "markers", None) or [])
            lst.sort(key=lambda m: m[0])
            self.markers.append(lst)
        self.durations = [a.duration for a in sk.animations]
        self.inertial = any(t.inertialize for l in data.layers for t in l.transitions)
        self.values = [0.0] * data.slots
        self.trigger_stamp = [-1.0] * data.slots
        self.updates = 0.0
        # Seconds since the last ``apply``, simulated by physics constraints then.
        self.physics_delta = 0.0
        self.mix = PoseMix()
        self.events = []
        self.seed = StateMachine._next_seed
        StateMachine._next_seed = (StateMachine._next_seed + 1) & 0xffffffff
        self.reset()

    def reset(self):
        """Back to the start: default inputs, every layer at its entry (entered on the next update)."""
        for inp in self.data.inputs:
            for k, v in enumerate(inp.default):
                self.values[inp.slot + k] = v
        self.trigger_stamp = [-1.0] * self.data.slots
        # Per slot: the seconds a fired trigger still waits (its buffer), and whether a transition used it.
        self.trigger_left = [0.0] * self.data.slots
        self.trigger_used = [False] * self.data.slots
        self.random = self.seed
        # Per layer and transition: True for the last one picked at random among those with its ``frm``.
        self.picked = [[False] * len(l.transitions) for l in self.data.layers]
        self.layers = [_Layer() for _ in self.data.layers]
        self.started = False

    def set_seed(self, seed):
        """Starts the random picks from ``seed``: the same seed, inputs and updates give the same picks
        in every runtime. ``reset`` starts from it again. Without one, each machine made gets the next
        number."""
        self.seed = self.random = int(seed) & 0xffffffff

    def _next_random(self):
        """The next random number, 0 up to 1 (mulberry32, as every runtime)."""
        m = 0xffffffff
        x = self.random = (self.random + 0x6d2b79f5) & m
        x = ((x ^ (x >> 15)) * (x | 1)) & m
        x ^= (x + (x ^ (x >> 7)) * (x | 61)) & m
        return (x ^ (x >> 14)) / 4294967296.0

    def _pick(self, li, lst):
        """Picks one of ``lst`` (transitions with a weight that may fire now) by weight."""
        transitions = self.data.layers[li].transitions
        picked = self.picked[li]
        frm = transitions[lst[0]].frm
        # One that does not repeat sits out when it was the last one picked, if there is another.
        if len(lst) > 1:
            lst = [i for i in lst if transitions[i].repeat or not picked[i]]
        chosen = lst[-1]
        if len(lst) > 1:
            total = 0.0
            for i in lst:
                total += transitions[i].weight
            r = self._next_random() * total
            for i in lst:
                r -= transitions[i].weight
                if r < 0:
                    chosen = i
                    break
        for i, t in enumerate(transitions):
            if t.frm == frm:
                picked[i] = i == chosen
        return chosen

    def drain_events(self):
        """Takes the events reported since the last call."""
        out = self.events
        self.events = []
        return out

    def _input_index(self, name):
        for i, inp in enumerate(self.data.inputs):
            if inp.name == name:
                return i
        return None

    def set(self, name, value):
        """Sets an input: a bool, a number, an enum's value name or an (x, y) pair. False, changing
        nothing, for an unknown input or a value of the wrong kind. A trigger takes True (as ``fire``)."""
        i = self._input_index(name)
        if i is None:
            return False
        inp = self.data.inputs[i]
        if inp.kind == BOOL and isinstance(value, bool):
            v = [1.0 if value else 0.0]
        elif inp.kind == NUMBER and _finite(value):
            v = [clamp(float(value), inp.min, inp.max)]
        elif inp.kind == TRIGGER and value is True:
            return self.fire(name)
        elif inp.kind == ENUM and isinstance(value, str):
            if value not in inp.values:
                return False
            v = [float(inp.values.index(value))]
        elif inp.kind == VECTOR2 and isinstance(value, (list, tuple)) and len(value) == 2 and _finite(value[0]) and _finite(value[1]):
            v = [float(value[0]), float(value[1])]
        else:
            return False
        for k, x in enumerate(v):
            self.values[inp.slot + k] = x
        return True

    def get(self, name):
        """An input's value (a trigger: whether it is set), or None if unknown."""
        i = self._input_index(name)
        if i is None:
            return None
        inp = self.data.inputs[i]
        v = self.values[inp.slot]
        if inp.kind in (BOOL, TRIGGER):
            return v != 0
        if inp.kind == ENUM:
            return inp.values[int(v)] if 0 <= v < len(inp.values) else ""
        if inp.kind == VECTOR2:
            return (v, self.values[inp.slot + 1])
        return v

    def fire(self, name):
        """Fires a trigger: it stays set until the end of the next update or, with a buffer, until a
        transition uses it or the buffer's seconds have passed. False if not a trigger."""
        i = self._input_index(name)
        if i is None:
            return False
        inp = self.data.inputs[i]
        if inp.kind != TRIGGER:
            return False
        self._set_trigger(inp, self.updates)
        return True

    def _set_trigger(self, inp, stamp):
        """Sets a trigger, for update ``stamp`` and as long after it as its buffer lasts."""
        self.values[inp.slot] = 1.0
        self.trigger_stamp[inp.slot] = stamp
        self.trigger_left[inp.slot] = inp.buffer
        self.trigger_used[inp.slot] = False

    def layer_index(self, name):
        """Index of a layer by name, or None."""
        for i, l in enumerate(self.data.layers):
            if l.name == name:
                return i
        return None

    def current_state(self, layer):
        """Name of a layer's current state (the target while a transition blends)."""
        if not 0 <= layer < len(self.data.layers):
            return None
        d = self.data.layers[layer]
        l = self.layers[layer]
        return d.states[l.current.state if l.current is not None else d.entry].name

    def transition_of(self, layer):
        """The transition blending on a layer: ``(from, to, progress 0..1)``, or None."""
        if not 0 <= layer < len(self.data.layers):
            return None
        d = self.data.layers[layer]
        l = self.layers[layer]
        t = l.transition
        if t is None or l.current is None:
            return None
        return (d.states[t.source_state].name, d.states[l.current.state].name, min(t.elapsed / t.duration, 1.0))

    def _layer_weight(self, layer):
        d = self.data.layers[layer]
        if d.weight_input is None:
            return d.weight
        return d.weight * clamp(self.values[self.data.inputs[d.weight_input].slot], 0.0, 1.0)

    def update(self, dt):
        """Advances by ``dt`` seconds: plays states, fires events and takes transitions."""
        data = self.data
        self.physics_delta += dt
        if not self.started:
            self.started = True
            for li in range(len(self.layers)):
                self._enter(li, data.layers[li].entry, 0.0)
        for li, l in enumerate(self.layers):
            # 1. Advance.
            self._advance(li, l.current, dt)
            if l.transition is not None:
                l.transition.elapsed += dt
                if not l.transition.frozen:
                    self._advance(li, l.transition.source, dt)
            # 2. Events: the source's, then the target's.
            if self._layer_weight(li) > 0:
                if l.transition is not None and not l.transition.frozen:
                    self._fire_events(li, l.transition.source)
                self._fire_events(li, l.current)
            else:
                if l.transition is not None:
                    l.transition.source.fresh = False
                l.current.fresh = False
            # 3. Finish.
            if l.transition is not None and l.transition.elapsed >= l.transition.duration:
                source = l.transition.source_state
                l.transition = None
                self.events.append(MachineEvent(TRANSITION_END, li, frm=source, to=l.current.state))
                self._exit(li, source)
            # 4. Choose (or take the next step of a travel).
            if l.travel is not None:
                step = data.layers[li].transitions[l.travel[0]]
                if l.transition is None and _exit_time_met(step, l.current, data.layers[li]):
                    rest = l.travel[1:]
                    l.travel = rest if rest else None
                    self._take(li, step)
            else:
                nxt = self._choose(li)
                if nxt is not None:
                    tr = data.layers[li].transitions[nxt]
                    # The triggers it waited for are spent (before its actions, which may fire them again).
                    for c in tr.conditions:
                        self.trigger_used[c[1]] = True
                    self._take(li, tr)
        # Triggers set before this update reset now, unless their buffer keeps them waiting.
        for inp in data.inputs:
            if inp.kind != TRIGGER:
                continue
            stamp = self.trigger_stamp[inp.slot]
            if 0 <= stamp <= self.updates:
                self.trigger_left[inp.slot] -= dt
                if self.trigger_left[inp.slot] > 0 and not self.trigger_used[inp.slot]:
                    continue
                self.values[inp.slot] = 0.0
                self.trigger_stamp[inp.slot] = -1.0
        self.updates += 1.0

    def _enter(self, layer, state, offset):
        track = _Track(state, len(self.data.layers[layer].states[state].points))
        self._weigh(layer, track)
        self._seek(layer, track, offset)
        self.layers[layer].current = track
        self.events.append(MachineEvent(STATE_ENTER, layer, state=state))
        self._run_actions(self.data.layers[layer].states[state].enter, layer, state)

    def _exit(self, layer, state):
        self.events.append(MachineEvent(STATE_EXIT, layer, state=state))
        self._run_actions(self.data.layers[layer].states[state].exit, layer, state)

    def _check(self, li, lst, track, limit):
        transitions = self.data.layers[li].transitions
        for k in range(limit):
            i = lst[k]
            if not self._able(li, transitions[i], track):
                continue
            if not transitions[i].weight > 0:
                return i
            # A weight: one of the weighted transitions that may fire now is picked at random.
            return self._pick(li, [j for j in lst[k:limit] if transitions[j].weight > 0 and self._able(li, transitions[j], track)])
        return None

    def _able(self, li, tr, track):
        l = self.layers[li]
        if l.transition is not None and l.transition.tr.index >= 0:
            active = l.transition.tr
            # While a picked transition blends, the others of its pick stay out.
            if active.index == tr.index or (tr.weight > 0 and active.weight > 0 and tr.frm == active.frm):
                return False
        return self._can_take(tr, l.current.state, track, self.data.layers[li])

    def _choose(self, li):
        """The first transition of the layer that may fire now."""
        d = self.data.layers[li]
        l = self.layers[li]
        current = l.current
        cur_state = d.states[current.state]
        found = self._check(li, d.any, current, len(d.any))
        if found is not None:
            return found
        active = l.transition
        if active is None:
            for g in cur_state.groups:
                lst = d.groups[g].transitions
                found = self._check(li, lst, current, len(lst))
                if found is not None:
                    return found
            return self._check(li, cur_state.transitions, current, len(cur_state.transitions))

        def source():
            if active.frozen:
                return None
            lst = d.states[active.source_state].transitions
            limit = len(lst)
            if active.tr.ordered and active.tr.index in lst:
                limit = lst.index(active.tr.index)
            return self._check(li, lst, active.source, limit)

        def target():
            return self._check(li, cur_state.transitions, current, len(cur_state.transitions))

        mode = active.tr.interrupt
        if mode == "source":
            return source()
        if mode == "target":
            return target()
        if mode == "sourceThenTarget":
            found = source()
            return found if found is not None else target()
        if mode == "targetThenSource":
            found = target()
            return found if found is not None else source()
        return None

    def _condition_holds(self, c):
        component, slot, op, value = c
        v = self.values
        x = math.hypot(v[slot], v[slot + 1]) if component == 2 else v[slot + 1] if component == 1 else v[slot]
        if op == 0:
            return x == value
        if op == 1:
            return x != value
        if op == 2:
            return x < value
        if op == 3:
            return x <= value
        if op == 4:
            return x > value
        return x >= value

    def _can_take(self, tr, current, track, d):
        if tr.frm[0] != "state" and not tr.self and tr.to == current:
            return False
        for c in tr.conditions:
            if not self._condition_holds(c):
                return False
        return _exit_time_met(tr, track, d) and _window_open(tr, track, d)

    def travel(self, layer, state):
        """Walks a layer to ``state`` (a state or group name) along the fewest transitions, ignoring
        their conditions. False, changing nothing, when there is no path."""
        li = self.layer_index(layer)
        if li is None:
            return False
        d = self.data.layers[li]
        goal = _resolve(d, state)
        if goal is None:
            return False
        l = self.layers[li]
        start = l.current.state if l.current is not None else d.entry
        if start == goal:
            l.travel = None
            return True
        came = {start: None}
        queue = deque([start])
        while queue:
            s = queue.popleft()
            st = d.states[s]
            lists = [d.any] + [d.groups[g].transitions for g in st.groups] + [st.transitions]
            for lst in lists:
                for i in lst:
                    tr = d.transitions[i]
                    if tr.frm[0] != "state" and not tr.self and tr.to == s:
                        continue
                    if tr.to in came:
                        continue
                    came[tr.to] = (s, i)
                    if tr.to == goal:
                        path = []
                        at = goal
                        while came[at] is not None:
                            prev, t = came[at]
                            path.insert(0, t)
                            at = prev
                        l.travel = path
                        return True
                    queue.append(tr.to)
        return False

    def set_state(self, layer, state, duration=0.0):
        """Switches a layer to ``state`` (a state or group name) now: a cut, or a crossfade over
        ``duration`` seconds. Cancels a travel. False for an unknown layer or state."""
        li = self.layer_index(layer)
        if li is None:
            return False
        to = _resolve(self.data.layers[li], state)
        if to is None:
            return False
        self.layers[li].travel = None
        if not self.started:
            self.started = True
            for other in range(len(self.layers)):
                self._enter(other, to if other == li else self.data.layers[other].entry, 0.0)
            return True
        self._take(li, _forced(to, max(duration, 0.0)))
        return True

    def _take(self, li, tr):
        l = self.layers[li]
        frm = l.current
        l.current = None
        old = l.transition
        l.transition = None
        if old is not None:
            self.events.append(MachineEvent(TRANSITION_END, li, frm=old.source_state, to=frm.state))
            self._exit(li, old.source_state)
        self.events.append(MachineEvent(TRANSITION_START, li, frm=frm.state, to=tr.to))
        self._run_actions(tr.actions, li, frm.state)
        duration = tr.duration * self._track_length(li, frm) if tr.normalized_duration else tr.duration
        self._enter(li, tr.to, tr.offset)
        if tr.sync_markers:
            self._sync_to_markers(li, frm, l.current)
        if duration > 0 and tr.inertialize:
            l.transition = _Active(tr, frm, duration, True, None)
        elif duration > 0:
            frame = PoseFrame(l.result) if old is not None and l.result is not None else None
            l.transition = _Active(tr, frm, duration, old is not None, frame)
        else:
            self.events.append(MachineEvent(TRANSITION_END, li, frm=frm.state, to=tr.to))
            self._exit(li, frm.state)

    def _run_actions(self, actions, layer, state):
        for a in actions:
            if a[0] == "event":
                _, name, int_, float_, string = a
                d = self.sk.event_map.get(name)
                self.events.append(MachineEvent(MACHINE_EVENT, layer, state=state, event=Event(
                    name, 0.0, 0,
                    int_ if int_ is not None else (d.int if d is not None else 0),
                    float_ if float_ is not None else (d.float if d is not None else 0.0),
                    string if string is not None else (d.string if d is not None else None),
                    d.audio if d is not None else None,
                    d.volume if d is not None else 1.0,
                    d.balance if d is not None else 0.0)))
            elif a[0] == "set":
                slot = self.data.inputs[a[1]].slot
                for k, v in enumerate(a[2]):
                    self.values[slot + k] = v
            else:
                # Fired during this update: set until the end of the next one (and its buffer starts then).
                self._set_trigger(self.data.inputs[a[1]], self.updates + 1.0)

    def apply(self, pose):
        """Resets ``pose`` to the setup pose, applies every layer in order and updates world
        transforms (constraints and physics included). Call after ``update``."""
        data = self.data
        pose.reset()
        dt = self.physics_delta
        pose.physics_delta = dt
        self.physics_delta = 0.0
        mix = self.mix
        for li, l in enumerate(self.layers):
            cur = l.current
            if cur is None:
                continue
            additive = data.layers[li].additive
            mix.begin(pose)
            t = l.transition
            if t is not None and t.tr.inertialize:
                self._contribute(li, pose, cur, 1.0, additive)
                if t.inertia is None:
                    t.inertia = Inertia(mix.result, l.result, l.prev_result, l.result_dt, t.duration)
                t.inertia.apply(mix.result, t.elapsed)
            elif t is not None:
                w = _transition_curve(t.tr, t.elapsed / t.duration)
                if not t.frozen:
                    self._contribute(li, pose, t.source, 1.0 - w, additive)
                elif t.frame is not None:
                    mix.add(t.frame, 1.0 - w)
                self._contribute(li, pose, cur, w, additive)
            else:
                self._contribute(li, pose, cur, 1.0, additive)
            if self.inertial:
                l.prev_result, l.result = l.result, l.prev_result
                l.result_dt = dt
            if l.result is None:
                l.result = PoseFrame()
            l.result.copy(mix.result)
            mix.write(pose, self.sk, self._layer_weight(li), data.layers[li].mask)
        pose.update_world()

    def _contribute(self, li, pose, track, a, additive):
        if not a > 0:
            return
        st = self.data.layers[li].states[track.state]
        mix = self.mix
        if st.kind == ANIMATION:
            if st.animation is None:
                return
            mix.base.restore(pose)
            pose.apply_mode(st.animation, _sample_time(self.durations[st.animation], track.time, st.looping), 1.0, additive)
            mix.add(pose, a)
            return
        for i, p in enumerate(st.points):
            w = track.weights[i]
            if not w > 0:
                continue
            d = self.durations[p.animation]
            time = track.phase * d if st.sync == SYNC_NORMALIZED else track.point_times[i]
            mix.base.restore(pose)
            pose.apply_mode(p.animation, _sample_time(d, time, st.looping), 1.0, additive)
            mix.add(pose, a * w)

    def _weigh(self, li, track):
        st = self.data.layers[li].states[track.state]
        w = track.weights
        if st.kind == BLEND1D:
            blend1d_weights(st.points, self.values[self.data.inputs[st.input].slot], w)
        elif st.kind == BLEND2D:
            slot = self.data.inputs[st.input].slot
            x, y = self.values[slot], self.values[slot + 1]
            if st.directional:
                directional_weights(st.directions, x, y, w)
            else:
                freeform_weights(st.at, st.triangulation, x, y, w)
        elif st.kind == DIRECT:
            total = 0.0
            for i, p in enumerate(st.points):
                v = clamp(self.values[self.data.inputs[p.input].slot], 0.0, 1.0)
                w[i] = v
                total += v
            if total > 1.0:
                for i in range(len(w)):
                    w[i] /= total

    def _seek(self, li, track, n):
        st = self.data.layers[li].states[track.state]
        length = self._track_length(li, track)
        track.phase = n
        track.last_phase = n
        track.time = n * length
        track.last_time = track.time
        if st.points and st.sync != SYNC_NORMALIZED:
            track.point_times = [n * self.durations[p.animation] for p in st.points]
            if st.sync == SYNC_MARKERS:
                self._align_points(li, track)
            track.last_point_times = list(track.point_times)
        track.n0 = n
        track.n1 = n

    def _speed_of(self, st):
        if st.speed_input is None:
            return st.speed
        return st.speed * self.values[self.data.inputs[st.speed_input].slot]

    def _advance(self, li, track, dt):
        self._weigh(li, track)
        st = self.data.layers[li].states[track.state]
        step = dt * self._speed_of(st)
        track.n0 = track.n1
        track.last_time = track.time
        track.last_phase = track.phase
        track.time += step
        length = self._track_length(li, track)
        if st.points and st.sync == SYNC_NORMALIZED:
            if length > 0:
                track.phase += step / length
            track.n1 = track.phase if length > 0 else 1.0
            return
        if st.points:
            for i in range(len(track.point_times)):
                track.last_point_times[i] = track.point_times[i]
                track.point_times[i] += step
            if st.sync == SYNC_MARKERS:
                self._align_points(li, track)
        track.n1 = track.time / length if length > 0 else 1.0

    def _track_length(self, li, track):
        st = self.data.layers[li].states[track.state]
        if st.kind == ANIMATION:
            return self.durations[st.animation] if st.animation is not None else 0.0
        total, wsum = 0.0, 0.0
        for i, p in enumerate(st.points):
            w = track.weights[i]
            if w > 0:
                total += w * self.durations[p.animation]
                wsum += w
        return total / wsum if wsum > 0 else 0.0

    def _leader_of(self, li, track):
        """The animation a track follows, its clock and its point (None for an animation state), or None."""
        st = self.data.layers[li].states[track.state]
        if st.kind == ANIMATION:
            return (st.animation, track.time, None) if st.animation is not None else None
        i = _heaviest(track.weights)
        if i is None:
            return None
        animation = st.points[i].animation
        time = track.phase * self.durations[animation] if st.sync == SYNC_NORMALIZED else track.point_times[i]
        return (animation, time, i)

    def _marker_phase(self, animation, time, looping):
        lst = self.markers[animation]
        if not lst:
            return None
        d = self.durations[animation]
        t = _sample_time(d, time, looping)
        k = -1
        for i, m in enumerate(lst):
            if m[0] <= t:
                k = i
        if k < 0:
            if not looping:
                return None
            k = len(lst) - 1
            frm, to = lst[k][0] - d, lst[0][0]
        else:
            frm = lst[k][0]
            to = lst[k + 1][0] if k + 1 < len(lst) else (lst[0][0] + d if looping else d)
        return (lst[k][1], (t - frm) / (to - frm) if to > frm else 0.0)

    def _marker_time(self, animation, name, f, looping):
        lst = self.markers[animation]
        q = None
        for i, m in enumerate(lst):
            if m[1] == name:
                q = i
                break
        if q is None:
            return None
        d = self.durations[animation]
        frm = lst[q][0]
        to = lst[q + 1][0] if q + 1 < len(lst) else (lst[0][0] + d if looping else d)
        return frm + f * (to - frm)

    def _sync_to_markers(self, li, frm, track):
        states = self.data.layers[li].states
        src, dst = self._leader_of(li, frm), self._leader_of(li, track)
        if src is None or dst is None:
            return
        phase = self._marker_phase(src[0], src[1], states[frm.state].looping)
        if phase is None:
            return
        time = self._marker_time(dst[0], phase[0], phase[1], states[track.state].looping)
        if time is None:
            return
        d = self.durations[dst[0]]
        if not d > 0:
            return
        self._seek(li, track, time / d)

    def _align_points(self, li, track):
        leader = self._leader_of(li, track)
        if leader is None:
            return
        animation, time, point = leader
        st = self.data.layers[li].states[track.state]
        d = self.durations[animation]
        phase = self._marker_phase(animation, time, st.looping)
        for i, p in enumerate(st.points):
            if i == point:
                continue
            t = self._marker_time(p.animation, phase[0], phase[1], st.looping) if phase is not None else None
            if t is not None:
                track.point_times[i] = t
            else:
                track.point_times[i] = (time / d) * self.durations[p.animation] if d > 0 else 0.0

    def _fire_events(self, li, track):
        st = self.data.layers[li].states[track.state]
        fresh = track.fresh
        track.fresh = False
        if st.kind == ANIMATION:
            if st.animation is None:
                return
            animation, frm, to = st.animation, track.last_time, track.time
        elif st.points:
            i = _heaviest(track.weights)
            if i is None:
                return
            animation = st.points[i].animation
            if st.sync != SYNC_NORMALIZED:
                frm, to = track.last_point_times[i], track.point_times[i]
            else:
                dur = self.durations[animation]
                frm, to = track.last_phase * dur, track.phase * dur
        else:
            return
        sk = self.sk
        if animation >= len(sk.animations):
            return
        anim = sk.animations[animation]
        if not anim.events or to < frm:
            return
        d = anim.duration
        state = track.state

        def fire(t0, t1, loop_index, inclusive):
            for e in anim.events:
                if (e.time > t0 or (inclusive and e.time == t0)) and e.time <= t1:
                    dd = sk.event_map.get(e.name)
                    self.events.append(MachineEvent(MACHINE_EVENT, li, state=state, event=Event(
                        e.name, e.time, loop_index,
                        e.int if e.int is not None else (dd.int if dd is not None else 0),
                        e.float if e.float is not None else (dd.float if dd is not None else 0.0),
                        e.string if e.string is not None else (dd.string if dd is not None else None),
                        dd.audio if dd is not None else None,
                        e.volume if e.volume is not None else (dd.volume if dd is not None else 1.0),
                        e.balance if e.balance is not None else (dd.balance if dd is not None else 0.0))))

        if not st.looping or d <= 0:
            fire(frm, min(to, d), 0, fresh)
            return
        start_loop = int(math.floor(max(frm, 0.0) / d))
        end_loop = int(math.floor(to / d))
        for lp in range(start_loop, end_loop + 1):
            t0 = frm - lp * d if lp == start_loop else 0.0
            t1 = to - lp * d if lp == end_loop else d
            fire(t0, t1, lp, fresh if lp == start_loop else True)
