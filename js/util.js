// Small helpers shared by every module: DOM, storage, units and formatting.

export const $ = (sel, root = document) => root.querySelector(sel);

/** el('div', {class:'x', onclick: fn}, child, 'text') */
export function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(n.dataset, v);
      else n.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    n.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return n;
}

export const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch { /* storage may be unavailable; the app works without it */ }
  },
};

// ---------------------------------------------------------------- units
let imperial = store.get('units', 'imperial') !== 'metric';
const unitListeners = new Set();
export const isImperial = () => imperial;
export function setImperial(v) {
  imperial = !!v;
  store.set('units', imperial ? 'imperial' : 'metric');
  unitListeners.forEach((f) => f());
}
export const onUnits = (f) => unitListeners.add(f);

export const MISSING = '—';
const has = (v) => v != null && Number.isFinite(v);
// rounding a small negative to 0 must not print as "-0"
const num = (v, d = 0) => { const r = Number(v.toFixed(d)); return (Object.is(r, -0) ? 0 : r).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }); };
// snow amounts: one decimal under 10, but never a trailing .0 (SNOTEL reports whole inches)
const snowNumStr = (v) => v.toLocaleString('en-US', { maximumFractionDigits: v > 0 && v < 10 ? 1 : 0 });

/** Each formatter returns a plain string, or the dash when the value is missing. */
export const fmt = {
  temp: (c) => (has(c) ? `${num(imperial ? c * 9 / 5 + 32 : c)}°${imperial ? 'F' : 'C'}` : MISSING),
  // snow depth and snowfall arrive in centimetres
  snow: (cm) => {
    if (!has(cm)) return MISSING;
    if (imperial) {
      const inch = cm / 2.54;
      return `${snowNumStr(inch)} in`;
    }
    return `${snowNumStr(cm)} cm`;
  },
  snowNum: (cm) => {
    if (!has(cm)) return MISSING;
    const v = imperial ? cm / 2.54 : cm;
    return snowNumStr(v);
  },
  snowUnit: () => (imperial ? 'in' : 'cm'),
  elev: (m) => (has(m) ? (imperial ? `${num(Math.round(m * 3.28084 / 10) * 10)} ft` : `${num(Math.round(m))} m`) : MISSING),
  vert: (m) => (has(m) ? (imperial ? `${num(Math.round(m * 3.28084 / 10) * 10)} ft` : `${num(Math.round(m))} m`) : MISSING),
  dist: (m) => {
    if (!has(m)) return MISSING;
    if (imperial) return `${num(m / 1609.344, 1)} mi`;
    return m >= 1000 ? `${num(m / 1000, 1)} km` : `${num(m)} m`;
  },
  speed: (kmh) => (has(kmh) ? (imperial ? `${num(kmh / 1.609344)} mph` : `${num(kmh)} km/h`) : MISSING),
  vis: (m) => {
    if (!has(m)) return MISSING;
    if (imperial) {
      const mi = m / 1609.344;
      return mi >= 10 ? '10+ mi' : `${num(mi, mi < 1 ? 2 : 1)} mi`;
    }
    return m >= 16000 ? '16+ km' : m >= 1000 ? `${num(m / 1000, 1)} km` : `${num(m)} m`;
  },
  deg: (d) => (has(d) ? `${num(d)}°` : MISSING),
  time: (ms) => (has(ms) ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : MISSING),
  day: (iso) => {
    const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  },
  dateTime: (ms) => (has(ms) ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : MISSING),
};

const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg) => (has(deg) ? DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16] : MISSING);

export function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
  const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export async function fetchJson(url, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout || 20000);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: opts.headers });
    let body = null;
    try {
      body = await res.json();
    } catch { /* not JSON */ }
    if (!res.ok || (body && body.error === true)) {
      const reason = (body && (body.reason || body.detail || body.title)) || `HTTP ${res.status}`;
      const err = new Error(reason);
      err.status = res.status;
      throw err;
    }
    if (body == null) throw new Error('Empty response');
    return body;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Timed out');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
