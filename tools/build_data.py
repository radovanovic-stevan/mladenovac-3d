"""Convert data/map.osm (OpenStreetMap export) + Terrarium elevation tiles into
web/city.json: local-metre geometry the browser explorer renders.

Run:  python3 -I tools/build_data.py
"""
import json, math, os, random, struct, sys, urllib.request, zlib
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OSM = os.path.join(ROOT, "data", "map.osm")
TILE_DIR = os.path.join(ROOT, "data", "terrarium")
OUT = os.path.join(ROOT, "web", "city.json")

# Download bbox (also the "core" area we keep features for)
S, W, N, E = 44.4325, 20.6840, 44.4445, 20.7040
LAT0, LON0 = (S + N) / 2, (W + E) / 2
MX = 111320.0 * math.cos(math.radians(LAT0))
MZ = 110574.0
MARGIN = 350.0  # terrain extends past the data so the horizon isn't a cliff
GRID = 8.0      # terrain sample spacing in metres


def proj(lat, lon):
    return ((lon - LON0) * MX, -(lat - LAT0) * MZ)


def unproj(x, z):
    return (LAT0 - z / MZ, LON0 + x / MX)


# ---------------------------------------------------------------- OSM parse
root = ET.parse(OSM).getroot()
nodes, node_tags = {}, {}
for n in root.iter("node"):
    nodes[n.get("id")] = proj(float(n.get("lat")), float(n.get("lon")))
    t = {x.get("k"): x.get("v") for x in n.findall("tag")}
    if t:
        node_tags[n.get("id")] = t

ways = {}
for w in root.iter("way"):
    refs = [r.get("ref") for r in w.findall("nd")]
    pts = [nodes[r] for r in refs if r in nodes]
    t = {x.get("k"): x.get("v") for x in w.findall("tag")}
    ways[w.get("id")] = (pts, t, refs[0] == refs[-1] if refs else False)

XMIN, ZMIN = proj(N, W)
XMAX, ZMAX = proj(S, E)


def inside_core(p, pad=0.0):
    return XMIN - pad <= p[0] <= XMAX + pad and ZMIN - pad <= p[1] <= ZMAX + pad


def area_signed(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % len(pts)]
        a += x1 * z2 - x2 * z1
    return a / 2


def centroid(pts):
    a = area_signed(pts)
    if abs(a) < 1e-6:
        return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    cx = cz = 0.0
    for i in range(len(pts)):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % len(pts)]
        f = x1 * z2 - x2 * z1
        cx += (x1 + x2) * f
        cz += (z1 + z2) * f
    return (cx / (6 * a), cz / (6 * a))


def ring(pts):
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    # drop near-duplicate consecutive points
    out = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > 0.15:
            out.append(p)
    if len(out) > 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < 0.15:
        out.pop()
    return out


def rnd(v):
    return round(v, 1)


def flat(pts):
    return [rnd(c) for p in pts for c in p]


def hsh(s):
    h = 2166136261
    for ch in str(s):
        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    return h / 0xFFFFFFFF


