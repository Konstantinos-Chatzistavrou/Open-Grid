#!/usr/bin/env python3
"""Street furniture kit (lamps, traffic lights, hydrants, metro entrances, bins) for every city: own models, real dimensions.

    blender -b --factory-startup -P tools/nyc/street_furniture.py -- web            # web/public/assets/kit/furniture/furniture.glb (light)
    blender -b --factory-startup -P tools/nyc/street_furniture.py -- ue paris ...   # ue5/Import/Cities/<city>/furniture/*.glb (full detail, Nanite)

Which city uses which shape and colour: data/cities/street_furniture.json, read by the browser and by this script for Unreal.
Both levels come from the same builder (only segment counts and small parts differ), so their silhouettes agree.
Axes (Blender): z up, +x = the arm / forward, a signal faces +y. Origin: the foot of the pole at ground level. Metres.
Material slots are ROLES (pole, head, lens_r, glow ...): the web colours them by vertex, the Unreal export gets real materials.
The luminaire is always centred on x 2.25, z 9.2: light pools, cones and lights of both clients sit there.
No operator's logo or lettering anywhere.  Licence of the models: CC BY-NC 4.0 (see LICENSE-ASSETS).
"""
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DATA = json.load(open(os.path.join(ROOT, "data", "cities", "street_furniture.json"), encoding="utf-8"))
TAU = math.tau


class Part:
    """bmesh with one material slot per role. hi = Unreal detail."""

    def __init__(self, hi):
        self.hi, self.bm, self.roles = hi, bmesh.new(), []

    def n(self, hi, lo):
        return hi if self.hi else lo

    def slot(self, role):
        if role not in self.roles:
            self.roles.append(role)
        return self.roles.index(role)

    def faces(self, fs, role):
        i = self.slot(role)
        for f in fs:
            f.material_index = i

    def lathe(self, prof, role, at=(0, 0, 0), seg=None, flutes=0, depth=0.0, axis="z", phase=0.0):
        """Revolve [(radius, height)], optionally fluted between; ends with r = 0 close themselves."""
        seg = seg or self.n(40, 9)
        if flutes and self.hi:
            seg = flutes * 6
        rings, bm = [], self.bm
        for r, h in prof:
            ring = []
            for i in range(1 if r < 1e-6 else seg):
                a = TAU * i / seg + phase
                rr = r - (depth * r * max(0.0, math.cos(a * flutes)) ** 0.6 if flutes and self.hi else 0)
                p = (rr * math.cos(a), rr * math.sin(a), h)
                p = {"z": p, "y": (p[0], p[2], -p[1]), "x": (p[2], p[1], -p[0])}[axis]
                ring.append(bm.verts.new((p[0] + at[0], p[1] + at[1], p[2] + at[2])))
            rings.append(ring)
        fs = []
        for a, b in zip(rings, rings[1:]):
            for i in range(seg):
                q = [a[i % len(a)], a[(i + 1) % len(a)], b[(i + 1) % len(b)], b[i % len(b)]]
                q = list(dict.fromkeys(q))
                if len(q) > 2:
                    fs.append(bm.faces.new(q))
        self.faces(fs, role)

    def tube(self, pts, r0, r1, role, seg=None, smooth=True):
        """Tube through points (Catmull-Rom smoothed), radius r0 -> r1, closed ends."""
        P = [Vector(p) for p in pts]
        if smooth and len(P) > 2:
            m, Q = self.n(8, 2), [P[0] * 2 - P[1]] + P + [P[-1] * 2 - P[-2]]
            P = []
            for i in range(1, len(Q) - 2):
                a, b, c, d = Q[i - 1:i + 3]
                for k in range(m):
                    t = k / m
                    P.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
            P.append(Q[-2])
        seg, bm, rings, up = seg or self.n(16, 6), self.bm, [], None
        for i, p in enumerate(P):
            d = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized()
            up = (up - d * up.dot(d)).normalized() if up else d.orthogonal().normalized()
            s, r = d.cross(up), r0 + (r1 - r0) * i / (len(P) - 1)
            rings.append([bm.verts.new(p + (up * math.cos(TAU * k / seg) + s * math.sin(TAU * k / seg)) * r) for k in range(seg)])
        fs = [bm.faces.new((a[k], a[(k + 1) % seg], b[(k + 1) % seg], b[k])) for a, b in zip(rings, rings[1:]) for k in range(seg)]
        fs += [bm.faces.new(rings[0][::-1]), bm.faces.new(rings[-1])]
        self.faces(fs, role)

    def box(self, size, at, role, bevel=0.0, rot=None):
        v = bmesh.ops.create_cube(self.bm, size=1.0)["verts"]
        bmesh.ops.scale(self.bm, vec=size, verts=v)
        if bevel and self.hi:
            e = list({e for x in v for e in x.link_edges})
            v = list({x for f in bmesh.ops.bevel(self.bm, geom=e, offset=bevel, segments=3, profile=0.5, affect="EDGES")["faces"] for x in f.verts} | {x for x in v if x.is_valid})
        if rot:
            bmesh.ops.rotate(self.bm, verts=v, cent=(0, 0, 0), matrix=rot)
        bmesh.ops.translate(self.bm, verts=v, vec=at)
        self.faces({f for x in v for f in x.link_faces}, role)

    def bolts(self, cx, cy, z, r, count, role, size=0.018):
        if self.hi:
            for i in range(count):
                a = TAU * (i + 0.5) / count
                p = (cx + r * math.cos(a), cy + r * math.sin(a), z)
                self.lathe([(size * 1.5, 0), (size * 1.5, 0.004), (size, 0.005), (size, 0.022), (size * 0.8, 0.026), (0, 0.026)], role, p, seg=6)

    def mesh(self, name):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        uv = self.bm.loops.layers.uv.new("UVMap")
        for f in self.bm.faces:
            f.smooth = True
            a = max(range(3), key=lambda i: abs(f.normal[i]))
            i, j = [(1, 2), (0, 2), (0, 1)][a]
            for l in f.loops:
                l[uv].uv = (l.vert.co[i], l.vert.co[j])     # metric: one unit = one metre
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.set_sharp_from_angle(angle=math.radians(38))
        for r in self.roles:
            me.materials.append(bpy.data.materials.get(r) or bpy.data.materials.new(r))
        o = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(o)
        return o


