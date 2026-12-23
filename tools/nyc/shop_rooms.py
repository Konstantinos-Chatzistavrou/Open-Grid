#!/usr/bin/env python3
"""Furnished rooms: what is behind a shop window, a flat's window or a broken wall. Own models at real furniture sizes.

    blender -b --factory-startup -P tools/nyc/shop_rooms.py -- render [kind ...]   # assets_source/masters/shop_rooms/<kind>.png (Cycles)
    blender -b --factory-startup -P tools/nyc/shop_rooms.py -- web                 # web/public/assets/cities/rooms.bin (light, all rooms; broken walls, breach.ts)
    blender -b --factory-startup -P tools/nyc/shop_rooms.py -- ue                  # ue5/Import/Cities/_shared/rooms/<kind>.glb (full detail)
    python3 tools/nyc/room_atlas.py                                                # the pictures -> web/public/assets/cities/room_atlas.webp

The pictures are taken through the window, so that facadeKit.ts can map them back onto the room's walls, floor and ceiling (interior mapping).
Room: x -2.6 .. 2.6, y 0 .. 3.0 up, z 0 (window) .. -5.6 (back wall), metres. Kinds: shops.py KINDS + HOMES.
A material is ROLE#rrggbb; roles: shops.json "roles".  No brands, no lettering.  Licence of the models: CC BY-NC 4.0 (see LICENSE-ASSETS).
"""
import json
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ROLES = json.load(open(os.path.join(ROOT, "data", "cities", "shops.json"), encoding="utf-8"))["roles"]
W, H, D = 2.6, 3.0, 5.6
TAU = math.tau
OAK, WALNUT, WHITE, CREAM, BLACK, STEEL, BRASS, GREEN = "9a6b3f", "4a2c19", "e8e6e0", "d9cdb4", "1c1c1e", "b9bcc0", "b48a3c", "2f4a35"


