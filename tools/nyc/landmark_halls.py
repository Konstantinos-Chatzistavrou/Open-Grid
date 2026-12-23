#!/usr/bin/env python3
"""Classical stone fronts with real openings: windows set back in the wall, engaged columns, entablature, balustrade, portico. Outlines: OpenStreetMap.
Heights: published figures. Bays, orders and proportions: measured on photographs (Wikimedia Commons), which are only looked at: no picture is in the game.
Own geometry. `k` is landmark_models.K: x along the long side, y across, z up, metres."""
import math

import numpy as np

import landmarks3d as L3
from landmarks3d import bld_vec
from landmark_towers import DARK, PI, PLAIN, WINDOWS, block, wall

ROCK, TILES, SLATE, METAL, GLASS, COPPER, LIT = range(7)
PANE = (.045, .055, .065)


class Side:
    """a straight wall a -> b, outside on the right hand: P(u along, o outwards, z)"""
    def __init__(self, k, a, b):
        self.k, self.a = k, np.array(a, float); d = np.array(b, float) - self.a; self.L = float(np.linalg.norm(d)); self.t = d / self.L; self.n = np.array([self.t[1], -self.t[0]])

    def P(self, u, o, z): return (*(self.a + self.t * u + self.n * o), z)

    def one(self, pts, rgb, to, code=ROCK):
        """a flat piece of stone or wood seen from one side only: from the point `to` (u, o, z). Four shared corners, on the facade material."""
        q = np.array([self.k.P(self.P(*p)) for p in pts], float); n = np.cross(q[1] - q[0], q[2] - q[0]); l = np.linalg.norm(n)
        if l < 1e-9: return
        n /= l; uv = [(p[0] + p[1], p[2]) for p in pts]; f = [(0, 1, 2), (0, 2, 3)][:len(q) - 2]
        if n @ (np.array(self.k.P(self.P(*to))) - q[0]) < 0: n, f = -n, [t[::-1] for t in f]
        self.k.Fa.add(q, f, np.repeat(n[None], len(q), 0), uv, np.repeat(np.array([[*rgb, 1.0]], np.float32), len(q), 0), bld_vec(PLAIN, 20))

    def face(self, u0, u1, z0, z1, rgb, top, o=0.0):
        """flat stone; the facade shader draws it (floodlit at night like the rest of the building)"""
        if u1 - u0 > .01 and z1 - z0 > .01: self.one([(u0, o, z0), (u1, o, z0), (u1, o, z1), (u0, o, z1)], rgb, (u0, o + 9, z0))

    def bar(self, u0, u1, o0, o1, z0, z1, rgb, top):
        """block standing proud of the wall (string course, sill, plinth, entablature)"""
        self.face(u0, u1, z0, z1, rgb, top, o1)
        [self.one([(u0, o1, z), (u1, o1, z), (u1, o0, z), (u0, o0, z)], rgb, (u0, o0, z + w)) for z, w in ((z1, 9), (z0, -9))]
        for u, w in ((u0, -9), (u1, 9)): self.one([(u, o, z) for o, z in ((o0, z0), (o1, z0), (o1, z1), (o0, z1))], rgb, (u + w, o1, z1))


def opening(s, c, w, z0, z1, rgb, arched, depth=.5, bars=True, glass=PANE):
    """the reveal and the glass of one window or door; w wide around c; arched: a half circle on top, z1 is its crown"""
    k, r = s.k, w / 2; sp = z1 - r if arched else z1; T = np.linspace(0, PI, 7) if arched else ()
    O = [(c - r, z0), (c + r, z0)] + ([(c + r * math.cos(t), sp + r * math.sin(t)) for t in T] if arched else [(c + r, z1), (c - r, z1)])
    for (u0, a), (u1, b) in zip(O, O[1:] + O[:1]):
        if abs(u0 - u1) + abs(a - b) > .01: s.one([(u0, 0, a), (u1, 0, b), (u1, -depth, b), (u0, -depth, a)], np.array(rgb) * .8, (c, 0, (z0 + sp) / 2))
    k._fan([k.P(s.P(u, -depth, z)) for u, z in O], k.c(glass), GLASS)
    if bars and not k.far:
        f = (.42, .41, .38); e = -depth + .05; s.one([(c - .06, e, z0), (c + .06, e, z0), (c + .06, e, z1), (c - .06, e, z1)], f, (c, 9, z0))
        for z in np.linspace(z0, sp, 4)[1:]: s.one([(c - r, e, z - .05), (c + r, e, z - .05), (c + r, e, z + .05), (c - r, e, z + .05)], f, (c, 9, z))


def front(k, a, b, n, rows, z0, z1, rgb, trim=None, ends=0.0, lean=False, depth=.5):
    """wall a -> b with n bays; rows = [(bottom, top, width, form)], form 'arch', 'flat' or 'ped' (a small gable over it);
    lean: sills and mouldings as single faces (long palaces)"""
    s = Side(k, a, b); trim = np.array(rgb) * 1.08 if trim is None else trim
    if k.far: wall(k, a, b, z0, z1, rgb, kind=WINDOWS); return s
    B = (s.L - 2 * ends) / n; s.face(0, ends, z0, z1, rgb, z1); s.face(s.L - ends, s.L, z0, z1, rgb, z1)
    for i in range(n):
        u0 = ends + B * i; c, u1 = u0 + B / 2, u0 + B; z = z0
        for lo, hi, w, form in rows:
            r = w / 2; s.face(u0, u1, z, lo, rgb, z1); s.face(u0, c - r, lo, hi, rgb, z1); s.face(c + r, u1, lo, hi, rgb, z1); arched = form == "arch"
            if arched:                                       # the two corners beside the round head
                sp = hi - r
                for sg in (-1, 1):
                    T = np.linspace(0, PI / 2, 4); q = [(c + sg * r * math.cos(t), sp + r * math.sin(t)) for t in T]
                    for (x0, y0), (x1, y1) in zip(q[:-1], q[1:]): s.one([(c + sg * r, 0, hi), (x0, 0, y0), (x1, 0, y1)], rgb, (c, 9, lo))
                m = lambda t, e: (c + (r + e) * math.cos(t), .1, sp + (r + e) * math.sin(t))          # the moulding round the arch
                for t0, t1 in zip(np.linspace(0, PI, 7)[:-1], np.linspace(0, PI, 7)[1:]): s.one([m(t0, .02), m(t0, .32), m(t1, .32), m(t1, .02)], trim, (c, 9, lo))
            elif lean: s.face(c - r - .3, c + r + .3, hi, hi + .35, trim, z1, .12)
            else: s.bar(c - r - .3, c + r + .3, 0, .28, hi, hi + .35, trim, z1)
            if form == "ped": s.one([(c - r - .5, .3, hi + .35), (c + r + .5, .3, hi + .35), (c, .3, hi + 1.15)], trim, (c, 9, hi)); [s.one([(c + g * (r + .5), .3, hi + .35), (c, .3, hi + 1.15), (c, 0, hi + 1.15), (c + g * (r + .5), 0, hi + .35)], trim, (c, 0, hi - 9)) for g in (-1, 1)]
            (s.face(c - r - .25, c + r + .25, lo - .3, lo, trim, z1, .12) if lean else s.bar(c - r - .25, c + r + .25, 0, .22, lo - .3, lo, trim, z1)); opening(s, c, w, lo, hi, rgb, arched, depth); z = hi
        s.face(u0, u1, z, z1, rgb, z1)
    return s


def entablature(s, z, h, rgb, u0=0.0, u1=None, o=.0, rail=0.0, posts=True, bands=((0, .36, .18), (.36, .72, .10), (.72, .84, .5), (.84, 1, .95))):
    """architrave, frieze and cornice of height h above z; rail: height of a balustrade on top"""
    u1 = s.L if u1 is None else u1; top = z + h
    for a, b, d in bands: s.bar(u0 - d, u1 + d, -.3, o + d, z + a * h, z + b * h, rgb, top)
    if rail:
        k = s.k; s.bar(u0, u1, -.35, o + .1, top, top + .25, rgb, top); s.bar(u0, u1, -.35, o + .1, top + rail - .25, top + rail, rgb, top); n = max(1, round((u1 - u0) / (3.4 if posts else 6)))
        for i in range(n + 1): u = u0 + (u1 - u0) * i / n; s.bar(max(u - .35, u0), min(u + .35, u1), -.35, o + .1, top + .25, top + rail - .25, rgb, top)
        if posts and not k.far:
            for u in np.arange(u0 + .5, u1 - .4, .62): k.beam(s.P(u, o - .12, top + .2), s.P(u, o - .12, top + rail - .2), .2, rgb)
        else: s.face(u0, u1, top + .25, top + rail - .25, np.array(rgb) * .8, top, o - .1)