def num(v):
    try:
        return float(str(v).replace("m", "").strip())
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------- buildings
def building_spec(wid, t, area):
    b = t.get("building", "yes")
    r = hsh(wid)
    levels = num(t.get("building:levels"))
    height = num(t.get("height"))
    roof = "flat"
    kind = "plain"
    if b in ("house", "detached", "semidetached_house"):
        lv = 1 if r < 0.45 else 2
        roof, kind = "pitched", "house"
    elif b == "apartments":
        lv = 5 if area > 400 else 4 if area > 150 else 3
        lv += -1 if r < 0.2 else 1 if r > 0.85 else 0
        kind = "block"
    elif b == "church":
        lv, kind, roof = 3.4, "church", "pitched"
    elif b in ("garages", "garage", "shed", "roof", "carport"):
        lv, kind = 0.9, "garage"
    elif b in ("retail", "commercial", "supermarket", "kiosk"):
        lv, kind = (1 if area < 300 else 2), "shop"
    elif b in ("school", "kindergarten", "hospital", "public", "civic", "sports_centre", "service"):
        lv, kind = (3 if b in ("school", "hospital", "public") else 2), "civic"
    elif b in ("industrial", "warehouse"):
        lv, kind = 2.3, "industrial"
    elif b in ("train_station", "transportation"):
        lv, kind = 2, "civic"
    elif b == "construction":
        lv, kind = 2, "construction"
    else:  # building=yes: guess from footprint size
        if area < 35:
            lv, kind = 0.9, "garage"
        elif area < 200:
            lv, roof, kind = (1 if r < 0.5 else 2), "pitched", "house"
        elif area < 500:
            lv = 2 if r < 0.5 else 3
            roof = "pitched" if r < 0.3 else "flat"
            kind = "house" if roof == "pitched" else "block"
        else:
            lv, kind = (3 if r < 0.6 else 4), "block"
    if levels is not None and levels > 0:
        lv = levels
    h = height if height else lv * 3.0 + (0.4 if roof == "flat" else 0)
    if t.get("roof:shape") in ("flat",):
        roof = "flat"
    elif t.get("roof:shape") in ("gabled", "hipped", "pyramidal"):
        roof = "pitched"
    return round(h, 1), roof, kind


def best_name(t):
    return t.get("name:sr") or t.get("name") or t.get("name:sr-Latn")


OVR_PATH = os.path.join(ROOT, "data", "overrides.json")
OVERRIDES = {k: v for k, v in json.load(open(OVR_PATH)).items() if not k.startswith("_")} if os.path.exists(OVR_PATH) else {}
buildings, labels = [], []
used_building_ways = set()
for wid, (pts, t, closed) in ways.items():
    if "building" not in t or not closed:
        continue
    pts = ring(pts)
    if len(pts) < 3:
        continue
    c = centroid(pts)
    if not inside_core(c):
        continue
    a = area_signed(pts)
    if a < 0:  # make counter-clockwise in x/z (consistent winding)
        pts = pts[::-1]
    area = abs(a)
    h, roof, kind = building_spec(wid, t, area)
    if t.get("building") == "construction":
        kind = "construction"
    rec = {"id": int(wid), "p": flat(pts), "h": h, "r": roof, "k": kind, "s": round(hsh(wid + "c"), 3)}
    nm = best_name(t)
    if nm:
        rec["n"] = nm
    ov = OVERRIDES.get(wid)
    if ov:
        rec.update({k: v for k, v in ov.items() if k != "note"})
        rec["front"] = ov.get("front", "Краља Петра првог")
        if "col" in ov and "h" in ov and ov["h"] > 8:
            rec["k"] = "block" if rec["r"] == "flat" else rec["k"]
    buildings.append(rec)
    used_building_ways.add(wid)

# --------------------------------------------------------------- roads etc.
ROAD_W = {
    "primary": 9, "primary_link": 6, "secondary": 8, "secondary_link": 6,
    "tertiary": 7, "tertiary_link": 5, "residential": 6, "unclassified": 5.5,
    "living_street": 5, "service": 3.6, "pedestrian": 5, "footway": 2,
    "path": 1.6, "steps": 2.2, "track": 3, "cycleway": 2,
}
roads, rails, water, areas, points = [], [], [], [], []


def clip_line(pts, pad=60):
    """Keep only stretches of a line that stay near the core box."""
    segs, cur = [], []
    for p in pts:
        if inside_core(p, pad):
            cur.append(p)
        else:
            if len(cur) > 1:
                segs.append(cur)
            cur = []
    if len(cur) > 1:
        segs.append(cur)
    return segs


