#!/usr/bin/env python3
"""Building-front kit (window surrounds, balconies, cornices, shopfronts, shutters, dormers ...) for every city: own models, real dimensions.

    blender -b --factory-startup -P tools/nyc/facade_kit.py -- web             # web/public/assets/cities/facade_kit.glb (light, stretchable)
    blender -b --factory-startup -P tools/nyc/facade_kit.py -- ue paris ...    # ue5/Import/Cities/<city>/facades/*.glb (full detail, Nanite)

Which city uses which piece, sizes and colours: data/cities/facades.json; where each piece stands: web/src/scene/nyc/facadeLayout.ts. The
browser and the Unreal export share both. Builder axes: x along the wall, y up, z out of the wall (metres), origin = middle of the
opening's lower edge on the wall plane; w, h = the opening (or the length / height a piece has to fill).
Web pieces are not scaled (that would fatten the mouldings) but STRETCHED: every vertex carries _FIT = how far it moves per metre of w
and h, found by building the piece three times. A builder may therefore not let its vertex count depend on w or h unless p.hi.
Material slots are ROLES (trim, frame, iron ...).  No lettering or logos.  Licence of the models: CC BY-NC 4.0 (see LICENSE-ASSETS).
"""
import json
import math
import os
import sys

import bmesh
import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DATA_FILE = os.path.join(ROOT, "data", "cities", "facades.json")
DATA = json.load(open(DATA_FILE, encoding="utf-8"))


class Piece:
    def __init__(self, w, h, hi):
        self.w, self.h, self.hi, self.bm, self.roles = w, h, hi, bmesh.new(), []

    def n(self, hi, lo):
        return hi if self.hi else lo

    def face(self, pts, role):
        if role not in self.roles:
            self.roles.append(role)
        f = self.bm.faces.new([self.bm.verts.new((x, -z, y)) for x, y, z in pts])
        f.material_index = self.roles.index(role)

    def box(self, x0, x1, y0, y1, z0, z1, role, back=False, r=0.0):
        """Block standing out from z0 to z1; r = rounded front edges (Unreal only)."""
        if r and self.hi:
            r = min(r, (x1 - x0) / 3, (y1 - y0) / 3, (z1 - z0) / 2)
            a = [(0, 0), (0, z1 - z0 - r)] + [(r - r * math.cos(t * math.pi / 6), z1 - z0 - r + r * math.sin(t * math.pi / 6)) for t in (1, 2, 3)]
            rings = [[(x0 + i, y0 + i, z0 + d), (x1 - i, y0 + i, z0 + d), (x1 - i, y1 - i, z0 + d), (x0 + i, y1 - i, z0 + d)] for i, d in a]
            for p, q in zip(rings, rings[1:]):
                for k in range(4):
                    self.face([p[k], p[(k + 1) % 4], q[(k + 1) % 4], q[k]], role)
            self.face(rings[-1], role)
        else:
            self.face([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], role)
            self.face([(x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0)], role)
            self.face([(x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1)], role)
            self.face([(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)], role)
            self.face([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], role)
        if back:
            self.face([(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)], role)

    def run(self, prof, x0, x1, role, mitre=0.0):
        """Moulding: profile [(out, y)] from the lower wall line to the upper one, along x; mitre 1 = the ends run out for a corner."""
        L = [(x0 - z * mitre, y, z) for z, y in prof]
        R = [(x1 + z * mitre, y, z) for z, y in prof]
        for a, b, c, d in zip(L, L[1:], R, R[1:]):
            self.face([a, c, d, b], role)
        self.face(L, role)
        self.face(R[::-1], role)

    def upright(self, prof, y0, y1, role):
        """Moulding standing up: profile [(x, out)] left to right."""
        for (xa, za), (xb, zb) in zip(prof, prof[1:]):
            self.face([(xa, y0, za), (xb, y0, zb), (xb, y1, zb), (xa, y1, za)], role)
        self.face([(x, y1, z) for x, z in prof], role)

    def bar(self, x, y0, y1, z, role, r=0.009, belly=0.0):
        """Baluster: a square bar on edge (web: three faces), bellied out in the lower part when asked."""
        pts = [(y0, z)] + ([(y0 + (y1 - y0) * t, z + belly * s) for t, s in (self.n([(.06, .45), (.14, .8), (.25, 1), (.38, .85), (.55, .3), (.7, 0)], [(.2, 1), (.62, 0)]))] if belly else []) + [(y1, z)]
        for (a, za), (b, zb) in zip(pts, pts[1:]):
            self.face([(x - r, a, za), (x, a, za + r), (x, b, zb + r), (x - r, b, zb)], role)
            self.face([(x, a, za + r), (x + r, a, za), (x + r, b, zb), (x, b, zb + r)], role)
            if self.hi:
                self.face([(x + r, a, za), (x, a, za - r), (x, b, zb - r), (x + r, b, zb)], role)
                self.face([(x, a, za - r), (x - r, a, za), (x - r, b, zb), (x, b, zb - r)], role)

    def scroll(self, cx, cy, z, r, role, turns=1.25, th=0.007, sgn=1):
        """Flat wrought-iron scroll (Unreal only)."""
        if not self.hi:
            return
        N, P = 22, []
        for i in range(N + 1):
            t = i / N
            a, q = sgn * turns * math.tau * t, r * (1 - 0.8 * t)
            P.append((cx + q * math.cos(a), cy + q * math.sin(a), q))
        for (xa, ya, _), (xb, yb, _) in zip(P, P[1:]):
            dx, dy = xb - xa, yb - ya
            l = math.hypot(dx, dy) or 1
            nx, ny = -dy / l * th, dx / l * th
            q = [(xa - nx, ya - ny), (xb - nx, yb - ny), (xb + nx, yb + ny), (xa + nx, ya + ny)]
            self.face([(x, y, z + th) for x, y in q], role)
            self.face([(x, y, z - th) for x, y in q][::-1], role)

    def mesh(self, name):
        uv = self.bm.loops.layers.uv.new("UVMap")
        self.bm.normal_update()
        for f in self.bm.faces:
            a = max(range(3), key=lambda i: abs(f.normal[i]))
            i, j = [(1, 2), (0, 2), (0, 1)][a]
            for l in f.loops:
                l[uv].uv = (l.vert.co[i], l.vert.co[j])     # one unit = one metre
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        for r in self.roles:
            me.materials.append(bpy.data.materials.get(r) or bpy.data.materials.new(r))
        o = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(o)
        return o


