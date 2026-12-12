// The app's own snow-cover ESTIMATE. It is not a resort report.
//
// Inputs, all from live data or the terrain itself:
//   - snow depth: nearest SNOTEL station (measured) when one is within 10 km
//     and reported in the last 3 days, otherwise Open-Meteo's modelled depth;
//     Open-Meteo's base-to-summit difference sets how depth changes with height
//   - elevation, slope and aspect: sampled from the terrain tiles
//   - recent temperatures: degree-hours above freezing over the last 72 hours
//
// The same function drives the per-run good / thin / bare label and the
// white-versus-bare look of the 3D surface, so the picture and the labels agree.
import { clamp } from './util.js';
import { SNOTEL_MAX_KM } from './weather.js';

export const GOOD_CM = 50; // ~20 in
export const THIN_CM = 20; // ~8 in
const SNOTEL_MAX_AGE_MS = 3 * 86400000;

/** Build the depth/temperature profile for a resort, or {ok:false} when there is no depth data. */
export function snowProfile(resort, wx) {
  if (!wx || !resort.base || !resort.summit) return { ok: false, why: 'No weather data' };
  const eb = resort.base.elev;
  const es = resort.summit.elev;
  const db = wx.base.depthCm;
  const ds = wx.summit.depthCm;
  const span = Math.max(1, es - eb);
  const grad = db != null && ds != null ? Math.max(0, (ds - db) / span) : 0; // cm per metre of climb
  let e0;
  let d0;
  let anchor;
  const sn = wx.snotel;
  const snFresh = sn && sn.depthCm != null && sn.km <= SNOTEL_MAX_KM && Date.now() - sn.at < SNOTEL_MAX_AGE_MS;
  if (snFresh) {
    e0 = sn.elevM; d0 = sn.depthCm; anchor = 'snotel';
  } else if (ds != null) {
    e0 = es; d0 = ds; anchor = 'model';
  } else if (db != null) {
    e0 = eb; d0 = db; anchor = 'model';
  } else {
    return { ok: false, why: 'No snow depth from any source right now' };
  }
  const wb = wx.warmBase;
  const ws = wx.warmSummit;
  return {
    ok: true, anchor, e0, d0, grad, eb, es,
    // 0 = no thaw in 72 h, 1 = about three days averaging +2 C
    warmB: wb == null ? 0 : clamp(wb / 150, 0, 1),
    warmS: ws == null ? 0 : clamp(ws / 150, 0, 1),
    hasTemps: wb != null || ws != null,
  };
}

/** Effective snow depth (cm) at one spot. southness: 1 faces due south, -1 due north. */
export function effectiveDepth(p, elev, slopeDeg, southness) {
  const depth = Math.max(0, p.d0 + p.grad * (elev - p.e0));
  const f = clamp((elev - p.eb) / Math.max(1, p.es - p.eb), 0, 1);
  const warm = p.warmB + (p.warmS - p.warmB) * f;
  const a = southness > 0 ? southness : southness * 0.25;
  const sf = clamp((slopeDeg || 0) / 20, 0, 1);
  return depth * (1 - a * sf * (0.12 + 0.5 * warm));
}

export function levelFor(cm) {
  return cm >= GOOD_CM ? 'good' : cm >= THIN_CM ? 'thin' : 'bare';
}

/** Coverage estimate for one run or area record from the resort file. */
export function runCoverage(run, p) {
  if (!p || !p.ok || run.top == null || run.bot == null) return null;
  // judge a run by its lower third, where cover gives out first
  const elev = run.bot + (run.top - run.bot) / 3;
  const south = run.aspect == null ? 0 : Math.cos((run.aspect - 180) * Math.PI / 180);
  const cm = effectiveDepth(p, elev, run.slope, south);
  return { level: levelFor(cm), cm: Math.round(cm) };
}

// --------------------------------------------------------------- surface
function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177 | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// smooth value noise so partial cover breaks into soft patches, not squares
function patchNoise(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Paint one 256x256 surface tile from a terrarium DEM tile.
 * dem: Uint8ClampedArray RGBA of the DEM tile. Returns RGBA pixels.
 * With no profile the tile is a flat neutral grey: no data, no pretend snow.
 */
export function paintSurface(dem, z, x, y, p) {
  const N = 256;
  const out = new Uint8ClampedArray(N * N * 4);
  const elev = new Float32Array(N * N);
  for (let i = 0, j = 0; i < N * N; i++, j += 4) elev[i] = dem[j] * 256 + dem[j + 1] + dem[j + 2] / 256 - 32768;
  const latC = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z)));
  const res = 156543.03392 * Math.cos(latC) / 2 ** z; // metres per pixel
  const ok = p && p.ok;
  for (let py = 0; py < N; py++) {
    const yu = py > 0 ? py - 1 : py;
    const yd = py < N - 1 ? py + 1 : py;
    for (let px = 0; px < N; px++) {
      const i = py * N + px;
      const o = i * 4;
      const xl = px > 0 ? px - 1 : px;
      const xr = px < N - 1 ? px + 1 : px;
      const dzdx = (elev[py * N + xr] - elev[py * N + xl]) / ((xr - xl) * res);
      const dzdn = (elev[yu * N + px] - elev[yd * N + px]) / ((yd - yu) * res);
      const g = Math.hypot(dzdx, dzdn);
      const slope = Math.atan(g) * 57.29578;
      // ground: dry tan on gentle slopes, grey rock when steep
      const rock = clamp((slope - 28) / 16, 0, 1);
      let r = 156 + (124 - 156) * rock;
      let gg = 140 + (124 - 140) * rock;
      let b = 112 + (126 - 112) * rock;
      if (!ok) {
        r = 205; gg = 211; b = 218;
      } else {
        const south = g > 1e-4 ? dzdn / g : 0;
        const cm = effectiveDepth(p, elev[i], slope, south);
        const cover = clamp((cm - 2) / 28, 0, 1);
        let snowy = cover > 0.94;
        if (!snowy && cover > 0.05) {
          // world position on the zoom-13 pixel grid, so patches line up across zoom levels
          const k = 2 ** (13 - z);
          const gx = (x * N + px) * k;
          const gy = (y * N + py) * k;
          snowy = patchNoise(gx / 9, gy / 9) * 0.6 + patchNoise(gx / 2.5, gy / 2.5) * 0.4 < cover * 1.05 - 0.02;
        }
        if (snowy) {
          const deep = clamp(cm / 110, 0, 1);
          const mix = 0.6 + 0.4 * clamp(cm / 40, 0, 1);
          const sr = 226 + 26 * deep;
          const sg = 232 + 21 * deep;
          const sb = 240 + 15 * deep;
          r += (sr - r) * mix; gg += (sg - gg) * mix; b += (sb - b) * mix;
        }
      }
      out[o] = r; out[o + 1] = gg; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return out;
}
