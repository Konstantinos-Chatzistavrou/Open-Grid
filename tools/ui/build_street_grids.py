#!/usr/bin/env python3
"""The street grid of every city for the menus: web/public/ui/grids/<id>.json, drawn from the city's own map.json.

    python3 tools/ui/build_street_grids.py [city ...]

Format (docs/ui_design.md): integers, y down, 1000 wide. Roads are joined into long strokes, simplified, and sorted main
roads first, so that a drawing that stops half way still shows the city.
"""
import json
import math
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
PUB = ROOT / 'web' / 'public'
OUT = PUB / 'ui' / 'grids'
MAX_BYTES = 60_000
CLASS = {'motorway': 0, 'trunk': 0, 'primary': 0, 'secondary': 0, 'tertiary': 1, 'residential': 1, 'unclassified': 1, 'living_street': 2, 'service': 2,
         'pedestrian': 2, 'track': 2}


def tiles_of(city):
    return PUB / 'assets' / ('nyc' if city == 'nyc' else f'cities/{city}') / 'tiles'


def simplify(p, eps):
    """Douglas-Peucker."""
    if len(p) < 3:
        return p
    keep, stack = {0, len(p) - 1}, [(0, len(p) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = p[a], p[b]
        dx, dy = bx - ax, by - ay
        n = math.hypot(dx, dy)
        best, at = eps, -1
        for i in range(a + 1, b):
            x, y = p[i]
            d = abs((x - ax) * dy - (y - ay) * dx) / n if n > 1e-6 else math.hypot(x - ax, y - ay)
            if d > best:
                best, at = d, i
        if at > 0:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [p[i] for i in sorted(keep)]


def strokes(edges, nodes):
    """Edges of one class joined end to end where they run on straight ahead."""
    at = {}
    for i, e in enumerate(edges):
        for n in (e['a'], e['b']):
            at.setdefault(n, []).append(i)
    pts = [[nodes[e['a']], *e.get('pts', []), nodes[e['b']]] for e in edges]
    used = [False] * len(edges)

    def go_on(line, node):
        while True:
            (x0, y0), (x1, y1) = line[-2], line[-1]
            best, turn = -1, math.cos(math.radians(40))
            for i in at[node]:
                if used[i]:
                    continue
                q = pts[i] if edges[i]['a'] == node else pts[i][::-1]
                ux, uy, vx, vy = x1 - x0, y1 - y0, q[1][0] - q[0][0], q[1][1] - q[0][1]
                c = (ux * vx + uy * vy) / ((math.hypot(ux, uy) * math.hypot(vx, vy)) or 1)
                if c > turn:
                    best, turn = i, c
            if best < 0:
                return
            used[best] = True
            e = edges[best]
            line += (pts[best] if e['a'] == node else pts[best][::-1])[1:]
            node = e['b'] if e['a'] == node else e['a']

    out = []
    for i in sorted(range(len(edges)), key=lambda i: -edges[i]['len']):
        if used[i]:
            continue
        used[i] = True
        line = list(pts[i])
        go_on(line, edges[i]['b'])
        line.reverse()
        go_on(line, edges[i]['a'])
        out.append(line)
    return out


def length(p):
    return sum(math.dist(p[i], p[i + 1]) for i in range(len(p) - 1))


def build(city):
    tiles = tiles_of(city)
    m = json.loads((tiles / 'map.json').read_text())
    route = json.loads((PUB / 'data' / 'tracks' / f'{city}_route.json').read_text())['samples']
    nodes, edges = m['nodes'], [e for e in m['edges'] if e['a'] != e['b'] or e.get('pts')]
    xs, ys = [n[0] for n in nodes], [n[1] for n in nodes]
    x0, y1 = min(xs), max(ys)
    k = 1000 / max(max(xs) - x0, 1)
    # a city much taller than wide (Manhattan) keeps its shape: the width stays 1000 by definition of the format
    fit = lambda p: [((x - x0) * k, (y1 - y) * k) for x, y in p]
    size = [1000, round((y1 - min(ys)) * k)]
    # a dual carriageway is two edges: half of its one-way length counts towards the kilometres of street
    km = sum(e['len'] * (0.5 if e.get('oneway') and e['hw'] in ('motorway', 'trunk') else 1) for e in edges) / 1000
    by = {0: [], 1: [], 2: []}
    for e in edges:
        by[CLASS.get(e['hw'].replace('_link', ''), 1)].append(e)
    lines = {c: [fit(p) for p in strokes(by[c], nodes)] for c in by}
    flat = lambda p: [round(v) for q in p for v in q]
    water = []
    areas = tiles / 'areas.json'
    if areas.exists():
        for w in json.loads(areas.read_text())['water']:
            r = w['r'][0]
            p = fit(list(zip(r[::2], r[1::2])))
            if len(p) > 3 and abs(sum(p[i - 1][0] * p[i][1] - p[i][0] * p[i - 1][1] for i in range(len(p)))) / 2 > 60:
                water.append(flat(simplify(p, 1.2)))
    unit = max(1.0, size[1] / 1400)
    eps, short = 0.7 * unit, 4.0
    while True:
        roads = []
        for c in by:
            for p in sorted(lines[c], key=length, reverse=True):
                if length(p) >= short * (1 if c else 0.5):
                    roads.append([c, flat(simplify(p, eps))])
        out = {'v': 1, 'id': city, 'km': round(km), 'size': size, 'roads': roads, 'route': flat(simplify(fit([(s['x'], s['y']) for s in route]), 0.6)), 'water': water}
        text = json.dumps(out, separators=(',', ':'))
        if len(text) < MAX_BYTES:
            break
        eps, short = eps * 1.15, short * 1.25
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f'{city}.json').write_text(text)
    print(f'{city:13} {out["km"]:5} km  {size[1]:5} high  {len(roads):5} strokes  {len(text) // 1024:3} KB  (shortest {short:.1f}, tolerance {eps:.2f})')


if __name__ == '__main__':
    cities = sys.argv[1:] or sorted(p.name[:-len('_route.json')] for p in (PUB / 'data' / 'tracks').glob('*_route.json') if (tiles_of(p.name[:-len('_route.json')]) / 'map.json').exists())
    for c in cities:
        build(c)