# ------------------------------------------------------------------------------------------------------------- around a window
def sill(p, out=0.13, over=0.10, t=0.09):
    a, w = p.w / 2 + over, 0.02
    p.run([(0, -t - w), (out - 0.05, -t - w), (out - 0.03, -t), (out, -t + 0.012), (out, -0.02), (out - 0.02, 0.0), (0, 0.012)] if p.hi else [(0, -t), (out - 0.03, -t), (out, -t + 0.02), (out, 0), (0, 0.012)], -a, a, "trim")


def surround_moulded(p):
    """Architrave on both sides and over the window, small cornice on top, sill (Haussmann, Eixample, Altbau)."""
    a, b, h, e = p.w / 2, p.w / 2 + 0.16, p.h, 0.055
    prof = [(0, 0), (0, e), (.05, e), (.06, e + .012), (.10, e + .012), (.115, e + .03), (.155, e + .03), (.16, 0)] if p.hi else [(0, 0), (0, e), (.1, e), (.12, e + .03), (.16, e + .03), (.16, 0)]
    p.upright([(-a - x, z) for x, z in prof][::-1], 0, h, "trim")
    p.upright([(a + x, z) for x, z in prof], 0, h, "trim")
    p.box(-b, b, h, h + .17, 0, e + .02, "trim", r=.008)
    p.run([(0, h + .17), (.07, h + .17), (.09, h + .20), (.15, h + .225), (.17, h + .24), (.17, h + .27), (0, h + .30)] if p.hi else [(.0, h + .17), (.08, h + .17), (.17, h + .23), (.17, h + .27), (0, h + .30)], -b - .02, b + .02, "trim")
    if p.hi:                                       # consoles and a keystone
        for s in (-1, 1):
            p.run([(0, h - .10), (.05, h - .08), (.10, h + .02), (.12, h + .12), (.12, h + .17), (0, h + .17)], s * (a + .08) - .045, s * (a + .08) + .045, "trim")
        p.run([(0, h - .02), (e + .035, h - .02), (e + .06, h + .16), (0, h + .17)], -.075, .075, "trim")
    sill(p)


def surround_hood(p):
    """The same with a triangular pediment: the main floor."""
    surround_moulded(p)
    b, y, z = p.w / 2 + .18, p.h + .30, .15
    for s in (-1, 1):
        q = [(s * b, y, 0), (s * b, y, z), (0, y + .30, z), (0, y + .30, 0)]
        p.face(q if s < 0 else q[::-1], "trim")
        q = [(s * b, y, z), (0, y, z), (0, y + .30, z)]
        p.face(q if s < 0 else [q[0], q[2], q[1]], "trim")


def surround_lintel(p):
    """Brick fronts: a stone lintel with a slight splay, a stone sill."""
    a, h = p.w / 2, p.h
    p.box(-a - .13, a + .13, h, h + .23, 0, .035, "trim", r=.008)
    if p.hi:
        p.run([(0, h - .01), (.06, h - .01), (.075, h + .26), (0, h + .27)], -.08, .08, "trim")
    sill(p, .10, .09, .10)


def surround_stucco(p):
    """Smooth raised band with a flat hood on brackets (London terraces, Berlin)."""
    a, h = p.w / 2, p.h
    for s in (-1, 1):
        x0, x1 = sorted((s * a, s * (a + .17)))
        p.box(x0, x1, 0, h, 0, .05, "trim", r=.01)
    p.box(-a - .17, a + .17, h, h + .18, 0, .05, "trim", r=.01)
    p.run([(0, h + .18), (.06, h + .20), (.16, h + .24), (.16, h + .29), (0, h + .31)], -a - .24, a + .24, "trim")
    sill(p, .15, .16, .10)


def surround_slim(p):
    """Modern: a thin metal casing and a folded sill."""
    a, h, t, o = p.w / 2, p.h, .035, .045
    p.box(-a - t, -a, 0, h, 0, o, "frame")
    p.box(a, a + t, 0, h, 0, o, "frame")
    p.box(-a - t, a + t, h, h + t, 0, o, "frame")
    p.run([(0, -.05), (.07, -.06), (.07, -.03), (0, .0)], -a - .06, a + .06, "metal")


