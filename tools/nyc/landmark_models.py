#!/usr/bin/env python3
"""Landmarks and attractions placed by their real map position (landmark_sites.json: outlines from OpenStreetMap), each modelled from
its published dimensions and materials. Own geometry, no downloaded meshes. buildings.py injects them as items of a tile:

    SITES = {city: {site key: S(builder, ...)}}      the model stands on the site's outline (or on `size` around a point)

A site can replace what stood there before (`drop`: the extruded block of the same outline; `inside`: every building or part in it).
Every model says what a car can hit (k.hit); the rest is out of reach. Materials: k.stone (facade shader, masonry), k.glass (facade
shader, curtain wall), and the roof codes ROCK 0, TILES 1, SLATE 2, METAL 3, GLASS 4, COPPER 5, LIT 6 (floodlit at night).

    python3 tools/nyc/landmark_models.py --check                  # triangles, size and colliders of every model
"""
import json, math, os, sys

import numpy as np

import landmarks3d as L3
from landmarks3d import Frame, _emit, beam, bld_vec, ring_walls

HERE = os.path.dirname(os.path.abspath(__file__))
ROCK, TILES, SLATE, METAL, GLASS, COPPER, LIT = range(7)
PI = math.pi
# linear RGB
WHITE, LIME, SAND, GRANITE, DARK = (.62, .61, .58), (.50, .46, .38), (.52, .42, .28), (.36, .35, .33), (.05, .05, .055)
BRONZE, VERD, GOLD, STEEL, RED, BRICK = (.10, .075, .04), (.13, .27, .21), (.62, .40, .10), (.50, .52, .55), (.55, .035, .02), (.33, .10, .05)
WATER, GREEN, IRON = (.55, .62, .66), (.06, .16, .06), (.045, .05, .05)


class _Null:
    tris = 0
    def add(self, *a, **k): pass


class K:
    """Drawing helpers in the site's own frame: x along the long side, y across, z up (metres)."""
    def __init__(self, A, F, far, site):
        self.Fa, self.R, self.F, self.far, self.site, self.boxes = A["facade"], A["roof"], F, far, site, []
        self.hl, self.hw = F.hl, F.hw

    def P(self, q): return self.F.p(*q)
    def c(self, rgb): return np.array(rgb, np.float32)

    def hit(self, x0, x1, y0, y1, h=6.0):
        self.boxes.append((min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1), h))

    # ---- faces
    def quad(self, a, b, c, d, rgb, code=ROCK, both=False):
        q = [self.P(v) for v in (a, b, c, d)]
        _emit(self.R, [[q[0], q[1], q[2]], [q[0], q[2], q[3]]], self.c(rgb), code)
        if both: _emit(self.R, [[q[2], q[1], q[0]], [q[3], q[2], q[0]]], self.c(rgb), code)

    def tri(self, a, b, c, rgb, code=ROCK, both=False):
        q = [self.P(v) for v in (a, b, c)]; _emit(self.R, [q], self.c(rgb), code)
        if both: _emit(self.R, [q[::-1]], self.c(rgb), code)

    def loft(self, rings, rgb, code=ROCK, bld=None, cap=True, bottom=False, both=False):
        """skin between rings of local points (counter-clockwise from above, bottom to top)"""
        W = [[self.P(v) for v in r] for r in rings]
        if bld is not None: ring_walls(self.Fa, W, self.c(rgb), bld)
        else:
            for a, b in zip(W[:-1], W[1:]):
                a, b = np.asarray(a), np.asarray(b); a1, b1 = np.roll(a, -1, 0), np.roll(b, -1, 0)
                T = np.concatenate([np.stack([a, a1, b1], 1), np.stack([a, b1, b], 1)]); _emit(self.R, T, self.c(rgb), code)
                if both: _emit(self.R, T[:, ::-1], self.c(rgb), code)
        cc = code if bld is None else ROCK
        if cap: self._fan(W[-1], self.c(rgb) * .92, cc)
        if bottom: self._fan(W[0][::-1], self.c(rgb) * .6, cc)

    def _fan(self, W, rgb, code):
        W = np.asarray(W); m = np.repeat(W.mean(0)[None], len(W), 0); _emit(self.R, np.stack([m, W, np.roll(W, -1, 0)], 1), rgb, code)

    # ---- solids
    def box(self, x0, x1, y0, y1, z0, z1, rgb, code=ROCK, bld=None, top=None):
        """box; `top` = (dx, dy) shrinks the top on every side (a tapering block)"""
        x0, x1, y0, y1 = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1); d = top or (0, 0)
        r = lambda z, dx, dy: [(x0 + dx, y0 + dy, z), (x1 - dx, y0 + dy, z), (x1 - dx, y1 - dy, z), (x0 + dx, y1 - dy, z)]
        self.loft([r(z0, 0, 0), r(z1, *d)], rgb, code, bld, bottom=z0 > .3)

    def stone(self, x0, x1, y0, y1, z0, z1, rgb=LIME, **k): self.box(x0, x1, y0, y1, z0, z1, rgb, bld=bld_vec(6, max(z1, 6)), **k)

    def steps(self, r, h, n, rgb=LIME, sides=4, step=.8, x=0, y=0, z=0):
        for i in range(n):
            q = r - i * step; self.cyl([(q, z + h * i / n), (q, z + h * (i + 1) / n)], rgb, n=sides, x=x, y=y, cap=True, turn=PI / 4 if sides == 4 else 0)

    def cyl(self, prof, rgb, code=ROCK, n=16, x=0, y=0, bld=None, cap=True, turn=0.0, ry=1.0, both=False, bottom=False):
        """surface of revolution, prof = [(radius, z), ...] bottom to top; ry squashes it across"""
        a = np.arange(n) * 2 * PI / n + turn
        self.loft([[(x + max(r, 2e-3) * math.cos(t), y + ry * max(r, 2e-3) * math.sin(t), z) for t in a] for r, z in prof], rgb, code, bld, cap and prof[-1][0] > .02, bottom, both)

    def ball(self, x, y, z, r, rgb, code=ROCK, rz=None, n=10, m=6, ry=1.0):
        rz = r if rz is None else rz
        if self.far: n, m = min(n, 6), min(m, 4)
        self.cyl([(r * math.cos(t), z + rz * math.sin(t)) for t in np.linspace(-PI / 2, PI / 2, m + 1)], rgb, code, n, x, y, cap=False, ry=ry)

    def beam(self, a, b, w, rgb, code=ROCK, w1=None): beam(self.R, self.P(a), self.P(b), w, self.c(rgb), code, w1)

    def tube(self, pts, w, rgb, code=METAL, w1=None):
        n = len(pts) - 1
        for i in range(n):
            f = lambda j: w if w1 is None else w + (w1 - w) * j / n
            self.beam(pts[i], pts[i + 1], f(i), rgb, code, f(i + 1))

    # ---- parts of monuments
    def figure(self, x, y, z, h, rgb=BRONZE, code=COPPER, arm=0, wings=False):
        """standing robed figure, h tall; arm = +1 / -1 raises one arm to that side"""
        s = h / 1.8
        if self.far: return self.cyl([(.28 * s, z), (.22 * s, z + 1.4 * s), (.10 * s, z + 1.8 * s)], rgb, code, 5, x, y)
        self.cyl([(.30 * s, z), (.24 * s, z + .5 * s), (.20 * s, z + 1.0 * s), (.25 * s, z + 1.35 * s), (.20 * s, z + 1.48 * s), (.07 * s, z + 1.53 * s)], rgb, code, 8, x, y, ry=.75)
        self.ball(x, y, z + 1.67 * s, .115 * s, rgb, code, .14 * s, 8, 4)
        for sd in (-1, 1):
            a = (x + sd * .23 * s, y, z + 1.38 * s)
            b = (x + sd * .62 * s, y, z + 1.85 * s) if arm == sd else (x + sd * .33 * s, y + .10 * s, z + .85 * s)
            self.beam(a, b, .11 * s, rgb, code)
            if wings:
                self.tri((x + sd * .1 * s, y - .12 * s, z + 1.4 * s), (x + sd * .95 * s, y - .35 * s, z + 2.05 * s), (x + sd * .55 * s, y - .3 * s, z + .75 * s), rgb, code, both=True)

    def beast(self, x, y, z, L, rgb=BRONZE, code=COPPER, d=1, lying=False, mane=0.0, neck=.42, rider=False, tail=True):
        """four-legged animal along x, facing d; mane > 0 = lion, neck = how high the head is carried (horse .42, bull .05)"""
        b = z + (.12 if lying else .46) * L; X = lambda f: x + d * f * L
        pr = [(-.42, .06), (-.36, .15), (-.1, .15), (.18, .17), (.36, .13), (.42, .05)]
        ring = lambda f, r: [(X(f), y + r * L * math.cos(t) * .85, b + .12 * L + r * L * math.sin(t)) for t in np.arange(8) * PI / 4]
        for (f0, r0), (f1, r1) in zip(pr[:-1], pr[1:]):
            q0, q1 = ring(f0, r0), ring(f1, r1); cen = self.P((X((f0 + f1) / 2), y, b + .12 * L))
            for i in range(8): L3._quads(self.R, *[np.array([self.P(v)]) for v in (q0[i], q0[(i + 1) % 8], q1[(i + 1) % 8], q1[i])], self.c(rgb), code, centre=cen)
        hd = (X(.62), y, b + .16 * L + neck * L); self.beam((X(.3), y, b + .16 * L), hd, .19 * L, rgb, code, .12 * L); self.beam(hd, (X(.70 if mane else .80), y, hd[2] - (.04 if mane else .07) * L), (.19 if mane else .14) * L, rgb, code, (.15 if mane else .08) * L)
        if mane: self.ball(X(.50), y, b + .15 * L + neck * .6 * L, mane * L, rgb, code, n=8, m=5)
        for f, s in ((-.32, -1), (-.32, 1), (.28, -1), (.28, 1)):
            if lying: self.beam((X(f), y + s * .13 * L, z + .05 * L), (X(f + .28), y + s * .13 * L, z + .05 * L), .09 * L, rgb, code)
            else: self.beam((X(f), y + s * .09 * L, b + .06 * L), (X(f + .02), y + s * .09 * L, z), .10 * L, rgb, code, .055 * L)
        if tail: self.beam((X(-.4), y, b + .18 * L), (X(-.55), y, b - .12 * L), .05 * L, rgb, code)
        if rider: self.figure(x, y, b + .12 * L, .80 * L, rgb, code, arm=1)

    def quadriga(self, x, y, z, s, rgb=VERD, turn=1):
        """four horses abreast drawing a chariot, facing +/-y, s = width"""
        F = self.F; G = Frame.__new__(Frame); G.c = F.c + F.ex * x + F.ey * y; G.ex, G.ey, G.hl, G.hw = F.ey * turn, -F.ex * turn, 1, 1; self.F = G
        for i in range(4): self.beast(.25 * s, (i - 1.5) * .25 * s, z, .42 * s, rgb)
        self.box(-.42 * s, -.08 * s, -.16 * s, .16 * s, z + .08 * s, z + .30 * s, rgb, COPPER); self.figure(-.25 * s, 0, z + .16 * s, .62 * s, rgb, wings=True); self.F = F

    def basin(self, r, rgb=LIME, h=.7, n=28, x=0, y=0, z=0):
        self.cyl([(r, z), (r, z + h)], rgb, n=n, x=x, y=y, cap=False); self.cyl([(r - .45, z + h), (r - .45, z + h - .25)], rgb, n=n, x=x, y=y, cap=False, both=True)
        a = np.arange(n) * 2 * PI / n; ring = lambda q, zz: [(x + q * math.cos(t), y + q * math.sin(t), zz) for t in a]
        self.loft([ring(r, z + h), ring(r - .45, z + h + .001)], rgb, cap=False); self._fan([self.P(v) for v in ring(r - .45, z + h - .2)], self.c((.05, .10, .12)), GLASS)

    def jet(self, x, y, z, h, w=.5, dx=0, dy=0):
        """water jet: rises to h and falls dx, dy away"""
        if self.far: return
        p = [(x + dx * t, y + dy * t, z + h * 4 * t * (1 - t) if (dx or dy) else z + h * t) for t in np.linspace(0, 1, 6)]
        self.tube(p, w * .5, WATER, GLASS, w)

    def arch_wall(self, x0, x1, y0, y1, z1, opens, rgb, z0=0.0):
        """wall block with round-topped openings through y: opens = [(centre x, half width, springing z)] (half width 0 height arc = flat: use -hw)"""
        bld = bld_vec(6, z1); q = lambda pts: L3.ring_walls(self.Fa, [[self.P(pts[0]), self.P(pts[1])], [self.P(pts[3]), self.P(pts[2])]], self.c(rgb), bld, close=False)
        x = x0
        for cx, hw, sp in sorted(opens) + [(None, 0, 0)]:
            e = x1 if cx is None else cx - abs(hw)
            if e - x > .02: self.box(x, e, y0, y1, z0, z1, rgb, bld=bld); self.hit(x, e, y0, y1, 9)
            if cx is None: break
            n = 1 if hw < 0 else 6; w = abs(hw); X = [cx - w + 2 * w * i / n for i in range(n + 1)]; Z = [sp + (0 if hw < 0 else math.sqrt(max(w * w - (v - cx) ** 2, 0))) for v in X]
            for a, b, za, zb in zip(X[:-1], X[1:], Z[:-1], Z[1:]):
                q([(a, y0, za), (b, y0, zb), (b, y0, z1), (a, y0, z1)]); q([(b, y1, zb), (a, y1, za), (a, y1, z1), (b, y1, z1)])
                self.quad((a, y1, za), (b, y1, zb), (b, y0, zb), (a, y0, za), np.array(rgb) * .7); self.quad((a, y0, z1), (b, y0, z1), (b, y1, z1), (a, y1, z1), np.array(rgb) * .9)
            x = cx + w

    def cornice(self, hl, hw, z, h=1.0, o=.6, rgb=LIME): self.stone(-hl - o, hl + o, -hw - o, hw + o, z, z + h, rgb)

    def pediment(self, x0, x1, y0, y1, z, h, rgb=LIME, code=SLATE):
        """gable roof with its ridge along x, the pediments at both ends"""
        m = (y0 + y1) / 2
        self.quad((x0, y0, z), (x1, y0, z), (x1, m, z + h), (x0, m, z + h), rgb, code); self.quad((x1, y1, z), (x0, y1, z), (x0, m, z + h), (x1, m, z + h), rgb, code)
        self.tri((x0, y1, z), (x0, y0, z), (x0, m, z + h), rgb); self.tri((x1, y0, z), (x1, y1, z), (x1, m, z + h), rgb)

    def hip(self, x0, x1, y0, y1, z, h, rgb, code=TILES, lift=.6, over=1.5, ridge=.55):
        """East Asian hipped roof: concave slopes, upturned corners, raised ridge"""
        x0 -= over; x1 += over; y0 -= over; y1 += over; mx, my = (x0 + x1) / 2, (y0 + y1) / 2; R = []
        for t in (0, .33, .66, 1.0):
            sx, sy = 1 - t * (1 - ridge), 1 - t * .97; zz = z + h * t ** 1.45; hx, hy = (x1 - x0) / 2 * sx, (y1 - y0) / 2 * sy; e = lift * (1 - t) ** 2
            R.append([(mx - hx, my - hy, zz + e), (mx, my - hy, zz), (mx + hx, my - hy, zz + e), (mx + hx, my, zz), (mx + hx, my + hy, zz + e), (mx, my + hy, zz), (mx - hx, my + hy, zz + e), (mx - hx, my, zz)])
        self.loft(R, rgb, code, bottom=True); self.beam((mx - (x1 - x0) / 2 * ridge, my, z + h + .2), (mx + (x1 - x0) / 2 * ridge, my, z + h + .2), .5, np.array(rgb) * .7)

    def dome(self, x, y, z, r, h, rgb, code=COPPER, n=20, lantern=0.0, ribs=0, m=6):
        T = np.linspace(0, PI / 2 * (.93 if lantern else 1), m + 1); self.cyl([(r * math.cos(t), z + h * math.sin(t)) for t in T], rgb, code, n, x, y)
        for i in range(ribs):
            a = 2 * PI * i / ribs; self.tube([(x + 1.01 * r * math.cos(t) * math.cos(a), y + 1.01 * r * math.cos(t) * math.sin(a), z + 1.01 * h * math.sin(t)) for t in T], .35, np.array(rgb) * 1.25, METAL)
        if lantern: self.cyl([(.13 * r, z + h * .99), (.13 * r, z + h + lantern * .6), (.01, z + h + lantern)], np.array(rgb) * 1.1, code, 8, x, y)

    def text(self, s, x, z, h, y=0, t=.45, rgb=WHITE, gap=.28, code=LIT, colours=None, step=1.0):
        """block letters standing along x, readable from -y"""
        w = h * .62; b = h * .17
        G = {"T": [(0, 1, .83, 1), (.36, .64, 0, .83)], "O": [(0, .25, 0, 1), (.75, 1, 0, 1), (.25, .75, .83, 1), (.25, .75, 0, .17)], "L": [(0, .27, 0, 1), (.27, 1, 0, .17)],
             "E": [(0, .27, 0, 1), (.27, 1, .83, 1), (.27, .85, .42, .58), (.27, 1, 0, .17)], "R": [(0, .25, 0, 1), (.25, .8, .83, 1), (.75, 1, .5, .9), (.25, .8, .42, .56)], "N": [(0, .25, 0, 1), (.75, 1, 0, 1)], "I": [(.34, .66, 0, 1)],
             "S": [(0, 1, .83, 1), (0, .25, .58, .83), (0, 1, .42, .58), (.75, 1, .17, .42), (0, 1, 0, .17)], "H": [(0, .25, 0, 1), (.75, 1, 0, 1), (.25, .75, .42, .58)], "U": [(0, .25, 0, 1), (.75, 1, 0, 1), (.25, .75, 0, .17)],
             "B": [(0, .25, 0, 1), (.25, .8, .83, 1), (.25, .8, .42, .58), (.25, .8, 0, .17), (.8, 1, .08, .45), (.8, 1, .55, .92)], "Y": [(0, .25, .5, 1), (.75, 1, .5, 1), (0, 1, .42, .56), (.37, .63, 0, .42)],
             "A": [(0, .25, 0, 1), (.75, 1, 0, 1), (.25, .75, .83, 1), (.25, .75, .38, .54)]}
        for i, ch in enumerate(s):
            X = x + i * (w + gap * h) * step; c = colours[i % len(colours)] if colours else rgb
            for a0, a1, c0, c1 in G.get(ch, []): self.box(X + a0 * w, X + a1 * w, y - t / 2, y + t / 2, z + c0 * h, z + c1 * h, c, code)
            if ch in "NR": self.beam((X + .2 * w, y, z + (.92 if ch == "N" else .45) * h), (X + .85 * w, y, z + .06 * h), b, c, code)
            if ch == "V":
                for q in (.1, .9): self.beam((X + q * w, y, z + .97 * h), (X + .5 * w, y, z + .06 * h), b, c, code)
        self.hit(x, x + len(s) * (w + gap * h) * step, y - .6, y + .6, h)


