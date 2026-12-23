#!/usr/bin/env python3
"""The shipped maps have their rivers: python3 tools/nyc/test_water.py  (~5 s, needs only the files in the repository).
(The Thames was missing from London, and most of the Yarra from Melbourne, until December 2026.)"""
import json, os, struct, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
CITIES = json.load(open(os.path.join(HERE, "cities.json"))); ROOT = os.path.dirname(os.path.dirname(HERE))
# (place, lat, lon) in the middle of the water; the tile there has to draw water
RIVERS = {"london": [("Thames, Westminster", 51.5010, -0.1232), ("Thames, Waterloo", 51.5085, -0.1172), ("Thames, Bankside", 51.5095, -0.0985), ("Thames, Tower", 51.5060, -0.0790)],
          "melbourne": [("Yarra, Southbank", -37.8202, 144.9640)], "paris": [("Seine, Ile de la Cite", 48.8585, 2.3430)], "berlin": [("Spree, Museum Island", 52.5190, 13.4020)],
          "chicago": [("Chicago River", 41.8880, -87.6280)], "singapore": [("Marina Bay", 1.2850, 103.8570)], "amsterdam": [("IJ behind the station", 52.3815, 4.9000)]}


def materials(path):
    with open(path, "rb") as f:
        head = f.read(20); j = json.loads(f.read(struct.unpack("<I", head[12:16])[0]))
    return {m["name"] for m in j["materials"]}


class Water(unittest.TestCase):
    def test_rivers_are_drawn(self):
        from pyproj import Transformer
        for city, places in RIVERS.items():
            la, lo = CITIES[city]["origin"]; tr = Transformer.from_crs("EPSG:4326", f"+proj=tmerc +lat_0={la} +lon_0={lo} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m", always_xy=True)
            for name, lat, lon in places:
                x, y = tr.transform(lon, lat); f = os.path.join(ROOT, CITIES[city]["out"], f"{int(x // 256)}_{int(y // 256)}.ground.glb")
                with self.subTest(city=city, place=name):
                    self.assertTrue(os.path.exists(f), f); self.assertIn("water", materials(f))

    def test_a_river_longer_than_the_city_is_kept(self):
        os.environ["CITY"] = "london"
        import extract
        s, w, n, e = extract.BBOX; mid = (s + n) / 2
        band = [(w - 1, mid), (e + 1, mid), (e + 1, mid + .002), (w - 1, mid + .002), (w - 1, mid)]      # no corner of it lies in the city
        got = extract.in_box(band, []); self.assertEqual(len(got), 1); self.assertGreater(len(got[0][0]), 3)
        self.assertEqual(extract.in_box([(p[0], p[1] + 5) for p in band], []), [])


if __name__ == "__main__":
    unittest.main()
