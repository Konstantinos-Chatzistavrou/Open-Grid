#!/usr/bin/env python3
"""New York's famous towers with the shapes they are known by. Outlines: NYC Open Data footprints (landmark_sites.json). Heights: published figures.
Setbacks, bays, arches and cornices: measured on photographs (Wikimedia Commons), which are only looked at: no picture is in the game.
Own geometry. `k` is landmark_models.K: x along the long side, y across, z up, metres."""
import math

import numpy as np

import landmarks3d as L3
from landmarks3d import bld_vec

ROCK, TILES, SLATE, METAL, GLASS, COPPER, LIT = range(7)
PI = math.pi
DARK = (.03, .03, .035)
WINDOWS, PLAIN = 5, 6      # facade.ts kinds: landmark (2.6 m bays, 4 m floors) and bare stone
BAY = 2.6


def wall(k, a, b, z0, z1, rgb, pier=0.0, w=1.1, d=.45, kind=WINDOWS, strip=None):
    """one straight wall a -> b (outside on the right hand) with stone piers every `pier` metres standing d proud of the windows;
    strip: colour of the wall between the piers (metal panels under the windows)"""
    k_ = [[k.P((*a, z)), k.P((*b, z))] for z in (z0, z1)]
    L3.ring_walls(k.Fa, k_, k.c(rgb if strip is None else strip if not k.far else (np.array(strip) + rgb) / 2), bld_vec(kind, z1), close=False)
    if k.far or not pier: return
    a, b = np.array(a, float), np.array(b, float); L = float(np.linalg.norm(b - a))
    if L < pier * .8: return
    t = (b - a) / L; n = np.array([t[1], -t[0]]); m = max(1, round(L / pier))
    for i in range(m + 1):
        u = min(max(L * i / m, w / 2), L - w / 2)
        q = [a + t * (u + s * w / 2) + n * o for s, o in ((-1, 0), (-1, d), (1, d), (1, 0))]
        L3.ring_walls(k.Fa, [[k.P((*p, z)) for p in q] for z in (z0, z1 + .9)], k.c(rgb) * 1.06, bld_vec(PLAIN, z1), close=False)
        k.quad(*[(*p, z1 + .9) for p in q], k.c(rgb), ROCK)


def block(k, pts, z0, z1, rgb, roof=(.20, .19, .18), **o):
    """storeys on the outline pts (counter-clockwise), flat roof with a parapet"""
    for a, b in zip(pts, pts[1:] + pts[:1]): wall(k, a, b, z0, z1, rgb, **o)
    k._fan([k.P((*p, z1)) for p in pts], k.c(roof), ROCK)


def rect(hl, hw): return [(-hl, -hw), (hl, -hw), (hl, hw), (-hl, hw)]
def cross(a, b, c, d):
    """two crossed rectangles: a x b (long, narrow) and c x d (short, wide), half sizes, c < a, b < d"""
    return [(-c, -d), (c, -d), (c, -b), (a, -b), (a, b), (c, b), (c, d), (-c, d), (-c, b), (-a, b), (-a, -b), (-c, -b)]
def channel(hl, hw, c, r):
    """rectangle whose long faces step back by r over |x| < c"""
    return [(-hl, -hw), (-c, -hw), (-c, -hw + r), (c, -hw + r), (c, -hw), (hl, -hw), (hl, hw), (c, hw), (c, hw - r), (-c, hw - r), (-c, hw), (-hl, hw)]