def column(s, u, o, z0, z1, r, rgb, top, n=12):
    """fluted Corinthian or Ionic shaft (about ten diameters high) on a square plinth, spreading capital"""
    k = s.k; x, y, _ = s.P(u, o, 0); h = z1 - z0; c = r * 2.1
    k.cyl([(r * 1.35, z0), (r * 1.3, z0 + r * .5), (r, z0 + r * .8), (r * .97, z0 + h * .4), (r * .85, z1 - c), (r * .95, z1 - c * .9), (r * 1.25, z1 - c * .25), (r * 1.4, z1 - c * .2), (r * 1.4, z1)], rgb, n=7 if k.far else n, x=x, y=y, bld=bld_vec(PLAIN, top))


def library(k):           # State Library Victoria, 1856-1913: Swanston Street front with eight Corinthian columns, two storeys of windows, octagonal reading room (dome 35 m)
    s0, d = (.47, .43, .355), (.40, .365, .30); H = 17.2; x = 79.2; W = [(-83.9, -44.5), (x - 9, -44.5), (x - 9, 45), (-83.9, 45)]
    block(k, W, 0, 15.5, s0, roof=(.22, .23, .24)); k.hit(-83.9, x, -44.5, 45, 16)
    lo, up = (3.4, 7.7, 1.9, "arch"), (10.0, 13.4, 1.6, "ped"); G = dict(rows=[lo, up], z0=0, z1=13.9, rgb=s0)
    walls = [((x, -32), (x, -10.4), 6), ((x, 11.8), (x, 33), 6)]                                    # the two wings
    for a, b, n in walls:
        s = front(k, a, b, n, **G); s.bar(0, s.L, 0, .5, 0, 2.2, d, H); s.bar(0, s.L, 0, .25, 8.7, 9.2, d, H); entablature(s, 13.9, 2.4, s0, o=.9, rail=1.5)
        for i in range(n + 1): column(s, min(max(s.L * i / n, .7), s.L - .7), .55, 2.2, 13.9, .55, s0, H, 7)
    for a, b in (((83.1, -43.5), (83.1, -32)), ((83.8, 33), (83.8, 45.9))):                            # the end pavilions
        P = (a, b); e = [((x - 9, a[1]), a, 2), (a, b, 2), (b, (x - 9, b[1]), 2)]
        for i, (p, q, n) in enumerate(e): s = front(k, p, q, n, **G); s.bar(0, s.L, 0, .4, 0, 2.2, d, H); s.bar(0, s.L, 0, .25, 8.7, 9.2, d, H); entablature(s, 13.9, 2.4, s0, o=.3, rail=1.5); [s.bar(u, u + 1.1, 0, .3, 2.2, 13.9, np.array(s0) * 1.05, H) for u in (0, s.L - 1.1)]
        k._fan([k.P(p) for p in ((x - 9, a[1], 16.3), (*a, 16.3), (*b, 16.3), (x - 9, b[1], 16.3))], k.c((.22, .23, .24)), ROCK); k.hit(x - 9, a[0], a[1], b[1], 16)
    k._fan([k.P(p) for p in ((x - 9, -32, 16.2), (x, -32, 16.2), (x, 33, 16.2), (x - 9, 33, 16.2))], k.c((.22, .23, .24)), ROCK)
    y0, y1, e = -10.4, 11.8, 88.2; c = (y0 + y1) / 2                                                     # the portico: eight columns, steps, pediment 23 m high
    s = front(k, (x, y0), (x, y1), 5, [(2.4, 8.0, 2.0, "arch"), (10.0, 13.2, 1.6, "flat")], 0, 13.9, s0); p = Side(k, (e, y0), (e, y1))
    for i in range(12): z = 2.2 * i / 12; k.box(x, e + 1.4 + (12 - i) * .36, y0 - .6, y1 + .6, z, z + 2.2 / 12, d)
    for i in range(8): column(p, .75 + (p.L - 1.5) * i / 7, -.9, 2.2, 13.9, .68, s0, H, 16)
    for y in (y0 + .75, y1 - .75): [k.cyl([(.9, 2.2), (.68, 2.7), (.6, 12.4), (.95, 13.9)], s0, n=12, x=u, y=y, bld=bld_vec(PLAIN, H)) for u in (x + 1.0, x + 4.6)]
    k.box(x, e, y0, y1, 13.7, 13.9, d); entablature(p, 13.9, 2.4, s0)
    for a, b in (((x, y0), (e, y0)), ((e, y1), (x, y1))): entablature(Side(k, a, b), 13.9, 2.4, s0)
    z = 16.3; w = .9; k.tri((e - .6, y0, z), (e - .6, y1, z), (e - .6, c, 21.6), d, ROCK, True)
    for g, y in ((-1, y0 - w), (1, y1 + w)):                                                          # raking cornices and the roof behind them
        k.quad((e + w, y, z), (e + w, c, 22.4), (x - 8, c, 22.4), (x - 8, y, z), (.24, .25, .26), SLATE, True); k.quad((e + w, y, z - .1), (e + w, y, z + .8), (e + w, c, 22.9), (e + w, c, 21.9), s0, ROCK, True); k.quad((e + w, y, z - .1), (e + w, c, 21.9), (e - .6, c, 21.9), (e - .6, y, z - .1), s0, ROCK, True)
    k.beam((e - 1, c, 22.4), (e - 1, c, 31), .16, (.6, .6, .58), METAL); k.hit(x, e, y0, y1, 13)
    k.cyl([(19.6, 13), (19.6, 27.6), (20.4, 27.8), (20.4, 28.6), (19.4, 28.8)], (.46, .43, .37), n=8, bld=bld_vec(WINDOWS, 28.6)); k.dome(0, 0, 28.7, 18.6, 10.5, (.30, .345, .355), COPPER, 8, 3, 8)
    if not k.far:                                                                                      # the glazed panels of the dome, three rows on each of its eight sides
        for i in range(8):
            for z0, z1 in ((.22, .42), (.48, .66), (.71, .86)):
                q = lambda f, h: (lambda t, r: (r * math.cos(t), r * math.sin(t), 28.7 + 10.5 * h + .1))((i + f) * PI / 4, 18.75 * math.sqrt(1 - h * h) * math.cos(PI / 8) / math.cos((f - .5) * PI / 4)); k.quad(q(.2, z0), q(.8, z0), q(.8, z1), q(.2, z1), (.30, .36, .39), GLASS, True)


class _World:
    """frame of a building that is given in city coordinates"""
    ex, ey, c = np.array([1.0, 0.0]), np.array([0.0, 1.0]), np.zeros(2); hl = hw = yaw = 0.0
    def p(self, x, y, z): return np.array([x, y, z], float)


def inset(ring, d):
    """the ring (outside on the right hand) moved inwards by d, vertex for vertex"""
    P = np.array(ring, float); t = np.roll(P, -1, 0) - P; t /= np.linalg.norm(t, axis=1)[:, None]; n = np.column_stack([-t[:, 1], t[:, 0]]); m = np.roll(n, 1, 0); b = n + m
    return P + b * (d / np.maximum((b * n).sum(1), .5))[:, None]


def pavilion(k, x, y, w, d, yaw, z0, H, top, rgb, gable=1):
    """a pavilion rising above the wings: storey of three arched windows between paired columns, pediment, square slate dome with a metal crest"""
    a = math.radians(yaw); ex, ey = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)]); c = np.array([x, y]); q = lambda u, v: tuple(c + ex * u + ey * v)
    C = [q(-w / 2, -d / 2), q(w / 2, -d / 2), q(w / 2, d / 2), q(-w / 2, d / 2)]
    for i, (p, e) in enumerate(zip(C, C[1:] + C[:1])):
        s = front(k, p, e, 3, [(z0 + 1.8, H - 2.6, 1.9, "arch")], z0, H - 1.6, rgb, ends=1.5); entablature(s, H - 1.6, 1.6, rgb, o=.35)
        if not k.far: [k.cyl([(.44, z0 + 1.0), (.37, H - 2.5), (.6, H - 1.6)], rgb, n=6, x=s.P(u, .45, 0)[0], y=s.P(u, .45, 0)[1], bld=bld_vec(PLAIN, H), cap=False) for f in np.linspace(0, 1, 4) for u in ((1.5 + (s.L - 3) * f - .55, 1.5 + (s.L - 3) * f + .55))]
        if i == 0 or i == 2 and gable > 1: g = 3.4; k.tri(s.P(1, .8, H), s.P(s.L - 1, .8, H), s.P(s.L / 2, .8, H + g), rgb, ROCK, True); [k.quad(s.P(u, 1.1, H), s.P(s.L / 2, 1.1, H + g + .3), s.P(s.L / 2, -3, H + g + .3), s.P(u, -3, H), rgb, ROCK, True) for u in (.4, s.L - .4)]
    n = 3 if k.far else 6; R = [[q(sx * w / 2 * f, sy * d / 2 * f) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))] for f in [.96 * math.cos(t) ** .62 for t in np.linspace(0, 1.22, n + 1)]]
    Z = [H + (top - H) * math.sin(t) / math.sin(1.22) for t in np.linspace(0, 1.22, n + 1)]; slate = (.125, .135, .155)
    for A, B, z, zz in zip(R[:-1], R[1:], Z[:-1], Z[1:]):
        for i in range(4): j = (i + 1) % 4; k.quad((*A[i], z), (*A[j], z), (*B[j], zz), (*B[i], zz), slate, SLATE)
    k._fan([k.P((*p, top)) for p in R[-1]], k.c(slate), SLATE); m = (.10, .105, .11)
    for A, B in zip(R[-1], R[-1][1:] + R[-1][:1]): k.quad((*A, top), (*B, top), (*B, top + 1.3), (*A, top + 1.3), m, METAL, True)      # the crest
    if gable > 1 and not k.far: k.beam((*q(0, 0), top), (*q(0, 0), top + 11), .16, (.6, .6, .58), METAL)