# ================================================================================================ arches and gates
def wsq_arch(k):                     # Washington Square Arch: Tuckahoe marble, 23.5 m high, 9.1 m opening, 14.3 m clear
    k.arch_wall(-9.2, 9.2, -3, 3, 17.2, [(0, 4.57, 9.75)], WHITE); k.cornice(9.2, 3, 17.2, 1.2, .8, WHITE); k.stone(-8.6, 8.6, -2.6, 2.6, 18.4, 22.6, WHITE); k.cornice(8.6, 2.6, 22.6, .9, .4, WHITE)
    for s in (-1, 1):
        for y in (-3.6, 3.6): k.stone(s * 5.6, s * 8.4, y - .7, y + .7, 0, 2.6, WHITE); k.figure(s * 7, y, 2.6, 3.6, WHITE, ROCK)

def wellington(k):                   # Wellington Arch: Portland stone, Corinthian columns, the bronze quadriga on top (28 m)
    k.arch_wall(-k.hl, k.hl, -6, 6, 13.4, [(0, 3.1, 7.6)], WHITE); k.cornice(k.hl, 6, 13.4, 1.4, .8, WHITE); k.stone(-k.hl + 2, k.hl - 2, -5, 5, 14.8, 18.6, WHITE); k.stone(-4, 4, -3.5, 3.5, 18.6, 20.2, WHITE)
    for y in (-6.7, 6.7):
        for x in (-8.6, -4.6, 4.6, 8.6): k.cyl([(.62, 0), (.62, 1.2), (.52, 1.2), (.46, 12.4), (.75, 13.4)], WHITE, n=10, x=x, y=y)
    k.quadriga(0, 0, 20.2, 9.5, BRONZE)

def st_denis(k):                     # Porte Saint-Denis: 24.65 m, one 8 m arch 15.4 m high, obelisk reliefs
    k.arch_wall(-12.3, 12.3, -2.5, 2.5, 20.6, [(-8.6, 1.0, 3.0), (0, 4.0, 11.4), (8.6, 1.0, 3.0)], LIME); k.cornice(12.3, 2.5, 20.6, 1.1, .8); k.stone(-12, 12, -2.3, 2.3, 21.7, 24.65)
    for s in (-1, 1):
        for y in (-2.65, 2.65): k.box(s * 7.0, s * 10.2, y - .3, y + .3, 5.2, 19.6, SAND, top=(1.2, 0))

def st_martin(k):                    # Porte Saint-Martin: 18 m, three arches
    k.arch_wall(-9, 9, -2.3, 2.3, 14.4, [(-6.4, 1.2, 4.2), (0, 2.65, 7.8), (6.4, 1.2, 4.2)], LIME); k.cornice(9, 2.3, 14.4, .9, .7); k.stone(-8.7, 8.7, -2.1, 2.1, 15.3, 18)

def arc_triomf(k):                   # Arc de Triomf, Barcelona: red brick, 30 m, neo-Mudejar, crowned pinnacles
    k.arch_wall(-14.4, 14.4, -5, 5, 21.5, [(0, 5.6, 9.4)], BRICK); k.cornice(14.4, 5, 21.5, 1.0, .9, SAND); k.box(-13.8, 13.8, -4.6, 4.6, 22.5, 26.5, BRICK, bld=bld_vec(6, 26)); k.cornice(13.8, 4.6, 26.5, .8, .5, SAND)
    k.stone(-14.6, 14.6, -5.2, 5.2, 16.4, 17.2, SAND)
    for x in (-13, -7.6, 7.6, 13):
        for y in (-5.3, 5.3): k.cyl([(1.0, 0), (1.0, 27.3), (1.25, 27.6), (1.25, 28.4), (.9, 28.6), (.75, 29.8), (.1, 30.6)], BRICK if abs(x) > 8 else SAND, n=8, x=x, y=y)

def augusta(k):                      # Arco da Rua Augusta: 6 columns, clock side, the crowning group of Glory (about 30 m)
    k.arch_wall(-k.hl, k.hl, -k.hw + 1.4, k.hw - 1.4, 17.5, [(0, 4.2, 9.2)], WHITE)
    for x in (-8.2, -5.8, 5.8, 8.2):
        k.cyl([(.95, 0), (.95, 2.6), (.75, 2.6), (.65, 14.6), (1.0, 15.8)], WHITE, n=10, x=x, y=-k.hw + .6); k.cyl([(.95, 0), (.95, 2.6), (.75, 2.6), (.65, 14.6), (1.0, 15.8)], WHITE, n=10, x=x, y=k.hw - .6)
        if abs(x) < 7: k.figure(x * 1.2, -k.hw + 1.2, 18.6, 3.2, WHITE, ROCK)
    k.cornice(k.hl, k.hw, 17.5, 1.1, .3, WHITE); k.stone(-5.2, 5.2, -4, 4, 18.6, 22.6, WHITE); k.stone(-2.6, 2.6, -2, 2, 22.6, 24.2, WHITE); k.figure(0, 0, 24.2, 6.6, WHITE, ROCK, 1); k.figure(-2.8, 0, 22.6, 4.2, WHITE, ROCK); k.figure(2.8, 0, 22.6, 4.2, WHITE, ROCK)

def alcala(k):                       # Puerta de Alcala: granite, three round arches between two flat-headed ones, 19.5 m + trophies
    H = 14.6; k.arch_wall(-k.hl, k.hl, -5.2, 5.2, H, [(-16.4, -1.9, 6.6), (-9.2, 2.4, 7.4), (0, 2.6, 7.6), (9.2, 2.4, 7.4), (16.4, -1.9, 6.6)], GRANITE); k.cornice(k.hl, 5.2, H, 1.3, .7, WHITE)
    for x in (-19.6, -13.2, -5.4, -4.0, 4.0, 5.4, 13.2, 19.6):
        for y in (-5.7, 5.7): k.cyl([(.7, 0), (.7, 1.8), (.58, 1.8), (.52, 13.2), (.85, 14.6)], WHITE, n=10, x=x, y=y)
    k.stone(-5.6, 5.6, -4, 4, H + 1.3, 19.4, GRANITE); k.pediment(-5.6, 5.6, -4, 4, 19.4, 1.6, WHITE)
    for x in (-18, -12.5, 12.5, 18): k.figure(x, 0, H + 1.3, 3.0, WHITE, ROCK)
    k.figure(0, -1, 20.6, 1.8, WHITE, ROCK)

def torii(k):                        # Meiji Jingu Otorii: cypress, 12 m high, 17.1 m wide, 9.1 m between the posts
    w = (.20, .11, .055)
    for s in (-1, 1): k.cyl([(.62, 0), (.5, 10.2)], w, n=12, x=s * 4.75); k.hit(s * 4.75 - .6, s * 4.75 + .6, -.6, .6)
    k.beam((-6.4, 0, 8.2), (6.4, 0, 8.2), .75, w)
    for (z, h, d) in ((10.2, .7, 0), (10.9, .75, .35)):
        for s in (-1, 1): k.beam((0, 0, z + h / 2), (s * (8.2 + d), 0, z + h / 2 + .45), h, w)
    k.box(-.45, .45, -.25, .25, 8.6, 10.2, w)

def paifang(k, posts=(-7, -3, 3, 7), roof=(.05, .28, .20), z=5.0, pil=RED, top=2.4):
    """Chinese gate: posts, painted beams, a tiled roof over each bay, the middle one highest"""
    for x in posts: k.box(x - .45, x + .45, -.45, .45, 0, z + (1.6 if abs(x) < abs(posts[0]) else 0), pil); k.box(x - .8, x + .8, -.8, .8, 0, 1.2, GRANITE); k.hit(x - .8, x + .8, -.8, .8)
    for a, b in zip(posts[:-1], posts[1:]):
        m = abs(a + b) < 1; zz = z + (1.6 if m else 0); k.box(a, b, -.35, .35, zz - .9, zz, (.04, .16, .30)); k.box(a, b, -.4, .4, zz, zz + .5, GOLD, METAL); k.hip(a, b, -1.0, 1.0, zz + .5, top * (1.2 if m else 1), roof, over=1.1)

def dragon_gate(k):                  # Dragon Gate, Grant Avenue: three portals, green tiles, gold dragons, stone lions
    paifang(k, (-7.2, -3.4, 3.4, 7.2))
    for s in (-1, 1): k.tube([(s * 3.4, 0, 9.6), (s * 2.2, 0, 10.2), (s * 1.2, 0, 9.7), (s * .5, 0, 10.4)], .35, GOLD); k.box(s * 9.2 - .8, s * 9.2 + .8, -.8, .8, 0, 1.1, GRANITE); k.beast(s * 9.2, 0, 1.1, 1.5, WHITE, ROCK, mane=.25); k.hit(s * 9.2 - .8, s * 9.2 + .8, -.8, .8)

def la_dragons(k):                   # Chinatown Gateway, Los Angeles: two golden dragons facing across the street, 13 m
    for s in (-1, 1):
        k.box(s * 12.2 - .8, s * 12.2 + .8, -1, 1, 0, 8.4, (.40, .42, .44), METAL); k.hit(s * 12.2 - .9, s * 12.2 + .9, -1, 1)
        p = [(s * 12.6, 0, 8.8), (s * 11, 0, 10.6), (s * 9, 0, 9.6), (s * 7, 0, 11.2), (s * 5, 0, 10.0), (s * 3.2, 0, 11.6), (s * 1.6, 0, 11.3)]; k.tube(p, 1.0, GOLD, LIT, .7); k.beam((s * 1.8, 0, 11.4), (s * .6, 0, 10.9), 1.0, GOLD, LIT, .5)
        for q in p[1:-1]: k.tri((q[0] - .4, 0, q[2] + .4), (q[0] + .4, 0, q[2] + .4), (q[0], 0, q[2] + 1.3), RED, both=True)
    k.beam((-12.2, 0, 8.2), (12.2, 0, 8.2), .8, (.40, .42, .44), METAL); k.ball(0, 0, 11.4, .6, (.8, .75, .5), LIT)

def kabuki_gate(k):                  # Kabukicho Ichibangai: the red neon street arch
    for s in (-1, 1): k.box(s * 5.2 - .3, s * 5.2 + .3, -.4, .4, 0, 8.6, RED, LIT); k.hit(s * 5.2 - .4, s * 5.2 + .4, -.4, .4)
    k.box(-5.5, 5.5, -.4, .4, 6.4, 9.0, RED, LIT); k.box(-4.6, 4.6, -.46, .46, 6.8, 8.6, (.8, .75, .6), LIT)
    for i in range(6): k.box(-4.2 + i * 1.45, -3.1 + i * 1.45, -.5, .5, 7.1, 8.3, RED, LIT)
    for s in (-1, 1): k.tube([(s * 5.5, 0, 9.0), (s * 3, 0, 9.9), (0, 0, 10.3)], .3, (.8, .6, .1), LIT)


# ================================================================================================ columns, obelisks, statues
def _hitr(k, r, h=6): k.hit(-r, r, -r, r, h)

