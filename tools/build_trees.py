#!/usr/bin/env python3
"""Bake real trees for each resort from free data.

Sources
  - Meta / WRI High Resolution Canopy Height Map v2 (CC BY 4.0), ~1.2 m,
    s3://dataforgood-fb-data/forests/v2/global/dinov3_global_chm_v2_ml3/chm/<quadkey z10>.tif
  - USGS NLCD 2021 Land Cover (public domain) via the MRLC WCS, for
    evergreen (42) vs deciduous (41, aspen in these mountains) vs mixed (43).

Output per resort
  data/trees/<id>.bin      packed trees: uint16 x, uint16 y (bbox-relative), uint8 height (0.25 m),
                           uint8 type (0 conifer, 1 aspen); little endian, 6 bytes per tree
  data/trees/<id>.json     bbox, counts, sources, per-run tree stats

Tree tops are local maxima of the smoothed canopy height map (>= 3 m). Positions
are as good as the canopy map; heights come straight from it. Type comes from the
land-cover class at that spot, or "conifer" with type_source "none" when the
land-cover service is unavailable.
"""
import io, json, math, os, sys, time, urllib.parse, urllib.request

import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.warp import transform, transform_bounds
from rasterio.windows import from_bounds
from scipy import ndimage

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CHM_URL = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/{}.tif"
WCS = "https://www.mrlc.gov/geoserver/ows"
NLCD_ID = "mrlc_download__NLCD_2021_Land_Cover_L48"
UA = "ski-compare-3d data job (github.com/jakeryannelson/ski-compare-3d)"
MIN_H = 3.0
PAD_LON, PAD_LAT = 0.04, 0.03  # trees around the runs, matching the close-up imagery area
os.environ.setdefault("AWS_NO_SIGN_REQUEST", "YES")
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")


def quadkeys(bbox, z=10):
    w, s, e, n = bbox
    def tile(lon, lat):
        k = 2 ** z
        return int((lon + 180) / 360 * k), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k)
    x0, y0 = tile(w, n); x1, y1 = tile(e, s)
    out = []
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            q = ""
            for i in range(z, 0, -1):
                m = 1 << (i - 1)
                q += str((1 if x & m else 0) + (2 if y & m else 0))
            out.append(q)
    return out


def read_chm(bbox):
    """Mosaic the canopy height for bbox (lon/lat) into a grid in EPSG:3857 at ~1.2 m."""
    pieces = []
    for q in quadkeys(bbox):
        url = "/vsicurl/" + CHM_URL.format(q)
        try:
            with rasterio.open(url) as src:
                b = transform_bounds("EPSG:4326", src.crs, *bbox, densify_pts=21)
                win = from_bounds(*b, transform=src.transform).round_offsets().round_lengths()
                win = win.intersection(rasterio.windows.Window(0, 0, src.width, src.height))
                arr = src.read(1, window=win, masked=True).astype("float32")
                scale = (src.scales or [1])[0] or 1
                offset = (src.offsets or [0])[0] or 0
                arr = arr * scale + offset
                if src.nodata is not None:
                    arr = np.ma.masked_equal(arr, src.nodata * scale + offset) if not np.ma.isMaskedArray(arr) else arr
                pieces.append((src.crs, src.window_transform(win), arr.filled(0)))
                print("  chm", q, src.crs.to_string(), src.dtypes[0], "res", round(src.res[0], 3), "win", arr.shape, "max", float(arr.max()))
        except Exception as e:  # noqa
            print("  chm", q, "unavailable:", e, file=sys.stderr)
    return pieces


def tree_tops(crs, tf, chm):
    """Local maxima of the smoothed canopy height map: one point per crown."""
    res = abs(tf.a)
    sm = ndimage.gaussian_filter(chm, sigma=max(0.6, 1.0 / res))
    size = max(3, int(round(4.5 / res)) | 1)  # ~4.5 m window: dense subalpine crowns
    mx = ndimage.maximum_filter(sm, size=size, mode="nearest")
    peaks = (sm == mx) & (sm >= MIN_H)
    rows, cols = np.nonzero(peaks)
    xs, ys = rasterio.transform.xy(tf, rows, cols)
    lon, lat = transform(crs, "EPSG:4326", xs, ys)
    return np.array(lon), np.array(lat), chm[rows, cols]