LOUVRE = [      # pavilions on the mapped outline: centre, width, depth, yaw (its first side looks into the courts), wall top, dome top
    (1205, -561, 25, 22, -109, 34, 45, 2), (1097, -442, 24, 20, -20.7, 29, 39, 1), (1169, -467, 20, 18, -20.7, 28, 36.5, 1), (1028, -411, 20, 20, -20.7, 28, 36.5, 1), (1052, -579, 24, 20, 159.3, 29, 39, 1),
    (1121, -607, 20, 18, 159.3, 28, 36.5, 1), (982, -553, 20, 20, 159.3, 28, 36.5, 1), (683, -511, 26, 24, -23, 31, 43, 1), (812, -242, 28, 26, -25.4, 31, 43, 1)]


def louvre(k, poly):      # Palais du Louvre: warm limestone, arcade, tall pedimented windows, attic, balustrade 20 m up, slate roofs to 27 m, domed pavilions
    s0 = (.50, .445, .345); H, top = 18.4, 26.5; rows = [(1.3, 6.3, 2.0, "arch"), (8.4, 13.0, 1.8, "ped"), (15.0, 17.2, 1.5, "flat")]; slate = (.125, .135, .155)
    from shapely.geometry import Polygon
    P = poly.simplify(2.2 if k.far else 1.0); tops = []
    for h, ring in enumerate((P.exterior, *P.interiors)):
        q = list(ring.coords)[:-1]; q = q if ring.is_ccw == (h == 0) else q[::-1]; court = h > 0
        for a, b in zip(q, q[1:] + q[:1]):
            L = math.dist(a, b)
            if L < .05: continue
            if court: wall(k, a, b, 0, H, s0, kind=WINDOWS); s = Side(k, a, b)
            elif L > 5: s = front(k, a, b, max(1, round(L / 7.0)), rows, 0, H, s0, lean=True)
            else: s = Side(k, a, b); s.face(0, L, 0, H, s0, H)
            if k.far: continue
            if not court and L > 2: s.face(0, L, 7.2, 7.8, np.array(s0) * 1.08, H, .14)
            entablature(s, H, 1.7, s0, rail=1.3 if not court and L > 2 else 0, posts=False, bands=((0, .7, .12), (.7, 1, .8)) if not court and L > 2 else ((0, 1, .5),))
        r = [p for p, e in zip(q, q[1:] + q[:1]) if math.dist(p, e) > 1.5]; r = list(Polygon(r).simplify(2.0).exterior.coords)[:-1]; r = r if Polygon(r).exterior.is_ccw == (h == 0) else r[::-1]
        A, B = inset(r, .8), inset(r, 4.4)
        for i in range(len(r)): j = (i + 1) % len(r); k.quad((*A[i], H + 1.7), (*A[j], H + 1.7), (*B[j], top), (*B[i], top), slate, SLATE)
        tops.append(B)
    import shapely
    T = Polygon(tops[0]).buffer(0)
    for B in tops[1:]: T = T.difference(Polygon(B).buffer(0))
    for g in getattr(T, "geoms", [T]):
        for t in shapely.constrained_delaunay_triangles(g).geoms: v = list((t if t.exterior.is_ccw else t.reverse()).exterior.coords)[:3]; k.tri(*[(x, y, top) for x, y in v], (.17, .18, .19), METAL)
    for x, y, w, d, yaw, h, t, g in LOUVRE: pavilion(k, x, y, w, d, yaw, 19.5, h, t, s0, g)


def core(k, poly, h, rgb, roof=(.24, .25, .26)):
    """plain walls and a flat roof on a mapped outline"""
    from shapely.geometry.polygon import orient
    import shapely
    g = orient(poly.simplify(.4), 1.0)
    for r in (g.exterior, *g.interiors):
        q = list(r.coords)
        for a, b in zip(q[:-1], q[1:]): math.dist(a[:2], b[:2]) > .05 and Side(k, a[:2], b[:2]).face(0, math.dist(a[:2], b[:2]), 0, h, rgb, h)
    for t in shapely.constrained_delaunay_triangles(g).geoms: v = list((t if t.exterior.is_ccw else t.reverse()).exterior.coords)[:3]; k.tri(*[(x, y, h) for x, y in v], roof, ROCK)


class _Local:
    """a building's own axes on its mapped outline: x along the long side (`ex`), y across"""
    def __init__(self, c, ex): self.c, self.ex = np.array(c, float), np.array(ex, float) / np.linalg.norm(ex); self.ey = np.array([-self.ex[1], self.ex[0]]); self.hl = self.hw = self.yaw = 0.0
    def p(self, x, y, z): return np.array([*(self.c + self.ex * x + self.ey * y), z], float)


def parliament(k, poly):  # Parliament House, Melbourne: Spring Street front of 1892, ten Doric columns above a flight of 40 steps, end pavilions, dark bluestone base
    s0, d = (.50, .46, .385), (.115, .12, .125); core(k, poly, 20.6, s0); palace(k, poly, (), 22.0, (s0, 5.4, 7.6, ("arch", "arch", "flat"), True, True))
    k.F = _Local((591.4, 763.3), (-.336, .942)); y0, y1 = 30.4, 40.2; X0, X1 = -22.0, 21.4                                       # +y looks to Spring Street
    p = Side(k, (X1, y1), (X0, y1))
    for i in range(10 if k.far else 26): n = 10 if k.far else 26; z = 6.2 * i / n; k.box(X0 - .6, X1 + .6, y0, y1 + 1.2 + (n - i) * .42, z, z + 6.2 / n, (.33, .32, .30))
    for i in range(10): column(p, 1.6 + (p.L - 3.2) * i / 9, -1.3, 6.2, 17.6, .92, s0, 22, 14)
    k.box(X0, X1, y0, y1, 17.3, 17.6, s0); entablature(p, 17.6, 3.4, s0, rail=1.5, posts=False); k.box(X0, X1, y0, y1 - .3, 20.9, 21.1, (.24, .25, .26))
    for a, b in ((21.4, 37.9), (-37.8, -22.0)):                                                                              # the pavilions with their attic
        c = (a + b) / 2; k.stone(c - 4.6, c + 4.6, 33, 40.9, 21.8, 26.2, s0); k.stone(c - 5, c + 5, 32.6, 41.3, 26.2, 27.0, s0)
        q = Side(k, (b, 40.95), (a, 40.95)); q.bar(0, q.L, 0, .5, 0, 3.4, d, 22)                                                # bluestone
        for u in (-4.3, 4.3): k.cyl([(.5, 27), (.65, 27.5), (.3, 28), (.55, 28.7), (.1, 29.6)], s0, n=8, x=c + u, y=40.4)
    if not k.far:
        for i in range(10): u = X0 + 1.6 + (X1 - X0 - 3.2) * i / 9; k.cyl([(.3, 22.4), (.45, 22.9), (.2, 23.3), (.4, 23.9), (.05, 24.5)], s0, n=7, x=u, y=y1 - .3)
        for x in (X0 + 3, X0 + 15, X1 - 15, X1 - 3): k.beam((x, y1 + 7.5, 3.6), (x, y1 + 7.5, 7.4), .22, DARK, METAL); [k.ball(x + u, y1 + 7.5, z, .3, (.75, .7, .55), LIT, n=6, m=4) for u, z in ((-.7, 7.3), (.7, 7.3), (0, 8.0))]      # the cast-iron lamps
    k.beam((0, y1 - 4, 21), (0, y1 - 4, 33), .18, (.6, .6, .58), METAL)