def surround_timber(p):
    """White-painted timber casing proud of the brick, stone sill (Amsterdam)."""
    a, h = p.w / 2, p.h
    for s in (-1, 1):
        x0, x1 = sorted((s * (a - .02), s * (a + .09)))
        p.box(x0, x1, 0, h, 0, .03, "frame", r=.008)
    p.box(-a - .09, a + .09, h, h + .10, 0, .045, "frame", r=.008)
    p.run([(0, h + .10), (.02, h + .10), (.02, h + .34), (0, h + .36)], -a - .13, a + .13, "trim")
    sill(p, .08, .07, .08)


def shutters_open(p):
    """A pair of louvred leaves folded back on the wall."""
    a, h, l = p.w / 2, p.h, .23
    for s in (-1, 1):
        for x0, x1 in ((a + .03, a + .08), (a + .03 + 2 * l - .05, a + .03 + 2 * l)):
            u, v = sorted((s * x0, s * x1))
            p.box(u, v, 0, h, .02, .065, "shutter")
        u, v = sorted((s * (a + .08), s * (a + 2 * l - .02)))
        for y0, y1 in ((0, .07), (h * .5 - .035, h * .5 + .035), (h - .07, h)):
            p.box(u, v, y0, y1, .02, .06, "shutter")
        N = max(8, int(h / .055)) if p.hi else 9
        for k in range(N):
            y0, y1 = h * k / N, h * (k + 1) / N
            p.face([(u, y0, .055), (v, y0, .055), (v, y1, .022), (u, y1, .022)], "shutter")
        if p.hi:
            for y in (h * .12, h * .88):
                p.box(*sorted((s * (a - .01), s * (a + .12))), y - .015, y + .015, .06, .07, "iron")


def shutters_closed(p):
    a, h = p.w / 2, p.h
    for s in (-1, 1):
        u, v = sorted((s * .004, s * a))
        for x0, x1 in ((u, u + .05), (v - .05, v)):
            p.box(x0, x1, 0, h, 0, .03, "shutter")
        N = max(8, int(h / .055)) if p.hi else 9
        for k in range(N):
            y0, y1 = h * k / N, h * (k + 1) / N
            p.face([(u + .05, y0, .025), (v - .05, y0, .025), (v - .05, y1, .0), (u + .05, y1, .0)], "shutter")


# ---------------------------------------------------------------------------------------------------------------- balconies
def railing(p, x0, x1, y0, y1, z, belly=.0, step=.115, lo=9):
    N = max(3, round((x1 - x0) / step)) if p.hi else lo
    for k in range(N + 1):
        p.bar(x0 + (x1 - x0) * k / N, y0 + .05, y1 - .02, z, "iron", belly=belly, r=p.n(.008, .011))
        if p.hi and k < N:
            c, r = x0 + (x1 - x0) * (k + .5) / N, (x1 - x0) / N * .42
            p.scroll(c, y1 - .12, z, r, "iron", sgn=1 if k % 2 else -1)
            p.scroll(c, y0 + .14, z + belly * .7, r, "iron", sgn=-1 if k % 2 else 1)
    p.box(x0 - .02, x1 + .02, y1 - .03, y1 + .012, z - .025, z + .025, "iron", back=True, r=.008)
    p.box(x0, x1, y0 + .04, y0 + .06, z - .012, z + .012, "iron", back=True)
    if p.hi:
        p.box(x0, x1, y1 - .21, y1 - .195, z - .009, z + .009, "iron", back=True)


def side_rail(p, x, y0, y1, z, belly=0.0):
    N = max(2, round(z / .13)) if p.hi else 2
    for k in range(1, N):
        q = z * k / N
        p.box(x - .009, x + .009, y0 + .05, y1 - .02, q - .009, q + .009, "iron", back=True)
    for y, t in ((y1 - .03, .042), (y0 + .04, .02)):
        p.box(x - .02, x + .02, y, y + t, 0, z, "iron")


def balcony_iron(p):
    """One window's balcony: moulded stone slab on two consoles, wrought-iron railing with a belly."""
    a, d, t = p.w / 2 + .32, .62, .15
    p.run([(0, -t - .02), (d - .10, -t), (d - .05, -t + .03), (d - .04, -t + .07), (d, -.045), (d, 0), (0, .01)], -a, a, "trim")
    for s in (-1, 1):
        x = s * (a - .22)
        p.run([(0, -t - .42), (.07, -t - .40), (.12, -t - .28), (.20, -t - .14), (.40, -t - .07), (.45, -t), (0, -t)] if p.hi else [(0, -t - .42), (.10, -t - .34), (.42, -t), (0, -t)], x - .06, x + .06, "trim")
        side_rail(p, s * (a - .05), 0, 1.0, d - .06)
    railing(p, -a + .05, a - .05, 0, 1.0, d - .06, belly=.07)


def balcony_long(p):
    """One bay of a balcony that runs along the whole floor (Paris, 2nd and 5th floor)."""
    a, d, t = p.w / 2, .68, .16
    p.run([(0, -t - .03), (d - .12, -t), (d - .06, -t + .03), (d - .05, -t + .08), (d, -.05), (d, 0), (0, .01)], -a, a, "trim")
    p.run([(0, -t - .46), (.08, -t - .43), (.13, -t - .30), (.22, -t - .15), (.44, -t - .08), (.5, -t), (0, -t)] if p.hi else [(0, -t - .44), (.10, -t - .36), (.46, -t), (0, -t)], -a - .07, -a + .07, "trim")
    railing(p, -a, a, 0, 1.0, d - .06, belly=0, lo=11)