class Room:
    def __init__(self, hi, seed):
        self.hi, self.bm, self.mats, self.M, self.r = hi, bmesh.new(), [], Matrix.Identity(4), random.Random(seed)
        self.lights, self.parts, self.fixed = [], [], False         # parts: first face of every primitive, fixed: it belongs to the shell

    def n(self, hi, lo):
        return hi if self.hi else lo

    def at(self, x, z, rot=0.0, y=0.0):
        """Place the next furniture: x, z on the floor, rot in degrees (0 = its front looks at the window)."""
        self.M = Matrix.Translation((x, -z, y)) @ Matrix.Rotation(math.radians(rot), 4, "Z")
        return self

    def part(self):
        self.parts.append((len(self.bm.faces), self.fixed))

    def face(self, pts, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        f = self.bm.faces.new([self.bm.verts.new(self.M @ Vector((x, -z, y))) for x, y, z in pts])
        f.material_index = self.mats.index(mat)

    def box(self, x0, x1, y0, y1, z0, z1, mat):
        self.part()
        a, b, c, d, e, f, g, h = (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1), (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)
        for q in ((a, b, c, d), (f, e, h, g), (e, a, d, h), (b, f, g, c), (d, c, g, h), (e, f, b, a)):
            self.face(q, mat)

    def lathe(self, prof, mat, x=0, y=0, z=0, seg=None):
        self.part()
        seg = max(seg or 0, 5) if seg and self.hi else seg or self.n(28, 10)
        R = [[(x + r * math.cos(TAU * i / seg), y + h, z - r * math.sin(TAU * i / seg)) for i in range(seg)] for r, h in prof]
        for p, q in zip(R, R[1:]):
            for i in range(seg):
                j = (i + 1) % seg
                self.face([p[i], p[j], q[j], q[i]], mat)
        if prof[-1][0] > .002:
            self.face(R[-1], mat)
        if prof[0][0] > .002 and self.hi:
            self.face(R[0][::-1], mat)

    def cyl(self, r, y0, y1, mat, x=0, z=0, seg=None):
        self.lathe([(r, y0), (r, y1)], mat, x, 0, z, seg)

    def rod(self, a, b, r, mat, seg=None):
        a, b = Vector(a), Vector(b)
        self.part()
        d = (b - a).normalized()
        u = d.orthogonal().normalized()
        v = d.cross(u)
        seg = seg or self.n(10, 4)
        A, B = [[p + (u * math.cos(TAU * i / seg) + v * math.sin(TAU * i / seg)) * r for i in range(seg)] for p in (a, b)]
        for i in range(seg):
            j = (i + 1) % seg
            self.face([A[i], A[j], B[j], B[i]], mat)

    # -------------------------------------------------------------------------------------------------------------- the shell
    def shell(self, floor, wall, ceil="plaster#e9e6df", dado=None, back=None):
        self.at(0, 0)
        self.look = [floor, wall, back or wall, ceil]
        self.fixed = True
        self.part()
        self.face([(-W, 0, 0), (W, 0, 0), (W, 0, -D), (-W, 0, -D)], floor)
        self.face([(-W, H, -D), (W, H, -D), (W, H, 0), (-W, H, 0)], ceil)
        self.face([(-W, 0, -D), (W, 0, -D), (W, H, -D), (-W, H, -D)], back or wall)
        self.face([(-W, 0, 0), (-W, 0, -D), (-W, H, -D), (-W, H, 0)], wall)
        self.face([(W, 0, -D), (W, 0, 0), (W, H, 0), (W, H, -D)], wall)
        self.fixed = False

    def trim(self, mat="plaster#f0eee8", dado=None):
        self.at(0, 0)
        self.look += [mat, dado]
        self.fixed = True
        for y0, y1, o in ((0, .11, .018), (H - .09, H, .05)):
            self.box(-W, W, y0, y1, -D, -D + o, mat)
            self.box(-W, -W + o, y0, y1, -D, 0, mat)
            self.box(W - o, W, y0, y1, -D, 0, mat)
        if dado:
            self.box(-W, W, .11, 1.0, -D, -D + .02, dado)
            self.box(-W, -W + .02, .11, 1.0, -D, 0, dado)
            self.box(W - .02, W, .11, 1.0, -D, 0, dado)
        self.fixed = False

    # ------------------------------------------------------------------------------------------------------------- furniture
    def table(self, x, z, r=.33, h=.74, top="marble#e9e6e0", leg="metal#1c1c1e", sq=False, w=.7, d=.7):
        self.at(x, z)
        if sq:
            self.box(-w / 2, w / 2, h - .035, h, -d / 2, d / 2, top)
            for sx in (-1, 1):
                for sz in (-1, 1):
                    self.box(sx * (w / 2 - .06) - .02, sx * (w / 2 - .06) + .02, 0, h - .035, sz * (d / 2 - .06) - .02, sz * (d / 2 - .06) + .02, leg)
        else:
            self.lathe([(r - .01, h - .03), (r, h - .022), (r, h - .006), (r - .008, h)], top)
            self.cyl(.028, .04, h - .03, leg)
            self.lathe([(.20, 0), (.20, .015), (.05, .045), (.03, .06)], leg)

    def cup(self, x, z, y=.74):
        self.at(x, z, y=y)
        self.lathe([(.07, 0), (.075, .008)], "gloss#f4f3ef")
        self.lathe([(.022, .008), (.035, .03), (.038, .062)], "gloss#f4f3ef")

    def chair(self, x, z, rot, wood="wood#" + WALNUT, seat=None, h=.46):
        self.at(x, z, rot)
        s = .20
        for sx in (-1, 1):
            self.rod((sx * s, h, .18), (sx * (s + .02), 0, .21), .014, wood)
            self.rod((sx * (s - .02), h + .40, -.22), (sx * (s + .01), 0, -.21), .014, wood)
        self.box(-s - .02, s + .02, h - .02, h + .02, -.20, .20, seat or wood)
        self.box(-s + .01, s - .01, h + .30, h + .42, -.225, -.205, wood)
        if self.hi:
            for y in (.12, .21):
                self.rod((-s + .01, h + y, -.212), (s - .01, h + y, -.212), .008, wood)
            for sx in (-1, 1):
                self.rod((sx * s, .2, .195), (sx * s, .2, -.21), .008, wood)

    def stool(self, x, z, h=.75, seat="leather#5a2f1c"):
        self.at(x, z)
        self.lathe([(.16, h - .05), (.175, h - .03), (.17, h), (.12, h + .012)], seat)
        self.cyl(.02, .02, h - .05, "metal#" + STEEL)
        self.lathe([(.20, 0), (.20, .012), (.03, .03)], "metal#" + STEEL)

    def pendant(self, x, z, y=2.05, shade="metal#1c1c1e", r=.17, w=60):
        self.at(x, z)
        self.rod((0, y + .16, 0), (0, H, 0), .004, "metal#1c1c1e", 4)
        self.lathe([(r, y), (r * .92, y + .06), (r * .45, y + .13), (.03, y + .17)], shade)
        self.lathe([(.001, y - .02), (.045, y + .01), (.05, y + .05), (.02, y + .09)], "glow#ffd9a0", seg=self.n(16, 6))
        self.lights.append((x, y - .08, z, w))

    def spots(self, w=45, col="glow#fff1dc"):
        for x in (-1.3, 1.3):
            self.at(x, 0)
            self.box(-.015, .015, H - .04, H - .02, -D + .5, -.4, "metal#1c1c1e")
            for i in range(4):
                z = -.8 - i * 1.3
                self.rod((0, H - .04, z), (0, H - .17, z + .03), .035, "metal#1c1c1e", self.n(14, 6))
                self.box(-.026, .026, H - .185, H - .172, z + .01, z + .06, col)
                self.lights.append((x, H - .25, z, w))

    def panels(self, w=90):
        for x in (-1.2, 1.2):
            for z in (-1.3, -3.2, -4.8):
                self.at(x, z)
                self.box(-.3, .3, H - .02, H - .004, -.3, .3, "glow#f6f8ff")
                self.lights.append((x, H - .1, z, w))

    def counter(self, x0, x1, z0, z1, h=1.05, front="wood#" + WALNUT, top="marble#efece6", kick="metal#1c1c1e"):
        self.at(0, 0)
        self.box(x0 + .04, x1 - .04, 0, .10, z0 + .05, z1 - .05, kick)
        self.box(x0, x1, .10, h - .04, z0, z1, front)
        self.box(x0 - .03, x1 + .03, h - .04, h, z0 - .03, z1 + .05, top)
        if self.hi:
            k = max(2, round((x1 - x0) / .45))
            for i in range(k):
                a = x0 + (x1 - x0) * i / k
                self.box(a + .05, a + (x1 - x0) / k - .05, .18, h - .12, z1, z1 + .015, front)

    def vitrine(self, x0, x1, z0, z1, fill, h=1.3):
        """Glazed counter with lit shelves."""
        self.at(0, 0)
        self.box(x0, x1, 0, .55, z0, z1, "gloss#e9e7e2")
        self.box(x0, x1, h - .03, h, z0, z1 - .1, "metal#" + STEEL)
        self.box(x0, x1, .55, h, z0, z0 + .03, "gloss#f3f2ee")
        for x in (x0, x1 - .02):
            self.box(x, x + .02, .55, h, z0, z1, "metal#" + STEEL)
        self.box(x0 + .02, x1 - .02, h - .05, h - .03, z1 - .16, z1 - .12, "glow#ffe9c4")
        for y in (.58, .92):
            self.box(x0 + .02, x1 - .02, y - .02, y, z0 + .03, z1 - .03 - (y - .58) * .4, "gloss#f6f5f2")
            n = int((x1 - x0 - .1) / .16)
            for i in range(n):
                for zz in ((z0 + .16, z1 - .16) if y < .9 else (z0 + .2,)):
                    fill(self, x0 + .1 + i * .16, y, zz)
        self.lights.append(((x0 + x1) / 2, h - .1, z1 - .2, 8))

    def shelves(self, wall, a, b, y0=.15, y1=2.3, rows=5, depth=.32, fill=None, frame="wood#" + OAK, step=.1, lit=False):
        """Shelving on a wall: 'back' (a..b = x), 'left' or 'right' (a..b = z)."""
        L = b - a
        turn = Matrix(((0, -1, 0, 0), (1, 0, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1)))           # +90 degrees about the vertical
        base = self.M = {"back": Matrix.Translation((a, D, 0)), "left": Matrix.Translation((-W, -b, 0)) @ turn,
                         "right": Matrix.Translation((W, -a, 0)) @ turn.inverted()}[wall]
        self.box(0, L, y0 - .15, y1, 0, .02, frame)
        n = max(1, round(L / 1.0))
        for i in range(n + 1):
            x = L * i / n
            self.box(max(0, x - .015), min(L, x + .015), y0 - .15, y1, 0, depth, frame)
        for r in range(rows + 1):
            y = y0 + (y1 - y0) * r / rows
            self.box(0, L, y - .025, y, 0, depth, frame)
            if lit and r:
                self.box(.03, L - .03, y - .035, y - .027, depth - .04, depth - .02, "glow#fff0d0")
            if fill and r < rows:
                gap, x = (y1 - y0) / rows - .06, .05
                while x < L - .05:
                    self.M = base
                    x += fill(self, x, y, depth, gap, L) or step
        self.M = base

    def picture(self, wall, u, y, w, h, cols, frame="wood#1c1c1e"):
        self.at(0, 0)
        o = .025
        put = (lambda x0, x1, y0, y1, d0, d1, m: self.box(x0, x1, y0, y1, -D + d0, -D + d1, m)) if wall == "back" else (lambda x0, x1, y0, y1, d0, d1, m: self.box(*sorted(((W - d0) * (1 if wall == "right" else -1), (W - d1) * (1 if wall == "right" else -1))), y0, y1, x0, x1, m))
        put(u - w / 2, u + w / 2, y - h / 2, y + h / 2, 0, o, frame)
        put(u - w / 2 + .03, u + w / 2 - .03, y - h / 2 + .03, y + h / 2 - .03, o, o + .004, "gloss#" + cols[0])
        for i, c in enumerate(cols[1:]):
            a, b = self.r.uniform(-.35, .1) * w, self.r.uniform(.12, .38) * w
            p, q = self.r.uniform(-.38, 0) * h, self.r.uniform(.05, .38) * h
            put(u + a, u + b, y + p, y + q, o + .004 + i * .001, o + .006 + i * .001, "gloss#" + c)

    def plant(self, x, z, h=1.5, pot="gloss#c9c4b8"):
        self.at(x, z)
        self.lathe([(.13, 0), (.18, .30), (.17, .32), (.15, .28)], pot)
        for i in range(self.n(46, 16)):
            a, l, t = self.r.uniform(0, TAU), self.r.uniform(.22, .45), self.r.uniform(.35, h)
            b = (math.cos(a), math.sin(a))
            p, q = Vector((b[0] * .03, t, b[1] * .03)), Vector((b[0] * l, t + self.r.uniform(-.05, .3), b[1] * l))
            s = Vector((-b[1], 0, b[0])) * self.r.uniform(.03, .07)
            m = (p + q) / 2 + Vector((0, .05, 0))
            c = self.r.choice(("2f5a2a", "3f7034", "24481f"))
            self.face([p, m - s, q, m + s], "leaf#" + c)
            self.face([m + s, q, m - s, p], "leaf#" + c)
        self.rod((0, .28, 0), (0, h * .8, 0), .015, "wood#5a4028", 5)

    def sofa(self, x, z, rot, w=1.9, c="fabric#6f7a80"):
        self.at(x, z, rot)
        self.box(-w / 2, w / 2, .10, .30, -.42, .42, c)
        self.box(-w / 2, w / 2, .30, .82, -.45, -.24, c)
        for s in (-1, 1):
            self.box(*sorted((s * w / 2, s * (w / 2 - .18))), .10, .60, -.44, .42, c)
            self.box(*sorted((s * .01, s * (w / 2 - .19))), .30, .45, -.24, .43, c)
            self.box(*sorted((s * .03, s * (w / 2 - .21))), .46, .84, -.26, -.12, c)
        for s in (-1, 1):
            self.box(s * (w / 2 - .1) - .02, s * (w / 2 - .1) + .02, 0, .10, .3, .34, "wood#" + WALNUT)

    def desk(self, x, z, rot, w=1.4, top="wood#" + OAK):
        self.at(x, z, rot)
        self.box(-w / 2, w / 2, .71, .74, -.35, .35, top)
        for s in (-1, 1):
            self.box(s * (w / 2 - .04) - .02, s * (w / 2 - .04) + .02, 0, .71, -.33, .33, "metal#2a2b2e")
        self.box(-.28, .28, .88, 1.22, -.2, -.18, "gloss#141518")
        self.box(-.265, .265, .895, 1.205, -.18, -.178, "screen#9fc0e0")
        self.box(-.03, .03, .74, .9, -.22, -.2, "metal#2a2b2e")
        self.box(-.12, .12, .74, .75, -.27, -.13, "metal#2a2b2e")
        self.box(-.2, .2, .742, .757, .02, .15, "gloss#dddddb")

    def swivel(self, x, z, rot, c="fabric#26282c"):
        self.at(x, z, rot)
        self.lathe([(.05, .10), (.03, .14), (.03, .42)], "metal#3a3b3e")
        for i in range(5):
            a = TAU * i / 5
            self.rod((0, .09, 0), (.28 * math.cos(a), .05, .28 * math.sin(a)), .018, "metal#3a3b3e", 5)
        self.box(-.24, .24, .42, .50, -.23, .23, c)
        self.box(-.21, .21, .58, 1.08, -.27, -.21, c)

    def mannequin(self, x, z, coat, y=0.0, legs="fabric#23252b"):
        self.at(x, z, self.r.uniform(-25, 25), y)
        self.lathe([(.17, 0), (.17, .012)], "metal#" + STEEL)
        for s in (-1, 1):
            self.lathe([(.045, .03), (.05, .3), (.065, .5), (.085, .84)], legs, x=s * .085, seg=self.n(14, 6))
        self.lathe([(.17, .74), (.165, .84), (.125, 1.05), (.165, 1.28), (.15, 1.40), (.06, 1.47)], coat, seg=self.n(24, 8))
        self.lathe([(.045, 1.46), (.045, 1.53), (.075, 1.60), (.085, 1.68), (.06, 1.77), (.001, 1.80)], "plaster#e6ded2", seg=self.n(18, 7))
        for s in (-1, 1):
            self.rod((s * .16, 1.36, 0), (s * .24, 1.05, .02), .045, coat, self.n(12, 5))
            self.rod((s * .24, 1.05, .02), (s * .22, .80, .10), .036, coat, self.n(12, 5))

    def rail(self, x, z, w, cols, rot=0, h=1.45):
        self.at(x, z, rot)
        for s in (-1, 1):
            self.rod((s * w / 2, 0, 0), (s * w / 2, h, 0), .013, "metal#2b2b2d")
            self.rod((s * w / 2, .015, -.22), (s * w / 2, .015, .22), .013, "metal#2b2b2d")
        self.rod((-w / 2, h, 0), (w / 2, h, 0), .013, "metal#2b2b2d")
        u = -w / 2 + .06
        while u < w / 2 - .05:
            l, c, t = self.r.uniform(.62, .98), self.r.choice(cols), self.r.uniform(.022, .045)
            self.box(u, u + t, h - .10 - l, h - .10, -.21, .21, "fabric#" + c)
            self.rod((u + t / 2, h - .10, 0), (u + t / 2, h, 0), .004, "metal#" + STEEL, 4)
            u += t + .014

    def bed(self, x, z, rot, c="fabric#dfe3e6"):
        self.at(x, z, rot)
        self.box(-.85, .85, .12, .32, -1.02, 1.02, "wood#" + OAK)
        self.box(-.82, .82, .32, .52, -1.0, 1.0, "fabric#f2f0ec")
        self.box(-.86, .86, .50, .58, -.42, 1.03, c)
        self.box(-.86, .86, .3, .5, 1.0, 1.03, c)
        for s in (-1, 1):
            self.box(s * .42 - .33, s * .42 + .33, .52, .66, -.96, -.55, "fabric#fbfaf7")
        self.box(-.9, .9, .12, 1.15, -1.09, -1.02, "fabric#8a8074")

    def curtains(self, c="fabric#d8cfbf", open_=.62):
        self.at(0, 0)
        self.fixed = True
        self.part()
        for s in (-1, 1):
            N, a = self.n(40, 14), 0
            P = [(s * (W - (W * open_) * i / N * .55), -.14 - .05 * math.sin(i * 1.9)) for i in range(N + 1)]
            for (xa, za), (xb, zb) in zip(P, P[1:]):
                q = [(xa, .03, za), (xb, .03, zb), (xb, H - .12, zb), (xa, H - .12, za)]
                self.face(q, c)
                if not RENDER:
                    self.face(q[::-1], c)
        self.rod((-W, H - .1, -.14), (W, H - .1, -.14), .014, "metal#" + BRASS)
        self.fixed = False

    def rug(self, x, z, w, d, c="6b3a34", c2="b79a6a"):
        self.at(x, z)
        self.box(-w / 2, w / 2, 0, .012, -d / 2, d / 2, "fabric#" + c)
        self.box(-w / 2 + .12, w / 2 - .12, .012, .014, -d / 2 + .12, d / 2 - .12, "fabric#" + c2)
        self.box(-w / 2 + .2, w / 2 - .2, .014, .016, -d / 2 + .2, d / 2 - .2, "fabric#" + c)

    def mesh(self, name):
        uv = self.bm.loops.layers.uv.new("UVMap")
        self.bm.normal_update()
        for f in self.bm.faces:
            a = max(range(3), key=lambda i: abs(f.normal[i]))
            i, j = [(1, 2), (0, 2), (0, 1)][a]
            for l in f.loops:
                l[uv].uv = (l.vert.co[i], l.vert.co[j])
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        for m in self.mats:
            me.materials.append(material(m))
        o = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(o)
        return o


# ------------------------------------------------------------------------------------------------------------ goods on shelves
def bottles(k, x, y, d, gap, L):
    c, r, h = k.r.choice(("1f3a24", "3d1a12", "7a5a1c", "c9d2d4", "274a5c", "6b1f1f")), .036, min(gap, k.r.uniform(.24, .31))
    for z in ((d - .08, d - .18) if k.hi else (d - .08,)):
        k.lathe([(r, 0), (r, h * .62), (.013, h * .78), (.013, h)], "glass#" + c, x, y, z, k.n(14, 6))
        if k.hi:
            k.lathe([(r + .001, h * .18), (r + .001, h * .48)], "gloss#" + k.r.choice(("e8dcc0", "d8b35a", "f1f0ec", "a83228")), x, y, z, 14)
    return .088


def pack_box(k, x, w, y, h, z0, z1, cols, side=1):
    """A package with its label: a pale band and a coloured patch on the side the buyer sees."""
    c, front = k.r.choice(cols), z1 if side > 0 else z0
    k.box(x, x + w, y, y + h, z0, z1, "gloss#" + c)
    for a, b, p, q, col, o in ((.08, .92, .30, .72, k.r.choice(("efece2", "f6f4ee", "e6dcc4")), .002), (.2, .8, .40, .62, k.r.choice(cols), .004)):
        f = front + o * side
        pts = [(x + w * a, y + h * p, f), (x + w * b, y + h * p, f), (x + w * b, y + h * q, f), (x + w * a, y + h * q, f)]
        k.part()
        k.face(pts if side > 0 else pts[::-1], "gloss#" + col)


def boxes(cols, wide=(.07, .20)):
    def f(k, x, y, d, gap, L):
        w, h = min(k.r.uniform(*wide), L - x - .02), min(gap, k.r.uniform(.12, .30))
        if w < .03:
            return .1
        pack_box(k, x, w, y, h, d - .22, d - .03, cols)
        return w + .012
    return f


def books(k, x, y, d, gap, L):
    w, h = k.r.uniform(.018, .045) * k.n(1, 2.6), min(gap, k.r.uniform(.19, .29))
    k.box(x, x + w, y, y + h, d - .2, d - k.r.uniform(.03, .06), "gloss#" + k.r.choice(("6b1f1f", "1f3557", "d9cfb8", "2c4a34", "b8862f", "1c1c1e", "8c3b2a", "e6e2d8", "49647a", "a89a7c")))
    return w + .002 + (k.r.random() < .04) * .12


def folded(k, x, y, d, gap, L):
    c, n = k.r.choice(("1f2a44", "e9e6df", "6f1f24", "8c8f92", "c9b28f", "2f4a35", "1c1c1e", "a7b8c6")), k.r.randint(3, 6)
    for i in range(n):
        if (i + 1) * .038 < gap:
            k.box(x, x + .27, y + i * .038, y + i * .038 + .034, d - .30, d - .02, "fabric#" + c)
    return .33


def shoes(k, x, y, d, gap, L):
    c = k.r.choice(("1c1c1e", "6b4226", "e9e6df", "7a1f24", "c0a080"))
    for i in (0, .105):
        k.box(x + i, x + i + .085, y, y + .025, d - .29, d - .02, "leather#1c1c1e")
        k.box(x + i + .006, x + i + .079, y + .025, y + .07, d - .15, d - .025, "leather#" + c)
        k.box(x + i + .006, x + i + .079, y + .025, y + .12, d - .285, d - .15, "leather#" + c)
    return .27


def bread(k, x, y, d, gap, L):
    c = k.r.choice(("b87a3c", "a5662c", "c98f4e"))
    if k.r.random() < .5:
        for i in range(3):
            k.lathe([(.001, 0), (.035, .03), (.04, .20), (.035, min(gap, .5)), (.001, min(gap, .54))], "crust#" + c, x + i * .085, y, d - .12, k.n(12, 6))
        return .27
    k.lathe([(.08, 0), (.12, .035), (.10, .09), (.03, .12)], "crust#" + c, x + .12, y, d - .16, k.n(20, 7))
    return .27


def cake(k, x, y, z):
    k.at(0, 0)
    t = k.r.random()
    if t < .4:
        k.lathe([(.05, .001), (.055, .02), (.05, .035)], "crust#b87a3c", x, y, z, k.n(16, 6))
        k.lathe([(.042, .035), (.03, .05), (.001, .055)], "gloss#" + k.r.choice(("a3202c", "f0e2c4", "3a1c10")), x, y, z, k.n(16, 6))
    elif t < .7:
        k.box(x - .055, x + .055, y, y + .05, z - .035, z + .035, "gloss#" + k.r.choice(("3a1c10", "f3e6cf", "d9a0a4")))
        k.box(x - .055, x + .055, y + .05, y + .058, z - .035, z + .035, "gloss#" + k.r.choice(("5a2a16", "ffffff", "c4303a")))
    else:
        k.lathe([(.03, 0), (.055, .02), (.05, .045), (.02, .06)], "crust#c98f4e", x, y, z, k.n(12, 6))


def jars(k, x, y, d, gap, L):
    c = k.r.choice(("7fa8a0", "e9e0cc", "b06a7c", "2c3a4a", "d8b35a"))
    k.lathe([(.032, 0), (.034, .10), (.028, .115), (.028, .14)], "gloss#" + c, x, y, d - .07, k.n(16, 6))
    return .085


FOOD = ("a8443a", "c99a3e", "3f6a94", "5c8557", "e9e5d9", "b8703c", "6a5680", "2f4260", "8a8f94", "d8cfb8", "7a3a34")
GROCERY = boxes(FOOD, (.06, .15))
MEDS = boxes(("f4f5f4", "dfe9ee", "a8d0c8", "2f8f6a", "e8eef4", "6fa8c8", "f0d8d8"))
GEAR = boxes(("1c1c1e", "e9e9ea", "2a2b2e", "c9ccd0", "3a5f8c"))
PARIS_GREY = "e9e6e0"


# ---------------------------------------------------------------------------------------------------------------- the rooms
def cafe(k):
    k.shell("tile#8c8478", "plaster#efe6d2", back="brick#94614c")
    k.trim(dado="wood#3a2417")
    k.counter(-.2, 2.3, -4.2, -3.55)
    k.at(1.5, -3.9, y=1.05)
    k.box(-.38, .38, 0, .42, -.22, .22, "metal#" + STEEL)
    k.box(-.36, .36, .42, .46, -.2, .2, "metal#" + BLACK)
    for x in (-.2, .1):
        k.rod((x, .16, .22), (x, .14, .36), .016, "wood#1c1c1e")
    k.shelves("back", -.2, 2.4, 1.15, 2.55, 3, .24, bottles, "wood#3a2417", lit=True)
    k.picture("back", -1.5, 1.75, .9, 1.2, ("20201f", "e9dfc8", "8c3b2a"))
    for x, z in ((-1.7, -1.0), (.3, -.95), (-1.7, -2.5), (1.8, -1.6), (-1.6, -4.2)):
        k.table(x, z)
        k.cup(x + .1, z + .05)
        k.chair(x - .52, z, -90 + 180)
        k.chair(x + .52, z, -90)
    for x, z in ((-1.7, -1.0), (.3, -1.0), (1.8, -1.6), (-1.7, -2.5), (.6, -3.6), (1.7, -3.6)):
        k.pendant(x, z)
    k.plant(-2.25, -5.1)


def restaurant(k):
    k.shell("wood#6b4528", "plaster#7c2f2a", back="plaster#6a2724")
    k.trim("wood#2a1a10", dado="wood#3a2417")
    for i, z in enumerate((-1.0, -2.7, -4.4)):
        for x in (-1.45, 1.45):
            k.table(x, z, sq=True, w=.8, d=.8, top="fabric#f7f5f0", leg="wood#2a1a10")
            k.at(x, z)
            k.box(-.46, .46, .5, .738, -.46, .46, "fabric#f7f5f0")
            for s in (-1, 1):
                k.at(x + s * .22, z, y=.742)
                k.lathe([(.11, 0), (.12, .012)], "gloss#fbfbf9")
                k.at(x + s * .1, z - .2, y=.742)
                k.lathe([(.03, 0), (.006, .01), (.006, .09), (.035, .13), (.03, .2)], "glass#e6eef0", seg=k.n(16, 6))
                k.chair(x + s * .68, z, -90 * s, seat="leather#5a1c1a")
            k.at(x, z, y=.742)
            k.lathe([(.025, 0), (.025, .07)], "glow#ffb866")
            k.pendant(x, z, 1.85, "metal#" + BRASS, .2, 45)
    k.shelves("back", -1.1, 1.1, 1.0, 2.5, 4, .25, bottles, "wood#2a1a10", lit=True)
    for z in (-1.9, -3.6):
        k.picture("left", z, 1.75, .7, .9, ("d9cdb4", "33485a", "8a6a3a"), "metal#" + BRASS)
        k.picture("right", z, 1.75, .7, .9, ("2c3a34", "c9b28f", "7a2a24"), "metal#" + BRASS)


def bar(k):
    k.shell("wood#3a2417", "plaster#24332c", "plaster#2a2622")
    k.trim("wood#1f130b", dado="wood#2a1a10")
    k.counter(-2.2, 1.5, -4.3, -3.65, 1.12, "wood#2f1c10", "wood#5a3820")
    k.shelves("back", -2.3, 1.7, 1.05, 2.65, 4, .26, bottles, "wood#1f130b", lit=True)
    k.at(0, 0)
    k.rod((-2.2, .22, -3.55), (1.5, .22, -3.55), .022, "metal#" + BRASS)
    for i in range(5):
        k.stool(-1.9 + i * .75, -3.25)
    for i in range(3):
        k.at(-1.2 + i * .28, -4.0, y=1.12)
        k.rod((0, 0, 0), (0, .3, 0), .02, "metal#" + BRASS)
        k.rod((0, .28, 0), (0, .36, .08), .014, "wood#1c1c1e")
    for x, z in ((-1.7, -1.2), (.2, -1.3), (1.9, -2.0)):
        k.table(x, z, .3, 1.05, "wood#4a2c19")
        k.stool(x - .45, z)
        k.stool(x + .45, z)
        k.at(x, z, y=1.05)
        k.lathe([(.032, 0), (.04, .14)], "glass#d8962c", seg=k.n(16, 6))
    for x in (-1.7, -.6, .5, 1.6):
        k.pendant(x, -3.8, 1.9, "gloss#24402f", .16, 35)
    k.pendant(-1.7, -1.2, 2.0, "gloss#24402f", .16, 35)
    k.pendant(.2, -1.3, 2.0, "gloss#24402f", .16, 35)
    k.picture("right", -3.2, 1.8, 1.1, .7, ("16202c", "d8b35a", "e9e6df"))


def fastfood(k):
    k.shell("tile#b9b6b0", "gloss#f2f0ec", back="tile#e8e6e2")
    k.counter(-2.6, 2.6, -4.1, -3.5, 1.05, "gloss#c4302a", "metal#" + STEEL)
    k.at(0, 0)
    for i in range(4):
        x = -1.95 + i * 1.3
        k.box(x - .6, x + .6, 2.1, 2.75, -3.9, -3.86, "screen#" + ("f0c060", "e8803a", "f0d8a0", "d85a30")[i])
        k.box(x - .5, x - .05, 2.2, 2.5, -3.86, -3.857, "screen#fff4d8")
    for x in (-1.2, 1.0):
        k.at(x, -3.75, y=1.05)
        k.box(-.16, .16, .1, .34, -.02, .0, "gloss#1c1c1e")
        k.box(-.05, .05, 0, .1, -.02, .02, "metal#" + STEEL)
    k.at(0, 0)
    k.box(-2.3, 2.3, 0, .9, -5.5, -4.9, "metal#" + STEEL)
    k.box(-1.6, 1.6, 1.9, 2.4, -5.6, -4.9, "metal#" + STEEL)
    for x in (-1.6, 0, 1.6):
        for z in (-1.0, -2.3):
            k.table(x, z, sq=True, w=.65, d=.65, top="gloss#f4f1ea", leg="metal#2a2b2e")
            k.chair(x, z - .5, 0, "gloss#e0a020")
            k.chair(x, z + .5, 180, "gloss#c4302a")
    k.panels(100)


def bakery(k):
    k.shell("tile#c9c0ae", "plaster#f3ead6", back="tile#efe9dc")
    k.trim("wood#" + OAK)
    k.vitrine(-2.3, 1.3, -3.6, -2.8, cake)
    k.shelves("back", -2.4, 2.4, .9, 2.3, 3, .34, bread, "wood#" + OAK, lit=True)
    k.shelves("right", -2.6, -.4, .2, 2.0, 3, .35, bread, "wood#" + OAK, lit=True)
    k.at(1.7, -3.3)
    k.box(-.35, .5, 0, 1.0, -.3, .4, "wood#" + OAK)
    k.box(-.15, .15, 1.0, 1.28, -.1, .08, "gloss#26282c")
    for x in (-1.8, -.6, .6, 1.8):
        k.pendant(x, -3.1, 2.1, "metal#" + BRASS, .15, 55)
    for i in range(3):
        k.at(-1.9 + i * .9, -.5)
        k.box(-.35, .35, 0, .7, -.25, .25, "wood#" + OAK)
        for q in range(4):
            k.lathe([(.07, 0), (.10, .03), (.085, .08), (.02, .105)], "crust#b87a3c", -.2 + (q % 2) * .32, .7, -.1 + (q // 2) * .2, k.n(18, 7))


def grocery(k):
    k.shell("tile#d5d3cd", "gloss#f3f3f0")
    k.shelves("back", -2.5, 2.5, .15, 2.1, 5, .4, GROCERY, "metal#e6e6e3")
    k.shelves("left", -4.9, -.6, .15, 2.0, 5, .38, GROCERY, "metal#e6e6e3")
    k.at(0, 0)
    k.box(1.95, 2.58, 0, 2.1, -4.9, -2.1, "gloss#e9e9e7")
    for i in range(4):
        z = -4.85 + i * .69
        k.box(1.93, 1.95, .18, 2.0, z + .02, z + .64, "glass#cfe0e6")
        for y in (.3, .72, 1.14, 1.56):
            for q in range(5):
                k.box(1.98, 2.1, y, y + .24, z + .08 + q * .11, z + .16 + q * .11, "gloss#" + k.r.choice(("c4302a", "3f8f4a", "2f6fb0", "e0a020", "f0ede4")))
        k.box(1.94, 1.96, .15, 2.0, z, z + .02, "glow#e8f2ff")
    for x in (-.9, .7):
        k.at(x, -2.9)
        for y in (.12, .5, .88, 1.26):
            k.box(-.38, .38, y - .02, y, -1.3, 1.3, "metal#e6e6e3")
            for s in (-1, 1):
                z = -1.25
                while z < 1.15:
                    w, h, x0 = k.r.uniform(.07, .16), k.r.uniform(.14, .3), s * .35
                    k.box(*sorted((s * .14, x0)), y, y + h, z, z + w, "gloss#" + k.r.choice(FOOD))
                    for a, b, p, q, c, o in ((.08, .92, .3, .72, "efece2", .002), (.2, .8, .4, .62, k.r.choice(FOOD), .004)):
                        e = x0 + s * o
                        k.part()
                        k.face([(e, y + h * p, z + w * a), (e, y + h * p, z + w * b), (e, y + h * q, z + w * b), (e, y + h * q, z + w * a)][::-s], "gloss#" + c)
                    z += w + .012
        k.box(-.015, .015, 0, 1.55, -1.3, 1.3, "metal#d8d8d5")
    for i in range(3):
        k.at(-1.6 + i * .95, -.55)
        k.box(-.4, .4, 0, .55, -.28, .28, "wood#" + OAK)
        c = ("c4302a", "e08a20", "5f9f3a")[i]
        for a in range(6):
            for b in range(4):
                k.lathe([(.001, 0), (.045, .03), (.04, .07), (.001, .085)], "gloss#" + c, -.32 + a * .125, .55, -.19 + b * .125, k.n(12, 5))
    k.panels(110)


def pharmacy(k):
    k.shell("tile#e4e6e4", "gloss#f7f8f7")
    for w, a, b in (("back", -2.5, 2.5), ("left", -4.6, -.5), ("right", -4.6, -.5)):
        k.shelves(w, a, b, .5, 2.2, 5, .28, MEDS, "gloss#f4f5f4", lit=True)
    k.counter(-1.7, 1.7, -4.4, -3.8, 1.0, "gloss#2f8f6a", "gloss#f8f8f6")
    for x in (-1.0, 1.0):
        k.at(x, -4.1, y=1.0)
        k.box(-.2, .2, .12, .42, -.02, 0, "gloss#1c1c1e")
        k.box(-.1, .1, 0, .12, -.05, .02, "metal#" + STEEL)
    k.at(0, -2.0)
    for y in (.15, .5, .85):
        k.box(-.45, .45, y - .02, y, -.45, .45, "gloss#f4f5f4")
        for i in range(8):
            for s in (-1, 1):
                k.box(-.42 + i * .105, -.34 + i * .105, y, y + k.r.uniform(.12, .22), *sorted((s * .2, s * .42)), "gloss#" + k.r.choice(("a8d0c8", "f0d8d8", "6fa8c8", "ffffff", "2f8f6a")))
    k.panels(120)


def fashion(k):
    k.shell("wood#b08a5c", "plaster#f3f1ec")
    k.trim()
    P = ("1f2a44", "e9e6df", "6f1f24", "8c8f92", "c9b28f", "2f4a35", "1c1c1e", "a7b8c6", "b06a50")
    k.mannequin(-1.75, -.75, "fabric#6f1f24", .15)
    k.mannequin(-.85, -.65, "fabric#c9b28f", .15, "fabric#1f2a44")
    k.mannequin(1.6, -.8, "fabric#1f2a44", .15, "fabric#c9b28f")
    k.at(0, 0)
    k.box(-2.3, -.4, 0, .15, -1.1, -.3, "gloss#f0efec")
    k.box(1.1, 2.2, 0, .15, -1.1, -.3, "gloss#f0efec")
    k.rail(-2.1, -3.1, 2.2, P, 90)
    k.rail(2.1, -3.1, 2.2, P, 90)
    k.shelves("back", -2.4, .3, .5, 2.1, 4, .36, folded, "wood#" + OAK, lit=True)
    k.shelves("back", .5, 2.4, .5, 2.1, 4, .36, shoes, "wood#" + OAK, lit=True)
    k.at(0, -2.6)
    k.box(-.6, .6, .7, .75, -.45, .45, "wood#" + OAK)
    k.box(-.5, .5, 0, .7, -.35, .35, "wood#" + OAK)
    for i in range(3):
        for j in range(k.r.randint(3, 6)):
            k.box(-.5 + i * .36, -.22 + i * .36, .75 + j * .035, .782 + j * .035, -.2, .2, "fabric#" + P[(i * 3) % 9])
    k.counter(-.7, .7, -4.7, -4.2, 1.0, "plaster#e6e3dc", "wood#" + OAK)
    k.spots(60)


def beauty(k):
    k.shell("tile#cfcac2", "plaster#ece4dc")
    k.trim()
    for i, z in enumerate((-1.3, -2.8, -4.3)):
        k.at(0, 0)
        k.box(-2.59, -2.56, .85, 2.3, z - .45, z + .45, "mirror#dfe6ea")
        for s in (-1, 1):
            k.box(-2.57, -2.54, .85, 2.3, z + s * .5 - .03, z + s * .5 + .03, "glow#fff3e0")
        k.box(-2.6, -2.25, .78, .82, z - .5, z + .5, "marble#efece6")
        for j in range(5):
            k.lathe([(.03, 0), (.03, .13), (.012, .16)], "gloss#" + k.r.choice(("b06a7c", "2c3a4a", "d8b35a", "e9e0cc")), -2.45, .82, z - .3 + j * .14, k.n(14, 6))
        k.at(-1.6, z, 90)
        k.lathe([(.28, 0), (.28, .02), (.05, .05), (.05, .42)], "metal#" + STEEL)
        k.box(-.30, .30, .42, .56, -.28, .30, "leather#1c1c1e")
        k.box(-.27, .27, .56, 1.12, -.34, -.24, "leather#1c1c1e")
        for s in (-1, 1):
            k.box(s * .32 - .035, s * .32 + .035, .66, .72, -.25, .24, "leather#1c1c1e")
        k.lights.append((-2.2, 1.7, z, 22))
    k.counter(.9, 2.3, -2.2, -1.6, 1.05, "wood#" + OAK)
    k.shelves("right", -5.2, -2.7, .4, 2.2, 5, .22, jars, "wood#" + OAK, lit=True)
    k.sofa(.6, -5.0, 0, 1.6, "fabric#8a5a5c")
    k.plant(2.2, -.7)
    k.spots(35)


def books_room(k):
    k.shell("wood#7a5230", "plaster#e9dfc8")
    for w, a, b in (("back", -2.5, 2.5), ("left", -5.2, -.4), ("right", -5.2, -.4)):
        k.shelves(w, a, b, .2, 2.6, 7, .28, books, "wood#5a3820")
    for z in (-1.4, -3.4):
        k.at(0, z)
        k.box(-.75, .75, .70, .76, -.5, .5, "wood#5a3820")
        k.box(-.65, .65, 0, .70, -.4, .4, "wood#5a3820")
        for i in range(5):
            for j in range(3):
                n = k.r.randint(1, 5)
                for q in range(n):
                    k.box(-.68 + i * .28, -.48 + i * .28, .76 + q * .028, .785 + q * .028, -.42 + j * .3, -.17 + j * .3, "gloss#" + k.r.choice(("6b1f1f", "1f3557", "d9cfb8", "2c4a34", "b8862f", "e6e2d8", "49647a")))
    for z in (-1.4, -3.4):
        for x in (-1.2, 0, 1.2):
            k.pendant(x, z, 2.2, "gloss#24402f", .16, 55)


def florist(k):
    k.shell("tile#7f7a70", "plaster#e4e4d8", back="brick#b9b2a4")
    C = ("d8485c", "f0c040", "e88ab0", "ffffff", "9a5ac0", "e8703a", "f4d8e0", "c4203a")
    for x, z, y in [(-2.1 + i * .47, -.6 - (i % 2) * .4, .0) for i in range(10)] + [(-2.2 + i * .5, -5.0, .75) for i in range(9)] + [(-2.2, -1.9 - i * .5, .35) for i in range(6)] + [(2.2, -1.9 - i * .5, .35) for i in range(6)]:
        k.at(x, z, y=y)
        k.lathe([(.10, 0), (.13, .28)], "metal#8f9498", seg=k.n(18, 7))
        c = k.r.choice(C)
        for i in range(k.n(16, 7)):
            a, r, h = k.r.uniform(0, TAU), k.r.uniform(.02, .17), k.r.uniform(.42, .68)
            k.rod((0, .2, 0), (r * math.cos(a), h, r * math.sin(a)), .004, "leaf#3f7034", 3)
            k.lathe([(.001, -.02), (.035, .0), (.04, .02), (.015, .035)], "petal#" + c, r * math.cos(a), h, r * math.sin(a), k.n(8, 5))
    k.at(0, 0)
    k.box(-2.5, 2.5, .70, .75, -5.3, -4.7, "wood#" + OAK)
    k.box(-2.45, -1.95, .30, .35, -5.0, -1.6, "wood#" + OAK)
    k.box(1.95, 2.45, .30, .35, -5.0, -1.6, "wood#" + OAK)
    k.counter(-.8, .9, -3.6, -3.0, .95, "wood#" + OAK, "wood#5a3820")
    k.plant(1.6, -2.0, 1.7)
    k.plant(-1.4, -2.6, 1.9)
    for x in (-1.2, 0, 1.2):
        k.pendant(x, -3.0, 2.15, "metal#1c1c1e", .18, 80)
    k.pendant(-.6, -1.0, 2.3, "metal#1c1c1e", .18, 70)
    k.pendant(1.0, -1.0, 2.3, "metal#1c1c1e", .18, 70)


def bank(k):
    k.shell("marble#d9d5cc", "plaster#eef0f1", back="wood#8a6238")
    k.counter(-2.2, 2.2, -4.6, -4.0, 1.1, "marble#e4e0d8", "marble#4a4c50")
    k.at(0, 0)
    for x in (-1.5, 0, 1.5):
        k.box(x - .24, x + .24, 1.2, 1.5, -4.4, -4.38, "gloss#1c1c1e")
        k.box(x - .7, x - .69, 1.1, 1.9, -4.5, -4.0, "glass#cfe0e6")
    for z in (-1.4, -2.5):
        k.box(2.1, 2.6, 0, 1.75, z - .38, z + .38, "gloss#2b4a6b")
        k.box(2.08, 2.1, 1.05, 1.4, z - .2, z + .2, "screen#a8d0f0")
        k.box(2.02, 2.1, .85, .92, z - .25, z + .25, "metal#" + STEEL)
    k.sofa(-1.9, -1.7, 90, 1.7, "leather#2a2c30")
    k.table(-.9, -1.7, .35, .42, "glass#cfe0e6")
    k.plant(-2.2, -3.2, 1.7)
    k.picture("left", -1.7, 1.8, 1.4, .8, ("2b4a6b", "e9e6df", "b48a3c"))
    k.panels(100)


def hotel(k):
    k.shell("marble#cbbfa8", "plaster#e6dcc6")
    k.trim("metal#" + BRASS, dado="wood#5a3820")
    k.rug(0, -2.4, 3.2, 2.2, "3a1f2a", "b48a3c")
    k.counter(-1.8, 1.8, -5.0, -4.4, 1.1, "wood#4a2c19", "marble#2c2a28")
    k.at(0, 0)
    for i in range(9):
        k.box(-1.7 + i * .39, -1.4 + i * .39, 1.45, 2.35, -5.6, -5.57, "wood#5a3820")
        k.box(-1.57 + i * .39, -1.53 + i * .39, 1.6, 1.75, -5.56, -5.55, "metal#" + BRASS)
    for s in (-1, 1):
        k.sofa(s * 1.7, -2.4, -90 * s, 1.6, "fabric#6b2430")
        k.at(s * 2.2, -4.0)
        k.lathe([(.14, 0), (.03, .03), (.025, 1.4)], "metal#" + BRASS)
        k.lathe([(.22, 1.38), (.15, 1.72)], "glow#ffdca8")
        k.lights.append((s * 2.1, 1.6, -4.0, 40))
        k.plant(s * 2.25, -.7, 1.8)
    k.table(0, -2.4, .45, .45, "marble#e9e6e0", "metal#" + BRASS)
    for i in range(12):                                             # chandelier
        a = TAU * i / 12
        k.at(.55 * math.cos(a), -2.4 + .55 * math.sin(a))
        k.lathe([(.012, 2.35), (.03, 2.42), (.012, 2.5)], "glow#ffe2b0", seg=6)
    k.at(0, -2.4)
    k.lathe([(.56, 2.32), (.58, 2.34), (.56, 2.36), (.54, 2.34)], "metal#" + BRASS)
    k.rod((0, 2.34, 0), (0, H, 0), .015, "metal#" + BRASS)
    k.lights += [(0, 2.2, -2.4, 160), (0, 2.3, -4.2, 60)]


def electronics(k):
    k.shell("tile#d8d9da", "gloss#f5f6f7", back="gloss#2a2c30")
    for z in (-1.3, -3.0):
        for x in (-1.3, 1.3):
            k.at(x, z)
            k.box(-.8, .8, .86, .92, -.42, .42, "wood#c49a64")
            for sx in (-1, 1):
                k.box(sx * .72 - .04, sx * .72 + .04, 0, .86, -.36, .36, "wood#c49a64")
            for i in range(4):
                u = -.6 + i * .4
                k.box(u - .13, u + .13, .92, .932, -.1, .1, "metal#" + STEEL)
                k.box(u - .13, u + .13, .93, 1.1, -.115, -.105, "screen#" + ("8fc0f0", "f0a860", "a0e0b0", "e090c0")[(i + int(-z)) % 4])
    k.at(0, 0)
    for i in range(3):
        k.box(-2.2 + i * 1.5, -.9 + i * 1.5, 1.3, 2.1, -5.58, -5.54, "gloss#101114")
        k.box(-2.17 + i * 1.5, -.93 + i * 1.5, 1.33, 2.07, -5.54, -5.535, "screen#" + ("4a90d8", "d86a3a", "50b080")[i])
    k.shelves("left", -5.0, -.6, .3, 2.1, 5, .25, GEAR, "gloss#f0f1f2", lit=True)
    k.counter(-1.0, 1.0, -4.7, -4.2, 1.0, "gloss#f0f1f2", "wood#c49a64")
    k.panels(110)


def home(k):
    k.shell("wood#a07848", "plaster#dfe2dc")
    k.trim()
    k.sofa(-1.4, -1.5, 25, 1.8, "fabric#5a7466")
    k.rug(-1.0, -1.2, 2.0, 1.6, "c9b28f", "7a4a3a")
    k.table(-.3, -1.0, .32, .42, "wood#" + OAK)
    k.table(1.5, -1.7, sq=True, w=1.3, d=.8, top="wood#" + OAK, leg="wood#" + OAK)
    for s in (-1, 1):
        k.chair(1.5 + s * .3, -1.7 - .62, 0)
        k.chair(1.5 + s * .3, -1.7 + .62, 180)
    k.shelves("back", -2.4, 2.4, .3, 2.3, 5, .35, lambda q, *a: (jars if q.r.random() < .5 else books)(q, *a), "wood#" + OAK, lit=True)
    for i in range(6):
        k.pendant(-2.1 + i * .84, -3.8, 1.7 + (i % 3) * .3, "metal#" + ("b48a3c", "1c1c1e", "c86a4a")[i % 3], .15 + (i % 2) * .07, 45)
    k.pendant(1.5, -1.7, 1.75, "wood#c49a64", .25, 60)
    k.pendant(-1.2, -1.4, 2.1, "gloss#e9e6df", .22, 60)
    k.plant(-2.2, -3.2, 1.6)


def office(k):
    k.shell("fabric#5c6468", "plaster#eef0f0")
    k.trim()
    for x, z in ((-1.3, -1.5), (1.3, -1.5), (-1.3, -3.6), (1.3, -3.6)):
        k.desk(x, z, 0)
        k.swivel(x, z + .62, 180)
    k.shelves("back", -2.4, .4, .2, 1.9, 5, .32, books, "gloss#f0f0ee")
    k.picture("back", 1.5, 1.7, 1.2, .8, ("e9e6df", "2f6fb0", "e0a020"))
    k.plant(2.2, -5.1, 1.6)
    k.panels(90)


def closed(k):
    k.shell("concrete#7c7a74", "plaster#a8a49a", "concrete#8c8a84")
    k.at(0, 0)
    for x, z, h in ((-1.6, -3.6, .5), (-1.1, -4.2, .8), (1.7, -4.8, .6)):
        k.box(x - .3, x + .3, 0, h, z - .25, z + .25, "crust#a5814e")
    k.at(1.2, -2.6)
    for s in (-1, 1):
        k.rod((s * .2, 0, .25), (s * .15, 1.6, 0), .02, "metal#" + STEEL)
        k.rod((s * .2, 0, -.35), (s * .15, 1.6, 0), .02, "metal#" + STEEL)
    for i in range(5):
        k.box(-.18, .18, .25 + i * .28, .27 + i * .28, .1 - i * .02, .2 - i * .03, "metal#" + STEEL)
    k.lights.append((0, 2.6, -3, 25))


# flats and offices for the upper windows
def living(k, wall="plaster#e4dccb", sofa="fabric#6f7a80", rug=("6b3a34", "b79a6a"), cur="fabric#d8cfbf"):
    k.shell("wood#9a6b3f", wall)
    k.trim()
    k.curtains(cur)
    k.rug(0, -2.7, 2.8, 2.0, *rug)
    k.sofa(.1, -4.7, 0, 2.1, sofa)
    k.table(0, -3.0, .42, .40, "wood#" + WALNUT)
    k.shelves("left", -5.2, -2.6, .2, 2.3, 6, .28, books, "wood#5a3820")
    k.picture("back", .1, 1.85, 1.2, .75, ("e9e6df", "8a5a3a", "33485a"))
    k.at(1.9, -4.7)
    k.lathe([(.15, 0), (.02, .03), (.018, 1.45)], "metal#" + BRASS)
    k.lathe([(.24, 1.42), (.16, 1.76)], "glow#ffdca8")
    k.lights += [(1.85, 1.6, -4.65, 90), (0, 2.6, -2.4, 60)]
    k.pendant(0, -2.6, 2.25, "fabric#efe6d2", .28, 70)
    k.plant(2.15, -1.2, 1.7)


def living2(k):
    living(k, "plaster#c9d2cf", "fabric#a5593c", ("33485a", "d9cdb4"), "fabric#eae7e0")


def bedroom(k, wall="plaster#dcd6d0", c="fabric#8fa3b0", cur="fabric#c9b8b0"):
    k.shell("wood#b08a5c", wall)
    k.trim()
    k.curtains(cur)
    k.bed(0, -4.45, 0, c)
    for s in (-1, 1):
        k.at(s * 1.3, -5.3)
        k.box(-.25, .25, 0, .5, -.2, .2, "wood#" + OAK)
        k.lathe([(.06, .5), (.02, .55), (.02, .7)], "metal#" + BRASS)
        k.lathe([(.14, .68), (.09, .88)], "glow#ffd9a0")
        k.lights.append((s * 1.3, .85, -5.1, 45))
    k.at(0, 0)
    k.box(1.98, 2.58, 0, 2.3, -4.2, -2.2, "wood#e0d8c8")
    k.box(1.965, 1.98, .1, 2.2, -3.19, -3.17, "metal#" + BRASS)
    k.rug(-.4, -2.4, 2.0, 1.4, "b8aa98", "8a7a6a")
    k.picture("back", 0, 1.9, .9, .65, ("f0ece4", "a5593c", "49647a"))
    k.pendant(0, -2.6, 2.3, "fabric#f3eee4", .26, 45)


def bedroom2(k):
    bedroom(k, "plaster#a9b8a8", "fabric#e9dfc8", "fabric#7a8a78")


def kitchen(k):
    k.shell("tile#c9c0ae", "plaster#ece6da")
    k.at(0, 0)
    k.box(-2.4, 2.4, 0, .1, -5.55, -5.05, "metal#1c1c1e")
    k.box(-2.4, 2.4, .1, .88, -5.6, -5.0, "wood#dfe3df")
    k.box(-2.4, 2.4, .88, .92, -5.6, -4.97, "marble#4a4c50")
    k.box(-2.4, 2.4, .92, 1.45, -5.6, -5.585, "tile#f3f1ec")
    k.box(-2.4, 1.6, 1.45, 2.3, -5.6, -5.25, "wood#dfe3df")
    k.box(1.7, 2.4, 0, 2.1, -5.6, -4.9, "metal#" + STEEL)
    for i in range(7):
        k.box(-2.4 + i * .6 - .004, -2.4 + i * .6 + .004, .12, .86, -5.0, -4.995, "metal#1c1c1e")
        k.box(-2.15 + i * .6, -2.05 + i * .6, .76, .775, -4.99, -4.97, "metal#" + BRASS)
    k.box(-.4, .2, .3, .82, -5.0, -4.98, "gloss#1c1c1e")
    k.box(-2.3, 1.5, 1.43, 1.445, -5.4, -5.36, "glow#fff0d8")
    k.table(0, -2.5, sq=True, w=1.5, d=.85, top="wood#" + OAK, leg="wood#" + OAK)
    for s in (-1, 1):
        k.chair(s * .4, -3.15, 0)
        k.chair(s * .4, -1.85, 180)
    k.at(0, -2.5, y=.74)
    k.lathe([(.08, 0), (.17, .08), (.16, .09)], "gloss#49647a")
    k.pendant(-.35, -2.5, 1.8, "metal#c86a4a", .17, 70)
    k.pendant(.35, -2.5, 1.8, "metal#c86a4a", .17, 70)
    k.curtains("fabric#f3f1ec", .4)
    k.lights.append((-.4, 1.35, -5.2, 45))


def study(k):
    k.shell("wood#7a5230", "plaster#3f4f4a")
    k.trim("wood#5a3820")
    k.curtains("fabric#8a7a5a")
    k.shelves("back", -2.5, 2.5, .2, 2.7, 7, .3, books, "wood#5a3820")
    k.desk(0, -2.2, 180, 1.6, "wood#5a3820")
    k.swivel(0, -2.95, 0, "leather#5a2f1c")
    k.at(.6, -2.2, y=.74)
    k.lathe([(.07, 0), (.02, .02), (.015, .3)], "metal#" + BRASS)
    k.lathe([(.14, .28), (.07, .38)], "glow#ffd9a0")
    k.lights += [(.6, .95, -2.1, 50), (0, 2.5, -3.6, 60)]
    k.pendant(0, -3.8, 2.2, "metal#" + BRASS, .2, 60)


def openplan(k):
    k.shell("fabric#6a7074", "plaster#f0f1f1", "gloss#e4e6e6")
    for z in (-1.4, -3.0, -4.6):
        for x in (-1.75, 0, 1.75):
            k.desk(x, z, 0, 1.6, "gloss#eceeee")
            k.swivel(x + k.r.uniform(-.2, .2), z + .6, 180 + k.r.uniform(-30, 30))
            k.at(x, z)
            k.box(-.8, .8, .74, 1.12, -.37, -.35, "fabric#7f8f98")
    k.plant(2.3, -5.2, 1.7)
    k.panels(110)


def meeting(k):
    k.shell("fabric#4a5258", "gloss#eef0f1", back="wood#8a6238")
    k.table(0, -2.9, sq=True, w=1.3, d=3.0, top="wood#5a3820", leg="metal#2a2b2e")
    for i in range(4):
        for s in (-1, 1):
            k.swivel(s * 1.0, -1.8 - i * .75, -90 * s)
    k.at(0, 0)
    k.box(-1.0, 1.0, 1.1, 2.2, -5.58, -5.53, "gloss#101114")
    k.box(-.97, .97, 1.13, 2.17, -5.53, -5.525, "screen#7fb0e0")
    k.panels(80)


SHOPS = {"cafe": cafe, "restaurant": restaurant, "bar": bar, "fastfood": fastfood, "bakery": bakery, "grocery": grocery, "pharmacy": pharmacy, "fashion": fashion, "beauty": beauty, "books": books_room,
         "florist": florist, "bank": bank, "hotel": hotel, "electronics": electronics, "home": home, "office": office, "closed": closed}
HOMES = {"living": living, "living2": living2, "bedroom": bedroom, "bedroom2": bedroom2, "kitchen": kitchen, "study": study, "openplan": openplan, "meeting": meeting}
ROOMS = {**SHOPS, **HOMES}


def lin(h):
    v = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in v]


def material(name):
    """Cycles look of ROLE#colour; the exporters keep the name and the plain values."""
    m = bpy.data.materials.get(name)
    if m:
        return m
    role, hx = name.split("#")
    r, col = ROLES[role], lin(hx)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    b = next(x for x in N if x.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*col, 1)
    b.inputs["Roughness"].default_value = r["rough"]
    b.inputs["Metallic"].default_value = r["metal"]
    if r.get("glow"):
        b.inputs["Emission Color"].default_value = (*col, 1)
        b.inputs["Emission Strength"].default_value = r["glow"]
    if not RENDER:
        return m
    if r.get("clear"):
        b.inputs["Transmission Weight"].default_value = .85
    bev = N.new("ShaderNodeBevel")                                   # rounded edges without geometry
    bev.samples, bev.inputs["Radius"].default_value = 3, .008
    geo, sep, uv = N.new("ShaderNodeTexCoord"), None, N.new("ShaderNodeUVMap")

    def noise(scale, stretch=(1, 1, 1), detail=4):
        mp, t = N.new("ShaderNodeMapping"), N.new("ShaderNodeTexNoise")
        mp.inputs["Scale"].default_value = stretch
        t.inputs["Scale"].default_value, t.inputs["Detail"].default_value = scale, detail
        L.new(uv.outputs[0], mp.inputs[0])
        L.new(mp.outputs[0], t.inputs["Vector"])
        return t.outputs["Fac"] if "Fac" in t.outputs else t.outputs[0]

    def tint(fac, lo, hi):
        mr, mx = N.new("ShaderNodeMapRange"), N.new("ShaderNodeVectorMath")
        mr.inputs[1].default_value, mr.inputs[2].default_value, mr.inputs[3].default_value, mr.inputs[4].default_value = .25, .75, lo, hi
        mx.operation = "SCALE"
        mx.inputs[0].default_value = col
        L.new(fac, mr.inputs[0])
        L.new(mr.outputs[0], mx.inputs["Scale"])
        return mx.outputs[0]
    out = None
    if role in ("wood", "floorwood"):
        out = tint(noise(9, (6, .6, 1), 6), .62, 1.25)
    elif role in ("plaster", "concrete", "crust", "leather"):
        out = tint(noise(3 if role != "crust" else 24), .9 if role == "plaster" else .7, 1.08 if role == "plaster" else 1.2)
    elif role == "fabric":
        out = tint(noise(60), .8, 1.15)
    elif role == "marble":
        out = tint(noise(1.8, detail=9), .72, 1.12)
    if role in ("tile", "brick") or (role == "wood" and col == lin(hx) and False):
        t = N.new("ShaderNodeTexBrick")
        s = {"tile": (.45, .45, .008, 0.0), "brick": (.22, .072, .010, .5)}[role]
        t.inputs["Scale"].default_value = 1
        t.inputs["Brick Width"].default_value, t.inputs["Row Height"].default_value, t.inputs["Mortar Size"].default_value, t.offset = s
        t.inputs["Color1"].default_value = (*[c * 1.08 for c in col], 1)
        t.inputs["Color2"].default_value = (*[c * .82 for c in col], 1)
        t.inputs["Mortar"].default_value = (*[c * .5 for c in col], 1)
        L.new(uv.outputs[0], t.inputs["Vector"])
        out = t.outputs["Color"]
    if out:
        L.new(out, b.inputs["Base Color"])
    L.new(bev.outputs[0], b.inputs["Normal"])
    return m


RENDER = False


def make(kind, hi):
    k = Room(hi, sum(map(ord, kind)) * 31)
    ROOMS[kind](k)
    return k


def render(kinds):
    out = os.path.join(ROOT, "assets_source", "masters", "shop_rooms")
    os.makedirs(out, exist_ok=True)
    for kind in kinds:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        sc = bpy.context.scene
        k = make(kind, True)
        k.mesh(kind)
        for x, y, z, w in k.lights:
            l = bpy.data.lights.new("l", "POINT")
            l.energy, l.shadow_soft_size, l.color = w * .55, .09, (1, .86, .68) if not any(m.startswith("glow#f6f8ff") for m in k.mats) else (1, .97, .93)
            o = bpy.data.objects.new("l", l)
            o.location = (x, -z, y)
            sc.collection.objects.link(o)
        a = bpy.data.lights.new("day", "AREA")                        # light from the street
        a.shape, a.size, a.size_y, a.energy, a.color = "RECTANGLE", 2 * W, H, 90, (.85, .93, 1)
        o = bpy.data.objects.new("day", a)
        o.location, o.rotation_euler = (0, -.05, H / 2), (math.radians(90), 0, 0)
        o.visible_camera = False
        sc.collection.objects.link(o)
        w = bpy.data.worlds.new("w")
        w.use_nodes = True
        w.node_tree.nodes["Background"].inputs[0].default_value = (.05, .055, .06, 1)
        sc.world = w
        c = bpy.data.cameras.new("c")                                 # as far in front of the glass as the room is deep
        c.sensor_width, c.lens = 2 * W * 10, D * 10
        c.clip_start = D + .001
        o = bpy.data.objects.new("c", c)
        o.location, o.rotation_euler = (0, -D, H / 2), (math.radians(90), 0, 0)
        sc.collection.objects.link(o)
        sc.camera = o
        sc.render.engine = "CYCLES"
        cy = sc.cycles
        cy.samples, cy.use_denoising, cy.max_bounces, cy.sample_clamp_indirect, cy.use_adaptive_sampling = int(os.environ.get("SAMPLES", 48)), True, 5, 4, True
        cy.adaptive_threshold = .05
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for t in ("OPTIX", "CUDA", "HIP", "ONEAPI"):                    # the graphics chip when Blender supports it
            try:
                prefs.compute_device_type = t
                prefs.refresh_devices()
                g = [d for d in prefs.devices if d.type == t]
            except Exception:
                g = []
            if g:
                for d in prefs.devices:
                    d.use = d.type == t
                cy.device = "GPU"
                break
        sc.render.resolution_x, sc.render.resolution_y = 640, round(640 * H / (2 * W))
        sc.render.threads_mode, sc.render.threads = "FIXED", max(2, (os.cpu_count() or 4) - 2)
        sc.view_settings.view_transform, sc.view_settings.look = "AgX", "AgX - Medium High Contrast"
        sc.render.filepath = os.path.join(out, kind + ".png")
        bpy.ops.render.render(write_still=True)
        print(f"[rooms] {kind} rendered on {cy.device}", flush=True)


def groups(k):
    """Primitives that touch belong together (a table with its cups, a shelf with its goods).  Returns per face its group (255 = shell) and per group
    [x0, x1, y0, y1, z0, z1], z = metres behind the window."""
    F = list(k.bm.faces)
    starts = [p[0] for p in k.parts] + [len(F)]
    B, own = [], []
    for i, (a, fixed) in enumerate(k.parts):
        v = [q.co for f in F[a:starts[i + 1]] for q in f.verts]
        B.append(None if fixed or not v else (min(q.x for q in v), max(q.x for q in v), min(q.z for q in v), max(q.z for q in v), min(q.y for q in v), max(q.y for q in v)))
        own.append(i)

    def root(i):
        while own[i] != i:
            own[i] = own[own[i]]
            i = own[i]
        return i
    e = .012
    order = sorted((i for i in range(len(B)) if B[i]), key=lambda i: B[i][0])
    flat = lambda b: b[3] < .03                                                      # rugs lie under everything
    for n, i in enumerate(order):
        for j in order[n + 1:]:
            if B[j][0] > B[i][1] + e:
                break
            if not flat(B[i]) and not flat(B[j]) and all(B[i][q] <= B[j][q + 1] + e and B[j][q] <= B[i][q + 1] + e for q in (2, 4)):
                own[root(j)] = root(i)
    ids, boxes, of = {}, [], [255] * len(F)
    for i, b in enumerate(B):
        if not b:
            continue
        r = root(i)
        if r not in ids:
            ids[r] = len(boxes)
            boxes.append(list(b))
        g = boxes[ids[r]]
        for q in (0, 2, 4):
            g[q], g[q + 1] = min(g[q], b[q]), max(g[q + 1], b[q + 1])
        for f in range(k.parts[i][0], starts[i + 1]):
            of[f] = ids[r]
    assert len(boxes) < 255, len(boxes)
    return of, [[round(v, 3) for v in g] for g in boxes]


def pack():
    """All rooms in one small file: u32 length + JSON {rooms: {kind: {n, look, groups}}, mats: [[r, g, b, rough, metal, glow, mat]]}, padded to 4, then
    per room: i16 x, y up, z behind the window (1/4 mm) of 3 n corners, u16 material of n triangles,
    i8 normals of 3 n corners, u8 group of n triangles, padded to 4."""
    import array
    head, body, mats = {"rooms": {}, "mats": []}, bytearray(), {}

    def mat(name):
        if name is None:
            return -1
        if name not in mats:
            role, hx = name.split("#")
            r = ROLES[role]
            mats[name] = len(mats)
            head["mats"].append([round(c, 3) for c in lin(hx)] + [r["rough"], r["metal"], r.get("glow", 0), r["mat"]])
        return mats[name]
    for kind in ROOMS:
        k = make(kind, False)
        k.bm.normal_update()
        k.bm.faces.ensure_lookup_table()
        of, boxes = groups(k)
        P, N, M, G = array.array("h"), array.array("b"), array.array("H"), bytearray()
        near = {}
        for f in k.bm.faces:
            if of[f.index] != 255:
                for v in f.verts:
                    near.setdefault((of[f.index], tuple(round(c * 1000) for c in v.co)), []).append(f)
        for f in k.bm.faces:
            g = of[f.index]
            if g == 255:
                continue
            corner = []
            for v in f.verts:
                n = Vector()
                for q in near[(g, tuple(round(c * 1000) for c in v.co))]:              # soft where the surface turns gently
                    if q.normal.dot(f.normal) > .74:
                        n += q.normal
                n = n.normalized() if n.length > 1e-6 else f.normal
                corner.append(([round(v.co.x * 4000), round(v.co.z * 4000), round(v.co.y * 4000)], [round(n.x * 127), round(n.z * 127), round(n.y * 127)]))
            for i in range(1, len(corner) - 1):
                for c in (corner[0], corner[i], corner[i + 1]):
                    P.extend(c[0])
                    N.extend(c[1])
                M.append(mat(k.mats[f.material_index]))
                G.append(g)
        head["rooms"][kind] = {"n": len(M), "look": [mat(m) for m in (k.look + [None, None])[:6]], "groups": boxes}
        b = P.tobytes() + M.tobytes() + N.tobytes() + bytes(G)
        body += b + b"\0" * (-len(b) % 4)
        print(f"[rooms] {kind}: {len(M)} triangles, {len(boxes)} groups", flush=True)
        k.bm.free()
    j = json.dumps(head, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    path = os.path.join(ROOT, "web", "public", "assets", "cities", "rooms.bin")
    with open(path, "wb") as f:
        f.write(len(j).to_bytes(4, "little") + j + body)
    print(f"[rooms] {path}: {os.path.getsize(path) // 1024} kB", flush=True)


def export(folder, hi):
    os.makedirs(folder, exist_ok=True)
    for kind in ROOMS:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        o = make(kind, hi).mesh(kind)
        path = os.path.join(folder, kind + ".glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_extras=False, export_materials="EXPORT")
        print(f"[rooms] {kind}: {sum(len(p.vertices) - 2 for p in o.data.polygons)} triangles, {os.path.getsize(path) // 1024} kB", flush=True)


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["web"]
    if args[0] == "render":
        RENDER = True
        render(args[1:] or list(ROOMS))
    elif args[0] == "ue":
        export(os.path.join(ROOT, "ue5", "Import", "Cities", "_shared", "rooms"), True)
    else:
        pack()
