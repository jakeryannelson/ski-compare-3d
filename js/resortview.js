// One 3D mountain: terrain, runs, lifts, labels, and the weather-driven look.
// Used on the resort page and, two or three at a time, in compare mode.
import * as ml from '../vendor/maplibre-gl.mjs';
import { paintSurface, snowProfile, runCoverage } from './snowmodel.js';
import { snowingNow } from './weather.js';
import { bearing, clamp, fmt } from './util.js';

const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const demUrl = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const DEM_MAXZOOM = 13;

export const DIFF = {
  1: { key: 'green', label: 'Green', color: '#2a9d4b', text: '#12672c' },
  2: { key: 'blue', label: 'Blue', color: '#1f6fe0', text: '#0f4ea8' },
  3: { key: 'black', label: 'Black', color: '#15181d', text: '#15181d' },
  4: { key: 'double', label: 'Double black', color: '#15181d', text: '#15181d' },
  0: { key: 'unrated', label: 'No rating in data', color: '#7d8794', text: '#566170' },
};
const DIFF_CLASS = { novice: 1, easy: 1, intermediate: 2, advanced: 3, expert: 4, freeride: 4, extreme: 4 };
export const COVER = {
  good: { label: 'Good', color: '#0f8f6b' },
  thin: { label: 'Thin', color: '#e0980f' },
  bare: { label: 'Bare', color: '#a9532a' },
};
export const LIFT_LABEL = {
  chair_lift: 'Chairlift', gondola: 'Gondola', cable_car: 'Tram', mixed_lift: 'Chair/gondola', drag_lift: 'Surface lift',
  't-bar': 'T-bar', 'j-bar': 'J-bar', platter: 'Platter', rope_tow: 'Rope tow', magic_carpet: 'Carpet', funicular: 'Funicular',
};

// ---------------------------------------------------------- trail data cache
const mem = new Map();
/** Load one mountain's runs and lifts on demand; cached in memory and in Cache Storage. */
export function loadResortData(meta) {
  if (mem.has(meta.id)) return mem.get(meta.id);
  const url = `data/resorts/${meta.id}.json?v=${encodeURIComponent(meta.osmTime || '')}`;
  const p = (async () => {
    let res = null;
    try {
      const c = await caches.open('ski-runs-v1');
      res = await c.match(url);
      if (!res) {
        res = await fetch(url);
        if (res.ok) c.put(url, res.clone()).catch(() => {});
      }
    } catch {
      res = await fetch(url);
    }
    if (!res.ok) throw new Error(`Trail data for ${meta.name} could not be loaded (HTTP ${res.status})`);
    return res.json();
  })();
  mem.set(meta.id, p);
  p.catch(() => mem.delete(meta.id));
  return p;
}

// ------------------------------------------------- weather-driven surface
const profiles = new Map(); // resort id -> current snow profile
let protocolReady = false;
function ensureProtocol() {
  if (protocolReady) return;
  protocolReady = true;
  ml.addProtocol('skisnow', async (params, abort) => {
    const m = /^skisnow:\/\/([^/]+)\/\d+\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    if (!m) throw new Error('bad surface url');
    const [, id, z, x, y] = m;
    const res = await fetch(demUrl(z, x, y), { signal: abort.signal });
    if (!res.ok) throw new Error(`terrain tile ${res.status}`);
    const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, 256, 256);
    const dem = ctx.getImageData(0, 0, 256, 256).data;
    const px = paintSurface(dem, +z, +x, +y, profiles.get(id));
    ctx.putImageData(new ImageData(px, 256, 256), 0, 0);
    return { data: await createImageBitmap(cv) };
  });
}

function windArrowImage() {
  const s = 64;
  const cv = Object.assign(document.createElement('canvas'), { width: s, height: s });
  const c = cv.getContext('2d');
  c.translate(s / 2, s / 2);
  c.beginPath(); // arrow pointing up (north); rotated per wind direction on the map
  c.moveTo(0, -26); c.lineTo(15, -4); c.lineTo(5.5, -4); c.lineTo(5.5, 24); c.lineTo(-5.5, 24); c.lineTo(-5.5, -4); c.lineTo(-15, -4);
  c.closePath();
  c.lineJoin = 'round';
  c.lineWidth = 5; c.strokeStyle = 'rgba(255,255,255,.95)'; c.stroke();
  c.fillStyle = '#6a2bd9'; c.fill();
  return c.getImageData(0, 0, s, s);
}

