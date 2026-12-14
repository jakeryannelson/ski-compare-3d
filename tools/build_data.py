#!/usr/bin/env python3
"""Turn ./raw/<resort>/ (Overpass JSON + terrarium DEM tiles) into the small
per-resort files the app loads on demand: data/resorts/<id>.json and the
index data/resorts.json.

Nothing here invents a name or a number: names and difficulty come straight
from OpenStreetMap tags, elevations are sampled from the AWS terrain tiles,
and anything the sources do not carry is left out (null).
"""
import glob, json, math, os, re, sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
RAW = os.path.join(ROOT, "raw")
OUT = os.path.join(ROOT, "data")
DEM_Z = 13
R_EARTH = 6371008.8

LIFT_TYPES = {"chair_lift", "gondola", "cable_car", "mixed_lift", "drag_lift", "t-bar",
              "j-bar", "platter", "rope_tow", "magic_carpet", "funicular"}
DEAD = ("abandoned", "disused", "proposed", "construction", "razed", "removed")


# ---------------------------------------------------------------- geometry
def hav(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[1], a[0], b[1], b[0]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * R_EARTH * math.asin(math.sqrt(h))


def in_ring(pt, ring):
    x, y = pt
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def dist_to_ring_m(pt, ring):
    """Rough distance in metres from a point to a ring's edges."""
    kx = 111320 * math.cos(math.radians(pt[1]))
    ky = 110540
    px, py = pt[0] * kx, pt[1] * ky
    best = 1e18
    for i in range(len(ring) - 1):
        ax, ay = ring[i][0] * kx, ring[i][1] * ky
        bx, by = ring[i + 1][0] * kx, ring[i + 1][1] * ky
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
        d = math.hypot(px - ax - t * dx, py - ay - t * dy)
        best = min(best, d)
    return best


def stitch(lines):
    """Join way fragments end to end into closed rings."""
    lines = [list(l) for l in lines if len(l) > 1]
    rings = []
    while lines:
        cur = lines.pop(0)
        grew = True
        while grew and cur[0] != cur[-1]:
            grew = False
            for i, l in enumerate(lines):
                if l[0] == cur[-1]:
                    cur += l[1:]
                elif l[-1] == cur[-1]:
                    cur += l[-2::-1]
                elif l[-1] == cur[0]:
                    cur = l[:-1] + cur
                elif l[0] == cur[0]:
                    cur = l[::-1][:-1] + cur
                else:
                    continue
                lines.pop(i)
                grew = True
                break
        if cur[0] == cur[-1] and len(cur) > 3:
            rings.append(cur)
    return rings


def simplify(pts, tol_m=4.0):
    """Douglas-Peucker in a local metric frame."""
    if len(pts) < 3:
        return pts
    kx = 111320 * math.cos(math.radians(pts[0][1]))
    ky = 110540
    xy = [(p[0] * kx, p[1] * ky) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = xy[a]
        bx, by = xy[b]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy)
        worst, wi = 0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            d = math.hypot(px - ax, py - ay) if L == 0 else abs(dy * (px - ax) - dx * (py - ay)) / L
            if d > worst:
                worst, wi = d, i
        if worst > tol_m:
            keep[wi] = True
            stack += [(a, wi), (wi, b)]
    return [p for p, k in zip(pts, keep) if k]


def densify(pts, step_m=30.0):
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        d = hav(a, b)
        n = max(1, int(d // step_m))
        for i in range(1, n + 1):
            t = i / n
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def centroid(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (sum(xs) / len(xs), sum(ys) / len(ys))


# --------------------------------------------------------------------- DEM
class Dem:
    def __init__(self, folder):
        tiles = {}
        for p in glob.glob(os.path.join(folder, "%d-*-*.png" % DEM_Z)):
            _, x, y = os.path.basename(p)[:-4].split("-")
            tiles[(int(x), int(y))] = p
        if not tiles:
            raise RuntimeError("no DEM tiles in " + folder)
        xs = [k[0] for k in tiles]
        ys = [k[1] for k in tiles]
        self.x0, self.y0 = min(xs), min(ys)
        w = (max(xs) - self.x0 + 1) * 256
        h = (max(ys) - self.y0 + 1) * 256
        self.z = np.full((h, w), np.nan, dtype=np.float32)
        for (x, y), p in tiles.items():
            a = np.asarray(Image.open(p).convert("RGB"), dtype=np.float32)
            e = a[:, :, 0] * 256.0 + a[:, :, 1] + a[:, :, 2] / 256.0 - 32768.0
            self.z[(y - self.y0) * 256:(y - self.y0 + 1) * 256, (x - self.x0) * 256:(x - self.x0 + 1) * 256] = e
        self.n = 2 ** DEM_Z * 256

    def px(self, lon, lat):
        x = (lon + 180.0) / 360.0 * self.n - self.x0 * 256
        y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * self.n - self.y0 * 256
        return x, y

    def lonlat(self, x, y):
        gx = (x + self.x0 * 256) / self.n
        gy = (y + self.y0 * 256) / self.n
        lon = gx * 360.0 - 180.0
        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * gy))))
        return lon, lat

    def elev(self, lon, lat):
        x, y = self.px(lon, lat)
        x -= 0.5
        y -= 0.5
        h, w = self.z.shape
        if not (0 <= x < w - 1 and 0 <= y < h - 1):
            return None
        i, j = int(x), int(y)
        fx, fy = x - i, y - j
        q = self.z[j:j + 2, i:i + 2]
        if np.isnan(q).any():
            return None
        return float(q[0, 0] * (1 - fx) * (1 - fy) + q[0, 1] * fx * (1 - fy) + q[1, 0] * (1 - fx) * fy + q[1, 1] * fx * fy)

    def grad(self, lon, lat):
        """Downslope unit-ish vector (east, north) and slope in degrees."""
        d = 25.0
        kx = 111320 * math.cos(math.radians(lat))
        ky = 110540
        e = self.elev(lon + d / kx, lat)
        w = self.elev(lon - d / kx, lat)
        n = self.elev(lon, lat + d / ky)
        s = self.elev(lon, lat - d / ky)
        if None in (e, w, n, s):
            return None
        dzdx = (e - w) / (2 * d)
        dzdy = (n - s) / (2 * d)
        return (-dzdx, -dzdy, math.degrees(math.atan(math.hypot(dzdx, dzdy))))


