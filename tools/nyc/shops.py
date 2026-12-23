#!/usr/bin/env python3
"""The real shops, cafes and restaurants of a city, by kind and place: web/public/assets/cities/<city>/shops.json.

    CITY=paris python3 tools/nyc/shops.py        # needs the city's .osm.pbf (fetch_data.py)

Source: OpenStreetMap (ODbL, credited in CREDITS.md). Only the KIND and the place are kept, never the business's name: names of real shops are
other people's trademarks. {"kinds": [...], "tile": 256, "tiles": {"ix_iy": [[x, y, kind, outdoor seating 0/1], ...]}} in game-frame metres.
facadeLayout.ts gives each one to the shopfront of the nearest street wall; walls without any get a residential ground floor.
"""
import json
import os
import sys

import osmium

import extract as X
import tilelib as tl

KINDS = ["cafe", "restaurant", "bar", "fastfood", "bakery", "grocery", "pharmacy", "fashion", "beauty", "books", "florist", "bank", "hotel", "electronics", "home", "office", "closed"]
AMENITY = {"cafe": "cafe", "ice_cream": "cafe", "restaurant": "restaurant", "food_court": "restaurant", "bar": "bar", "pub": "bar", "biergarten": "bar", "nightclub": "bar", "fast_food": "fastfood",
           "pharmacy": "pharmacy", "clinic": "pharmacy", "dentist": "office", "doctors": "office", "veterinary": "pharmacy", "bank": "bank", "bureau_de_change": "bank", "post_office": "bank", "library": "books",
           "cinema": "hotel", "theatre": "hotel", "driving_school": "office", "internet_cafe": "electronics"}
SHOP = {"bakery": "bakery", "pastry": "bakery", "confectionery": "bakery", "chocolate": "bakery", "coffee": "cafe", "tea": "cafe",
        "supermarket": "grocery", "convenience": "grocery", "greengrocer": "grocery", "butcher": "grocery", "cheese": "grocery", "deli": "grocery", "seafood": "grocery", "wine": "grocery", "alcohol": "grocery",
        "beverages": "grocery", "food": "grocery", "health_food": "grocery", "general": "grocery", "variety_store": "grocery", "kiosk": "grocery", "newsagent": "books", "tobacco": "books",
        "chemist": "pharmacy", "medical_supply": "pharmacy", "optician": "pharmacy", "hearing_aids": "pharmacy",
        "clothes": "fashion", "shoes": "fashion", "boutique": "fashion", "fashion_accessories": "fashion", "bag": "fashion", "jewelry": "fashion", "watches": "fashion", "department_store": "fashion", "tailor": "fashion",
        "leather": "fashion", "fabric": "fashion", "second_hand": "fashion", "charity": "fashion", "sports": "fashion", "outdoor": "fashion", "gift": "fashion", "toys": "fashion",
        "hairdresser": "beauty", "beauty": "beauty", "cosmetics": "beauty", "perfumery": "beauty", "massage": "beauty", "tattoo": "beauty", "hairdresser_supply": "beauty",
        "books": "books", "stationery": "books", "comics": "books", "music": "books", "art": "books", "copyshop": "books", "antiques": "home", "florist": "florist", "garden_centre": "florist",
        "electronics": "electronics", "computer": "electronics", "mobile_phone": "electronics", "hifi": "electronics", "video_games": "electronics", "camera": "electronics", "photo": "electronics", "appliance": "electronics",
        "furniture": "home", "interior_decoration": "home", "houseware": "home", "kitchen": "home", "bed": "home", "carpet": "home", "lighting": "home", "hardware": "home", "doityourself": "home", "bicycle": "home", "frame": "home",
        "travel_agency": "office", "estate_agent": "office", "laundry": "office", "dry_cleaning": "office", "vacant": "closed"}
TOURISM = {"hotel": "hotel", "hostel": "hotel", "guest_house": "hotel", "gallery": "books", "museum": "books"}


def kind_of(t):
    if t.get("disused:shop") or t.get("disused:amenity"):
        return "closed"
    a, s, u = t.get("amenity"), t.get("shop"), t.get("tourism")
    if s and s != "no":
        return SHOP.get(s, "home" if s not in ("car", "car_repair", "car_parts", "tyres", "mall") else "office")
    if a in AMENITY:
        return AMENITY[a]
    if u in TOURISM:
        return TOURISM[u]
    if t.get("office") and t.get("office") != "no":
        return "office"
    return None


class Shops(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.rows, self.levels = [], 0

    def add(self, t, lon, lat):
        k = kind_of(t)
        if k is None or not X.inside(lat, lon):
            return
        lv = (t.get("level") or "0").replace(",", ";").split(";")
        if "0" not in [v.strip() for v in lv] and t.get("level"):       # upstairs or in the basement: not on the street
            self.levels += 1
            return
        self.rows.append((lon, lat, KINDS.index(k), 1 if t.get("outdoor_seating") not in (None, "no") else 0))

    def node(self, n):
        if len(n.tags) and n.location.valid():
            self.add(n.tags, n.location.lon, n.location.lat)

    def way(self, w):
        if not len(w.tags) or kind_of(w.tags) is None:
            return
        p = [(n.location.lon, n.location.lat) for n in w.nodes if n.location.valid()]
        if len(p) > 1:
            p = p[:-1] if p[0] == p[-1] else p
            self.add(w.tags, sum(a for a, _ in p) / len(p), sum(b for _, b in p) / len(p))


def main():
    h = Shops()
    h.apply_file(os.path.join(tl.D, tl.CITY["pbf"]), locations=True, idx="flex_mem")
    tiles, have = {}, {f.split(".")[0] for f in os.listdir(tl.OUT_TILES) if f.endswith(".bld.glb")}
    seen = {}
    for (lon, lat, k, o), (x, y) in zip(h.rows, X.xy([r[0] for r in h.rows], [r[1] for r in h.rows])):
        key = tl.tile_name(*tl.tile_of(x, y))
        if key in have and (k, round(x / 3), round(y / 3)) not in seen:
            seen[(k, round(x / 3), round(y / 3))] = 1
            tiles.setdefault(key, []).append([round(x, 1), round(y, 1), k, o])
    out = os.path.join(os.path.dirname(tl.OUT_TILES.rstrip("/")), "shops.json")
    json.dump({"source": "OpenStreetMap contributors, ODbL", "tile": 256, "kinds": KINDS, "tiles": dict(sorted(tiles.items()))}, open(out, "w"), separators=(",", ":"))
    n = [0] * len(KINDS)
    for r in tiles.values():
        for q in r:
            n[q[2]] += 1
    print(f"{tl.CITY_ID}: {sum(n)} shops in {len(tiles)} of {len(have)} tiles, {h.levels} not at street level, {os.path.getsize(out) // 1024} kB; " + " ".join(f"{k}:{c}" for k, c in zip(KINDS, n) if c))


if __name__ == "__main__":
    sys.exit(main())