# simple outlines of common signs (x -.5..5, z 0..1): sun disc, reed leaf, mouth, water, bread, basket, bolt, house, bird, ankh, stool, feather
_disc = [(.42 * math.cos(t), .5 + .42 * math.sin(t)) for t in np.linspace(0, 2 * PI, 9)[:-1]]
_box = lambda x0, x1, z0, z1: [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
SIGNS = [[_disc], [[(-.06, 0), (.06, 0), (.2, .55), (.08, 1), (-.12, .6)]], [[(-.5, .5), (0, .34), (.5, .5), (0, .66)]],
         [[(-.5 + i * .25, .42 + .16 * (i % 2)), (-.25 + i * .25, .58 - .16 * (i % 2)), (-.25 + i * .25, .7 - .16 * (i % 2)), (-.5 + i * .25, .54 + .16 * (i % 2))] for i in range(4)],
         [[(-.3, .3), (.3, .3), (.2, .55), (0, .64), (-.2, .55)]], [[(-.5, .6), (-.3, .36), (.3, .36), (.5, .6)]], [_box(-.5, .5, .45, .55), _box(-.12, .12, .36, .64)],
         [_box(-.45, .45, .7, .82), _box(-.45, -.33, .2, .7), _box(.33, .45, .2, .7)], [[(-.45, .3), (.05, .22), (.3, .62), (.12, .8), (-.05, .55)], _box(.0, .06, 0, .24), [(.12, .74), (.4, .78), (.3, .92), (.14, .92)]],
         [_box(-.06, .06, 0, .55), _box(-.3, .3, .5, .6), [(-.05, .6), (.05, .6), (.2, .82), (0, 1), (-.2, .82)]], [_box(-.3, .3, .3, .75)], [[(-.05, 0), (.05, 0), (.22, .7), (.1, .96), (-.06, .9)]]]

def inscription(k, z0, z1, w0, w1, rgb, cols=3, pitch=.78):
    """columns of carved signs between ruled lines on the four faces of a tapering shaft (typical signs, not the monument's text)"""
    if k.far: return
    rng, n = np.random.default_rng(7), int((z1 - z0 - .8) / pitch)
    for f in range(4):
        def at(u, z):                                               # u = -1..1 across the face
            r = (w0 + (w1 - w0) * (z - z0) / (z1 - z0)) / 2; a, b = u * r, -(r + .012)
            for _ in range(f): a, b = -b, a
            return (a, b, z)
        put = lambda pts: [k.tri(at(*pts[0]), at(*pts[i]), at(*pts[i + 1]), rgb) for i in range(1, len(pts) - 1)]
        cw = 1.8 / cols
        for c in range(cols + 1):
            u = -.9 + c * cw; put([(u - .012, z0 + .3), (u + .012, z0 + .3), (u + .012, z1 - .3), (u - .012, z1 - .3)])
        for c in range(cols):
            for i in range(n):
                z = z0 + .5 + i * pitch; two = rng.random() < .4
                for half in ((-.24, .24) if two else (0,)):
                    s = SIGNS[rng.integers(len(SIGNS))]; m = -1 if c == cols - 1 else 1
                    for poly in s:
                        q = [(-.9 + (c + .5) * cw + (half + x * m * (.42 if two else .7)) * cw, z + y * pitch * (.62 if two else .84)) for x, y in poly]
                        put(q if m > 0 else q[::-1])

def obelisk(k, h=22.9, base=9.1, w=2.5, rgb=(.37, .27, .215), tip=GOLD, ped=GRANITE, signs=True):     # Luxor Obelisk: 23 m red granite on a 9 m pedestal, gilded tip
    k.steps(5.2, 1.2, 3, ped); k.stone(-2.6, 2.6, -2.6, 2.6, 1.2, 5.2, ped); k.stone(-1.9, 1.9, -1.9, 1.9, 5.2, base, ped); _hitr(k, 3.4)
    k.box(-w / 2, w / 2, -w / 2, w / 2, base, base + h - 1.6, rgb, top=(w * .16, w * .16));
    if signs: inscription(k, base, base + h - 1.6, w, w * .68, tuple(v * .5 for v in rgb))
    q = w * .34; k.box(-q, q, -q, q, base + h - 1.6, base + h, tip, LIT, top=(q - .02, q - .02))

def restauradores(k):                # Monumento aos Restauradores: 30 m obelisk, bronze Victory and Independence at its foot
    k.steps(7, 1.5, 3, WHITE); obelisk(k, 21.5, 8.5, 2.6, WHITE, WHITE, WHITE, signs=False); k.figure(0, -3.4, 5.2, 3.6, BRONZE, arm=1, wings=True); k.figure(0, 3.4, 5.2, 3.6, BRONZE, arm=1, wings=True)

def column(k, H=44.3, r=1.8, base=5.6, ped=7.0, rgb=(.13, .17, .12), code=COPPER, fig=3.8, prgb=None, steps=2, spiral=True, frgb=None, square=True):
    """triumphal column: stepped base, pedestal, shaft with a spiral band, capital, figure; H = to the top of the figure"""
    prgb = prgb or rgb; k.steps(base * .95, 1.0, steps, GRANITE); zp = ped; t = H - fig
    k.stone(-base * .42, base * .42, -base * .42, base * .42, 1.0, zp, prgb); k.cornice(base * .42, base * .42, zp, .5, .35, prgb); _hitr(k, base * .62)
    k.cyl([(r * 1.25, zp + .5), (r * 1.25, zp + 1.3), (r, zp + 1.6), (r * .86, t - 2.4), (r * 1.25, t - 1.2)], rgb, code, 16); k.box(-r * 1.35, r * 1.35, -r * 1.35, r * 1.35, t - 1.2, t - .5, prgb, code)
    if spiral and not k.far:
        n = 14 * 12; k.tube([(1.03 * (r - .14 * r * i / n) * math.cos(i * PI / 6), 1.03 * (r - .14 * r * i / n) * math.sin(i * PI / 6), zp + 1.8 + (t - zp - 4.6) * i / n) for i in range(n + 1)], .22, np.array(rgb) * 1.3, code)
    k.cyl([(r * .55, t - .5), (r * .5, t)], prgb, code, 10); k.figure(0, 0, t, fig, frgb or BRONZE, COPPER, arm=1)

vendome = lambda k: column(k)                                                             # Vendome Column: cast bronze of cannons, 44.3 m
monument_fire = lambda k: (column(k, 61.6, 2.3, 9.4, 12.2, WHITE, ROCK, .1, WHITE, spiral=False), k.cyl([(.6, 58.5), (1.3, 60.2), (.9, 61), (1.5, 62.3), (.1, 63.4)], GOLD, LIT, 10))   # the Monument: urn of gilded fire
columbus = lambda k: column(k, 23.2, .85, 6.0, 5.2, (.45, .42, .38), ROCK, 4.2, (.45, .42, .38), 3, False, WHITE)      # Columbus Circle: 23 m, marble figure
colon = lambda k: column(k, 20.0, 1.0, 5.6, 6.5, WHITE, ROCK, 3.0, WHITE, 3, True, WHITE)                               # Plaza de Colon: neo-Gothic column
dewey = lambda k: column(k, 29.5, .95, 6.2, 4.6, (.48, .46, .42), ROCK, 3.7, (.48, .46, .42), 2, False)                 # Dewey Monument, Union Square: Victory on 29 m
dpedro = lambda k: column(k, 27.5, .95, 7.5, 6.0, WHITE, ROCK, 3.0, WHITE, 3, False)                                    # Column of Pedro IV, Rossio

def pombal(k):                       # Marques de Pombal: 40 m, the Marquis with a lion at his side
    column(k, 36, 1.9, 13, 13, WHITE, ROCK, .1, WHITE, 3, False); k.box(-2.8, 2.8, -2.8, 2.8, 35, 36.6, WHITE); k.figure(-.6, 0, 36.6, 5.4, BRONZE); k.beast(1.5, .6, 36.6, 3.0, BRONZE, mane=.2, neck=.12)
    for s in (-1, 1): k.figure(s * 6.4, 0, 1, 3.4, WHITE, ROCK); k.beast(0, s * 6.6, 1, 3.6, WHITE, ROCK)

def nat_monument(k):                 # Nationaal Monument, Dam: 22 m travertine-white cone, figures, two lions
    k.steps(9.5, 1.5, 5, (.55, .53, .48), 24, 1.1); k.cyl([(1.9, 1.5), (1.7, 8), (1.35, 16), (.95, 21.6), (.2, 22.2)], WHITE, n=20); _hitr(k, 4); k.figure(0, -2.0, 2.2, 3.4, WHITE, ROCK)
    for s in (-1, 1): k.figure(s * 1.9, -1.6, 2.0, 3.0, WHITE, ROCK); k.stone(s * 5.5 - 1, s * 5.5 + 1, -5.6, -3.6, 1.0, 2.6, WHITE); k.beast(s * 5.5, -4.6, 2.6, 2.4, WHITE, ROCK, d=s, lying=True, mane=.2, neck=.3)
    k.loft([[(x, 7 + .6 * abs(x) * -.12, 0) for x in (-7, 7)] + [(7, 7.6, 0), (-7, 7.6, 0)], [(-7, 6.2, 3.2), (7, 6.2, 3.2), (7, 6.8, 3.2), (-7, 6.8, 3.2)]], WHITE)

def victoria(k):                     # Victoria Memorial: 25 m white marble, steps, four bronze lions, the gilded winged Victory
    k.steps(k.hl + 5, 1.5, 3, WHITE, 28, 1.6); k.cyl([(5.2, 1.5), (5.0, 5.5), (4.0, 5.9)], WHITE, n=20); k.stone(-2.6, 2.6, -2.6, 2.6, 5.5, 12.5, WHITE); k.cornice(2.6, 2.6, 12.5, .6, .4, WHITE); k.cyl([(1.8, 13.1), (1.3, 17.6), (1.9, 18.4)], WHITE, n=12)
    k.figure(0, -3.2, 5.6, 5.6, WHITE, ROCK); k.ball(0, 0, 19.3, 1.0, GOLD, LIT); k.figure(0, 0, 20.0, 5.0, GOLD, LIT, 1, True); _hitr(k, 6.5)
    for a in range(4):
        x, y = 9.6 * math.cos(PI / 4 + a * PI / 2), 9.6 * math.sin(PI / 4 + a * PI / 2); k.stone(x - 1.4, x + 1.4, y - 1, y + 1, 1.5, 3.4, WHITE); k.beast(x, y, 3.4, 3.2, BRONZE, mane=.18, d=1 if x > 0 else -1); k.figure(x + .2, y + 1.2, 3.4, 2.6, BRONZE)

def eros(k):                         # Shaftesbury Memorial Fountain: bronze basins, aluminium winged archer on one foot (about 11 m)
    k.steps(5.6, 1.1, 5, GRANITE, 8, .55); k.cyl([(2.6, 1.1), (2.9, 2.2), (1.6, 2.5), (1.2, 3.6), (1.9, 4.2), (1.0, 4.6), (.6, 6.0), (1.0, 6.5), (.35, 7.0), (.3, 7.9)], (.09, .11, .08), COPPER, 12); _hitr(k, 3.4)
    k.figure(0, 0, 7.9, 2.5, STEEL, METAL, -1, True); k.tube([(-1.0, .3, 9.2), (-1.35, .3, 10.0), (-1.0, .3, 10.8)], .07, STEEL)

def equestrian(k, ped=(5, 2.4, 3.2), L=4.2, rgb=BRONZE, prgb=GRANITE, code=COPPER):
    a, b, h = ped; k.steps(a * .9, .6, 2, prgb); k.stone(-a / 2, a / 2, -b / 2, b / 2, .6, h, prgb); k.cornice(a / 2, b / 2, h, .3, .25, prgb); k.beast(0, 0, h + .3, L, rgb, code, rider=True); k.hit(-a / 2 - .5, a / 2 + .5, -b / 2 - .5, b / 2 + .5)

def dom_jose(k):                     # Dom Jose I, Terreiro do Paco: 14 m, green bronze on Lioz limestone with horse and elephant groups
    k.steps(9, .9, 3, WHITE); equestrian(k, (6.2, 4.0, 7.6), 6.4, (.12, .24, .18), WHITE)
    for s in (-1, 1): k.beast(0, s * 3.8, .9, 4.0, WHITE, ROCK); k.figure(2.0, s * 3.6, .9, 3.2, WHITE, ROCK, wings=True)

def alfonso(k):                      # Alfonso XII, Retiro: 30 m, equestrian on a tall shaft inside a half ring of 86 m of Ionic columns
    k.steps(12, 2.4, 4, WHITE); k.stone(-4.2, 4.2, -4.2, 4.2, 2.4, 9, WHITE); k.cornice(4.2, 4.2, 9, .7, .5, WHITE); k.stone(-2.8, 2.8, -2.2, 2.2, 9.7, 22.4, WHITE, top=(.5, .3)); k.cornice(2.5, 2.0, 22.4, .6, .3, WHITE); k.beast(0, 0, 23, 5.6, BRONZE, rider=True); _hitr(k, 8)
    n = 26; pts = [(33 * math.sin(t), -4 + 33 * math.cos(t)) for t in np.linspace(-PI / 2, PI / 2, n)]      # opens to the lake (-y)
    for r, (x, y) in enumerate(pts):
        for q in (1.0, .9): k.cyl([(.45, 1.2), (.38, 7.6), (.6, 8.2)], WHITE, n=8, x=x * q, y=(y + 4) * q - 4)
    for (x0, y0), (x1, y1) in zip(pts[:-1], pts[1:]):
        f = lambda x, y, q, z: (x * q, (y + 4) * q - 4, z)
        for z0, z1 in ((0, 1.2), (8.2, 9.8)): k.loft([[f(x0, y0, .87, z0), f(x1, y1, .87, z0), f(x1, y1, 1.03, z0), f(x0, y0, 1.03, z0)][::-1], [f(x0, y0, .87, z1), f(x1, y1, .87, z1), f(x1, y1, 1.03, z1), f(x0, y0, 1.03, z1)][::-1]], WHITE, bottom=z0 > 1)
        k.hit(min(x0, x1) - .8, max(x0, x1) + .8, min(y0, y1) - 1, max(y0, y1) + 1, 3)

def caido(k):                        # El Angel Caido: the falling angel, 7 m pedestal with demons spouting water
    k.basin(5, GRANITE); k.cyl([(2.2, 0), (1.9, 1.6), (1.4, 2.0), (1.2, 5.6), (1.6, 6.0), (.9, 6.6), (.7, 7.3)], GRANITE, n=8); k.figure(0, 0, 7.0, 2.6, BRONZE, arm=1, wings=True); _hitr(k, 5)
    for i in range(8): a = i * PI / 4; k.jet(1.9 * math.cos(a), 1.9 * math.sin(a), 1.4, .5, .12, 2 * math.cos(a), 2 * math.sin(a))

def cervantes(k):                    # Cervantes monument, Plaza de Espana: 34 m stone tower, Don Quixote and Sancho in bronze before it
    k.steps(9, 1.2, 3, GRANITE); k.stone(-3.6, 3.6, -3, 3, 1.2, 12, LIME); k.stone(-2.6, 2.6, -2.2, 2.2, 12, 27, LIME, top=(.7, .5)); k.ball(0, 0, 29.4, 2.1, LIME); k.figure(0, 0, 31, 3.2, LIME, ROCK); k.figure(0, -3.8, 4.5, 3.4, LIME, ROCK); _hitr(k, 5)
    for s, L in ((-1, 3.4), (1, 2.6)): k.stone(s * 2.6 - 1.8, s * 2.6 + 1.8, -11, -8.6, 0, 1.4, GRANITE); k.beast(s * 2.6, -9.8, 1.4, L, BRONZE, rider=True); k.hit(s * 2.6 - 1.8, s * 2.6 + 1.8, -11, -8.6)

def oso(k):                          # El Oso y el Madrono: 4 m bronze bear reaching into the strawberry tree
    k.stone(-1.5, 1.5, -.9, .9, 0, 1.6, GRANITE); k.cyl([(.16, 1.6), (.12, 3.4)], BRONZE, COPPER, 8, x=.8); k.ball(.8, 0, 4.3, 1.0, VERD, COPPER, .9); k.cyl([(.34, 1.6), (.45, 2.2), (.40, 3.0), (.22, 3.4)], BRONZE, COPPER, 8, x=-.35); k.ball(-.2, 0, 3.65, .26, BRONZE, COPPER); k.beam((-.05, 0, 3.6), (.25, 0, 3.75), .18, BRONZE, COPPER)
    for s in (-1, 1): k.beam((-.2, s * .3, 3.1), (.6, s * .15, 3.4), .16, BRONZE, COPPER)
    k.hit(-1.5, 1.5, -.9, .9)

def hachiko(k):                      # Hachiko: bronze Akita sitting on a granite block
    k.stone(-.75, .75, -.6, .6, 0, 1.6, GRANITE); k.loft([[(-.35, -.22, 1.6), (.3, -.22, 1.6), (.3, .22, 1.6), (-.35, .22, 1.6)], [(-.05, -.17, 2.2), (.28, -.17, 2.2), (.28, .17, 2.2), (-.05, .17, 2.2)]], BRONZE, COPPER); k.ball(.22, 0, 2.38, .19, BRONZE, COPPER, .2); k.beam((.3, 0, 2.36), (.52, 0, 2.3), .14, BRONZE, COPPER)
    for s in (-1, 1): k.tri((.1, s * .16, 2.48), (.24, s * .1, 2.52), (.16, s * .15, 2.72), BRONZE, COPPER, True); k.beam((.26, s * .13, 2.1), (.32, s * .13, 1.6), .11, BRONZE, COPPER)
    k.tube([(-.35, 0, 1.75), (-.5, 0, 1.95), (-.38, 0, 2.1)], .12, BRONZE, COPPER); k.hit(-.8, .8, -.7, .7)

def bull(k): k.stone(-2.6, 2.6, -1.3, 1.3, 0, .15, GRANITE); k.beast(0, 0, .15, 4.6, BRONZE, neck=.0, mane=.16); [k.tube([(2.75, s * .2, 2.75), (2.85, s * .75, 2.85), (3.05, s * .85, 3.4)], .2, BRONZE, COPPER, .06) for s in (-1, 1)]; k.hit(-2.3, 2.6, -.9, .9, 3.4)      # Charging Bull: 3.4 m, 4.9 m
def lions(k): k.stone(-2.2, 2.2, -1.1, 1.1, 0, 2.4, GRANITE); k.beast(0, 0, 2.4, 3.2, VERD, mane=.2, neck=.2); k.hit(-2.2, 2.2, -1.1, 1.1)                                                                # Art Institute lions
def cat(k): k.stone(-3.6, 3.6, -1.3, 1.3, 0, .3, GRANITE); k.ball(-.3, 0, 1.45, 2.4, BRONZE, COPPER, 1.0, ry=.5); k.ball(2.5, 0, 2.0, .85, BRONZE, COPPER, .75); [k.cyl([(.42, .3), (.42, 1.2)], BRONZE, COPPER, 8, x=x, y=y) for x in (-1.6, 1.4) for y in (-.6, .6)]; [k.tri((2.3, s * .5, 2.6), (2.8, s * .5, 2.6), (2.5, s * .55, 3.1), BRONZE, COPPER, True) for s in (-1, 1)]; k.tube([(-2.6, 0, 1.7), (-3.3, 0, 2.3), (-3.2, 0, 2.9)], .4, BRONZE, COPPER); k.hit(-3.4, 3.4, -1.3, 1.3)      # Botero's cat
def rembrandt(k): k.stone(-1.1, 1.1, -1.1, 1.1, 0, 2.4, GRANITE); k.figure(0, 0, 2.4, 3.0, (.06, .07, .06)); _hitr(k, 1.3)
def marx(k): k.steps(3.2, .3, 1, GRANITE); k.figure(-1.0, 0, .3, 3.3, BRONZE); k.figure(1.0, 0, .3, 3.85, BRONZE); _hitr(k, 1.8)
def raffles(k): k.stone(-1, 1, -1, 1, 0, 2.6, WHITE); k.figure(0, 0, 2.6, 2.4, WHITE, ROCK); _hitr(k, 1.1)

def atlas(k):                        # Atlas, Rockefeller Center: 14 m with its pedestal, the armillary sphere of open rings
    k.stone(-1.5, 1.5, -1.5, 1.5, 0, 4.4, GRANITE); k.figure(0, 0, 4.4, 5.0, BRONZE); _hitr(k, 1.8)
    for ax in range(4):
        n = 24; r = 3.2; q = []
        for i in range(n + 1):
            t = 2 * PI * i / n; v = np.array([r * math.cos(t), 0, r * math.sin(t)]) if ax < 3 else np.array([r * math.cos(t), r * math.sin(t), 0]); a = ax * PI / 3
            q.append((v[0] * math.cos(a) - v[1] * math.sin(a), v[0] * math.sin(a) + v[1] * math.cos(a), 10.8 + v[2]))
        k.tube(q, .28, BRONZE, COPPER)

def torch(k): k.cyl([(1.2, 0), (1.0, 1.0), (.5, 1.4), (.45, 5.2), (.9, 5.6)], WHITE, n=12); k.cyl([(.4, 5.6), (.5, 6.1), (.02, 7.4)], (1., .45, .08), LIT, 8); _hitr(k, 1.2)      # Torch of Friendship


# ================================================================================================ fountains
def concorde(k):                     # Fontaines de la Concorde: 9 m, dark green and gold cast iron, tritons and nereids
    g = (.03, .10, .07); k.basin(k.hl + .5, GRANITE); k.cyl([(1.6, 0), (1.1, 2.6), (3.6, 3.6), (3.6, 3.9), (.9, 3.9), (.7, 6.2), (2.0, 6.9), (2.0, 7.2), (.4, 7.2), (.3, 8.6), (.1, 9.2)], g, METAL, 16); _hitr(k, k.hl + .5, 1)
    for i in range(6):
        a = i * PI / 3; k.figure(2.1 * math.cos(a), 2.1 * math.sin(a), .7, 2.4, g, METAL); x, y = 5.6 * math.cos(a), 5.6 * math.sin(a); k.figure(x, y, .6, 1.6, GOLD, LIT); k.jet(x * .95, y * .95, 1.6, 2.6, .18, -x * .45, -y * .45)
    k.jet(0, 0, 9.0, 1.4, .3)

def buckingham(k):                   # Buckingham Fountain: 85 m basin, pink Georgia marble tiers of 31, 18 and 7 m, seahorses, 46 m jet
    p = (.52, .36, .30); k.basin(k.hl, p, .9, 48); k.hit(-29, 29, -29, 29, 1); k.hit(-39, 39, -14, 14, 1); k.hit(-14, 14, -39, 39, 1)
    for r, z in ((15.7, 2.6), (9.1, 4.9), (3.7, 7.6)): k.cyl([(r * .72, .6), (r * .72, z - .8), (r, z - .5), (r, z), (r - .5, z), (r - .5, z - .2)], p, n=32)
    for i in range(4):
        a = PI / 4 + i * PI / 2; k.beast(24 * math.cos(a), 24 * math.sin(a), .8, 4.4, VERD, d=1 if math.cos(a) > 0 else -1)
    for i in range(24): a = i * PI / 12; k.jet(27 * math.cos(a), 27 * math.sin(a), .8, 5, .3, -11 * math.cos(a), -11 * math.sin(a))
    k.jet(0, 0, 7.4, 30, .7)

def neptun_berlin(k):                # Neptunbrunnen: 10 m, 18 m basin of red granite, Neptune on the shell, four women on the rim (the rivers)
    k.basin(9, (.30, .12, .09)); k.cyl([(2.6, 0), (2.2, 2.6), (3.0, 3.4), (1.4, 4.2), (1.0, 5.4)], (.12, .2, .15), COPPER, 14); k.figure(0, 0, 5.4, 4.4, (.12, .2, .15), arm=1); k.beam((1.5, 0, 6.4), (1.6, 0, 10.6), .12, BRONZE, COPPER); _hitr(k, 9, 1)
    for i in range(4): a = PI / 4 + i * PI / 2; k.figure(8.4 * math.cos(a), 8.4 * math.sin(a), .7, 2.0, (.12, .2, .15)); k.beast(5 * math.cos(a), 5 * math.sin(a), .4, 2.4, (.12, .2, .15), lying=True); k.jet(5 * math.cos(a), 5 * math.sin(a), 1.4, 1.6, .16, -2.6 * math.cos(a), -2.6 * math.sin(a))

def cibeles(k):                      # Cibeles: the goddess in a chariot drawn by two lions, 8 m
    k.basin(14.5, WHITE, .8, 36); k.box(-6, 6, -3.4, 3.4, 0, 2.6, (.42, .38, .33), top=(1, .8)); k.hit(-14, 14, -8, 8, 1); k.hit(-8, 8, -14, 14, 1)
    for s in (-1, 1): k.beast(3.2, s * 1.3, 2.6, 3.2, WHITE, ROCK, mane=.2, neck=.25); k.ball(-2.6, s * 1.7, 3.6, 1.15, WHITE, ROCK, 1.15, 12, 4, .12)
    k.box(-4.4, -1.2, -1.4, 1.4, 3.0, 4.6, WHITE); k.figure(-2.8, 0, 4.4, 3.4, WHITE, ROCK)
    for i in range(12): a = i * PI / 6; k.jet(12 * math.cos(a), 12 * math.sin(a), .6, 2.4, .2, -4 * math.cos(a), -4 * math.sin(a))

def neptuno(k):                      # Neptuno: standing in a shell drawn by two seahorses
    k.basin(12, WHITE, .8, 32); k.box(-3, 3, -2.2, 2.2, 0, 2.0, (.42, .38, .33), top=(.6, .5)); k.cyl([(1.2, 2.0), (2.1, 2.9)], WHITE, n=12); k.figure(0, 0, 2.7, 3.6, WHITE, ROCK); k.beam((.9, 0, 3.4), (.9, 0, 7), .12, BRONZE, COPPER); k.hit(-11, 11, -6, 6, 1); k.hit(-6, 6, -11, 11, 1)
    for s in (-1, 1): k.beast(3.6, s * 1.4, .8, 3.0, WHITE, ROCK)
    for i in range(10): a = i * PI / 5; k.jet(9 * math.cos(a), 9 * math.sin(a), .6, 3, .2, -3 * math.cos(a), -3 * math.sin(a))

def bethesda(k):                     # Bethesda Fountain: 29 m bluestone basin, the 2.4 m Angel of the Waters, 7.9 m high
    k.basin(k.hl, (.30, .31, .33), .8, 36); k.cyl([(2.0, 0), (1.5, 1.6), (2.9, 2.4), (2.9, 2.7), (.8, 2.7), (.7, 4.3), (1.4, 4.9), (.5, 5.2), (.5, 5.5)], (.30, .31, .33), n=16); k.figure(0, 0, 5.5, 2.5, BRONZE, wings=True); _hitr(k, k.hl * .75, 1)
    for i in range(8): a = i * PI / 4; k.jet(2.8 * math.cos(a), 2.8 * math.sin(a), 2.5, .3, .12, 1.6 * math.cos(a), 1.6 * math.sin(a))

def gracia(k):                       # twin fountain basins with a tall central jet
    k.basin(k.hl, LIME, .7, 28); k.jet(0, 0, .5, 7, .6); _hitr(k, k.hl * .8, 1)
    for i in range(10): a = i * PI / 5; k.jet(k.hl * .8 * math.cos(a), k.hl * .8 * math.sin(a), .5, 3, .2, -k.hl * .5 * math.cos(a), -k.hl * .5 * math.sin(a))

def canaletes(k): k.cyl([(.9, 0), (.8, .5), (.35, .8), (.3, 1.6), (.55, 1.9), (.18, 2.2), (.14, 4.6)], IRON, METAL, 10); [k.beam((0, 0, 4.3), (.8 * math.cos(a), .8 * math.sin(a), 4.7), .08, IRON, METAL) or k.ball(.8 * math.cos(a), .8 * math.sin(a), 4.95, .22, (.9, .8, .55), LIT) for a in (0, PI / 2, PI, 3 * PI / 2)]; _hitr(k, .9)

def merlion(k):                      # The Merlion: 8.6 m, white, lion's head on a fish body, jet into the bay
    w = (.72, .72, .70); k.cyl([(2.4, 0), (2.2, .9)], (.10, .22, .30), n=12); k.ball(.2, 0, 1.5, 1.7, w, ROCK, .9); k.tube([(-.6, 0, 1.4), (-.9, 0, 2.6), (-.6, 0, 4.2), (0, 0, 5.8)], 2.2, w, ROCK, 1.7); k.ball(.2, 0, 7.0, 1.35, w, ROCK, 1.5); k.beam((.8, 0, 7.0), (1.9, 0, 6.8), 1.0, w, ROCK, .8); _hitr(k, 2.4)
    for i in range(9): a = PI * .35 + i * PI * 1.3 / 8; k.beam((.2, 0, 7.0), (.2 + 1.7 * math.cos(a) * .55, 1.7 * math.cos(a) * .9, 7 + 1.75 * abs(math.sin(a))), .5, w, ROCK, .15)
    k.tri((-.7, -1.6, 2.4), (-.7, 1.6, 2.4), (-1.9, 0, .8), w, ROCK, True); k.tube([(1.9, 0, 6.7), (5, 0, 6.6), (8, 0, 4.6), (10, 0, .6)], .3, WATER, GLASS, .7)


# ================================================================================================ modern icons
def bean(k):                         # Cloud Gate: 10 m high, 20 x 13 m, seamless mirror steel, 3.7 m arch beneath
    n, m = 28, 12; X, Y, H = 10.0, 6.4, 10.0; R = []
    for j in range(m + 1):
        v = -PI / 2 + PI * j / m; r = []
        for i in range(n):
            u = 2 * PI * i / n; x, y = X * math.cos(v) ** .8 * math.cos(u), Y * math.cos(v) ** .8 * math.sin(u); z = 5.4 + 4.6 * math.sin(v); lift = 3.9 * math.exp(-(x / 5.2) ** 2) if v < 0 else 0
            r.append((x, y, max(z + lift * (1 - (z - .8) / 4.8 if z < 5.4 else 0), .02)))
        R.append(r)
    k.loft(R, (.72, .75, .78), GLASS, cap=False); [k.hit(s * 5, s * 9.6, -5, 5, 6) for s in (-1, 1)]

def picasso(k):                      # Chicago Picasso: 15.2 m Cor-Ten steel head
    c = (.17, .075, .035); k.stone(-5, 5, -3.2, 3.2, 0, .5, GRANITE); f = lambda *p: [k.quad(*p, c, METAL, True)]
    f((-3, 0, .5), (3, 0, .5), (1.6, 0, 7), (-1.6, 0, 7)); f((-1.6, .2, 6.5), (-4.8, 1.6, 8.6), (-4.4, 1.4, 14.6), (-1.0, .2, 13.2)); f((1.6, .2, 6.5), (4.8, 1.6, 8.6), (4.4, 1.4, 14.6), (1.0, .2, 13.2)); f((0, 0, 4.8), (0, -3.4, 6.2), (0, -2.4, 13.4), (0, 0, 15.2)); f((-1.6, 0, 7), (1.6, 0, 7), (1.0, 0, 15.2), (-1.0, 0, 15.2))
    for i in range(-4, 5): k.beam((i * .35, -.1, 6.6), (i * .35, 2.8, .5), .1, c, METAL)
    k.hit(-3.2, 3.2, -2, 2.4)

def flamingo(k):                     # Calder's Flamingo: 16 m vermilion stabile
    c = (.72, .06, .02); top = (0, 0, 15.2)
    for x, y, z in ((-8.5, -2.6, 9.2), (-7.6, 3.4, 8.4), (8.6, -3.2, 10.2), (7.2, 3.8, 9.4)):
        kx = (x * .55, y * .6, z + 4); k.quad((x, y - .5, 0), (x, y + .5, 0), (kx[0], kx[1] + .9, kx[2]), (kx[0], kx[1] - .9, kx[2]), c, METAL, True); k.quad((kx[0], kx[1] - .9, kx[2]), (kx[0], kx[1] + .9, kx[2]), (top[0], .8, 12.5), (top[0], -.8, 14.8), c, METAL, True); k.hit(x - .5, x + .5, y - .6, y + .6)
    k.tube([(0, 0, 14.5), (-2, 0, 15.8), (-5, 0, 13.2), (-6.4, 0, 9.6)], 1.2, c, METAL, .5)

def crown(k):                        # Crown Fountain: 15.2 m glass-brick towers with LED faces, water from the mouth
    k.box(-3.5, 3.5, -2.4, 2.4, 0, 15.2, (.30, .34, .38), GLASS); y = -2.46; k.box(-3.3, 3.3, y - .05, y, .6, 15.0, (.50, .33, .24), LIT); k.hit(-3.5, 3.5, -2.4, 2.4)
    for s in (-1, 1): k.box(s * 1.4 - .7, s * 1.4 + .7, y - .1, y, 9.4, 10.2, (.10, .06, .04), ROCK)
    k.box(-1.1, 1.1, y - .1, y, 4.4, 5.2, (.35, .08, .06), ROCK); k.box(-.5, .5, y - .12, y, 6.2, 8.4, (.62, .42, .32), LIT); k.jet(0, y, 4.8, .4, .3, 0, -3)

def pritzker(k):                     # Pritzker Pavilion: billowing steel ribbons 36 m high over the stage, the 95 x 180 m steel trellis over the lawn
    k.box(-22, 22, -10, 10, 0, 14, (.30, .20, .12), METAL); k.hit(-22, 22, -10, 10)
    for i, (x, w, h, l) in enumerate(((-17, 10, 24, 7), (-10, 11, 31, 10), (-1, 13, 36, 12), (9, 12, 33, 11), (17, 10, 26, 8), (-22, 8, 17, 6), (22.5, 8, 18, 6))):
        n = 7; T = [i2 / n for i2 in range(n + 1)]; p = lambda s, t: (x + s * w / 2 * (1 + .25 * t) + 2.4 * math.sin(3 * t + i), K0 * (9 + l * math.sin(t * 1.9)) , 9 + (h - 9) * t ** .9); K0 = -1
        for a, b in zip(T[:-1], T[1:]): k.quad(p(-1, a), p(1, a), p(1, b), p(-1, b), STEEL, METAL, True)
    for i in range(0 if k.far else 9):
        for sgn in (-1, 1): k.tube([(-46 + i * 11.5 + sgn * 92 * (t - .5) * .55, -12 - 180 * t, 5 + 13 * math.sin(PI * min(max(t, .03), .97)) ** .5) for t in np.linspace(0, 1, 11)], .5, STEEL)
    for i in range(6):
        for s in (-1, 1): k.cyl([(.5, 0), (.5, 14)], STEEL, METAL, 8, x=s * 47, y=-22 - i * 30); k.hit(s * 47 - .5, s * 47 + .5, -22.5 - i * 30, -21.5 - i * 30)

def marina(k):                       # Marina City: 179 m corn cobs, 16 petals of balconies; the lowest 19 floors are the parking spiral
    n = 16; w = (.46, .43, .38); r = lambda z, R: [((R + (1.5 if j % 4 in (1, 2) else 0 if j % 4 else -1.4)) * math.cos(j * PI / 32), (R + (1.5 if j % 4 in (1, 2) else 0 if j % 4 else -1.4)) * math.sin(j * PI / 32), z) for j in range(64)]
    k.cyl([(13, 0), (13, 171)], (.10, .11, .13), GLASS, 24); k.cyl([(5.2, 171), (5.2, 179)], w, n=16); _hitr(k, 13); f = 61
    for i in range(0, f, 4 if k.far else 1):
        z = 6 + i * 2.7; h = 1.0 if i > 19 else .8
        if i in (19, 20): continue
        k.loft([r(z, 17.2), r(z + h * (3 if k.far else 1), 17.2)], w, ROCK, cap=not k.far and i % 3 == 0, bottom=not k.far)
    k.cyl([(17, 167), (17, 171)], w, n=32)

def tor_cityhall(k):                 # Toronto City Hall: two curved towers of 99.5 and 79.4 m around the white council saucer, on a podium
    k.box(-k.hl * .95, k.hl * .95, -k.hw * .95, k.hw * .95, 0, 8, (.42, .41, .39), bld=bld_vec(6, 8)); k.hit(-k.hl * .95, k.hl * .95, -k.hw * .95, k.hw * .95)
    for s, h, R, a in ((1, 99.5, 47, 1.08), (-1, 79.4, 47, .92)):
        T = np.linspace(-a, a, 15); out = [(3 + 4 * s + (R) * math.sin(t) , s * (R * math.cos(t) - 6)) for t in T]; inn = [(3 + 4 * s + (R - 15 * max(math.cos(t * PI / 2 / a), 0) ** .6 - .8) * math.sin(t), s * ((R - 15 * max(math.cos(t * PI / 2 / a), 0) ** .6 - .8) * math.cos(t) - 6)) for t in T]
        o = out if s > 0 else out[::-1]; q = inn if s > 0 else inn[::-1]; oz = lambda L, z: [(x, y, z) for x, y in L]
        ring_walls(k.Fa, [[k.P(v) for v in oz(o[::-1], 8)], [k.P(v) for v in oz(o[::-1], h)]], k.c((.44, .42, .39)), bld_vec(6, h), close=False); ring_walls(k.Fa, [[k.P(v) for v in oz(q, 8)], [k.P(v) for v in oz(q, h)]], k.c((.30, .36, .40)), bld_vec(3, h, .4, .7), close=False)
        for i in range(14): k.quad((*o[i], h), (*q[i], h), (*q[i + 1], h), (*o[i + 1], h), (.4, .39, .37), ROCK, True)
        for e in (0, 14): k.quad((*o[e], 8), (*q[e], 8), (*q[e], h), (*o[e], h), (.44, .42, .39), ROCK, True)
    k.cyl([(5, 8), (6, 13), (22, 17.5), (23.5, 19), (22, 20.5), (12, 24), (.1, 25.5)], (.58, .57, .54), n=36)

def sign(k): k.text("TORONTO", -k.hl + .6, .5, 3.0, rgb=WHITE, colours=((.75, .08, .05), (.85, .4, .03), (.8, .7, .05), (.1, .5, .12), (.05, .3, .75), (.3, .1, .6), (.75, .1, .4)), gap=.62)      # 3 m illuminated letters
def love(k): [k.text(a, -1.75, z, 1.75, rgb=RED, code=METAL, t=1.6, gap=.45) for a, z in (("LO", 1.95), ("VE", .15))]                                                                             # Robert Indiana's LOVE

def rogers(k):                       # Rogers Centre: the white retractable roof in nested shells over a round concrete bowl, 86 m
    w = (.60, .61, .62); k.cyl([(104, 0), (104, 34), (101, 38)], (.40, .39, .37), n=48, bld=bld_vec(6, 38)); _hitr(k, 74); [k.hit(-r, r, -s, s) for r, s in ((98, 34), (34, 98), (90, 52), (52, 90))]
    for x0, x1, r, h in ((-101, -48, 97, 80), (-50, 4, 99, 86), (2, 58, 97, 83), (56, 100, 95, 78)):
        n = 16; Y = lambda t, x: (math.sqrt(max(r * r - (max(abs(x) - 52, 0) * 1.7) ** 2, 30.)) if abs(x) > 52 else r) * math.cos(t); Z = lambda t, x: 36 + (h - 36) * math.sin(t) ** .8 * (1 if abs(x) <= 52 else math.sqrt(max(1 - ((abs(x) - 52) / 52) ** 2, .02)))
        X = np.linspace(x0, x1, 5); T = np.linspace(0, PI, n + 1)
        for a, b in zip(X[:-1], X[1:]):
            for s, t in zip(T[:-1], T[1:]): k.quad((a, -Y(s, a), Z(s, a)), (b, -Y(s, b), Z(s, b)), (b, -Y(t, b), Z(t, b)), (a, -Y(t, a), Z(t, a)), w, METAL)

def sharp(k):                        # Sharp Centre: the black and white pixel box on twelve slanted coloured legs, 26 m up
    hl, hw = k.hl, k.hw; k.box(-hl, hl, -hw, hw, 17, 26, (.62, .62, .61), METAL); k.box(-hl * .3, hl * .3, -hw * .55, hw * .55, 0, 17, BRICK, bld=bld_vec(1, 17)); k.hit(-hl * .3, hl * .3, -hw * .55, hw * .55); rng = np.random.default_rng(7)
    for i in range(0 if k.far else 70):
        s, x, z = rng.choice((-1, 1)), rng.uniform(-hl + 1, hl - 3), 17.6 + 1.3 * rng.integers(0, 6); k.quad((x, s * (hw + .05), z), (x + 1.6, s * (hw + .05), z), (x + 1.6, s * (hw + .05), z + 1.1), (x, s * (hw + .05), z + 1.1), rng.choice([(.03, .03, .03), (.03, .03, .03), RED, (.05, .2, .6), (.8, .6, .05)]), METAL, True)
    for i, x in enumerate((-.85, -.6, -.38, .38, .6, .85)):
        for s in (-1, 1): c = ((.75, .08, .05), (.05, .2, .6), (.8, .6, .05), (.05, .05, .05), (.45, .1, .5), (.8, .3, .03))[(i + (s > 0)) % 6]; b = (x * hl + 3.2 * (-1) ** i, s * hw * .55); k.beam((*b, 0), (x * hl, s * hw * .8, 17), .9, c, METAL); k.hit(b[0] - .5, b[0] + .5, b[1] - .5, b[1] + .5)

def cocoon(k):                       # Mode Gakuen Cocoon Tower: 204 m, ellipse closing at both ends, dark glass wrapped in white criss-cross bands
    H = 203.6; f = lambda z: .80 + .24 * math.sin(PI * min(z / H + .12, 1.0)) - .62 * max(z / H - .62, 0) ** 1.6 * 2.2; rx, ry = min(k.hl, 26), min(k.hw, 22); Z = np.linspace(0, H, 15); n = 24; q = lambda i, z, o=0: ((rx + o) * f(z) * math.cos(2 * PI * i / n), (ry + o) * f(z) * math.sin(2 * PI * i / n), z)
    k.loft([[q(i, z) for i in range(n)] for z in Z], (.045, .06, .08), bld=bld_vec(3, H, .3, .9)); k.hit(-rx * .8, rx * .8, -ry * .8, ry * .8); w = (.66, .67, .68); m = 14
    for i in range(0, n, 3 if k.far else 1):
        for s in (-1, 1):
            zs = np.linspace(0, H, m + 1); k.tube([q(i + s * j * .75, z, .35) for j, z in enumerate(zs)], .8 if i % 3 else 1.5, w, METAL)
    for z in (0, H): k.tube([q(i, z, .3) for i in range(n + 1)], 1.4, w, METAL)

def godzilla(k):                     # Godzilla head, Toho building: 12 m, looking over the terrace 40 m up
    g = (.035, .04, .035); z = 38; k.beam((0, 4, z), (0, 0, z + 8), 8, g, ROCK, 6); k.ball(0, -1.6, z + 9, 4.0, g, ROCK, 3.4); k.beam((0, -2, z + 9.2), (0, -7.6, z + 8.4), 4.4, g, ROCK, 3.0); k.beam((0, -2, z + 6.6), (0, -6.8, z + 5.8), 3.4, g, ROCK, 2.4)
    for i in range(8):
        for zz, d in ((z + 6.95, -1), (z + 7.0, 1)): x = -1.3 + 2.6 * (i % 4) / 3; y = -6.9 + (i // 4) * 2.2; k.tri((x - .25, y, zz + .35 * -d), (x + .25, y, zz + .35 * -d), (x, y, zz + .6 * d), WHITE, ROCK, True)
    for s in (-1, 1): k.ball(s * 1.9, -4.2, z + 10.4, .45, (.9, .5, .1), LIT)
    for i in range(4): k.tri((-1.2, 1 + i * 1.3, z + 11 - i * 1.6), (1.2, 1 + i * 1.3, z + 11 - i * 1.6), (0, 2.6 + i * 1.4, z + 14.5 - i * 1.6), g, ROCK, True)

def yoyogi(k):                       # Yoyogi National Gymnasium (Tange, 1964): two 40 m masts 126 m apart, the cable ridge, steel roofs swept down to a crescent rim
    st = (.36, .40, .42); M = 63; w = (.46, .44, .41); n = 22; ridge = lambda x: 40.4 - 23.4 * (1 - (abs(x) / M) ** 2) if abs(x) <= M else 40.4 - (abs(x) - M) * 1.05
    rim = lambda t, s: (M * 1.02 * math.cos(t), s * 54 * math.sin(t) ** .75, 7 + 9 * math.sin(t))
    for s in (-1, 1):
        T = np.linspace(.02, PI - .02, n + 1); V = np.linspace(0, 1, 7)
        def q(t, v): a = rim(t, s); x = a[0]; r = (x * .97, s * 1.2, ridge(x * .97)); u = v ** 1.0; return (r[0] + (a[0] - r[0]) * u, r[1] + (a[1] - r[1]) * u, r[2] + (a[2] - r[2]) * (1 - (1 - v) ** 1.9))
        for a, b in zip(T[:-1], T[1:]):
            for c, d in zip(V[:-1], V[1:]): p = [q(a, c), q(b, c), q(b, d), q(a, d)]; k.quad(*(p if s < 0 else p[::-1]), st, METAL, True)
            p, r = rim(a, s), rim(b, s); k.quad((p[0], p[1], 0), (r[0], r[1], 0), r, p, w, ROCK, True); k.hit(min(p[0], r[0]), max(p[0], r[0]), min(p[1], r[1]) - 1, max(p[1], r[1]) + 1)
    for s in (-1, 1): k.box(s * M - 2.2, s * M + 2.2, -4, 4, 0, 40.4, w, top=(.6, 2.4)); k.beam((s * M, 0, 40), (s * (M + 34), 0, 2), 1.1, w); k.box(s * (M + 36) - 4, s * (M + 36) + 4, -5, 5, 0, 5, w); k.hit(s * M - 2.4, s * M + 2.4, -4, 4); k.hit(s * (M + 36) - 4, s * (M + 36) + 4, -5, 5)
    for y in (-1.2, 1.2): k.tube([(x, y, ridge(x)) for x in np.linspace(-M, M, 17)], .8, st)

def s109(k):                         # Shibuya 109: the silver cylinder over the corner entrance
    x, y = k.site.get("corner", (0, 0)); k.cyl([(8.5, 0), (8.5, 45)], (.55, .57, .60), METAL, 28, x, y); k.hit(x - 7, x + 7, y - 7, y + 7); k.cyl([(8.7, 32), (8.7, 42)], (.66, .67, .69), METAL, 28, x, y)
    for i in range(12): a = 2 * PI * i / 12; k.box(x + 8.4 * math.cos(a) - .5, x + 8.4 * math.cos(a) + .5, y + 8.4 * math.sin(a) - .5, y + 8.4 * math.sin(a) + .5, 35, 40, (.75, .05, .12), LIT)

def disney(k):                       # Walt Disney Concert Hall: stainless steel sails up to 36 m over a limestone base
    k.stone(-k.hl * .96, k.hl * .96, -k.hw * .92, k.hw * .92, 0, 7, SAND); k.hit(-k.hl * .96, k.hl * .96, -k.hw * .92, k.hw * .92); k.box(-30, 30, -20, 20, 7, 24, STEEL, METAL)
    S = ((-52, -20, 26, 24, .5), (-34, -34, 30, 30, .2), (-12, -38, 32, 36, -.1), (12, -36, 30, 35, .15), (34, -30, 28, 29, -.3), (52, -14, 24, 23, -.7), (54, 12, 24, 20, -1.2), (36, 30, 28, 26, 3.5), (10, 36, 32, 31, 3.0), (-16, 34, 30, 28, 3.3), (-42, 26, 28, 24, 2.7), (-56, 4, 24, 20, 1.6), (-8, -8, 34, 36.5, .4), (16, 6, 30, 34, 2.6))
    for i, (x, y, w, h, a) in enumerate(S):
        n = 8; ca, sa = math.cos(a), math.sin(a)
        def p(u, v): lx = w / 2 * (2 * u - 1); ly = -5 * math.sin(PI * u) - 7 * v * v * (1 - .5 * u); return (x + lx * ca - ly * sa, y + lx * sa + ly * ca, 5 + (h * (1 - .28 * (u if i % 2 else 1 - u)) - 5) * v)
        for j in range(n):
            for v in range(4): k.quad(p(j / n, v / 4), p((j + 1) / n, v / 4), p((j + 1) / n, (v + 1) / 4), p(j / n, (v + 1) / 4), STEEL, METAL, True)

def angels(k):                       # Angels Flight: the orange and black funicular, 91 m of track up Bunker Hill, two cars, the station arch
    o = (.62, .16, .02); L = k.hl; H = 29; z = lambda x: 1 + H * (x + L) / (2 * L)
    for y in (-1.6, 1.6):
        k.beam((-L, y, z(-L)), (L, y, z(L)), .5, IRON, METAL)
        for i in range(12): x = -L + 4 + i * (2 * L - 8) / 11; k.beam((x, y, 0), (x, y, z(x)), .4, GRANITE); k.hit(x - .3, x + .3, y - .3, y + .3)
    for x, y in ((-L * .45, -1.4), (L * .45, 1.4)):
        q = [(x - 4, y - 1.2, z(x - 4) + .5), (x + 4, y - 1.2, z(x + 4) + .5), (x + 4, y + 1.2, z(x + 4) + .5), (x - 4, y + 1.2, z(x - 4) + .5)]; k.loft([q, [(a, b, c + 1.1) for a, b, c in q]], o, METAL); k.loft([[(a, b, c + 1.1) for a, b, c in q], [(a, b, c + 2.3) for a, b, c in q]], (.06, .07, .08), GLASS); k.loft([[(a, b, c + 2.3) for a, b, c in q], [(a, b, c + 2.7) for a, b, c in q]], IRON, METAL)
    for s in (-1, 1):
        x, b = s * (L - 1), z(s * (L - 1)) - 1
        for y in (-3, 3): k.box(x - .7, x + .7, y - .5, y + .5, 0 if s < 0 else b, b + 5.4, o, METAL)
        k.box(x - .8, x + .8, -3.6, 3.6, b + 5.4, b + 7.0, o, METAL); k.box(x - .9, x + .9, -2.6, 2.6, b + 5.7, b + 6.7, IRON, METAL); k.hit(x - .8, x + .8, -3.6, -2.4); k.hit(x - .8, x + .8, 2.4, 3.6)

def yagura(k):                       # Little Tokyo fire tower: 17 m lattice of timber with a tiled cap
    w = (.22, .08, .04)
    for z0, z1, a, b in ((0, 5, 2.4, 2.1), (5, 10, 2.1, 1.7), (10, 13.4, 1.7, 1.4)):
        for i in range(4):
            c = [(1, 1), (-1, 1), (-1, -1), (1, -1)]; p, q = c[i], c[(i + 1) % 4]; k.beam((p[0] * a, p[1] * a, z0), (p[0] * b, p[1] * b, z1), .3, w); k.beam((p[0] * b, p[1] * b, z1), (q[0] * b, q[1] * b, z1), .25, w); k.beam((p[0] * a, p[1] * a, z0), (q[0] * b, q[1] * b, z1), .16, w)
    k.box(-1.9, 1.9, -1.9, 1.9, 13.4, 13.8, w); k.hip(-1.6, 1.6, -1.6, 1.6, 15.2, 2.0, (.10, .13, .14), over=.8, ridge=.12); [k.beam((x, y, 13.8), (x, y, 15.3), .2, w) for x in (-1.4, 1.4) for y in (-1.4, 1.4)]; _hitr(k, 2.3)

def guggenheim(k):                   # Guggenheim (Wright, 1959): the white spiral drum widening upwards, the small rotunda, the limestone annex behind
    w = (.62, .60, .55); k.box(-28, 30, -17, 12, 0, 4.6, w); k.hit(-28, 30, -17, 19); x, y = 12, -2
    for i in range(5): r = 13.2 + i * 1.15; z = 5.2 + i * 4.2; k.cyl([(r - .5, z), (r + .45, z + 3.3)], w, n=40, x=x, y=y, bottom=True); k.cyl([(r - .6, z + 3.3), (r - .3, z + 4.2)], (.07, .08, .09), GLASS, 40, x, y, cap=False)
    k.cyl([(17.6, 26.0), (17.6, 27.2)], w, n=40, x=x, y=y); k.dome(x, y, 27.2, 11.5, 3.0, (.35, .42, .46), GLASS, 24, ribs=12)
    k.cyl([(9.6, 4.6), (9.6, 9.4), (10.4, 9.8), (10.4, 13.4)], w, n=28, x=-17, y=-4); k.dome(-17, -4, 13.4, 7, 2, (.35, .42, .46), GLASS, 18); k.box(-29, 4, 12, 19, 0, 41, (.50, .46, .38), bld=bld_vec(2, 41, .3, .8))

def vessel(k):                       # Vessel: 46 m honeycomb of 154 copper-clad stair flights, 15 m wide at the foot, 46 m at the top
    c = (.42, .17, .07); lv = 8; n = 10; R = lambda i: 7.5 + 15.2 * (i / lv) ** 1.15; H = 45.7
    p = lambda i, j, o=0: ((R(i) + o) * math.cos(2 * PI * (j + .5 * (i % 2)) / n), (R(i) + o) * math.sin(2 * PI * (j + .5 * (i % 2)) / n), H * i / lv)
    for i in range(lv):
        for j in range(n):
            for d in ((0, -1) if i % 2 == 0 else (0, 1)): a, b = p(i, j), p(i + 1, j + d); k.beam(a, b, 1.7, c, COPPER, 1.7); (not k.far) and k.beam(p(i, j, -2.4), p(i + 1, j + d, -2.4), 1.1, np.array(c) * .8, COPPER)
            q = p(i + 1, j); k.box(q[0] - 1.5, q[0] + 1.5, q[1] - 1.5, q[1] + 1.5, q[2] - .7, q[2] + .5, c, COPPER)
    k.cyl([(7.5, 0), (7.5, .5)], c, COPPER, 20); _hitr(k, 8.5)

def louvre(k):                       # Louvre Pyramid: 35.4 m square, 21.6 m high, clear glass on a steel net, three small pyramids
    def pyr(x, y, r, h, n):
        k.loft([[(x - r, y - r, 0), (x + r, y - r, 0), (x + r, y + r, 0), (x - r, y + r, 0)], [(x + a, y + b, h) for a, b in ((-.02, -.02), (.02, -.02), (.02, .02), (-.02, .02))]], (.30, .38, .42), GLASS)
        for s in range(4):
            c, d = math.cos(s * PI / 2), math.sin(s * PI / 2); Q = lambda u, t: (x + (c * (1 - t) * r * 1.004 - d * u * r), y + (d * (1 - t) * r * 1.004 + c * u * r), h * t)
            for i in range(-n, n + 1): u = i / n; k.beam(Q(u, 0), Q((u + math.copysign(1, u)) / 2 if u else 0, 1 - abs((u + math.copysign(1, u)) / 2) if u else 1), .16, STEEL, METAL); u and k.beam(Q(u, 0), Q((u - math.copysign(1, u)) / 2, 1 - abs((u - math.copysign(1, u)) / 2)), .16, STEEL, METAL)
    pyr(0, 0, 17.7, 21.6, 3 if k.far else 9); _hitr(k, 17.7, 3); [(pyr(x, y, 3.9, 5, 3), k.hit(x - 3.9, x + 3.9, y - 3.9, y + 3.9)) for x, y in ((31, 0), (0, 31), (0, -31))]

def grand_palais(k):                 # Grand Palais: stone colonnade, the 200 m iron and glass nave and its 45 m dome
    hl, hw = k.hl * .97, k.hw * .97; k.stone(-hl, hl, -hw * .32, hw * .32, 0, 20, LIME); k.stone(-hw * .25, hw * .25, -hw, hw, 0, 20, LIME); k.hit(-hl, hl, -hw * .32, hw * .32); k.hit(-hw * .25, hw * .25, -hw, hw); g = (.24, .33, .33); fr = (.10, .22, .17)
    def vault(L, r, h, along):
        n = 10; T = np.linspace(0, PI, n + 1); q = (lambda a, t: (a, -r * math.cos(t), 20 + h * math.sin(t))) if along else (lambda a, t: (r * math.cos(t), a, 20 + h * math.sin(t)))
        for a, b in zip(T[:-1], T[1:]): k.quad(q(-L, a), q(L, a), q(L, b), q(-L, b), g, GLASS)
        for s in range(0 if k.far else 21): x = -L + s * L / 10; k.tube([q(x, t) for t in T], .5, fr)
        for s in (-1, 1): [k.tri(q(s * L, a), q(s * L, b), (s * L, 0, 20) if along else (0, s * L, 20), g, GLASS, True) for a, b in zip(T[:-1], T[1:])]
    vault(hl * .92, hw * .27, 15, True); vault(hw * .9, hw * .2, 13, False); k.cyl([(17, 30), (17, 34)], fr, METAL, 28); k.dome(0, 0, 34, 16.5, 9, g, GLASS, 28, 5, 14); [k.quadriga(s * 14, -hw * .34, 20, 9, VERD, -1) for s in (-1, 1)]
    for i in range(29): x = -hl + 4 + i * (2 * hl - 8) / 28; [abs(x) > hw * .27 and k.cyl([(.9, 1), (.75, 15), (1.1, 16)], WHITE, n=8, x=x, y=s * (hw * .32 + 1)) for s in (-1, 1)]

def madeleine(k):                    # La Madeleine: 108 x 43 m Greek temple, 52 Corinthian columns of 20 m
    hl, hw = 54, 21.5; k.stone(-hl, hl, -hw, hw, 0, 4, LIME); k.stone(-hl + 8, hl - 8, -hw + 5.5, hw - 5.5, 4, 24, LIME); k.stone(-hl, hl, -hw, hw, 23.5, 27, LIME); k.pediment(-hl, hl, -hw, hw, 27, 6, (.30, .32, .33), SLATE); k.hit(-hl, hl, -hw, hw)
    P = [(x, s * (hw - 1.8)) for x in np.linspace(-hl + 1.8, hl - 1.8, 18) for s in (-1, 1)] + [(s * (hl - 1.8), y) for y in np.linspace(-hw + 1.8, hw - 1.8, 8)[1:-1] for s in (-1, 1)] + [(s * (hl - 7), y) for y in (-11, -4, 4, 11) for s in (-1, 1)]
    [k.cyl([(1.05, 4), (.85, 21), (1.35, 23.5)], LIME, n=6 if k.far else 12, x=x, y=y) for x, y in P]

def alex3(k):                        # Pont Alexandre III: four 17 m pylons with gilded winged horses, the bronze lamps along the parapet
    X = 62
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * X, sy * 21.5; k.stone(x - 2.2, x + 2.2, y - 2.2, y + 2.2, 0, 13, LIME); k.stone(x - 2.7, x + 2.7, y - 2.7, y + 2.7, 13, 14, LIME); k.beast(x, y, 14, 4.2, GOLD, LIT, d=-sx); k.figure(x + 1.6, y, 14, 3.6, GOLD, LIT, 1, True); k.hit(x - 2.3, x + 2.3, y - 2.3, y + 2.3)
    for i in range(0 if k.far else 8):
        for s in (-1, 1): x = -49 + i * 14; k.cyl([(.5, 0), (.4, 1.2), (.12, 1.4), (.1, 4.0)], BRONZE, COPPER, 8, x=x, y=s * 20.4); k.ball(x, s * 20.4, 4.3, .3, (.9, .78, .5), LIT); [k.ball(x + d, s * 20.4, 3.6, .24, (.9, .78, .5), LIT) for d in (-.6, .6)]

def reichstag(k):                    # Reichstag: 24 m sandstone block with four corner towers, portico, and the 40 m glass cupola with its spiral ramps
    s0 = (.40, .37, .31); hl, hw = k.hl * .98, k.hw * .94; k.stone(-hl, hl, -hw, hw, 0, 24, s0); k.cornice(hl, hw, 23.4, 1.2, .8, s0); k.hit(-hl, hl, -hw, hw)
    for x in (-1, 1):
        for y in (-1, 1): a, b = x * (hl - 7), y * (hw - 7); k.stone(a - 8, a + 8, b - 8, b + 8, 0, 36, s0); k.stone(a - 6.5, a + 6.5, b - 6.5, b + 6.5, 36, 40.6, s0); [k.box(a + p * 6 - .6, a + p * 6 + .6, b + q * 6 - .6, b + q * 6 + .6, 40.6, 43, s0, top=(.5, .5)) for p in (-1, 1) for q in (-1, 1)]
    w = k.site.get("front", 1); yb = w * hw; k.stone(-14, 14, yb, yb + w * 8, 0, 3, s0); [k.cyl([(1.1, 3), (.95, 19), (1.4, 20)], s0, n=12, x=x, y=yb + w * 6.6) for x in (-12.5, -7.5, -2.6, 2.6, 7.5, 12.5)]; k.stone(-14, 14, yb, yb + w * 8, 20, 22.6, s0); k.hit(-14, 14, yb, yb + w * 8)
    k.tri((-14, yb + w * 8, 22.6), (14, yb + w * 8, 22.6), (0, yb + w * 8, 28), s0, ROCK, True); k.quad((-14, yb + w * 8, 22.6), (0, yb + w * 8, 28), (0, yb - w * 4, 28), (-14, yb - w * 4, 22.6), s0, SLATE, True); k.quad((14, yb + w * 8, 22.6), (0, yb + w * 8, 28), (0, yb - w * 4, 28), (14, yb - w * 4, 22.6), s0, SLATE, True)
    k.dome(0, 0, 24.5, 19.5, 23, (.34, .42, .45), GLASS, 24, ribs=24, m=7); [k.tube([(19.7 * math.cos(math.asin(h)) * math.cos(t), 19.7 * math.cos(math.asin(h)) * math.sin(t), 24.5 + 23 * h) for t in np.linspace(0, 2 * PI, 25)], .3, WHITE) for h in (.15, .3, .45, .6, .75, .88)]
    k.tube([(17.6 * math.cos(math.asin(min(t * .8, .99))) * math.cos(t * 9), 17.6 * math.cos(math.asin(min(t * .8, .99))) * math.sin(t * 9), 25 + 18 * t) for t in np.linspace(0, 1, 40)], .7, WHITE)
    for x in (-1, 1): k.beam((x * (hl - 7), hw - 7, 43), (x * (hl - 7), hw - 7, 50), .18, STEEL); k.box(x * (hl - 7), x * (hl - 7) + 4, hw - 7.04, hw - 6.96, 47.4, 50, (.02, .02, .02)); k.box(x * (hl - 7), x * (hl - 7) + 4, hw - 7.05, hw - 6.95, 46.6, 48.2, RED); k.box(x * (hl - 7), x * (hl - 7) + 4, hw - 7.06, hw - 6.94, 45.8, 46.9, GOLD)

def weltzeit(k):                     # Weltzeituhr: 10 m, the 24-sided aluminium drum of time zones, the solar system on top
    k.cyl([(3.6, 0), (3.6, .12)], GRANITE, n=24); k.cyl([(.75, .12), (.75, 2.7)], (.35, .36, .38), METAL, 16); k.cyl([(2.6, 2.6), (2.75, 2.7), (2.75, 5.1), (2.6, 5.2)], (.46, .47, .48), METAL, 24, bottom=True); k.cyl([(2.8, 3.7), (2.8, 4.2)], (.75, .5, .12), LIT, 24, cap=False); k.beam((0, 0, 5.2), (0, 0, 8.8), .14, STEEL); _hitr(k, .9)
    for i, r in enumerate((.8, 1.3, 1.8, 2.3)): z = 7.4 + .3 * math.sin(i); k.tube([(r * math.cos(t), r * math.sin(t), z + .4 * math.sin(t + i)) for t in np.linspace(0, 2 * PI, 19)], .05, STEEL); k.ball(r * math.cos(i * 2), r * math.sin(i * 2), z, .16 + .04 * i, STEEL, METAL)
    k.ball(0, 0, 7.5, .42, GOLD, LIT)

def stelae(k):                       # Memorial to the Murdered Jews of Europe: 2,711 concrete stelae, 0.95 x 2.38 m, up to 4.7 m high on a wavy grid
    from shapely.geometry import Point, Polygon
    P = Polygon(k.site["ring"]).buffer(-2) if k.site.get("ring") else None; c = (.16, .165, .17); n = 0; dx, dy = 3.33, 1.9; step = 2 if k.far else 1; I = int(k.hl / dx) + 1; J = int(k.hw / dy) + 1
    for i in range(-I, I + 1, step):
        for j in range(-J, J + 1, step):
            x, y = i * dx, j * dy; w = k.F.c + k.F.ex * x + k.F.ey * y
            if P is not None and not P.contains(Point(*w)): continue
            e = max(0, 1 - max(abs(x) / k.hl, abs(y) / k.hw) ** 2); h = .25 + e * (2.6 + 1.4 * math.sin(x * .045 + .6) * math.cos(y * .05) + .5 * math.sin(i * 1.7 + j * 2.3))
            if h < .3: continue
            hx, hy = 1.19, .475; q = lambda z: [(x - hx, y - hy, z), (x + hx, y - hy, z), (x + hx, y + hy, z), (x - hx, y + hy, z)]; k.loft([q(0), q(h)], c); n += 1
    s = 8
    for a in np.arange(-k.hl, k.hl, 2 * k.hl / s):
        for b in np.arange(-k.hw, k.hw, 2 * k.hw / s):
            m = k.F.c + k.F.ex * (a + k.hl / s) + k.F.ey * (b + k.hw / s)
            if P is None or P.contains(Point(*m)): k.hit(a, a + 2 * k.hl / s, b, b + 2 * k.hw / s, 2)

def charlie(k):                      # Checkpoint Charlie: the white US Army guard hut, sandbags, the sector sign, the flag
    k.box(-1.5, 1.5, -2.3, 2.3, .15, 2.9, WHITE); k.box(-1.8, 1.8, -2.6, 2.6, 2.9, 3.15, WHITE); k.box(-1.0, 1.0, -2.36, -2.3, 1.2, 2.3, (.05, .06, .07), GLASS); [k.box(s * 1.5, s * 1.56, -1.8, 1.8, 1.2, 2.3, (.05, .06, .07), GLASS) for s in (-1, 1)]
    for r in range(4): [k.ball(-1.6 + i * .65, -3.3, .16 + r * .26, .36, (.34, .29, .20), ROCK, .15, 6, 3) for i in range(6)]
    k.beam((0, 1.8, 3.1), (0, 1.8, 7.2), .1, WHITE); k.box(.05, 1.9, 1.78, 1.82, 6.0, 7.1, RED); k.box(.05, .8, 1.77, 1.83, 6.5, 7.1, (.03, .05, .25)); [k.box(.8 if z > 6.45 else .05, 1.9, 1.77, 1.83, z, z + .09, WHITE) for z in (6.1, 6.3, 6.5, 6.7, 6.9)]; k.beam((3.2, -3, 0), (3.2, -3, 4.4), .16, WHITE); k.box(2.2, 4.2, -3.1, -2.95, 2.4, 4.2, WHITE); k.hit(-1.8, 1.8, -3.7, 2.6)

def magere(k):                       # Magere Brug: white wooden double drawbridge over the Amstel, balance beams and lamps
    w = (.66, .66, .63)
    for s in (-1, 1):
        x = s * 7.2
        for y in (-3.4, 3.4): k.box(x - .3, x + .3, y - .3, y + .3, 0, 7.6, w); k.beam((x + s * 6.6, y, 8.6), (x - s * 7.0, y, 7.0), .42, w); k.beam((x - s * 6.6, y, 7.0), (x - s * 6.6, y, .4), .10, w); k.beam((x, y, 4.4), (x + s * 2.6, y, .2), .22, w); k.hit(x - .35, x + .35, y - .35, y + .35)
        k.box(x - .35, x + .35, -3.7, 3.7, 7.2, 7.9, w); k.box(x + s * 6.4 - .5, x + s * 6.4 + .5, -3.5, 3.5, 8.3, 9.1, w); [k.ball(x, y, 8.2, .22, (.95, .85, .6), LIT) for y in (-3.4, 3.4)]
    for y in (-4.3, 4.3): k.beam((-38, y, 1.1), (38, y, 1.1), .12, w); [k.beam((x, y, 0), (x, y, 1.1), .12, w) for x in np.arange(-38, 39, 4)]; [k.ball(x, y * 1.02, 1.25, .16, (.95, .85, .6), LIT) for x in np.arange(-36, 37, 6)]

def supertrees(k):                   # Supertree Grove: eighteen 25-50 m steel trees, planted trunks, flared branches, twelve of them here; the skyway between two
    pts = [(0, 0, 50)] + [(26 * math.cos(a) * r, 26 * math.sin(a) * r, h) for a, r, h in ((.3, 1.3, 42), (1.0, .9, 37), (1.7, 1.4, 42), (2.5, 1.0, 30), (3.2, 1.35, 42), (3.9, .85, 37), (4.6, 1.3, 30), (5.3, .95, 37), (5.9, 1.55, 25), (2.1, 2.0, 25), (4.2, 2.0, 25))]; m = (.28, .10, .26)
    for x, y, h in pts:
        r0 = h * .055; R = h * .30; k.cyl([(r0 * 1.5, 0), (r0, h * .12), (r0 * .82, h * .62), (r0 * 1.2, h * .78)], (.07, .14, .05), ROCK, 12, x, y, cap=False); k.hit(x - r0, x + r0, y - r0, y + r0); n = 10 if k.far else 20
        top = [(x + R * math.cos(2 * PI * i / n), y + R * math.sin(2 * PI * i / n), h) for i in range(n)]
        for i in range(n):
            a = 2 * PI * i / n; q = lambda r, z, o=0: (x + r * math.cos(a + o), y + r * math.sin(a + o), z); k.tube([q(r0 * 1.15, h * .1), q(r0 * .95, h * .6), q(R * .35, h * .82), q(R * .72, h * .93), top[i]], .28, m, LIT); (not k.far) and k.beam(q(R * .35, h * .82), q(R * .72, h * .93, PI / n * 2), .16, m, LIT); k.beam(top[i], top[(i + 1) % n], .22, m, LIT)
    a, b = pts[1], pts[3]; k.tube([(a[0] + (b[0] - a[0]) * t - 9 * math.sin(PI * t), a[1] + (b[1] - a[1]) * t + 9 * math.sin(PI * t), 22) for t in np.linspace(0, 1, 13)], 1.4, (.65, .45, .05), METAL)

def helix(k):                        # The Helix: two steel spirals of opposite hand around the 280 m walkway (3 + 6 m tubes)
    C = k.site["line"]; s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(np.array(C), axis=0).T))]); L = s[-1]; C = np.array(C); n = int(L / (6 if k.far else 2.2)); zc = 5.0
    def at(d, r, a):
        d = min(max(d, 0), L); x, y = np.interp(d, s, C[:, 0]), np.interp(d, s, C[:, 1]); e = min(d + 1, L), max(d - 1, 0); tx, ty = np.interp(e[0], s, C[:, 0]) - np.interp(e[1], s, C[:, 0]), np.interp(e[0], s, C[:, 1]) - np.interp(e[1], s, C[:, 1]); m = math.hypot(tx, ty); w = np.array([x, y]) + r * math.cos(a) * np.array([-ty, tx]) / m
        q = w - k.F.c; return (q @ k.F.ex, q @ k.F.ey, zc + r * math.sin(a))
    for sg, r, w, st in ((1, 5.4, .42, 5), (-1, 4.7, .32, 5)):
        for j in range(st): k.tube([at(L * i / n, r, sg * 2 * PI * (L * i / n) / 34 + 2 * PI * j / st) for i in range(n + 1)], w, STEEL, LIT)
    P = [at(L * i / 60, 3.0, 0) for i in range(61)]; Q = [at(L * i / 60, 3.0, PI) for i in range(61)]
    for i in range(60): k.quad((*Q[i][:2], .35), (*P[i][:2], .35), (*P[i + 1][:2], .35), (*Q[i + 1][:2], .35), (.25, .2, .16), ROCK, True)