def terrain_stats(dem, pts):
    """Elevation and slope/aspect summary along a list of (lon, lat)."""
    samples = densify(pts)
    el = [dem.elev(*p) for p in samples]
    el = [e for e in el if e is not None]
    if not el:
        return None
    sx = sy = 0.0
    slopes = []
    for p in samples:
        g = dem.grad(*p)
        if g:
            sx += g[0]
            sy += g[1]
            slopes.append(g[2])
    aspect = None
    if slopes and math.hypot(sx, sy) > 1e-6:
        aspect = round((math.degrees(math.atan2(sx, sy)) + 360) % 360)
    return {"top": round(max(el)), "bot": round(min(el)), "mean": round(sum(el) / len(el)),
            "slope": round(sum(slopes) / len(slopes), 1) if slopes else None, "aspect": aspect}


def ridge_points(dem, rings, want=12):
    """High, exposed points (positive topographic position) to hang wind arrows on."""
    z = dem.z
    step = 4
    zs = z[::step, ::step]
    h, w = zs.shape
    filled = np.where(np.isnan(zs), np.nanmean(zs), zs)
    k = 6  # ~6 cells of ~60 m => ~350 m neighbourhood
    pad = np.pad(filled, k, mode="edge")
    c = pad.cumsum(0).cumsum(1)
    c = np.pad(c, ((1, 0), (1, 0)))
    win = 2 * k + 1
    mean = (c[win:, win:] - c[:-win, win:] - c[win:, :-win] + c[:-win, :-win]) / (win * win)
    tpi = filled - mean
    cand = []
    order = np.argsort(tpi, axis=None)[::-1]
    for idx in order[:6000]:
        j, i = divmod(int(idx), w)
        if tpi[j, i] < 12:
            break
        lon, lat = dem.lonlat(i * step + step / 2, j * step + step / 2)
        if rings and not any(in_ring((lon, lat), r) for r in rings):
            continue
        if all(hav((lon, lat), (c2[0], c2[1])) > 650 for c2 in cand):
            cand.append((round(lon, 5), round(lat, 5), round(float(filled[j, i]))))
            if len(cand) >= want:
                break
    return cand


