#!/usr/bin/env python3
"""Add the areas (rivers, parks, squares) of a city's map file that its derived data lacks, without extracting the whole city again.

    CITY=london python3 tools/nyc/update_areas.py [--dry]     # -> derived/areas.ndjson, derived/water_levels.json; prints the tiles to rebuild

Then: ground.py, buildings.py and props.py with --tiles="<those>", and build_index.py."""
import json, os, sys

import osmium
from shapely.geometry import Polygon, box

import extract as X
import terrain
import tilelib as tl

KEYS = ("leisure", "landuse", "natural", "amenity", "place", "highway", "man_made", "waterway")


class Rows(list):
    def write(self, line): self.append(json.loads(line))


def main(dry):
    path = os.path.join(X.OUT, "areas.ndjson"); have = {json.loads(l)["id"] for l in open(path)}
    rows = Rows(); h = X.Handler({"areas": rows}); osm_b = X.CITY.get("buildings") != "nyc_footprints"
    fp = osmium.FileProcessor(os.path.join(X.D, X.CITY["pbf"])).with_areas(osmium.filter.KeyFilter(*KEYS)).with_filter(osmium.filter.EntityFilter(osmium.osm.AREA)).with_filter(osmium.filter.KeyFilter(*KEYS))
    for a in fp:
        if a.orig_id() not in have and not (osm_b and (a.tags.get("building") or a.tags.get("building:part"))): h.area(a)
    tiles, km2 = set(), {}
    for r in rows:
        P = Polygon(r["rings"][0], r["rings"][1:]).buffer(0); km2[r["kind"]] = km2.get(r["kind"], 0) + P.area / 1e6
        x0, y0, x1, y1 = P.buffer(8).bounds; (i0, j0), (i1, j1) = tl.tile_of(x0, y0), tl.tile_of(x1, y1)
        for i in range(i0, i1 + 1):
            for j in range(j0, j1 + 1):
                if P.buffer(8).intersects(box(*tl.tile_bounds(i, j))): tiles.add((i, j))
    shipped = sorted(t for t in tiles if os.path.exists(os.path.join(tl.OUT_TILES, f"{t[0]}_{t[1]}.ground.glb")))
    print(X.CITY_ID, "missing areas", len(rows), {k: round(v, 2) for k, v in km2.items()}, "km2;", len(shipped), "shipped tiles")
    for r in sorted(rows, key=lambda r: -Polygon(r["rings"][0]).area)[:6]: print("   ", r["kind"], r["id"], r["name"], round(Polygon(r["rings"][0]).area), "m2")
    print("TILES=" + ";".join(f"{i},{j}" for i, j in shipped))
    if dry or not rows: return
    with open(path, "a") as f: f.writelines(json.dumps(r) + "\n" for r in rows)
    if os.path.exists(terrain.WATER_PATH):      # the level of each new water, from the terrain that is there
        import numpy as np
        d = np.load(terrain.PATH); old = json.load(open(terrain.WATER_PATH)); known = {str(w["id"]) for w in old}
        new = [w for w in terrain._water_levels(d["h"].astype(float), float(d["x0"]), float(d["y0"])) if str(w["id"]) not in known]
        json.dump(old + new, open(terrain.WATER_PATH, "w"), separators=(",", ":")); print("water levels added:", [(w["id"], w["level"]) for w in new][:8])


if __name__ == "__main__":
    main("--dry" in sys.argv)