# ------------------------------------------------------------------------------------------------------------------------ lamps
def spiral(cx, cz, r0, r1, a0, turns, n):
    return [(cx + (r0 + (r1 - r0) * i / n) * math.cos(a0 + TAU * turns * i / n), 0, cz + (r0 + (r1 - r0) * i / n) * math.sin(a0 + TAU * turns * i / n)) for i in range(n + 1)]


def lamp_lantern(p):
    m = "lamp"
    # stepped octagonal plinth, bulbous base with reeds, collars, fluted shaft, capital, finial
    p.lathe([(0.30, 0), (0.30, 0.10), (0.27, 0.12), (0.27, 0.24), (0.235, 0.27)], m, seg=8, phase=TAU / 16)
    p.lathe([(0.22, 0.26), (0.225, 0.30), (0.20, 0.34), (0.205, 0.40), (0.215, 0.52), (0.20, 0.70), (0.165, 0.88), (0.145, 0.98)], m, flutes=12, depth=0.10)
    p.lathe([(0.145, 0.97), (0.175, 0.99), (0.185, 1.02), (0.175, 1.05), (0.15, 1.07), (0.155, 1.10), (0.125, 1.13)], m)
    p.lathe([(0.112, 1.12), (0.098, 2.80)], m, flutes=16, depth=0.12)
    p.lathe([(0.10, 2.79), (0.135, 2.82), (0.14, 2.86), (0.12, 2.90), (0.125, 2.94), (0.088, 2.99)], m)
    p.lathe([(0.082, 2.98), (0.055, 8.35)], m, flutes=12, depth=0.10)
    p.lathe([(0.056, 8.34), (0.085, 8.38), (0.085, 8.42), (0.062, 8.46), (0.055, 9.30), (0.075, 9.33), (0.075, 9.37), (0.045, 9.41), (0.06, 9.47), (0.055, 9.53), (0.02, 9.58), (0.012, 9.70), (0, 9.72)], m)
    if p.hi:
        p.box((0.02, 0.17, 0.34), (0.212, 0, 0.55), m, 0.006)                  # service door
        for i in range(8):                                                   # leaf collar under the shaft
            a = TAU * i / 8
            p.tube([(0.15 * math.cos(a), 0.15 * math.sin(a), 1.08), (0.17 * math.cos(a), 0.17 * math.sin(a), 1.20), (0.125 * math.cos(a), 0.125 * math.sin(a), 1.33), (0.14 * math.cos(a), 0.14 * math.sin(a), 1.38)], 0.022, 0.006, m, 8)
    p.tube([(0, 0, 8.70), (0.32, 0, 9.36), (0.95, 0, 9.84), (1.65, 0, 9.95), (2.12, 0, 9.86), (2.25, 0, 9.66)], 0.038, 0.030, m)
    p.tube([(0.04, 0, 8.95), (0.42, 0, 9.12)] + spiral(0.62, 9.40, 0.24, 0.05, -1.9, 1.35, p.n(16, 7)), 0.022, 0.012, m, p.n(12, 5))
    if p.hi:
        p.tube(spiral(1.55, 9.77, 0.17, 0.035, 1.6, 1.4, 16), 0.016, 0.009, m, 10)
        p.lathe([(0.0, 0), (0.028, 0.01), (0.034, 0.03), (0.02, 0.06), (0, 0.065)], m, (1.65, 0, 9.98))
    # lantern: hood, glazing bars, tapered glass, burner, pendant
    c = (2.25, 0, 0)
    p.lathe([(0, 9.70), (0.03, 9.69), (0.035, 9.62), (0.025, 9.58), (0.085, 9.54), (0.10, 9.50), (0.20, 9.45), (0.285, 9.38), (0.30, 9.345), (0.285, 9.33), (0.235, 9.33)], m, c, p.n(48, 10))
    p.lathe([(0.238, 9.33), (0.225, 9.18), (0.185, 9.00), (0.13, 8.88)], "glass_lit", c, p.n(48, 10))
    for i in range(p.n(6, 3)):
        a = TAU * i / p.n(6, 3)
        p.tube([(2.25 + r * math.cos(a), r * math.sin(a), z) for r, z in ((0.243, 9.34), (0.230, 9.18), (0.190, 9.00), (0.134, 8.87))], 0.009, 0.009, m, p.n(8, 3))
    p.lathe([(0.145, 8.90), (0.15, 8.875), (0.12, 8.85), (0.05, 8.82), (0.03, 8.78), (0.035, 8.76), (0, 8.73)], m, c)