for wid, (pts, t, closed) in ways.items():
    hw = t.get("highway")
    if hw in ROAD_W and t.get("area") != "yes":
        for seg in clip_line(pts):
            r = {"p": flat(seg), "w": ROAD_W[hw], "c": hw}
            nm = best_name(t)
            if nm:
                r["n"] = nm
            roads.append(r)
    elif hw == "pedestrian" and closed:
        areas.append({"p": flat(ring(pts)), "c": "plaza"})
    rw = t.get("railway")
    if rw in ("rail", "disused"):
        for seg in clip_line(pts):
            rails.append({"p": flat(seg), "c": rw})
    elif rw == "platform":
        if closed:
            areas.append({"p": flat(ring(pts)), "c": "platform"})
        else:
            for seg in clip_line(pts):
                roads.append({"p": flat(seg), "w": 4, "c": "platform"})
    ww = t.get("waterway")
    if ww in ("river", "stream", "canal", "ditch", "drain"):
        for seg in clip_line(pts, 400):
            water.append({"p": flat(seg), "w": 6 if ww == "river" else 2.5})
    cls = None
    if t.get("landuse") in ("industrial", "cemetery", "retail", "residential", "grass",
                            "commercial", "railway", "construction", "forest", "meadow"):
        cls = t["landuse"]
    if t.get("leisure") in ("park", "pitch", "playground", "garden", "sports_centre"):
        cls = t["leisure"]
    if t.get("natural") in ("wood", "scrub", "grassland", "water"):
        cls = t["natural"]
    if t.get("amenity") in ("parking", "school", "marketplace", "kindergarten", "bus_station"):
        cls = t["amenity"]
    if cls and closed and wid not in used_building_ways:
        rp = ring(pts)
        if len(rp) >= 3 and any(inside_core(p, 300) for p in rp):
            areas.append({"p": flat(rp), "c": cls})

# multipolygon relations (bus station etc.): use outer rings
for rel in root.iter("relation"):
    t = {x.get("k"): x.get("v") for x in rel.findall("tag")}
    if t.get("type") != "multipolygon":
        continue
    cls = t.get("amenity") or t.get("landuse") or t.get("leisure")
    for m in rel.findall("member"):
        if m.get("type") == "way" and m.get("role") == "outer" and m.get("ref") in ways:
            pts, _, closed = ways[m.get("ref")]
            if closed and cls:
                areas.append({"p": flat(ring(pts)), "c": cls})
    nm = best_name(t)
    if nm:
        outer = [ways[m.get("ref")][0] for m in rel.findall("member")
                 if m.get("type") == "way" and m.get("role") == "outer" and m.get("ref") in ways]
        if outer and outer[0]:
            c = centroid(ring(outer[0]))
            labels.append({"x": rnd(c[0]), "z": rnd(c[1]), "n": nm, "k": cls or "place"})

# named non-building areas (market, park) -> labels
for wid, (pts, t, closed) in ways.items():
    nm = best_name(t)
    if not nm or "highway" in t or "railway" in t or "waterway" in t or not closed:
        continue
    rp = ring(pts)
    if len(rp) < 3:
        continue
    c = centroid(rp)
    if inside_core(c):
        k = t.get("amenity") or t.get("building") or t.get("leisure") or t.get("landuse") or "place"
        labels.append({"x": rnd(c[0]), "z": rnd(c[1]), "n": nm, "k": k})

# point features
KEEP = {
    ("natural", "tree"): "tree", ("highway", "bus_stop"): "bus_stop",
    ("historic", "monument"): "monument", ("tourism", "artwork"): "artwork",
    ("highway", "traffic_signals"): "signal", ("amenity", "bench"): "bench",
    ("highway", "street_lamp"): "lamp", ("amenity", "drinking_water"): "fountain",
}
POI = ("amenity", "shop", "tourism", "historic", "office")
for nid, t in node_tags.items():
    p = nodes[nid]
    if not inside_core(p):
        continue
    kind = next((v for (k, val), v in KEEP.items() if t.get(k) == val), None)
    nm = best_name(t)
    if kind:
        rec = {"x": rnd(p[0]), "z": rnd(p[1]), "k": kind}
        if nm:
            rec["n"] = nm
        points.append(rec)
    elif nm and any(k in t for k in POI):
        k = next(t[k] for k in POI if k in t)
        labels.append({"x": rnd(p[0]), "z": rnd(p[1]), "n": nm, "k": k, "poi": 1})

# --------------------------------------------------------------- terrain
Z = 15


