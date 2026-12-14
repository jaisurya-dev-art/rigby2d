# SPDX-License-Identifier: MIT OR Apache-2.0
"""Clipping masks: an inverse mask (4.3) keeps exactly what a normal mask cuts away, with UVs that
follow the texture, and inverse masks and physics scaleY modes are read from skeleton JSON."""

import json
import math
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(HERE, "..", "game"))

from rigby2d.clipping import Clipper  # noqa: E402
from rigby2d.reader import read_skeleton_json  # noqa: E402


def clipped(clipper, positions, uvs):
    p, uv, t = clipper.clip(positions, uvs, [0, 1, 2])
    area = 0.0
    for k in range(0, len(t), 3):
        a, b, c = t[k], t[k + 1], t[k + 2]
        area += abs((p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) - (p[2 * c] - p[2 * a]) * (p[2 * b + 1] - p[2 * a + 1])) / 2
    return area, p, uv


class InverseClipping(unittest.TestCase):
    def test_inverse_keeps_exactly_what_normal_cuts_away(self):
        seed = [7]

        def rand():
            seed[0] = (seed[0] * 1103515245 + 12345) % 2147483648
            return seed[0] / 2147483648.0

        for run in range(300):
            cx, cy = rand() * 40, rand() * 40
            n = 3 + int(rand() * 9)
            dent = rand() < 0.5
            mask = []
            for i in range(n):
                a = i / n * 2 * math.pi
                r = 20 + rand() * 30 * (0.3 if dent and i % 2 else 1)
                mask += [cx + math.cos(a) * r, cy + math.sin(a) * r]
            p = [rand() * 80 - 20 for _ in range(6)]
            whole = abs((p[2] - p[0]) * (p[5] - p[1]) - (p[4] - p[0]) * (p[3] - p[1])) / 2
            uvs = [0, 0, 1, 0, 0, 1]
            inside = clipped(Clipper(mask), p, uvs)[0]
            outside = clipped(Clipper(mask, True), p, uvs)[0]
            self.assertLessEqual(abs(inside + outside - whole), 1e-6 * max(1.0, whole), "run %d" % run)

    def test_uvs_follow_the_texture(self):
        area, p, uv = clipped(Clipper([20, 20, 40, 20, 40, 40, 20, 40], True), [0, 0, 100, 0, 0, 100], [0, 0, 1, 0, 0, 1])
        self.assertAlmostEqual(area, 4600, places=6)
        for i in range(len(p)):
            self.assertAlmostEqual(uv[i], p[i] / 100, places=9)

    def test_reads_inverse_masks_and_scale_y_modes(self):
        with open(os.path.join(REPO, "test", "fixtures", "clip-inverse.json"), encoding="utf-8") as f:
            sk = read_skeleton_json(json.load(f))
        masks = [a for s in sk.slots for a in s.attachments.values() if getattr(a, "inverse", False)]
        self.assertEqual(len(masks), 1)
        modes = sorted(c.data["scale_y"] for c in sk.constraints if isinstance(c.data, dict) and "scale_y" in c.data)
        self.assertEqual(modes, ["uniform", "volume"])


if __name__ == "__main__":
    unittest.main()