def balcony_slab(p):
    """Concrete balcony with a solid front and a steel handrail (Tokyo, Seoul, Singapore)."""
    a, d = p.w / 2, 1.05
    p.box(-a, a, -.16, 0, 0, d, "concrete", r=.01)
    p.box(-a, a, 0, .82, d - .11, d, "concrete", back=True, r=.01)
    p.box(-a, a, 1.02, 1.07, d - .08, d - .03, "metal", back=True)
    for s in (-1, 0, 1):
        p.box(s * (a - .05) - .02, s * (a - .05) + .02, .82, 1.02, d - .075, d - .035, "metal", back=True)
    for s in (-1, 1):
        p.box(s * a - .03, s * a + .03, 0, 1.0, 0, d - .1, "concrete")


def balcony_glass(p):
    """Wide slab with a glass front (Miami, Sydney-style towers)."""
    a, d = p.w / 2, 1.35
    p.box(-a, a, -.18, 0, 0, d, "concrete", r=.01)
    p.box(-a + .02, a - .02, .06, 1.0, d - .07, d - .05, "pane", back=True)
    p.box(-a, a, 1.0, 1.05, d - .09, d - .03, "metal", back=True)
    p.box(-a - .02, -a + .02, 0, 1.0, d - .08, d - .04, "metal", back=True)


# ----------------------------------------------------------------------------------------------------------- lines along a wall
def cornice_classical(p):
    """Crowning cornice of one bay: bed mould, modillions, corona, cyma. h = its height, the origin is its lower edge."""
    a, h = p.w / 2, p.h
    k = [(0, 0), (.05, 0), (.07, .05), (.10, .09), (.12, .14), (.14, .16)]
    p.run(k + [(.14, h - .34), (0, h - .34)], -a, a, "trim")
    p.run([(.0, h - .34), (.46, h - .34), (.46, h - .19), (.49, h - .17), (.50, h - .13), (.55, h - .07), (.58, h - .04), (.58, h), (0, h + .04)] if p.hi else [(0, h - .34), (.46, h - .34), (.46, h - .18), (.58, h - .04), (.58, h), (0, h + .04)], -a, a, "trim")
    N = max(2, round(p.w / .62)) if p.hi else 3
    for i in range(N):
        x = -a + p.w * (i + .5) / N
        p.run([(.14, h - .52), (.20, h - .53), (.26, h - .47), (.38, h - .45), (.42, h - .42), (.42, h - .34), (.14, h - .34)] if p.hi else [(.14, h - .52), (.42, h - .46), (.42, h - .34), (.14, h - .34)], x - .075, x + .075, "trim")
    if p.hi:
        M = max(4, round(p.w / .15))
        for i in range(M):
            x = -a + p.w * (i + .5) / M
            p.box(x - .04, x + .04, .17, .26, .13, .19, "trim")


def cornice_simple(p):
    h = p.h
    p.run([(0, 0), (.06, 0), (.08, h * .3), (.20, h * .55), (.22, h * .62), (.30, h * .86), (.30, h), (0, h + .03)], -p.w / 2, p.w / 2, "trim", 1)


def coping(p):
    """Flat metal-capped edge of a modern roof."""
    p.run([(0, 0), (.05, 0), (.05, p.h * .55), (.07, p.h * .55), (.07, p.h), (0, p.h + .02)], -p.w / 2, p.w / 2, "metal", 1)


def belt(p):
    """String course."""
    h = p.h
    p.run([(0, 0), (.05, 0), (.07, h * .35), (.13, h * .65), (.15, h * .7), (.15, h * .92), (0, h)], -p.w / 2, p.w / 2, "trim", 1)


def slab_edge(p):
    p.box(-p.w / 2, p.w / 2, 0, p.h, 0, .07, "wall", r=.01)


def mullion(p):
    """Upright of a curtain wall, the whole height of the glass."""
    p.box(-.035, .035, 0, p.h, 0, .14, "metal", r=.006)


def quoins(p, s=1):
    """Dressed corner stones at the left end of a wall (quoins_r: the right end)."""
    N = max(2, round(p.h / .62)) if p.hi else 12
    for i in range(N):
        l = .52 if i % 2 else .34
        p.box(*sorted((0, s * l)), p.h * i / N + .012, p.h * (i + 1) / N - .012, 0, .045, "trim", r=.012)


def quoins_r(p): quoins(p, -1)


# ------------------------------------------------------------------------------------------------------------------ shopfronts
def shop_timber(p):
    """Painted timber shopfront: pilasters, panelled stall riser, fascia with a small cornice. w = between the piers, h to the fascia's top."""
    a, h, f = p.w / 2, p.h, .86
    for s in (-1, 1):
        x0, x1 = sorted((s * a, s * (a + .26)))
        p.box(x0, x1, 0, h - f, 0, .10, "shop", r=.01)
        p.box(x0 - .02, x1 + .02, 0, .22, 0, .13, "shop", r=.01)
        p.box(x0 - .02, x1 + .02, h - f - .14, h - f, 0, .14, "shop", r=.01)
        if p.hi:
            p.box(x0 + .05, x1 - .05, .34, h - f - .26, .10, .115, "shop", r=.008)
    p.box(-a, a, 0, .50, -.02, .06, "shop", r=.01)
    if p.hi:
        for i in range(4):
            u = -a + p.w * i / 4
            p.box(u + .07, u + p.w / 4 - .07, .10, .42, .06, .072, "shop", r=.006)
    if p.hi:                                       # (the browser paints the sign on the wall: only a frame there)
        p.box(-a - .30, a + .30, h - f, h - .10, 0, .12, "shop", r=.01)
    else:
        p.box(-a - .30, a + .30, h - f - .10, h - f, 0, .10, "shop")
    p.run([(0, h - .10), (.14, h - .10), (.17, h - .06), (.26, h - .03), (.26, h), (0, h + .03)], -a - .34, a + .34, "shop")


