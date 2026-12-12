// Live weather. Every number shown in the app comes out of this file, and
// every field is either a value the source returned or null ("missing").
//
// Sources (free, no key):
//   Open-Meteo forecast API      temps, wind, visibility, freezing level,
//                                modelled snow depth and snowfall
//   USDA NRCS SNOTEL (AWDB)      measured snow depth at the nearest station
//   NWS api.weather.gov          fallback for temps, wind, visibility and
//                                snow level when Open-Meteo is unavailable
import { fetchJson, store } from './util.js';

export const REFRESH_MS = 15 * 60 * 1000;
const OM_URL = 'https://api.open-meteo.com/v1/forecast';
const AWDB_URL = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
const NWS_URL = 'https://api.weather.gov';
const CACHE_KEY = 'wx-v1';

const cache = new Map(); // resort id -> weather record
const listeners = new Set();
let lastAttempt = 0;
let inflight = null;

export const getWeather = (id) => cache.get(id) || null;
export const onWeather = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const lastAttemptAt = () => lastAttempt;

// restore the last good snapshot so a reload inside 15 minutes costs no request
for (const rec of store.get(CACHE_KEY, []) || []) {
  if (rec && rec.id && Date.now() - rec.fetchedAt < 6 * 3600 * 1000) cache.set(rec.id, rec);
}

export function openMeteoUrl(resorts) {
  const pts = [];
  for (const r of resorts) pts.push([r.base.at, r.base.elev], [r.summit.at, r.summit.elev]);
  return `${OM_URL}?latitude=${pts.map((p) => p[0][1]).join(',')}&longitude=${pts.map((p) => p[0][0]).join(',')}` +
    `&elevation=${pts.map((p) => p[1]).join(',')}` +
    '&current=temperature_2m,snow_depth,snowfall,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,weather_code,cloud_cover' +
    '&hourly=temperature_2m,snowfall,freezing_level_height&past_days=7&forecast_days=1&timeformat=unixtime&timezone=GMT';
}

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One Open-Meteo location object -> the fields the app uses (metric). */
export function parseOpenMeteoLocation(L) {
  const c = L.current || {};
  const h = L.hourly || {};
  const t = h.time || [];
  let idx = -1;
  for (let i = 0; i < t.length; i++) {
    if (t[i] <= c.time) idx = i;
    else break;
  }
  // hourly snowfall is the sum over the hour ending at that timestamp (cm)
  const sum = (hours) => {
    if (idx < 0 || idx - hours + 1 < 0 || !h.snowfall) return null;
    let s = 0;
    for (let i = idx - hours + 1; i <= idx; i++) {
      if (n(h.snowfall[i]) == null) return null;
      s += h.snowfall[i];
    }
    return Math.round(s * 100) / 100;
  };
  const temps72 = [];
  if (idx >= 0 && h.temperature_2m) {
    for (let i = Math.max(0, idx - 71); i <= idx; i++) temps72.push(n(h.temperature_2m[i]));
  }
  const depth = n(c.snow_depth);
  return {
    time: n(c.time) != null ? c.time * 1000 : null,
    modelElev: n(L.elevation),
    tempC: n(c.temperature_2m),
    depthCm: depth == null ? null : Math.round(depth * 1000) / 10,
    snowNowCm: n(c.snowfall),
    snow24: sum(24),
    snow72: sum(72),
    snow168: sum(168),
    windKmh: n(c.wind_speed_10m),
    windDir: n(c.wind_direction_10m),
    gustKmh: n(c.wind_gusts_10m),
    visM: n(c.visibility),
    code: n(c.weather_code),
    cloud: n(c.cloud_cover),
    freezingM: idx >= 0 && h.freezing_level_height ? n(h.freezing_level_height[idx]) : null,
    temps72,
  };
}

function blankPoint() {
  return { time: null, tempC: null, depthCm: null, snowNowCm: null, snow24: null, snow72: null, snow168: null,
    windKmh: null, windDir: null, gustKmh: null, visM: null, code: null, cloud: null, freezingM: null, temps72: [] };
}

async function loadOpenMeteo(resorts) {
  const body = await fetchJson(openMeteoUrl(resorts));
  const arr = Array.isArray(body) ? body : [body];
  if (arr.length !== resorts.length * 2) throw new Error('Unexpected Open-Meteo response shape');
  const out = {};
  resorts.forEach((r, i) => {
    out[r.id] = { base: parseOpenMeteoLocation(arr[i * 2]), summit: parseOpenMeteoLocation(arr[i * 2 + 1]) };
  });
  return out;
}

// --- SNOTEL: measured snow depth (inches) at the nearest station ---------
// One request returns a week of hourly depth for every station. From that we
// take the latest depth and the measured depth GAIN over 24 h, 72 h and 7 days.
// Hourly timestamps are in Pacific Standard Time (UTC-8).
export const SNOTEL_MAX_KM = 10; // beyond this a station is shown but not used for fresh snow or coverage
const HOUR = 3600000;