def pole(p, m, r0, r1, h, seg=None):
    """Tapered steel pole on a bolted base plate with a hand-hole cover."""
    if p.hi:
        p.box((0.42, 0.42, 0.025), (0, 0, 0.0125), m, 0.004)
        for x in (-1, 1):
            for y in (-1, 1):
                p.lathe([(0.026, 0), (0.026, 0.03), (0.014, 0.03), (0.014, 0.065), (0, 0.067)], "steel", (x * 0.155, y * 0.155, 0.025), seg=6)
        p.lathe([(r0 + 0.05, 0.025), (r0 + 0.012, 0.06), (r0, 0.075)], m)
        p.box((0.02, 0.10, 0.22), (r0 - 0.004, 0, 0.75), m, 0.005)
    p.lathe([(r0, 0.0), (r1, h), (r1 * 0.96, h + 0.02), (0, h + 0.03)], m, seg=seg)


def loft(p, secs, role, seg):
    """Closed body lofted along x through [(x, z_centre, half_width, up, down)] cross-sections (superellipse)."""
    if p.hi:                                                                 # smooth the sections lengthways
        Q, secs = [secs[0]] + secs + [secs[-1]], []
        for i in range(1, len(Q) - 2):
            for j in range(6):
                t = j / 6
                secs.append([0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3) for a, b, c, d in zip(*Q[i - 1:i + 3])])
        secs.append(Q[-1])
    rings = []
    for x, z, w, u, d in secs:
        ring = []
        for k in range(seg):
            a = TAU * k / seg
            c, s = math.cos(a), math.sin(a)
            y = w * math.copysign(abs(c) ** 0.75, c)
            ring.append(p.bm.verts.new((x, y, z + (u if s > 0 else d) * math.copysign(abs(s) ** 0.75, s))))
        rings.append(ring)
    fs = [p.bm.faces.new((a[k], a[(k + 1) % seg], b[(k + 1) % seg], b[k])) for a, b in zip(rings, rings[1:]) for k in range(seg)]
    fs += [p.bm.faces.new(rings[0][::-1]), p.bm.faces.new(rings[-1])]
    p.faces(fs, role)