def shop_modern(p):
    """Slim metal frame with a boxed fascia."""
    a, h, f = p.w / 2, p.h, .86
    for s in (-1, 1):
        x0, x1 = sorted((s * a, s * (a + .10)))
        p.box(x0, x1, 0, h - f, 0, .07, "metal", r=.006)
    p.box(-a, a, 0, .14, 0, .06, "metal")
    if p.hi:
        p.box(-a - .14, a + .14, h - f, h, 0, .16, "shop", r=.01)
    else:
        p.box(-a - .14, a + .14, h - f - .08, h - f, 0, .12, "shop")
        p.box(-a - .14, a + .14, h - .07, h, 0, .12, "shop")


def awning(p):
    """Fabric awning under the fascia, 1.25 m out, with a scalloped edge; h unused."""
    a, d, y = p.w / 2, 1.25, 0.0
    p.face([(-a, y - .42, d), (a, y - .42, d), (a, y, .10), (-a, y, .10)], "awning")
    p.face([(a, y - .44, d), (-a, y - .44, d), (-a, y - .02, .10), (a, y - .02, .10)], "awning")
    for s in (-1, 1):
        q = [(s * a, y - .42, d), (s * a, y, .10), (s * a, y - .42, .10)]
        p.face(q if s > 0 else q[::-1], "awning")
        p.face(q[::-1] if s > 0 else q, "awning")
    N = max(6, round(p.w / .24)) if p.hi else 8
    for i in range(N):
        x0, x1 = -a + p.w * i / N, -a + p.w * (i + 1) / N
        m = (x0 + x1) / 2
        q = [(x0, y - .42, d), (x0, y - .60, d), (m, y - .66, d), (x1, y - .60, d), (x1, y - .42, d)]
        p.face(q, "awning")
        p.face(q[::-1], "awning")


def shop_pane(p):
    """The glass of a shop with its door on the right (browser: the room behind is mapped onto it). w = between the piers, h = the top of the glass."""
    a, h, w = p.w / 2, p.h, p.w
    d0, d1 = a - .36 * w, a - .08 * w
    p.face([(-a, .5, .012), (d0, .5, .012), (d0, h, .012), (-a, h, .012)], "room")
    p.face([(d0, .02, .068), (d1, .02, .068), (d1, h, .068), (d0, h, .068)], "room")
    p.face([(d1, .5, .012), (a, .5, .012), (a, h, .012), (d1, h, .012)], "room")
    for x in (d0, d1):
        p.box(x - .035, x + .035, 0, h, 0, .10, "shop")
    for x in (-a + .32 * w - .02,):
        p.box(x - .022, x + .022, .5, h, 0, .05, "shop")
    p.box(-a, a, 2.16, 2.21, 0, .09, "shop")
    p.box(d0, d1, .02, .22, .06, .085, "shop")
    p.box(d0 + .07, d0 + .10, .85, 1.35, .085, .13, "metal")


SIGN_OUT = .165


def shop_sign(p):
    """Sign board; the browser and Unreal put the shop's kind on it in the city's language."""
    a, d = p.w / 2, SIGN_OUT if p.hi else 0                                        # the full shopfront has a real fascia: the board hangs on it
    p.box(-a, a, 0, p.h, d, d + .055, "shop")
    p.face([(-a + .04, .04, d + .058), (a - .04, .04, d + .058), (a - .04, p.h - .04, d + .058), (-a + .04, p.h - .04, d + .058)], "sign")


def shop_shutter(p):
    """Roller shutter in front of a closed shop."""
    a, h = p.w / 2, p.h
    N = max(12, round(h / .075)) if p.hi else 14
    for i in range(N):
        y0, y1 = h * i / N, h * (i + 1) / N
        m = (y0 + y1) / 2
        p.face([(-a, y0, .075), (a, y0, .075), (a, m, .098), (-a, m, .098)], "roller")
        p.face([(-a, m, .098), (a, m, .098), (a, y1, .075), (-a, y1, .075)], "roller")
    for s in (-1, 1):
        x0, x1 = sorted((s * a, s * (a - .07)))
        p.box(x0, x1, 0, h, 0, .11, "metal")
    p.box(-a, a, h - .22, h, 0, .20, "roller")


def house_door_wall(p):
    """The street door in place of a ground-floor window: w, h = the opening it closes with wall."""
    a, h = p.w / 2, p.h
    p.face([(-a, 0, .012), (a, 0, .012), (a, h, .012), (-a, h, .012)], "wall")
    house_door(p)


