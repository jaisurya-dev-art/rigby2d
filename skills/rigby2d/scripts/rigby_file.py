#!/usr/bin/env python3
# SPDX-License-Identifier: MIT OR Apache-2.0
"""Build, unpack and check Rigby2D .rigby files. Python 3.8+, standard library only.

  rigby_file.py check  hero.rigby            report errors and warnings (exit code 1 on errors)
  rigby_file.py unpack hero.rigby folder     extract project.json and the images
  rigby_file.py pack   folder hero.rigby     check a folder, then write the .rigby
  rigby_file.py layers folder hero.rigby     same-size PNG layers -> an unrigged project

--force replaces an existing output. The checks follow Rigby2D's own loader (src/core/model.js).
"""
import argparse
import json
import math
import os
import re
import struct
import sys
import zipfile
import zlib

FORMAT = "rigby-snapshot/1"
ATTACHMENT_TYPES = ["region", "mesh", "linkedmesh", "boundingbox", "path", "point", "clipping"]
BLEND_MODES = ["normal", "additive", "multiply", "screen"]
INHERIT_MODES = ["normal", "onlyTranslation", "noRotationOrReflection", "noScale", "noScaleOrReflection"]
# Channel -> how many numbers a key's value has (0: a name).
BONE_CHANNELS = {"rotate": 1, "translate": 2, "scale": 2, "shear": 2, "translateX": 1, "translateY": 1,
                 "scaleX": 1, "scaleY": 1, "shearX": 1, "shearY": 1, "inherit": 0}
SLOT_CHANNELS = {"attachment": 0, "color": 4, "rgb": 3, "alpha": 1, "rgba2": 7, "rgb2": 6}
TOP_LEVEL = {"format", "name", "bones", "slots", "skins", "skin", "extraSkins", "ik", "events", "animations",
             "images", "imageFolders", "imageFolderColors", "header", "extra", "settings", "textureFilter",
             "atlasPacking", "pixelGrid", "meshLocks", "welds", "hidden", "locked", "slotGroups", "turns", "limbs",
             "warps", "warpBase", "poses", "controllers", "workspace", "audio", "scene", "film", "stateMachines",
             "guides", "playControls", "playMotion", "playStage"}
TRANSFORM = ["x", "y", "rotation", "scale_x", "scale_y", "shear_x", "shear_y"]
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def text_or(v, default):
    return v if isinstance(v, str) else default


def is_index(v):
    return is_num(v) and v == int(v) and v >= 0


