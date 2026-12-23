#!/usr/bin/env python3
"""Decks, rivers and what carries the decks: python3 tools/nyc/test_bridges.py  (~20 s, needs the derived data of London and Paris)."""
import os, subprocess, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
# a city is chosen once per process (tilelib), so each city runs in its own
CODE = '''
import sys; sys.path.insert(0, %r)
import numpy as np, ground
c = ground.Context(); meshes, graph, info = ground.build_tile(c, %d, %d, debug=True); P = info["polys"]; T = P["T"]
by = {}
for m in meshes: by.setdefault(m.material, []).append(m.pos)
w = np.concatenate(by["water"]); k = np.concatenate(by["curb"])
under = P["road"].intersection(P["water"]).area
print("RESULT", round(float(w[:, 2].max()), 2), round(float(k[:, 2].min()), 2), round(under), int(np.isfinite(k).all()))
'''


class Bridges(unittest.TestCase):
    def tile(self, city, ix, iy):
        r = subprocess.run([sys.executable, "-c", CODE % (HERE, ix, iy)], env={**os.environ, "CITY": city}, capture_output=True, text=True)
        line = [l for l in r.stdout.splitlines() if l.startswith("RESULT")]; self.assertTrue(line, r.stderr[-800:])
        return [float(v) for v in line[0].split()[1:]]

    def test_westminster_bridge(self):
        water, low, under, finite = self.tile("london", 1, -4); self.assertTrue(finite)
        self.assertLess(water, -2.5, "the Thames lies below its banks"); self.assertLess(low, water, "piers and quay walls reach into the water")
        self.assertGreater(under, 200, "the river goes on under the bridge")


if __name__ == "__main__":
    unittest.main()
