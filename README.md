# Ski Compare 3D

Compare US ski mountains on the Ikon and Epic passes in 3D before picking where to ride:
real terrain, every named run and lift, and live weather. Static site, no build step, no keys.

Live: https://jakeryannelson.github.io/ski-compare-3d/

## Data sources (all free, no key)

| What | Source | Notes |
| --- | --- | --- |
| Runs, lifts, names, difficulty | OpenStreetMap via the Overpass API | Baked into `data/` weekly by the `Refresh trail data` workflow. Shown exactly as mapped. |
| Terrain | AWS Terrain Tiles (terrarium) | Loaded live by the browser; also sampled at build time for run elevation, slope and aspect. |
| Weather | Open-Meteo forecast API | Loaded live, refreshed every 15 minutes. Free tier is rate limited per visitor IP and is for non-commercial use. |
| Weather fallback | NWS api.weather.gov | Used when Open-Meteo fails. No snow depth or past snowfall. |
| Measured snow depth and fresh snow | USDA NRCS SNOTEL (AWDB REST) | Nearest station within 15 km, with distance shown. Within 10 km its hourly depth also gives measured fresh snow (sum of rises at 6-hour marks over 24 h, 72 h, 7 days). Otherwise fresh snow falls back to the Open-Meteo model and is tagged "model". |

Nothing is invented: a run with no name in OpenStreetMap is drawn unlabeled, and a weather field a source
does not return shows as a dash.

## The coverage estimate

`js/snowmodel.js` is the whole model. It is this app's estimate, not a resort report, and the UI says so
wherever it appears. Snowmaking and grooming are not modelled.

## Adding a resort

1. Add an entry to `tools/resorts.json` (id, name, state, pass, a search bbox, a regex matching the
   resort's `landuse=winter_sports` name in OpenStreetMap, and the official conditions URL).
2. Run the `Refresh trail data` workflow. It rebuilds `data/resorts.json` and `data/resorts/<id>.json`.

## Running locally

Any static file server works: `python3 -m http.server` in the repo root, then open http://localhost:8000.

## Credits and licenses

Map data © OpenStreetMap contributors (ODbL). Terrain: AWS Terrain Tiles / Mapzen (see their attribution list).
Weather: Open-Meteo (CC BY 4.0) and the US National Weather Service. Snow depth: USDA NRCS.
MapLibre GL JS (BSD-3-Clause, `vendor/`). Noto Sans (SIL OFL, `fonts/`). State outlines from us-atlas (US Census).
Not affiliated with Ikon Pass, Epic Pass, or any resort.