def war_memorial(k):                 # Civilian War Memorial: four tapering white pillars, 68 m ("the chopsticks")
    k.steps(9, .9, 3, GRANITE)
    for x in (-1.7, 1.7):
        for y in (-1.7, 1.7): k.box(x - 1.25, x + 1.25, y - 1.25, y + 1.25, .9, 67.5, (.62, .61, .59), top=(.75, .75))
    _hitr(k, 3.2)

def durian(k):                       # Esplanade: glass shells under 7,000 aluminium sunshades, the "durians"
    hl, hw, H = k.hl * .96, k.hw * .96, 35; n, m = (20, 7) if k.far else (40, 12); q = lambda i, j, o=0: ((hl + o) * math.cos(j * PI / 2 / m) ** .75 * math.cos(2 * PI * (i + .5 * (j % 2)) / n), (hw + o) * math.cos(j * PI / 2 / m) ** .75 * math.sin(2 * PI * (i + .5 * (j % 2)) / n), 5 + (H - 5) * math.sin(j * PI / 2 / m) + o * .4)
    k.cyl([(hl * .97, 0), (hl * .97, 5)], (.38, .33, .27), n=40, ry=hw / hl); k.loft([[q(i, j) for i in range(n)] for j in range(m)], (.10, .13, .13), GLASS); [k.hit(-hl * a, hl * a, -hw * b, hw * b) for a, b in ((.9, .4), (.7, .7), (.4, .9))]
    for j in range(m - 1):
        for i in range(n): a, b = q(i, j), q(i + 1, j); c = q(i + (0 if j % 2 == 0 else 1), j + 1); t = q(i + .5, j + .25, 1.5); k.tri(a, b, t, (.50, .48, .42), METAL, True); k.tri(c, a, t, (.42, .40, .35), METAL, True)