def lamp_cobra(p, blade=False):
    pole(p, "lamp", 0.115, 0.062, 9.0)
    p.tube([(0, 0, 8.55), (0.25, 0, 9.02), (0.9, 0, 9.30), (1.85, 0, 9.36)], 0.042, 0.030, "lamp")
    if p.hi:
        for z in (8.52, 8.72):
            p.lathe([(0.066, z), (0.082, z + 0.005), (0.082, z + 0.055), (0.066, z + 0.06)], "steel")
        p.tube([(0, 0, 8.05), (0.62, 0, 9.18)], 0.014, 0.014, "lamp", 10)
    loft(p, [(1.80, 9.36, 0.045, 0.045, 0.045), (1.92, 9.36, 0.075, 0.07, 0.06), (2.10, 9.36, 0.14, 0.10, 0.07), (2.34, 9.36, 0.17, 0.10, 0.07), (2.55, 9.35, 0.145, 0.075, 0.06), (2.66, 9.34, 0.07, 0.035, 0.04)], "lamp", p.n(32, 8))
    p.lathe([(0.145, 0), (0.14, -0.035), (0.11, -0.075), (0.06, -0.098), (0, -0.105)], "glow", (2.33, 0, 9.292), p.n(36, 9))
    if p.hi:
        p.lathe([(0.148, 0.004), (0.156, -0.004), (0.15, -0.014)], "steel", (2.33, 0, 9.292), 36)
        p.lathe([(0.04, 0), (0.04, 0.045), (0.034, 0.065), (0, 0.07)], "dark", (2.12, 0, 9.455))      # photocell


def lamp_curved(p):
    pole(p, "lamp", 0.095, 0.058, 8.2)
    p.tube([(0, 0, 8.18), (0.05, 0, 8.65), (0.38, 0, 9.12), (1.05, 0, 9.33), (1.86, 0, 9.36)], 0.057, 0.034, "lamp")
    if p.hi:
        p.lathe([(0.059, 8.12), (0.074, 8.13), (0.074, 8.22), (0.059, 8.23)], "lamp")
    loft(p, [(1.80, 9.36, 0.05, 0.045, 0.045), (1.90, 9.355, 0.10, 0.055, 0.045), (2.05, 9.35, 0.155, 0.055, 0.04), (2.50, 9.345, 0.155, 0.045, 0.035), (2.66, 9.34, 0.10, 0.025, 0.03)], "lamp", p.n(28, 8))
    p.box((0.52, 0.23, 0.022), (2.27, 0, 9.302), "glow", 0.004)