def tile_xy(lat, lon):
    n = 2 ** Z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def read_png(path):
    data = open(path, "rb").read()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
    pos, idat, w = 8, b"", 0
    while pos < len(data):
        ln, typ = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + ln]
        if typ == b"IHDR":
            w, h, depth, ctype = struct.unpack(">IIBB", body[:10])
            assert depth == 8 and ctype in (2, 6), (depth, ctype)
            bpp = 3 if ctype == 2 else 4
        elif typ == b"IDAT":
            idat += body
        pos += 12 + ln
    raw = zlib.decompress(idat)
    stride = w * bpp
    rows, prev, i = [], bytearray(stride), 0
    for _ in range(h):
        f = raw[i]
        line = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if f == 1:
                line[x] = (line[x] + a) & 255
            elif f == 2:
                line[x] = (line[x] + b) & 255
            elif f == 3:
                line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                line[x] = (line[x] + pr) & 255
        rows.append(line)
        prev = line
    elev = [[r[x * bpp] * 256 + r[x * bpp + 1] + r[x * bpp + 2] / 256 - 32768 for x in range(w)] for r in rows]
    return elev


tiles = {}


def tile(tx, ty):
    key = (tx, ty)
    if key not in tiles:
        os.makedirs(TILE_DIR, exist_ok=True)
        path = os.path.join(TILE_DIR, f"{Z}_{tx}_{ty}.png")
        if not os.path.exists(path):
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{tx}/{ty}.png"
            req = urllib.request.Request(url, headers={"User-Agent": "osm-3d-explorer/0.1"})
            with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
                f.write(r.read())
        tiles[key] = read_png(path)
    return tiles[key]