def shrine(k, poly):      # Shrine of Remembrance, 1934: granite, eight fluted Doric columns north and south, stepped pyramid roof after the Mausoleum, 28 m
    s0, d = (.45, .43, .385), (.36, .345, .31); k.F = _Local((558.8, -1391.0), (-.343, .939))
    for i in range(4 if k.far else 12): n = 4 if k.far else 12; e = (n - 1 - i) * (.5 if n == 12 else 1.5); z = 3.0 * i / n; k.box(-24 - e, 24 + e, -16.5 - e, 16.5 + e, z, z + 3.0 / n, d)
    k.stone(-14.2, 14.2, -13.4, 13.4, 3.0, 15.6, s0); k.stone(-15, 15, -14.2, 14.2, 15.6, 16.6, s0)
    for x in (-1, 1):
        for y in (-1, 1): k.stone(x * 12 - 3.2, x * 12 + 3.2, y * 11.8 - 3.2, y * 11.8 + 3.2, 3.0, 13.4, s0); k.box(x * 12 - 3.4, x * 12 + 3.4, y * 11.8 - 3.4, y * 11.8 + 3.4, 13.4, 14.0, s0)      # the corner buttresses
        a, b = ((x * 21, -10.6 * x), (x * 21, 10.6 * x)); p = Side(k, a, b)
        for i in range(8): u = 1.1 + (p.L - 2.2) * i / 7; X, Y, _ = p.P(u, -1.2, 0); k.cyl([(1.0, 3.0), (.94, 6.2), (.76, 10.9), (1.1, 11.5), (1.1, 11.9)], s0, n=8 if k.far else 16, x=X, y=Y, bld=bld_vec(PLAIN, 16))
        x0, x1 = sorted((x * 14, x * 21)); k.stone(x0, x1, -10.6, 10.6, 11.9, 14.2, s0); e = x * 21.5; k.box(min(x * 14, e), max(x * 14, e), -11.1, 11.1, 14.2, 14.7, s0)
        k.tri((x * 20.6, -10.6, 14.7), (x * 20.6, 10.6, 14.7), (x * 20.6, 0, 18.2), d, ROCK, True)
        for g in (-1, 1): k.quad((e, g * 11.1, 14.7), (e, 0, 18.7), (x * 12, 0, 18.7), (x * 12, g * 11.1, 14.7), d, ROCK, True); k.quad((e, g * 11.1, 14.7), (e, g * 11.1, 15.3), (e, 0, 19.1), (e, 0, 18.3), s0, ROCK, True)
        if not k.far: [k.figure(x * 20.9, y, 14.8, 2.9 - abs(y) * .24, s0) for y in (-6, -4, -2, 0, 2, 4, 6)]
        k.quad((x * 14.25, -1.6, 3), (x * 14.25, 1.6, 3), (x * 14.25, 1.6, 9.5), (x * 14.25, -1.6, 9.5), (.05, .04, .03), COPPER, True)
    n = 5 if k.far else 13
    for i in range(n): f = 1 - .84 * i / n; z = 16.6 + 9.6 * i / n; k.box(-12.6 * f, 12.6 * f, -12.0 * f, 12.0 * f, z, z + 9.6 / n, s0)
    k.box(-1.6, 1.6, -1.6, 1.6, 26.2, 27.4, s0); k.cyl([(1.0, 27.4), (1.3, 28.1), (.4, 29.2), (.1, 30.2)], s0, n=10)


def gable(k, x0, x1, y0, y1, z, h, wall_rgb, rgb=(.36, .125, .06), along_x=True, over=.7, code=TILES):
    """tiled roof with its ridge along x (or y) and the two gable walls"""
    q = (lambda u, v, w: (u, v, w)) if along_x else (lambda u, v, w: (v, u, w)); a0, a1, b0, b1 = (x0, x1, y0, y1) if along_x else (y0, y1, x0, x1); m = (b0 + b1) / 2; e = h * over / ((b1 - b0) / 2)
    for g, b in ((-1, b0), (1, b1)): k.quad(q(a0 - over, b + g * over, z - e), q(a1 + over, b + g * over, z - e), q(a1 + over, m, z + h), q(a0 - over, m, z + h), rgb, code, True)
    for a in (a0, a1): k.tri(q(a, b0, z), q(a, b1, z), q(a, m, z + h), wall_rgb, ROCK, True)


def union_station(k, poly):   # Los Angeles Union Station, 1939: white Mission halls, arches framed in brown terracotta, red tiles, clock tower 38 m
    w, t = (.64, .60, .52), (.24, .105, .05); F = _Local((1763.4, 778.8), (.17, .985))      # +x north, +y Alameda Street
    from shapely.geometry import Polygon
    for x0, x1, y0, y1 in ((-18.4, 13.5, 35.7, 80), (12, 58.4, 41.5, 80), (-14.4, 16.4, -4.5, 36.5), (-96, -57.6, 41.5, 72)): poly = poly.difference(Polygon([F.p(x, y, 0)[:2] for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]))
    for g in getattr(poly, "geoms", [poly]):
        if g.area > 12: core(k, g, 6.6, w, roof=(.30, .28, .26))      # the low wings between the halls
    k.F = F
    def hall(x0, x1, y0, y1, H, h, along_x, sides):
        C = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        for i, (n, lo, hi, wd) in enumerate(sides):
            a, b = C[i], C[(i + 1) % 4]
            if n: s = front(k, a, b, n, [(lo, hi, wd, "arch")], 0, H, w, trim=t, depth=1.1); [s.one([(c + sg * (wd / 2 + .02), .06, lo), (c + sg * (wd / 2 + 1.1), .06, lo), (c + sg * (wd / 2 + 1.1), .06, hi - wd / 2), (c + sg * (wd / 2 + .02), .06, hi - wd / 2)], t, (c, 9, lo)) for c in (s.L / n * (j + .5) for j in range(n)) for sg in (-1, 1)]
            else: s = Side(k, a, b); s.face(0, s.L, 0, H, w, H)
            if k.far or not n: continue
            for j in range(n):                                              # the broad terracotta ring round the arch
                c = s.L / n * (j + .5); r = wd / 2; z = hi - r; P = lambda u, e: (c + (r + e) * math.cos(u), .06, z + (r + e) * math.sin(u))
                for u0, u1 in zip(np.linspace(0, PI, 13)[:-1], np.linspace(0, PI, 13)[1:]): s.one([P(u0, .02), P(u0, 1.1), P(u1, 1.1), P(u1, .02)], t, (c, 9, 0))
        gable(k, x0, x1, y0, y1, H, h, w, along_x=along_x)
    hall(-17.7, 13.5, 36, 77, 16.5, 3.6, False, ((0,) * 4, (0,) * 4, (1, .4, 14.2, 9.4), (0,) * 4)); hall(13.5, 58, 42, 73, 13.2, 4.2, True, ((3, 3, 10, 5), (1, 3, 10, 5), (4, 2.4, 11.2, 6.6), (0,) * 4))
    hall(-14, 16, -3.6, 36, 12.5, 3.8, False, ((0,) * 4, (4, 2.6, 10.6, 5), (0,) * 4, (4, 2.6, 10.6, 5))); hall(-93, -58, 42, 69, 9.5, 3.4, True, ((0,) * 4, (0,) * 4, (4, 1.6, 7.4, 4.2), (1, 1.6, 7.4, 4.2)))
    X, Y, b = -13.6, 60, 4.2; k.box(X - b, X + b, Y - b, Y + b, 0, 29, w, bld=bld_vec(PLAIN, 38)); k.box(X - b - .4, X + b + .4, Y - b - .4, Y + b + .4, 29, 29.7, w)                 # the tower
    for u in (-1, 1):
        for v in (-1, 1): k.box(X + u * 3.4 - .7, X + u * 3.4 + .7, Y + v * 3.4 - .7, Y + v * 3.4 + .7, 29.7, 33.4, w)
    k.box(X - 2.6, X + 2.6, Y - 2.6, Y + 2.6, 29.7, 33.4, (.05, .05, .05)); k.box(X - 4.3, X + 4.3, Y - 4.3, Y + 4.3, 33.4, 34.2, w); k.cyl([(6.5, 34.1), (.1, 37.4)], (.36, .125, .06), TILES, n=4, x=X, y=Y, turn=PI / 4); k.beam((X, Y, 37), (X, Y, 40), .14, DARK, METAL)
    for a in range(4):                                                      # four clocks
        c, s_ = (0, 1, 0, -1)[a], (1, 0, -1, 0)[a]; R = lambda r, th, o=.06: k.P((X + c * (b + o) + s_ * r * math.sin(th), Y + s_ * (b + o) - c * r * math.sin(th), 23.5 + r * math.cos(th)))
        if k.far: continue
        for i in range(12): k.Fa and L3.beam(k.R, R(1.65, i * PI / 6), R(2.05, i * PI / 6), .2, k.c(DARK), METAL)
        L3.beam(k.R, R(0, 0), R(1.0, 5.2), .2, k.c(DARK), METAL); L3.beam(k.R, R(0, 0), R(1.6, 1.05), .16, k.c(DARK), METAL)
    for u in np.arange(-88, 60, 11.5):                                      # the row of fan palms on the forecourt
        if k.far or -8 < u < 4: continue
        k.beam((u, 84, 0), (u, 84, 17), .42, (.22, .17, .12), ROCK, .3); [k.tri((u, 84, 17.2), (u + 2.3 * math.cos(g), 84 + 2.3 * math.sin(g), 16.4 + 1.1 * (g % 1)), (u + 2.3 * math.cos(g + .45), 84 + 2.3 * math.sin(g + .45), 16.5), (.06, .12, .04), ROCK, True) for g in np.arange(0, 6.2, .5)]


