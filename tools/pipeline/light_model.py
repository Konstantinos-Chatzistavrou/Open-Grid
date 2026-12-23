"""
Apache-2.0 - Open Grid. The lighter copy of a car (_lod1: opponents, online players), made from the full model that ships.
  python3 tools/pipeline/light_model.py car ...
The first step writes plain floats (-noq): gltf-transform quantizes them itself, and quantizing twice flattened the body to a point.
"""
import os
import pathlib
import subprocess
import sys
import tempfile

import fetch_and_build_sketchfab_fleet as fleet

CARS = pathlib.Path(__file__).resolve().parents[2] / "web/public/assets/cars/v5"


def lod1(car):
    hero = CARS / f"{car}_hero.glb"; gt = fleet.find_gltf_transform(); env = {**os.environ, "PATH": fleet.ktx_dir() + os.pathsep + os.environ["PATH"]}
    with tempfile.TemporaryDirectory() as d:
        t = [f"{d}/{i}.glb" for i in range(5)]
        run = lambda a: subprocess.run(a, check=True, env=env, stdout=subprocess.DEVNULL)
        run([fleet.find_gltfpack(), "-i", str(hero), "-o", t[0], "-si", f"{min(0.42, 31000 / max(1, fleet.glb_tris(str(hero)))):.3f}", "-kn", "-km", "-noq"])
        run(gt + ["resize", t[0], t[1], "--width", "512", "--height", "512"])
        run(gt + ["png", t[1], t[2], "--formats", "*"])            # the etc1s step skips WebP
        run(gt + ["etc1s", t[2], t[3]])
        run(gt + ["meshopt", t[3], str(CARS / f"{car}_lod1.glb"), "--level", "high"])


if __name__ == "__main__":
    for c in sys.argv[1:]:
        lod1(c); print(c, os.path.getsize(CARS / f"{c}_lod1.glb") // 1024, "KB")