def elev_px(gx, gy):
    tx, ty = int(gx // 256), int(gy // 256)
    return tile(tx, ty)[int(gy % 256)][int(gx % 256)]


def elevation(lat, lon):
    x, y = tile_xy(lat, lon)
    gx, gy = x * 256 - 0.5, y * 256 - 0.5
    x0, y0 = math.floor(gx), math.floor(gy)
    fx, fy = gx - x0, gy - y0
    a, b = elev_px(x0, y0), elev_px(x0 + 1, y0)
    c, d = elev_px(x0, y0 + 1), elev_px(x0 + 1, y0 + 1)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


tx0 = XMIN - MARGIN
tz0 = ZMIN - MARGIN
nx = int(math.ceil((XMAX - XMIN + 2 * MARGIN) / GRID)) + 1
nz = int(math.ceil((ZMAX - ZMIN + 2 * MARGIN) / GRID)) + 1
print(f"terrain grid {nx}x{nz}", file=sys.stderr)
heights = []
for j in range(nz):
    for i in range(nx):
        lat, lon = unproj(tx0 + i * GRID, tz0 + j * GRID)
        heights.append(elevation(lat, lon))
# light 3x3 smoothing: the source DEM is ~30 m and stair-steps at z15
sm = heights[:]
for j in range(1, nz - 1):
    for i in range(1, nx - 1):
        s = 0
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                s += heights[(j + dj) * nx + i + di]
        sm[j * nx + i] = s / 9
base = min(sm)
terrain = {"x0": rnd(tx0), "z0": rnd(tz0), "nx": nx, "nz": nz, "step": GRID,
           "base": round(base, 1), "h": [round(v - base, 1) for v in sm]}

# ------------------------------------------------------ yard / park trees
CELL = 20.0
bgrid = {}
for bi, b in enumerate(buildings):
    p = b["p"]
    xs, zs = p[0::2], p[1::2]
    for gx in range(int((min(xs) - XMIN) // CELL), int((max(xs) - XMIN) // CELL) + 1):
        for gz in range(int((min(zs) - ZMIN) // CELL), int((max(zs) - ZMIN) // CELL) + 1):
            bgrid.setdefault((gx, gz), []).append(bi)


def pip(x, z, p):
    inside = False
    n = len(p) // 2
    j = n - 1
    for i in range(n):
        xi, zi, xj, zj = p[2 * i], p[2 * i + 1], p[2 * j], p[2 * j + 1]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi + 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def seg_dist(px, pz, ax, az, bx, bz):
    dx, dz = bx - ax, bz - az
    L = dx * dx + dz * dz
    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (pz - az) * dz) / L))
    return math.hypot(px - ax - t * dx, pz - az - t * dz)


def near_building(x, z, d):
    gx, gz = int((x - XMIN) // CELL), int((z - ZMIN) // CELL)
    nearest = 1e9
    for ox in (-1, 0, 1):
        for oz in (-1, 0, 1):
            for bi in bgrid.get((gx + ox, gz + oz), ()):
                p = buildings[bi]["p"]
                if pip(x, z, p):
                    return True, 0
                n = len(p) // 2
                for i in range(n):
                    j = (i + 1) % n
                    nearest = min(nearest, seg_dist(x, z, p[2 * i], p[2 * i + 1], p[2 * j], p[2 * j + 1]))
    return nearest < d, nearest


rgrid = {}
for ri, r in enumerate(roads):
    p = r["p"]
    for k in range(0, len(p) - 2, 2):
        for t in (0, 0.25, 0.5, 0.75, 1):
            x = p[k] + (p[k + 2] - p[k]) * t
            z = p[k + 1] + (p[k + 3] - p[k + 1]) * t
            rgrid.setdefault((int((x - XMIN) // CELL), int((z - ZMIN) // CELL)), set()).add(ri)
for r in rails:
    pass


def near_road(x, z, extra):
    gx, gz = int((x - XMIN) // CELL), int((z - ZMIN) // CELL)
    for ox in (-1, 0, 1):
        for oz in (-1, 0, 1):
            for ri in rgrid.get((gx + ox, gz + oz), ()):
                r = roads[ri]
                p = r["p"]
                lim = r["w"] / 2 + extra + (2.5 if r["c"] in ("primary", "secondary", "tertiary", "residential") else 0)
                for k in range(0, len(p) - 2, 2):
                    if seg_dist(x, z, p[k], p[k + 1], p[k + 2], p[k + 3]) < lim:
                        return True
    return False


rail_pts = [(r["p"][k], r["p"][k + 1], r["p"][k + 2], r["p"][k + 3]) for r in rails for k in range(0, len(r["p"]) - 2, 2)]


def near_rail(x, z):
    return any(seg_dist(x, z, *s) < 9 for s in rail_pts)


green = [a for a in areas if a["c"] in ("park", "wood", "forest", "cemetery", "garden", "scrub")]
paved = [a for a in areas if a["c"] in ("parking", "pitch", "marketplace", "plaza", "platform", "bus_station", "industrial", "retail")]

random.seed(11400)
trees = [p for p in points if p["k"] == "tree"]
for p in trees:
    p["s"] = round(0.8 + random.random() * 0.6, 2)
step = 8.5
z = ZMIN
while z < ZMAX:
    x = XMIN
    while x < XMAX:
        px = x + random.uniform(-3.5, 3.5)
        pz = z + random.uniform(-3.5, 3.5)
        x += step
        in_green = any(pip(px, pz, a["p"]) for a in green)
        chance = 0.55 if in_green else 0.2
        if random.random() > chance:
            continue
        if any(pip(px, pz, a["p"]) for a in paved):
            continue
        hit, d = near_building(px, pz, 2.5)
        if hit or (not in_green and d > 45):
            continue
        if near_road(px, pz, 1.2) or near_rail(px, pz):
            continue
        points.append({"x": rnd(px), "z": rnd(pz), "k": "tree", "s": round(0.6 + random.random() * 0.8, 2)})
    z += step

out = {
    "meta": {"name": "Младеновац", "lat0": LAT0, "lon0": LON0,
             "bounds": [rnd(XMIN), rnd(ZMIN), rnd(XMAX), rnd(ZMAX)],
             "attribution": "© OpenStreetMap contributors (ODbL); elevation: Mapzen Terrarium / AWS Terrain Tiles"},
    "terrain": terrain, "buildings": buildings, "roads": roads, "rails": rails,
    "water": water, "areas": areas, "points": points, "labels": labels,
}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
from collections import Counter
print(f"buildings {len(buildings)} roads {len(roads)} rails {len(rails)} areas {len(areas)} "
      f"points {Counter(p['k'] for p in points)} labels {len(labels)} "
      f"elev {base:.0f}..{max(sm):.0f} m  -> {OUT} {os.path.getsize(OUT)//1024} KB", file=sys.stderr)