def conservatory(k):                 # Flower Dome (38 m) and Cloud Forest (58 m): column-free glass shells under raking steel ribs
    H, off = k.site.get("H", 38), k.site.get("off", .2); hl, hw = k.hl * .98, k.hw * .96; n, m = 28, 8; q = lambda i, j, o=0: (hl * .0 + (hl + o) * math.cos(2 * PI * i / n) * math.cos(j * PI / 2 / m) + off * hl * math.sin(j * PI / 2 / m), (hw + o) * math.sin(2 * PI * i / n) * math.cos(j * PI / 2 / m), (H + o) * math.sin(j * PI / 2 / m) ** .85)
    k.loft([[q(i, j) for i in range(n)] for j in range(m + 1)], (.26, .34, .36), GLASS, cap=False); [k.hit(-hl * a, hl * a, -hw * b, hw * b) for a, b in ((.9, .4), (.7, .7), (.4, .9))]; N = 13
    for i in range(N):
        x = -hl * .92 + i * 2 * hl * .92 / (N - 1); r = math.sqrt(1 - (x / hl) ** 2); top = (H + 3) * r ** .9; k.tube([(x + off * hl * math.sin(t) * .6, (hw + 2.5) * r * math.cos(t), max(top * math.sin(t), 0)) for t in np.linspace(0, PI, 13)], .9, (.62, .63, .64), METAL)