def empire_state(k):      # 1931; 86th floor 320 m, mooring mast to 381 m, antenna 443.2 m
    s = (.52, .47, .385); P = dict(pier=5.2, w=2.1, strip=(.20, .195, .19))
    block(k, rect(64.2, 29.1), 0, 22, s, pier=5.35, w=1.5, d=.6); k.hit(-64.2, 64.2, -29.1, 29.1, 22)
    for z, h, o in ((20.6, 1.4, .8), (5.2, .5, .7)):
        for a, b in zip(rect(64.2 + o, 29.1 + o), rect(64.2 + o, 29.1 + o)[1:] + rect(64.2 + o, 29.1 + o)[:1]): wall(k, a, b, z, z + h, s, kind=PLAIN)
        k._fan([k.P((*p, z + h)) for p in rect(64.2 + o, 29.1 + o)], k.c(s), ROCK) if z > 10 else None
    block(k, cross(48.1, 15.6, 41.6, 23.4), 22, 78, s, **P); block(k, cross(41.6, 15.6, 36.4, 22.1), 78, 95, s, **P); block(k, cross(36.4, 13, 31.2, 21.3), 95, 113, s, **P)
    block(k, channel(28.6, 20.8, 10.4, 1.6), 113, 258, s, **P)                                       # the shaft, 30th to 72nd floor
    block(k, channel(26, 19.2, 10.4, 3.2), 258, 288, s, **P); block(k, channel(22.1, 17.2, 9.1, 2.6), 288, 306, s, **P); block(k, rect(17.2, 14.3), 306, 320, s, pier=4.3, w=1.7, strip=P['strip'])
    for hl, hw, z0, z1 in ((14.5, 12, 320, 324), (11.6, 9.6, 324, 328)): block(k, rect(hl, hw), z0, z1, (.42, .43, .45), roof=(.35, .36, .38), kind=PLAIN)
    a = (.24, .25, .27); n = 8 if k.far else 16                                                       # the mast: glass between four aluminium wings
    k.cyl([(5.6, 328), (5.0, 345), (4.5, 366)], (.10, .13, .16), GLASS, n); k.cyl([(5.3, 366), (5.3, 369), (4.7, 369.5), (4.7, 373), (3.6, 374), (3.0, 377), (1.6, 381)], a, LIT, n)
    for i in range(4):
        t = i * PI / 2 + PI / 4; c, q = math.cos(t), math.sin(t)
        for o0, o1, z0, z1 in ((8.6, 6.4, 328, 340), (6.6, 5.6, 340, 356), (5.7, 5.1, 356, 367)): k.beam((c * o0 * .8, q * o0 * .8, z0), (c * o1 * .8, q * o1 * .8, z1), 2.8, a, LIT, 2.3)
    k.cyl([(1.5, 381), (1.4, 392), (.95, 392.5), (.9, 409), (.55, 409.5), (.5, 426), (.22, 426.5), (.12, 443.2)], (.22, .23, .24), LIT, 6 if k.far else 8)
    if k.far: return
    for z in (386, 390, 397, 402, 406, 414, 420): k.cyl([(1.9 - (z - 381) * .025, z), (1.9 - (z - 381) * .025, z + .5)], (.35, .36, .38), METAL, 8)
    for y in (-6.6, -2.2, 2.2, 6.6): k.cyl([(1.0, 0), (.95, 17)], s, n=10, x=65.0, y=y)            # Fifth Avenue door: tall columns, glass between them
    for y in (-4.4, 0, 4.4): k.quad((64.75, y - 1.4, 4.4), (64.75, y + 1.4, 4.4), (64.75, y + 1.4, 16.5), (64.75, y - 1.4, 16.5), (.10, .13, .16), GLASS)
    k.box(63.5, 66.6, -8.4, 8.4, 17, 19.6, s)
    for y in (-7.4, 7.4): k.ball(65.6, y, 20.4, .9, s, rz=1.2)