def lamp_flat(p):
    pole(p, "lamp", 0.085, 0.055, 9.05)
    p.tube([(0, 0, 8.98), (0.5, 0, 9.12), (1.85, 0, 9.33)], 0.040, 0.030, "lamp")
    if p.hi:
        for z in (3.1, 3.35, 5.2):
            p.lathe([(0.079, z), (0.086, z + 0.003), (0.086, z + 0.022), (0.079, z + 0.025)], "steel")      # stainless bands
        p.box((0.10, 0.15, 0.30), (0.12, 0, 3.22), "lamp", 0.012)
        for i in range(9):
            p.box((0.006, 0.25, 0.028), (2.05 + i * 0.045, 0, 9.372), "lamp", 0.0)                      # cooling fins
    p.box((0.86, 0.30, 0.055), (2.25, 0, 9.33), "lamp", 0.018)
    p.box((0.64, 0.22, 0.014), (2.25, 0, 9.297), "glow", 0.003)


# ---------------------------------------------------------------------------------------------------------------- traffic lights
def head(p, x, z, across=False, fwd=0.0):
    """Three 210 mm lenses (300 mm pitch-ish) with tunnel visors, facing +y, centred on (x, z)."""
    pitch, w, first = 0.355, 0.36, len(p.bm.verts)
    for i, role in enumerate(("lens_r", "lens_a", "lens_g")):
        o = (1 - i) * pitch
        cx, cz = (x + o, z) if across else (x, z + o)
        p.box((pitch - 0.008 if across else w, 0.20, w if across else pitch - 0.008), (cx, -0.02, cz), "head", 0.022)
        p.lathe([(0.152, 0.078), (0.152, 0.094), (0.140, 0.097), (0.140, 0.083)], "head", (cx, 0, cz), p.n(40, 10), axis="y")
        p.lathe([(0.140, 0.082), (0.115, 0.096), (0.07, 0.106), (0, 0.110)], role, (cx, 0, cz), p.n(40, 10), axis="y")
        # visor: open at the bottom, longer at the top
        n, a0, a1 = p.n(28, 7), math.radians(-38), math.radians(218)
        r0, r1, prev, fs = 0.156, 0.161, None, []
        for k in range(n + 1):
            a = a0 + (a1 - a0) * k / n
            L = 0.09 + 0.17 * max(0.0, math.sin(a)) ** 0.7
            c, s = math.cos(a), math.sin(a)
            row = [p.bm.verts.new((cx + r * c, y, cz + r * s)) for r, y in ((r0, 0.075), (r0, 0.08 + L), (r1, 0.08 + L), (r1, 0.075))]
            if prev:
                fs += [p.bm.faces.new((prev[j], row[j], row[j + 1], prev[j + 1])) for j in range(3)]
            prev = row
        p.faces(fs, "head")
        if p.hi:
            for s in (-1, 1):                                                 # door latches
                q = (cx + s * 0.12, 0.03, cz - 0.183) if across else (cx + s * 0.183, 0.03, cz)
                p.box((0.014, 0.03, 0.05), q, "head", 0.003)
    L, H = (3 * pitch, w) if across else (w, 3 * pitch)
    for role, g, y in (("board", 0.13, -0.012), ("border", 0.17, -0.022)):
        p.box((L + 2 * g, 0.006, H + 2 * g), (x, y, z), role, 0.0)
    if fwd:                                                                  # mounted in front of its pole
        p.bm.verts.ensure_lookup_table()
        bmesh.ops.translate(p.bm, verts=p.bm.verts[first:], vec=(0, fwd, 0))