def mbs(k):                          # Marina Bay Sands: each 193 m tower is two slabs, the eastern one leaning in to meet the straight one at half height
    H = 193; hl = k.hl * .93; s = k.site.get("lean", 1); lean = k.site.get("splay", 20); g = (.20, .24, .27); f = lambda z: lean * max(1 - z / 100, 0) ** 1.5
    for a, b, d in ((-11, -1, 0), (0, 11, 1)):
        Z = (0, 20, 40, 60, 80, 100, H); k.loft([[(x, y, z) for x, y in ((-hl, s * a + s * d * f(z)), (hl, s * a + s * d * f(z)), (hl, s * b + s * d * f(z)), (-hl, s * b + s * d * f(z)))][::s] for z in Z], g if d == 0 else (.36, .36, .35), bld=bld_vec(3 if d == 0 else 2, H, .4, .9)); k.hit(-hl, hl, s * a + s * d * f(0), s * b + s * d * f(0))
    k.box(-hl * .9, hl * .9, min(-1 * s, s * (lean)), max(-1 * s, s * lean), 0, 20, g, GLASS)

def skypark(k):                      # SkyPark: the 340 m "ship" across the three towers at 193-207 m, palms and the 150 m pool along its edge
    from shapely.geometry import Polygon
    R = Polygon(k.site["ring"]); R = R if R.exterior.is_ccw else Polygon(list(R.exterior.coords)[::-1]); q = lambda P, z: [(*(((np.array(p) - k.F.c) @ k.F.ex), ((np.array(p) - k.F.c) @ k.F.ey)), z) for p in list(P.exterior.coords)[:-1]]
    import shapely
    I = R.buffer(-7); I = max(getattr(I, "geoms", [I]), key=lambda g: g.area); P = np.asarray(R.exterior.coords)[:-1]; T = shapely.constrained_delaunay_triangles(R) if hasattr(shapely, "constrained_delaunay_triangles") else shapely.delaunay_triangles(R)
    I2 = [((np.asarray(shapely.shortest_line(shapely.Point(p), I).coords)[-1])) for p in P]; lo = lambda L, z: [(*(((np.array(p) - k.F.c) @ k.F.ex), ((np.array(p) - k.F.c) @ k.F.ey)), z) for p in L]
    k.loft([lo(I2, 193), lo(P, 199), lo(P, 201.5)], (.58, .58, .57), METAL, cap=False)
    for g in T.geoms:
        if R.covers(g.representative_point()): a = q(g, 0)[:3]; [k.tri(*[(x, y, z) for x, y, _ in a], c, ROCK, True) for z, c in ((201.4, (.34, .31, .26)), (194.5, (.45, .45, .44)))]
    rng = np.random.default_rng(5); x0, y0, x1, y1 = R.bounds; n = 0
    while n < (0 if k.far else 60):
        p = rng.uniform((x0, y0), (x1, y1))
        if not I.contains(shapely.Point(p)): continue
        n += 1; x, y, z = lo([p], 201.4)[0]; k.beam((x, y, z), (x, y, z + 5), .3, (.15, .10, .06)); [k.tri((x, y, z + 5), (x + 2.2 * math.cos(a), y + 2.2 * math.sin(a), z + 4.4), (x + 2.2 * math.cos(a + .5), y + 2.2 * math.sin(a + .5), z + 4.6), GREEN, ROCK, True) for a in np.arange(0, 6.2, 1.05)]

