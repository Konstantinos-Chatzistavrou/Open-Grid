"""
Apache-2.0 - Open Grid. Moves triangles of a GLB into new nodes, or drops them, without touching anything else (materials,
textures and vertex data stay byte for byte). Triangles are named by their centre point in scene space.
Vertex data must be plain (no meshopt / Draco): gltf-transform copy first.
"""
import json
import struct

import numpy as np

T = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
N = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read(p):
    b = open(p, "rb").read(); n = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + n]); o = 20 + n
    return j, bytearray(b[o + 8:o + 8 + struct.unpack("<I", b[o:o + 4])[0]])


def write(p, j, d):
    while len(d) % 4:
        d += b"\0"
    j["buffers"] = [{"byteLength": len(d)}]; t = json.dumps(j, separators=(",", ":")).encode(); t += b" " * (-len(t) % 4)
    open(p, "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(t) + len(d)) + struct.pack("<I4s", len(t), b"JSON") + t + struct.pack("<I4s", len(d), b"BIN\0") + bytes(d))


def array(j, d, i):
    a = j["accessors"][i]; v = j["bufferViews"][a["bufferView"]]; ty = np.dtype(T[a["componentType"]]); n = N[a["type"]]; o = v.get("byteOffset", 0) + a.get("byteOffset", 0); st = v.get("byteStride") or ty.itemsize * n
    raw = np.frombuffer(bytes(d[o:o + st * (a["count"] - 1) + ty.itemsize * n]), np.uint8); ix = np.arange(a["count"])[:, None] * st + np.arange(ty.itemsize * n)
    x = raw[ix].copy().view(ty).reshape(a["count"], n)
    if a.get("normalized"):
        x = np.maximum(x / np.iinfo(ty).max, -1)
    return x


def matrix(n):
    if "matrix" in n:
        return np.array(n["matrix"], float).reshape(4, 4).T
    M = np.eye(4); x, y, z, w = n.get("rotation", (0, 0, 0, 1))
    M[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * np.array(n.get("scale", (1, 1, 1)))
    M[:3, 3] = n.get("translation", (0, 0, 0)); return M


def key(c):
    q = np.round(np.asarray(c, float) / 1e-3).astype(np.int64); return (q[:, 0] << 42) + (q[:, 1] << 21) + q[:, 2]


def apply(src, dst, picks):
    """picks = {new node name: (n,3) triangle centres}; the name '' drops them. Returns {name: triangles found}"""
    j, d = read(src); names = list(picks); found = {n: 0 for n in names}; look = {}
    for i, n in enumerate(names):               # a centre may fall either side of a grid line: enter all neighbours
        c = np.asarray(picks[n], float).reshape(-1, 3)
        for o in np.stack(np.meshgrid(*[(-.4e-3, .4e-3)] * 3), -1).reshape(-1, 3):
            for k in key(c + o).tolist():
                look.setdefault(k, i)
    ks = np.array(sorted(look), np.int64); vs = np.array([look[k] for k in ks.tolist()], np.int64)

    def add(ix):
        while len(d) % 4:
            d.append(0)
        o = len(d); d.extend(ix.astype(np.uint32).tobytes()); j["bufferViews"].append({"buffer": 0, "byteOffset": o, "byteLength": ix.size * 4, "target": 34963}); j["accessors"].append({"bufferView": len(j["bufferViews"]) - 1, "componentType": 5125, "count": int(ix.size), "type": "SCALAR"})
        return len(j["accessors"]) - 1

    def walk(i, M):
        n = j["nodes"][i]; M = M @ matrix(n)
        for c in list(n.get("children", [])):
            walk(c, M)
        if "mesh" not in n:
            return
        mesh = j["meshes"][n["mesh"]]; new = {}; keep = []
        for pr in mesh["primitives"]:
            P = array(j, d, pr["attributes"]["POSITION"]) @ M[:3, :3].T + M[:3, 3]; ix = (array(j, d, pr["indices"]).ravel() if "indices" in pr else np.arange(len(P))).reshape(-1, 3); k = key(P[ix].mean(1)); at = np.minimum(np.searchsorted(ks, k), len(ks) - 1); hit = ks[at] == k; who = np.where(hit, vs[at], -1)
            for w in np.unique(who[hit]):
                t = ix[who == w]; found[names[w]] += len(t)
                if names[w]:
                    q = json.loads(json.dumps(pr)); q["indices"] = add(t); new.setdefault(names[w], []).append(q)
            if hit.all() and len(ix):
                continue
            if hit.any():
                pr["indices"] = add(ix[~hit])
            keep.append(pr)
        for name, prs in new.items():
            j["meshes"].append({"name": name, "primitives": prs}); x = {k: n[k] for k in ("matrix", "translation", "rotation", "scale") if k in n}; x.update(name=name, mesh=len(j["meshes"]) - 1); j["nodes"].append(x); par = next((p for p in j["nodes"] if i in p.get("children", [])), None)
            (par["children"] if par else j["scenes"][j.get("scene", 0)]["nodes"]).append(len(j["nodes"]) - 1)
        mesh["primitives"] = keep
        if not keep:
            n.pop("mesh")

    for r in list(j["scenes"][j.get("scene", 0)]["nodes"]):
        walk(r, np.eye(4))
    write(dst, j, d)
    return found
