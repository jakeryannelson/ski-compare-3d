// Geography helpers for the prototype: Web Mercator <-> local metres, and
// loaders for terrain (AWS terrarium), aerial imagery (USGS/USDA) and
// OpenStreetMap vector tiles (OpenFreeMap). All free, no keys.
import { VectorTile, Pbf } from './vendor.js';

export const TERRARIUM = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
export const IMAGERY = (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
let ofmTiles = null; // resolved from the OpenFreeMap TileJSON (its path changes with each planet build)

export const lonToU = (lon) => (lon + 180) / 360;
export const latToV = (lat) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
export const uToLon = (u) => u * 360 - 180;
export const vToLat = (v) => Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180 / Math.PI;

/** A local frame: x east, z south (so -z is north, like three.js "forward"), y up, in metres. */
export class Frame {
  constructor(bbox) { // [west, south, east, north]
    this.bbox = bbox;
    this.u0 = lonToU((bbox[0] + bbox[2]) / 2);
    this.v0 = latToV((bbox[1] + bbox[3]) / 2);
    this.lat0 = (bbox[1] + bbox[3]) / 2;
    this.M = 2 * Math.PI * 6378137 * Math.cos(this.lat0 * Math.PI / 180); // metres per mercator unit at lat0
    this.uMin = lonToU(bbox[0]); this.uMax = lonToU(bbox[2]);
    this.vMin = latToV(bbox[3]); this.vMax = latToV(bbox[1]);
  }
  x(u) { return (u - this.u0) * this.M; }
  z(v) { return (v - this.v0) * this.M; }
  u(x) { return x / this.M + this.u0; }
  v(z) { return z / this.M + this.v0; }
  fromLonLat(lon, lat) { return [this.x(lonToU(lon)), this.z(latToV(lat))]; }
  get width() { return (this.uMax - this.uMin) * this.M; }
  get depth() { return (this.vMax - this.vMin) * this.M; }
}

export function tileRange(frame, z) {
  const n = 2 ** z;
  return { x0: Math.floor(frame.uMin * n), x1: Math.floor(frame.uMax * n), y0: Math.floor(frame.vMin * n), y1: Math.floor(frame.vMax * n), n };
}

async function loadImage(url, signal) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

/** Run promise factories with limited concurrency, reporting progress. */
async function pool(jobs, limit, onDone) {
  const out = new Array(jobs.length);
  let next = 0; let done = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      try { out[i] = await jobs[i](); } catch (e) { out[i] = null; console.warn(e.message); }
      done++; if (onDone) onDone(done, jobs.length);
    }
  }));
  return out;
}

/** Heightfield over the frame from terrarium tiles at zoom z. */
export async function loadHeightfield(frame, z, onProgress) {
  const r = tileRange(frame, z);
  const cols = r.x1 - r.x0 + 1; const rows = r.y1 - r.y0 + 1;
  const W = cols * 256; const H = rows * 256;
  const cv = new OffscreenCanvas(W, H);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) jobs.push(async () => {
    const img = await loadImage(TERRARIUM(z, x, y));
    ctx.drawImage(img, (x - r.x0) * 256, (y - r.y0) * 256);
  });
  await pool(jobs, 8, onProgress);
  const px = ctx.getImageData(0, 0, W, H).data;
  const h = new Float32Array(W * H);
  for (let i = 0, j = 0; i < h.length; i++, j += 4) h[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
  const n = 2 ** z;
  const hf = {
    W, H, data: h,
    // u,v (mercator 0..1) -> pixel
    sample(u, v) {
      let fx = (u * n - r.x0) * 256 - 0.5; let fy = (v * n - r.y0) * 256 - 0.5;
      fx = Math.max(0, Math.min(W - 1.001, fx)); fy = Math.max(0, Math.min(H - 1.001, fy));
      const ix = fx | 0; const iy = fy | 0; const ax = fx - ix; const ay = fy - iy;
      const i = iy * W + ix;
      return h[i] * (1 - ax) * (1 - ay) + h[i + 1] * ax * (1 - ay) + h[i + W] * (1 - ax) * ay + h[i + W + 1] * ax * ay;
    },
  };
  hf.at = (x, zz) => hf.sample(frame.u(x), frame.v(zz));
  return hf;
}

/** One stitched aerial image covering the frame, plus its mercator bounds for UVs. */
export async function loadImagery(frame, z, onProgress) {
  const r = tileRange(frame, z);
  const cols = r.x1 - r.x0 + 1; const rows = r.y1 - r.y0 + 1;
  const cv = new OffscreenCanvas(cols * 256, rows * 256);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#7d8a74'; ctx.fillRect(0, 0, cv.width, cv.height);
  const jobs = [];
  for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) jobs.push(async () => {
    const img = await loadImage(IMAGERY(z, x, y));
    ctx.drawImage(img, (x - r.x0) * 256, (y - r.y0) * 256);
  });
  await pool(jobs, 10, onProgress);
  return { canvas: cv, uMin: r.x0 / r.n, uMax: (r.x1 + 1) / r.n, vMin: r.y0 / r.n, vMax: (r.y1 + 1) / r.n };
}

