#!/usr/bin/env python3
"""True outlines and positions of the sights that OSM maps as a point, a fountain or an artwork, so no building stood there.

    CITY=paris python3 tools/nyc/landmark_sites.py          # looks up WANT[city] in the city's .osm.pbf -> landmark_sites.json

landmark_sites.json (kept in git, ODbL like the rest of the map data): {city: {key: {"at": [x, y], "ring": [[x, y], ...], "osm": id, "name": ...}}}
in the city's own metres. landmarks3d.py builds a model on each one that has an entry in its SITES table.
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(HERE, "landmark_sites.json")
# key: OSM id (n/w/r + number) or a pattern on the name
WANT = {
    "nyc": {"wsq_arch": "^Washington Square Arch$", "guggenheim": "w170149134", "vessel": "^(The )?Vessel$", "columbus": "w608947452", "atlas": "n5654226941", "bull": "n373069793",
            "bb_tower": "w375157262", "bb_bridge": "^Brooklyn Bridge$", "love": "^LOVE$", "alma": "^Alice in Wonderland$", "bethesda": "^Bethesda Fountain$", "prometheus": "^Prometheus$"},
    "london": {"ben": "w123557148", "wellington": "w24923117", "victoria": "w374945234", "eros": "w583928480", "marble": "^Marble Arch$", "monument": "^(The )?Monument$|Monument to the Great Fire", "albert": "^Albert Memorial$", "achilles": "Achilles"},
    "paris": {"obelisk": "w72937686", "vendome": "w227762241", "st_denis": "r3170072", "st_martin": "^Porte Saint-Martin$", "louvre": "w375076234", "grand_palais": "w56185523", "fleuves": "w72937684", "mers": "w72937685",
              "alex3": "w183620685", "republique": "^Monument à la République$|^Marianne", "madeleine": "^Église de la Madeleine$|^La Madeleine$"},
    "tokyo": {"hachiko": "n597685675", "torii": "w469908912", "cocoon": "^モード学園コクーンタワー$", "godzilla": "w820507320", "love": "n3807698033", "yoyogi": "w1452614349", "yoyogi_any": "国立代々木競技場", "meiji": "w469908925", "s109": "w55895868",
              "kabuki_gate": "w155235354", "tocho": "r11045959"},
    "losangeles": {"disney": "r6333150", "angels": "w322957598", "chinatown": "w1420816962", "watchtower": "w427817566", "cityhall": "r6333145"},
    "chicago": {"bean": "w137060274", "buckingham": "w561821879", "pritzker": "w126978545", "picasso": "w124865476", "flamingo": "n1299823016", "marina1": "w1177923716", "marina2": "w284822929", "crown1": "w126945440", "crown2": "w126945441",
                "lion": "Lion", "agora": "^Agora$"},
    "miami": {"freedom": "w290629021", "kaseya": "w25312625", "torch": "Torch of Friendship", "wheel": "Skyviews|Observation Wheel"},
    "toronto": {"sign": "w851806479", "cityhall": "w198500761", "rogers": "w7969701", "sharp": "w27616814", "gooderham": "w300884214"},
    "berlin": {"reichstag": "r2201742", "weltzeit": "w417529567", "neptun": "w23813204", "stelae": "Denkmal für die ermordeten Juden", "charlie": "n417346627", "siegess": "^Siegessäule$", "molecule": "Molecule Man", "marx": "Marx-Engels"},
    "barcelona": {"arc": "w377875377", "font": "w128373344", "canaletes": "Font de Canaletes", "cascada": "Cascada", "gat": "Gat de Botero|El Gat", "peix": "Peix", "macia": "Francesc Macià"},
    "amsterdam": {"magere": "w601096321", "monument": "w168680619", "homomonument": "Homomonument", "rembrandt": "Rembrandt"},
    "singapore": {"merlion": "w182819157", "supertrees": "w171979084", "supertree_any": "[Ss]upertree", "helix": "r18007977", "helix_any": "^The Helix$", "war": "w166311288", "concert": "w256163011", "theatre": "w256163012", "flower": "w171142595", "cloud": "w171142597",
                  "mbs1": "w116801004", "mbs2": "w172307472", "mbs3": "w172307471", "skypark": "[Ss]ky ?[Pp]ark", "raffles": "Raffles.* (Statue|Landing)"},
    "melbourne": {"spire": "r6592679", "fedsq": "w1098427843", "flinders": "^Flinders Street( Railway)? Station$", "exhibition": "w4817059", "library": "w22820458", "shrine": "Shrine of Remembrance"},
    "madrid": {"alcala": "w174805987", "cibeles": "w1346140195", "neptuno": "w553098274", "oso": "w1221366732", "colon": "Cristóbal Colón", "metropolis": "r4655046", "caido": "n9984717159", "felipe3": "w1221372149", "cristal": "w23596451", "alfonso": "Monumento a Alfonso XII", "cervantes": "w548797040"},
    "seoul": {"gangnam": "n5889967085", "stage": "강남스타일 말춤", "bongeunsa": "봉은사", "buddha": "미륵대불", "gt": "w301605795", "trade": "무역센터 트레이드타워|트레이드타워"},
    "sanfrancisco": {"dewey": "w616479962", "dragon": "n65328703", "ferry": "w558731934", "stpeter": "w29902626", "grace": "w32946942", "turn_powell": "n8641952045", "turn_hyde": "n7212382894", "turn_taylor": "n7212382895", "coit": "w28824850", "cupid": "Cupid"},
    "lisbon": {"arco": "Arco do Triunfo|Arco da Rua Augusta", "restaur": "w663347630", "pombal": "w822816252", "jose": "Jos[eé] I", "pedro": "Pedro IV", "justa": "w115238861", "colunas": "w189781497", "castelo": "w1382432568", "pantheon": "w9253917", "se": "r19372558"},
}


def main(city):
    import osmium
    from osmium.filter import IdFilter
    from pyproj import Transformer
    from shapely.geometry import LineString
    from shapely.ops import polygonize, unary_union
    C = json.load(open(os.path.join(HERE, "cities.json")))[city]; pbf = os.path.join(ROOT, C["data"], C["pbf"]); la, lo = C["origin"]; S, W, N, E = C["area"]
    tr = Transformer.from_crs("EPSG:4326", f"+proj=tmerc +lat_0={la} +lon_0={lo} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m", always_xy=True)
    ids = {v: k for k, v in WANT[city].items() if re.fullmatch(r"[nwr]\d+", v)}; rx = [(k, re.compile(v)) for k, v in WANT[city].items() if v not in ids]
    got, ways, need = [], {}, set()
    for o in osmium.FileProcessor(pbf).with_filter(osmium.filter.EmptyTagFilter()):
        p = "n" if o.is_node() else "w" if o.is_way() else "r"; oid = f"{p}{o.id}"; nm = o.tags.get("name", "")
        k = ids.get(oid) or next((k for k, r in rx if nm and r.search(nm) or r.search(o.tags.get("name:en", "\0"))), None)
        if not k:
            continue
        t = {x.k: x.v for x in o.tags}
        if oid not in ids and (t.get("highway") in ("bus_stop", "platform") or "public_transport" in t or "shop" in t or t.get("amenity") in ("cafe", "restaurant", "bar", "pub", "fast_food", "bank", "taxi", "parking")):
            continue
        r = {"key": k, "osm": oid, "name": nm, "tags": {a: t[a] for a in ("height", "tourism", "historic", "man_made", "building", "leisure", "amenity", "highway") if a in t}}
        if p == "n": r["ll"] = (o.location.lon, o.location.lat)
        elif p == "w": r["ways"] = [o.id]; ways[o.id] = [n.ref for n in o.nodes]
        else: r["ways"] = [m.ref for m in o.members if m.type == "w" and m.role in ("outer", "outline", "")]; need |= set(r["ways"])
        got.append(r)
    need -= set(ways)
    if need:
        for w in osmium.FileProcessor(pbf, osmium.osm.WAY).with_filter(IdFilter(need)): ways[w.id] = [n.ref for n in w.nodes]
    nd = {n for w in ways.values() for n in w}; pos = {}
    if nd:
        for n in osmium.FileProcessor(pbf, osmium.osm.NODE).with_filter(IdFilter(nd)): pos[n.id] = tr.transform(n.location.lon, n.location.lat)
    out = {}
    for r in got:
        if "ll" in r:
            if not (S <= r["ll"][1] <= N and W <= r["ll"][0] <= E): continue
            at = tr.transform(*r["ll"]); ring = None
        else:
            L = [[pos[n] for n in ways[w] if n in pos] for w in r["ways"] if w in ways]; L = [l for l in L if len(l) > 1]
            if not L: continue
            P = sorted(polygonize(unary_union([LineString(l) for l in L])), key=lambda p: -p.area)
            ring = list(P[0].exterior.coords)[:-1] if P else L[0]; g = P[0] if P else LineString(L[0]); at = (g.centroid.x, g.centroid.y)
            a, b = tr.transform(W, S), tr.transform(E, N)
            if not (a[0] <= at[0] <= b[0] and a[1] <= at[1] <= b[1]): continue
        k = r["key"]; n = 2
        while k in out: k = f"{r['key']}_{n}"; n += 1
        out[k] = {"at": [round(v, 2) for v in at], **({"ring": [[round(v, 2) for v in p[:2]] for p in ring]} if ring else {}), "osm": r["osm"], "name": r["name"], **r["tags"]}
    os.makedirs(os.path.join(ROOT, "assets_source/downloads/cities/_sights"), exist_ok=True)
    json.dump(out, open(os.path.join(ROOT, f"assets_source/downloads/cities/_sights/sites_{city}.json"), "w"), ensure_ascii=False)
    miss = [k for k in WANT[city] if k not in out]
    print(city, len(out), "sites; not in the map data:", miss, flush=True)


if __name__ == "__main__":
    main(os.environ.get("CITY") or sys.argv[1])