def arch(k, x_axis, half, spring, top, d, rgb, code=LIT, n=10, tri=0):      # code None: brick
    """tall round-headed slab across the tower: outline half wide, straight to `spring`, then an ellipse up to `top`; its two faces stand at +-d"""
    n = 6 if k.far else n; T = np.linspace(0, PI, n + 1); A = lambda u, v, z: (u, v, z) if x_axis else (v, -u, z)
    O = [(half * math.cos(t), spring + (top - spring) * math.sin(t)) for t in T]
    for (u0, z0), (u1, z1) in zip(O[:-1], O[1:]): k.quad(A(u0, -d, z0), A(u0, d, z0), A(u1, d, z1), A(u1, -d, z1), np.array(rgb) * .95, code or ROCK)      # the vault
    for f in (-1, 1):
        q = lambda u, z, e=0.0: A(u * -f, f * (d + e), z)
        if code is None: L3.ring_walls(k.Fa, [[k.P(q(u, spring)) for u, _ in O[::-1]], [k.P(q(u, z)) for u, z in O[::-1]]], k.c(rgb), bld_vec(PLAIN, top), close=False)
        else:
            for (u0, z0), (u1, z1) in zip(O[:-1], O[1:]): k.tri(q(0, spring), q(u0, z0), q(u1, z1), rgb, code)
        if k.far or not tri: continue
        for i in range(tri):       # the triangular windows between the rays
            t = PI * (i + .5) / tri; w = PI / tri * .36; r = lambda a, b: (half * b * math.cos(a), spring + (top - spring) * b * math.sin(a))
            k.tri(q(*r(t + w, .70), .06), q(*r(t - w, .70), .06), q(*r(t, .96), .06), (.03, .035, .045), GLASS)
        for i in range(n):         # raised rim
            (u0, z0), (u1, z1) = O[i], O[i + 1]; k.beam(q(u0, z0, .05), q(u1, z1, .05), .42, np.array(rgb) * (1.0 if code == METAL else 1.1), LIT)      # (these glow at night, as its lamps do)


def chrysler(k):          # 1930; 61st floor eagles 205 m, steel crown 233-282 m, needle to 318.9 m
    s, g, st = (.56, .55, .515), (.20, .20, .21), (.33, .345, .37); P = dict(pier=5.2, w=1.3, d=.4)
    block(k, rect(30.6, 30.2), 0, 16, s, pier=5.2, w=1.4, d=.5); k.hit(-30.6, 30.6, -30.2, 30.2, 16)
    block(k, cross(30.4, 10.4, 20.8, 29.9), 16, 62, s, **P); block(k, cross(26, 13, 18.2, 26), 62, 92, s, **P); block(k, cross(20.8, 15.6, 15.6, 20.8), 92, 118, s, **P)
    block(k, cross(16.9, 13.0, 13.0, 16.9), 118, 205, s, **P)                                         # the shaft: a wide middle bay on every side
    for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1)): k.box(*sorted((x * 11.5, x * 15.6)), *sorted((y * 11.5, y * 15.6)), 118, 196, s, bld=bld_vec(WINDOWS, 196))      # filled corners
    if not k.far:
        for z in np.arange(121, 194, 4.0):                                                            # grey brick bands round the corners
            for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1)): k.box(*sorted((x * 11.5, x * 15.68)), *sorted((y * 11.5, y * 15.68)), z, z + .8, g)
        for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            for ex, ey in ((1, .25), (.25, 1)):                                                       # two steel eagles on each corner of the 61st floor
                a = np.array([x * 14.6, y * 14.6]); e = np.array([x * ex, y * ey]) / math.hypot(ex, ey); p, q = a + e * 1.2, a + e * 5.0
                k.beam((*p, 204.4), (*q, 205.3), 1.7, st, LIT, 1.1); k.beam((*q, 205.4), (*(q + e * 1.1), 204.7), .9, st, LIT, .25)
            k.cyl([(1.5, 118), (1.9, 119.2), (1.9, 120), (1.0, 121.2), (.4, 122.6)], st, METAL, 10, x * 18, y * 18)      # the radiator caps of the 31st
    block(k, cross(14.3, 10.4, 10.4, 14.3), 205, 219, s, pier=5.2, w=1.6)                             # tall brick arches under the steel
    k.box(-10.9, 10.9, -10.9, 10.9, 205, 232, st, METAL)
    W = lambda ax: arch(k, ax, 9.4, 219, 234, 14.3, s, None, 12); W(True); W(False)
    if not k.far:
        for ax in (True, False):
            for f in (-1, 1):
                for u in (-5.2, 0, 5.2):                                                              # three window strips in each
                    h = 229.5 if u == 0 else 225.5; A = lambda x, z: (x * -f, f * 14.4, z) if ax else (f * 14.4, x * f, z); k.quad(A(u - .9, 206), A(u + .9, 206), A(u + .9, h), A(u - .9, h), (.09, .11, .13), GLASS)
    for i, (half, top, d) in enumerate(((9.7, 241.5, 13.0), (8.9, 249, 11.6), (7.7, 256.5, 10.0), (6.4, 263.5, 8.3), (5.0, 270, 6.5), (3.7, 276, 4.8), (2.6, 281.5, 3.3))):
        for ax in (True, False): arch(k, ax, half, top - half * 1.25, top, d, st, METAL, 12, tri=max(3, 9 - i))
        if i: k.box(-half, half, -half, half, 226 + i * 6, top - half * 1.0, st, METAL)
    k.cyl([(3.0, 274), (2.3, 281), (1.55, 288), (1.0, 296), (.55, 306), (.2, 315), (.04, 318.9)], st, LIT, 4 if k.far else 8, cap=False)


