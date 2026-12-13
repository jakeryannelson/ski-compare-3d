// Prototype B: CesiumJS (open source, no Cesium ion). Same free data as Prototype A:
// AWS terrarium terrain through a custom heightmap provider, USGS/USDA imagery,
// OpenStreetMap roads, buildings and towns, OSM runs and lifts, live snow.
/* global Cesium */
import { Frame, loadHeightfield, loadOsm, uToLon, vToLat, TERRARIUM, IMAGERY } from '../three/geo.js?v=1797204488';
import { refreshWeather, getWeather } from '../../js/weather.js';
import { snowProfile } from '../../js/snowmodel.js';

const RESORT = 'breckenridge';
const $ = (s) => document.querySelector(s);
const status = (t) => { $('#load-step').textContent = t; };

const index = await (await fetch('../../data/resorts.json')).json();
const meta = index.find((r) => r.id === RESORT);
const data = await (await fetch(`../../data/resorts/${RESORT}.json`)).json();
const b = data.bounds;
const frame = new Frame([b[0] - 0.09, b[1] - 0.07, b[2] + 0.09, b[3] + 0.07]);
refreshWeather([meta]).catch(() => {});

// ---- terrain: terrarium PNGs resampled into Cesium's geographic heightmap tiles
const demCache = new Map();
async function demTile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (!demCache.has(k)) {
    demCache.set(k, (async () => {
      const res = await fetch(TERRARIUM(z, x, y));
      if (!res.ok) return null;
      const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const cv = new OffscreenCanvas(256, 256); const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const px = ctx.getImageData(0, 0, 256, 256).data; const h = new Float32Array(65536);
      for (let i = 0, j = 0; i < 65536; i++, j += 4) h[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
      return h;
    })());
  }
  return demCache.get(k);
}
const SIZE = 65;
const terrainProvider = new Cesium.CustomHeightmapTerrainProvider({
  width: SIZE, height: SIZE,
  callback: async (x, y, level) => {
    const rect = terrainProvider.tilingScheme.tileXYToRectangle(x, y, level);
    const z = Math.min(13, level + 1);
    const n = 2 ** z;
    const out = new Float32Array(SIZE * SIZE);
    const need = new Map();
    const pts = [];
    for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
      const lon = Cesium.Math.toDegrees(rect.west + (rect.east - rect.west) * i / (SIZE - 1));
      const lat = Cesium.Math.toDegrees(rect.north - (rect.north - rect.south) * j / (SIZE - 1));
      const latC = Math.max(-85, Math.min(85, lat));
      const fx = (lon + 180) / 360 * n; const fy = (1 - Math.asinh(Math.tan(latC * Math.PI / 180)) / Math.PI) / 2 * n;
      const tx = Math.min(n - 1, Math.floor(fx)); const ty = Math.min(n - 1, Math.floor(fy));
      need.set(`${tx},${ty}`, [tx, ty]);
      pts.push([tx, ty, (fx - tx) * 256, (fy - ty) * 256]);
    }
    const tiles = new Map();
    await Promise.all([...need.values()].map(async ([tx, ty]) => tiles.set(`${tx},${ty}`, await demTile(z, tx, ty))));
    pts.forEach(([tx, ty, px, py], k) => {
      const h = tiles.get(`${tx},${ty}`);
      if (!h) return;
      const ix = Math.min(255, Math.max(0, Math.floor(px))); const iy = Math.min(255, Math.max(0, Math.floor(py)));
      out[k] = Math.max(0, h[iy * 256 + ix]);
    });
    return out;
  },
});

status('Starting globe');
const viewer = new Cesium.Viewer('cesium', {
  terrainProvider,
  baseLayer: new Cesium.ImageryLayer(new Cesium.UrlTemplateImageryProvider({
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', maximumLevel: 16,
    credit: 'USGS The National Map / USDA NAIP',
  })),
  baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false,
  animation: false, timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
  requestRenderMode: false,
});
const scene = viewer.scene;
scene.globe.enableLighting = true;
scene.globe.depthTestAgainstTerrain = true;
scene.fog.enabled = true;
scene.skyAtmosphere.show = true;
viewer.clock.currentTime = Cesium.JulianDate.now();
viewer.clock.shouldAnimate = true;

