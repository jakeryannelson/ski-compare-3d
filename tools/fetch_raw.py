#!/usr/bin/env python3
"""Download raw source data for each resort in tools/resorts.json into ./raw/.

Sources (all free, no key):
  - OpenStreetMap via the Overpass API (pistes, lifts, resort boundary, peaks)
  - AWS Terrain Tiles (terrarium PNG, zoom 13) for elevation sampling
  - USDA NRCS AWDB (SNOTEL station list per state)
"""
import json, math, os, sys, time, urllib.parse, urllib.request

UA = "ski-compare-3d data job (github.com/jakeryannelson/ski-compare-3d)"
OVERPASS = ["https://overpass-api.de/api/interpreter",
            "https://overpass.private.coffee/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter"]
DEM_Z = 13
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "raw")


def get(url, data=None, timeout=180):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def overpass(query):
    body = urllib.parse.urlencode({"data": query}).encode()
    last = None
    for attempt in range(4):
        for host in OVERPASS:
            try:
                raw = get(host, body)
                doc = json.loads(raw)
                if "elements" in doc:
                    return doc
                last = "no elements from " + host
            except Exception as e:  # noqa
                last = "%s: %s" % (host, e)
                print("  overpass retry:", last, file=sys.stderr)
            time.sleep(5 + attempt * 10)
    raise RuntimeError("Overpass failed: %s" % last)


def tile_xy(lat, lon, z):
    n = 2 ** z
    x = int((lon + 180.0) / 360.0 * n)
    y = int((1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n)
    return x, y


def main():
    only = set(sys.argv[1:])
    resorts = json.load(open(os.path.join(HERE, "resorts.json")))
    states = set()
    for r in resorts:
        if only and r["id"] not in only:
            continue
        s, w, n, e = r["bbox"]
        bb = "(%s,%s,%s,%s)" % (s, w, n, e)
        d = os.path.join(OUT, r["id"])
        os.makedirs(os.path.join(d, "dem"), exist_ok=True)
        print("==", r["id"])
        q = ("[out:json][timeout:170];("
             'way["piste:type"]%(b)s;relation["piste:type"]%(b)s;'
             'relation["route"="piste"]%(b)s;'
             'way["aerialway"]%(b)s;node["aerialway"="station"]%(b)s;'
             'nwr["landuse"="winter_sports"]%(b)s;relation["site"="piste"]%(b)s;'
             'node["natural"="peak"]["name"]%(b)s;node["place"="locality"]["name"]%(b)s;'
             'nwr["natural"~"^(cirque|ridge|valley)$"]["name"]%(b)s;'
             ");out geom;") % {"b": bb}
        doc = overpass(q)
        json.dump(doc, open(os.path.join(d, "osm.json"), "w"))
        print("  osm elements:", len(doc["elements"]))
        x0, y0 = tile_xy(n, w, DEM_Z)
        x1, y1 = tile_xy(s, e, DEM_Z)
        cnt = 0
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                p = os.path.join(d, "dem", "%d-%d-%d.png" % (DEM_Z, x, y))
                if os.path.exists(p):
                    continue
                png = get("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/%d/%d/%d.png" % (DEM_Z, x, y))
                open(p, "wb").write(png)
                cnt += 1
        print("  dem tiles:", cnt)
        states.add(r["state"])
        time.sleep(3)
    for st in sorted(states):
        url = ("https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?stationTriplets=*:%s:SNTL"
               "&returnForecastPointMetadata=false&returnReservoirMetadata=false&returnStationElements=false&activeOnly=true" % st)
        try:
            open(os.path.join(OUT, "snotel-%s.json" % st), "wb").write(get(url))
            print("snotel", st, "ok")
        except Exception as e:  # noqa
            print("snotel", st, "FAILED", e, file=sys.stderr)


if __name__ == "__main__":
    main()