def marble_arch(k, poly):     # Marble Arch, 1833: white Carrara marble, three openings, Corinthian columns on plinths, 14 m
    m, d = (.66, .65, .62), (.56, .55, .52); k.F = _Local((-2138.5, 577.3), (-.979, -.204)); k.arch_wall(-8.7, 8.7, -3.1, 3.1, 9.3, [(0, 2.35, 5.2), (-5.4, 1.3, 3.5), (5.4, 1.3, 3.5)], m)
    for y in (-1, 1):
        p = Side(k, (8.7, 3.1), (-8.7, 3.1)) if y > 0 else Side(k, (-8.7, -3.1), (8.7, -3.1))
        for u in (1.05, 5.55, 11.85, 16.35): x, Y, _ = p.P(u, .85, 0); k.box(x - .62, x + .62, Y - .62, Y + .62, 0, 2.2, d); column(p, u, .85, 2.2, 8.4, .42, m, 14, 14)
        entablature(p, 8.4, 1.7, m, o=1.0)
        if not k.far: [k.box(p.P(u, 0, 0)[0] - 1.25, p.P(u, 0, 0)[0] + 1.25, min(y * 3.1, y * 3.3), max(y * 3.1, y * 3.3), 5.6, 7.4, d) for u in (3.3, 14.1)]      # relief panels
    k.stone(-8.7, 8.7, -3.6, 3.6, 10.1, 11.3, m); k.stone(-6.4, 6.4, -3.3, 3.3, 11.3, 13.6, m); k.stone(-6.8, 6.8, -3.7, 3.7, 13.6, 14.0, m)
    for x in (-1, 1): k.stone(x * 7.6 - .9, x * 7.6 + .9, -3.2, 3.2, 11.3, 12.6, m)
    if not k.far:
        for x in (-1, 1): k.quad((x * .08, .1, 0), (x * 2.2, .1, 0), (x * 2.2, .1, 5.2), (x * .08, .1, 5.2), (.05, .055, .05), COPPER, True)      # bronze gates


DRESS = {"losangeles": {"Union Station": union_station}, "london": {"Marble Arch": marble_arch}, "paris": {"Palais du Louvre": louvre}, "melbourne": {"Parliament House": parliament, "Shrine of Remembrance": shrine}}      # buildings that keep their mapped outline and their place in the pipeline (collisions, seating)


# Famous buildings whose volumes are mapped well: they keep them, and every outer wall gets real windows, cornices and columns in front of it.
# (stone, bay width, storey height, window form of the lowest storeys upwards (the last one repeats), columns between the bays, balustrade)
CREAM, REDBRICK, SANDSTONE = (.52, .49, .42), (.30, .105, .06), (.40, .255, .175)
PALACES = {
    "london": {"Buckingham Palace": (CREAM, 5.0, 6.2, ("flat", "ped", "flat"), True, True)},
    "madrid": {"Palacio Real": ((.56, .54, .49), 5.6, 6.6, ("flat", "flat", "ped", "flat"), True, True), "Palacio de Cibeles": ((.58, .56, .52), 4.6, 6.0, ("arch", "arch", "flat"), True, True)},
    "amsterdam": {"Koninklijk Paleis": ((.46, .42, .34), 5.2, 7.0, ("flat", "ped", "flat"), True, False), "Rijksmuseumgebouw": (REDBRICK, 4.6, 7.0, ("arch", "arch", "flat"), False, False), "Centraal Station": (REDBRICK, 4.6, 6.4, ("arch", "arch", "flat"), False, False)},
    "toronto": {"Old City Hall": (SANDSTONE, 4.4, 6.0, ("arch", "flat", "arch"), False, False), "Union Station": ((.50, .47, .41), 6.4, 9.0, ("flat", "flat"), True, True)},
    "sanfrancisco": {"San Francisco City Hall": ((.53, .52, .49), 5.2, 7.5, ("arch", "ped", "flat"), True, True)},
    "singapore": {"The Fullerton Hotel": ((.55, .54, .50), 5.6, 6.5, ("arch", "flat", "flat"), True, True), "Old City Hall": ((.52, .51, .47), 5.2, 6.4, ("arch", "flat", "flat"), True, True)},
    "berlin": {"Berliner Dom": ((.42, .40, .36), 6.4, 11.0, ("arch", "arch"), True, True)},
    "miami": {"Freedom Tower at Miami Dade College": ((.60, .47, .28), 4.4, 5.2, ("arch", "flat"), False, True)},
}


def palace(k, poly, parts, h, style):
    """windows, columns and cornices .45 m in front of the mapped walls (which stay as the core), on every part of a wall that can be seen"""
    from shapely.geometry import Point
    from shapely.geometry.polygon import orient
    import s3d
    def eaves(pd, q, lo):                                                  # the wall ends where a pitched roof begins (as in buildings.build_s3d_building)
        t = float(pd.get("h") or h); f = (pd.get("rs") or "flat").lower()
        return max(lo + .5, t - min(s3d.roof_height(f, q, pd.get("rh"), pd.get("rl")), max(.5, (t - lo) * .8))) if f in s3d.PITCHED else t
    V = [(orient(q, 1.0), float(pd.get("min") or 0), eaves(pd, q, float(pd.get("min") or 0))) for pd, q in parts] or [(orient(poly, 1.0), 0.0, float(h))]
    for g, lo, hi in V:
        if g.area < 40: continue
        g0 = g; g = g.simplify(.6)
        for ring in (g.exterior, *g.interiors):
            q = [np.array(p[:2]) for p in list(ring.coords)[:-1]]
            for i in range(len(q)):
                a, b = q[i], q[(i + 1) % len(q)]; L = float(np.linalg.norm(b - a))
                if L < 2.4: continue
                t = (b - a) / L; n = np.array([t[1], -t[0]]); m = max(1, round(L / 2.5)); Z = []
                for c in range(m):                                         # what stands in front of this wall hides it up to its own height
                    c = Point(*(a + t * L * (c + .5) / m + n * 1.2)); z0 = lo
                    for v in V:
                        if v[0] is not g0 and v[1] < z0 + 1 and v[2] > z0 and v[0].contains(c): z0 = v[2]
                    Z.append(z0)
                c = 0
                while c < m:
                    e = c
                    while e < m and Z[e] == Z[c]: e += 1
                    wing(k, a + t * L * c / m, a + t * L * e / m, Z[c], hi, style, c == 0, e == m); c = e


def wing(k, a, b, z0, hi, style, first, last):
    """one visible piece of a wall a -> b from z0 up to its eaves; first / last: it reaches the corner of the building"""
    rgb, bay, storey, forms, order, rail = style; O = .45; L = float(np.linalg.norm(b - a))
    if L < 2.4: return
    t = (b - a) / L; n = np.array([t[1], -t[0]])
    H = hi - z0
    if H < 4.5: return
    a2, b2 = a + n * O - t * O * .98 * first, b + n * O + t * O * .98 * last; L = float(np.linalg.norm(b2 - a2)); corn = min(.10 * H + .5, 2.2); body = H - corn; f = max(1, round(body / storey)); fh = body / f; nb = max(1, round(L / bay)); w = min(.40 * L / nb, 2.3); rows = []
    for j in range(f):
        form = "arch" if j == 0 and f == 1 and "arch" in forms else forms[min(j if z0 < 1 else j + 1, len(forms) - 1)]; y = z0 + fh * j; wh = min(fh * .62, w * (2.5 if form != "flat" else 1.9)); u = y + fh * .22; rows.append((u, max(u + wh, u + w * .55 + .3), w, form))
    s = front(k, a2, b2, nb, rows, z0, z0 + body, rgb, ends=min(.5, L * .08), lean=True, depth=.38)
    for j in range(1, f): s.bar(0, s.L, 0, .18, z0 + fh * j - .22, z0 + fh * j + .2, np.array(rgb) * 1.06, hi)
    if z0 < 1: s.bar(0, s.L, 0, .3, z0, z0 + 1.0, np.array(rgb) * .86, hi)
    entablature(s, z0 + body, corn, rgb, o=.35 if order else 0, rail=1.2 if rail and L > 5 else 0, posts=False, bands=((0, .6, .1), (.6, 1, .75)))
    if order and f > 1 and L > 8:                              # giant half columns over the upper storeys
        e = min(.5, L * .08); zb = z0 + fh if z0 < 1 else z0 + .2
        for j in range(nb + 1): u = min(max(e + (s.L - 2 * e) * j / nb, .5), s.L - .5); x, y, _ = s.P(u, .12, 0); r = min(.42, bay * .085); k.cyl([(r * 1.3, zb), (r, zb + .5), (r * .86, z0 + body - 1.0), (r * 1.4, z0 + body)], rgb, n=6, x=x, y=y, bld=bld_vec(PLAIN, hi), cap=False)


OWN = {c: {*DRESS.get(c, ()), *PALACES.get(c, ())} for c in {*DRESS, *PALACES}}