/**
 * New snow from a depth series: sample the depth every 6 hours (median of the
 * readings around each mark, which removes one-inch sensor jitter) and add up
 * the rises. Settling between marks makes this read a little low, never high.
 * Returns inches, or null when the series does not cover the whole window.
 */
export function depthGain(points, hours) {
  if (!points.length) return null;
  const end = points[points.length - 1].t;
  const at = (t) => {
    const near = points.filter((p) => Math.abs(p.t - t) <= 3 * HOUR).map((p) => p.v).sort((x, y) => x - y);
    return near.length ? near[Math.floor(near.length / 2)] : null;
  };
  let gain = 0;
  let prev = at(end - hours * HOUR);
  if (prev == null) return null;
  for (let h = hours - 6; h >= 0; h -= 6) {
    const cur = at(end - h * HOUR);
    if (cur == null) return null;
    if (cur > prev) gain += cur - prev;
    prev = cur;
  }
  return gain;
}

async function snotelRequest(trip, duration, begin) {
  const body = await fetchJson(`${AWDB_URL}?stationTriplets=${trip.join(',')}&elements=SNWD&duration=${duration}&beginDate=${begin}&endDate=0`);
  const out = {};
  for (const st of body) {
    const series = (st.data || []).find((d) => d.stationElement && d.stationElement.elementCode === 'SNWD');
    if (!series || series.stationElement.storedUnitCode !== 'in') continue;
    const hourly = duration === 'HOURLY';
    const points = (series.values || []).filter((v) => n(v.value) != null)
      .map((v) => ({ t: Date.parse(hourly ? `${v.date.replace(' ', 'T')}:00-08:00` : `${v.date}T12:00:00-08:00`), v: v.value, date: v.date }))
      .filter((p) => Number.isFinite(p.t));
    if (!points.length) continue;
    const last = points[points.length - 1];
    const cm = (inches) => (inches == null ? null : Math.round(inches * 25.4) / 10);
    out[st.stationTriplet] = { depthCm: cm(last.v), depthIn: last.v, date: last.date, at: last.t, hourly,
      gain24: hourly ? cm(depthGain(points, 24)) : null, gain72: hourly ? cm(depthGain(points, 72)) : null, gain168: hourly ? cm(depthGain(points, 168)) : null };
  }
  return out;
}
async function loadSnotel(resorts) {
  const trip = [...new Set(resorts.filter((r) => r.snotel).map((r) => r.snotel.triplet))];
  if (!trip.length) return {};
  let out = {};
  try {
    out = await snotelRequest(trip, 'HOURLY', -170); // 170 hours back
  } catch { /* fall through to the daily series */ }
  const missing = trip.filter((t) => !out[t]);
  if (missing.length) Object.assign(out, await snotelRequest(missing, 'DAILY', -3));
  return out;
}

/**
 * Fresh snow for one window ('snow24' | 'snow72' | 'snow168'): the measured
 * SNOTEL depth gain when a station is close enough, else the model's summit
 * snowfall. Always says which one it is.
 */
export function freshSnow(w, key) {
  if (!w) return { cm: null, src: '' };
  const g = { snow24: 'gain24', snow72: 'gain72', snow168: 'gain168' }[key];
  const sn = w.snotel;
  if (sn && sn.km <= SNOTEL_MAX_KM && sn[g] != null) return { cm: sn[g], src: 'snotel' };
  const m = w.summit[key];
  return { cm: m, src: m == null ? '' : 'model' };
}

// --- NWS fallback ----------------------------------------------------------
function isoDurationMs(d) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(d || '');
  if (!m) return 3600000;
  return ((+m[1] || 0) * 24 + (+m[2] || 0)) * 3600000 + (+m[3] || 0) * 60000;
}
function nwsValueAt(series, now) {
  for (const v of (series && series.values) || []) {
    const [start, dur] = String(v.validTime).split('/');
    const s = Date.parse(start);
    if (now >= s && now < s + isoDurationMs(dur)) return n(v.value);
  }
  return null;
}
async function nwsPoint(at) {
  const key = `nws-grid:${at[1].toFixed(4)},${at[0].toFixed(4)}`;
  let grid = store.get(key);
  const headers = { Accept: 'application/geo+json' };
  if (!grid) {
    const p = await fetchJson(`${NWS_URL}/points/${at[1].toFixed(4)},${at[0].toFixed(4)}`, { headers });
    grid = p.properties && p.properties.forecastGridData;
    if (!grid || !grid.startsWith('https://api.weather.gov/')) throw new Error('NWS has no grid for this point');
    store.set(key, grid);
  }
  const g = await fetchJson(grid, { headers });
  const P = g.properties || {};
  const now = Date.now();
  const unit = (s, u) => (s && s.uom === u ? nwsValueAt(s, now) : null);
  const pt = blankPoint();
  pt.time = P.updateTime ? Date.parse(P.updateTime) : null;
  pt.tempC = unit(P.temperature, 'wmoUnit:degC');
  pt.windKmh = unit(P.windSpeed, 'wmoUnit:km_h-1');
  pt.windDir = unit(P.windDirection, 'wmoUnit:degree_(angle)');
  pt.gustKmh = unit(P.windGust, 'wmoUnit:km_h-1');
  pt.visM = unit(P.visibility, 'wmoUnit:m');
  pt.freezingM = unit(P.snowLevel, 'wmoUnit:m');
  pt.cloud = unit(P.skyCover, 'wmoUnit:percent');
  pt.gridElev = P.elevation && P.elevation.unitCode === 'wmoUnit:m' ? n(P.elevation.value) : null;
  return pt;
}
async function loadNws(resort) {
  const [base, summit] = await Promise.all([nwsPoint(resort.base.at), nwsPoint(resort.summit.at)]);
  return { base, summit };
}

