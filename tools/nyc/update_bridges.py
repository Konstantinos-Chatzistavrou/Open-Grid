#!/usr/bin/env python3
"""Put the bridge decks of a city that is already built at their right height (terrain._bake_bridges on the stored terrain, no elevation download).

    CITY=paris python3 tools/nyc/update_bridges.py [--dry]     # -> derived/terrain.npz, the city's terrain.bin; prints the tiles whose ground changed"""
import os, sys

import numpy as np

import terrain
import tilelib as tl

if __name__ == "__main__":
    if not terrain.ENABLED: print(tl.CITY_ID, "is flat"); print("TILES="); sys.exit()
    d = dict(np.load(terrain.PATH)); h = d["h"].astype(float); old = h.copy(); x0, y0, st = float(d["x0"]), float(d["y0"]), float(d["step"])
    n = terrain._bake_bridges(h, x0, y0); s = float(d.get("scale", 0.01)); q = np.abs(h - old) > .02; J, I = np.where(q); T = set()
    for i, j in zip(I, J):
        for a in (-1, 1):
            for b in (-1, 1): T.add(tl.tile_of(x0 + (i + a) * st, y0 + (j + b) * st))
    T = sorted(t for t in T if os.path.exists(os.path.join(tl.OUT_TILES, f"{t[0]}_{t[1]}.ground.glb")))
    print(tl.CITY_ID, n, "decks;", int(q.sum()), "grid points raised, by up to", round(float((h - old).max()), 2), "m;", len(T), "tiles"); print("TILES=" + ";".join(f"{i},{j}" for i, j in T))
    if "--dry" not in sys.argv and len(T):
        d["h"] = h.astype(np.float32); np.savez_compressed(terrain.PATH, **d); terrain._G = None; print(terrain.export_bin(tl.OUT_TILES))
