// SPDX-License-Identifier: MIT OR Apache-2.0
// State machines (docs/state-machines-format.md): 2D blend weights, layer mixing, inertialization,
// compiling a stored machine and playing it. A port of the Rust runtime's blend2d.rs, posemix.rs and
// machine.rs (themselves ports of src/core), checked frame by frame by test/golden.cpp.

#include "rigby.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <deque>
#include <limits>

namespace rigby {

const double MACHINE_VERSION = 1.0;

namespace {

const double TAU = 6.283185307179586;
const double INF = std::numeric_limits<double>::infinity();

double clampd(double v, double lo, double hi) { return v < lo ? lo : (v > hi ? hi : v); }

// ---- 2D blends ----------------------------------------------------------------------------------

double cross(const Point2& a, const Point2& b, const Point2& c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }

double sign_of(double v) { return v < 0 || (v == 0 && std::signbit(v)) ? -1.0 : 1.0; }

double in_circle(const Point2& a, const Point2& b, const Point2& c, const Point2& d) {
    double ax = a[0] - d[0], ay = a[1] - d[1];
    double bx = b[0] - d[0], by = b[1] - d[1];
    double cx = c[0] - d[0], cy = c[1] - d[1];
    return (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
}

Point2 centre(const std::vector<Point2>& pts, const std::array<size_t, 3>& t) {
    Point2 c = {{(pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3.0, (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3.0}};
    return c;
}

bool inside(const std::vector<Point2>& pts, const std::array<size_t, 3>& t, const Point2& p, double eps) {
    double s = sign_of(cross(pts[t[0]], pts[t[1]], pts[t[2]]));
    return cross(pts[t[0]], pts[t[1]], p) * s > eps && cross(pts[t[1]], pts[t[2]], p) * s > eps && cross(pts[t[2]], pts[t[0]], p) * s > eps;
}

bool overlaps(const std::vector<Point2>& pts, const std::array<size_t, 3>& s, const std::array<size_t, 3>& t, double eps) {
    size_t es[3][2] = {{s[0], s[1]}, {s[1], s[2]}, {s[2], s[0]}};
    size_t et[3][2] = {{t[0], t[1]}, {t[1], t[2]}, {t[2], t[0]}};
    for (int i = 0; i < 3; i++) {
        for (int j = 0; j < 3; j++) {
            size_t a = es[i][0], b = es[i][1], c = et[j][0], d = et[j][1];
            double d1 = cross(pts[a], pts[b], pts[c]);
            double d2 = cross(pts[a], pts[b], pts[d]);
            double d3 = cross(pts[c], pts[d], pts[a]);
            double d4 = cross(pts[c], pts[d], pts[b]);
            if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
        }
    }
    return inside(pts, s, centre(pts, t), eps) || inside(pts, t, centre(pts, s), eps);
}

double angle_0_tau(double x, double y) {
    double a = std::atan2(y, x);
    return a < 0 ? a + TAU : a;
}

}  // namespace

BlendTriangulation blend_triangulate(const std::vector<Point2>& pts) {
    size_t n = pts.size();
    BlendTriangulation out;
    if (n == 0) return out;
    double scale = 0;
    for (size_t i = 0; i < n; i++) scale = std::fmax(std::fmax(scale, std::fabs(pts[i][0] - pts[0][0])), std::fabs(pts[i][1] - pts[0][1]));
    double area_eps = 1e-12 * scale * scale;
    double circle_eps = 1e-9 * std::pow(scale, 4);
    for (size_t i = 0; i < n; i++) {
        for (size_t j = i + 1; j < n; j++) {
            for (size_t k = j + 1; k < n; k++) {
                double area = cross(pts[i], pts[j], pts[k]);
                if (!(std::fabs(area) > area_eps)) continue;
                double sign = sign_of(area);
                bool empty = true;
                for (size_t m = 0; m < n && empty; m++) {
                    if (m == i || m == j || m == k) continue;
                    if (in_circle(pts[i], pts[j], pts[k], pts[m]) * sign > circle_eps) empty = false;
                }
                if (!empty) continue;
                std::array<size_t, 3> tri = {{i, j, k}};
                bool clash = false;
                for (size_t q = 0; q < out.triangles.size() && !clash; q++) clash = overlaps(pts, out.triangles[q], tri, area_eps);
                if (clash) continue;
                out.triangles.push_back(tri);
            }
        }
    }
    if (!out.triangles.empty()) {
        std::vector<std::pair<std::array<size_t, 2>, size_t> > order;
        for (size_t q = 0; q < out.triangles.size(); q++) {
            const std::array<size_t, 3>& t = out.triangles[q];
            std::array<size_t, 2> es[3] = {{{t[0], t[1]}}, {{t[1], t[2]}}, {{t[0], t[2]}}};
            for (int e = 0; e < 3; e++) {
                bool found = false;
                for (size_t o = 0; o < order.size(); o++) {
                    if (order[o].first == es[e]) {
                        order[o].second++;
                        found = true;
                        break;
                    }
                }
                if (!found) order.push_back(std::make_pair(es[e], (size_t)1));
            }
        }
        for (size_t o = 0; o < order.size(); o++)
            if (order[o].second == 1) out.edges.push_back(order[o].first);
    } else if (n >= 2) {
        size_t far = 0;
        double best = -1.0;
        for (size_t i = 1; i < n; i++) {
            double dx = pts[0][0] - pts[i][0], dy = pts[0][1] - pts[i][1];
            double d = dx * dx + dy * dy;
            if (d > best) {
                best = d;
                far = i;
            }
        }
        if (best > 0) {
            double dx = pts[far][0] - pts[0][0];
            double dy = pts[far][1] - pts[0][1];
            std::vector<std::pair<double, size_t> > along;
            for (size_t i = 0; i < n; i++) along.push_back(std::make_pair((pts[i][0] - pts[0][0]) * dx + (pts[i][1] - pts[0][1]) * dy, i));
            std::stable_sort(along.begin(), along.end(), [](const std::pair<double, size_t>& a, const std::pair<double, size_t>& b) {
                if (a.first < b.first) return true;
                if (b.first < a.first) return false;
                return a.second < b.second;
            });
            for (size_t s = 0; s + 1 < along.size(); s++) {
                if (along[s + 1].first > along[s].first) {
                    std::array<size_t, 2> e = {{along[s].second, along[s + 1].second}};
                    out.edges.push_back(e);
                }
            }
        }
    }
    return out;
}

void freeform_weights(const std::vector<Point2>& pts, const BlendTriangulation& prep, double x, double y, std::vector<double>& out) {
    std::fill(out.begin(), out.end(), 0.0);
    if (pts.empty()) return;
    for (size_t q = 0; q < prep.triangles.size(); q++) {
        size_t a = prep.triangles[q][0], b = prep.triangles[q][1], c = prep.triangles[q][2];
        const Point2 &pa = pts[a], &pb = pts[b], &pc = pts[c];
        double d = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
        double l1 = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / d;
        double l2 = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / d;
        double l3 = 1.0 - l1 - l2;
        if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) {
            double w1 = std::fmax(l1, 0.0), w2 = std::fmax(l2, 0.0), w3 = std::fmax(l3, 0.0);
            double s = w1 + w2 + w3;
            out[a] = w1 / s;
            out[b] = w2 / s;
            out[c] = w3 / s;
            return;
        }
    }
    if (prep.edges.empty()) {
        out[0] = 1.0;
        return;
    }
    double best = INF;
    std::array<size_t, 2> pick = prep.edges[0];
    double at = 0;
    for (size_t q = 0; q < prep.edges.size(); q++) {
        const Point2 &pa = pts[prep.edges[q][0]], &pb = pts[prep.edges[q][1]];
        double dx = pb[0] - pa[0];
        double dy = pb[1] - pa[1];
        double len = dx * dx + dy * dy;
        double t = len > 0 ? ((x - pa[0]) * dx + (y - pa[1]) * dy) / len : 0.0;
        t = t < 0 ? 0.0 : (t > 1 ? 1.0 : t);
        double ex = pa[0] + dx * t - x;
        double ey = pa[1] + dy * t - y;
        double d = ex * ex + ey * ey;
        if (d < best) {
            best = d;
            pick = prep.edges[q];
            at = t;
        }
    }
    out[pick[0]] += 1.0 - at;
    out[pick[1]] += at;
}

BlendDirections blend_directions(const std::vector<Point2>& pts) {
    BlendDirections out;
    for (size_t i = 0; i < pts.size(); i++) {
        if (pts[i][0] == 0.0 && pts[i][1] == 0.0) {
            out.origin = (int)i;
            break;
        }
    }
    for (size_t i = 0; i < pts.size(); i++) {
        if ((int)i == out.origin) continue;
        BlendDirection d = {i, angle_0_tau(pts[i][0], pts[i][1]), std::hypot(pts[i][0], pts[i][1])};
        out.dirs.push_back(d);
    }
    std::stable_sort(out.dirs.begin(), out.dirs.end(), [](const BlendDirection& a, const BlendDirection& b) {
        if (a.angle < b.angle) return true;
        if (b.angle < a.angle) return false;
        return a.index < b.index;
    });
    return out;
}

void directional_weights(const BlendDirections& prep, double x, double y, std::vector<double>& out) {
    std::fill(out.begin(), out.end(), 0.0);
    double len = std::hypot(x, y);
    const std::vector<BlendDirection>& dirs = prep.dirs;
    if (dirs.empty() || (len == 0 && prep.origin != NONE)) {
        if (prep.origin != NONE) out[(size_t)prep.origin] = 1.0;
        else if (!out.empty()) out[0] = 1.0;
        return;
    }
    double a = angle_0_tau(x, y);
    size_t m = dirs.size();
    size_t k = m - 1;
    for (size_t i = 0; i < m; i++)
        if (dirs[i].angle <= a) k = i;
    const BlendDirection& p = dirs[k];
    const BlendDirection& q = dirs[(k + 1) % m];
    double t = 0;
    if (m > 1) {
        double span = q.angle - p.angle;
        if (span <= 0) span += TAU;
        double d = a - p.angle;
        if (d < 0) d += TAU;
        t = span > 0 ? std::fmin(d / span, 1.0) : 0.0;
    }
    double r = (1.0 - t) * p.radius + t * q.radius;
    double reach = prep.origin != NONE ? (r > 0 ? std::fmin(len / r, 1.0) : 1.0) : 1.0;
    out[p.index] += reach * (1.0 - t);
    out[q.index] += reach * t;
    if (prep.origin != NONE) out[(size_t)prep.origin] += 1.0 - reach;
}

// ---- layer mixing -------------------------------------------------------------------------------

namespace {

size_t state_count(const ConstraintState& s) {
    switch (s.kind) {
        case ConstraintTransform: return PROPS;
        case ConstraintPath: return 5;
        case ConstraintPhysics: return 7;
        case ConstraintSlider: return 2;
    }
    return 0;
}

double state_get(const ConstraintState& s, size_t i) {
    if (s.kind != ConstraintPath) return s.v[i];
    switch (i) {
        case 0: return s.path.position;
        case 1: return s.path.spacing;
        case 2: return s.path.mix_rotate;
        case 3: return s.path.mix_x;
        default: return s.path.mix_y;
    }
}

void state_set(ConstraintState& s, size_t i, double x) {
    if (s.kind != ConstraintPath) {
        s.v[i] = x;
        return;
    }
    switch (i) {
        case 0: s.path.position = x; break;
        case 1: s.path.spacing = x; break;
        case 2: s.path.mix_rotate = x; break;
        case 3: s.path.mix_x = x; break;
        default: s.path.mix_y = x; break;
    }
}

void fields(const Transform& t, double* v) {
    v[0] = t.x;
    v[1] = t.y;
    v[2] = t.rotation;
    v[3] = t.scale_x;
    v[4] = t.scale_y;
    v[5] = t.shear_x;
    v[6] = t.shear_y;
}

void set_fields(Transform& t, const double* v) {
    t.x = v[0];
    t.y = v[1];
    t.rotation = v[2];
    t.scale_x = v[3];
    t.scale_y = v[4];
    t.shear_x = v[5];
    t.shear_y = v[6];
}

template <class D, class S>
void copy_parts(D& dst, const S& src) {
    dst.local = src.local;
    dst.inherit = src.inherit;
    dst.attachment = src.attachment;
    dst.color = src.color;
    dst.dark = src.dark;
    dst.draw_order = src.draw_order;
    dst.sequence = src.sequence;
    dst.deform = src.deform;
    dst.ik = src.ik;
    dst.constraint_state = src.constraint_state;
}

template <class S>
void mix_add(PoseMix& mix, const S& src, double w) {
    if (!(w > 0)) return;
    const PoseFrame& b = mix.base;
    PoseFrame& r = mix.result;
    for (size_t i = 0; i < r.local.size(); i++) {
        double rv[7], sv[7], bv[7], out[7];
        fields(r.local[i], rv);
        fields(src.local[i], sv);
        fields(b.local[i], bv);
        for (int f = 0; f < 7; f++) out[f] = rv[f] + w * (sv[f] - bv[f]);
        set_fields(r.local[i], out);
    }
    for (size_t i = 0; i < r.color.size(); i++) {
        for (int k = 0; k < 4; k++) r.color[i].v[k] += w * (src.color[i].v[k] - b.color[i].v[k]);
        if (r.dark[i].has && src.dark[i].has && b.dark[i].has)
            for (int k = 0; k < 3; k++) r.dark[i].v[k] += w * (src.dark[i].v[k] - b.dark[i].v[k]);
    }
    // Deform: a missing entry is no deformation (zeros).
    typedef std::map<std::pair<size_t, NameId>, std::vector<double> > DeformMap;
    for (DeformMap::const_iterator it = src.deform.begin(); it != src.deform.end(); ++it) {
        const std::vector<double>& s = it->second;
        DeformMap::const_iterator bi = b.deform.find(it->first);
        const std::vector<double>* bv = bi == b.deform.end() ? 0 : &bi->second;
        DeformMap::iterator ri = r.deform.find(it->first);
        if (ri == r.deform.end()) ri = r.deform.insert(std::make_pair(it->first, bv ? *bv : std::vector<double>(s.size(), 0.0))).first;
        std::vector<double>& rv = ri->second;
        for (size_t j = 0; j < s.size(); j++) rv[j] += w * (s[j] - (bv ? (*bv)[j] : 0.0));
    }
    for (DeformMap::const_iterator it = b.deform.begin(); it != b.deform.end(); ++it) {
        if (src.deform.count(it->first)) continue;
        DeformMap::iterator ri = r.deform.find(it->first);
        if (ri == r.deform.end()) continue;
        for (size_t j = 0; j < it->second.size(); j++) ri->second[j] -= w * it->second[j];
    }
    for (size_t i = 0; i < r.ik.size(); i++) {
        r.ik[i].mix += w * (src.ik[i].mix - b.ik[i].mix);
        r.ik[i].softness += w * (src.ik[i].softness - b.ik[i].softness);
    }
    for (size_t i = 0; i < r.constraint_state.size(); i++) {
        size_t n = state_count(r.constraint_state[i]);
        for (size_t k = 0; k < n; k++)
            state_set(r.constraint_state[i], k, state_get(r.constraint_state[i], k) + w * (state_get(src.constraint_state[i], k) - state_get(b.constraint_state[i], k)));
    }
    // Discrete values: from the heaviest contribution (the first on a tie).
    if (w > mix.best) {
        mix.best = w;
        r.inherit = src.inherit;
        r.attachment = src.attachment;
        r.sequence = src.sequence;
        r.draw_order = src.draw_order;
        for (size_t i = 0; i < r.ik.size(); i++) {
            r.ik[i].bend_positive = src.ik[i].bend_positive;
            r.ik[i].compress = src.ik[i].compress;
            r.ik[i].stretch = src.ik[i].stretch;
        }
    }
}

}  // namespace

void PoseFrame::copy_pose(const Pose& src) { copy_parts(*this, src); }

void PoseFrame::restore(Pose& pose) const { copy_parts(pose, *this); }

double LayerMask::named(const std::string& name) const {
    for (size_t i = 0; i < constraints.size(); i++)
        if (constraints[i].first == name) return constraints[i].second;
    return def;
}

void PoseMix::begin(const Pose& pose) {
    base.copy_pose(pose);
    result = base;
    best = 0;
}

void PoseMix::add(const Pose& src, double w) { mix_add(*this, src, w); }

void PoseMix::add(const PoseFrame& src, double w) { mix_add(*this, src, w); }

void PoseMix::write(Pose& pose, const SkeletonData& sk, double weight, const LayerMask* mask) const {
    const PoseFrame& b = base;
    const PoseFrame& r = result;
    for (size_t i = 0; i < r.local.size(); i++) {
        double k = weight * (mask ? mask->bones[i] : 1.0);
        double rv[7], bv[7], out[7];
        fields(r.local[i], rv);
        fields(b.local[i], bv);
        for (int f = 0; f < 7; f++) out[f] = bv[f] + k * (rv[f] - bv[f]);
        set_fields(pose.local[i], out);
        pose.inherit[i] = k >= 0.5 ? r.inherit[i] : b.inherit[i];
    }
    for (size_t i = 0; i < r.color.size(); i++) {
        double k = weight * (mask ? mask->slots[i] : 1.0);
        bool take = k >= 0.5;
        for (int j = 0; j < 4; j++) pose.color[i].v[j] = b.color[i].v[j] + k * (r.color[i].v[j] - b.color[i].v[j]);
        if (r.dark[i].has && b.dark[i].has) {
            pose.dark[i].has = true;
            for (int j = 0; j < 3; j++) pose.dark[i].v[j] = b.dark[i].v[j] + k * (r.dark[i].v[j] - b.dark[i].v[j]);
        } else {
            pose.dark[i] = take ? r.dark[i] : b.dark[i];
        }
        pose.attachment[i] = take ? r.attachment[i] : b.attachment[i];
        pose.sequence[i] = take ? r.sequence[i] : b.sequence[i];
    }
    pose.draw_order = weight >= 0.5 ? r.draw_order : b.draw_order;
    pose.deform.clear();
    typedef std::map<std::pair<size_t, NameId>, std::vector<double> > DeformMap;
    const DeformMap* maps[2] = {&b.deform, &r.deform};
    for (int m = 0; m < 2; m++) {
        for (DeformMap::const_iterator it = maps[m]->begin(); it != maps[m]->end(); ++it) {
            if (pose.deform.count(it->first)) continue;
            double k = weight * (mask ? mask->slots[it->first.first] : 1.0);
            DeformMap::const_iterator ri = r.deform.find(it->first), bi = b.deform.find(it->first);
            const std::vector<double>* rv = ri == r.deform.end() ? 0 : &ri->second;
            const std::vector<double>* bv = bi == b.deform.end() ? 0 : &bi->second;
            size_t n = rv ? rv->size() : (bv ? bv->size() : 0);
            std::vector<double> out(n);
            for (size_t j = 0; j < n; j++) {
                double x = bv ? (*bv)[j] : 0.0;
                out[j] = x + k * ((rv ? (*rv)[j] : 0.0) - x);
            }
            pose.deform[it->first] = out;
        }
    }
    for (size_t i = 0; i < r.ik.size(); i++) {
        double k = weight * (mask ? mask->named(i < sk.ik.size() ? sk.ik[i].name : std::string()) : 1.0);
        const IkState &rv = r.ik[i], &bv = b.ik[i];
        IkState& d = pose.ik[i];
        d.mix = bv.mix + k * (rv.mix - bv.mix);
        d.softness = bv.softness + k * (rv.softness - bv.softness);
        const IkState& src = k >= 0.5 ? rv : bv;
        d.bend_positive = src.bend_positive;
        d.compress = src.compress;
        d.stretch = src.stretch;
    }
    for (size_t i = 0; i < r.constraint_state.size(); i++) {
        double k = weight * (mask ? mask->named(i < sk.constraints.size() ? sk.constraints[i].name : std::string()) : 1.0);
        size_t n = state_count(pose.constraint_state[i]);
        for (size_t j = 0; j < n; j++) {
            double bv = state_get(b.constraint_state[i], j);
            state_set(pose.constraint_state[i], j, bv + k * (state_get(r.constraint_state[i], j) - bv));
        }
    }
}

// ---- inertialization ----------------------------------------------------------------------------

namespace {

/// `Math.round`: halves go up.
double js_round(double v) { return std::floor(v + 0.5); }

double gap(double d, bool angle) { return angle ? d - 360.0 * js_round(d / 360.0) : d; }

/// Visits each value of `layout` in `frame`: f(index, has, value, out) returns true to set `out`.
/// A value the frame lacks is visited with has = false. A missing deform entry is zeros; with
/// `create` it is added.
template <class F>
void walk(PoseFrame& frame, const Inertia::Layout& layout, bool create, F f) {
    size_t i = 0;
    double nv = 0;
    for (size_t b = 0; b < layout.bones; b++) {
        if (b < frame.local.size()) {
            double v[7];
            fields(frame.local[b], v);
            for (int k = 0; k < 7; k++, i++)
                if (f(i, true, v[k], nv)) v[k] = nv;
            set_fields(frame.local[b], v);
        } else {
            for (int k = 0; k < 7; k++, i++) f(i, false, 0.0, nv);
        }
    }
    for (size_t s = 0; s < layout.slots; s++) {
        if (s < frame.color.size()) {
            for (int k = 0; k < 4; k++, i++)
                if (f(i, true, frame.color[s].v[k], nv)) frame.color[s].v[k] = nv;
        } else {
            for (int k = 0; k < 4; k++, i++) f(i, false, 0.0, nv);
        }
        if (layout.dark[s]) {
            if (s < frame.dark.size() && frame.dark[s].has) {
                for (int k = 0; k < 3; k++, i++)
                    if (f(i, true, frame.dark[s].v[k], nv)) frame.dark[s].v[k] = nv;
            } else {
                for (int k = 0; k < 3; k++, i++) f(i, false, 0.0, nv);
            }
        }
    }
    for (size_t e = 0; e < layout.deform.size(); e++) {
        const std::pair<size_t, NameId>& key = layout.deform[e].first;
        size_t length = layout.deform[e].second;
        if (create && !frame.deform.count(key)) frame.deform[key] = std::vector<double>(length, 0.0);
        std::map<std::pair<size_t, NameId>, std::vector<double> >::iterator it = frame.deform.find(key);
        if (it != frame.deform.end() && it->second.size() == length) {
            for (size_t k = 0; k < length; k++, i++)
                if (f(i, true, it->second[k], nv)) it->second[k] = nv;
        } else if (it != frame.deform.end()) {
            for (size_t k = 0; k < length; k++, i++) f(i, false, 0.0, nv);
        } else {
            for (size_t k = 0; k < length; k++, i++) f(i, true, 0.0, nv);
        }
    }
    for (size_t k = 0; k < layout.ik; k++, i += 2) {
        if (k < frame.ik.size()) {
            if (f(i, true, frame.ik[k].mix, nv)) frame.ik[k].mix = nv;
            if (f(i + 1, true, frame.ik[k].softness, nv)) frame.ik[k].softness = nv;
        } else {
            f(i, false, 0.0, nv);
            f(i + 1, false, 0.0, nv);
        }
    }
    for (size_t k = 0; k < layout.constraints; k++) {
        if (k >= frame.constraint_state.size()) continue;
        ConstraintState& s = frame.constraint_state[k];
        size_t n = state_count(s);
        for (size_t j = 0; j < n; j++)
            if (f(i + j, true, state_get(s, j), nv)) state_set(s, j, nv);
        i += n;
    }
}

struct Counter {
    size_t* count;
    bool operator()(size_t, bool, double, double&) const {
        (*count)++;
        return false;
    }
};

struct Flattener {
    std::vector<double>* out;
    bool operator()(size_t i, bool has, double v, double&) const {
        (*out)[i] = has ? v : std::numeric_limits<double>::quiet_NaN();
        return false;
    }
};

typedef std::map<std::pair<size_t, NameId>, std::vector<double> > DeformMap;

Inertia::Layout layout_of(const PoseFrame& target, const PoseFrame* prev) {
    Inertia::Layout layout;
    layout.bones = target.local.size();
    layout.slots = target.color.size();
    layout.ik = target.ik.size();
    layout.constraints = target.constraint_state.size();
    for (size_t i = 0; i < layout.slots; i++) layout.dark.push_back(target.dark[i].has && (!prev || (i < prev->dark.size() && prev->dark[i].has)));
    for (DeformMap::const_iterator it = target.deform.begin(); it != target.deform.end(); ++it) layout.deform.push_back(std::make_pair(it->first, it->second.size()));
    if (prev) {
        for (DeformMap::const_iterator it = prev->deform.begin(); it != prev->deform.end(); ++it)
            if (!target.deform.count(it->first)) layout.deform.push_back(std::make_pair(it->first, it->second.size()));
    }
    size_t count = 0;
    PoseFrame probe = target;
    Counter c = {&count};
    walk(probe, layout, false, c);
    layout.count = count;
    return layout;
}

std::vector<double> flatten(const PoseFrame& frame, const Inertia::Layout& layout) {
    std::vector<double> out(layout.count, 0.0);
    PoseFrame copy = frame;
    Flattener f = {&out};
    walk(copy, layout, false, f);
    return out;
}

}  // namespace

Inertia Inertia::begin(const PoseFrame& target, const PoseFrame* prev, const PoseFrame* prev2, double dt, double t1) {
    Inertia out;
    out.layout_ = layout_of(target, prev);
    const Layout& layout = out.layout_;
    std::vector<double> t = flatten(target, layout);
    std::vector<double> p, q;
    if (prev) p = flatten(*prev, layout);
    bool has_q = dt > 0 && prev2;
    if (has_q) q = flatten(*prev2, layout);
    std::array<double, 8> zero = {{0, 0, 0, 0, 0, 0, 0, 0}};
    out.coef_.assign(layout.count, zero);
    for (size_t i = 0; i < layout.count; i++) {
        bool angle = i < layout.bones * 7 && i % 7 == 2;
        double x0 = prev ? gap(p[i] - t[i], angle) : 0.0;
        double v0 = prev && has_q ? gap(p[i] - q[i], angle) / dt : 0.0;
        if (!std::isfinite(x0)) x0 = 0;
        if (!std::isfinite(v0)) v0 = 0;
        double sign = 1.0;
        if (x0 < 0) {
            x0 = -x0;
            v0 = -v0;
            sign = -1.0;
        }
        if (v0 > 0) v0 = 0;
        double tt = t1;
        if (v0 < 0) tt = std::fmin(tt, -5.0 * x0 / v0);
        std::array<double, 8>& c = out.coef_[i];
        if (!(tt > 0) || (x0 == 0 && v0 == 0)) {
            c[6] = 0;
            continue;
        }
        double a0 = (-8.0 * v0 * tt - 20.0 * x0) / (tt * tt);
        c[0] = x0;
        c[1] = v0;
        c[2] = a0;
        c[3] = -(a0 * tt * tt + 6.0 * v0 * tt + 12.0 * x0) / (2.0 * std::pow(tt, 5));
        c[4] = (3.0 * a0 * tt * tt + 16.0 * v0 * tt + 30.0 * x0) / (2.0 * std::pow(tt, 4));
        c[5] = -(3.0 * a0 * tt * tt + 12.0 * v0 * tt + 20.0 * x0) / (2.0 * std::pow(tt, 3));
        c[6] = tt;
        c[7] = sign;
    }
    return out;
}

double Inertia::offset(size_t i, double t) const {
    const std::array<double, 8>& c = coef_[i];
    if (!(t < c[6])) return 0.0;
    double x = c[3] * std::pow(t, 5) + c[4] * std::pow(t, 4) + c[5] * std::pow(t, 3) + (c[2] / 2.0) * t * t + c[1] * t + c[0];
    return c[7] * x;
}

void Inertia::apply(PoseFrame& frame, double t) const {
    const Inertia* self = this;
    walk(frame, layout_, true, [self, t](size_t i, bool has, double v, double& out) {
        if (!has) return false;
        out = v + self->offset(i, t);
        return true;
    });
}

// ---- compiling ----------------------------------------------------------------------------------

namespace {

bool fail(std::string& err, const std::string& what) {
    err = "state machine: " + what;
    return false;
}

bool as_num(const Json& j, double& out) {
    if (!j.is_num()) return false;
    out = j.n;
    return true;
}

double num_or(const Json& j, double def) { return j.is_num() ? j.n : def; }

const std::string* as_str(const Json& j) { return j.is_str() ? &j.s : 0; }

bool str_is(const Json& j, const char* v) { return j.is_str() && j.s == v; }

bool bool_or(const Json& j, bool def) { return j.type == Json::JBool ? j.b : def; }

bool json_truthy(const Json& v) {
    switch (v.type) {
        case Json::JNull: return false;
        case Json::JBool: return v.b;
        case Json::JNum: return v.n != 0 && !std::isnan(v.n);
        case Json::JStr: return !v.s.empty();
        default: return true;
    }
}

const std::vector<Json>& array_of(const Json& j) {
    static const std::vector<Json> empty;
    return j.is_array() ? j.arr : empty;
}

const std::vector<std::pair<std::string, Json> >& entries_of(const Json& j) {
    static const std::vector<std::pair<std::string, Json> > empty;
    return j.is_object() ? j.obj : empty;
}

int position_of(const std::vector<std::string>& list, const std::string& v) {
    for (size_t i = 0; i < list.size(); i++)
        if (list[i] == v) return (int)i;
    return -1;
}

int op_code(const Json& op) {
    const std::string* s = as_str(op);
    if (!s) return 5;
    if (*s == "==") return 0;
    if (*s == "!=") return 1;
    if (*s == "<") return 2;
    if (*s == "<=") return 3;
    if (*s == ">") return 4;
    return 5;
}

std::vector<double> input_value_json(const InputData& input, const Json& v) {
    std::vector<double> out;
    switch (input.kind) {
        case InputBool: out.push_back(json_truthy(v) ? 1.0 : 0.0); break;
        case InputNumber: out.push_back(clampd(num_or(v, 0.0), input.min, input.max)); break;
        case InputEnum: out.push_back(v.is_str() ? (double)position_of(input.values, v.s) : -1.0); break;
        case InputVector2: {
            const std::vector<Json>& a = array_of(v);
            out.push_back(a.size() > 0 ? num_or(a[0], 0.0) : 0.0);
            out.push_back(a.size() > 1 ? num_or(a[1], 0.0) : 0.0);
            break;
        }
        case InputTrigger: out.push_back(1.0); break;
    }
    return out;
}

struct Compiler {
    const SkeletonData& sk;
    std::string& err;
    std::vector<InputData> inputs;

    Compiler(const SkeletonData& s, std::string& e) : sk(s), err(e) {}

    bool animation_of(const Json& n, size_t& out) {
        std::string name = n.is_str() ? n.s : std::string();
        int a = sk.find_animation(name);
        if (a < 0) return fail(err, "unknown animation '" + name + "'");
        out = (size_t)a;
        return true;
    }

    /// NONE when `n` is not a string; an error when no input has that name.
    bool input_of(const Json& n, int& out) {
        out = NONE;
        if (!n.is_str()) return true;
        for (size_t i = 0; i < inputs.size(); i++) {
            if (inputs[i].name == n.s) {
                out = (int)i;
                return true;
            }
        }
        return fail(err, "unknown input '" + n.s + "'");
    }

    bool actions(const Json& list, const char* on, std::vector<MachineAction>& out) {
        const std::vector<Json>& items = array_of(list);
        for (size_t k = 0; k < items.size(); k++) {
            const Json& a = items[k];
            if (on && !str_is(a.get("on"), on)) continue;
            MachineAction act;
            act.input = 0;
            const Json& type = a.get("type");
            if (str_is(type, "event")) {
                act.kind = MachineAction::Emit;
                act.name = a.str_or("name", std::string());
                double v;
                if (as_num(a.get("int"), v)) act.int_value = Opt<int64_t>((int64_t)v);
                if (as_num(a.get("float"), v)) act.float_value = Opt<double>(v);
                if (a.get("string").is_str()) act.string = Opt<std::string>(a.get("string").s);
            } else if (str_is(type, "fire")) {
                act.kind = MachineAction::Fire;
                int i;
                if (!input_of(a.get("input"), i)) return false;
                act.input = i < 0 ? 0 : (size_t)i;
            } else {
                act.kind = MachineAction::SetInput;
                int i;
                if (!input_of(a.get("input"), i)) return false;
                if (i < 0) return fail(err, "an action has no input");
                act.input = (size_t)i;
                act.value = input_value_json(inputs[(size_t)i], a.get("value"));
            }
            out.push_back(act);
        }
        return true;
    }

    bool compile(const Json& m, MachineData& out) {
        out.name = m.str_or("name", std::string());
        size_t slots = 0;
        const std::vector<Json>& defs = array_of(m.get("inputs"));
        for (size_t k = 0; k < defs.size(); k++) {
            const Json& def = defs[k];
            InputData input;
            input.name = def.str_or("name", std::string());
            const Json& type = def.get("type");
            if (str_is(type, "bool")) input.kind = InputBool;
            else if (str_is(type, "number")) input.kind = InputNumber;
            else if (str_is(type, "trigger")) input.kind = InputTrigger;
            else if (str_is(type, "enum")) input.kind = InputEnum;
            else if (str_is(type, "vector2")) input.kind = InputVector2;
            else return fail(err, "input '" + input.name + "' has an unknown type");
            input.slot = slots;
            input.min = -INF;
            input.max = INF;
            input.def.assign(1, 0.0);
            input.buffer = 0.0;
            switch (input.kind) {
                case InputNumber:
                    input.min = num_or(def.get("min"), -INF);
                    input.max = num_or(def.get("max"), INF);
                    input.def[0] = clampd(num_or(def.get("default"), 0.0), input.min, input.max);
                    break;
                case InputBool: input.def[0] = bool_or(def.get("default"), false) ? 1.0 : 0.0; break;
                case InputEnum: {
                    const std::vector<Json>& values = array_of(def.get("values"));
                    for (size_t v = 0; v < values.size(); v++) input.values.push_back(values[v].is_str() ? values[v].s : std::string());
                    const std::string* d = as_str(def.get("default"));
                    input.def[0] = d ? (double)position_of(input.values, *d) : 0.0;
                    break;
                }
                case InputVector2: {
                    const std::vector<Json>& d = array_of(def.get("default"));
                    input.def.assign(2, 0.0);
                    if (d.size() == 2) {
                        input.def[0] = num_or(d[0], 0.0);
                        input.def[1] = num_or(d[1], 0.0);
                    }
                    break;
                }
                case InputTrigger: input.buffer = num_or(def.get("buffer"), 0.0); break;
            }
            slots += input.kind == InputVector2 ? 2 : 1;
            inputs.push_back(input);
        }

        const std::vector<Json>& layers_json = array_of(m.get("layers"));
        for (size_t li = 0; li < layers_json.size(); li++) {
            const Json& l = layers_json[li];
            LayerData layer;
            if (!compile_layer(l, layer)) return false;
            out.layers.push_back(layer);
        }
        out.inputs = inputs;
        out.slots = slots;
        return true;
    }

    bool compile_layer(const Json& l, LayerData& layer) {
        const std::vector<Json>& groups_json = array_of(l.get("groups"));
        const std::vector<Json>& states_json = array_of(l.get("states"));
        struct Find {
            static int in(const std::vector<Json>& list, const std::string& n) {
                for (size_t i = 0; i < list.size(); i++)
                    if (str_is(list[i].get("name"), n.c_str())) return (int)i;
                return -1;
            }
        };
        // A state, or a group's entry state followed down to a state.
        struct Leaf {
            const std::vector<Json>& groups;
            const std::vector<Json>& states;
            bool operator()(std::string n, size_t& out, std::string& e) const {
                for (size_t k = 0; k <= groups.size(); k++) {
                    int s = Find::in(states, n);
                    if (s >= 0) {
                        out = (size_t)s;
                        return true;
                    }
                    int g = Find::in(groups, n);
                    if (g < 0) break;
                    n = groups[(size_t)g].str_or("entry", std::string());
                }
                return fail(e, "unknown state '" + n + "'");
            }
        };
        Leaf leaf = {groups_json, states_json};
        for (size_t gi = 0; gi < groups_json.size(); gi++) {
            const Json& g = groups_json[gi];
            GroupData group;
            group.name = g.str_or("name", std::string());
            group.parent = NONE;
            if (const std::string* p = as_str(g.get("parent"))) {
                group.parent = Find::in(groups_json, *p);
                if (group.parent < 0) return fail(err, "unknown group '" + *p + "'");
            }
            if (!leaf(group.name, group.entry, err)) return false;
            layer.groups.push_back(group);
        }
        for (size_t index = 0; index < states_json.size(); index++) {
            const Json& s = states_json[index];
            StateData st;
            const Json& type = s.get("type");
            if (str_is(type, "animation")) st.kind = StateAnimation;
            else if (str_is(type, "blend1d")) st.kind = StateBlend1d;
            else if (str_is(type, "blend2d")) st.kind = StateBlend2d;
            else if (str_is(type, "direct")) st.kind = StateDirect;
            else if (str_is(type, "empty")) st.kind = StateEmpty;
            else return fail(err, "state has an unknown type");
            st.group = NONE;
            if (const std::string* g = as_str(s.get("group"))) {
                st.group = Find::in(groups_json, *g);
                if (st.group < 0) return fail(err, "unknown group '" + *g + "'");
            }
            const Json& sync = s.get("sync");
            if (str_is(sync, "normalized")) st.sync = SyncNormalized;
            else if (str_is(sync, "markers")) st.sync = SyncMarkers;
            else if (str_is(sync, "none")) st.sync = SyncNone;
            else st.sync = st.kind == StateDirect ? SyncNone : SyncNormalized;
            st.name = s.str_or("name", std::string());
            st.index = index;
            st.speed = num_or(s.get("speed"), 1.0);
            if (!input_of(s.get("speedInput"), st.speed_input)) return false;
            st.looping = bool_or(s.get("loop"), true);
            st.animation = NONE;
            st.input = NONE;
            st.directional = str_is(s.get("mode"), "directional");
            if (!actions(s.get("actions"), "enter", st.enter)) return false;
            if (!actions(s.get("actions"), "exit", st.exit)) return false;
            const std::vector<Json>& points = array_of(s.get("points"));
            switch (st.kind) {
                case StateAnimation: {
                    size_t a;
                    if (!animation_of(s.get("animation"), a)) return false;
                    st.animation = (int)a;
                    break;
                }
                case StateBlend1d:
                case StateBlend2d:
                case StateDirect: {
                    if (st.kind != StateDirect && !input_of(s.get("input"), st.input)) return false;
                    for (size_t k = 0; k < points.size(); k++) {
                        const Json& p = points[k];
                        PointData pd;
                        pd.at = 0;
                        pd.at2[0] = pd.at2[1] = 0;
                        pd.input = 0;
                        if (st.kind == StateDirect) {
                            int i;
                            if (!input_of(p.get("input"), i)) return false;
                            if (i < 0) return fail(err, "a direct blend point has no input");
                            pd.input = (size_t)i;
                        }
                        if (!animation_of(p.get("animation"), pd.animation)) return false;
                        if (st.kind == StateBlend1d) pd.at = num_or(p.get("at"), 0.0);
                        if (st.kind == StateBlend2d) {
                            const std::vector<Json>& at = array_of(p.get("at"));
                            pd.at2[0] = at.size() > 0 ? num_or(at[0], 0.0) : 0.0;
                            pd.at2[1] = at.size() > 1 ? num_or(at[1], 0.0) : 0.0;
                        }
                        st.points.push_back(pd);
                    }
                    if (st.kind == StateBlend1d) {
                        // Sorted by position; equal positions keep file order (the sort is stable).
                        std::stable_sort(st.points.begin(), st.points.end(), [](const PointData& a, const PointData& b) { return a.at < b.at; });
                    }
                    if (st.kind == StateBlend2d) {
                        for (size_t k = 0; k < st.points.size(); k++) st.at.push_back(st.points[k].at2);
                        if (st.directional) st.directions = blend_directions(st.at);
                        else st.triangulation = blend_triangulate(st.at);
                    }
                    break;
                }
                case StateEmpty: break;
            }
            if ((st.kind == StateBlend1d || st.kind == StateBlend2d) && (st.input < 0 || st.points.empty()))
                return fail(err, "blend state '" + st.name + "' needs an input and points");
            layer.states.push_back(st);
        }
        for (size_t k = 0; k < layer.states.size(); k++) {
            StateData& st = layer.states[k];
            int g = st.group;
            while (g >= 0) {
                st.groups.insert(st.groups.begin(), (size_t)g);
                g = layer.groups[(size_t)g].parent;
            }
        }
        const std::vector<Json>& trs = array_of(l.get("transitions"));
        for (size_t i = 0; i < trs.size(); i++) {
            const Json& t = trs[i];
            TransitionData tr;
            tr.index = (long)i;
            std::string from_name = t.str_or("from", std::string());
            int g = Find::in(groups_json, from_name), s = Find::in(states_json, from_name);
            if (from_name == "any") {
                layer.any.push_back(i);
                tr.from = -1;
            } else if (g >= 0) {
                layer.groups[(size_t)g].transitions.push_back(i);
                tr.from = g;
                tr.from_group = true;
            } else if (s >= 0) {
                layer.states[(size_t)s].transitions.push_back(i);
                tr.from = s;
            } else {
                return fail(err, "unknown state '" + from_name + "'");
            }
            const std::vector<Json>& conds = array_of(t.get("conditions"));
            for (size_t k = 0; k < conds.size(); k++) {
                const Json& c = conds[k];
                int ii;
                if (!input_of(c.get("input"), ii)) return false;
                if (ii < 0) return fail(err, "a condition has no input");
                const InputData& input = inputs[(size_t)ii];
                MachineCondition cond;
                cond.component = 0;
                cond.slot = input.slot;
                cond.op = op_code(c.get("op"));
                switch (input.kind) {
                    case InputBool:
                        cond.op = 0;
                        cond.value = bool_or(c.get("value"), true) || c.get("value").type != Json::JBool ? 1.0 : 0.0;
                        break;
                    case InputTrigger:
                        cond.op = 0;
                        cond.value = 1.0;
                        break;
                    case InputNumber: cond.value = num_or(c.get("value"), 0.0); break;
                    case InputEnum: cond.value = c.get("value").is_str() ? (double)position_of(input.values, c.get("value").s) : -1.0; break;
                    case InputVector2:
                        cond.component = str_is(c.get("component"), "y") ? 1 : (str_is(c.get("component"), "length") ? 2 : 0);
                        cond.value = num_or(c.get("value"), 0.0);
                        break;
                }
                tr.conditions.push_back(cond);
            }
            const Json& curve = t.get("curve");
            if (curve.is_array() && curve.arr.size() == 4) {
                tr.curve.type = Curve::Bezier;
                tr.curve.bezier[0] = num_or(curve.arr[0], 0.0);
                tr.curve.bezier[1] = num_or(curve.arr[1], 0.0);
                tr.curve.bezier[2] = num_or(curve.arr[2], 1.0);
                tr.curve.bezier[3] = num_or(curve.arr[3], 1.0);
            }
            if (!leaf(t.str_or("to", std::string()), tr.to, err)) return false;
            double e;
            if (as_num(t.get("exitTime"), e)) tr.exit_time = Opt<double>(e);
            const std::vector<Json>& window = array_of(t.get("window"));
            tr.has_window = window.size() == 2;
            tr.window[0] = tr.has_window ? num_or(window[0], 0.0) : 0.0;
            tr.window[1] = tr.has_window ? num_or(window[1], 1.0) : 1.0;
            tr.weight = num_or(t.get("weight"), 0.0);
            tr.repeat = bool_or(t.get("repeat"), true);
            tr.duration = num_or(t.get("duration"), 0.0);
            tr.normalized_duration = str_is(t.get("durationUnit"), "normalized");
            tr.offset = num_or(t.get("offset"), 0.0);
            tr.smooth = str_is(curve, "smooth");
            tr.inertialize = str_is(t.get("mode"), "inertialize");
            tr.sync_markers = bool_or(t.get("syncMarkers"), false);
            const Json& in = t.get("interrupt");
            tr.interrupt = str_is(in, "source") ? InterruptSource
                         : str_is(in, "target") ? InterruptTarget
                         : str_is(in, "sourceThenTarget") ? InterruptSourceThenTarget
                         : str_is(in, "targetThenSource") ? InterruptTargetThenSource
                                                           : InterruptNone;
            tr.ordered = bool_or(t.get("orderedInterruption"), true);
            tr.self = bool_or(t.get("self"), false);
            if (!actions(t.get("actions"), 0, tr.actions)) return false;
            layer.transitions.push_back(tr);
        }
        const Json& mj = l.get("mask");
        layer.has_mask = mj.is_object();
        if (layer.has_mask) {
            double d = num_or(mj.get("default"), 1.0);
            layer.mask.def = d;
            layer.mask.bones.assign(sk.bones.size(), d);
            layer.mask.slots.assign(sk.slots.size(), d);
            const std::vector<std::pair<std::string, Json> >& bones = entries_of(mj.get("bones"));
            for (size_t k = 0; k < bones.size(); k++) {
                int b = sk.find_bone(bones[k].first);
                if (b >= 0) layer.mask.bones[(size_t)b] = num_or(bones[k].second, d);
            }
            const std::vector<std::pair<std::string, Json> >& slots = entries_of(mj.get("slots"));
            for (size_t k = 0; k < slots.size(); k++) {
                int s = sk.find_slot(slots[k].first);
                if (s >= 0) layer.mask.slots[(size_t)s] = num_or(slots[k].second, d);
            }
            const std::vector<std::pair<std::string, Json> >& cs = entries_of(mj.get("constraints"));
            for (size_t k = 0; k < cs.size(); k++) layer.mask.constraints.push_back(std::make_pair(cs[k].first, num_or(cs[k].second, d)));
        }
        if (layer.states.empty()) return fail(err, "a layer has no states");
        layer.name = l.str_or("name", std::string());
        layer.additive = str_is(l.get("mode"), "additive");
        layer.weight = num_or(l.get("weight"), 1.0);
        if (!input_of(l.get("weightInput"), layer.weight_input)) return false;
        return leaf(l.str_or("entry", std::string()), layer.entry, err);
    }
};

}  // namespace

std::vector<std::string> machine_names(const SkeletonData& sk) {
    std::vector<std::string> out;
    if (!sk.state_machines.has) return out;
    const std::vector<Json>& list = array_of(sk.state_machines.value.get("machines"));
    for (size_t i = 0; i < list.size(); i++)
        if (list[i].get("name").is_str()) out.push_back(list[i].get("name").s);
    return out;
}

bool compile_machine(const SkeletonData& sk, const std::string& name, MachineData& out, std::string& err) {
    if (!sk.state_machines.has) return fail(err, "the skeleton has no state machines");
    const Json& sm = sk.state_machines.value;
    double version = num_or(sm.get("version"), 1.0);
    if (version > MACHINE_VERSION) {
        char buf[160];
        snprintf(buf, sizeof buf, "the state machines use format version %g; this runtime reads up to %g", version, MACHINE_VERSION);
        return fail(err, buf);
    }
    const std::vector<Json>& list = array_of(sm.get("machines"));
    const Json* m = 0;
    if (name.empty()) {
        if (!list.empty()) m = &list[0];
    } else {
        for (size_t i = 0; i < list.size() && !m; i++)
            if (str_is(list[i].get("name"), name.c_str())) m = &list[i];
    }
    if (!m) return fail(err, "no state machine named '" + name + "'");
    Compiler c(sk, err);
    out = MachineData();
    return c.compile(*m, out);
}

// ---- playback -----------------------------------------------------------------------------------

namespace {

bool condition_holds(const MachineCondition& c, const std::vector<double>& v) {
    double x = c.component == 2 ? std::hypot(v[c.slot], v[c.slot + 1]) : (c.component == 1 ? v[c.slot + 1] : v[c.slot]);
    switch (c.op) {
        case 0: return x == c.value;
        case 1: return x != c.value;
        case 2: return x < c.value;
        case 3: return x <= c.value;
        case 4: return x > c.value;
        default: return x >= c.value;
    }
}

double transition_curve(const TransitionData& tr, double t) {
    t = clampd(t, 0.0, 1.0);
    if (tr.smooth) return t * t * (3.0 - 2.0 * t);
    return tr.curve.type == Curve::Bezier ? tr.curve.ease(t, 0) : t;
}

int resolve(const LayerData& d, const std::string& name) {
    for (size_t i = 0; i < d.states.size(); i++)
        if (d.states[i].name == name) return (int)i;
    for (size_t i = 0; i < d.groups.size(); i++)
        if (d.groups[i].name == name) return (int)d.groups[i].entry;
    return NONE;
}

double sample_time(double d, double time, bool looping) {
    if (looping && d > 0) return std::fmod(std::fmod(time, d) + d, d);
    return time < 0 ? 0.0 : (time > d ? d : time);
}

int heaviest(const std::vector<double>& w) {
    int best = NONE;
    for (size_t i = 0; i < w.size(); i++)
        if (w[i] > 0 && (best < 0 || w[i] > w[(size_t)best])) best = (int)i;
    return best;
}

}  // namespace

void blend1d_weights(const std::vector<PointData>& points, double x, std::vector<double>& out) {
    std::fill(out.begin(), out.end(), 0.0);
    size_t n = points.size();
    if (x <= points[0].at) {
        out[0] = 1.0;
        return;
    }
    if (x >= points[n - 1].at) {
        out[n - 1] = 1.0;
        return;
    }
    for (size_t i = 0; i + 1 < n; i++) {
        double a = points[i].at, b = points[i + 1].at;
        if (x == a) {
            out[i] = 1.0;
            return;
        }
        if (x < b) {
            double t = (x - a) / (b - a);
            out[i] = 1.0 - t;
            out[i + 1] = t;
            return;
        }
    }
    out[n - 1] = 1.0;
}

namespace {

template <class Track>
bool exit_time_met(const TransitionData& tr, const Track& track, const LayerData& d) {
    if (!tr.exit_time.has) return true;
    double e = tr.exit_time.value;
    if (d.states[track.state].looping && e < 1.0) return std::floor(track.n0 - e) < std::floor(track.n1 - e);
    return track.n1 >= e;
}

/// Whether some of what `track` played in the last update is inside the transition's window.
template <class Track>
bool window_open(const TransitionData& tr, const Track& track, const LayerData& d) {
    if (!tr.has_window) return true;
    double lo = std::min(track.n0, track.n1), hi = std::max(track.n0, track.n1), end = tr.window[1];
    if (d.states[track.state].looping) {
        end += std::floor(hi - tr.window[0]);
    } else {
        lo = clampd(lo, 0.0, 1.0);
        hi = clampd(hi, 0.0, 1.0);
        if (hi < tr.window[0]) return false;
    }
    return end > lo || end >= hi;
}

}  // namespace

/// The seed the next machine gets.
static std::atomic<uint32_t> next_seed(1);

bool StateMachine::init(const SkeletonData& sk, const std::string& name, std::string& err) {
    std::shared_ptr<MachineData> d(new MachineData());
    if (!compile_machine(sk, name, *d, err)) return false;
    init(sk, d);
    return true;
}

void StateMachine::init(const SkeletonData& sk, std::shared_ptr<const MachineData> d) {
    data = d;
    markers_.clear();
    durations_.clear();
    for (size_t a = 0; a < sk.animations.size(); a++) {
        std::vector<Marker> list = sk.animations[a].markers;
        std::stable_sort(list.begin(), list.end(), [](const Marker& x, const Marker& y) { return x.time < y.time; });
        markers_.push_back(list);
        durations_.push_back(sk.animations[a].duration);
    }
    inertial_ = false;
    for (size_t l = 0; l < data->layers.size(); l++)
        for (size_t t = 0; t < data->layers[l].transitions.size(); t++)
            if (data->layers[l].transitions[t].inertialize) inertial_ = true;
    values_.assign(data->slots, 0.0);
    trigger_stamp_.assign(data->slots, -1.0);
    trigger_left_.assign(data->slots, 0.0);
    trigger_used_.assign(data->slots, 0);
    seed_ = next_seed++;
    updates_ = 0;
    physics_delta = 0;
    mix_ = PoseMix();
    events_.clear();
    reset();
}

void StateMachine::reset() {
    if (!data) return;
    for (size_t i = 0; i < data->inputs.size(); i++) {
        const InputData& input = data->inputs[i];
        for (size_t k = 0; k < input.def.size(); k++) values_[input.slot + k] = input.def[k];
    }
    std::fill(trigger_stamp_.begin(), trigger_stamp_.end(), -1.0);
    std::fill(trigger_left_.begin(), trigger_left_.end(), 0.0);
    std::fill(trigger_used_.begin(), trigger_used_.end(), 0);
    random_ = seed_;
    picked_.clear();
    for (size_t l = 0; l < data->layers.size(); l++) picked_.push_back(std::vector<char>(data->layers[l].transitions.size(), 0));
    layers_.clear();
    layers_.resize(data->layers.size());
    started_ = false;
}

void StateMachine::set_seed(uint32_t seed) { seed_ = random_ = seed; }

/// The next random number, 0 up to 1 (mulberry32, as every runtime).
double StateMachine::next_random() {
    random_ += 0x6d2b79f5u;
    uint32_t x = random_;
    x = (x ^ (x >> 15)) * (x | 1u);
    x ^= x + (x ^ (x >> 7)) * (x | 61u);
    return (double)(x ^ (x >> 14)) / 4294967296.0;
}

std::vector<MachineEvent> StateMachine::drain_events() {
    std::vector<MachineEvent> out;
    out.swap(events_);
    return out;
}

int StateMachine::input_index(const std::string& name) const {
    for (size_t i = 0; i < data->inputs.size(); i++)
        if (data->inputs[i].name == name) return (int)i;
    return NONE;
}

bool StateMachine::set(const std::string& name, const MachineValue& value) {
    int i = data ? input_index(name) : NONE;
    if (i < 0) return false;
    const InputData& input = data->inputs[(size_t)i];
    std::vector<double> v;
    if (input.kind == InputBool && value.kind == MachineValue::Bool) {
        v.push_back(value.b ? 1.0 : 0.0);
    } else if (input.kind == InputNumber && value.kind == MachineValue::Number && std::isfinite(value.n)) {
        v.push_back(clampd(value.n, input.min, input.max));
    } else if (input.kind == InputTrigger && value.kind == MachineValue::Bool && value.b) {
        return fire(name);
    } else if (input.kind == InputEnum && value.kind == MachineValue::Enum) {
        int k = position_of(input.values, value.s);
        if (k < 0) return false;
        v.push_back((double)k);
    } else if (input.kind == InputVector2 && value.kind == MachineValue::Vector && std::isfinite(value.v[0]) && std::isfinite(value.v[1])) {
        v.push_back(value.v[0]);
        v.push_back(value.v[1]);
    } else {
        return false;
    }
    for (size_t k = 0; k < v.size(); k++) values_[input.slot + k] = v[k];
    return true;
}

bool StateMachine::get(const std::string& name, MachineValue& out) const {
    int i = data ? input_index(name) : NONE;
    if (i < 0) return false;
    const InputData& input = data->inputs[(size_t)i];
    double v = values_[input.slot];
    switch (input.kind) {
        case InputBool:
        case InputTrigger: out = MachineValue::boolean(v != 0); break;
        case InputEnum: out = MachineValue::enumeration(v >= 0 && (size_t)v < input.values.size() ? input.values[(size_t)v] : std::string()); break;
        case InputVector2: out = MachineValue::vector(v, values_[input.slot + 1]); break;
        case InputNumber: out = MachineValue::number(v); break;
    }
    return true;
}

bool StateMachine::fire(const std::string& name) {
    int i = data ? input_index(name) : NONE;
    if (i < 0) return false;
    if (data->inputs[(size_t)i].kind != InputTrigger) return false;
    set_trigger((size_t)i, updates_);
    return true;
}

/// Sets a trigger, for update `stamp` and as long after it as its buffer lasts.
void StateMachine::set_trigger(size_t i, double stamp) {
    const InputData& input = data->inputs[i];
    values_[input.slot] = 1.0;
    trigger_stamp_[input.slot] = stamp;
    trigger_left_[input.slot] = input.buffer;
    trigger_used_[input.slot] = 0;
}

int StateMachine::layer_index(const std::string& name) const {
    if (!data) return NONE;
    for (size_t i = 0; i < data->layers.size(); i++)
        if (data->layers[i].name == name) return (int)i;
    return NONE;
}

const std::string* StateMachine::current_state(size_t layer) const {
    if (!data || layer >= data->layers.size()) return 0;
    const LayerData& d = data->layers[layer];
    const Layer& l = layers_[layer];
    return &d.states[l.current ? l.current->state : d.entry].name;
}

bool StateMachine::transition_of(size_t layer, std::string& from, std::string& to, double& progress) const {
    if (!data || layer >= data->layers.size()) return false;
    const LayerData& d = data->layers[layer];
    const Layer& l = layers_[layer];
    if (!l.transition || !l.current) return false;
    from = d.states[l.transition->source_state].name;
    to = d.states[l.current->state].name;
    progress = std::fmin(l.transition->elapsed / l.transition->duration, 1.0);
    return true;
}

double StateMachine::layer_weight(size_t layer) const {
    const LayerData& d = data->layers[layer];
    if (d.weight_input < 0) return d.weight;
    return d.weight * clampd(values_[data->inputs[(size_t)d.weight_input].slot], 0.0, 1.0);
}

void StateMachine::notify_state(MachineEvent::Kind kind, size_t layer, size_t state) {
    MachineEvent e;
    e.kind = kind;
    e.layer = layer;
    e.state = state;
    e.from = e.to = 0;
    events_.push_back(e);
}

void StateMachine::notify_transition(MachineEvent::Kind kind, size_t layer, size_t from, size_t to) {
    MachineEvent e;
    e.kind = kind;
    e.layer = layer;
    e.state = 0;
    e.from = from;
    e.to = to;
    events_.push_back(e);
}

void StateMachine::notify_event(size_t layer, size_t state, const Event& ev) {
    MachineEvent e;
    e.kind = MachineEvent::Keyed;
    e.layer = layer;
    e.state = state;
    e.from = e.to = 0;
    e.event = ev;
    events_.push_back(e);
}

void StateMachine::update(const SkeletonData& sk, double dt) {
    if (!data) return;
    std::shared_ptr<const MachineData> d = data;
    physics_delta += dt;
    if (!started_) {
        started_ = true;
        for (size_t li = 0; li < layers_.size(); li++) enter(sk, li, d->layers[li].entry, 0.0);
    }
    for (size_t li = 0; li < layers_.size(); li++) {
        Layer& l = layers_[li];
        // 1. Advance.
        advance(li, *l.current, dt);
        if (l.transition) {
            l.transition->elapsed += dt;
            if (!l.transition->frozen) advance(li, l.transition->source, dt);
        }
        // 2. Events: the source's, then the target's.
        if (layer_weight(li) > 0) {
            if (l.transition && !l.transition->frozen) fire_events(sk, li, l.transition->source);
            fire_events(sk, li, *l.current);
        } else {
            if (l.transition) l.transition->source.fresh = false;
            l.current->fresh = false;
        }
        // 3. Finish.
        if (l.transition && l.transition->elapsed >= l.transition->duration) {
            size_t source = l.transition->source_state;
            l.transition.reset();
            notify_transition(MachineEvent::TransitionEnd, li, source, l.current->state);
            exit(sk, li, source);
        }
        // 4. Choose (or take the next step of a travel).
        if (!l.travel.empty()) {
            TransitionData step = d->layers[li].transitions[l.travel[0]];
            if (!l.transition && exit_time_met(step, *l.current, d->layers[li])) {
                l.travel.erase(l.travel.begin());
                take(sk, li, step);
            }
        } else {
            int next = choose(li);
            if (next >= 0) {
                TransitionData tr = d->layers[li].transitions[(size_t)next];
                // The triggers it waited for are spent (before its actions, which may fire them again).
                for (size_t c = 0; c < tr.conditions.size(); c++) trigger_used_[tr.conditions[c].slot] = 1;
                take(sk, li, tr);
            }
        }
    }
    // Triggers set before this update reset now, unless their buffer keeps them waiting.
    for (size_t i = 0; i < d->inputs.size(); i++) {
        const InputData& input = d->inputs[i];
        if (input.kind != InputTrigger) continue;
        double stamp = trigger_stamp_[input.slot];
        if (stamp >= 0 && stamp <= updates_) {
            trigger_left_[input.slot] -= dt;
            if (trigger_left_[input.slot] > 0 && !trigger_used_[input.slot]) continue;
            values_[input.slot] = 0.0;
            trigger_stamp_[input.slot] = -1.0;
        }
    }
    updates_ += 1.0;
}

StateMachine::Track StateMachine::new_track(size_t layer, size_t state) const {
    Track t;
    t.state = state;
    t.time = t.last_time = t.phase = t.last_phase = t.n0 = t.n1 = 0;
    t.weights.assign(data->layers[layer].states[state].points.size(), 0.0);
    t.fresh = true;
    return t;
}

void StateMachine::enter(const SkeletonData& sk, size_t layer, size_t state, double offset) {
    std::unique_ptr<Track> track(new Track(new_track(layer, state)));
    weigh(layer, *track);
    seek(layer, *track, offset);
    layers_[layer].current = std::move(track);
    notify_state(MachineEvent::StateEnter, layer, state);
    std::shared_ptr<const MachineData> d = data;
    run_actions(sk, d->layers[layer].states[state].enter, layer, state);
}

void StateMachine::exit(const SkeletonData& sk, size_t layer, size_t state) {
    std::shared_ptr<const MachineData> d = data;
    notify_state(MachineEvent::StateExit, layer, state);
    run_actions(sk, d->layers[layer].states[state].exit, layer, state);
}

static bool same_from(const TransitionData& a, const TransitionData& b) { return a.from == b.from && a.from_group == b.from_group; }

bool StateMachine::able(size_t li, const TransitionData& tr, const Track& track) const {
    const Layer& l = layers_[li];
    if (l.transition && l.transition->tr.index >= 0) {
        const TransitionData& active = l.transition->tr;
        // While a picked transition blends, the others of its pick stay out.
        if (active.index == tr.index || (tr.weight > 0 && active.weight > 0 && same_from(tr, active))) return false;
    }
    return can_take(tr, l.current->state, track, data->layers[li]);
}

int StateMachine::check(size_t li, const std::vector<size_t>& list, const Track& track, size_t limit) {
    const LayerData& d = data->layers[li];
    for (size_t k = 0; k < limit; k++) {
        if (!able(li, d.transitions[list[k]], track)) continue;
        if (!(d.transitions[list[k]].weight > 0)) return (int)list[k];
        // A weight: one of the weighted transitions that may fire now is picked at random.
        std::vector<size_t> weighted;
        for (; k < limit; k++)
            if (d.transitions[list[k]].weight > 0 && able(li, d.transitions[list[k]], track)) weighted.push_back(list[k]);
        return pick(li, weighted);
    }
    return NONE;
}

/// Picks one of `list` (transitions with a weight that may fire now) by weight.
int StateMachine::pick(size_t li, std::vector<size_t>& list) {
    const LayerData& d = data->layers[li];
    std::vector<char>& picked = picked_[li];
    const TransitionData& first = d.transitions[list[0]];
    // One that does not repeat sits out when it was the last one picked, if there is another.
    if (list.size() > 1) {
        std::vector<size_t> kept;
        for (size_t k = 0; k < list.size(); k++)
            if (d.transitions[list[k]].repeat || !picked[list[k]]) kept.push_back(list[k]);
        list.swap(kept);
    }
    size_t chosen = list.back();
    if (list.size() > 1) {
        double total = 0;
        for (size_t k = 0; k < list.size(); k++) total += d.transitions[list[k]].weight;
        double r = next_random() * total;
        for (size_t k = 0; k < list.size(); k++) {
            r -= d.transitions[list[k]].weight;
            if (r < 0) {
                chosen = list[k];
                break;
            }
        }
    }
    for (size_t i = 0; i < d.transitions.size(); i++)
        if (same_from(d.transitions[i], first)) picked[i] = i == chosen;
    return (int)chosen;
}

int StateMachine::choose(size_t li) {
    const LayerData& d = data->layers[li];
    const Layer& l = layers_[li];
    const Track& current = *l.current;
    const StateData& cur_state = d.states[current.state];
    int found = check(li, d.any, current, d.any.size());
    if (found >= 0) return found;
    if (!l.transition) {
        for (size_t g = 0; g < cur_state.groups.size(); g++) {
            const std::vector<size_t>& list = d.groups[cur_state.groups[g]].transitions;
            found = check(li, list, current, list.size());
            if (found >= 0) return found;
        }
        return check(li, cur_state.transitions, current, cur_state.transitions.size());
    }
    const Active& active = *l.transition;
    struct Pick {
        StateMachine* m;
        size_t li;
        const LayerData& d;
        const Active& active;
        const Track& current;
        const StateData& cur_state;
        int source() const {
            if (active.frozen) return NONE;
            const std::vector<size_t>& list = d.states[active.source_state].transitions;
            size_t limit = list.size();
            if (active.tr.ordered) {
                for (size_t k = 0; k < list.size(); k++) {
                    if ((long)list[k] == active.tr.index) {
                        limit = k;
                        break;
                    }
                }
            }
            return m->check(li, list, active.source, limit);
        }
        int target() const { return m->check(li, cur_state.transitions, current, cur_state.transitions.size()); }
    };
    Pick pick = {this, li, d, active, current, cur_state};
    switch (active.tr.interrupt) {
        case InterruptSource: return pick.source();
        case InterruptTarget: return pick.target();
        case InterruptSourceThenTarget: found = pick.source(); return found >= 0 ? found : pick.target();
        case InterruptTargetThenSource: found = pick.target(); return found >= 0 ? found : pick.source();
        case InterruptNone: return NONE;
    }
    return NONE;
}

bool StateMachine::can_take(const TransitionData& tr, size_t current, const Track& track, const LayerData& d) const {
    bool from_state = tr.from >= 0 && !tr.from_group;
    if (!from_state && !tr.self && tr.to == current) return false;
    for (size_t i = 0; i < tr.conditions.size(); i++)
        if (!condition_holds(tr.conditions[i], values_)) return false;
    return exit_time_met(tr, track, d) && window_open(tr, track, d);
}

bool StateMachine::travel(const std::string& layer, const std::string& state) {
    int li = layer_index(layer);
    if (li < 0) return false;
    const LayerData& d = data->layers[(size_t)li];
    int goal = resolve(d, state);
    if (goal < 0) return false;
    Layer& l = layers_[(size_t)li];
    size_t start = l.current ? l.current->state : d.entry;
    if (start == (size_t)goal) {
        l.travel.clear();
        return true;
    }
    // came[s]: 0 unvisited, 1 the start, 2 reached by (came_from, came_by).
    std::vector<int> came(d.states.size(), 0);
    std::vector<size_t> came_from(d.states.size(), 0), came_by(d.states.size(), 0);
    came[start] = 1;
    std::deque<size_t> queue(1, start);
    while (!queue.empty()) {
        size_t s = queue.front();
        queue.pop_front();
        const StateData& st = d.states[s];
        std::vector<const std::vector<size_t>*> lists(1, &d.any);
        for (size_t g = 0; g < st.groups.size(); g++) lists.push_back(&d.groups[st.groups[g]].transitions);
        lists.push_back(&st.transitions);
        for (size_t li2 = 0; li2 < lists.size(); li2++) {
            const std::vector<size_t>& list = *lists[li2];
            for (size_t k = 0; k < list.size(); k++) {
                size_t i = list[k];
                const TransitionData& tr = d.transitions[i];
                bool from_state = tr.from >= 0 && !tr.from_group;
                if (!from_state && !tr.self && tr.to == s) continue;
                if (came[tr.to]) continue;
                came[tr.to] = 2;
                came_from[tr.to] = s;
                came_by[tr.to] = i;
                if (tr.to == (size_t)goal) {
                    std::vector<size_t> path;
                    size_t at = (size_t)goal;
                    while (came[at] == 2) {
                        path.insert(path.begin(), came_by[at]);
                        at = came_from[at];
                    }
                    l.travel = path;
                    return true;
                }
                queue.push_back(tr.to);
            }
        }
    }
    return false;
}

bool StateMachine::set_state(const SkeletonData& sk, const std::string& layer, const std::string& state, double duration) {
    int li = layer_index(layer);
    if (li < 0) return false;
    std::shared_ptr<const MachineData> d = data;
    int to = resolve(d->layers[(size_t)li], state);
    if (to < 0) return false;
    layers_[(size_t)li].travel.clear();
    if (!started_) {
        started_ = true;
        for (size_t other = 0; other < layers_.size(); other++) enter(sk, other, other == (size_t)li ? (size_t)to : d->layers[other].entry, 0.0);
        return true;
    }
    // The transition set_state makes up: no conditions, a linear crossfade, no actions.
    TransitionData tr;
    tr.to = (size_t)to;
    tr.duration = std::fmax(duration, 0.0);
    take(sk, (size_t)li, tr);
    return true;
}

void StateMachine::take(const SkeletonData& sk, size_t li, const TransitionData& tr) {
    Layer& l = layers_[li];
    std::unique_ptr<Track> from = std::move(l.current);
    std::unique_ptr<Active> old = std::move(l.transition);
    if (old) {
        notify_transition(MachineEvent::TransitionEnd, li, old->source_state, from->state);
        exit(sk, li, old->source_state);
    }
    notify_transition(MachineEvent::TransitionStart, li, from->state, tr.to);
    run_actions(sk, tr.actions, li, from->state);
    double duration = tr.normalized_duration ? tr.duration * track_length(li, *from) : tr.duration;
    enter(sk, li, tr.to, tr.offset);
    if (tr.sync_markers) sync_to_markers(li, *from, *l.current);
    size_t from_state = from->state;
    if (duration > 0) {
        std::unique_ptr<Active> a(new Active());
        a->tr = tr;
        a->source = *from;
        a->source_state = from_state;
        a->elapsed = 0;
        a->duration = duration;
        if (tr.inertialize) {
            a->frozen = true;
        } else {
            a->frozen = old ? true : false;
            if (old && l.result) a->frame.reset(new PoseFrame(*l.result));
        }
        l.transition = std::move(a);
    } else {
        notify_transition(MachineEvent::TransitionEnd, li, from_state, tr.to);
        exit(sk, li, from_state);
    }
}

void StateMachine::run_actions(const SkeletonData& sk, const std::vector<MachineAction>& actions, size_t layer, size_t state) {
    for (size_t k = 0; k < actions.size(); k++) {
        const MachineAction& a = actions[k];
        switch (a.kind) {
            case MachineAction::Emit: {
                const EventData* def = 0;
                for (size_t i = 0; i < sk.events.size() && !def; i++)
                    if (sk.events[i].name == a.name) def = &sk.events[i];
                Event ev;
                ev.name = a.name;
                ev.time = 0;
                ev.loop_index = 0;
                ev.int_value = a.int_value.has ? a.int_value.value : (def ? def->int_value : 0);
                ev.float_value = a.float_value.has ? a.float_value.value : (def ? def->float_value : 0.0);
                ev.string = a.string.has ? a.string : (def ? def->string : Opt<std::string>());
                ev.audio = def ? def->audio : Opt<std::string>();
                ev.volume = def ? def->volume : 1.0;
                ev.balance = def ? def->balance : 0.0;
                notify_event(layer, state, ev);
                break;
            }
            case MachineAction::SetInput: {
                size_t slot = data->inputs[a.input].slot;
                for (size_t i = 0; i < a.value.size(); i++) values_[slot + i] = a.value[i];
                break;
            }
            case MachineAction::Fire: {
                // Fired during this update: set until the end of the next one (and its buffer starts then).
                set_trigger(a.input, updates_ + 1.0);
                break;
            }
        }
    }
}

void StateMachine::apply(const SkeletonData& sk, Pose& pose) {
    pose.reset(sk);
    double dt = physics_delta;
    pose.physics_delta = dt;
    physics_delta = 0;
    if (!data) {
        pose.update_world(sk);
        return;
    }
    std::shared_ptr<const MachineData> d = data;
    for (size_t li = 0; li < layers_.size(); li++) {
        Layer& l = layers_[li];
        if (!l.current) continue;
        const Track& cur = *l.current;
        bool additive = d->layers[li].additive;
        mix_.begin(pose);
        Active* t = l.transition.get();
        if (t && t->tr.inertialize) {
            contribute(sk, li, pose, cur, 1.0, additive);
            if (!t->inertia) t->inertia.reset(new Inertia(Inertia::begin(mix_.result, l.result.get(), l.prev_result.get(), l.result_dt, t->duration)));
            t->inertia->apply(mix_.result, t->elapsed);
        } else if (t) {
            double w = transition_curve(t->tr, t->elapsed / t->duration);
            if (!t->frozen) contribute(sk, li, pose, t->source, 1.0 - w, additive);
            else if (t->frame) mix_.add(*t->frame, 1.0 - w);
            contribute(sk, li, pose, cur, w, additive);
        } else {
            contribute(sk, li, pose, cur, 1.0, additive);
        }
        if (inertial_) {
            std::swap(l.prev_result, l.result);
            l.result_dt = dt;
            // `result` now holds the frame from two applies ago: reused as storage.
        }
        if (!l.result) l.result.reset(new PoseFrame());
        *l.result = mix_.result;
        mix_.write(pose, sk, layer_weight(li), d->layers[li].has_mask ? &d->layers[li].mask : 0);
    }
    pose.update_world(sk);
}

void StateMachine::contribute(const SkeletonData& sk, size_t li, Pose& pose, const Track& track, double a, bool additive) {
    if (!(a > 0)) return;
    const StateData& st = data->layers[li].states[track.state];
    if (st.kind == StateAnimation) {
        if (st.animation < 0) return;
        size_t anim = (size_t)st.animation;
        mix_.base.restore(pose);
        pose.apply_mode(sk, anim, sample_time(durations_[anim], track.time, st.looping), 1.0, additive);
        mix_.add(pose, a);
        return;
    }
    for (size_t i = 0; i < st.points.size(); i++) {
        double w = track.weights[i];
        if (!(w > 0)) continue;
        const PointData& p = st.points[i];
        double d = durations_[p.animation];
        double time = st.sync == SyncNormalized ? track.phase * d : track.point_times[i];
        mix_.base.restore(pose);
        pose.apply_mode(sk, p.animation, sample_time(d, time, st.looping), 1.0, additive);
        mix_.add(pose, a * w);
    }
}

void StateMachine::weigh(size_t li, Track& track) const {
    const StateData& st = data->layers[li].states[track.state];
    std::vector<double>& w = track.weights;
    switch (st.kind) {
        case StateBlend1d: blend1d_weights(st.points, values_[data->inputs[(size_t)st.input].slot], w); break;
        case StateBlend2d: {
            size_t slot = data->inputs[(size_t)st.input].slot;
            double x = values_[slot], y = values_[slot + 1];
            if (st.directional) directional_weights(st.directions, x, y, w);
            else freeform_weights(st.at, st.triangulation, x, y, w);
            break;
        }
        case StateDirect: {
            double sum = 0;
            for (size_t i = 0; i < st.points.size(); i++) {
                double v = clampd(values_[data->inputs[st.points[i].input].slot], 0.0, 1.0);
                w[i] = v;
                sum += v;
            }
            if (sum > 1.0)
                for (size_t i = 0; i < w.size(); i++) w[i] /= sum;
            break;
        }
        default: break;
    }
}

void StateMachine::seek(size_t li, Track& track, double n) const {
    const StateData& st = data->layers[li].states[track.state];
    double length = track_length(li, track);
    track.phase = n;
    track.last_phase = n;
    track.time = n * length;
    track.last_time = track.time;
    if (!st.points.empty() && st.sync != SyncNormalized) {
        track.point_times.resize(st.points.size());
        for (size_t i = 0; i < st.points.size(); i++) track.point_times[i] = n * durations_[st.points[i].animation];
        if (st.sync == SyncMarkers) align_points(li, track);
        track.last_point_times = track.point_times;
    }
    track.n0 = n;
    track.n1 = n;
}

double StateMachine::speed_of(const StateData& st) const {
    if (st.speed_input < 0) return st.speed;
    return st.speed * values_[data->inputs[(size_t)st.speed_input].slot];
}

void StateMachine::advance(size_t li, Track& track, double dt) const {
    weigh(li, track);
    const StateData& st = data->layers[li].states[track.state];
    double step = dt * speed_of(st);
    track.n0 = track.n1;
    track.last_time = track.time;
    track.last_phase = track.phase;
    track.time += step;
    double length = track_length(li, track);
    if (!st.points.empty() && st.sync == SyncNormalized) {
        if (length > 0) track.phase += step / length;
        track.n1 = length > 0 ? track.phase : 1.0;
        return;
    }
    if (!st.points.empty()) {
        for (size_t i = 0; i < track.point_times.size(); i++) {
            track.last_point_times[i] = track.point_times[i];
            track.point_times[i] += step;
        }
        if (st.sync == SyncMarkers) align_points(li, track);
    }
    track.n1 = length > 0 ? track.time / length : 1.0;
}

double StateMachine::track_length(size_t li, const Track& track) const {
    const StateData& st = data->layers[li].states[track.state];
    if (st.kind == StateAnimation) return st.animation >= 0 ? durations_[(size_t)st.animation] : 0.0;
    double sum = 0, wsum = 0;
    for (size_t i = 0; i < st.points.size(); i++) {
        double w = track.weights[i];
        if (w > 0) {
            sum += w * durations_[st.points[i].animation];
            wsum += w;
        }
    }
    return wsum > 0 ? sum / wsum : 0.0;
}

bool StateMachine::leader_of(size_t li, const Track& track, size_t& animation, double& time, int& point) const {
    const StateData& st = data->layers[li].states[track.state];
    if (st.kind == StateAnimation) {
        if (st.animation < 0) return false;
        animation = (size_t)st.animation;
        time = track.time;
        point = NONE;
        return true;
    }
    int i = heaviest(track.weights);
    if (i < 0) return false;
    animation = st.points[(size_t)i].animation;
    time = st.sync == SyncNormalized ? track.phase * durations_[animation] : track.point_times[(size_t)i];
    point = i;
    return true;
}

bool StateMachine::marker_phase(size_t animation, double time, bool looping, const std::string*& name, double& f) const {
    const std::vector<Marker>& list = markers_[animation];
    if (list.empty()) return false;
    double d = durations_[animation];
    double t = sample_time(d, time, looping);
    long k = -1;
    for (size_t i = 0; i < list.size(); i++)
        if (list[i].time <= t) k = (long)i;
    double from, to;
    size_t at;
    if (k < 0) {
        if (!looping) return false;
        at = list.size() - 1;
        from = list[at].time - d;
        to = list[0].time;
    } else {
        at = (size_t)k;
        to = at + 1 < list.size() ? list[at + 1].time : (looping ? list[0].time + d : d);
        from = list[at].time;
    }
    name = &list[at].name;
    f = to > from ? (t - from) / (to - from) : 0.0;
    return true;
}

bool StateMachine::marker_time(size_t animation, const std::string& name, double f, bool looping, double& out) const {
    const std::vector<Marker>& list = markers_[animation];
    size_t q = 0;
    while (q < list.size() && list[q].name != name) q++;
    if (q == list.size()) return false;
    double d = durations_[animation];
    double from = list[q].time;
    double to = q + 1 < list.size() ? list[q + 1].time : (looping ? list[0].time + d : d);
    out = from + f * (to - from);
    return true;
}

void StateMachine::sync_to_markers(size_t li, const Track& from, Track& track) const {
    const std::vector<StateData>& states = data->layers[li].states;
    size_t src_anim, dst_anim;
    double src_time, dst_time;
    int src_point, dst_point;
    if (!leader_of(li, from, src_anim, src_time, src_point) || !leader_of(li, track, dst_anim, dst_time, dst_point)) return;
    const std::string* name;
    double f;
    if (!marker_phase(src_anim, src_time, states[from.state].looping, name, f)) return;
    double time;
    if (!marker_time(dst_anim, *name, f, states[track.state].looping, time)) return;
    double d = durations_[dst_anim];
    if (!(d > 0)) return;
    seek(li, track, time / d);
}

void StateMachine::align_points(size_t li, Track& track) const {
    size_t animation;
    double time;
    int point;
    if (!leader_of(li, track, animation, time, point)) return;
    const StateData& st = data->layers[li].states[track.state];
    double d = durations_[animation];
    const std::string* name = 0;
    double f = 0;
    bool phase = marker_phase(animation, time, st.looping, name, f);
    for (size_t i = 0; i < st.points.size(); i++) {
        if ((int)i == point) continue;
        double t;
        if (phase && marker_time(st.points[i].animation, *name, f, st.looping, t)) track.point_times[i] = t;
        else track.point_times[i] = d > 0 ? (time / d) * durations_[st.points[i].animation] : 0.0;
    }
}

void StateMachine::fire_events(const SkeletonData& sk, size_t li, Track& track) {
    std::shared_ptr<const MachineData> data_ref = data;
    const StateData& st = data_ref->layers[li].states[track.state];
    bool fresh = track.fresh;
    track.fresh = false;
    size_t animation;
    double from, to;
    if (st.kind == StateAnimation) {
        if (st.animation < 0) return;
        animation = (size_t)st.animation;
        from = track.last_time;
        to = track.time;
    } else if (!st.points.empty()) {
        int i = heaviest(track.weights);
        if (i < 0) return;
        animation = st.points[(size_t)i].animation;
        if (st.sync != SyncNormalized) {
            from = track.last_point_times[(size_t)i];
            to = track.point_times[(size_t)i];
        } else {
            double d = durations_[animation];
            from = track.last_phase * d;
            to = track.phase * d;
        }
    } else {
        return;
    }
    if (animation >= sk.animations.size()) return;
    const Animation& anim = sk.animations[animation];
    if (anim.events.empty() || to < from) return;
    double d = anim.duration;
    size_t state = track.state;
    struct Fire {
        static void range(StateMachine& m, const SkeletonData& sk, const Animation& anim, size_t li, size_t state, double t0, double t1, int64_t loop_index, bool inclusive) {
            for (size_t k = 0; k < anim.events.size(); k++) {
                const EventKey& e = anim.events[k];
                if (!((e.time > t0 || (inclusive && e.time == t0)) && e.time <= t1)) continue;
                const EventData* def = 0;
                for (size_t i = 0; i < sk.events.size() && !def; i++)
                    if (sk.events[i].name == e.name) def = &sk.events[i];
                Event ev;
                ev.name = e.name;
                ev.time = e.time;
                ev.loop_index = loop_index;
                ev.int_value = e.int_value.has ? e.int_value.value : (def ? def->int_value : 0);
                ev.float_value = e.float_value.has ? e.float_value.value : (def ? def->float_value : 0.0);
                ev.string = e.string.has ? e.string : (def ? def->string : Opt<std::string>());
                ev.audio = def ? def->audio : Opt<std::string>();
                ev.volume = e.volume.has ? e.volume.value : (def ? def->volume : 1.0);
                ev.balance = e.balance.has ? e.balance.value : (def ? def->balance : 0.0);
                m.notify_event(li, state, ev);
            }
        }
    };
    if (!st.looping || d <= 0) {
        Fire::range(*this, sk, anim, li, state, from, std::fmin(to, d), 0, fresh);
        return;
    }
    int64_t start_loop = (int64_t)std::floor(std::fmax(from, 0.0) / d);
    int64_t end_loop = (int64_t)std::floor(to / d);
    for (int64_t lp = start_loop; lp <= end_loop; lp++) {
        double t0 = lp == start_loop ? from - (double)lp * d : 0.0;
        double t1 = lp == end_loop ? to - (double)lp * d : d;
        Fire::range(*this, sk, anim, li, state, t0, t1, lp, lp == start_loop ? fresh : true);
    }
}

}  // namespace rigby