def dress(A, poly, name, city, far, d=None):
    from landmark_models import K
    t = A["facade"].tris + A["roof"].tris; F = A["facade"]; m = len(F.p); base = F.nv; k = K(A, _World(), far, {})
    DRESS[city][name](k, poly) if d is None else palace(k, poly, d.get("_parts") or (), d["h"], PALACES[city][name])
    if len(F.p) == m: return A["facade"].tris + A["roof"].tris - t
    # neighbouring stones share their corners: about half the vertices (and download) of a long front
    V = [np.concatenate([np.asarray(q, np.float64) for q in a[m:]]) for a in (F.p, F.n, F.uv, F.c, F.b)]; I = np.concatenate(F.i[m:]) - base; V[2] = np.round(V[2] * 16) / 16; w = np.cumsum([0] + [v.shape[1] for v in V])
    R, inv = np.unique(np.column_stack(V).round(3), axis=0, return_inverse=True); first = np.full(len(R), len(inv)); np.minimum.at(first, inv.ravel(), np.arange(len(inv))); order = np.argsort(first); rank = np.empty(len(R), int); rank[order] = np.arange(len(R)); R = R[order]
    for a, j in zip((F.p, F.n, F.uv, F.c, F.b), range(5)): a[m:] = [R[:, w[j]:w[j + 1]].astype(np.float64 if j == 0 else np.float32)]
    F.i[m:] = [rank[inv.ravel()][I] + base]; F.nv = base + len(R); return F.tris + A["roof"].tris - t


SAILS = [      # Walt Disney Concert Hall: bottom curve (three points), its height, top curve (three points with height). -y: Grand Avenue, +x: 1st Street
    ((-14, -24), (-8, -39), (8, -37), 8, (-17, -22, 27), (-11, -44, 33), (9, -43, 38.5)), ((8, -37), (14, -29), (27, -29), 8, (9, -43, 38.5), (15, -32, 30), (31, -33, 24.5)),
    ((20, -25), (31, -32), (40, -22), 8, (18, -24, 29), (32, -35, 31.5), (44, -25, 30)), ((-32, -22), (-26, -31), (-17, -26), 8, (-38, -25, 30), (-27, -36, 29), (-16, -28, 28)),
    ((-21, -29), (-16, -38), (-11, -29), 8, (-22, -29, 22), (-16, -40, 25.5), (-10, -30, 24)), ((-17, -43), (6, -52), (31, -42), 5.5, (-18.5, -46, 20.5), (6, -55, 19), (34, -42, 10.5)),
    ((-37, -40), (-27, -46), (-17, -43), 4.5, (-39, -42, 13), (-27, -49, 12), (-17, -45, 12.6)), ((33, -39), (43, -49), (54, -40), .3, (34, -40, 11), (44, -51, 12), (57, -43, 10)),
    ((32, -33), (42, -47), (51, -35), 10, (31, -32, 16), (42, -49, 18), (54, -37, 16.5)), ((36, -15), (43, -4), (35, 7), 6, (40, -22, 34), (46, -6, 29), (37, 9, 24)),
    ((32, 8), (44, 18), (33, 29), 6, (33, 6, 26), (49, 18, 31), (35, 33, 36)), ((41, 31), (70, 24), (47, 7), .3, (40, 32, 19), (73, 25, 24), (46, 5, 17)),
    ((70, -26), (65, -9), (67.5, 8), .3, (72, -29, 9), (66, -9, 6.5), (69.5, 9, 8)), ((49, -18), (60, -25), (69, -29), 3.6, (48, -17, 9.5), (60, -26, 7.5), (72, -32, 12)),
    ((-30, 25), (0, 37), (29, 26), 7, (-34, 26, 29), (0, 42, 23), (33, 29, 31)), ((-31, 24), (-43, 0), (-31, -21), 7, (-35, 27, 32), (-47, 0, 22), (-36, -24, 27))]


def disney(k):            # Walt Disney Concert Hall, 2003: brushed steel sails up to 38 m over limestone blocks and a glazed ground floor
    st, n, m = (.60, .60, .59), 5 if k.far else 12, 2 if k.far else 5; lime = (.56, .49, .38)
    k.box(-29, 32, -26, 26, 0, 25, (.40, .41, .42), METAL); k.hit(-37, 36, -42, 30); k.hit(33, 56, -44, -30); k.hit(40, 60, 6, 31)
    for x0, x1, y0, y1, h in ((-71, 42, 27, 48.2, 7), (-71, -55, -31, 27, 14), (-51, -38, -43, -14, 8), (-55, -29, -14, 27, 9), (42, 58.6, 31, 48, 7)): k.stone(x0, x1, y0, y1, 0, h, lime); k.hit(x0, x1, y0, y1)
    for i in range(1 if k.far else 14): k.box(-55, -51, -43 + i * 2.05, -14, i * .5 if not k.far else 0, i * .5 + .5 if not k.far else 5, lime)      # the garden stair beside the stone wall
    k.box(-17, 31, -42.5, -30, 0, 5.6, (.10, .14, .15), GLASS); k.box(36, 48, -30, 8, 0, 7, (.10, .14, .15), GLASS)                                   # foyer
    if not k.far:
        for x in np.arange(-17, 31.1, 2.4): k.beam((x, -42.6, 0), (x, -42.6, 5.6), .14, (.45, .46, .46), METAL)
    B = lambda P, u: (1 - u) ** 2 * P[0] + 2 * u * (1 - u) * P[1] + u * u * P[2]
    for a, b, c, z, d, e, f in SAILS:
        lo, hi = [np.array((*p, z), float) for p in (a, b, c)], [np.array(p, float) for p in (d, e, f)]
        def p(i, j): u, v = i / n, j / m; w = v * v * .35 + v * .65; return tuple(np.array([*(B(lo, u)[:2] * (1 - w) + B(hi, u)[:2] * w), B(lo, u)[2] * (1 - v) + B(hi, u)[2] * v]))
        for i in range(n):
            for j in range(m): k.quad(p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1), st, METAL, True)