// --------------------------------------------------------- falling snow
class SnowFx {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.flakes = [];
    this.level = 0;
    this.raf = 0;
    this.wind = 0;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.tick = this.tick.bind(this);
    this.onVis = () => (document.hidden ? this.pause() : this.resume());
    document.addEventListener('visibilitychange', this.onVis);
  }
  set(level, windKmh = 0) {
    this.level = level;
    this.wind = clamp(windKmh / 40, 0, 1.6);
    const want = this.reduced ? 0 : [0, 60, 130, 220][level] || 0;
    while (this.flakes.length < want) this.flakes.push({ x: Math.random(), y: Math.random(), r: 0.8 + Math.random() * 1.9, v: 0.05 + Math.random() * 0.09, p: Math.random() * 6.3 });
    this.flakes.length = Math.min(this.flakes.length, want);
    this.cv.hidden = want === 0;
    if (want) this.resume(); else this.pause();
  }
  pause() { cancelAnimationFrame(this.raf); this.raf = 0; }
  resume() { if (!this.raf && this.flakes.length && !document.hidden) { this.last = performance.now(); this.raf = requestAnimationFrame(this.tick); } }
  tick(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = this.cv.clientWidth;
    const h = this.cv.clientHeight;
    if (this.cv.width !== Math.round(w * dpr) || this.cv.height !== Math.round(h * dpr)) {
      this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    }
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(255,255,255,.9)';
    c.beginPath();
    for (const f of this.flakes) {
      f.y += f.v * dt * 3.2;
      f.x += (this.wind * 0.12 + Math.sin(now / 900 + f.p) * 0.01) * dt * 3;
      if (f.y > 1.03) { f.y = -0.03; f.x = Math.random(); }
      if (f.x > 1.03) f.x -= 1.06;
      c.moveTo(f.x * w + f.r, f.y * h);
      c.arc(f.x * w, f.y * h, f.r, 0, 6.3);
    }
    c.fill();
    this.raf = requestAnimationFrame(this.tick);
  }
  destroy() { this.pause(); document.removeEventListener('visibilitychange', this.onVis); }
}

// ------------------------------------------------------------ the view
export class ResortView {
  /**
   * @param {HTMLElement} host   element that will hold the map
   * @param {object} meta        the resort's entry from data/resorts.json
   * @param {object} opts        { compact, onSelect(info|null), onReady() }
   */
  constructor(host, meta, opts = {}) {
    this.host = host;
    this.meta = meta;
    this.opts = opts;
    this.mode = 'difficulty';
    this.vis = { runs: true, lifts: true, labels: true, wind: true, fx: true };
    this.surfaceVer = 0;
    this.wx = null;
    this.profile = { ok: false };
    this.destroyed = false;
    host.classList.add('rv');
    this.mapEl = document.createElement('div');
    this.mapEl.className = 'rv-map';
    this.fog = document.createElement('div');
    this.fog.className = 'rv-fog';
    this.fxCanvas = document.createElement('canvas');
    this.fxCanvas.className = 'rv-fx';
    this.fxCanvas.hidden = true;
    this.msg = document.createElement('div');
    this.msg.className = 'rv-msg';
    this.msg.textContent = 'Loading terrain and trails…';
    host.append(this.mapEl, this.fog, this.fxCanvas, this.msg);
    this.fx = new SnowFx(this.fxCanvas);
    this.ready = this.init();
  }

  async init() {
    let data;
    try {
      data = await loadResortData(this.meta);
    } catch (e) {
      this.msg.textContent = e.message;
      throw e;
    }
    if (this.destroyed) return;
    this.data = data;
    this.buildFeatures();
    ensureProtocol();
    try {
      this.createMap();
    } catch (e) {
      this.msg.textContent = 'This device or browser could not start the 3D view (WebGL is unavailable). Weather and the run list still work.';
      this.map = null;
      return;
    }
    await new Promise((resolve) => this.map.once('load', resolve));
    if (this.destroyed) return;
    this.map.addImage('wind-arrow', windArrowImage(), { pixelRatio: 2 });
    this.msg.hidden = true;
    if (this.wx) this.setWeather(this.wx);
    if (this.opts.onReady) this.opts.onReady();
  }