def flatiron(k):          # 1902; 21 storeys, 86.9 m; limestone below, glazed terracotta above
    from shapely.geometry import Polygon
    G = np.array(Polygon(k.site["ring"]).convex_hull.exterior.coords[:-1]) - k.F.c; H = Polygon(np.stack([G @ k.F.ex, G @ k.F.ey], 1)); s, t = (.30, .275, .235), (.335, .305, .255)
    H = H if H.exterior.is_ccw else Polygon(H.exterior.coords[::-1]); L = H.length; n = 40 if k.far else 120
    C = np.array([H.exterior.interpolate(L * i / n).coords[0] for i in range(n)]); T = np.roll(C, -1, 0) - np.roll(C, 1, 0); N = np.stack([T[:, 1], -T[:, 0]], 1); N /= np.linalg.norm(N, axis=1)[:, None]
    m = H.centroid.coords[0]; ends = C[:, 0]; lo, hi = ends.min(), ends.max(); side = np.abs(N[:, 1]) > .8                    # the two long fronts
    swell = np.where(side, np.clip(np.cos((ends - (lo + hi) / 2) / (hi - lo) * 2 * PI * 3.4), 0, 1), 0) * .75               # three shallow bays on each of them
    R = lambda o, z, b=0.0: [(*p, z) for p in C + N * (o + b * swell[:, None])]
    def band(o0, o1, z0, z1, rgb, bld=None, b=0.0): k.loft([R(o0, z0, b), R(o1, z1, b)], rgb, bld=bld, cap=False)
    def ledge(z, h, o, rgb=t): band(.0, o, z - .5 * h, z, rgb); band(o, o, z, z + h, rgb); k.loft([R(o, z + h), R(0, z + h + .05)], rgb, cap=False)
    win = lambda z: bld_vec(WINDOWS, z)
    band(.25, .25, 0, 17.4, s, win(17)); ledge(5.6, .7, .8, s); ledge(17.2, .9, .9); band(0, 0, 17.4, 26, t, win(26)); ledge(25.6, .5, .5)
    k.loft([R(0, 26), R(0, 28, 1), R(0, 62, 1), R(0, 64)], t, bld=win(64), cap=False); ledge(64, .8, .8)
    band(0, 0, 64, 82.2, t, win(82)); ledge(76.6, .5, .45); k.loft([R(.1, 81.6), R(.9, 82.6), R(1.9, 83.6), R(2.1, 85.2)], t, cap=False); k.loft([R(2.1, 85.2), R(.2, 85.5)], t, cap=False)      # the deep cornice
    band(.2, .2, 85.4, 86.9, t); k._fan([k.P(p) for p in R(.2, 86.5)], k.c((.2, .19, .18)), ROCK)
    x0, x1 = (lo + (hi - lo) * .25, lo + (hi - lo) * .62) if abs(C[ends < lo + 4][:, 1]).max() > abs(C[ends > hi - 4][:, 1]).max() else (lo + (hi - lo) * .38, lo + (hi - lo) * .75)
    k.box(x0, x1, m[1] - 3.4, m[1] + 3.4, 86.5, 91.0, t)
    for a in np.linspace(lo, hi, 9)[:-1]:                                                             # what a car can hit follows the wedge
        y = C[(ends >= a - .8) & (ends <= a + (hi - lo) / 8 + .8)][:, 1]; k.hit(a, a + (hi - lo) / 8, y.min(), y.max(), 20)
    if k.far: return
    for i in range(0, n): p = C[i] + N[i] * 1.35; k.beam((*(C[i] + N[i] * .2), 83.4), (*p, 83.9), .42, t)      # brackets under it
    tip = C[np.argmax(ends)] if x1 > (lo + hi) / 2 else C[np.argmin(ends)]; d = np.sign(tip[0])                    # the two cherubs and the shield on the nose
    k.box(*sorted((tip[0] - d * 3.4, tip[0] - d * .6)), tip[1] - 1.5, tip[1] + 1.5, 86.9, 88.3, t)
    for u in (-1.05, 1.05): k.figure(tip[0] - d * 1.6, tip[1] + u, 88.3, 2.5, t, ROCK)
    k.ball(tip[0] - d * 1.4, tip[1], 89.5, .8, t, rz=1.1)