def house_door(p):
    """Street door of a house: panelled leaf, fanlight, stone case and step."""
    b, t = .62, 2.75
    p.box(-b, b, .14, 2.24, .014, .03, "shop")
    for s in (-1, 1):
        x0, x1 = sorted((s * .04, s * .56))
        for y0, y1 in ((.24, .86), (.98, 1.58), (1.70, 2.14)):
            p.box(x0 + .03, x1 - .03, y0, y1, .03, .045, "shop", r=.01)
        x0, x1 = sorted((s * b, s * (b + .20)))
        p.box(x0, x1, 0, t, .014, .10, "trim", r=.01)
    p.face([(-b, 2.30, .02), (b, 2.30, .02), (b, t, .02), (-b, t, .02)], "pane")
    p.box(-b, b, 2.23, 2.30, .014, .06, "shop")
    p.box(-.015, .015, 2.30, t, .014, .04, "shop")
    p.box(-b - .20, b + .20, t, t + .20, .014, .11, "trim", r=.01)
    p.run([(.014, t + .20), (.12, t + .20), (.24, t + .27), (.24, t + .32), (.014, t + .35)], -b - .27, b + .27, "trim")
    p.box(-b - .22, b + .22, 0, .14, 0, .34, "trim", r=.015)
    p.box(.10, .16, 1.10, 1.16, .045, .10, "brass", r=.01)


def terrace(p):
    """Two cafe tables with chairs on the pavement; stands .7 to 2 m in front of the wall."""
    N = p.n(20, 8)
    for cx in (-.85, .85):
        ring = [(cx + .30 * math.cos(math.tau * i / N), .74, 1.35 - .30 * math.sin(math.tau * i / N)) for i in range(N)]
        p.face(ring, "white")
        for u, v in zip(ring, ring[1:] + ring[:1]):
            p.face([(u[0], .715, u[2]), (v[0], .715, v[2]), v, u], "metal")
        p.box(cx - .02, cx + .02, 0, .715, 1.33, 1.37, "iron")
        p.box(cx - .2, cx + .2, 0, .02, 1.32, 1.38, "iron")
        p.box(cx - .03, cx + .03, 0, .02, 1.15, 1.55, "iron")
        for s in (-1, 1):                                                          # woven bistro chairs, side by side to the table
            x = cx + s * .58
            p.box(x - .20, x + .20, .43, .46, 1.15, 1.55, "wicker")
            q0, q1 = sorted((x + s * .17, x + s * .20))
            p.box(q0, q1, .46, .88, 1.16, 1.54, "wicker", back=True)
            for u in (-1, 1):
                for v in (-1, 1):
                    p.box(x + u * .17 - .013, x + u * .17 + .013, 0, .43, 1.35 + v * .17 - .013, 1.35 + v * .17 + .013, "timber", back=True)


# --------------------------------------------------------------------------------------------------------------- one city only
def bay_window(p):
    """Canted bay of one floor (San Francisco, London): w = the bay's width, h = the floor height."""
    a, h, d, c = p.w / 2, p.h, .85, .42
    P = [(-a, 0), (-a + c, d), (a - c, d), (a, 0)]
    for (x0, z0), (x1, z1) in zip(P, P[1:]):
        q = lambda s, y, o=0.0: (x0 + (x1 - x0) * s + (z1 - z0) * 0 - o * (z0 - z1) / math.hypot(x1 - x0, z1 - z0), y, z0 + (z1 - z0) * s + o * (x1 - x0) / math.hypot(x1 - x0, z1 - z0))
        m = .10 if abs(z1 - z0) < 1e-6 else .16
        y0, y1 = h * .24, h * .82
        for s0, s1, u0, u1, role in ((0, 1, 0, y0, "wall"), (0, 1, y1, h, "wall"), (0, m, y0, y1, "frame"), (1 - m, 1, y0, y1, "frame")):
            p.face([q(s0, u0), q(s1, u0), q(s1, u1), q(s0, u1)], role)
        p.face([q(m, y0, -.05), q(1 - m, y0, -.05), q(1 - m, y1, -.05), q(m, y1, -.05)], "pane")
        ym = (y0 + y1) / 2
        p.face([q(m, ym - .03, -.02), q(1 - m, ym - .03, -.02), q(1 - m, ym + .03, -.02), q(m, ym + .03, -.02)], "frame")
        for y, o, t in ((y0 - .08, .07, .08), (h - .16, .10, .16)):                    # sill and cornice bands
            p.face([q(0, y, o), q(1, y, o), q(1, y + t, o), q(0, y + t, o)], "frame")
            p.face([q(0, y + t, o), q(1, y + t, o), q(1, y + t, 0), q(0, y + t, 0)], "frame")
            p.face([q(0, y, 0), q(1, y, 0), q(1, y, o), q(0, y, o)], "frame")
    p.face([(x, h, z) for x, z in P], "metal")
    p.face([(x, 0, z) for x, z in P][::-1], "wall")