def nlcd_classes(bbox):
    """NLCD 2021 land cover for bbox, as (raster, crs, transform) or None."""
    w, s, e, n = bbox
    xs, ys = transform("EPSG:4326", "EPSG:5070", [w, e, w, e], [s, s, n, n])
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    for ax in (("X", "Y"), ("E", "N"), ("x", "y")):
        q = [("service", "WCS"), ("version", "2.0.1"), ("request", "GetCoverage"), ("coverageId", NLCD_ID),
             ("subset", f"{ax[0]}({x0:.0f},{x1:.0f})"), ("subset", f"{ax[1]}({y0:.0f},{y1:.0f})"), ("format", "image/geotiff")]
        url = WCS + "?" + urllib.parse.urlencode(q)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
                if r.headers.get("Content-Type", "").startswith("image/tiff") or body[:4] in (b"II*\x00", b"MM\x00*"):
                    mem = MemoryFile(body)
                    ds = mem.open()
                    print("  nlcd ok", ds.crs, ds.shape, "axes", ax)
                    return ds.read(1), ds.crs, ds.transform
                print("  nlcd axes", ax, "->", body[:160], file=sys.stderr)
        except Exception as e:  # noqa
            print("  nlcd axes", ax, "failed:", e, file=sys.stderr)
    # WCS is down: fall back to the WMS map, whose fixed legend colors map back to classes
    legend = {(0x1c, 0x63, 0x30): 42, (0x68, 0xab, 0x5f): 41, (0xb5, 0xc9, 0x8e): 43, (0xb5, 0xc5, 0x8f): 43}
    W, H = 1600, int(1600 * (y1 - y0) / (x1 - x0))
    for base, layer in ((WCS, "mrlc_display:NLCD_2021_Land_Cover_L48"), ("https://www.mrlc.gov/geoserver/mrlc_display/wms", "NLCD_2021_Land_Cover_L48"),
                        (WCS, "mrlc_display:Annual_NLCD_LndCov_2024_CU_C1V1")):
        q = {"service": "WMS", "version": "1.1.1", "request": "GetMap", "layers": layer, "styles": "", "srs": "EPSG:5070",
             "bbox": f"{x0:.0f},{y0:.0f},{x1:.0f},{y1:.0f}", "width": W, "height": H, "format": "image/png"}
        try:
            req = urllib.request.Request(base + "?" + urllib.parse.urlencode(q), headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
            if body[:4] != b"\x89PNG":
                print("  nlcd wms", layer, "->", body[:160], file=sys.stderr); continue
            with MemoryFile(body) as mem, mem.open() as ds:
                rgb = ds.read()[:3].transpose(1, 2, 0).astype(int)
            cls = np.zeros(rgb.shape[:2], dtype=np.uint8)
            for (r_, g_, b_), k in legend.items():
                cls[(abs(rgb[..., 0] - r_) < 6) & (abs(rgb[..., 1] - g_) < 6) & (abs(rgb[..., 2] - b_) < 6)] = k
            print("  nlcd wms ok", layer, cls.shape, {k: int((cls == k).sum()) for k in (41, 42, 43)})
            from rasterio.crs import CRS
            return cls, CRS.from_epsg(5070), rasterio.transform.from_bounds(x0, y0, x1, y1, W, H)
        except Exception as e:  # noqa
            print("  nlcd wms", layer, "failed:", e, file=sys.stderr)
    return None


def run_stats(resort_json, lon, lat, chm_pieces):
    """Per run: % of the run corridor under canopy, % of its edges lined with trees, tree line position."""
    stats = {}
    if not chm_pieces:
        return stats
    crs, tf, chm = max(chm_pieces, key=lambda p: p[2].size)
    inv = ~tf
    H, W = chm.shape
    def h_at(lo, la):
        x, y = transform("EPSG:4326", crs, lo, la)
        c, r = inv * (np.array(x), np.array(y))
        c = np.clip(np.round(c).astype(int), 0, W - 1); r = np.clip(np.round(r).astype(int), 0, H - 1)
        inside = (np.array(c) > 0) & (np.array(c) < W - 1) & (np.array(r) > 0) & (np.array(r) < H - 1)
        return np.where(inside, chm[r, c], np.nan)
    for run in resort_json["runs"] + resort_json["areas"]:
        pts = run.get("c") or (run.get("rings") or [[]])[0]
        if len(pts) < 2:
            continue
        lo = np.array([p[0] for p in pts]); la = np.array([p[1] for p in pts])
        # resample along the line every ~10 m
        kx = 111320 * math.cos(math.radians(la.mean())); ky = 110540
        seg = np.hypot(np.diff(lo) * kx, np.diff(la) * ky); total = seg.sum()
        if total < 30:
            continue
        n = int(total // 10) + 1
        d = np.concatenate([[0], np.cumsum(seg)]); t = np.linspace(0, total, n)
        L = np.interp(t, d, lo); A = np.interp(t, d, la)
        dx = np.gradient(L) * kx; dy = np.gradient(A) * ky; nrm = np.hypot(dx, dy) + 1e-9
        px, py = -dy / nrm, dx / nrm  # unit normal in metres
        center = h_at(L, A)
        edges = []; near = []
        for off in (15, 22, -15, -22):
            edges.append(h_at(L + px * off / kx, A + py * off / ky))
        for off in (45, -45, 60, -60):
            near.append(h_at(L + px * off / kx, A + py * off / ky))
        valid = ~np.isnan(center)
        if valid.sum() < 3:
            continue
        cover = float(np.nanmean(center[valid] >= MIN_H)) * 100
        E = np.vstack(edges); lined = float(np.nanmean(np.nanmax(E, axis=0) >= MIN_H)) * 100
        N = np.vstack(near + edges); anytree = np.nanmax(N, axis=0) >= MIN_H
        frac = float(np.nanmean(anytree))
        tl = "below" if frac > 0.8 else "above" if frac < 0.2 else "at"
        stats[run["id"]] = {"cover": round(cover), "lined": round(lined), "treeline": tl}
    return stats


def build(resort, out_dir):
    rid = resort["id"]
    data = json.load(open(os.path.join(ROOT, "data", "resorts", rid + ".json")))
    b = data["bounds"]
    bbox = [b[0] - PAD_LON, b[1] - PAD_LAT, b[2] + PAD_LON, b[3] + PAD_LAT]
    print("==", rid, bbox)
    pieces = read_chm(bbox)
    if not pieces:
        print("  no canopy data; skipping", rid, file=sys.stderr)
        return None
    lons, lats, hs = [], [], []
    for crs, tf, chm in pieces:
        lo, la, h = tree_tops(crs, tf, chm)
        keep = (lo >= bbox[0]) & (lo <= bbox[2]) & (la >= bbox[1]) & (la <= bbox[3])
        lons.append(lo[keep]); lats.append(la[keep]); hs.append(h[keep])
    lon = np.concatenate(lons); lat = np.concatenate(lats); h = np.concatenate(hs)
    types = np.zeros(len(lon), dtype=np.uint8); type_source = "none"
    nl = nlcd_classes(bbox)
    if nl is not None:
        cls, ncrs, ntf = nl
        x, y = transform("EPSG:4326", ncrs, lon.tolist(), lat.tolist())
        c, r = (~ntf) * (np.array(x), np.array(y))
        c = np.clip(c.astype(int), 0, cls.shape[1] - 1); r = np.clip(r.astype(int), 0, cls.shape[0] - 1)
        k = cls[r, c]
        rnd = (np.sin(lon * 12345.678 + lat * 98765.432) * 43758.5453) % 1
        types = np.where(k == 41, 1, np.where((k == 43) & (rnd < 0.5), 1, 0)).astype(np.uint8)
        type_source = "NLCD land cover"
    qx = np.clip(np.round((lon - bbox[0]) / (bbox[2] - bbox[0]) * 65535), 0, 65535).astype("<u2")
    qy = np.clip(np.round((lat - bbox[1]) / (bbox[3] - bbox[1]) * 65535), 0, 65535).astype("<u2")
    qh = np.clip(np.round(h * 4), 0, 255).astype(np.uint8)
    rec = np.zeros(len(lon), dtype=[("x", "<u2"), ("y", "<u2"), ("h", "u1"), ("t", "u1")])
    rec["x"] = qx; rec["y"] = qy; rec["h"] = qh; rec["t"] = types
    os.makedirs(out_dir, exist_ok=True)
    rec.tofile(os.path.join(out_dir, rid + ".bin"))
    st = run_stats(data, lon, lat, pieces)
    meta = {"id": rid, "bbox": [round(v, 6) for v in bbox], "count": int(len(lon)), "aspens": int(types.sum()),
            "heightMax": round(float(h.max()), 1) if len(h) else None, "heightMean": round(float(h.mean()), 1) if len(h) else None,
            "format": "uint16 x, uint16 y (0..65535 across bbox, y from south), uint8 height in 0.25 m, uint8 type (0 conifer, 1 aspen)",
            "sources": {"canopy": "Meta/WRI High Resolution Canopy Height Map v2 (CC BY 4.0)", "type": type_source},
            "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "runs": st}
    json.dump(meta, open(os.path.join(out_dir, rid + ".json"), "w"), separators=(",", ":"))
    print("  trees", len(lon), "aspens", int(types.sum()), "mean h", meta["heightMean"], "runs with stats", len(st))
    return meta


def main():
    only = set(sys.argv[1:])
    resorts = json.load(open(os.path.join(HERE, "resorts.json")))
    for r in resorts:
        if only and r["id"] not in only:
            continue
        try:
            build(r, os.path.join(ROOT, "data", "trees"))
        except Exception as e:  # noqa
            print("FAILED", r["id"], e, file=sys.stderr)


if __name__ == "__main__":
    main()