class Checker:
    """Collects the problems of a project. `images` maps names to PNG bytes, or None to skip them."""

    def __init__(self, doc, images=None):
        self.doc = doc
        self.images = images
        self.errors = []
        self.warnings = []
        self.used = set()
        self.attachments = {}

    def error(self, where, text):
        self.errors.append("%s: %s" % (where, text))

    def warn(self, where, text):
        self.warnings.append("%s: %s" % (where, text))

    def items(self, owner, key, where):
        """A list of objects, leaving out (and reporting) anything else."""
        value = owner.get(key)
        if value is None:
            return []
        if not isinstance(value, list):
            self.error(where, "'%s' must be a list" % key)
            return []
        out = []
        for i, item in enumerate(value):
            if isinstance(item, dict):
                out.append((i, item))
            else:
                self.error(where, "%s[%d] must be an object" % (key, i))
        return out

    def name(self, item, where):
        if not isinstance(item.get("name"), str):
            self.error(where, "needs a 'name'")
            return None
        return item["name"]

    def numbers(self, item, keys, where):
        for k in keys:
            if item.get(k) is not None and not is_num(item[k]):
                self.error(where, "'%s' must be a number" % k)

    def text(self, item, keys, where):
        for k in keys:
            if item.get(k) is not None and not isinstance(item[k], str):
                self.error(where, "'%s' must be text" % k)

    def ref(self, value, count, what, where):
        if not is_index(value):
            self.error(where, "'%s' must be an index (a whole number), not %s" % (what, json.dumps(value)))
        elif value >= count:
            self.error(where, "'%s' is %d, but there are only %d (0 to %d)" % (what, value, count, count - 1))
        else:
            return True
        return False

    def unique(self, names, kind):
        seen = set()
        for n in names:
            if n is not None and n in seen:
                self.error(kind, "the name '%s' is used twice" % n)
            seen.add(n)

    def vector(self, value, size, what, where):
        if not isinstance(value, list) or not all(is_num(v) for v in value) or (size is not None and len(value) != size):
            self.error(where, "'%s' must be a list of %snumbers" % (what, "" if size is None else "%d " % size))
            return False
        return True

    def run(self):
        d = self.doc
        if not isinstance(d, dict):
            self.error("project.json", "must be an object")
            return self
        self.text(d, ["format", "name", "skin"], "project.json")
        if d.get("format") != FORMAT:
            self.warn("format", "should be \"%s\"" % FORMAT)
        for k in d:
            if k not in TOP_LEVEL:
                self.warn("project.json", "unknown key '%s' is dropped when the project is saved" % k)
        bones = self.items(d, "bones", "project.json")
        slots = self.items(d, "slots", "project.json")
        self.nb, self.ns = len(d["bones"]) if isinstance(d.get("bones"), list) else 0, len(slots)
        if not self.nb:
            self.error("bones", "a project needs at least one bone")
        self.check_bones(bones)
        self.check_slots(slots)
        self.check_skins()
        self.check_ik()
        events = []
        for i, e in self.items(d, "events", "project.json"):
            events.append(self.name(e, "events[%d]" % i))
            self.numbers(e, ["int", "float", "volume", "balance"], "events[%d]" % i)
            self.text(e, ["string", "audio"], "events[%d]" % i)
        self.unique(events, "events")
        self.check_animations(set(events))
        self.check_images()
        return self

    def check_bones(self, bones):
        names = []
        for i, b in bones:
            names.append(self.name(b, "bones[%d]" % i))
            where = "bone '%s'" % names[-1]
            self.numbers(b, TRANSFORM + ["length"], where)
            parent = b.get("parent")
            if parent is None:
                if i:
                    self.warn(where, "has no parent, so it does not follow the root")
            elif self.ref(parent, self.nb, "parent", where) and parent >= i:
                self.error(where, "must come after its parent (index %d is not smaller than %d)" % (parent, i))
            if b.get("inherit", "normal") not in INHERIT_MODES:
                self.warn(where, "unknown inherit mode, read as normal")
        self.unique(names, "bones")
        self.bone_names = names

    def check_slots(self, slots):
        names = []
        for i, s in slots:
            names.append(self.name(s, "slots[%d]" % i))
            where = "slot '%s'" % names[-1]
            self.ref(s.get("bone"), self.nb, "bone", where)
            if s.get("color") is not None:
                self.vector(s["color"], 4, "color", where)
            if s.get("blend", "normal") not in BLEND_MODES:
                self.warn(where, "unknown blend mode, read as normal")
            own = [self.attachment(a, where) for _, a in self.items(s, "attachments", where)]
            self.unique(own, where)
            self.attachments[i] = set(own)
        self.unique(names, "slots")
        self.slot_names = names

    def check_skins(self):
        for i, skin in self.items(self.doc, "skins", "project.json"):
            where = "skin '%s'" % self.name(skin, "skins[%d]" % i)
            for _, e in self.items(skin, "slots", where):
                ok = self.ref(e.get("slot"), self.ns, "slot", where)
                for _, a in self.items(e, "attachments", where):
                    name = self.attachment(a, where)
                    if ok:
                        self.attachments.setdefault(e["slot"], set()).add(name)
        for i, s in self.items(self.doc, "slots", "project.json"):
            shown, have = s.get("attachment"), self.attachments.get(i, set())
            where = "slot '%s'" % s.get("name")
            self.text(s, ["attachment"], where)
            shown = text_or(shown, None)
            if s.get("attachment") is None and have:
                self.warn(where, "has no 'attachment', so it starts empty")
            elif shown is not None and shown not in have:
                self.warn(where, "shows '%s', which is not one of its attachments" % shown)

    def attachment(self, a, where):
        name = self.name(a, where)
        where = "%s, attachment '%s'" % (where, name)
        kind = a.get("type", "region")
        if kind not in ATTACHMENT_TYPES:
            self.warn(where, "unknown type '%s', read as region" % kind)
            kind = "region"
        self.numbers(a, TRANSFORM + ["width", "height", "hull"], where)
        self.text(a, ["image"], where)
        if a.get("color") is not None:
            self.vector(a["color"], 4, "color", where)
        for k in ("width", "height"):
            if a.get(k) is None and (kind == "region" or k in a):
                self.error(where, "a %s needs '%s'" % (kind, k))
        if kind in ("region", "mesh", "linkedmesh") and not a.get("sequence"):
            self.used.add(text_or(a.get("image"), name))
        if kind == "linkedmesh" and not isinstance(a.get("parent"), str):
            self.error(where, "a linked mesh needs 'parent', a mesh's name")
        if kind == "clipping" and a.get("end") is not None:
            self.ref(a["end"], self.ns, "end", where)
        if kind in ("mesh", "boundingbox", "path", "clipping"):
            self.geometry(a, kind, where)
        return name

    def geometry(self, a, kind, where):
        count = a.get("vertexCount") or 0
        if kind == "mesh":
            if not self.vector(a.get("uvs"), None, "uvs", where):
                return
            count = len(a["uvs"]) // 2
            triangles = a.get("triangles") or []
            if not self.vector(triangles, None, "triangles", where):
                return
            if not triangles or len(triangles) % 3:
                self.error(where, "'triangles' needs three vertex indexes for each triangle")
            if any(not is_index(t) or t >= count for t in triangles):
                self.error(where, "'triangles' uses a vertex that does not exist (there are %d)" % count)
        if a.get("weights"):
            if not isinstance(a["weights"], list) or len(a["weights"]) != count:
                self.error(where, "'weights' needs one list for each of the %d vertices" % count)
                return
            for v, influences in enumerate(a["weights"]):
                if not isinstance(influences, list) or not all(isinstance(w, dict) for w in influences):
                    self.error(where, "weights[%d] must be a list of objects" % v)
                    return
                if not all([self.ref(w.get("bone"), self.nb, "bone", where) for w in influences]):
                    return
                for w in influences:
                    self.numbers(w, ["x", "y", "weight"], where)
                total = sum(w["weight"] for w in influences if is_num(w.get("weight")))
                if abs(total - 1) > 0.01:
                    self.warn(where, "the weights of vertex %d add up to %.3g, not 1" % (v, total))
        elif not a.get("vertices"):
            self.error(where, "needs 'vertices' or 'weights'")
        elif self.vector(a["vertices"], None, "vertices", where) and len(a["vertices"]) != count * 2:
            self.error(where, "'vertices' has %d numbers, but %d vertices need %d" % (len(a["vertices"]), count, count * 2))

    def check_ik(self):
        ik = self.items(self.doc, "ik", "project.json")
        self.nik = len(ik)
        for i, c in ik:
            where = "IK '%s'" % self.name(c, "ik[%d]" % i)
            self.numbers(c, ["order", "mix", "softness"], where)
            chain = c.get("bones") or []
            if not isinstance(chain, list) or len(chain) not in (1, 2):
                self.error(where, "'bones' takes one or two bone indexes")
                continue
            ok = all([self.ref(b, self.nb, "bones", where) for b in chain])
            if not self.ref(c.get("target"), self.nb, "target", where) or not ok:
                continue
            parents = [b.get("parent") if isinstance(b, dict) else None for b in self.doc["bones"]]
            if len(chain) == 2 and parents[int(chain[1])] != chain[0]:
                self.error(where, "the second bone must be a child of the first")
            b, steps = c["target"], 0
            while is_index(b) and b < self.nb and steps <= self.nb:
                if b in chain:
                    self.warn(where, "the target follows its own chain. Parent it to the root")
                    break
                b, steps = parents[int(b)], steps + 1

    def keys(self, owner, channel, size, duration, where):
        """Checks a key list. Returns the keys that are usable."""
        where = "%s, %s" % (where, channel)
        last, good = None, []
        for i, k in self.items(owner, channel, where):
            t = k.get("time")
            if not is_num(t):
                self.error(where, "key %d needs a 'time'" % i)
                continue
            if last is not None and t < last:
                self.error(where, "keys are not in time order (%g after %g)" % (t, last))
            last = t
            if t < 0:
                self.error(where, "key %d is before time 0" % i)
            if is_num(duration) and t > duration + 1e-6:
                self.warn(where, "a key at %g is after the animation's end (%g)" % (t, duration))
            v = k.get("value")
            if size == 1 and not is_num(v):
                self.error(where, "the value at %g must be a number" % t)
            elif size == 0 and v is not None and not isinstance(v, str):
                self.error(where, "the value at %g must be a name" % t)
            elif size and size > 1:
                self.vector(v, size, "value", where)
            self.curve(k.get("curve"), where, t)
            good.append(k)
        return good

    def curve(self, c, where, t):
        if c is None or c in ("linear", "stepped"):
            return
        quads = None
        if isinstance(c, dict):
            quads = [c["bezier"]] if "bezier" in c else c.get("beziers")
        if not isinstance(quads, list) or not quads or not all(isinstance(q, list) and len(q) == 4 and all(is_num(n) for n in q) for q in quads):
            self.warn(where, "the curve at %g is not \"stepped\" or { \"bezier\": [x1, y1, x2, y2] }, so it is read as linear" % t)
        elif any(not 0 <= x <= 1 for q in quads for x in (q[0], q[2])):
            self.warn(where, "the curve at %g has an x outside 0 to 1" % t)

    def check_animations(self, events):
        names = []
        for i, a in self.items(self.doc, "animations", "project.json"):
            names.append(self.name(a, "animations[%d]" % i))
            where = "animation '%s'" % names[-1]
            duration = a.get("duration")
            if not is_num(duration):
                self.error(where, "needs a 'duration' in seconds")
            for key, count, channels, labels in (("bones", self.nb, BONE_CHANNELS, self.bone_names), ("slots", self.ns, SLOT_CHANNELS, self.slot_names)):
                kind, seen = key[:-1], set()
                for _, t in self.items(a, key, where):
                    if not self.ref(t.get(kind), count, kind, where):
                        continue
                    index = t[kind]
                    label = "%s, %s '%s'" % (where, kind, labels[index] if index < len(labels) else index)
                    if index in seen:
                        self.warn(label, "has two entries. Put its channels in one")
                    seen.add(index)
                    for k in t:
                        if k != kind and k not in channels:
                            self.warn(label, "unknown channel '%s' is ignored" % k)
                    for channel, size in channels.items():
                        for k in self.keys(t, channel, size, duration, label):
                            v = k.get("value")
                            if channel == "attachment" and isinstance(v, str) and v not in self.attachments.get(index, set()):
                                self.warn(label, "the key at %g shows '%s', which is not one of its attachments" % (k["time"], v))
            for e in self.keys(a, "events", None, duration, where):
                if not isinstance(e.get("name"), str):
                    self.error(where, "an event key needs a 'name'")
                elif e["name"] not in events:
                    self.warn(where, "fires '%s', which is not defined in 'events'" % e["name"])
            for k in self.keys(a, "drawOrder", None, duration, where):
                value = k.get("value")
                if value is not None and not isinstance(value, list):
                    self.error(where + ", drawOrder", "the value must be a list or null")
                for v in value if isinstance(value, list) else []:
                    v = v if isinstance(v, dict) else {}
                    self.ref(v.get("slot"), self.ns, "slot", where + ", drawOrder")
                    self.numbers(v, ["offset"], where + ", drawOrder")
            for _, t in self.items(a, "ik", where):
                self.ref(t.get("constraint"), self.nik, "constraint", where)
                self.keys(t, "keys", None, duration, where + ", ik")
            for _, t in self.items(a, "deform", where):
                self.ref(t.get("slot"), self.ns, "slot", where + ", deform")
                if not isinstance(t.get("attachment"), str):
                    self.error(where + ", deform", "needs 'attachment', a mesh's name")
                for k in self.keys(t, "keys", None, duration, where + ", deform"):
                    v = k.get("value") if isinstance(k.get("value"), dict) else {}
                    self.vector([] if v.get("vertices") is None else v["vertices"], None, "vertices", where + ", deform")
                    if v.get("offset") is not None and not is_index(v["offset"]):
                        self.error(where + ", deform", "'offset' must be a whole number")
        self.unique(names, "animations")

    def check_images(self):
        listed = {}
        for i, im in self.items(self.doc, "images", "project.json"):
            name = self.name(im, "images[%d]" % i)
            where = "image '%s'" % name
            self.text(im, ["path"], where)
            if all([self.ref(im.get(k), float("inf"), k, where) for k in ("width", "height")]):
                listed[name] = (im["width"], im["height"])
        for name in sorted(n for n in self.used if n):
            if name not in listed:
                self.warn("image '%s'" % name, "is used but not listed in 'images'")
            if self.images is not None and name not in self.images:
                self.error("image '%s'" % name, "images/%s.png is missing" % name)
        for name, size in listed.items():
            data = (self.images or {}).get(name)
            if data is None:
                continue
            real = png_size(data)
            if real is None:
                self.error("image '%s'" % name, "is not a PNG file")
            elif real != size:
                self.error("image '%s'" % name, "is %dx%d, but 'images' says %dx%d" % (real + size))


