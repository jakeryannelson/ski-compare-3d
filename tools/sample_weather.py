#!/usr/bin/env python3
"""Save one real response from each weather source, requested exactly the way
the app requests it, into raw/weather/. Used to check the app's numbers
against the source."""
import json, os, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "raw", "weather")
UA = "ski-compare-3d data job (github.com/jakeryannelson/ski-compare-3d)"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/geo+json, application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return r.read()


def save(name, url):
    try:
        data = get(url)
        open(os.path.join(OUT, name), "wb").write(data)
        print("ok", name, len(data))
        return data
    except Exception as e:  # noqa
        open(os.path.join(OUT, name + ".err"), "w").write("%s\n%s\n" % (url, e))
        print("FAILED", name, e, file=sys.stderr)
        return None


def main():
    os.makedirs(OUT, exist_ok=True)
    idx = json.load(open(os.path.join(ROOT, "data", "resorts.json")))
    pts = []
    for r in idx:
        pts += [(r["base"]["at"], r["base"]["elev"]), (r["summit"]["at"], r["summit"]["elev"])]
    url = ("https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&elevation=%s"
           "&current=temperature_2m,snow_depth,snowfall,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,weather_code,cloud_cover"
           "&hourly=temperature_2m,snowfall,freezing_level_height&past_days=7&forecast_days=1&timeformat=unixtime&timezone=GMT") % (
        ",".join(str(p[0][1]) for p in pts), ",".join(str(p[0][0]) for p in pts), ",".join(str(p[1]) for p in pts))
    open(os.path.join(OUT, "openmeteo.url"), "w").write(url)
    save("openmeteo.json", url)
    trip = ",".join(sorted({r["snotel"]["triplet"] for r in idx if r.get("snotel")}))
    base = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets=%s&elements=SNWD" % trip
    save("snotel-daily.json", base + "&duration=DAILY&beginDate=-3&endDate=0")
    save("snotel-hourly.json", base + "&duration=HOURLY&beginDate=-1&endDate=0")
    save("snotel-hourly-170.json", base + "&duration=HOURLY&beginDate=-170&endDate=0")
    for r in idx:
        lon, lat = r["summit"]["at"]
        p = save("nws-points-%s.json" % r["id"], "https://api.weather.gov/points/%.4f,%.4f" % (lat, lon))
        if p:
            try:
                grid = json.loads(p)["properties"]["forecastGridData"]
                save("nws-grid-%s.json" % r["id"], grid)
            except Exception as e:  # noqa
                print("no grid url", r["id"], e, file=sys.stderr)
        time.sleep(1)
    json.dump({"sampledAt": int(time.time())}, open(os.path.join(OUT, "meta.json"), "w"))


if __name__ == "__main__":
    main()