/** Degree-hours above freezing over the last 72 h, at base and summit. */
function warmth(temps) {
  const vals = temps.filter((v) => v != null);
  if (vals.length < 24) return null;
  return Math.round(vals.reduce((s, v) => s + Math.max(0, v), 0) * (72 / vals.length));
}

/**
 * Fetch weather for the given resorts (index entries). Results land in the
 * cache and listeners fire once. Safe to call repeatedly; concurrent calls
 * share one request.
 */
export function refreshWeather(resorts, { force = false } = {}) {
  if (inflight) return inflight;
  const stale = resorts.filter((r) => {
    const w = cache.get(r.id);
    return force || !w || Date.now() - w.fetchedAt >= REFRESH_MS;
  });
  if (!stale.length) return Promise.resolve();
  lastAttempt = Date.now();
  inflight = (async () => {
    const now = Date.now();
    let om = null;
    let omError = null;
    try {
      om = await loadOpenMeteo(stale);
    } catch (e) {
      omError = e.message || 'Open-Meteo request failed';
    }
    let sn = {};
    let snError = null;
    try {
      sn = await loadSnotel(stale);
    } catch (e) {
      snError = e.message || 'SNOTEL request failed';
    }
    await Promise.all(stale.map(async (r) => {
      const rec = { id: r.id, fetchedAt: now, source: null, error: null, base: blankPoint(), summit: blankPoint(),
        snotel: null, snotelError: null, warmBase: null, warmSummit: null };
      if (om && om[r.id]) {
        rec.source = 'open-meteo';
        rec.base = om[r.id].base;
        rec.summit = om[r.id].summit;
      } else {
        rec.error = omError;
        try {
          const f = await loadNws(r);
          rec.source = 'nws';
          rec.base = f.base;
          rec.summit = f.summit;
        } catch (e) {
          rec.error = `${omError}; NWS: ${e.message || 'failed'}`;
        }
      }
      rec.warmBase = warmth(rec.base.temps72);
      rec.warmSummit = warmth(rec.summit.temps72);
      if (r.snotel) {
        const s = sn[r.snotel.triplet];
        if (s) rec.snotel = { ...s, name: r.snotel.name, elevM: r.snotel.elevFt * 0.3048, km: r.snotel.km };
        else rec.snotelError = snError || 'No recent reading';
      }
      rec.dataTime = rec.summit.time || rec.base.time;
      // keep the previous good reading visible (with its own timestamp) if this attempt got nothing
      const prev = cache.get(r.id);
      if (!rec.source && prev && prev.source) {
        cache.set(r.id, { ...prev, staleError: rec.error, lastTriedAt: now });
      } else {
        cache.set(r.id, rec);
      }
    }));
    store.set(CACHE_KEY, [...cache.values()].map((w) => ({ ...w, base: { ...w.base }, summit: { ...w.summit } })));
  })().finally(() => {
    inflight = null;
    listeners.forEach((f) => {
      try { f(); } catch (e) { console.error(e); }
    });
  });
  return inflight;
}

let timer = null;
/** Keep `getResorts()` fresh: checks every 30 s, refetches when 15 min old and the tab is visible. */
export function startAutoRefresh(getResorts) {
  const tick = () => {
    if (document.visibilityState !== 'visible') return;
    const rs = getResorts();
    if (rs.length) refreshWeather(rs);
  };
  if (timer) clearInterval(timer);
  timer = setInterval(tick, 30000);
  document.addEventListener('visibilitychange', tick);
  tick();
}

/** True when it is snowing now per the current weather code or snowfall rate. */
export function snowingNow(w) {
  if (!w) return 0;
  const s = w.summit;
  const codeSnow = [71, 73, 75, 77, 85, 86].includes(s.code);
  const rate = s.snowNowCm || 0;
  if (!codeSnow && rate <= 0) return 0;
  if (s.code === 75 || s.code === 86 || rate >= 1) return 3;
  if (s.code === 73 || rate >= 0.3) return 2;
  return 1;
}
