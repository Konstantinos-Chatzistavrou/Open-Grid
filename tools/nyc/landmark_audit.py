#!/usr/bin/env python3
"""Which real landmarks and attractions stand in each city's built area, and how the game shows them.

    python3 tools/nyc/landmark_audit.py --city paris        # 1. every OSM object with a Wikidata id and a sight-like tag -> data/<city>_sights.json
    python3 tools/nyc/landmark_audit.py --fame              # 2. number of Wikipedia languages per Wikidata id (how famous: a figure, not an opinion)
    python3 tools/nyc/landmark_audit.py --report [--top 25] # 3. docs/landmark_audit.md: the most famous ones per city and what stands there

"shows": model = built from its real shape (landmarks3d.py / a GLB); parts = OSM 3D parts; block = extruded footprint only; none = nothing.
"""
import argparse, collections, json, math, os, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(ROOT, "assets_source", "downloads", "cities", "_sights")
CITIES = {k: v for k, v in json.load(open(os.path.join(HERE, "cities.json"))).items() if not k.startswith("_")}
TOUR = {"attraction", "museum", "viewpoint", "artwork", "gallery", "zoo", "theme_park", "aquarium"}
AMEN = {"place_of_worship", "theatre", "fountain", "arts_centre", "townhall", "courthouse", "library", "marketplace", "clock", "university", "parliament", "conference_centre"}


def sight(t):
    if "wikidata" not in t:
        return None
    if t.get("tourism") in TOUR: return "tourism=" + t["tourism"]
    if "historic" in t and t["historic"] not in ("yes", "tomb", "boundary_stone", "milestone"): return "historic=" + t["historic"]
    if t.get("amenity") in AMEN: return "amenity=" + t["amenity"]
    if t.get("man_made") in ("tower", "bridge", "obelisk", "lighthouse", "pier", "windmill", "observatory"): return "man_made=" + t["man_made"]
    if t.get("leisure") in ("stadium", "park", "garden"): return "leisure=" + t["leisure"]
    if t.get("place") == "square" or t.get("highway") == "pedestrian" and "area" in t: return "square"
    if t.get("railway") == "station" and "building" in t or t.get("building") == "train_station": return "station"
    if "building" in t and t["building"] != "no": return "building"
    return None


def collect(city):
    import osmium
    from osmium.filter import IdFilter, KeyFilter
    c = CITIES[city]; base = os.path.join(ROOT, c["data"]); pbf = os.path.join(base, c["pbf"])
    S, W, N, E = c["area"]; got, ways, rels = [], {}, {}
    for o in osmium.FileProcessor(pbf).with_filter(KeyFilter("wikidata")):
        t = {k.k: k.v for k in o.tags}; s = sight(t)
        if not s:
            continue
        r = {"wd": t["wikidata"].split(";")[0], "name": t.get("name:en") or t.get("name", ""), "local": t.get("name", ""), "why": s, "h": t.get("height"), "building": t.get("building"), "wp": "wikipedia" in t}
        if o.is_node():
            r["ll"] = [o.location.lat, o.location.lon]; got.append(r)
        elif o.is_way():
            ways.setdefault(o.nodes[0].ref, []).append(r); got.append(r)
        else:
            m = next((m.ref for m in o.members if m.type == "w"), None)
            if m: rels.setdefault(m, []).append(r); got.append(r)
    if rels:
        for w in osmium.FileProcessor(pbf, osmium.osm.WAY).with_filter(IdFilter(rels.keys())):
            ways.setdefault(w.nodes[0].ref, []).extend(rels[w.id])
    for n in osmium.FileProcessor(pbf, osmium.osm.NODE).with_filter(IdFilter(ways.keys())):
        for r in ways[n.id]: r["ll"] = [n.location.lat, n.location.lon]
    seen, res = set(), []
    for r in got:
        if "ll" in r and S <= r["ll"][0] <= N and W <= r["ll"][1] <= E and r["wd"] not in seen:
            seen.add(r["wd"]); res.append(r)
    os.makedirs(OUT, exist_ok=True); json.dump(res, open(os.path.join(OUT, city + ".json"), "w"), ensure_ascii=False)
    print(city, len(res), "sights with a Wikidata id in the built area", flush=True)


def fame():
    path = os.path.join(OUT, "fame.json"); F = json.load(open(path)) if os.path.exists(path) else {}
    ids = sorted({r["wd"] for c in CITIES if os.path.exists(os.path.join(OUT, c + ".json")) for r in json.load(open(os.path.join(OUT, c + ".json")))
                  if r["wp"] or r["why"] in ("tourism=attraction", "tourism=museum", "tourism=viewpoint")} - set(F))
    ids = [i for i in ids if i[:1] == "Q" and i[1:].isdigit()]
    for k in range(0, len(ids), 50):
        q = urllib.parse.urlencode({"action": "wbgetentities", "ids": "|".join(ids[k:k + 50]), "props": "sitelinks|labels", "languages": "en", "format": "json"})
        for a in range(4):
            try:
                d = json.load(urllib.request.urlopen(urllib.request.Request("https://www.wikidata.org/w/api.php?" + q, headers={"User-Agent": "landmark-audit/1.0"}), timeout=40)); break
            except Exception as e:     # 429: the server says how long to wait
                w = int(getattr(e, "headers", None) and e.headers.get("Retry-After") or 0) or 20 * (a + 1); print("wait", w, e, flush=True); time.sleep(w)
        else:
            break
        for i, e in d.get("entities", {}).items():
            F[i] = [sum(1 for s in e.get("sitelinks", {}) if s.endswith("wiki") and s != "commonswiki"), e.get("labels", {}).get("en", {}).get("value", "")]
        if k % 500 == 0: json.dump(F, open(path, "w"))
        time.sleep(1.5)
    json.dump(F, open(path, "w")); print(len(F), "ids known,", len(ids), "asked")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--city"); ap.add_argument("--fame", action="store_true"); a = ap.parse_args()
    if a.city: collect(a.city)
    if a.fame: fame()