def dormer(p):
    """Zinc-clad mansard window: w, h = its window; the cheeks run back into the roof."""
    a, h, b = p.w / 2, p.h, 1.5
    z = -.12
    for s in (-1, 1):
        x0, x1 = sorted((s * a, s * (a + .13)))
        p.box(x0, x1, 0, h, z - .05, z + .06, "trim", r=.01)
        x = s * (a + .13)
        q = [(x, 0, z), (x, h + .1, z), (x, h + .1, -b), (x, 0, -b)]
        p.face(q if s > 0 else q[::-1], "zinc")
    p.face([(-a, 0, z - .04), (a, 0, z - .04), (a, h, z - .04), (-a, h, z - .04)], "pane")
    p.box(-.025, .025, 0, h, z - .04, z, "frame")
    p.box(-a, a, h * .68 - .02, h * .68 + .02, z - .04, z, "frame")
    p.box(-a - .02, a + .02, -.10, .0, z - .1, z + .12, "trim", r=.01)
    N = p.n(12, 5)                                                                       # segmental roof
    A = [(-(a + .2) + (2 * a + .4) * i / N, h + .02 + .26 * math.sin(math.pi * i / N)) for i in range(N + 1)]
    for (xa, ya), (xb, yb) in zip(A, A[1:]):
        p.face([(xa, ya + .06, z + .13), (xb, yb + .06, z + .13), (xb, yb + .06, -b), (xa, ya + .06, -b)], "zinc")
        p.face([(xa, h, z + .13), (xb, h, z + .13), (xb, yb + .06, z + .13), (xa, ya + .06, z + .13)], "trim")
    p.face([(-a - .2, h, z), (a + .2, h, z), (a + .2, h, z + .13), (-a - .2, h, z + .13)], "trim")


def hoist(p):
    """Hoisting beam of a canal house."""
    p.box(-.07, .07, 0, .20, 0, .95, "timber", r=.01)
    p.box(-.02, .02, -.13, 0, .80, .84, "iron", back=True)


def ac_unit(p):
    """Air-conditioner condenser on two brackets."""
    p.box(-.40, .40, 0, .58, .10, .40, "white", back=True, r=.02)
    N = p.n(28, 10)
    ring = [(-.10 + .22 * math.cos(math.tau * i / N), .29 + .22 * math.sin(math.tau * i / N), .405) for i in range(N)]
    p.face(ring, "metal")
    for s in (-1, 1):
        p.box(s * .3 - .02, s * .3 + .02, -.05, 0, 0, .42, "metal")


# ------------------------------------------------------------------------------- Unreal only: what stands in the wall's openings
def _window(p, casement, fixed=False):
    a, h, d, f, g = p.w / 2, p.h, -.20, .06, "frame"
    for q in ([(-a, 0, d), (-a, 0, 0), (-a, h, 0), (-a, h, d)], [(a, 0, 0), (a, 0, d), (a, h, d), (a, h, 0)], [(-a, h, 0), (a, h, 0), (a, h, d), (-a, h, d)], [(-a, 0, d), (a, 0, d), (a, 0, 0), (-a, 0, 0)]):
        p.face(q, "wall")
    p.box(-a, -a + f, 0, h, d - .05, d + .03, g, r=.008)
    p.box(a - f, a, 0, h, d - .05, d + .03, g, r=.008)
    p.box(-a + f, a - f, h - f, h, d - .05, d + .03, g, r=.008)
    p.box(-a + f, a - f, 0, f + .02, d - .05, d + .03, g, r=.008)
    if casement:
        p.box(-.045, .045, f, h - f, d - .05, d + .04, g, r=.01)
        for s in (-1, 1):
            u, v = sorted((s * .045, s * (a - f)))
            for y in (h * .28, h * .52, h * .76):
                p.box(u, v, y - .014, y + .014, d - .035, d + .005, g)
        p.box(-.008, .008, h * .42, h * .46, d + .04, d + .09, "metal")
    elif not fixed:
        p.box(-a + f, a - f, h * .5 - .03, h * .5 + .03, d - .03, d + .035, g, r=.008)
        p.box(-.014, .014, f, h - f, d - .035, d + .005, g)
    p.face([(-a + f, f, d - .03), (a - f, f, d - .03), (a - f, h - f, d - .03), (-a + f, h - f, d - .03)], "glass")


def window_casement(p): _window(p, True)
def window_sash(p): _window(p, False)
def window_fixed(p): _window(p, False, True)


def shop_glazing(p):
    """Glass, door and lining behind a shopfront; w = between the piers, h = height of the glass above y 0.5."""
    a, h, d = p.w / 2, p.h, -.35
    for q in ([(-a, 0, d), (-a, 0, 0), (-a, h, 0), (-a, h, d)], [(a, 0, 0), (a, 0, d), (a, h, d), (a, h, 0)], [(-a, h, 0), (a, h, 0), (a, h, d), (-a, h, d)], [(-a, 0, d), (a, 0, d), (a, 0, 0), (-a, 0, 0)]):
        p.face(q, "wall")
    n = max(2, round(p.w / 1.3))
    for i in range(n + 1):
        x = -a + p.w * i / n
        p.box(max(-a, x - .03), min(a, x + .03), 0, h, d - .05, d + .04, "shop", r=.008)
    for y in (0, h - .75, h - .06):
        p.box(-a, a, y, y + .06, d - .05, d + .035, "shop", r=.008)
    p.box(a - p.w / n + .9 * p.w / n - .06, a - p.w / n + .9 * p.w / n - .03, .9, 1.3, d + .04, d + .10, "metal", back=True, r=.01)
    p.face([(-a, 0, d - .02), (a, 0, d - .02), (a, h, d - .02), (-a, h, d - .02)], "clear")