/** OpenStreetMap features (roads, buildings, places) from OpenFreeMap vector tiles at z14. */
export async function loadOsm(frame, onProgress) {
  if (!ofmTiles) {
    const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
    ofmTiles = tj.tiles[0];
  }
  const z = 14;
  const r = tileRange(frame, z);
  const roads = []; const buildings = []; const places = []; const shields = []; const streets = []; const pois = [];
  const seenBuilding = new Set();
  const jobs = [];
  for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) jobs.push(async () => {
    const res = await fetch(ofmTiles.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    if (!res.ok) return;
    const vt = new VectorTile(new Pbf(new Uint8Array(await res.arrayBuffer())));
    const toUV = (ext) => (p) => [(x + p.x / ext) / r.n, (y + p.y / ext) / r.n];
    const t = vt.layers.transportation;
    if (t) for (let i = 0; i < t.length; i++) {
      const f = t.feature(i);
      if (f.type !== 2) continue;
      const cls = f.properties.class;
      if (!['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'].includes(cls)) continue;
      if (f.properties.brunnel === 'tunnel') continue;
      const conv = toUV(t.extent);
      for (const line of f.loadGeometry()) roads.push({ cls, pts: line.map(conv) });
    }
    const tn = vt.layers.transportation_name;
    if (tn) for (let i = 0; i < tn.length; i++) {
      const f = tn.feature(i);
      if (f.type === 2 && f.properties.name) for (const line of f.loadGeometry()) streets.push({ name: f.properties.name, cls: f.properties.class, pts: line.map(toUV(tn.extent)) });
      const ref = f.properties.ref;
      if (!ref || f.type !== 2 || !['motorway', 'trunk', 'primary'].includes(f.properties.class)) continue;
      const g = f.loadGeometry()[0];
      if (!g || g.length < 2) continue;
      const mid = g[Math.floor(g.length / 2)];
      shields.push({ ref, network: f.properties.network || '', cls: f.properties.class, uv: toUV(tn.extent)(mid) });
    }
    const b = vt.layers.building;
    if (b) for (let i = 0; i < b.length; i++) {
      const f = b.feature(i);
      if (f.type !== 3 || f.properties.hide_3d) continue;
      const conv = toUV(b.extent);
      // One feature can hold many buildings. Outer rings have positive area in tile
      // coordinates (y down); negative rings are courtyards, which we skip.
      let k = 0;
      for (const ring of f.loadGeometry()) {
        let area = 0;
        for (let a = 0, c = ring.length - 1; a < ring.length; c = a++) area += (ring[c].x - ring[a].x) * (ring[c].y + ring[a].y);
        if (area <= 0 || ring.length < 4) continue;
        const outer = ring.map(conv);
        // buildings cut at tile edges are drawn once per piece; skip exact duplicates
        const key = `${outer[0][0].toFixed(7)},${outer[0][1].toFixed(7)},${outer.length}`;
        if (seenBuilding.has(key)) continue;
        seenBuilding.add(key);
        buildings.push({ ring: outer, h: f.properties.render_height || 6, h0: f.properties.render_min_height || 0, id: (f.id || i) * 31 + k++ });
      }
    }
    const po = vt.layers.poi;
    if (po) for (let i = 0; i < po.length; i++) {
      const f = po.feature(i);
      if (f.type !== 1 || !f.properties.name) continue;
      const p = f.loadGeometry()[0][0];
      pois.push({ name: f.properties.name, cls: f.properties.class || '', sub: f.properties.subclass || '', uv: toUV(po.extent)(p) });
    }
    const pl = vt.layers.place;
    if (pl) for (let i = 0; i < pl.length; i++) {
      const f = pl.feature(i);
      const cls = f.properties.class;
      if (!['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood'].includes(cls) || !f.properties.name) continue;
      const p = f.loadGeometry()[0][0];
      places.push({ name: f.properties.name, cls, uv: toUV(pl.extent)(p) });
    }
  });
  await pool(jobs, 8, onProgress);
  // places repeat across tiles; keep one per name
  const byName = new Map();
  for (const p of places) if (!byName.has(p.name)) byName.set(p.name, p);
  const shieldSeen = new Set();
  const uniqShields = shields.filter((s) => { const k = `${s.ref}|${Math.round(s.uv[0] * 2 ** 12)}|${Math.round(s.uv[1] * 2 ** 12)}`; if (shieldSeen.has(k)) return false; shieldSeen.add(k); return true; });
  const poiSeen = new Set();
  const uniqPois = pois.filter((q) => { const k = `${q.name}|${Math.round(q.uv[0] * 2 ** 16)}|${Math.round(q.uv[1] * 2 ** 16)}`; if (poiSeen.has(k)) return false; poiSeen.add(k); return true; });
  return { roads, buildings, places: [...byName.values()], shields: uniqShields, streets, pois: uniqPois };
}