def reichstag(k):         # Reichstag, 1894 / 1999: 137 x 97 m, rusticated base, arched main floor, four corner towers 40 m, six-column portico, glass cupola to 47 m
    s0, d = (.43, .385, .30), (.36, .32, .25); H = 23.2; bx, by = 65.2, 43.4                                 # +y is the west front, on the lawn
    base, main, up = (1.6, 3.4, 1.6, "flat"), (6.4, 13.2, 2.9, "arch"), (15.6, 19.0, 1.9, "ped"); G = dict(rows=[base, main, up], z0=0, z1=20.6, rgb=s0)
    k._fan([k.P((x, y, H + .4)) for x, y in ((-bx, -by), (bx, -by), (bx, by), (-bx, by))], k.c((.26, .27, .27)), ROCK); k.hit(-bx, bx, -by, by, 24); T = 11.0      # T: half a corner tower
    cx, cy = 57.0, 36.0; w = 17.5                                                                        # tower centres; half the middle bay
    runs = [((cx - T, by), (w, by), 5), ((-w, by), (-cx + T, by), 5), ((-cx + T, -by), (-w, -by), 5), ((w, -by), (cx - T, -by), 5), ((bx, -cy + T), (bx, cy - T), 7), ((-bx, cy - T), (-bx, -cy + T), 7), ((-w, -by), (w, -by), 5)]
    for a, b, n in runs:
        s = front(k, a, b, n, **G); s.bar(0, s.L, 0, .55, 0, .9, d, H); s.bar(0, s.L, 0, .5, 4.6, 5.4, d, H); s.bar(0, s.L, 0, .22, 13.9, 14.4, d, H); entablature(s, 20.6, 2.6, s0, o=.7, rail=1.6, posts=False)
        for i in range(n + 1): u = min(max(s.L * i / n, .8), s.L - .8); column(s, u, .5, 5.4, 20.6, .72, s0, H, 7); k.far or 0 < i < n and k.figure(*s.P(u, .1, H + 1.6), 3.2, d)      # half columns; the statues on the balustrade
    for x in (-1, 1):
        for y in (-1, 1):                                                                                    # the corner towers
            c = [(x * cx + u * T, y * cy + v * T) for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))]; k.hit(x * cx - T, x * cx + T, y * cy - T, y * cy + T, 40)
            for i, (a, b) in enumerate(zip(c, c[1:] + c[:1])):
                if (i == 0 and y > 0) or (i == 2 and y < 0) or (i == 1 and x < 0) or (i == 3 and x > 0): s = Side(k, a, b); s.face(0, s.L, H, 26.5, s0, 40)      # faces that look inwards start at the roof
                else:
                    s = front(k, a, b, 1, [(1.4, 3.6, 3.4, "flat"), (6.0, 12.4, 3.4, "ped"), (14.8, 20.2, 5.2, "arch")], 0, 22, s0); s.bar(0, s.L, 0, .5, 0, .9, d, H); s.bar(0, s.L, 0, .45, 4.6, 5.4, d, H)
                    for u in (1.0, 5.2, s.L - 5.2, s.L - 1.0): column(s, u, .55, 5.4, 21.6, .8, s0, H, 7)
                    entablature(s, 22, 2.6, s0, o=.8); s.face(0, s.L, 24.6, 26.5, s0, 40)
            k._fan([k.P((*p, 26.5)) for p in c], k.c(d), ROCK); t = 8.8; q = [(x * cx + u * t, y * cy + v * t) for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            for a, b in zip(q, q[1:] + q[:1]):
                s = front(k, a, b, 3, [(30.4, 34.6, 1.7, "arch")], 26.5, 36.6, s0, ends=3.6); entablature(s, 36.6, 2.4, s0, o=.2)
                if not k.far: [s.bar(u - .3, u + .3, 0, .5, 29.6, 36.6, d, 40) for u in np.linspace(3.6, s.L - 3.6, 4)]; [s.bar(u - .55, u + .55, -.4, .7, 39, 40.1, d, 40) for u in np.linspace(1, s.L - 1, 6)]
            k._fan([k.P((*p, 39)) for p in q], k.c((.26, .27, .27)), ROCK)
            if not k.far:
                for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)): k.figure(x * cx + u * 9.7, y * cy + v * 9.7, 26.5, 4.6, d)
            X, Y = x * cx, y * cy; k.beam((X, Y, 39), (X, Y, 54), .2, (.62, .62, .60), METAL)
            for z, rgb in ((50.9, (.015, .015, .015)), (49.6, (.60, .02, .02)), (48.3, (.80, .45, .02))): k.quad((X, Y, z), (X + 5.6, Y - 1.2, z), (X + 5.6, Y - 1.2, z + 1.3), (X, Y, z + 1.3), rgb, ROCK, True)      # Germany's flag
    e = by + 9.2; p = Side(k, (w, e), (-w, e)); wl = Side(k, (w - 2, by - 1), (-w + 2, by - 1))               # the portico, six columns, 5 m up the great stair
    for i in range(14): z = 5.2 * i / 14; k.box(-w + 1, w - 1, by - 1, e + 1.5 + (14 - i) * .62, z, z + 5.2 / 14, d)
    k.hit(-w, w, by, e + 4, 24); wl.face(0, wl.L, 5.2, 21, s0, H)
    for c in (9.6, 15.5, 21.4): wl.one([(c - 2.3, .1, 5.2), (c + 2.3, .1, 5.2), (c + 2.3, .1, 19.6), (c - 2.3, .1, 19.6)], (.06, .075, .085), (c, 9, 9)); k._fan([k.P(wl.P(c + a, .16, z)) for a, z in ((-2.2, 5.3), (2.2, 5.3), (2.2, 19.5), (-2.2, 19.5))], k.c((.07, .09, .10)), GLASS)
    for f in (0, .2, .4, .6, .8, 1): column(p, 1.6 + (p.L - 3.2) * f, -1.2, 5.2, 21.2, 1.02, s0, H, 16)
    for x in (-1, 1): k.stone(x * (w - 1.6) - 1.5, x * (w - 1.6) + 1.5, by, by + 3.2, 5.2, 21.2, s0)
    k.box(-w, w, by, e, 20.9, 21.2, d); entablature(p, 21.2, 3.0, s0); [entablature(Side(k, a, b), 21.2, 3.0, s0) for a, b in (((w, by), (w, e)), ((-w, e), (-w, by)))]
    if not k.far:                                                                                            # the bronze inscription, 60 cm letters
        P = k.P; k.P = lambda v: P((-v[0], 2 * e - v[1] + .16, v[2])); k.text("DEM DEUTSCHEN VOLKE", -7.4, 22.35, .95, y=e, t=.08, rgb=(.05, .045, .035), gap=.3, code=COPPER); k.P = P      # turned to face the lawn
    z = 24.2; w1 = w + .9; k.tri((w, e - .5, z), (-w, e - .5, z), (0, e - .5, 31.4), d, ROCK, True)
    for g in (-1, 1): k.quad((g * w1, e + 1, z), (0, e + 1, 32.4), (0, by - 12, 32.4), (g * w1, by - 12, z), (.27, .33, .29), COPPER, True); k.quad((g * w1, e + 1.02, z - .1), (g * w1, e + 1.02, z + .9), (0, e + 1.02, 32.9), (0, e + 1.02, 31.7), s0, ROCK, True)
    if not k.far: k.figure(0, e - .4, 24.4, 5.2, d, wings=True); [k.figure(x, e - .4, 24.3, 3.6 - abs(x) * .17, d) for x in (-9, -6, -3.2, 3.2, 6, 9)]      # the relief in the gable
    for x in (-1, 1): X = x * (w + 2.4); k.stone(X - 2.8, X + 2.8, by - 7, by - 1.2, 23, 31.5, s0); k.stone(X - 3.3, X + 3.3, by - 7.5, by - .7, 31.5, 32.4, s0); k.box(X - 1.9, X + 1.9, by - 6, by - 2.2, 32.4, 36.5, d, top=(.7, .7)); k.cyl([(1.3, 36.5), (1.5, 38), (.7, 39.6), (.9, 40.4), (.2, 42)], d, n=8, x=X, y=by - 4.1)
    R, zb, h = 19.8, 25.2, 21.8; g = (.30, .37, .40); n = 12 if k.far else 24                                  # the cupola: 40 m wide, two spiral ramps inside
    k.cyl([(20.6, 23.6), (20.6, 25.2)], (.5, .5, .49), n=n); k.dome(0, 0, zb, R, h, g, GLASS, n, m=5 if k.far else 8)
    if not k.far:
        for t in np.arange(n) * 2 * PI / n: k.tube([((R + .1) * math.cos(a) * math.cos(t), (R + .1) * math.cos(a) * math.sin(t), zb + (h + .1) * math.sin(a)) for a in np.linspace(0, 1.45, 7)], .26, (.62, .63, .63), METAL)
        for a in np.linspace(.12, 1.3, 9): k.tube([((R + .1) * math.cos(a) * math.cos(t), (R + .1) * math.cos(a) * math.sin(t), zb + (h + .1) * math.sin(a)) for t in np.linspace(0, 2 * PI, n + 1)], .18, (.62, .63, .63), METAL)
        for o in (0, PI): k.tube([((R - 1.6) * math.cos(a) * math.cos(o + a * 5), (R - 1.6) * math.cos(a) * math.sin(o + a * 5), zb + .8 + (h - 2.5) * math.sin(a)) for a in np.linspace(0, 1.25, 34)], .9, (.66, .67, .67), METAL)


def artscience(k):        # ArtScience Museum, 2011: ten white petals like an open lotus, the tallest 60 m, on slanting columns round a glazed drum
    w = (.63, .63, .62); n = 5 if k.far else 14; bld = bld_vec(PLAIN, 60)
    k.cyl([(29, 0), (29, .5)], (.36, .35, .33), n=36); k.cyl([(10.5, .5), (11.5, 9.5)], (.11, .15, .16), GLASS, n=20); k.hit(-15, 15, -15, 15)
    for i in range(10):
        a = i * PI / 5 + .16; c = .5 + .5 * math.cos(a - 1.0); H = 24 + 36 * c ** 1.25; R = 33 - 3.5 * c; ca, sa = math.cos(a), math.sin(a); rings = []      # tall towards the bay, low towards the hotel
        for u in np.linspace(0, 1, n + 1):
            r = 5.5 + (R - 5.5) * math.sin(u * PI / 2) ** .9; z = 8.2 + (H - 8.2) * u ** 1.75; half = (2.2 + 9.4 * math.sin(min(u * 1.25, 1) * PI / 2)) * (1 - .38 * max(u - .55, 0) / .45); th = 1.0 + 4.4 * math.sin(u * PI) ** .8 + 1.2 * u
            dr, dz = (R - 5.5) * PI / 2 * math.cos(u * PI / 2) + 2.0, (H - 8.2) * 1.75 * max(u, .05) ** .75; l = math.hypot(dr, dz); nr, nz = dz / l, -dr / l                     # outwards and down: the belly
            S5 = [(half * f, th * (1 - f * f) ** .6) for f in (-1, -.8, -.45, 0, .45, .8, 1)] if not k.far else [(-half, 0), (0, th), (half, 0)]
            rings.append([((r + b * nr) * ca - v * sa, (r + b * nr) * sa + v * ca, z + b * nz) for v, b in S5])
        m = len(rings[0])
        for A, B in zip(rings[:-1], rings[1:]):
            for j in range(m):
                e = (j + 1) % m; q = [np.array(k.P(v), float) for v in (A[j], A[e], B[e], B[j])]; o = np.array(k.P(((A[0][0] + A[-1][0]) / 2, (A[0][1] + A[-1][1]) / 2, (A[0][2] + A[-1][2]) / 2)), float); g = np.mean(q, 0) - o
                nn = np.cross(q[1] - q[0], q[3] - q[0]); q = q if (nn @ g > 0 if j < m - 1 else nn @ np.array(k.P((0, 0, 60)), float) - nn @ q[0] > 0) else q[::-1]; nn = np.cross(q[1] - q[0], q[3] - q[0]); nn /= np.linalg.norm(nn) + 1e-9
                k.Fa.add(q, [(0, 1, 2), (0, 2, 3)], np.repeat(nn[None], 4, 0), [(v[0] + v[1], v[2]) for v in q], np.repeat(np.array([[*w, 1.0]], np.float32), 4, 0), bld)
        k._fan([k.P(v) for v in rings[-1]], k.c((.07, .09, .10)), GLASS)                                   # the skylight in every fingertip
        k.beam((13.5 * ca, 13.5 * sa, .5), (9.5 * ca, 9.5 * sa, 9.2), 1.0, (.55, .55, .54)); k.beam((13.5 * ca, 13.5 * sa, .5), (13.5 * math.cos(a + .5), 13.5 * math.sin(a + .5), 10.5), .8, (.55, .55, .54))