def pane(k, a, b, c, rgb, kind=3):
    """one triangle of curtain wall; the window grid runs level along it"""
    P = np.array([k.P(v) for v in (a, b, c)]); n = np.cross(P[1] - P[0], P[2] - P[0]); n /= np.linalg.norm(n); t = np.array([-n[1], n[0], 0]); t /= np.linalg.norm(t)
    uv = np.stack([(P - P[0]) @ t + 60, P[:, 2]], 1); col = np.ones((3, 4), np.float32); col[:, :3] = rgb
    k.Fa.add(P, np.array([[0, 1, 2]]), np.repeat(n[None].astype(np.float32), 3, 0), uv.astype(np.float32), col, bld_vec(kind, P[:, 2].max(), seed=.42, era=1.0))


def one_wtc(k):           # 2014; square foot 61 m wide, 57 m high base, eight tall triangles up to a turned square at 417 m, mast to 541.3 m
    b, c = (.30, .36, .41), (.16, .22, .27); h = 30.5; B = rect(h, h); T = [(0, -h), (h, 0), (0, h), (-h, 0)]; k.hit(-h, h, -h, h, 57)
    for i in range(4):
        p, q = B[i], B[(i + 1) % 4]; wall(k, p, q, 0, 57, b, pier=2.05, w=.28, d=.5, kind=PLAIN, strip=(.22, .28, .32))      # glass fins over the concrete base
        t, u = T[i], T[(i + 1) % 4]; pane(k, (*p, 57), (*q, 57), (*t, 417), c); pane(k, (*q, 57), (*u, 417), (*t, 417), c)
        if not k.far: k.beam((*q, 57), (*t, 417), .5, (.40, .43, .46), METAL); k.beam((*q, 57), (*u, 417), .5, (.40, .43, .46), METAL); k.quad(*[(x * 1.004, y * 1.004, z) for x, y, z in ((*(np.array(p) * .3 + np.array(q) * .0 + np.array(q) * .7), 0), (*(np.array(p) * .3 + np.array(q) * .7), 14), (*(np.array(p) * .7 + np.array(q) * .3), 14), (*(np.array(p) * .7 + np.array(q) * .3), 0))][::-1], (.08, .11, .14), GLASS)
    k._fan([k.P((*t, 415)) for t in T], k.c((.2, .2, .21)), ROCK)
    k.cyl([(17, 417), (17, 419)], (.3, .31, .32), METAL, 12 if k.far else 28); k.cyl([(19.2, 419), (19.2, 420.2), (18, 420.3)], (.3, .31, .32), LIT, 12 if k.far else 28)
    k.cyl([(2.6, 419), (2.3, 450), (1.7, 451), (1.5, 480), (1.0, 481), (.85, 510), (.45, 511), (.3, 536), (.05, 541.3)], (.24, .25, .27), LIT, 6 if k.far else 10)
    for i in range(3 if k.far else 6): t = i * 2 * PI / (3 if k.far else 6); k.beam((18 * math.cos(t), 18 * math.sin(t), 420), (0, 0, 470), .22, (.3, .31, .33), METAL)