  buildFeatures() {
    const d = this.data;
    const lineF = (coords, props) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
    const pt = (at, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: at } });
    const label = (r) => {
      if (!r.n) return '';
      if (r.k === 'snow_park' && !/park|pipe/i.test(r.n)) return `${r.n} (terrain park)`;
      if (r.gl && !/glade|tree|wood|forest/i.test(r.n)) return `${r.n} (glade)`;
      return r.n;
    };
    this.runIndex = new Map();
    const runs = d.runs.map((r) => {
      const dc = DIFF_CLASS[r.d] || 0;
      this.runIndex.set(r.id, { ...r, dc, kind: 'run' });
      return lineF(r.c, { id: r.id, n: label(r), nm: r.n || '', dc, cov: '' });
    });
    const areas = d.areas.map((a) => {
      const dc = DIFF_CLASS[a.d] || 0;
      this.runIndex.set(a.id, { ...a, dc, kind: 'area' });
      return { type: 'Feature', properties: { id: a.id, nm: a.n || '', dc, cov: '' }, geometry: { type: 'Polygon', coordinates: a.rings } };
    });
    const points = [];
    for (const a of d.areas) {
      if (!a.n) continue;
      const sub = a.k === 'snow_park' ? 'terrain park' : a.gl ? 'glades' : '';
      points.push(pt(a.at, { n: a.n, k: 'area', sub }));
    }
    for (const p of d.points) points.push(pt(p.at, { n: p.n, k: p.k, sub: '' }));
    this.liftIndex = new Map();
    const lifts = d.lifts.map((l) => {
      this.liftIndex.set(l.id, l);
      return lineF(l.c, { id: l.id, n: l.n || '', t: l.t });
    });
    const stations = [];
    for (const l of d.lifts) stations.push(pt(l.c[0], { id: l.id }), pt(l.c[l.c.length - 1], { id: l.id }));
    const fc = (features) => ({ type: 'FeatureCollection', features });
    this.fc = { runs: fc(runs), areas: fc(areas), points: fc(points), lifts: fc(lifts), stations: fc(stations), ridges: fc([]) };
  }

  createMap() {
    const d = this.data;
    const id = this.meta.id;
    const dcColor = ['match', ['get', 'dc'], 1, DIFF[1].color, 2, DIFF[2].color, 3, DIFF[3].color, 4, DIFF[4].color, DIFF[0].color];
    const dcText = ['match', ['get', 'dc'], 1, DIFF[1].text, 2, DIFF[2].text, 3, DIFF[3].text, 4, DIFF[4].text, DIFF[0].text];
    const runW = ['interpolate', ['linear'], ['zoom'], 10, 1.1, 13, 2.6, 15.5, 5];
    const font = ['Noto Sans Medium'];
    const style = {
      version: 8,
      glyphs: new URL('fonts/{fontstack}/{range}.pbf', document.baseURI).href.replace(/%7B/g, '{').replace(/%7D/g, '}'),
      sources: {
        dem: { type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: DEM_MAXZOOM,
          attribution: 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS Terrain Tiles</a>' },
        surface: { type: 'raster', tiles: [`skisnow://${id}/0/{z}/{x}/{y}`], tileSize: 256, minzoom: 8, maxzoom: DEM_MAXZOOM },
        runs: { type: 'geojson', data: this.fc.runs, attribution: 'Runs and lifts &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' },
        areas: { type: 'geojson', data: this.fc.areas },
        lifts: { type: 'geojson', data: this.fc.lifts },
        stations: { type: 'geojson', data: this.fc.stations },
        points: { type: 'geojson', data: this.fc.points },
        ridges: { type: 'geojson', data: this.fc.ridges },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#cdd6e0' } },
        { id: 'surface', type: 'raster', source: 'surface', paint: { 'raster-fade-duration': 0 } },
        { id: 'shade', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.34, 'hillshade-shadow-color': '#2c4a70', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#6f8aa6' } },
        { id: 'areas', type: 'fill', source: 'areas', paint: { 'fill-color': dcColor, 'fill-opacity': 0.14 } },
        { id: 'areas-line', type: 'line', source: 'areas', paint: { 'line-color': dcColor, 'line-width': 1.3, 'line-dasharray': [2, 2] } },
        { id: 'runs-casing', type: 'line', source: 'runs', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.9, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.1, 13, 4.6, 15.5, 8] } },
        { id: 'runs', type: 'line', source: 'runs', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': dcColor, 'line-width': runW } },
        { id: 'runs-double', type: 'line', source: 'runs', filter: ['==', ['get', 'dc'], 4], paint: { 'line-color': '#f6c915', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 13, 1.1, 15.5, 1.8], 'line-dasharray': [1.5, 3] } },
        { id: 'runs-hi', type: 'line', source: 'runs', filter: ['==', ['get', 'id'], '\u0000'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ff5a1f', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 13, 7, 15.5, 11], 'line-opacity': 0.85 } },
        { id: 'areas-hi', type: 'line', source: 'areas', filter: ['==', ['get', 'id'], '\u0000'], paint: { 'line-color': '#ff5a1f', 'line-width': 3.5 } },
        { id: 'lifts', type: 'line', source: 'lifts', paint: { 'line-color': '#c2183a', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 13, 2.2, 15.5, 3.4] } },
        { id: 'lifts-hi', type: 'line', source: 'lifts', filter: ['==', ['get', 'id'], '\u0000'], paint: { 'line-color': '#ff5a1f', 'line-width': 6, 'line-opacity': 0.8 } },
        { id: 'stations', type: 'circle', source: 'stations', minzoom: 11.5, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11.5, 2, 15, 4.5], 'circle-color': '#ffffff', 'circle-stroke-color': '#c2183a', 'circle-stroke-width': 1.6 } },
        { id: 'run-labels', type: 'symbol', source: 'runs', minzoom: 11.6, filter: ['!=', ['get', 'n'], ''],
          layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10.5, 15, 13.5], 'text-max-angle': 45, 'symbol-spacing': 240, 'text-padding': 3, 'text-letter-spacing': 0.02 },
          paint: { 'text-color': dcText, 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 1.7 } },
        { id: 'lift-labels', type: 'symbol', source: 'lifts', minzoom: 11.2, filter: ['!=', ['get', 'n'], ''],
          layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 11.5, 10.5, 15, 13], 'symbol-spacing': 320, 'text-offset': [0, -0.75], 'text-max-angle': 30 },
          paint: { 'text-color': '#8f0f2b', 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 1.7 } },
        { id: 'peaks', type: 'circle', source: 'points', filter: ['==', ['get', 'k'], 'peak'], paint: { 'circle-radius': 3, 'circle-color': '#1b2a3d', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
        { id: 'place-labels', type: 'symbol', source: 'points',
          layout: { 'text-field': ['case', ['!=', ['get', 'sub'], ''], ['format', ['get', 'n'], {}, '\n', {}, ['get', 'sub'], { 'font-scale': 0.8 }], ['get', 'n']],
            'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10.5, 14, 13.5], 'text-transform': 'uppercase', 'text-letter-spacing': 0.09,
            'text-offset': [0, 0.7], 'text-anchor': 'top', 'text-max-width': 8, 'text-padding': 4 },
          paint: { 'text-color': '#1b2a3d', 'text-halo-color': 'rgba(255,255,255,.92)', 'text-halo-width': 1.8 } },
        { id: 'wind', type: 'symbol', source: 'ridges',
          layout: { 'icon-image': 'wind-arrow', 'icon-rotate': ['get', 'rot'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
            'icon-size': ['get', 'size'], 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 11.5, 'text-offset': [0, 1.5], 'text-optional': true },
          paint: { 'text-color': '#4a16a8', 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 1.6 } },
      ],
      terrain: { source: 'dem', exaggeration: 1 },
      sky: { 'sky-color': '#7fb0de', 'horizon-color': '#dfeaf5', 'fog-color': '#eef3f8', 'fog-ground-blend': 0.75, 'horizon-fog-blend': 0.6, 'sky-horizon-blend': 0.7, 'atmosphere-blend': 0.4 },
    };
    const b = d.bounds;
    this.homeBearing = d.base && d.summit ? bearing(d.base.at, d.summit.at) : 0;
    this.map = new ml.Map({
      container: this.mapEl, style, attributionControl: false,
      bounds: [[b[0], b[1]], [b[2], b[3]]], fitBoundsOptions: { padding: 30 },
      maxPitch: 78, minZoom: 9.2, maxZoom: 16.5,
      maxBounds: [[b[0] - 0.45, b[1] - 0.35], [b[2] + 0.45, b[3] + 0.35]],
      pixelRatio: Math.min(window.devicePixelRatio || 1, this.opts.compact ? 1.5 : 2),
      fadeDuration: 120,
    });
    this.map.addControl(new ml.AttributionControl({ compact: true }), 'bottom-left');
    // start collapsed so the credit button does not cover the mountain; tap the (i) to read it
    this.map.once('load', () => { const a = this.mapEl.querySelector('.maplibregl-ctrl-attrib'); if (a) { a.classList.remove('maplibregl-compact-show'); a.removeAttribute('open'); } });
    this.map.on('error', (e) => console.warn('map:', e && e.error && e.error.message));
    this.map.on('click', (e) => this.onClick(e));
    this.map.on('mousemove', (e) => {
      const hit = this.map.queryRenderedFeatures(e.point, { layers: this.hitLayers() });
      this.map.getCanvas().style.cursor = hit.length ? 'pointer' : '';
    });
    this.resetCamera(false);
    this.ro = new ResizeObserver(() => this.map && this.map.resize());
    this.ro.observe(this.host);
  }

  hitLayers() {
    return ['runs', 'areas', 'lifts'].filter((l) => this.map.getLayer(l) && this.map.getLayoutProperty(l, 'visibility') !== 'none');
  }

  resetCamera(animate = true) {
    if (!this.map) return;
    const b = this.data.bounds;
    const narrow = this.host.clientWidth < 620;
    const pad = this.opts.compact ? 24 : narrow ? { top: 70, bottom: 150, left: 16, right: 16 } : { top: 80, bottom: 60, left: 40, right: 380 };
    const cam = this.map.cameraForBounds([[b[0], b[1]], [b[2], b[3]]], { bearing: this.homeBearing, pitch: 58, padding: pad });
    const to = { ...(cam || {}), bearing: this.homeBearing, pitch: 58 };
    if (cam && cam.zoom != null) to.zoom = cam.zoom + 0.55;
    if (animate) this.map.easeTo({ ...to, duration: 900 }); else this.map.jumpTo(to);
  }

  nudge(what) {
    if (!this.map) return;
    const m = this.map;
    if (what === 'left') m.easeTo({ bearing: m.getBearing() - 35, duration: 400 });
    else if (what === 'right') m.easeTo({ bearing: m.getBearing() + 35, duration: 400 });
    else if (what === 'tilt') m.easeTo({ pitch: m.getPitch() > 20 ? 0 : 60, duration: 500 });
    else if (what === 'in') m.zoomIn();
    else if (what === 'out') m.zoomOut();
    else this.resetCamera();
  }

  onClick(e) {
    const r = 9;
    const hits = this.map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: this.hitLayers() });
    if (!hits.length) { this.select(null); return; }
    const best = hits.find((h) => h.layer.id === 'runs') || hits.find((h) => h.layer.id === 'lifts') || hits[0];
    this.select(best.properties.id, best.layer.id === 'lifts');
  }

  /** Describe a run, area or lift for the info card. */
  describe(id, isLift) {
    if (isLift) {
      const l = this.liftIndex.get(id);
      return l ? { kind: 'lift', id, name: l.n, type: l.t, top: l.top, bot: l.bot, len: l.len, occ: l.occ, bubble: l.bubble } : null;
    }
    const r = this.runIndex.get(id);
    if (!r) return null;
    return { kind: r.kind, id, name: r.n, dc: r.dc, osmDifficulty: r.d, park: r.k === 'snow_park', glade: !!r.gl, snowmaking: !!r.sm, grooming: r.gr,
      top: r.top, bot: r.bot, len: r.len, slope: r.slope, aspect: r.aspect, cov: runCoverage(r, this.profile) };
  }

  select(id, isLift = false) {
    this.selected = id ? { id, isLift } : null;
    if (this.map) {
      const none = '\u0000';
      const rec = id && !isLift ? this.runIndex.get(id) : null;
      const runFilter = rec && rec.n ? ['==', ['get', 'nm'], rec.n] : ['==', ['get', 'id'], rec ? id : none];
      this.map.setFilter('runs-hi', runFilter);
      this.map.setFilter('areas-hi', runFilter);
      this.map.setFilter('lifts-hi', ['==', ['get', 'id'], isLift && id ? id : none]);
    }
    if (this.opts.onSelect) this.opts.onSelect(id ? this.describe(id, isLift) : null);
  }

  /** Fly to a run or lift by id and select it. */
  focus(id, isLift = false) {
    const rec = isLift ? this.liftIndex.get(id) : this.runIndex.get(id);
    if (!rec) return;
    this.select(id, isLift);
    if (!this.map) return;
    const pts = rec.c || (rec.rings && rec.rings[0]) || [];
    if (!pts.length) return;
    let w = 180; let s = 90; let e = -180; let n = -90;
    for (const p of pts) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); n = Math.max(n, p[1]); }
    const narrow = this.host.clientWidth < 620;
    this.map.fitBounds([[w, s], [e, n]], { padding: narrow ? { top: 90, bottom: 230, left: 40, right: 40 } : { top: 120, bottom: 120, left: 80, right: 420 }, maxZoom: 14.6, pitch: 55, bearing: this.map.getBearing(), duration: 900 });
  }

  setLayerGroup(key, on) {
    this.vis[key] = on;
    if (key === 'fx') { this.applyEffects(); return; }
    if (!this.map) return;
    const groups = {
      runs: ['areas', 'areas-line', 'runs-casing', 'runs', 'runs-double', 'runs-hi', 'areas-hi'],
      lifts: ['lifts', 'lifts-hi', 'stations'],
      labels: ['run-labels', 'lift-labels', 'place-labels', 'peaks'],
      wind: ['wind'],
    };
    for (const l of groups[key] || []) this.map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none');
    if (key === 'runs' && this.map.getLayer('run-labels')) this.map.setLayoutProperty('run-labels', 'visibility', on && this.vis.labels ? 'visible' : 'none');
    if (key === 'lifts' && this.map.getLayer('lift-labels')) this.map.setLayoutProperty('lift-labels', 'visibility', on && this.vis.labels ? 'visible' : 'none');
  }

  setColorMode(mode) {
    this.mode = mode;
    if (!this.map) return;
    const dc = ['match', ['get', 'dc'], 1, DIFF[1].color, 2, DIFF[2].color, 3, DIFF[3].color, 4, DIFF[4].color, DIFF[0].color];
    const cov = ['match', ['get', 'cov'], 'good', COVER.good.color, 'thin', COVER.thin.color, 'bare', COVER.bare.color, '#7d8794'];
    const c = mode === 'coverage' ? cov : dc;
    this.map.setPaintProperty('runs', 'line-color', c);
    this.map.setPaintProperty('areas', 'fill-color', c);
    this.map.setPaintProperty('areas-line', 'line-color', c);
    this.map.setLayoutProperty('runs-double', 'visibility', mode === 'coverage' || !this.vis.runs ? 'none' : 'visible');
  }

  /** Apply a weather record (or null): snow surface, coverage, sky, fog, snowfall, wind arrows. */
  setWeather(wx) {
    this.wx = wx;
    if (!this.data) return;
    this.profile = snowProfile(this.data, wx);
    // coverage estimate per run
    const counts = { good: 0, thin: 0, bare: 0, unknown: 0 };
    const apply = (f) => {
      const c = runCoverage(this.runIndex.get(f.properties.id), this.profile);
      f.properties.cov = c ? c.level : '';
      counts[c ? c.level : 'unknown']++;
    };
    this.fc.runs.features.forEach(apply);
    this.fc.areas.features.forEach(apply);
    this.counts = counts;
    // wind arrows on ridge points
    const s = wx ? wx.summit : null;
    const feats = [];
    if (s && s.windDir != null && s.windKmh != null) {
      const ridges = [...this.data.ridges].sort((a, b) => b[2] - a[2]);
      ridges.forEach((r, i) => feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [r[0], r[1]] },
        properties: { rot: (s.windDir + 180) % 360, size: 0.7 + clamp(s.windKmh / 60, 0, 1) * 0.6, label: i === 0 ? fmt.speed(s.windKmh) : '' } }));
    }
    this.fc.ridges.features = feats;
    if (!this.map || !this.map.isStyleLoaded) return;
    const m = this.map;
    const push = () => {
      if (this.destroyed) return;
      m.getSource('runs').setData(this.fc.runs);
      m.getSource('areas').setData(this.fc.areas);
      m.getSource('ridges').setData(this.fc.ridges);
      // repaint the surface only when the snow profile actually changed
      const sig = JSON.stringify(this.profile);
      if (sig !== this.profileSig) {
        this.profileSig = sig;
        profiles.set(this.meta.id, this.profile);
        this.surfaceVer++;
        m.getSource('surface').setTiles([`skisnow://${this.meta.id}/${this.surfaceVer}/{z}/{x}/{y}`]);
      }
      this.applySky();
    };
    if (m.loaded() || m.isStyleLoaded()) push(); else m.once('load', push);
    this.applyEffects();
  }

  applySky() {
    const s = this.wx ? this.wx.summit : null;
    const cloud = s && s.cloud != null ? s.cloud / 100 : 0.25;
    const vis = s && s.visM != null ? s.visM : 30000;
    const mix = (a, b, t) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
    const haze = clamp(1 - vis / 12000, 0, 1);
    this.map.setSky({
      'sky-color': mix([111, 168, 224], [150, 160, 172], cloud),
      'horizon-color': mix([223, 234, 245], [205, 211, 218], cloud),
      'fog-color': mix([238, 243, 248], [214, 219, 224], cloud),
      'fog-ground-blend': 0.85 - haze * 0.6,
      'horizon-fog-blend': 0.55 + haze * 0.4,
      'sky-horizon-blend': 0.7,
      'atmosphere-blend': 0.4,
    });
  }

  applyEffects() {
    const s = this.wx ? this.wx.summit : null;
    const vis = s ? s.visM : null;
    let fog = 0;
    if (vis != null) fog = vis < 500 ? 0.5 : vis < 2000 ? 0.36 : vis < 5000 ? 0.2 : vis < 10000 ? 0.08 : 0;
    this.fog.style.opacity = this.vis.fx ? fog : 0;
    this.fx.set(this.vis.fx ? snowingNow(this.wx) : 0, s && s.windKmh != null ? s.windKmh : 0);
  }

  /** Runs grouped by name for the list: [{key,id,name,dc,top,bot,len,segments,cov,park,glade}] */
  runList() {
    if (!this.data) return [];
    const groups = new Map();
    const order = { bare: 0, thin: 1, good: 2 };
    for (const r of this.runIndex.values()) {
      const key = r.n ? `${r.n}|${r.dc}` : r.id;
      const cov = runCoverage(r, this.profile);
      let g = groups.get(key);
      if (!g) {
        g = { key, id: r.id, name: r.n || null, dc: r.dc, top: r.top, bot: r.bot, len: 0, segments: 0, cov: cov ? cov.level : null, park: r.k === 'snow_park', glade: !!r.gl, area: r.kind === 'area' };
        groups.set(key, g);
      }
      g.segments++;
      g.len += r.len || 0;
      if (r.top != null) g.top = g.top == null ? r.top : Math.max(g.top, r.top);
      if (r.bot != null) g.bot = g.bot == null ? r.bot : Math.min(g.bot, r.bot);
      if (cov && (g.cov == null || order[cov.level] < order[g.cov])) g.cov = cov.level;
      g.park = g.park || r.k === 'snow_park';
      g.glade = g.glade || !!r.gl;
    }
    return [...groups.values()];
  }

  destroy() {
    this.destroyed = true;
    this.fx.destroy();
    if (this.ro) this.ro.disconnect();
    if (this.map) this.map.remove();
    this.host.replaceChildren();
    this.host.classList.remove('rv');
  }
}