def signal(p, form):
    if form == "post":
        pole(p, "pole", 0.057, 0.057, 3.62)
    else:
        pole(p, "pole", 0.105, 0.078, 6.35)
    if form in ("arm", "across"):
        L, z0, z1 = (7.0, 5.75, 6.12) if form == "arm" else (5.5, 5.55, 6.0)
        p.tube([(0, 0, z0), (0.6, 0, z0 + (z1 - z0) * 0.45), (2.2, 0, z1 - 0.05), (L, 0, z1)], 0.062, 0.036, "pole")
        if p.hi:
            p.lathe([(0.10, z0 - 0.14), (0.12, z0 - 0.13), (0.12, z0 + 0.13), (0.098, z0 + 0.14)], "pole")
            p.bolts(0, 0, z0 + 0.14, 0.108, 6, "steel", 0.008)
    if form == "arm":
        for x in (6.2, 3.6):
            head(p, x, 5.45)
            p.box((0.05, 0.05, 0.16), (x, -0.02, 6.05), "steel", 0.006)
        p.box((1.4, 0.02, 0.32), (2.05, 0.05, 6.32), "blade", 0.004)
    elif form == "across":
        head(p, 4.7, 5.66, True)
        for x in (4.35, 5.05):
            p.box((0.04, 0.04, 0.16), (x, -0.02, 5.90), "steel", 0.005)
    else:
        head(p, 0.0, 2.95, fwd=0.19)
        for z in (2.55, 3.35):
            p.box((0.06, 0.12, 0.05), (0, 0.07, z), "steel", 0.006)
        if form == "both":
            p.tube([(0, 0, 5.95), (0.8, 0, 6.10), (4.2, 0, 6.22)], 0.055, 0.036, "pole")
            head(p, 4.0, 5.52)
            p.box((0.05, 0.05, 0.14), (4.0, -0.02, 6.13), "steel", 0.006)
    if p.hi:                                                                 # push button for people crossing
        r = 0.057 if form == "post" else 0.1
        p.box((0.10, 0.07, 0.21), (0, -r - 0.03, 1.08), "dark", 0.012)
        p.lathe([(0.027, 0), (0.027, -0.012), (0.020, -0.018), (0, -0.019)], "steel", (0, -r - 0.065, 1.05), 24, axis="y")


# ------------------------------------------------------------------------------------------------- hydrants, metro entrances, bins
def hydrant_barrel(p):
    b, c = "hyd_body", "hyd_cap"
    p.lathe([(0.165, 0), (0.165, 0.035), (0.115, 0.045), (0.105, 0.08), (0.10, 0.36), (0.112, 0.42), (0.112, 0.54), (0.105, 0.56)], b)
    p.bolts(0, 0, 0.035, 0.143, 8, "steel", 0.012)
    p.lathe([(0.105, 0.555), (0.148, 0.56), (0.148, 0.59), (0.125, 0.60), (0.12, 0.64), (0.098, 0.70), (0.06, 0.74), (0.03, 0.75), (0.028, 0.755)], c, seg=p.n(48, 10))
    p.bolts(0, 0, 0.59, 0.134, 8, "steel", 0.009)
    p.lathe([(0.03, 0.75), (0.03, 0.80), (0.024, 0.806), (0, 0.806)], c, seg=5)
    for s in (-1, 1):                                                        # hose outlets with pentagon caps
        q = [(0.052, 0.09), (0.052, 0.125), (0.064, 0.128), (0.064, 0.165), (0.05, 0.172), (0.0, 0.172)]
        p.lathe([(r, s * h) for r, h in q], c, (0, 0, 0.47), p.n(32, 8), axis="y")
        p.lathe([(0.02, s * 0.17), (0.02, s * 0.20), (0, s * 0.20)], c, (0, 0, 0.47), 5, axis="y")
    p.lathe([(0.07, 0.09), (0.07, 0.13), (0.086, 0.133), (0.086, 0.18), (0.07, 0.19), (0, 0.19)], c, (0, 0, 0.45), p.n(36, 9), axis="x")
    p.lathe([(0.022, 0.19), (0.022, 0.222), (0, 0.222)], c, (0, 0, 0.45), 5, axis="x")
    if p.hi:
        p.tube([(0.10, 0.09, 0.42), (0.12, 0.14, 0.36), (0.09, 0.165, 0.38), (0.05, 0.15, 0.44)], 0.004, 0.004, "steel", 6)