def rockefeller(k):       # 30 Rockefeller Plaza, 1933; 259 m limestone slab, its narrow front to Fifth Avenue, stepping back with height
    s = (.50, .475, .42); P = dict(pier=3.9, w=1.75, d=.5, strip=(.215, .205, .19)); r = lambda x0, x1, w: [(x0, -w), (x1, -w), (x1, w), (x0, w)]
    block(k, [(-81.4, -29.9), (-61.4, -29.9), (-61.4, -27.3), (79.6, -27.3), (79.6, 29.9), (-60.4, 29.9), (-60.4, 23.1), (-81.4, 23.1)], 0, 14, s, pier=5.2, w=1.6); k.hit(-81.4, 79.6, -28.5, 29.9, 14)
    block(k, r(-80, -38, 22.5), 14, 66, s, **P); block(k, r(-40, 62, 21.5), 14, 40, s, **P)
    for x0, x1, w, z in ((-37, 58, 15.6, 118), (-36, 63, 13.6, 152), (-35, 68, 11.7, 219), (-33, 73, 9.75, 241), (-24, 73.4, 7.8, 255)): block(k, r(x0, x1, w), 14, z, s, **P)
    block(k, r(-18, 60, 5.5), 255, 259, s, kind=PLAIN)
    if k.far: return
    for y in (-4.6, 0, 4.6): k.quad((79.75, y - 1.7, .2), (79.75, y + 1.7, .2), (79.75, y + 1.7, 10.4), (79.75, y - 1.7, 10.4), (.08, .10, .12), GLASS)
    k.quad((79.8, -6.5, 10.9), (79.8, 6.5, 10.9), (79.8, 6.5, 13.4), (79.8, -6.5, 13.4), (.55, .38, .12), METAL)                                       # gilded relief over the door