// ---- live snow as a globe material (elevation only: heightmap terrain carries no normals here)
const snowMat = new Cesium.Material({
  fabric: {
    type: 'LiveSnow',
    uniforms: { ok: 0, d0: 0, e0: 3000, grad: 0 },
    source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
      czm_material m = czm_getDefaultMaterial(materialInput);
      float depth = max(0., d0 + grad * (materialInput.height - e0));
      m.diffuse = vec3(.86, .89, .94);
      m.alpha = smoothstep(2., 30., depth) * ok * .85;
      return m;
    }`,
  },
});
scene.globe.material = snowMat;
function applyWeather() {
  const p = snowProfile(data, getWeather(RESORT));
  snowMat.uniforms.ok = p.ok ? 1 : 0;
  if (p.ok) { snowMat.uniforms.d0 = p.d0; snowMat.uniforms.e0 = p.e0; snowMat.uniforms.grad = p.grad; }
}
applyWeather();
refreshWeather([meta]).then(applyWeather).catch(() => {});

// ---- heights for overlays
status('Terrain');
const hf = await loadHeightfield(frame, 13, (d, n) => status(`Terrain ${d}/${n}`));
const H = (lon, lat) => hf.sample((lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2);

// ---- runs and lifts
const DIFF = { novice: '#2a9d4b', easy: '#2a9d4b', intermediate: '#1f6fe0', advanced: '#15181d', expert: '#15181d', freeride: '#15181d' };
const runInst = data.runs.filter((r) => r.c.length > 1).map((r) => new Cesium.GeometryInstance({
  geometry: new Cesium.GroundPolylineGeometry({ positions: Cesium.Cartesian3.fromDegreesArray(r.c.flat()), width: 3 }),
  attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString(DIFF[r.d] || '#7d8794').withAlpha(0.85)) },
}));
scene.groundPrimitives.add(new Cesium.GroundPolylinePrimitive({ geometryInstances: runInst, appearance: new Cesium.PolylineColorAppearance() }));
const lines = scene.primitives.add(new Cesium.PolylineCollection());
const chairs = scene.primitives.add(new Cesium.PointPrimitiveCollection());
const cables = [];
for (const l of data.lifts) {
  if (['magic_carpet', 'rope_tow', 'platter', 'drag_lift', 't-bar', 'j-bar'].includes(l.t)) continue;
  const pos = l.c.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat, H(lon, lat) + 12));
  lines.add({ positions: pos, width: 1.5, material: Cesium.Material.fromType('Color', { color: Cesium.Color.fromCssColorString('#2a2d33') }) });
  const a = l.c[0]; const c = l.c[l.c.length - 1];
  const len = l.len || 1000;
  for (let d = 0; d < len; d += 30) cables.push({ a, c, t: d / len, len, p: chairs.add({ pixelSize: 4, color: Cesium.Color.fromCssColorString('#23272e') }) });
}
scene.preRender.addEventListener((_, time) => {
  const dt = 1 / 60;
  for (const k of cables) {
    k.t = (k.t + (5 / k.len) * dt) % 1;
    const lon = k.a[0] + (k.c[0] - k.a[0]) * k.t; const lat = k.a[1] + (k.c[1] - k.a[1]) * k.t;
    k.p.position = Cesium.Cartesian3.fromDegrees(lon, lat, H(lon, lat) + 10);
  }
});

// ---- roads, buildings, towns
status('Roads and towns');
let osm = { roads: [], buildings: [], places: [], shields: [] };
try { osm = await loadOsm(frame, (d, n) => status(`Roads and towns ${d}/${n}`)); } catch (e) { console.warn(e); }
const ll = (uv) => [uToLon(uv[0]), vToLat(uv[1])];
const W = { motorway: 14, trunk: 11, primary: 9, secondary: 8, tertiary: 7, minor: 5, service: 3 };
const roadInst = osm.roads.filter((r) => r.pts.length > 1).map((r) => new Cesium.GeometryInstance({
  geometry: new Cesium.GroundPolylineGeometry({ positions: Cesium.Cartesian3.fromDegreesArray(r.pts.map(ll).flat()), width: Math.max(1.5, W[r.cls] / 4) }),
  attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString('#3a3d42')) },
}));
if (roadInst.length) scene.groundPrimitives.add(new Cesium.GroundPolylinePrimitive({ geometryInstances: roadInst, appearance: new Cesium.PolylineColorAppearance() }));
const bInst = [];
for (const bd of osm.buildings) {
  const ring = bd.ring.map(ll);
  if (ring.length < 4) continue;
  const g = Math.min(...ring.map(([lon, lat]) => H(lon, lat)));
  bInst.push(new Cesium.GeometryInstance({
    geometry: new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(ring.flat())), height: g - 1, extrudedHeight: g + Math.max(3, bd.h), vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT }),
    attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString('#8a6f5a')) },
  }));
}
if (bInst.length) scene.primitives.add(new Cesium.Primitive({ geometryInstances: bInst, appearance: new Cesium.PerInstanceColorAppearance({ translucent: false }) }));
for (const p of osm.places) {
  const [lon, lat] = ll(p.uv);
  viewer.entities.add({ position: Cesium.Cartesian3.fromDegrees(lon, lat, H(lon, lat) + 40), label: { text: p.name.toUpperCase(), font: '700 16px Barlow Condensed, sans-serif', fillColor: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK, outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE, disableDepthTestDistance: 50000 } });
}

// ---- fly in
$('#loading').classList.add('gone');
const [bx, by] = data.base.at; const [sx, sy] = data.summit.at;
const bearing = Math.atan2(sx - bx, sy - by);
viewer.camera.flyTo({
  destination: Cesium.Cartesian3.fromDegrees(bx - Math.sin(bearing) * 0.06, by - Math.cos(bearing) * 0.05, H(bx, by) + 3500),
  orientation: { heading: bearing, pitch: Cesium.Math.toRadians(-22), roll: 0 },
  duration: 7,
});
let frames = 0; let t0 = performance.now();
scene.postRender.addEventListener(() => { frames++; const t = performance.now(); if (t - t0 > 1000) { $('#fps').textContent = `${Math.round(frames * 1000 / (t - t0))} fps`; frames = 0; t0 = t; } });
window.__proto = { viewer, buildings: bInst.length, roads: roadInst.length, runs: runInst.length };