def hydrant_pillar(p):
    b, c = "hyd_body", "hyd_cap"
    p.lathe([(0.16, 0), (0.16, 0.03), (0.11, 0.045), (0.10, 0.09), (0.095, 0.62), (0.115, 0.65), (0.115, 0.80), (0.10, 0.83)], b)
    p.bolts(0, 0, 0.03, 0.137, 6, "steel", 0.012)
    p.lathe([(0.10, 0.825), (0.125, 0.835), (0.125, 0.86), (0.105, 0.90), (0.06, 0.94), (0.03, 0.95), (0.03, 0.99), (0, 0.992)], c)
    for s in (-1, 1):
        p.lathe([(r, s * h) for r, h in ((0.045, 0.09), (0.045, 0.14), (0.06, 0.145), (0.06, 0.18), (0.045, 0.19), (0, 0.19))], c, (0, 0, 0.72), p.n(32, 8), axis="y")


def metro(p, globe, diamond=False):
    r = "rail"
    p.box((3.4, 1.8, 0.03), (0, 0, 0.02), "dark")
    for y in (-0.95, 0.95):
        p.box((3.55, 0.16, 0.10), (0, y, 0.05), "stone", 0.012)                       # kerb stone
        p.tube([(-1.72, y, 1.06), (1.72, y, 1.06)], 0.030, 0.030, r, smooth=False)
        p.box((3.44, 0.03, 0.035), (0, y, 0.16), r, 0.004)
        p.box((3.44, 0.03, 0.035), (0, y, 0.92), r, 0.004)
        for i in range(p.n(29, 9)):
            x = -1.68 + 3.36 * i / (p.n(29, 9) - 1)
            p.box((0.016 if p.hi else 0.03, 0.016 if p.hi else 0.03, 0.76), (x, y, 0.54), r)
        for x in (-1.72, 0.0, 1.72):
            p.lathe([(0.045, 0.10), (0.045, 0.14), (0.034, 0.16), (0.034, 1.08), (0.048, 1.10), (0.048, 1.13), (0.02, 1.16), (0, 1.17)], r, (x, y, 0), p.n(24, 6))
    if p.hi:                                                                  # treads going down, under the mouth
        for i in range(6):
            p.box((0.05, 1.72, 0.012), (1.5 - i * 0.29, 0, 0.041), "stone", 0.003)
    if globe:
        for x in (-1.72, 1.72):
            p.lathe([(0.055, 1.10), (0.045, 2.42), (0.085, 2.46), (0.10, 2.52), (0.075, 2.55)], r, (x, -0.95, 0))
            p.lathe([(0.235 * math.sin(a), 2.75 - 0.235 * math.cos(a)) for a in [math.pi * (0.1 + 0.9 * i / p.n(18, 5)) for i in range(p.n(18, 5))]] + [(0, 2.985)], "sign_globe", (x, -0.95, 0), p.n(40, 10))
    else:
        p.lathe([(0.075, 0.10), (0.06, 0.16), (0.048, 3.0), (0.03, 3.02)], r, (1.72, -0.95, 0))
        R = Matrix.Rotation(math.pi / 4 if diamond else 0, 3, "X")
        p.box((0.11, 0.72, 0.72), (1.72, -0.95, 3.36), "sign", 0.03, R)
        p.box((0.125, 0.42, 0.42), (1.72, -0.95, 3.36), "sign_face", 0.01, R)