def grand_central(k):     # 1913; 42nd Street front: three arches 18 m high between paired columns, clock and figures over the middle one
    s, d = (.40, .375, .325), (.33, .31, .27); y0 = -43.5; n = 10 if k.far else 20
    for q in ([(-45.7, -23.4), (45.7, -23.4), (45.7, 43.5), (-45.7, 43.5)],): block(k, q, 0, 27, s, pier=7.8, w=2.4, d=.7)
    block(k, [(-42.6, y0 + 3), (43.3, y0 + 3), (43.3, -23), (-42.6, -23)], 0, 26.5, s); k.hit(-42.6, 43.3, y0, -23, 27); k.hit(-45.7, 45.7, -23.4, 43.5, 27)
    X = (-20.5, .35, 21.2); k.arch_wall(-42.6, 43.3, y0, y0 + 2.6, 26.5, [(x, 5.4, 16.6) for x in X] + [(-36.5, 2.2, 13), (37.2, 2.2, 13)], s)
    for x in (*X, -36.5, 37.2):                                                                       # the great windows: steel bars before dark glass
        h, t = (5.4, 22.2) if x in X else (2.2, 15.4); k.quad((x - h, y0 + 1.7, 5.5), (x + h, y0 + 1.7, 5.5), (x + h, y0 + 1.7, t), (x - h, y0 + 1.7, t), (.055, .065, .075), GLASS)
        k.box(x - h, x + h, y0 + .8, y0 + 1.7, 5.0, 5.7, d)
        if not k.far:
            for u in np.linspace(-h, h, 9 if h > 3 else 5)[1:-1]: k.beam((x + u, y0 + 1.5, 5.6), (x + u, y0 + 1.5, t - .6), .16, (.10, .11, .10), METAL)
            for z in (9.5, 13.5, 17.5): z < t and k.beam((x - h, y0 + 1.45, z), (x + h, y0 + 1.45, z), .2, (.10, .11, .10), METAL)
    for x in (-10.05, 10.75, -31.0, 31.7):                                                            # paired fluted columns on a plinth
        k.box(x - 3.0, x + 3.0, y0 - 1.9, y0, 0, 6.2, s)
        for u in (-1.6, 1.6): k.cyl([(1.02, 6.2), (.98, 7), (.86, 7.3), (.80, 20.6), (1.0, 21), (1.15, 22.2)], s, n=8 if k.far else 14, x=x + u, y=y0 - 1.0, bld=bld_vec(PLAIN, 27))
    for z0, z1, o in ((22.2, 24.6, .9), (24.6, 25.4, 1.7), (25.4, 26.4, 2.5), (26.4, 31.2, .3), (31.2, 32.0, .9)): k.stone(-42.6 - o * .6, 43.3 + o * .6, y0 - o - .9, y0 + 3.4, z0, z1, s)
    for x0, x1 in ((-42.6, -9), (9.7, 43.3)):
        k.box(x0, x1, y0 - .9, y0 + 2.4, 32.0, 32.9, d)
    k.box(-34, 34, -21, 34, 27, 38.5, s, bld=bld_vec(WINDOWS, 38)); k.hip(-34, 34, -21, 34, 38.5, 6.5, (.20, .30, .25), COPPER, lift=0, over=.8, ridge=.3)      # roof over the main hall
    cx = .35; k.stone(cx - 9.6, cx + 9.6, y0 - 1.6, y0 + 3, 32.0, 33.4, s); k.box(cx - 5.2, cx + 5.2, y0 - 1.4, y0 + 2.4, 33.4, 37.8, s, top=(1.4, .3))
    F = lambda r, o, c, code: k._fan([k.P((cx + r * math.cos(t), y0 - o, 35.6 + r * math.sin(t))) for t in np.arange(n) * 2 * PI / n], k.c(c), code)
    F(2.35, 1.62, (.52, .40, .16), METAL); F(1.95, 1.68, (.60, .56, .45), LIT)                        # the clock: 4 m across
    if not k.far:
        for i in range(12): t = i * PI / 6; k.beam((cx + 1.6 * math.sin(t), y0 - 1.72, 35.6 + 1.6 * math.cos(t)), (cx + 1.85 * math.sin(t), y0 - 1.72, 35.6 + 1.85 * math.cos(t)), .12, DARK)
        k.beam((cx, y0 - 1.76, 35.6), (cx - .85, y0 - 1.76, 36.2), .16, DARK); k.beam((cx, y0 - 1.76, 35.6), (cx + .5, y0 - 1.76, 37.1), .12, DARK)
    k.figure(cx, y0 - .2, 37.6, 7.6, d, ROCK, arm=-1, wings=True)                                    # Mercury; Hercules and Minerva sit beside the clock
    for u in (-1, 1): k.figure(cx + u * 5.6, y0 - .4, 33.4, 4.6, d, ROCK); k.beam((cx + u * 5.6, y0 - 1.3, 34.6), (cx + u * 8.8, y0 - 1.3, 33.9), 1.5, d, ROCK, .7)


def add(sites, S):
    sites["nyc"].update(empire_state=S(empire_state, (128.4, 58.2), -28.9, drop=True, inside=2), chrysler=S(chrysler, (61.7, 60.7), -29.1, drop=True, inside=0),
                        flatiron=S(flatiron, drop=True, inside=1), one_wtc=S(one_wtc, (62.3, 62.2), 150.7, drop=True, inside=0),
                        rockefeller=S(rockefeller, (162.8, 59.8), -29.3, drop=True, inside=0), grand_central=S(grand_central, (91.4, 87.0), -29.2, drop=True, inside=0))