def exhibition(k):                   # Royal Exhibition Building: 1880, cream stucco, long nave and transept, the 68 m Florentine dome
    c = (.50, .43, .31); k.stone(-76, 76, -15, 15, 0, 14, c); k.stone(-17, 17, -40, 40, 0, 16, c); k.pediment(-76, 76, -15, 15, 14, 7, (.28, .30, .31)); k.hit(-76, 76, -15, 15); k.hit(-17, 17, -40, 40)
    for s in (-1, 1): k.quad((-17 * s, -40, 16), (-17 * s, 40, 16), (0, 40, 23), (0, -40, 23), (.28, .30, .31), SLATE, True); k.tri((-17, s * 40, 16), (17, s * 40, 16), (0, s * 40, 23), c, ROCK, True); [k.stone(x - 3, x + 3, s * 40 - 3, s * 40 + 3, 0, 26, c) or k.dome(x, s * 40, 26, 2.8, 4, (.30, .33, .34), SLATE, 10, 1.5) for x in (-15, 15)]; [k.stone(s * 73 - 4, s * 73 + 4, y - 4, y + 4, 0, 20, c) or k.dome(s * 73, y, 20, 3.6, 5, (.30, .33, .34), SLATE, 10, 1.5) for y in (-13, 13)]
    k.cyl([(10.6, 20), (10.6, 36)], c, n=8, bld=bld_vec(6, 36)); k.cyl([(11.4, 36), (11.4, 37.2)], c, n=8); k.dome(0, 0, 37.2, 9.6, 21, (.34, .36, .37), SLATE, 8, 9, 8, 8); k.beam((0, 0, 66), (0, 0, 71), .2, GOLD, METAL)

def library(k):                      # State Library Victoria: columned portico on Swanston Street and the 35 m octagonal La Trobe reading room dome
    k.dome(0, 0, 30, 18.5, 9, (.36, .40, .41), COPPER, 8, 3, 8); k.cyl([(19.5, 14), (19.5, 30)], (.46, .43, .37), n=8, bld=bld_vec(6, 30)); x = k.site.get("portico", 0)
    if x:
        k.stone(x, x + math.copysign(9, x), -14, 14, 0, 3.2, LIME); [k.cyl([(1.0, 3.2), (.85, 13), (1.3, 14)], LIME, n=12, x=x + math.copysign(7.4, x), y=y) for y in np.linspace(-12.6, 12.6, 8)]; k.stone(x, x + math.copysign(9, x), -14, 14, 14, 16.4, LIME); k.hit(x, x + math.copysign(9, x), -14, 14)
        e = x + math.copysign(9, x); k.tri((e, -14, 16.4), (e, 14, 16.4), (e, 0, 21), LIME, ROCK, True); [k.quad((e, s * 14, 16.4), (e, 0, 21), (x, 0, 21), (x, s * 14, 16.4), LIME, SLATE, True) for s in (-1, 1)]

def spire(k):                        # Arts Centre spire: 162 m, the wrapped steel web skirt rising from the theatres roof into a lattice mast
    w = (.62, .63, .64); n = 12; prof = [(26, 12), (15, 20), (8.5, 32), (5.2, 50), (3.4, 75), (2.2, 105), (1.0, 140)]
    for i in range(0, n):
        for d in (0, 1, -1):
            if d and k.far: continue
            k.tube([(r * math.cos(2 * PI * (i + d * j * .5) / n), r * math.sin(2 * PI * (i + d * j * .5) / n), z) for j, (r, z) in enumerate(prof)], .42 if d == 0 else .26, w, LIT, .16)
    for r, z in prof[1:]: k.tube([(r * math.cos(t), r * math.sin(t), z) for t in np.linspace(0, 2 * PI, n + 1)], .25, w, LIT)
    k.beam((0, 0, 100), (0, 0, 162), .7, w, LIT, .2)

def flinders(k):                     # Flinders Street Station: ochre stucco, the arched corner entrance with its clocks, the copper dome, the Elizabeth Street clock tower
    c = (.56, .36, .12); hl, hw = k.hl, k.hw; k.stone(-hl, hl, -7, 7, 0, 15, c); k.cornice(hl, 7, 15, .8, .5, (.55, .5, .4)); k.hit(-hl, hl, -7, 7); e = k.site.get("corner", 1); x = e * (hl - 6)
    k.stone(x - 9, x + 9, -9, 9, 0, 21, c); k.hit(x - 9, x + 9, -9, 9)
    k.cyl([(8.0, 21), (8.0, 27)], c, n=16, x=x, bld=bld_vec(6, 27)); k.dome(x, 0, 27, 8.2, 9.5, VERD, COPPER, 16, 5, 8)
    for s in (-1, 1):
        T = np.linspace(0, PI, 11); [k.tri((x + 6.2 * math.cos(a), s * 9.06, 7 + 6.2 * math.sin(a)), (x + 6.2 * math.cos(b), s * 9.06, 7 + 6.2 * math.sin(b)), (x, s * 9.06, 7), (.10, .12, .13), GLASS, True) for a, b in zip(T[:-1], T[1:])]; k.box(x - 6.2, x + 6.2, s * 9.05 - .03, s * 9.05 + .03, 0, 7, (.06, .06, .07), GLASS); [k.cyl([(.55, 5.6), (.55, 6.7)], WHITE, LIT, 10, x=x - 5 + i * 1.25, y=s * 9.2) for i in range(9)]
    t = -e * (hl * .35); k.stone(t - 3.4, t + 3.4, -3.4, 3.4, 15, 31, c); [k.box(t - 1.8, t + 1.8, s * 3.45 - .05, s * 3.45 + .05, 25.6, 29.2, (.8, .78, .7), LIT) for s in (-1, 1)]; k.dome(t, 0, 31, 3.4, 4, VERD, COPPER, 10, 2)

def ferry(k):                        # Ferry Building: 201 m arcaded sandstone hall of three floors, the 75 m clock tower after the Giralda
    c = (.44, .42, .37); hl, hw = k.hl * .98, k.hw * .72; k.stone(-hl, hl, -hw, hw, 0, 14.5, c); k.cornice(hl, hw, 14.5, .9, .6, c); k.pediment(-hl * .97, hl * .97, -hw * .55, hw * .55, 15.4, 5, (.30, .33, .35)); k.hit(-hl, hl, -hw, hw); y = k.site.get("front", 1) * (hw - 6)
    k.stone(-5, 5, y - 5, y + 5, 0, 44, c); k.stone(-5.8, 5.8, y - 5.8, y + 5.8, 43, 44.4, c)
    for s in (-1, 1): k.box(-3.4, 3.4, y + s * 5.06 - .04, y + s * 5.06 + .04, 35, 41.8, (.78, .75, .66), LIT); k.box(s * 5.06 - .04, s * 5.06 + .04, y - 3.4, y + 3.4, 35, 41.8, (.78, .75, .66), LIT)
    for a, z0, z1 in ((4.2, 44.4, 54), (3.2, 54, 62)): [k.stone(p * a - .8, p * a + .8, y + q * a - .8, y + q * a + .8, z0, z1, c) for p in (-1, 1) for q in (-1, 1)]; k.stone(-a * .55, a * .55, y - a * .55, y + a * .55, z0, z1, c); k.stone(-a - 1.2, a + 1.2, y - a - 1.2, y + a + 1.2, z1 - .8, z1, c)
    k.cyl([(2.4, 62), (2.4, 66), (1.6, 66.5), (.2, 72)], c, n=8, y=y); k.beam((0, y, 71), (0, y, 80), .2, STEEL); k.box(.1, 3.4, y - .04, y + .04, 77.6, 79.8, RED)
    for i in range(33): x = -hl + 5 + i * (2 * hl - 10) / 32; abs(x) > 6 and k.box(x - 1.9, x + 1.9, (1 if y > 0 else -1) * (hw + .05) - .04, (1 if y > 0 else -1) * (hw + .05) + .04, .4, 6.6, (.06, .07, .08), GLASS)

def ssp_church(k):                   # Saints Peter and Paul, North Beach: white Romanesque, twin 58 m spires, rose window
    c = (.60, .59, .56); hl, hw = k.hl * .92, k.hw * .72; f = k.site.get("front", 1); k.stone(-hl, hl, -hw * .62, hw * .62, 0, 19, c); k.pediment(-hl, hl, -hw * .62, hw * .62, 19, 7, (.30, .25, .22)); k.hit(-hl, hl, -hw, hw); k.stone(-hl, hl, -hw, hw, 0, 12, c)
    for s in (-1, 1): x, y = f * (hl - 3.6), s * (hw - 3); k.stone(x - 3.6, x + 3.6, y - 3.6, y + 3.6, 0, 38, c); [k.box(x + a * 3.1 - .4, x + a * 3.1 + .4, y + b * 3.1 - .4, y + b * 3.1 + .4, 38, 42, c, top=(.38, .38)) for a in (-1, 1) for b in (-1, 1)]; k.cyl([(3.2, 38), (2.6, 44), (.05, 58)], c, n=8, x=x, y=y)
    X = f * (hl + .06); T = np.linspace(0, 2 * PI, 17); [k.tri((X, 3 * math.cos(a), 15 + 3 * math.sin(a)), (X, 3 * math.cos(b), 15 + 3 * math.sin(b)), (X, 0, 15), (.12, .16, .30), GLASS, True) for a, b in zip(T[:-1], T[1:])]; [k.box(X - .05, X + .05, y - 1.5, y + 1.5, .3, 5.6, (.10, .06, .03)) for y in (-5.4, 0, 5.4)]

def turntable(k):                    # Cable car turntable with a car on it: Powell-Hyde livery, maroon, cream and blue, open front seats
    k.cyl([(5.2, 0), (5.2, .10)], (.22, .15, .10), n=28); [k.box(-5, 5, y - .06, y + .06, .10, .15, IRON, METAL) for y in (-.53, 0, .53)]; m, cr, w = (.24, .03, .025), (.60, .52, .36), (.20, .10, .05)
    k.box(-3.9, 3.9, -1.05, 1.05, .55, .8, IRON); k.box(-3.9, .4, -1.1, 1.1, .8, 1.75, m); k.box(-3.9, .4, -1.08, 1.08, 1.75, 2.6, (.10, .11, .12), GLASS); [k.box(x - .07, x + .07, y - .07, y + .07, .8, 2.7, cr) for x in (-3.8, -2.4, -1.0, .4, 1.7, 2.9, 3.8) for y in (-1.05, 1.05)]; k.box(.6, 3.6, -.35, .35, .8, 1.3, w); k.box(3.7, 3.9, -1.1, 1.1, .8, 1.7, m)
    k.box(-4.1, 4.1, -1.2, 1.2, 2.7, 2.95, cr); k.box(-3.6, 3.4, -.75, .75, 2.95, 3.3, m); [k.ball(s * 4.0, 0, 1.4, .16, (.95, .85, .6), LIT) for s in (-1, 1)]; k.beam((1.2, 0, 1.2), (1.2, 0, 2.0), .08, STEEL); [k.cyl([(.3, .15), (.3, .5)], IRON, n=8, x=x, y=y) for x in (-2.6, 2.6) for y in (-.53, .53)]; k.hit(-4.1, 4.1, -1.2, 1.2, 3.3)

def colunas(k):                      # Cais das Colunas: marble steps into the Tagus between two columns
    k.stone(-12, 12, -8, 8, 0, .9, WHITE)
    for s in (-1, 1): k.stone(s * 7 - .9, s * 7 + .9, -7, -5.2, 0, 1.8, WHITE); k.cyl([(.55, 1.8), (.5, 6.2), (.75, 6.6)], WHITE, n=12, x=s * 7, y=-6.1); k.ball(s * 7, -6.1, 7.2, .5, WHITE); k.hit(s * 7 - 1, s * 7 + 1, -7.1, -5.1)