# ------------------------------------------------------------------ resort
def geom(el):
    return [(round(p["lon"], 6), round(p["lat"], 6)) for p in el.get("geometry", []) if p]


def is_dead(tags):
    return any(k.split(":")[0] in DEAD for k in tags) or tags.get("piste:type") in DEAD or tags.get("aerialway") in DEAD


def r5(pts):
    return [[round(p[0], 5), round(p[1], 5)] for p in pts]


def build(resort, snotel):
    rid = resort["id"]
    doc = json.load(open(os.path.join(RAW, rid, "osm.json")))
    dem = Dem(os.path.join(RAW, rid, "dem"))
    els = doc["elements"]
    s, w, n, e = resort["bbox"]

    # --- resort boundary (landuse=winter_sports whose name matches)
    pat = re.compile(resort["area_match"], re.I)
    rings = []
    boundary_src = []
    for el in els:
        t = el.get("tags", {})
        if t.get("landuse") != "winter_sports":
            continue
        nm = t.get("name", "")
        if not pat.search(nm):
            continue
        if el["type"] == "way":
            g = geom(el)
            if len(g) > 3:
                rings.append(g if g[0] == g[-1] else g + [g[0]])
        elif el["type"] == "relation":
            outers = [geom(m) for m in el.get("members", []) if m.get("type") == "way" and m.get("role") in ("outer", "")]
            rings += stitch(outers)
        boundary_src.append("%s/%s %s" % (el["type"], el["id"], nm))

    def inside(pts, pad=250.0):
        if not rings:
            return True
        for p in pts[:: max(1, len(pts) // 12)] + [pts[-1]]:
            for r in rings:
                if in_ring(p, r) or dist_to_ring_m(p, r) < pad:
                    return True
        return False

    # --- names carried on route=piste relations pass down to unnamed member ways
    rel_name = {}
    for el in els:
        t = el.get("tags", {})
        if el["type"] == "relation" and (t.get("route") == "piste" or t.get("piste:type")) and t.get("name"):
            for m in el.get("members", []):
                if m.get("type") == "way":
                    rel_name.setdefault(m["ref"], (t["name"], t.get("piste:difficulty")))

    runs, areas, lifts, points = [], [], [], []
    skipped_outside = 0
    for el in els:
        t = el.get("tags", {})
        if is_dead(t):
            continue
        pt = t.get("piste:type")
        if pt in ("downhill", "snow_park") and el["type"] in ("way", "relation"):
            if el["type"] == "way":
                g = geom(el)
                polys = [g] if (len(g) > 3 and g[0] == g[-1] and t.get("area") == "yes") else None
            else:
                if t.get("type") != "multipolygon":
                    continue
                polys = stitch([geom(m) for m in el.get("members", []) if m.get("type") == "way" and m.get("role") != "inner"])
                g = polys[0] if polys else []
            if len(g) < 2:
                continue
            if not inside(g):
                skipped_outside += 1
                continue
            name = t.get("name") or t.get("piste:name")
            diff = t.get("piste:difficulty")
            if el["type"] == "way" and el["id"] in rel_name:
                name = name or rel_name[el["id"]][0]
                diff = diff or rel_name[el["id"]][1]
            st = terrain_stats(dem, g)
            rec = {"id": "%s%d" % (el["type"][0], el["id"]), "n": name, "d": diff, "k": pt}
            if t.get("ref"):
                rec["ref"] = t["ref"]
            if t.get("gladed") == "yes":
                rec["gl"] = 1
            if t.get("piste:grooming"):
                rec["gr"] = t["piste:grooming"]
            if t.get("piste:snowmaking") == "yes":
                rec["sm"] = 1
            if st:
                rec.update(st)
            if polys:
                rec["rings"] = [r5(simplify(p)) for p in polys]
                c = centroid(polys[0])
                rec["at"] = [round(c[0], 5), round(c[1], 5)]
                areas.append(rec)
            else:
                rec["len"] = round(sum(hav(a, b) for a, b in zip(g, g[1:])))
                rec["c"] = r5(simplify(g))
                runs.append(rec)
        elif t.get("aerialway") in LIFT_TYPES and el["type"] == "way":
            g = geom(el)
            if len(g) < 2 or not inside(g, 400.0):
                continue
            ea, eb = dem.elev(*g[0]), dem.elev(*g[-1])
            rec = {"id": "w%d" % el["id"], "n": t.get("name"), "t": t["aerialway"], "c": r5(g),
                   "len": round(sum(hav(a, b) for a, b in zip(g, g[1:])))}
            if ea is not None and eb is not None:
                rec["top"], rec["bot"] = round(max(ea, eb)), round(min(ea, eb))
                rec["topAt"] = r5([g[0] if ea >= eb else g[-1]])[0]
                rec["botAt"] = r5([g[-1] if ea >= eb else g[0]])[0]
            if t.get("aerialway:occupancy"):
                rec["occ"] = t["aerialway:occupancy"]
            if t.get("aerialway:bubble") == "yes":
                rec["bubble"] = 1
            lifts.append(rec)
        elif el["type"] == "node" and t.get("name") and (t.get("natural") == "peak" or t.get("place") == "locality" or t.get("natural") in ("cirque", "ridge", "valley")):
            p = (el["lon"], el["lat"])
            if rings and not any(in_ring(p, r) or dist_to_ring_m(p, r) < 150 for r in rings):
                continue
            kind = "peak" if t.get("natural") == "peak" else (t.get("natural") or "locality")
            points.append({"n": t["name"], "k": kind, "at": [round(p[0], 5), round(p[1], 5)]})
        elif el["type"] in ("way", "relation") and t.get("name") and t.get("natural") in ("cirque", "ridge", "valley"):
            g = geom(el) if el["type"] == "way" else [q for m in el.get("members", []) for q in geom(m)]
            if g and inside(g, 150.0):
                c = centroid(g)
                points.append({"n": t["name"], "k": t["natural"], "at": [round(c[0], 5), round(c[1], 5)]})

    if not lifts and not runs:
        raise RuntimeError("%s: no runs or lifts found" % rid)

    # --- base and summit come from the lift network itself
    served = [l for l in lifts if "top" in l]
    main = [l for l in served if l["t"] not in ("magic_carpet", "rope_tow", "platter")] or served
    base = min(main, key=lambda l: l["bot"]) if main else None
    summit = max(served, key=lambda l: l["top"]) if served else None
    tops = [r["top"] for r in runs if "top" in r]
    meta_base = {"at": base["botAt"], "elev": base["bot"], "lift": base["n"]} if base else None
    meta_summit = {"at": summit["topAt"], "elev": summit["top"], "lift": summit["n"]} if summit else None

    allpts = [p for r in runs for p in r["c"]] + [p for l in lifts for p in l["c"]] + [p for a in areas for ring in a["rings"] for p in ring]
    lons = [p[0] for p in allpts]
    lats = [p[1] for p in allpts]
    bounds = [min(lons), min(lats), max(lons), max(lats)]

    # --- ridge points, kept to the terrain the runs actually cover
    pad = 0.004
    box = [(bounds[0] - pad, bounds[1] - pad), (bounds[2] + pad, bounds[1] - pad), (bounds[2] + pad, bounds[3] + pad), (bounds[0] - pad, bounds[3] + pad), (bounds[0] - pad, bounds[1] - pad)]
    ridges = ridge_points(dem, rings or [box])
    ridges = [r for r in ridges if bounds[0] - pad <= r[0] <= bounds[2] + pad and bounds[1] - pad <= r[1] <= bounds[3] + pad]

    # --- nearest SNOTEL station (measured snow depth), if one is close
    station = None
    if snotel and meta_summit and meta_base:
        mid = ((meta_summit["at"][0] + meta_base["at"][0]) / 2, (meta_summit["at"][1] + meta_base["at"][1]) / 2)
        best = None
        for st in snotel:
            try:
                d = hav(mid, (float(st["longitude"]), float(st["latitude"])))
            except Exception:  # noqa
                continue
            if best is None or d < best[0]:
                best = (d, st)
        if best and best[0] <= 15000:
            st = best[1]
            station = {"triplet": st["stationTriplet"], "name": st.get("name"), "elevFt": st.get("elevation"),
                       "at": [round(float(st["longitude"]), 5), round(float(st["latitude"]), 5)], "km": round(best[0] / 1000, 1)}

    diffs = {}
    for r in runs + areas:
        diffs[r["d"] or "unknown"] = diffs.get(r["d"] or "unknown", 0) + 1
    stats = {"runs": len(runs), "areas": len(areas), "named": sum(1 for r in runs + areas if r["n"]),
             "namedDistinct": len({r["n"] for r in runs + areas if r["n"]}),
             "lifts": len(lifts), "liftsNamed": sum(1 for l in lifts if l["n"]), "byDifficulty": diffs,
             "glades": sum(1 for r in runs + areas if r.get("gl")), "parks": sum(1 for r in runs + areas if r["k"] == "snow_park"),
             "skippedOutsideBoundary": skipped_outside, "topRun": max(tops) if tops else None}
    out = {"id": rid, "name": resort["name"], "osmTime": doc.get("osm3s", {}).get("timestamp_osm_base"),
           "boundary": boundary_src, "boundaryRings": [[[round(q[0], 5), round(q[1], 5)] for q in r] for r in rings], "bounds": [round(b, 5) for b in bounds], "base": meta_base, "summit": meta_summit,
           "snotel": station, "stats": stats, "runs": runs, "areas": areas, "lifts": lifts, "points": points, "ridges": ridges}
    os.makedirs(os.path.join(OUT, "resorts"), exist_ok=True)
    json.dump(out, open(os.path.join(OUT, "resorts", rid + ".json"), "w"), separators=(",", ":"), ensure_ascii=False)
    return out


def main():
    only = set(sys.argv[1:])
    resorts = json.load(open(os.path.join(HERE, "resorts.json")))
    index_path = os.path.join(OUT, "resorts.json")
    index = {r["id"]: r for r in json.load(open(index_path))} if os.path.exists(index_path) else {}
    snotel_cache = {}
    for r in resorts:
        if only and r["id"] not in only:
            continue
        if not os.path.exists(os.path.join(RAW, r["id"], "osm.json")):
            print("skip (no raw data):", r["id"])
            continue
        st = r["state"]
        if st not in snotel_cache:
            p = os.path.join(RAW, "snotel-%s.json" % st)
            try:
                snotel_cache[st] = json.load(open(p)) if os.path.exists(p) else None
            except Exception:  # noqa
                snotel_cache[st] = None
        o = build(r, snotel_cache[st])
        index[r["id"]] = {"id": r["id"], "name": r["name"], "state": st, "pass": r["pass"], "conditions": r.get("conditions"),
                          "trailMap": r.get("trail_map"), "base": o["base"], "summit": o["summit"], "bounds": o["bounds"],
                          "snotel": o["snotel"], "stats": o["stats"], "osmTime": o["osmTime"]}
        print(r["id"], json.dumps(o["stats"]), "boundary:", o["boundary"], "base:", o["base"], "summit:", o["summit"], "snotel:", o["snotel"])
    order = [r["id"] for r in resorts]
    json.dump([index[i] for i in order if i in index], open(index_path, "w"), separators=(",", ":"), ensure_ascii=False)


if __name__ == "__main__":
    main()