def gateway(k, cx, hx, hy, leg, spring, crown, top, rgb, z0=-1.5):
    """stone block across the road (x along the road) with a wide arch through it: legs at |y| leg..hy, the block closed above the crown"""
    for y in (-1, 1): k.stone(cx - hx, cx + hx, *sorted((y * leg, y * hy)), z0, top, rgb); k.hit(cx - hx, cx + hx, *sorted((y * leg, y * hy)))
    n = 6 if k.far else 14; Y = [-leg * math.cos(t) for t in np.linspace(0, PI, n + 1)]; Z = [spring + (crown - spring) * math.sin(t) ** .8 for t in np.linspace(0, PI, n + 1)]
    for g in (-1, 1):
        s = Side(k, (cx + g * hx, -g * hy), (cx + g * hx, g * hy))
        for (y0, z0), (y1, z1) in zip(zip(Y, Z), list(zip(Y, Z))[1:]): s.one([(y0 + hy, 0, z0), (y1 + hy, 0, z1), (y1 + hy, 0, top), (y0 + hy, 0, top)], rgb, (hy, 9, 0))
    for (y0, z0), (y1, z1) in zip(zip(Y, Z), list(zip(Y, Z))[1:]): k.quad((cx - hx, y0, z0), (cx + hx, y0, z0), (cx + hx, y1, z1), (cx - hx, y1, z1), np.array(rgb) * .7, ROCK, True)


def tower_bridge(k):      # Tower Bridge, 1894: heights above the road deck, which lies about 9 m over high water; towers 82 m apart, walkways 34 m up, side spans hung on chains
    s0, d, blue, white, slate, gold = (.50, .48, .42), (.40, .38, .33), (.075, .26, .40), (.62, .66, .68), (.12, .13, .15), (.65, .42, .10); T, G = 41.3, 138.5
    for g in (-1, 1):
        c = g * T; k.loft([[(c + x, y, z) for x, y in ((-10.4, -14), (0, -22), (10.4, -14), (10.4, 14), (0, 22), (-10.4, 14))] for z in (-13, -1.2)], d, bld=bld_vec(PLAIN, 12))      # the pier with its cutwaters
        gateway(k, c, 7.2, 9.4, 6.4, 5.6, 10.6, 12.4, s0)
        C = [(c - 7.2, -9.4), (c + 7.2, -9.4), (c + 7.2, 9.4), (c - 7.2, 9.4)]
        for i, (a, b) in enumerate(zip(C, C[1:] + C[:1])):                      # three storeys of windows, string courses, a steep gable on every side
            n = 2 if i % 2 == 0 else 3; w = front(k, a, b, n, [(14.2, 18.6, 1.7, "flat"), (21.2, 26.6, 1.9, "arch"), (29.4, 34.6, 1.7, "arch")], 12.4, 38, s0, ends=2.6); m = w.L / 2
            for z in (12.4, 20.0, 28.2, 36.4): w.bar(0, w.L, 0, .35, z, z + .6, d, 50)
            w.one([(m - 3.6, .3, 38), (m + 3.6, .3, 38), (m + 1.2, .3, 44.6), (m - 1.2, .3, 44.6)], s0, (m, 9, 40)); w.one([(m - 1.2, .3, 44.6), (m + 1.2, .3, 44.6), (m, .3, 46.4)], s0, (m, 9, 40)); opening(w, m, 1.5, 39.4, 42.8, d, True, .3)
            for q in (-1, 1): k.quad(w.P(m + q * 3.6, .3, 38), w.P(m + q * 1.2, .3, 44.6), w.P(m + q * 1.2, -4.5, 44.6), w.P(m + q * 3.6, -4.5, 38), slate, SLATE, True)
        k.loft([[(c + x * f, y * f, z) for x, y in ((-6.6, -8.8), (6.6, -8.8), (6.6, 8.8), (-6.6, 8.8))] for f, z in ((1, 38), (.80, 43), (.22, 53))], slate, SLATE); k.beam((c, 0, 53), (c, 0, 57.5), .22, gold, METAL, .06)
        for x in (-1, 1):
            for y in (-1, 1):                                                   # corner turrets with stone spires and gilt finials
                X, Y = c + x * 7.4, y * 9.6; k.cyl([(2.15, -1.5), (2.15, 12.4), (2.0, 12.6), (2.0, 38), (2.4, 38.4), (2.4, 41.6)], s0, n=8, x=X, y=Y, bld=bld_vec(PLAIN, 50), turn=PI / 8); k.cyl([(2.5, 41.6), (1.5, 45.4), (.15, 50.4)], s0, n=8, x=X, y=Y, turn=PI / 8); k.beam((X, Y, 50.2), (X, Y, 52.4), .2, gold, METAL)
                if not k.far: [k.cyl([(2.3, z), (2.3, z + .6)], d, n=8, x=X, y=Y, turn=PI / 8) for z in (12.4, 20, 28.2, 36.4)]
        e = g * G; q = 3.4 if g > 0 else .9; gateway(k, e, 4.2, 10.4, 6.4, 4.6 + q, 8.4 + q, 14.6 + q, s0); k.stone(e - 4.6, e + 4.6, -10.8, 10.8, 14.6 + q, 15.5 + q, d); k.loft([[(e + x * f, y * h, z + q) for x, y in ((-4, -10), (4, -10), (4, 10), (-4, 10))] for f, h, z in ((1, 1, 15.5), (.12, .62, 22))], slate, SLATE)      # q: the deck climbs to the banks
        for x in (-1, 1):
            for y in (-1, 1): X, Y = e + x * 4.2, y * 10.3; k.cyl([(1.35, -1.5), (1.35, 17 + q), (1.6, 17.3 + q), (1.6, 18.2 + q), (.1, 23 + q)], s0, n=8, x=X, y=Y, bld=bld_vec(PLAIN, 24))
        for y in (-8.9, 8.9):                                                   # the chains: two bowed chords with a lattice, lowest two thirds of the way to the shore, hangers down to the deck
            xs = np.linspace(T + 7.4, G - 4.2, 7 if k.far else 20); lo = 104.0; up = lambda x: q * max(0, (x - T - 7.4) / (G - 11.6 - T)) ** 1.6; z = lambda x: 2.2 + up(x) + (30.6 * ((lo - x) / (lo - T - 7.4)) ** 2 if x < lo else 11.6 * ((x - lo) / (G - 4.2 - lo)) ** 2); th = lambda x: .5 + 3.4 * abs(math.sin(PI * ((x - T - 7.4) / (lo - T - 7.4) if x < lo else (x - lo) / (G - 4.2 - lo))))
            U, D = [(g * x, y, z(x) + th(x) * .55) for x in xs], [(g * x, y, z(x) - th(x) * .45) for x in xs]
            for i in range(len(xs) - 1):
                k.beam(U[i], U[i + 1], .75, blue, METAL); k.beam(D[i], D[i + 1], .75, blue, METAL)
                if not k.far: k.beam(U[i], D[i + 1], .28, white, METAL); k.beam(D[i], U[i + 1], .28, white, METAL)
            if not k.far:
                for x in xs[1:-1]: k.beam((g * x, y, z(x) - th(x) * .45), (g * x, y, up(x) - .3), .2, white, METAL)
            [k.beam((g * u, y, up(u) - .5), (g * v, y, up(v) - .5), 1.0, blue, METAL) for u, v in zip(xs[:-1], xs[1:])]
    for y in (-1, 1):                                                           # the two high walkways
        a, b = sorted((y * 5.0, y * 8.6)); k.box(-T + 7, T - 7, a + .3, b - .3, 32.6, 36.6, (.20, .27, .31), GLASS); k.box(-T + 7, T - 7, a, b, 32.0, 32.7, blue, METAL); k.box(-T + 7, T - 7, a - .2, b + .2, 36.5, 37.1, blue, METAL)
        if k.far: continue
        n = 14; X = np.linspace(-T + 7, T - 7, n + 1)
        for Y in (a, b):
            for u, v in zip(X[:-1], X[1:]): k.beam((u, Y, 32.7), (v, Y, 36.5), .24, white, METAL); k.beam((v, Y, 32.7), (u, Y, 36.5), .24, white, METAL); k.beam((u, Y, 32.7), (u, Y, 36.5), .3, blue, METAL)
        k.beam((-T + 11, y * 9.2, -.7), (T - 11, y * 9.2, -.7), 1.2, blue, METAL)                                                   # edge girders of the bascules


def add(sites, S):
    sites["london"].update(tower_bridge=S(tower_bridge, (296, 38), 67.2, drop=True, inside=1, below=True))
    sites["singapore"].update(artscience=S(artscience, (60, 60), 0))
    sites["berlin"].update(reichstag=S(reichstag, yaw=90, drop=True, inside=0))
    sites["losangeles"].update(disney=S(disney, drop=True, inside=0))
    sites["melbourne"].update(library=S(library, drop=True, inside=0))
