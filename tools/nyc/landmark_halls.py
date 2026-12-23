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


def front(k, a, b, n, rows, z0, z1, rgb, trim=None, ends=0.0, lean=False):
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
            (s.face(c - r - .25, c + r + .25, lo - .3, lo, trim, z1, .12) if lean else s.bar(c - r - .25, c + r + .25, 0, .22, lo - .3, lo, trim, z1)); opening(s, c, w, lo, hi, rgb, arched); z = hi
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
        for i in range(n + 1): column(s, min(max(s.L * i / n, .7), s.L - .7), .55, 2.2, 13.9, .55, s0, H, 10)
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


DRESS = {"paris": {"Palais du Louvre": louvre}}      # buildings that keep their mapped outline and their place in the pipeline (collisions, seating)


def dress(A, poly, name, city, far):
    from landmark_models import K
    t = A["facade"].tris + A["roof"].tris; F = A["facade"]; m = len(F.p); base = F.nv; DRESS[city][name](K(A, _World(), far, {}), poly)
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


def add(sites, S):
    sites["losangeles"].update(disney=S(disney, drop=True, inside=0))
    sites["melbourne"].update(library=S(library, drop=True, inside=0))