def bin_(p):
    p.lathe([(0.235, 0.05), (0.245, 0.80), (0.0, 0.80)], "dark")                              # liner
    p.lathe([(0.26, 0.0), (0.265, 0.03), (0.25, 0.05)], "bin")
    k = p.n(28, 9)
    for i in range(k):
        a = TAU * i / k
        p.tube(
            [(0.258 * math.cos(a), 0.258 * math.sin(a), 0.04), (0.268 * math.cos(a), 0.268 * math.sin(a), 0.83)], p.n(0.013, 0.05), p.n(0.013, 0.05), "bin", p.n(8, 4), False)
    p.lathe([(0.25, 0.82), (0.29, 0.825), (0.298, 0.85), (0.29, 0.875), (0.215, 0.905), (0.18, 0.90), (0.175, 0.86)], "bin", seg=p.n(48, 10))


SHAPES = {
    "lamp_lantern": lamp_lantern, "lamp_cobra": lamp_cobra, "lamp_curved": lamp_curved, "lamp_flat": lamp_flat,
    **{f"signal_{f}": (lambda p, f=f: signal(p, f)) for f in ("arm", "post", "both", "across")},
    "hydrant_barrel": hydrant_barrel, "hydrant_pillar": hydrant_pillar,
    "metro_globe": lambda p: metro(p, True), "metro_square": lambda p: metro(p, False), "metro_diamond": lambda p: metro(p, False, True), "bin_round": bin_,
}


def build(name, hi):
    p = Part(hi)
    SHAPES[name](p)
    o = p.mesh(name)
    o["triangles"] = sum(len(f.vertices) - 2 for f in o.data.polygons)
    return o


def drop_role(o, role):
    """Remove the faces of a role this city does not use (no backing board, no white border)."""
    i = o.data.materials.find(role)
    if i < 0:
        return
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index == i], context="FACES")
    bm.to_mesh(o.data)
    bm.free()


def finish(city, o):
    """Real materials for Unreal: base colour, roughness, metalness, emission from the shared data file."""
    looks = DATA["roles"]
    f = DATA["cities"][city]
    for i, m in enumerate(o.data.materials):
        if m is None:
            continue
        name = f"MI_{city}_{m.name}"
        n = bpy.data.materials.get(name)
        if n is None:
            col = f["colours"].get(m.name) or looks[m.name].get("col") or [0.2, 0.2, 0.2]
            n = bpy.data.materials.new(name)
            n.use_nodes = True
            b = next(x for x in n.node_tree.nodes if x.type == "BSDF_PRINCIPLED")
            b.inputs["Base Color"].default_value = (*col, 1)
            b.inputs["Roughness"].default_value = looks[m.name]["rough"]
            b.inputs["Metallic"].default_value = looks[m.name]["metal"]
            if looks[m.name].get("glow"):
                b.inputs["Emission Color"].default_value = (*col, 1)
                b.inputs["Emission Strength"].default_value = looks[m.name]["glow"]
        o.data.materials[i] = n


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def export(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True, export_extras=False, export_materials="EXPORT", export_cameras=False, export_lights=False)
    print(f"[furniture] {os.path.relpath(path, ROOT)} {os.path.getsize(path) // 1024} kB")


def shapes_of(city):
    s = DATA["cities"][city]["shapes"]
    return {k: v for k, v in s.items() if v}


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["web"]
    if args[0] == "web":
        reset()
        used = sorted({v for c in DATA["cities"] for v in shapes_of(c).values()})
        for s in used:
            print(f"[furniture] {s}: {build(s, False)['triangles']} triangles")
        export(os.path.join(ROOT, "web", "public", "assets", "kit", "furniture", "furniture.glb"))
        return
    for city in (args[1:] or sorted(DATA["cities"])):
        colours = DATA["cities"][city]["colours"]
        for s in sorted(set(shapes_of(city).values())):
            reset()                                                     # one file per model: one static mesh asset each
            o = build(s, True)
            for role in ("board", "border", "blade"):
                if role not in colours:
                    drop_role(o, role)
            finish(city, o)
            print(f"[furniture] {city} {s}: {o['triangles']} triangles")
            export(os.path.join(ROOT, "ue5", "Import", "Cities", city, "furniture", s + ".glb"))


main()
