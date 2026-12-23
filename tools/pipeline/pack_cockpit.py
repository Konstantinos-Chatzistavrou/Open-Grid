"""
Apache-2.0 - Open Grid. Runs the cockpit step (car_cockpit.py) on a car that already ships, one the fleet build does not make:
  python3 tools/pipeline/pack_cockpit.py car_id [car_id...]
"""
import json
import os
import subprocess
import sys
import tempfile

import fetch_and_build_sketchfab_fleet as F


def one(cid):
    vp = os.path.join(F.DATA_CARS_DIR, f"{cid}.visual.json"); vis = json.load(open(vp)); glb = os.path.join(F.REPO, "web/public", vis["model"].replace("res://", "")); gt = F.find_gltf_transform()
    if "cockpit" in vis:
        print(cid, "has a cockpit already: restore the file from git first"); return
    with tempfile.TemporaryDirectory() as t:
        a, b, c = (os.path.join(t, x) for x in ("a.glb", "b.glb", "c.json")); q = dict(check=True, stdout=subprocess.DEVNULL)
        subprocess.run(gt + ["copy", glb, a], **q)
        subprocess.run([F.find_blender(), "-b", "--factory-startup", "-P", os.path.join(os.path.dirname(F.BLENDER_SCRIPT), "car_cockpit.py"), "--", cid, a, b, c], **q)
        subprocess.run(gt + ["prune", b, a], **q); subprocess.run(gt + ["meshopt", a, glb, "--level", "high"], **q); vis["cockpit"] = json.load(open(c))
    open(vp, "w").write(F.dump(vis)); print(cid, "ok,", os.path.getsize(glb) // 1024, "KB")


for cid in sys.argv[1:]:
    one(cid)