def castelo(k):                      # Castelo de Sao Jorge: crenellated curtain walls 10 m high along the real outline, square towers at the corners
    from shapely.geometry import Polygon
    c = (.38, .32, .23); P = Polygon(k.site["ring"]).simplify(2.5); R = [((np.array(p) - k.F.c) @ k.F.ex, (np.array(p) - k.F.c) @ k.F.ey) for p in list(P.exterior.coords)[:-1]]; R = R if P.exterior.is_ccw else R[::-1]; n = len(R)
    for i in range(n):
        a, b = np.array(R[i]), np.array(R[(i + 1) % n]); d = b - a; L = np.hypot(*d); d /= max(L, 1e-6); m = np.array([-d[1], d[0]]); q = lambda u, v, z: (*(a + d * u + m * v), z)
        if L < 3: continue
        k.loft([[q(0, 0, 0), q(L, 0, 0), q(L, 2.2, 0), q(0, 2.2, 0)], [q(0, 0, 10), q(L, 0, 10), q(L, 2.2, 10), q(0, 2.2, 10)]], c, bld=bld_vec(6, 10)); [k.loft([[q(u, 0, 10), q(u + .9, 0, 10), q(u + .9, .6, 10), q(u, .6, 10)], [q(u, 0, 11.3), q(u + .9, 0, 11.3), q(u + .9, .6, 11.3), q(u, .6, 11.3)]], c) for u in np.arange(.4, L - 1, 1.9)] if not k.far else None
        N = max(1, int(L / 6)); [k.hit(*sorted((q(L * j / N, 0, 0)[0], q(L * (j + 1) / N, 2.2, 0)[0])), *sorted((q(L * j / N, 0, 0)[1], q(L * (j + 1) / N, 2.2, 0)[1])), 10) for j in range(N)]
        if L > 14: x, y = a; k.stone(x - 3.4, x + 3.4, y - 3.4, y + 3.4, 0, 14.5, c); k.hit(x - 3.4, x + 3.4, y - 3.4, y + 3.4); [k.stone(x + p * 2.8 - .5, x + p * 2.8 + .5, y + r * 2.8 - .5, y + r * 2.8 + .5, 14.5, 15.8, c) for p in (-1, 0, 1) for r in (-1, 0, 1) if p or r]

def palacio_cristal(k):              # Palacio de Cristal: 1887 iron and glass Greek cross, 22 m dome, brick plinth with tiles
    g, f, b = (.30, .37, .39), (.55, .56, .55), (.36, .17, .09); hl, hw = k.hl * .95, k.hw * .95; A = ((-hl, hl, -7, 7), (-9, 9, -hw, hw))
    for x0, x1, y0, y1 in A: k.box(x0, x1, y0, y1, 0, 1.3, b); k.box(x0 + .1, x1 - .1, y0 + .1, y1 - .1, 1.3, 10.5, g, GLASS); k.hit(x0, x1, y0, y1)
    n = 8; T = np.linspace(0, PI, n + 1); [k.quad((-hl, -7 * math.cos(a), 10.5 + 4 * math.sin(a)), (hl, -7 * math.cos(a), 10.5 + 4 * math.sin(a)), (hl, -7 * math.cos(c), 10.5 + 4 * math.sin(c)), (-hl, -7 * math.cos(c), 10.5 + 4 * math.sin(c)), g, GLASS) for a, c in zip(T[:-1], T[1:])]; k.dome(0, 0, 14, 7.6, 7.5, g, GLASS, 12, 1.5, 12)
    for x in np.arange(-hl, hl + .1, 3.2): [k.beam((x, y, 0), (x, y, 10.6), .22, f, METAL) for y in (-7, 7)]
    [k.cyl([(.5, 0), (.4, 8), (.7, 8.8)], WHITE, n=10, x=x, y=-k.site.get("front", 1) * (hw + 2.2)) for x in (-6, -2.4, 2.4, 6)]

def fists(k):                        # Gangnam Style: the 5.3 m bronze pair of crossed hands from the horse dance
    k.stone(-4.6, 4.6, -2.2, 2.2, 0, .4, GRANITE); g = (.42, .28, .09)
    for s in (-1, 1): k.beam((s * 4.2, s * .5, 1.0), (-s * .4, s * .5, 3.5), 1.5, g, METAL, 1.1); k.ball(-s * .9, s * .5, 4.0, 1.15, g, METAL, .95); [k.beam((-s * (.4 + .42 * i), s * .5 - .7, 4.5), (-s * (.7 + .42 * i), s * .5 + .5, 4.3), .42, g, METAL) for i in range(4)]; k.beam((s * 4.3, s * .5, .9), (s * 3.6, s * .5, 1.35), 1.8, (.05, .05, .06), METAL)
    k.hit(-4.4, 4.4, -1.6, 1.6)

def hanok(k):                        # Korean temple hall: stone terrace, red columns, dancheong green and blue brackets, dark giwa tile roof
    hl, hw = min(k.hl * .72, 16), min(k.hw * .66, 9); h = k.site.get("wall", 5.2); k.stone(-hl - 2, hl + 2, -hw - 2, hw + 2, 0, 1.3, GRANITE); k.box(-hl, hl, -hw, hw, 1.3, 1.3 + h, (.42, .30, .18)); k.hit(-hl - 2, hl + 2, -hw - 2, hw + 2); n = 6
    for i in range(n): x = -hl + 2 * hl * i / (n - 1); [k.cyl([(.32, 1.3), (.3, 1.3 + h)], (.34, .05, .03), n=8, x=x, y=s * (hw + .1)) for s in (-1, 1)]; i < n - 1 and [k.box(x + .8, x + 2 * hl / (n - 1) - .8, s * (hw + .06) - .04, s * (hw + .06) + .04, 1.8, 1.3 + h * .72, (.06, .20, .12)) for s in (-1, 1)]
    k.box(-hl - .7, hl + .7, -hw - .7, hw + .7, 1.3 + h, 2.2 + h, (.05, .26, .20)); k.box(-hl - 1.2, hl + 1.2, -hw - 1.2, hw + 1.2, 2.2 + h, 2.7 + h, (.40, .06, .04)); k.hip(-hl, hl, -hw, hw, 2.7 + h, hw * .72 + 1.2, (.055, .06, .065), lift=1.1, over=2.4, ridge=.62)

def bb_towers(k):                    # Brooklyn Bridge: two granite towers of 84 m with paired Gothic arches 486 m apart, four main cables, fan stays
    g = (.33, .29, .24); D = 243.0
    for s in (-1, 1):
        x = s * D
        for y in (-15.5, 0, 15.5): w = 4.2 if y else 3.2; k.stone(x - 5, x + 5, y - w / 2 - (.6 if y else 0), y + w / 2 + (.6 if y else 0), 0, 60, g); k.hit(x - 5, x + 5, y - w / 2, y + w / 2)
        for y in (-7.8, 7.8):      # pointed arches
            for u in (-1, 1): [k.stone(x - 5, x + 5, *sorted((y + u * a, y + u * 6.6)), z, z + 3.1, g) for a, z in ((5.6, 41), (4.6, 44), (3.3, 47), (1.7, 50))]
        k.stone(x - 5, x + 5, -18, 18, 53, 78, g); k.stone(x - 6, x + 6, -19, 19, 78, 81, g); k.stone(x - 5, x + 5, -18, 18, 81, 84, g)
    for y in (-14.5, -4.5, 4.5, 14.5):
        c = lambda x: 45 + 37 * (x / D) ** 2 if abs(x) <= D else 82 - 37 * ((abs(x) - D) / 284); k.tube([(x, y, c(x)) for x in np.linspace(-D - 284, D + 284, 45)], .55, STEEL)
        if not k.far: [k.beam((x, y, c(x)), (x, y, 41), .12, STEEL) for x in np.arange(-D - 240, D + 241, 20) if c(x) > 44]; [k.beam((s * D, y, 80), (s * (D - e), y, 41), .12, STEEL) for s in (-1, 1) for e in (-110, -80, -50, 50, 80, 110)]


# ================================================================================================ where they stand
def S(fn, size=None, yaw=None, drop=False, inside=0.0, **o):
    """size = (length, width) around a point; yaw = direction of the long side in degrees (east = 0) when the outline does not tell;
    drop = replaces the extruded building(s) of this outline; inside = replaces every building and part within this many metres of it"""
    return dict(fn=fn, size=size, yaw=yaw, drop=drop, inside=inside, **o)

SITES = {      # (bb_towers, the Brooklyn Bridge, waits for a NYC tile that reaches it: none is shipped east of the FDR there)
    "nyc": {"wsq_arch": S(wsq_arch, drop=True), "guggenheim": S(guggenheim, yaw=-119, drop=True), "vessel": S(vessel, drop=True), "columbus": S(columbus, yaw=-30, drop=True), "atlas": S(atlas, (6, 6), 119), "bull": S(bull, (6, 3), 60), "bethesda": S(bethesda)},
    "london": {"wellington": S(wellington, drop=True), "victoria": S(victoria, yaw=-52, drop=True), "eros": S(eros, drop=True), "monument_7": S(monument_fire, drop=True)},
    "paris": {"obelisk": S(obelisk, drop=True, inside=1), "vendome": S(vendome, drop=True, inside=1), "st_denis": S(st_denis, drop=True, inside=1), "st_martin_3": S(st_martin, drop=True, inside=1), "louvre": S(louvre, drop=True, inside=1), "grand_palais": S(grand_palais, drop=True), "madeleine": S(madeleine, drop=True), "fleuves": S(concorde), "mers": S(concorde), "alex3": S(alex3)},
    "tokyo": {"hachiko": S(hachiko, (2, 2), 60), "torii": S(torii, drop=True), "cocoon": S(cocoon, drop=True, inside=1), "godzilla": S(godzilla, yaw=40), "love": S(love, (4, 2), 0), "gym": S(yoyogi, drop=True), "s109": S(s109), "kabuki_gate": S(kabuki_gate, (12, 1.2), -16)},
    "losangeles": {"disney": S(disney, drop=True, inside=0), "angels": S(angels), "chinatown": S(la_dragons), "watchtower": S(yagura, drop=True)},
    "chicago": {"bean": S(bean, drop=True), "buckingham": S(buckingham), "pritzker": S(pritzker, yaw=180, drop=True), "picasso": S(picasso, drop=True), "flamingo": S(flamingo, (18, 8), 90), "marina1": S(marina, drop=True, inside=1), "marina2": S(marina, drop=True, inside=1), "crown1": S(crown, yaw=0, drop=True), "crown2": S(crown, yaw=180, drop=True), "lion_2": S(lions, yaw=180, drop=True), "lion_3": S(lions, yaw=180, drop=True)},
    "miami": {"torch": S(torch, (3, 3), 0)},
    "toronto": {"sign": S(sign, yaw=16, drop=True), "cityhall": S(tor_cityhall, drop=True, inside=0), "rogers": S(rogers, drop=True), "sharp": S(sharp, drop=True)},
    "berlin": {"reichstag": S(reichstag, yaw=90, drop=True, inside=0, front=1), "weltzeit": S(weltzeit, drop=True, inside=1), "neptun": S(neptun_berlin), "stelae": S(stelae), "charlie": S(charlie, (4, 6), 0), "marx_3": S(marx)},
    "barcelona": {"arc": S(arc_triomf, drop=True, inside=1), "font": S(gracia), "canaletes": S(canaletes, (2, 2), 0), "gat": S(cat, (7, 3), 35)},
    "amsterdam": {"magere": S(magere), "monument": S(nat_monument, yaw=0, drop=True), "rembrandt_2": S(rembrandt, (3, 3), 0)},
    "singapore": {"merlion": S(merlion, (6, 6), 20), "supertrees": S(supertrees, (80, 80), 0), "helix": S(helix), "war": S(war_memorial, drop=True), "concert": S(durian, drop=True), "theatre": S(durian, drop=True), "flower": S(conservatory, drop=True, H=38, off=.18), "cloud": S(conservatory, drop=True, H=58, off=-.25),
                  "mbs1": S(mbs, drop=True), "mbs2": S(mbs, drop=True), "mbs3": S(mbs, drop=True), "skypark_2": S(skypark, drop=True), "raffles": S(raffles, (3, 3), 0)},
    "melbourne": {"spire": S(spire, drop=False), "exhibition": S(exhibition, drop=True), "library": S(library), "flinders": S(flinders, drop=True)},
    "madrid": {"alcala": S(alcala, drop=True, inside=1), "cibeles": S(cibeles, yaw=0, drop=True), "neptuno": S(neptuno, yaw=0), "oso": S(oso, drop=True), "colon": S(colon, (8, 8), 0), "caido": S(caido, (10, 10), 0), "felipe3": S(equestrian, drop=True), "alfonso": S(alfonso, yaw=106), "cervantes": S(cervantes, drop=True, yaw=125), "cristal": S(palacio_cristal, drop=True, inside=0)},
    "seoul": {"gangnam": S(fists, (9, 4), 23), "bongeunsa_80": S(hanok, drop=True), "bongeunsa_94": S(hanok, drop=True, wall=6.0), "bongeunsa_140": S(hanok, drop=True, wall=3.6), "bell": S(hanok, drop=True, wall=6.4)},
    "sanfrancisco": {"dewey": S(dewey, yaw=9, drop=True), "dragon": S(dragon_gate, (20, 2), 9), "ferry": S(ferry, drop=True), "stpeter": S(ssp_church, drop=True), "turn_powell": S(turntable, (11, 11), 81), "turn_hyde": S(turntable, (11, 11), 81), "turn_taylor": S(turntable, (11, 11), 81)},
    "lisbon": {"arco_3": S(augusta, drop=True, inside=1), "restaur": S(restauradores, drop=True), "pombal": S(pombal, drop=True), "pedro_8": S(dpedro, drop=True), "jose_3": S(dom_jose, drop=True, yaw=-73), "colunas": S(colunas, yaw=17), "castelo": S(castelo)},
}

import landmark_towers; landmark_towers.add(SITES, S)      # New York's towers

_SITES = None


def sites(city):
    """{key: site} of a city: geometry from landmark_sites.json + options from SITES"""
    global _SITES
    if _SITES is None: _SITES = json.load(open(os.path.join(HERE, "landmark_sites.json")))
    G = _SITES.get(city, {}); return {k: {**o, **G[k], "key": k} for k, o in SITES.get(city, {}).items() if k in G}


def polygon(s):
    """footprint of a site: its outline, or `size` around its point"""
    from shapely.geometry import Polygon
    if s.get("size") or not s.get("ring"):
        L, W = s["size"]; a = math.radians(s["yaw"] or 0); c, d = math.cos(a), math.sin(a); x, y = s["at"]
        return Polygon([(x + c * u - d * v, y + d * u + c * v) for u, v in ((-L / 2, -W / 2), (L / 2, -W / 2), (L / 2, W / 2), (-L / 2, W / 2))])
    P = Polygon(s["ring"]); return P if P.is_valid else max(getattr(P.buffer(0), "geoms", [P.buffer(0)]), key=lambda g: g.area)


def frame(s):
    P = polygon(s); F = Frame(P)
    if s.get("yaw") is not None:      # the outline gives the size, `yaw` which way the long side points
        a = math.radians(s["yaw"]); ex = np.array([math.cos(a), math.sin(a)]); q = np.asarray(P.exterior.coords) - F.c; F.ex, F.ey = ex, np.array([-ex[1], ex[0]]); u, v = q @ F.ex, q @ F.ey
        F.c = F.c + F.ex * (u.max() + u.min()) / 2 + F.ey * (v.max() + v.min()) / 2; F.hl, F.hw, F.yaw = (u.max() - u.min()) / 2, (v.max() - v.min()) / 2, a
    return F


def build(A, s, far):
    """draw site s; returns triangles added"""
    t = A["facade"].tris + A["roof"].tris; s["fn"](K(A, frame(s), far, s)); return A["facade"].tris + A["roof"].tris - t


def colliders(s):
    k = K({"facade": _Null(), "roof": _Null()}, frame(s), False, s); s["fn"](k); F = k.F; out = []
    for x0, x1, y0, y1, h in k.boxes:
        c = F.p((x0 + x1) / 2, (y0 + y1) / 2, 0); out.append(dict(cx=round(c[0], 2), cy=round(c[1], 2), z0=0.0, z1=float(h), hx=round((x1 - x0) / 2, 2), hy=round((y1 - y0) / 2, 2), yaw=round(math.atan2(F.ex[1], F.ex[0]), 4)))
    return out


if __name__ == "__main__":
    from buildings import Acc
    for c in SITES:
        S_ = sites(c)
        for k in SITES[c]:
            if k not in S_: print(f"{c}/{k}: NO SITE DATA"); continue
            r = []
            for far in (False, True):
                A = {"facade": Acc("facade"), "roof": Acc("roof")}; build(A, S_[k], far); P = np.concatenate([np.concatenate(a.p) for a in A.values() if a.p]); r.append(f"{sum(a.tris for a in A.values()):6d}")
            print(f"{c:13s}{k:14s} tris {r[0]} far {r[1]}  z {P[:, 2].min():6.1f}..{P[:, 2].max():6.1f}  {np.ptp(P[:, 0]):5.0f} x {np.ptp(P[:, 1]):4.0f} m  colliders {len(colliders(S_[k]))}{'  NaN' if not np.isfinite(P).all() else ''}")