# ---- PNG ------------------------------------------------------------------------------------

def png_size(data):
    return struct.unpack(">II", data[16:24]) if data[:8] == PNG_MAGIC and len(data) >= 24 else None


def read_png(data, name):
    """Decodes an 8-bit PNG into (width, height, RGBA bytes)."""
    if png_size(data) is None:
        raise ValueError("%s is not a PNG file" % name)
    width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", data[16:29])
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
    if depth != 8 or interlace or channels is None:
        raise ValueError("%s: save it as a normal 8-bit PNG, not interlaced" % name)
    pos, packed, palette, alpha = 8, b"", b"", b""
    while pos + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + size]
        if kind == b"IDAT":
            packed += body
        elif kind == b"PLTE":
            palette = body
        elif kind == b"tRNS":
            alpha = body
        pos += size + 12
    raw, stride = zlib.decompress(packed), width * channels
    before, rows = bytearray(stride), []
    for y in range(height):
        start = y * (stride + 1)
        mode, row = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        if mode == 1:
            for i in range(channels, stride):
                row[i] = (row[i] + row[i - channels]) & 255
        elif mode == 2:
            row = bytearray((p + q) & 255 for p, q in zip(row, before))
        elif mode == 3:
            for i in range(stride):
                left = row[i - channels] if i >= channels else 0
                row[i] = (row[i] + ((left + before[i]) >> 1)) & 255
        elif mode == 4:
            for i in range(stride):
                a = row[i - channels] if i >= channels else 0
                b, c = before[i], before[i - channels] if i >= channels else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                row[i] = (row[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(row)
        before = row
    flat = b"".join(rows)
    if color == 6:
        return width, height, flat
    out = bytearray(b"\xff") * (width * height * 4)
    if color == 3:
        lookup = [palette[i::3].ljust(256, b"\0") for i in range(3)] + [alpha.ljust(256, b"\xff")]
        for c in range(4):
            out[c::4] = flat.translate(lookup[c])
    else:
        for c in range(3):
            out[c::4] = flat[c if color == 2 else 0::channels]
        if color == 4:
            out[3::4] = flat[1::2]
        elif alpha:  # one color is transparent
            clear = bytes(alpha[1::2])
            out[3::4] = bytes(0 if flat[i:i + channels] == clear else 255 for i in range(0, len(flat), channels))
    return width, height, bytes(out)


def write_png(width, height, rgba):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    raw = b"".join(b"\0" + rgba[y * width * 4:(y + 1) * width * 4] for y in range(height))
    return PNG_MAGIC + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


def visible_box(width, height, rgba):
    """The box of pixels that are not fully transparent: (left, top, right, bottom), or None."""
    alpha = rgba[3::4]
    rows = [y for y in range(height) if any(alpha[y * width:(y + 1) * width])]
    if not rows:
        return None
    top, bottom = rows[0], rows[-1] + 1
    left = right = None
    for x in range(width):
        if any(alpha[top * width + x:bottom * width:width]):
            left, right = x if left is None else left, x + 1
    return left, top, right, bottom


# ---- files ----------------------------------------------------------------------------------

def parse_json(data):
    def refuse(value):
        raise ValueError("%s is not allowed in JSON" % value)
    return json.loads(data.decode("utf-8-sig"), parse_constant=refuse)


def read_rigby(path):
    with zipfile.ZipFile(path) as z:
        entries = {i.filename: z.read(i) for i in z.infolist() if not i.is_dir()}
    if "project.json" not in entries:
        hint = next((n for n in entries if n.endswith("/project.json")), None)
        raise ValueError("project.json is missing" + (", it must be at the top of the ZIP, not in '%s'" % hint if hint else ""))
    return entries


def images_of(entries):
    return {n[7:-4]: b for n, b in entries.items() if n.startswith("images/") and n.endswith(".png")}


def report(entries):
    try:
        doc = parse_json(entries["project.json"])
    except ValueError as e:
        print("error: project.json is not valid JSON: %s" % e)
        return False
    c = Checker(doc, images_of(entries)).run()
    for text in c.errors:
        print("error: " + text)
    for text in c.warnings:
        print("warning: " + text)
    print("%d error(s), %d warning(s)" % (len(c.errors), len(c.warnings)))
    return not c.errors


def write_rigby(path, entries):
    temp = path + ".tmp"
    with zipfile.ZipFile(temp, "w", zipfile.ZIP_STORED) as z:
        for name in sorted(entries, key=lambda n: (n != "project.json", n)):
            z.writestr(name, entries[name])
    os.replace(temp, path)
    print("wrote %s" % path)


def unpack(path, folder):
    entries, root = read_rigby(path), os.path.realpath(folder)
    for name in entries:  # check every path before writing any
        target = os.path.realpath(os.path.join(root, name))
        if os.path.commonpath([root, target]) != root:
            raise ValueError("'%s' would be written outside the folder" % name)
    for name, data in entries.items():
        target = os.path.join(root, name)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as f:
            f.write(data)
    print("unpacked %d file(s) to %s" % (len(entries), folder))


def read_folder(folder):
    if not os.path.isfile(os.path.join(folder, "project.json")):
        raise ValueError("%s has no project.json" % folder)
    entries = {}
    for top in ("project.json", "images", "audio", "actors"):
        start = os.path.join(folder, top)
        files = [start] if os.path.isfile(start) else [os.path.join(d, f) for d, _, names in os.walk(start) for f in names]
        for file in files:
            with open(file, "rb") as f:
                entries[os.path.relpath(file, folder).replace(os.sep, "/")] = f.read()
    return entries


PHOTOSHOP = re.compile(r"^_?\d{4}s?_(?:\d{4}s?_)*")


def layers(folder, name):
    """Same-size PNG layers, placed as Rigby2D's own PNG import places them."""
    files = sorted((f for f in os.listdir(folder) if f.lower().endswith(".png")),
                   key=lambda f: [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", f)])
    if not files:
        raise ValueError("%s has no PNG files" % folder)
    if all(PHOTOSHOP.match(f) for f in files):  # Photoshop numbers from the front
        files = sorted(files, reverse=True)
    slots, images, entries, canvas = [], [], {}, None
    for file in files:
        with open(os.path.join(folder, file), "rb") as f:
            width, height, rgba = read_png(f.read(), file)
        if canvas and canvas != (width, height):
            raise ValueError("%s is %dx%d, but the other layers are %dx%d. Export every layer at the full canvas size" % ((file, width, height) + canvas))
        canvas = (width, height)
        box = visible_box(width, height, rgba)
        if box is None:
            print("skipped %s: it is empty" % file)
            continue
        left, top, right, bottom = box
        w, h = right - left, bottom - top
        stem = file[:-4]
        base = re.sub(r"^\d+[\s_.-]+", "", PHOTOSHOP.sub("", stem)) or stem
        layer, n, taken = base, 2, {i["name"].lower() for i in images}
        while layer.lower() in taken:
            layer, n = "%s%d" % (base, n), n + 1
        crop = b"".join(rgba[(y * width + left) * 4:(y * width + right) * 4] for y in range(top, bottom))
        entries["images/%s.png" % layer] = write_png(w, h, crop)
        images.append({"name": layer, "width": w, "height": h})
        slots.append({"name": layer, "bone": 0, "attachment": layer, "attachments": [
            {"name": layer, "x": (left + right) / 2 - width / 2, "y": height - (top + bottom) / 2, "width": w, "height": h}]})
    doc = {"format": FORMAT, "name": name, "bones": [{"name": "root"}], "slots": slots, "images": images, "animations": []}
    entries["project.json"] = json.dumps(doc, indent=2, ensure_ascii=False).encode("utf-8")
    print("%d layer(s), back to front: %s" % (len(slots), ", ".join(s["name"] for s in slots)))
    return entries


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["check", "unpack", "pack", "layers"])
    p.add_argument("input")
    p.add_argument("output", nargs="?")
    p.add_argument("--force", action="store_true", help="replace an existing output")
    a = p.parse_args(argv)
    if a.command != "check" and not a.output:
        p.error("%s needs an output" % a.command)
    try:
        if a.command == "check":
            return 0 if report(read_rigby(a.input)) else 1
        if not a.force and (os.path.isfile(a.output) or (os.path.isdir(a.output) and os.listdir(a.output))):
            raise ValueError("%s already exists. Pass --force to replace it" % a.output)
        if a.command == "unpack":
            unpack(a.input, a.output)
            return 0
        entries = read_folder(a.input) if a.command == "pack" else layers(a.input, os.path.splitext(os.path.basename(a.output))[0])
        if not report(entries):
            print("nothing was written")
            return 1
        write_rigby(a.output, entries)
        return 0
    except (OSError, ValueError, zipfile.BadZipFile, zlib.error) as e:
        print("error: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
