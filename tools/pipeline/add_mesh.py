#!/usr/bin/env python3
"""Append plain meshes to a shipped GLB without touching what is in it (no decode, no second quantization).
add_mesh.py car.glb parts.json [material]      parts.json: [{"name", "P": [[x,y,z]..], "N": [[..]..], "I": [[a,b,c]..]}] in the scene's own axes
A part whose name is there already is replaced. The material is taken from the file by name, or added as plain dark glass."""
import json, struct, sys

def main(path, parts, mat='glass'):
    b = open(path, 'rb').read(); n = struct.unpack('<I', b[12:16])[0]; g = json.loads(b[20:20 + n]); o = 20 + n; ln = struct.unpack('<I', b[o:o + 4])[0]; bin_ = bytearray(b[o + 8:o + 8 + ln])[:g['buffers'][0]['byteLength']]
    mi = next((i for i, m in enumerate(g['materials']) if m.get('name') == mat), None)
    if mi is None: mi = len(g['materials']); g['materials'].append({'name': mat, 'alphaMode': 'BLEND', 'pbrMetallicRoughness': {'baseColorFactor': [0.02, 0.03, 0.05, 0.64], 'metallicFactor': 0, 'roughnessFactor': 0.05}})
    def acc(data, comp, typ, count, target, **kw):
        while len(bin_) % 4: bin_.append(0)
        g['bufferViews'].append({'buffer': 0, 'byteOffset': len(bin_), 'byteLength': len(data), 'target': target}); bin_.extend(data)
        g['accessors'].append({'bufferView': len(g['bufferViews']) - 1, 'componentType': comp, 'count': count, 'type': typ, **kw}); return len(g['accessors']) - 1
    scene = g['scenes'][g.get('scene', 0)]['nodes']
    for p in json.load(open(parts)):
        P, N, I = p['P'], p['N'], p['I']; flat = [i for t in I for i in t]; assert len(P) < 65536 and max(flat) < len(P)
        a = {'POSITION': acc(struct.pack(f'<{len(P) * 3}f', *[c for v in P for c in v]), 5126, 'VEC3', len(P), 34962, min=[min(v[k] for v in P) for k in range(3)], max=[max(v[k] for v in P) for k in range(3)]), 'NORMAL': acc(struct.pack(f'<{len(N) * 3}f', *[c for v in N for c in v]), 5126, 'VEC3', len(N), 34962)}
        mesh = {'name': p['name'], 'primitives': [{'attributes': a, 'indices': acc(struct.pack(f'<{len(flat)}H', *flat), 5123, 'SCALAR', len(flat), 34963), 'material': mi}]}; g['meshes'].append(mesh)
        old = next((i for i in scene if g['nodes'][i].get('name') == p['name']), None)
        if old is not None: g['nodes'][old]['mesh'] = len(g['meshes']) - 1
        else: g['nodes'].append({'name': p['name'], 'mesh': len(g['meshes']) - 1}); scene.append(len(g['nodes']) - 1)
    while len(bin_) % 4: bin_.append(0)
    g['buffers'][0]['byteLength'] = len(bin_); j = json.dumps(g, separators=(',', ':'), ensure_ascii=False).encode(); j += b' ' * (-len(j) % 4)
    open(path, 'wb').write(b'glTF' + struct.pack('<II', 2, 28 + len(j) + len(bin_)) + struct.pack('<I', len(j)) + b'JSON' + j + struct.pack('<I', len(bin_)) + b'BIN\0' + bytes(bin_))
    print(path.split('/')[-1], len(b), '->', 28 + len(j) + len(bin_))

if __name__ == '__main__': main(*sys.argv[1:])