def sign_word(p):
    """The shop's kind in raised letters on its board (Unreal; the browser paints it). Blender's own font has every script we need."""
    c = bpy.data.curves.new("word", "FONT")
    c.body, c.align_x, c.align_y, c.size, c.extrude, c.bevel_depth, c.resolution_u = p.text, "CENTER", "CENTER", .46, .008, .0015, 3
    o = bpy.data.objects.new("word", c)
    bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    m = o.to_mesh()
    k = min(1, (p.w - .3) / max(.01, max(v.co.x for v in m.vertices) - min(v.co.x for v in m.vertices)))
    for f in m.polygons:
        p.face([(m.vertices[i].co.x * k, p.h / 2 + m.vertices[i].co.y * k, SIGN_OUT + .066 + m.vertices[i].co.z) for i in f.vertices], "white")
    o.to_mesh_clear()
    bpy.data.objects.remove(o)


WEB = [surround_moulded, surround_hood, surround_lintel, surround_stucco, surround_slim, surround_timber, shutters_open, shutters_closed, balcony_iron, balcony_long, balcony_slab, balcony_glass,
       cornice_classical, cornice_simple, coping, belt, slab_edge, mullion, quoins, quoins_r, shop_timber, shop_modern, shop_pane, shop_sign, shop_shutter, house_door, house_door_wall, terrace, awning, bay_window, dormer, hoist, ac_unit]
UE = [window_casement, window_sash, window_fixed, shop_glazing, sign_word]
KIT = {f.__name__: f for f in WEB + UE}


def web():
    for f in WEB:
        made = []
        for w, h in ((2.0, 3.0), (3.0, 3.0), (2.0, 4.0)):
            p = Piece(w, h, False)
            f(p)
            p.bm.verts.ensure_lookup_table()
            made.append((p, [v.co.copy() for v in p.bm.verts]))
        a, b, c = [m[1] for m in made]
        assert len(a) == len(b) == len(c), f"{f.__name__}: the vertex count depends on the size"
        o = made[0][0].mesh(f.__name__)
        fit = o.data.attributes.new("_FIT", "FLOAT2", "POINT")
        for i, (p0, pw, ph) in enumerate(zip(a, b, c)):
            dw, dh = pw - p0, ph - p0
            assert abs(dw.y) + abs(dw.z) + abs(dh.x) + abs(dh.y) < 1e-4, f"{f.__name__}: only x may follow the width and only the height h"
            fit.data[i].vector = (dw.x, dh.z)
            o.data.vertices[i].co = (p0.x - 2 * dw.x, p0.y, p0.z - 3 * dh.z)               # the piece at w = h = 0
        # normals of the real piece, not of the collapsed one
        nor = [tuple(made[0][0].bm.faces[i].normal) for i in range(len(made[0][0].bm.faces))] if made[0][0].bm.faces.ensure_lookup_table() is None else []
        att = o.data.attributes.new("_NOR", "FLOAT_VECTOR", "POINT")
        for poly in o.data.polygons:
            for v in poly.vertices:
                n = nor[poly.index]
                att.data[v].vector = (n[0], n[2], -n[1])                                    # already in glTF axes
        print(f"[facades] {f.__name__}: {sum(len(q.vertices) - 2 for q in o.data.polygons)} triangles")
    export(os.path.join(ROOT, "web", "public", "assets", "cities", "facade_kit.glb"))


def export(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True, export_extras=False, export_materials="EXPORT", export_cameras=False, export_lights=False, export_attributes=True)
    print(f"[facades] {os.path.relpath(path, ROOT)} {os.path.getsize(path) // 1024} kB")


def material(city, role):
    c, r = DATA["cities"][city], DATA["roles"][role]
    name = f"MI_{city}_facade_{role}"
    m = bpy.data.materials.get(name)
    if m:
        return m
    kit = c["kit"]
    col = {"frame": c["frame"], "shutter": c["shutter_col"], "shop": kit["shop_cols"][0], "awning": (kit["awning_cols"] or [[.3, .04, .03]])[0]}.get(role) or r.get("col") or kit["trim_col"]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(x for x in m.node_tree.nodes if x.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*col, 1)
    b.inputs["Roughness"].default_value = r["rough"]
    b.inputs["Metallic"].default_value = r["metal"]
    b.inputs["Alpha"].default_value = r.get("alpha", 1)
    return m


def ue(city):
    """The sizes to build come from the exporter (tools/ue5/export_facades_for_ue.mjs writes facades/pieces.json first)."""
    folder = os.path.join(ROOT, "ue5", "Import", "Cities", city, "facades")
    for name, d in sorted(json.load(open(os.path.join(folder, "pieces.json"), encoding="utf-8"))["pieces"].items()):
        made = os.path.join(folder, name + ".glb")
        if os.path.exists(made) and os.path.getmtime(made) > max(os.path.getmtime(q) for q in (os.path.abspath(__file__), DATA_FILE, os.path.join(ROOT, "data", "cities", "shops.json"))):
            continue                                                                       # built before from the same recipe
        bpy.ops.wm.read_factory_settings(use_empty=True)
        p = Piece(d["w"], d["h"], True)
        p.text = d.get("text", "")
        KIT[d["model"]](p)
        o = p.mesh(name)
        for i, m in enumerate(o.data.materials):
            o.data.materials[i] = material(city, m.name)
        print(f"[facades] {city} {name}: {sum(len(q.vertices) - 2 for q in o.data.polygons)} triangles")
        export(os.path.join(folder, name + ".glb"))


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["web"]
    if args[0] == "web":
        bpy.ops.wm.read_factory_settings(use_empty=True)
        web()
    else:
        for c in args[1:]:
            ue(c)
