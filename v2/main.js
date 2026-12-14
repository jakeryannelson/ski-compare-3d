// Ski Compare 3D, renderer v2: Breckenridge style frames and the base for the full build.
import { THREE, MapControls, SunCalc } from './vendor.js';
import { Frame, loadHeightfield, loadImagery, loadOsm } from './geo.js?v=1797216497';
import { atmo, withAtmo } from './atmo.js?v=1797216497';
import { buildTerrain, buildRunMask, snowU } from './terrain.js?v=1797216497';
import { Trees, treeU, treesFromImagery } from './trees.js?v=1797216497';
import { buildLifts } from './lifts.js?v=1797216497';
import { Labels } from './labels.js?v=1797216497';
import { NearGround } from './near.js?v=1797216497';
import { fetch3dep, toMerc } from './dem3dep.js?v=1797216497';
import { buildBoundary } from './boundary.js?v=1797216497';
import { buildRocks, rockU } from './rocks.js?v=1797216497';
import { LightBake } from './lightbake.js?v=1797216497';
import { buildTown } from './town.js?v=1797216497';
import { buildPost } from './post.js?v=1797216497';
import { refreshWeather, getWeather, snowingNow, freshSnow } from '../js/weather.js';
import { snowProfile, runCoverage } from '../js/snowmodel.js';
import { loadSeasons, readDay, drawSeason } from './season.js?v=1797216497';

const RESORT = 'breckenridge';
const qs = new URLSearchParams(location.search);
const $ = (s) => document.querySelector(s);
const status = (t) => { $('#load-step').textContent = t; };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const coarse = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const QI = { low: 0, med: 1, high: 2 }[qs.get('q')] ?? (coarse ? 1 : 2);
const TIER = [
  { name: 'Low', demZ: 12, seg: 260, innerZ: 14, outerZ: 12, shadows: false, dpr: 1, ao: false, bloom: false, msaa: 0, treesMax: 120000, treesNear: 6000, treesMid: 25000, treeNearR: 350, treeMidR: 2200, treesHero: 0, treeHeroR: 0, nearN: 0, nearStep: 2, demTiles: 0, demPx: 0, rocks: 0, rockStep: 30, lightRes: 512, detTiles: 0, detPx: 0, cars: 40, people: 60, skiers: 80, chimneys: 30 },
  { name: 'Medium', demZ: 13, seg: 420, innerZ: 14, outerZ: 13, shadows: false, dpr: 1.5, ao: false, bloom: true, msaa: 0, treesMax: 350000, treesNear: 15000, treesMid: 80000, treeNearR: 600, treeMidR: 3500, treesHero: 1200, treeHeroR: 130, nearN: 200, nearStep: 2, demTiles: 1, demPx: 1000, rocks: 9000, rockStep: 22, lightRes: 768, detTiles: 2, detPx: 1000, cars: 110, people: 180, skiers: 200, chimneys: 80 },
  { name: 'High', demZ: 13, seg: 820, innerZ: 15, outerZ: 13, shadows: true, dpr: 2, ao: false, bloom: true, msaa: 4, treesMax: 1500000, treesNear: 60000, treesMid: 320000, treeNearR: 1100, treeMidR: 6500, treesHero: 2600, treeHeroR: 200, nearN: 320, nearStep: 1.5, demTiles: 2, demPx: 760, rocks: 26000, rockStep: 14, lightRes: 1024, detTiles: 3, detPx: 1200, cars: 240, people: 420, skiers: 420, chimneys: 160 },
][QI];

// ---------------------------------------------------------------- renderer
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: qs.has('frame') });
renderer.setPixelRatio(qs.has('pr') ? +qs.get('pr') : Math.min(devicePixelRatio || 1, TIER.dpr));
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.66;
renderer.shadowMap.enabled = TIER.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(new URLSearchParams(location.search).get('mock') === 'hud' ? 70 : 42, innerWidth / innerHeight, 10, 300000);
const post = buildPost(renderer, scene, camera, TIER);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight, false); post.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
});

// -------------------------------------------------------------------- data
status('Loading Breckenridge');
const index = await (await fetch('../data/resorts.json')).json();
const meta = index.find((r) => r.id === RESORT);
const data = await (await fetch(`../data/resorts/${RESORT}.json`)).json();
const b = data.bounds;
const inner = new Frame([b[0] - 0.04, b[1] - 0.03, b[2] + 0.04, b[3] + 0.03]);
const frame = new Frame([b[0] - 0.13, b[1] - 0.1, b[2] + 0.13, b[3] + 0.1]);
refreshWeather([meta]).catch(() => {});
let treeMeta = null;
const treeMetaP = fetch(`../data/trees/${RESORT}.json?v=1797216497`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
status('Terrain');
const hf = await loadHeightfield(frame, TIER.demZ, (d, n) => status(`Terrain ${d}/${n}`));
status('Aerial imagery');
const [outerImg, innerImg] = await Promise.all([
  loadImagery(frame, TIER.outerZ, (d, n) => status(`Aerial imagery ${d}/${n}`)),
  loadImagery(inner, TIER.innerZ, (d, n) => status(`Close-up imagery ${d}/${n}`)),
]);
// real trees first: their positions also trace the trail edges in the run mask
treeMeta = await treeMetaP;
let treesLL = null;
if (treeMeta && treeMeta.count) {
  try {
    status('Trees');
    const buf = await (await fetch(`../data/trees/${RESORT}.bin?v=1797216497`)).arrayBuffer();
    const dv = new DataView(buf); const n = buf.byteLength / 6; const bb = treeMeta.bbox;
    treesLL = { n, lon: new Float64Array(n), lat: new Float64Array(n), h: new Float32Array(n), t: new Uint8Array(n) };
    for (let i = 0; i < n; i++) { const o = i * 6; treesLL.lon[i] = bb[0] + dv.getUint16(o, true) / 65535 * (bb[2] - bb[0]); treesLL.lat[i] = bb[1] + dv.getUint16(o + 2, true) / 65535 * (bb[3] - bb[1]); treesLL.h[i] = dv.getUint8(o + 4) / 4; treesLL.t[i] = dv.getUint8(o + 5); }
  } catch (e) { console.warn(e); treesLL = null; }
}
status('Trail edges');
const runMask = buildRunMask(inner, data, QI === 2 ? 3 : 5, treesLL);

// ------------------------------------------------------------------ terrain
const terr = buildTerrain({ frame, hf, seg: TIER.seg, outerImg, innerImg, runMask, renderer });
const { groundY } = terr;
scene.add(terr.mesh);
// measured terrain over the resort: USGS 3DEP, fetched in tiles and cached
let demNote = '';
if (TIER.demTiles) {
  status('Measured terrain (USGS 3DEP)');
  const slowNote = setTimeout(() => { if (!got) status('Measured terrain (USGS 3DEP). First visit downloads it, later visits load from your cache.'); }, 6000);
  const n = TIER.demTiles; const px = TIER.demPx;
  const aspect = inner.depth / inner.width; const w = px; const h = Math.round(px * aspect);
  const jobs = []; let got = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u0 = inner.uMin + (inner.uMax - inner.uMin) * i / n; const u1 = inner.uMin + (inner.uMax - inner.uMin) * (i + 1) / n;
    const v0 = inner.vMin + (inner.vMax - inner.vMin) * j / n; const v1 = inner.vMin + (inner.vMax - inner.vMin) * (j + 1) / n;
    const [mx0, my1] = toMerc(u0, v0); const [mx1, my0] = toMerc(u1, v1);
    jobs.push(fetch3dep(mx0, my0, mx1, my1, w, h, { timeoutMs: coarse ? 25000 : 60000 }).then((d) => { got++; status(`Measured terrain (USGS 3DEP) ${got}/${n * n}`); return d; }));
  }
  const parts = await Promise.all(jobs); clearTimeout(slowNote);
  if (parts.every(Boolean)) {
    const W = w * n; const H = h * n; const data = new Float32Array(W * H);
    parts.forEach((d, k) => { const ti = k % n; const tj = Math.floor(k / n); for (let y = 0; y < h; y++) data.set(d.subarray(y * w, y * w + w), (tj * h + y) * W + ti * w); });
    const mid = terr.setFine({ x0: frame.x(inner.uMin), x1: frame.x(inner.uMax), z0: frame.z(inner.vMin), z1: frame.z(inner.vMax), W, H, data }, 1);
    scene.add(mid);
    demNote = `Terrain: USGS 3DEP at about ${Math.round(inner.width / W)} m over the resort.`;
  } else demNote = 'USGS 3DEP did not answer in time; terrain is the coarser AWS model.';
}
// mountain-scale light: peak shadows and sky occlusion from the measured heightfield
status('Shading the mountain');
const ix0 = frame.x(inner.uMin); const ix1 = frame.x(inner.uMax); const iz0 = frame.z(inner.vMin); const iz1 = frame.z(inner.vMax);
const lightBake = new LightBake(terr, [Math.max(terr.x0, ix0 - 2500), Math.max(terr.z0, iz0 - 2500), Math.min(terr.x1, ix1 + 2500), Math.min(terr.z1, iz1 + 2500)], TIER.lightRes);
console.info('sky occlusion baked in', Math.round(lightBake.skyMs), 'ms');
// finer measured detail (3-4 m) streams in after the scene is up
async function loadDetail() {
  if (!TIER.detTiles) return;
  const n = TIER.detTiles; const w = TIER.detPx; const h = Math.round(w * inner.depth / inner.width);
  const jobs = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u0 = inner.uMin + (inner.uMax - inner.uMin) * i / n; const u1 = inner.uMin + (inner.uMax - inner.uMin) * (i + 1) / n;
    const v0 = inner.vMin + (inner.vMax - inner.vMin) * j / n; const v1 = inner.vMin + (inner.vMax - inner.vMin) * (j + 1) / n;
    const [mx0, my1] = toMerc(u0, v0); const [mx1, my0] = toMerc(u1, v1);
    jobs.push(fetch3dep(mx0, my0, mx1, my1, w, h, { timeoutMs: 120000 }));
  }
  const parts = await Promise.all(jobs);
  if (!parts.every(Boolean)) { console.warn('3DEP detail incomplete'); return; }
  const W = w * n; const H = h * n; const hgt = new Float32Array(W * H);
  parts.forEach((d, k) => { const ti = k % n; const tj = Math.floor(k / n); for (let y = 0; y < h; y++) hgt.set(d.subarray(y * w, y * w + w), (tj * h + y) * W + ti * w); });
  const px = (ix1 - ix0) / W; const pz = (iz1 - iz0) / H; const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const xl = Math.max(0, x - 1); const xr = Math.min(W - 1, x + 1); const yu = Math.max(0, y - 1); const yd = Math.min(H - 1, y + 1);
    const gx = (hgt[y * W + xr] - hgt[y * W + xl]) / ((xr - xl) * px); const gz = (hgt[yd * W + x] - hgt[yu * W + x]) / ((yd - yu) * pz);
    const l = Math.hypot(gx, 1, gz); const k = (y * W + x) * 4;
    out[k] = Math.round((-gx / l * 0.5 + 0.5) * 255); out[k + 1] = Math.round((1 / l * 0.5 + 0.5) * 255); out[k + 2] = Math.round((-gz / l * 0.5 + 0.5) * 255); out[k + 3] = 255;
  }
  terr.setDetail(out, W, H, [ix0, iz0, ix1, iz1]);
  demNote = `Terrain: USGS 3DEP, ${Math.round(inner.width / (TIER.demTiles * TIER.demPx))} m mesh with ${(inner.width / W).toFixed(1)} m shading detail over the resort.`;
  $('#tree-note').textContent = [demNote, treeNote].filter(Boolean).join(' ');
}
const localToMerc = (x, z) => toMerc(frame.uMin + (x - terr.x0) / (terr.x1 - terr.x0) * (frame.uMax - frame.uMin), frame.vMin + (z - terr.z0) / (terr.z1 - terr.z0) * (frame.vMax - frame.vMin));
const nearGround = new NearGround({ terr, runMask, tier: TIER, scene, localToMerc, fetch3dep });
const surfaceY = (x, z) => nearGround.heightAt(x, z);

// ---------------------------------------------------------------- lighting
const sun = new THREE.DirectionalLight(0xffffff, 3);
const hemi = new THREE.HemisphereLight(0xbcd4f0, 0x5a5348, 0.8);
scene.add(sun, sun.target, hemi);
if (TIER.shadows) {
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
  const s = Math.max(inner.width, inner.depth) * 0.62;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 100, far: 140000 });
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 25;
}
// Art-directed sky: zenith-to-horizon gradient, sun disc and glow, stars at night.
// The horizon color also drives the distance haze so land and sky meet cleanly.
const skyU = { uZen: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uSunD: { value: new THREE.Vector3(0, 1, 0) },
  uSunC: { value: new THREE.Color(1, 0.9, 0.75) }, uGlow: { value: 1 }, uNightS: { value: 0 }, uCloud: { value: 0 }, uGain: { value: 1.7 }, uDisc: { value: 1 } };
const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
  uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position = p.xyww; }',
  fragmentShader: `uniform vec3 uZen, uHor, uSunD, uSunC; uniform float uGlow, uNightS, uCloud, uGain, uDisc; varying vec3 vD;
    float h(vec3 p){ p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main(){
      vec3 d = normalize(vD); float up = max(d.y, 0.);
      vec3 c = mix(uHor, uZen, pow(up, .55));
      c = mix(c, uHor * .8, smoothstep(0., -.08, d.y));
      float s = max(dot(d, normalize(uSunD)), 0.);
      c += uSunC * (pow(s, 6.) * .35 + pow(s, 64.) * .5) * uGlow * (1. - uCloud * .8);
      c += uSunC * smoothstep(.9996, .99985, s) * 30. * uDisc * (1. - uCloud) * step(0., uSunD.y + .02);
      vec3 q = floor(d * 700.); float st = step(.9985, h(q)) * up * uNightS * (1. - uCloud);
      c += vec3(st * 1.5);
      gl_FragColor = vec4(c * uGain, 1.);
    }` }));
sky.scale.setScalar(200000); sky.frustumCulled = false; sky.renderOrder = -1; scene.add(sky);
// image-based light from our own sky, so snow, glass and paint reflect the real sky color
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene(); const envSky = new THREE.Mesh(sky.geometry, sky.material); envSky.scale.setScalar(900); envSky.frustumCulled = false; envScene.add(envSky);
let envRT = null; let envKey = '';
scene.environmentIntensity = 0.5;
function refreshEnv() {
  const k = skyU.uZen.value.getHexString() + skyU.uHor.value.getHexString() + skyU.uSunD.value.toArray().map((v) => v.toFixed(2)).join() + skyU.uCloud.value.toFixed(2);
  if (k === envKey) return; envKey = k;
  skyU.uDisc.value = 0; const rt = pmrem.fromScene(envScene, 0, 1, 2000); skyU.uDisc.value = 1;
  if (envRT) envRT.dispose(); envRT = rt; scene.environment = rt.texture;
}
// sun shadows follow the camera: sharp near the viewer, the whole resort when high up
let sunDirNow = new THREE.Vector3(0, 1, 0);
function updateShadow() {
  if (!TIER.shadows) return;
  const above = camera.position.y - groundY(camera.position.x, camera.position.z);
  const full = Math.max(inner.width, inner.depth) * 0.62;
  const S = Math.min(full, Math.max(140, above * 1.8 + 110));
  const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); fwd.y = 0; if (fwd.lengthSq() > 1e-6) fwd.normalize();
  const c = S >= full ? new THREE.Vector3((terr.x0 + terr.x1) / 2, 3200, (terr.z0 + terr.z1) / 2)
    : camera.position.clone().addScaledVector(fwd, S * 0.55);
  const texel = (2 * S) / sun.shadow.mapSize.x;
  c.x = Math.round(c.x / texel) * texel; c.z = Math.round(c.z / texel) * texel; c.y = groundY(c.x, c.z);
  const cam = sun.shadow.camera;
  if (Math.abs(cam.right - S) > 1e-3) { Object.assign(cam, { left: -S, right: S, top: S, bottom: -S }); cam.updateProjectionMatrix(); }
  const dist = Math.min(60000, S * 6 + 3000);
  cam.near = 10; cam.far = dist * 2; cam.updateProjectionMatrix();
  sun.target.position.copy(c); sun.position.copy(c).addScaledVector(sunDirNow, dist);
  sun.shadow.normalBias = texel * 1.5; sun.shadow.bias = -0.0002;
}

// --------------------------------------------------------------------- lifts
const liftGroup = new THREE.Group(); scene.add(liftGroup);
const lifts = buildLifts({ data, frame, groundY, group: liftGroup });

// ------------------------------------------------------------ rugged ground
status('Rocks and cliffs');
const rocks = buildRocks({ scene, terr, inner, frame, runMask, tier: TIER, shadows: TIER.shadows });

// --------------------------------------------------------------------- trees
status('Trees');
const trees = new Trees(scene, TIER);
let treeNote = '';
function placeBakedTrees() {
  const n = treesLL.n; const stride = Math.max(1, Math.ceil(n / TIER.treesMax));
  const out = new Float32Array(Math.ceil(n / stride) * 5); let k = 0; let dropped = 0;
  for (let i = 0; i < n; i += stride) {
    const [x, z] = frame.fromLonLat(treesLL.lon[i], treesLL.lat[i]);
    if (runMask.inGroomedCore(x, z)) { dropped++; continue; }
    out[k++] = x; out[k++] = groundY(x, z); out[k++] = z; out[k++] = Math.max(2.5, treesLL.h[i]); out[k++] = treesLL.t[i];
  }
  console.info('trees placed', k / 5, 'dropped from groomed cores', dropped);
  return out.subarray(0, k);
}
try {
  if (treeMeta && treeMeta.count) {
    if (!treesLL) throw new Error('no baked trees');
    trees.setTrees(placeBakedTrees(), 'canopy');
    treeNote = `Trees: ${treeMeta.count.toLocaleString()} from Meta/WRI canopy height${treeMeta.sources.type !== 'none' ? ', types from NLCD' : ''}`;
  } else throw new Error('no baked trees yet');
} catch {
  trees.setTrees(treesFromImagery({ img: innerImg, frame, groundY, runMask, maxCount: TIER.treesMax, stepPx: QI === 2 ? 2 : 1 }), 'imagery');
  treeNote = 'Trees placed from the aerial photo (approximate). Canopy-height trees load once baked.';
}

// --------------------------------------------------------- town (toy style, illustrative life)
// mountain only: no base town (Jake's call); lodges on the slopes stay
status('Lodges and restaurants');
let osm = { roads: [], buildings: [], places: [], shields: [], streets: [] };
const townCenter = (() => { const [x, z] = frame.fromLonLat(...data.base.at); return new THREE.Vector3(x, groundY(x, z), z); })();
const TOWN_R = 2600;
const toXZ = (uv) => [frame.x(uv[0]), frame.z(uv[1])];
status('Lodges and restaurants');
let mtn = { buildings: [], pois: [] };
try { mtn = await loadOsm(inner); } catch (e) { console.warn(e); }
// only places on this resort's terrain: within 350 m of one of its runs or lifts (keeps the neighbor resort out)
const resortPts = [...data.runs, ...data.lifts].flatMap((r) => r.c.map(([lo, la]) => frame.fromLonLat(lo, la)));
const nearResort = (x, z) => resortPts.some(([a, b]) => (a - x) * (a - x) + (b - z) * (b - z) < 350 * 350);
const DINING = ['restaurant', 'fast_food', 'cafe', 'food_court', 'ice_cream']; const BAR = ['bar', 'pub', 'beer', 'biergarten'];
const LODGE = ['lodging', 'alpine_hut', 'shelter', 'hotel', 'chalet', 'wilderness_hut']; const SHOP = ['shop', 'sports', 'ski_rental', 'ski'];
const poiKind = (q) => (DINING.includes(q.sub) || DINING.includes(q.cls) ? 'dining' : BAR.includes(q.sub) || BAR.includes(q.cls) ? 'bar'
  : LODGE.includes(q.sub) || LODGE.includes(q.cls) ? 'lodge' : (SHOP.includes(q.sub) || /ski|sport|rental/i.test(q.sub)) ? 'shop' : null);
const mtnPois = mtn.pois.map((q) => { const [x, z] = toXZ(q.uv); return { ...q, x, z, kind: poiKind(q) }; })
  .filter((q) => q.kind && Math.hypot(q.x - townCenter.x, q.z - townCenter.z) > TOWN_R * 0.42 && groundY(q.x, q.z) > townCenter.y + 30 && nearResort(q.x, q.z));
const town = buildTown({ scene, frame, osm, groundY, heightAt: surfaceY, center: townCenter, radius: TOWN_R, tier: { ...TIER, cars: 0, people: 0, chimneys: 60 }, data, pixel: false,
  mountain: { buildings: mtn.buildings, spots: mtnPois.map((q) => [q.x, q.z]) } });

// -------------------------------------------------------------------- labels
const labels = new Labels($('#labels'));
const pos3 = (lon, lat, up = 0) => { const [x, z] = frame.fromLonLat(lon, lat); return new THREE.Vector3(x, groundY(x, z) + up, z); };
labels.add({ text: 'Breckenridge', kind: 'resort', pos: pos3(...data.summit.at, 200), minD: 3000, maxD: 60000, sub: 'Epic pass, Colorado' });
for (const p of data.points.filter((q) => q.k === 'peak')) labels.add({ text: p.n, kind: 'peak', pos: pos3(...p.at, 25), maxD: 26000 });
for (const p of osm.places.filter((q) => ['town', 'village', 'city'].includes(q.cls))) { const [x, z] = toXZ(p.uv); if (Math.hypot(x - townCenter.x, z - townCenter.z) < TOWN_R) labels.add({ text: p.name, kind: 'town', pos: new THREE.Vector3(x, groundY(x, z) + 60, z), maxD: 22000 }); }
for (const l of data.lifts) { if (!l.n || l.c.length < 2) continue; const m = l.c[Math.floor(l.c.length / 2)]; const e = l.c[l.c.length - 1]; labels.add({ text: l.n, kind: 'lift', pos: pos3(m[0], m[1], 24), dirTo: pos3(e[0], e[1], 24), maxD: 7000 }); }
const boundary = buildBoundary({ scene, data, frame, groundY, labels, shadows: TIER.shadows });
for (const q of mtnPois) labels.add({ text: q.name, kind: 'poi', cls: `poi-${q.kind}`, pos: new THREE.Vector3(q.x, groundY(q.x, q.z) + 22, q.z), maxD: 6500 });
const seenRun = new Set();
for (const r of data.runs) {
  if (!r.n || seenRun.has(r.n) || r.c.length < 2) continue; seenRun.add(r.n);
  const m = r.c[Math.floor(r.c.length / 2)]; const e = r.c[Math.min(r.c.length - 1, Math.floor(r.c.length / 2) + 1)];
  const cls = { novice: 'g', easy: 'g', intermediate: 'b', advanced: 'k', expert: 'kk' }[r.d] || 'u';
  labels.add({ text: r.n, kind: 'run', cls: `run-${cls}`, pos: pos3(m[0], m[1], 6), dirTo: pos3(e[0], e[1], 6), maxD: 4200 });
}

// ----------------------------------------------------------- falling snow
const SNOWN = QI === 2 ? 14000 : 5000;
const fp = new Float32Array(SNOWN * 3);
for (let i = 0; i < SNOWN; i++) { fp[i * 3] = (Math.random() - 0.5) * 700; fp[i * 3 + 1] = Math.random() * 500; fp[i * 3 + 2] = (Math.random() - 0.5) * 700; }
const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.BufferAttribute(fp, 3));
const flakeTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d'); const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.45, 'rgba(255,255,255,.7)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 32, 32); return new THREE.CanvasTexture(c); })();
const flakes = new THREE.Points(fg, new THREE.PointsMaterial({ color: 0xffffff, map: flakeTex, size: 2.2, transparent: true, opacity: 0.8, depthWrite: false, sizeAttenuation: true }));
flakes.visible = false; flakes.frustumCulled = false; scene.add(flakes);

// --------------------------------------------------------- weather and look
// Presets only change the LOOK for preview (style frames); the app uses live data.
const PRESETS = {
  dawn: { hour: null, sunAlt: 0.06, cloud: 0.15, vis: 40000, snowing: 0, label: 'Dawn' },
  noon: { hour: 12.5, cloud: 0.05, vis: 60000, snowing: 0, label: 'Bluebird midday' },
  storm: { hour: 13, cloud: 1, vis: 1200, snowing: 3, label: 'Storm' },
  night: { hour: 21, cloud: 0.1, vis: 40000, snowing: 0, label: 'Night' },
};
let preset = PRESETS[qs.get('frame')] || null;
let profile = { ok: false };
function denverHour(d) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(d);
  return (+p.find((x) => x.type === 'hour').value % 24) + (+p.find((x) => x.type === 'minute').value) / 60;
}
const lat0 = (b[1] + b[3]) / 2; const lon0 = (b[0] + b[2]) / 2;
function sunriseHour() { const t = SunCalc.getTimes(new Date(), lat0, lon0); return denverHour(t.sunrise); }
function applyLook() {
  const wx = getWeather(RESORT);
  profile = snowProfile(data, wx);
  const p = profile;
  snowU.uOk.value = p.ok ? 1 : 0;
  if (p.ok) {
    snowU.uD0.value = p.d0; snowU.uE0.value = p.e0; snowU.uGrad.value = p.grad;
    snowU.uEb.value = p.eb; snowU.uEs.value = p.es; snowU.uWarmB.value = p.warmB; snowU.uWarmS.value = p.warmS;
  }
  const f24 = freshSnow(wx, 'snow24').cm || 0; const f72 = freshSnow(wx, 'snow72').cm || 0;
  snowU.uFresh.value = Math.min(1, f24 / 10);
  const s = wx && wx.summit;
  const wind = s && s.windKmh != null ? s.windKmh : 10;
  const warm = p.ok ? Math.max(p.warmB, p.warmS) : 0;
  rockU.uRockSnow.value = p.ok ? Math.min(0.9, 0.35 + p.d0 / 120) : 0.3;
  treeU.uTreeSnow.value = Math.max(0.15, Math.min(1, f72 / 15) * (1 - Math.min(1, Math.max(0, wind - 25) / 30)) * (1 - warm));
  treeU.uWind.value = Math.min(1.5, wind / 30);
  // weather-driven surface: fresh 72 h, wind scouring (measured direction), melt-freeze crust
  snowU.uFresh72.value = Math.min(1, f72 / 25);
  const wdir = s && s.windDir != null ? s.windDir : 270; const wa = (wdir + 180) * Math.PI / 180;
  snowU.uWindV.value.set(Math.sin(wa), -Math.cos(wa)); snowU.uWindK.value = smooth(12, 45, wind);
  snowU.uIce.value = p.ok ? Math.min(1, Math.max(p.warmB, p.warmS) * 1.5) * (s && s.tempC != null && s.tempC < 0 ? 1 : 0.3) : 0;

  const now = new Date();
  let hour = preset ? (preset.hour ?? sunriseHour() + 0.45) : null;
  if (hourOverride != null) hour = hourOverride;
  const date = hour == null ? now : new Date(now.getTime() + (hour - denverHour(now)) * 3600e3);
  // suncalc 2.x returns degrees, azimuth clockwise from north; frame is x east, z south
  const sp = SunCalc.getPosition(date, lat0, lon0);
  const alt = sp.altitude * Math.PI / 180; const A = sp.azimuth * Math.PI / 180;
  const dir = new THREE.Vector3(Math.sin(A) * Math.cos(alt), Math.sin(alt), -Math.cos(A) * Math.cos(alt));
  const cloud = preset ? preset.cloud : (s && s.cloud != null ? s.cloud / 100 : 0.2);
  const vis = preset ? preset.vis : (s && s.visM != null ? s.visM : 30000);
  const snowing = preset ? preset.snowing : snowingNow(wx);
  const day = smooth(-0.1, 0.15, alt); const night = 1 - smooth(-0.16, 0.0, alt);
  const golden = smooth(-0.04, 0.05, alt) * (1 - smooth(0.12, 0.32, alt));
  const storm = smooth(0.6, 1, cloud) * day;
  const warmth = smooth(0.0, 0.4, alt);
  sun.color.setRGB(1, 0.58 + 0.42 * warmth, 0.36 + 0.64 * warmth);
  sun.intensity = 3.4 * smooth(-0.02, 0.2, alt) * (1 - cloud * 0.82);
  // moonlight keeps snow readable at night
  // blue sky fill keeps shadows cold and blue; storms flatten the light
  hemi.intensity = (0.2 + 0.35 * day + storm * 0.5 + (1 - day) * 0.4) * 0.7;
  hemi.color.setRGB(0.42 + 0.13 * day + storm * 0.3, 0.52 + 0.16 * day + storm * 0.25, 0.85 + 0.1 * day);
  hemi.groundColor.setRGB(0.12 + 0.13 * day, 0.13 + 0.11 * day, 0.18 + 0.06 * day);
  renderer.toneMappingExposure = 0.66 + 0.55 * (1 - day) + storm * 0.2;
  const mid = new THREE.Vector3((terr.x0 + terr.x1) / 2, 3200, (terr.z0 + terr.z1) / 2);
  sunDirNow = (alt > 0.02 ? dir.clone() : new THREE.Vector3(0.3, 0.8, 0.2).normalize());
  sun.target.position.copy(mid); sun.position.copy(mid).addScaledVector(sunDirNow, 70000);
  lightBake.sun(dir);
  // atmosphere: blue distance haze, warm toward the sun at golden hour, grey in storms
  atmo.uSunDir.value.copy(dir);
  // sky palette by light: day, golden hour, night, storm (sRGB hex, blended in linear)
  const P = (z, hh) => [new THREE.Color(z), new THREE.Color(hh)];
  // third color is the distance haze: cool even at golden hour, the warmth comes from the sun-facing tint
  const looks = [[[...P(0x2a63b8, 0xb9d3ec), new THREE.Color(0xb9d3ec)], day * (1 - golden) * (1 - storm)],
    [[...P(0x3b5c9c, 0xf3c29b), new THREE.Color(0xa9b5d2)], golden * (1 - storm)],
    [[...P(0x040a17, 0x13233a), new THREE.Color(0x13233a)], night], [[...P(0x7d8794, 0xb3bac3), new THREE.Color(0xb3bac3)], storm]];
  const tw = looks.reduce((a, l) => a + l[1], 0) || 1;
  const zen = new THREE.Color(0, 0, 0); const hor = new THREE.Color(0, 0, 0); const hz = new THREE.Color(0, 0, 0);
  const acc = (o, c, w) => { o.r += c.r * w / tw; o.g += c.g * w / tw; o.b += c.b * w / tw; };
  for (const [[z, hh, hc], w] of looks) { acc(zen, z, w); acc(hor, hh, w); acc(hz, hc, w); }
  skyU.uZen.value.copy(zen); skyU.uHor.value.copy(hor); skyU.uSunD.value.copy(dir); skyU.uNightS.value = night; skyU.uCloud.value = Math.min(1, cloud);
  skyU.uSunC.value.setRGB(1, 0.62 + 0.3 * warmth, 0.4 + 0.45 * warmth); skyU.uGlow.value = 0.6 + golden * 1.2;
  const haze = hz.multiplyScalar(skyU.uGain.value);
  atmo.uHaze.value.copy(haze);
  atmo.uSunTint.value.copy(hor).multiplyScalar(skyU.uGain.value * 1.1);
  atmo.uDensity.value = Math.min(0.0012, 0.000011 + 0.06 / Math.max(1500, vis) + storm * 0.00015);
  atmo.uFalloff.value = 0.00035 + storm * 0.0003;
  atmo.uBase.value = 2700;
  treeU.uSunDirT.value.copy(dir); treeU.uNightT.value = night;
  snowU.uNight.value = night; lookNight = night;
  town.setLook({ night, roofSnow: profile.ok ? Math.min(1, Math.max(0.3, profile.d0 / 30)) : 0.4, windDirDeg: s && s.windDir != null ? s.windDir : 270 });
  refreshEnv();
  flakes.visible = snowing > 0;
  flakes.material.size = [0, 1.6, 2.2, 2.8][snowing] || 2;
  post.setLook({ day: day * (1 - golden) * (1 - storm), golden, night, storm });
  $('#tod').textContent = `${preset && hourOverride == null ? preset.label + ' preview · ' : ''}${date.toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit' })} at the resort`;
  updatePanel(wx);
  if (seasonOn) applySeason();
}
let hourOverride = null;
let seasonOn = false;
function setGauge(baseIn, freshIn) {
  const scale = Math.max(72, (baseIn || 0) + (freshIn || 0));
  document.querySelectorAll('.s-base').forEach((e) => { e.style.height = `${((baseIn || 0) / scale) * 100}%`; });
  document.querySelectorAll('.s-fresh').forEach((e) => { e.style.height = `${((freshIn || 0) / scale) * 100}%`; e.style.minHeight = freshIn ? '3px' : '0'; });
}
let lookNight = 0;

// ------------------------------------------------------------------ panel
function updatePanel(wx) {
  if (seasonOn) return;
  const s = wx && wx.summit; const sn = wx && wx.snotel;
  const f = (cm) => (cm == null ? '—' : `${Math.round(cm / 2.54)}″`);
  const t = (c) => (c == null ? '—' : `${Math.round(c * 9 / 5 + 32)}°`);
  // fresh vs base, in inches; measured station numbers first, labeled with where they come from
  const baseIn = sn && sn.depthIn != null && sn.km <= 10 ? sn.depthIn : (s && s.depthCm != null ? Math.round(s.depthCm / 2.54) : null);
  const f24 = freshSnow(wx, 'snow24'); const f72 = freshSnow(wx, 'snow72');
  const inch = (cm) => (cm == null ? null : Math.round(cm / 2.54 * 10) / 10);
  const fr = inch(f24.cm); const fr72 = inch(f72.cm);
  const fmtIn = (v) => (v == null ? '—' : `${v % 1 ? v.toFixed(1) : v}″`);
  $('#s-fresh').textContent = fmtIn(fr); $('#s-72').textContent = `72 h ${fmtIn(fr72)}${f24.src === 'snotel' ? ', measured' : f24.src === 'model' ? ', model' : ''}`;
  $('#s-base').textContent = fmtIn(baseIn);
  $('#s-src').textContent = sn && sn.depthIn != null && sn.km <= 10 ? `SNOTEL ${sn.name}, ${Math.round(sn.elevM * 3.28084 / 10) * 10} ft` : (baseIn != null ? 'Weather model' : 'No reading');
  const scale = Math.max(48, (baseIn || 0) + (fr || 0));
  setGauge(baseIn, fr);
  $('#m-temp').textContent = t(s && s.tempC);
  $('#m-wind').textContent = s && s.windKmh != null ? `${Math.round(s.windKmh / 1.609)}` : '—';
  $('#tree-note').textContent = [demNote, treeNote].filter(Boolean).join(' ');
}
applyLook();
refreshWeather([meta]).then(applyLook).catch(() => {});

// ------------------------------------------------------------- run profile
// Everything on the run card comes from OSM geometry sampled on the terrain model.
function runProfile(run) {
  const P = run.c.map(([lo, la]) => frame.fromLonLat(lo, la));
  const out = []; let d = 0;
  for (let i = 0; i < P.length - 1; i++) {
    const [ax, az] = P[i]; const [bx, bz] = P[i + 1]; const L = Math.hypot(bx - ax, bz - az); const k = Math.max(1, Math.ceil(L / 10));
    for (let s = 0; s < k; s++) { const x = ax + (bx - ax) * s / k; const z = az + (bz - az) * s / k; out.push({ d: d + L * s / k, x, z, y: groundY(x, z) }); }
    d += L;
  }
  const [lx, lz] = P[P.length - 1]; out.push({ d, x: lx, z: lz, y: groundY(lx, lz) });
  if (out[0].y < out[out.length - 1].y) { out.reverse(); const D = out[0].d; for (const p of out) p.d = D - p.d; }
  // pitch over 30 m windows so a single DEM step doesn't read as a cliff
  let max = 0;
  for (let i = 0; i < out.length; i++) {
    const j = Math.min(out.length - 1, i + 3); const run = out[j].d - out[i].d;
    const deg = run > 5 ? Math.atan2(out[i].y - out[j].y, run) * 180 / Math.PI : 0; out[i].pitch = deg; max = Math.max(max, deg);
  }
  const drop = out[0].y - out[out.length - 1].y; const len = out[out.length - 1].d;
  return { pts: out, len, drop, avg: Math.atan2(drop, len) * 180 / Math.PI, max };
}
const DIFF = { novice: ['g', 'Beginner'], easy: ['g', 'Easier'], intermediate: ['b', 'More difficult'], advanced: ['k', 'Most difficult'], expert: ['kk', 'Experts only'], freeride: ['kk', 'Freeride'] };
const pickRun = () => {
  const want = qs.get('run'); if (want) return data.runs.find((r) => r.id === want);
  const stats = (treeMeta && treeMeta.runs) || {};
  return data.runs.filter((r) => r.n && r.d === 'intermediate' && r.len > 900).sort((a, b) => ((stats[b.id]?.lined || 0) - (stats[a.id]?.lined || 0)) || b.len - a.len)[0];
};
const ft = (m) => Math.round(m * 3.28084 / 10) * 10;
function profileSvg(pr, w, h, at = -1) {
  const y0 = pr.pts[pr.pts.length - 1].y; const span = Math.max(1, pr.drop);
  const X = (d) => (d / pr.len) * w; const Y = (y) => h - 4 - ((y - y0) / span) * (h - 10);
  let line = ''; let segs = '';
  pr.pts.forEach((p, i) => {
    line += `${i ? 'L' : 'M'}${X(p.d).toFixed(1)} ${Y(p.y).toFixed(1)}`;
    if (i) { const q = pr.pts[i - 1]; const c = p.pitch < 15 ? '#6fd39a' : p.pitch < 25 ? '#5f9bf0' : p.pitch < 35 ? '#e9edf2' : '#f06a24';
      segs += `<path d="M${X(q.d).toFixed(1)} ${h}L${X(q.d).toFixed(1)} ${Y(q.y).toFixed(1)}L${X(p.d).toFixed(1)} ${Y(p.y).toFixed(1)}L${X(p.d).toFixed(1)} ${h}Z" fill="${c}" fill-opacity=".38"/>`; }
  });
  let mark = '';
  if (at >= 0) { const p = pr.pts[at]; mark = `<line x1="${X(p.d)}" x2="${X(p.d)}" y1="0" y2="${h}" stroke="#f06a24" stroke-width="2"/><circle cx="${X(p.d)}" cy="${Y(p.y)}" r="6" fill="#f06a24" stroke="#fff" stroke-width="2"/>`; }
  return `${segs}<path d="${line}" fill="none" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke"/>${mark}`;
}
const mockRun = (qs.get('mock') || qs.get('run')) ? pickRun() : null;
let mockPr = null;
if (mockRun) {
  mockPr = runProfile(mockRun);
  const [cls, dname] = DIFF[mockRun.d] || ['u', 'Unrated'];
  const shapeCss = { g: 'background:var(--g);border-radius:50%', b: 'background:var(--b)', k: 'background:var(--k);transform:rotate(45deg) scale(.8)', kk: 'background:var(--k);transform:rotate(45deg) scale(.8)', u: 'background:#8995a3' }[cls];
  const ts = treeMeta?.runs?.[mockRun.id];
  const cov = runCoverage(mockRun, profile);
  const groom = { classic: 'Groomed', skating: 'Groomed', mogul: 'Moguls', backcountry: 'Not groomed', scooter: 'Groomed' }[mockRun.gr] || 'Not listed';
  const tl = ts ? { below: 'Below tree line', at: 'At tree line', above: 'Above tree line' }[ts.treeline] : null;
  $('#card').innerHTML = `
    <div class="diff"><span class="shape" style="${shapeCss}"></span>${dname}</div>
    <h2>${mockRun.n}</h2>
    <svg class="profile" viewBox="0 0 308 92" preserveAspectRatio="none" role="img" aria-label="Elevation profile">${profileSvg(mockPr, 308, 92)}</svg>
    <dl>
      <div><dt>Length</dt><dd>${(mockPr.len / 1609.34).toFixed(2)}<small>mi</small></dd></div>
      <div><dt>Vertical</dt><dd>${ft(mockPr.drop).toLocaleString()}<small>ft</small></dd></div>
      <div><dt>Avg pitch</dt><dd>${Math.round(mockPr.avg)}°</dd></div>
      <div><dt>Steepest</dt><dd>${Math.round(mockPr.max)}°</dd></div>
    </dl>
    <div class="rows">
      <div class="row"><span>Grooming</span><span>${groom}</span></div>
      <div class="row"><span>Trees along the edges</span><span>${ts ? ts.lined + '%' : 'No data'}</span></div>
      <div class="row"><span>Tree cover on the run</span><span>${ts ? ts.cover + '%' : 'No data'}${tl ? ', ' + tl.toLowerCase() : ''}</span></div>
      <div class="row"><span>Coverage, estimated</span><span>${cov ? `<span class="lvl lvl-${cov.level}">${cov.level[0].toUpperCase() + cov.level.slice(1)}</span>` : 'No weather yet'}</span></div>
    </div>
    <p class="est">Coverage is our estimate from weather and slope, not an official report. <a href="${meta.conditions}" target="_blank" rel="noopener">Breckenridge conditions</a>. Pitch and length from OSM and USGS terrain.</p>
    <button class="ride" type="button">Ride this run</button>`;
  // HUD mock at 40% down the run: real pitch and distance left; speed is an estimate
  const at = Math.floor(mockPr.pts.length * 0.4); const p = mockPr.pts[at];
  const v = Math.sqrt(2 * 9.81 * Math.max(0, mockPr.pts[0].y - p.y) * 0.18) * 2.23694;
  $('#h-speed').textContent = Math.round(Math.min(45, v));
  $('#h-pitch').textContent = `${Math.round(p.pitch)}°`;
  $('#h-left').textContent = `${((mockPr.len - p.d) * 3.28084).toLocaleString('en-US', { maximumFractionDigits: 0 })} ft`;
  $('#hud .runname').innerHTML = `<span class="shape" style="width:13px;height:13px;box-shadow:0 0 0 2px #fff;${shapeCss}"></span>${mockRun.n}`;
  $('#h-profile').innerHTML = profileSvg(mockPr, 1000, 100, at);
  // runs camera shots: card looks across the run, hud puts the eye on the run at 40%
  const top = mockPr.pts[0]; const bot = mockPr.pts[mockPr.pts.length - 1];
  const mid = new THREE.Vector3((top.x + bot.x) / 2, (top.y + bot.y) / 2, (top.z + bot.z) / 2);
  const dir = new THREE.Vector3(bot.x - top.x, 0, bot.z - top.z).normalize(); const side = new THREE.Vector3(-dir.z, 0, dir.x);
  window.__runShot = { pos: mid.clone().addScaledVector(side, mockPr.len * 0.75).addScaledVector(dir, mockPr.len * 0.25).add(new THREE.Vector3(0, mockPr.len * 0.38, 0)), target: mid.clone() };
  const q = mockPr.pts[Math.min(mockPr.pts.length - 1, at + 6)];
  window.__hudShot = { pos: new THREE.Vector3(p.x, p.y + 1.7, p.z), target: new THREE.Vector3(q.x, q.y + 0.6, q.z) };
}

// ----------------------------------------------------------------- camera
const controls = new MapControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxPolarAngle = 1.42; controls.minDistance = qs.get('mock') === 'hud' ? 1 : 120; controls.maxDistance = 26000; controls.zoomToCursor = true; controls.rotateSpeed = 0.55; controls.zoomSpeed = 0.9; controls.panSpeed = 0.8;
const base = pos3(...data.base.at); const summit = pos3(...data.summit.at);
const look = base.clone().lerp(summit, 0.42);
const bearing = Math.atan2(summit.x - base.x, summit.z - base.z);
const SHOTS = {
  // hero: from above town looking up at the peaks
  // hero: from the side of the range, so the sun rakes across the ridges instead of hitting them flat
  hero: (() => { const f = new THREE.Vector3(base.x - summit.x, 0, base.z - summit.z).normalize(); const side = new THREE.Vector3(f.z, 0, -f.x);
    const tg = base.clone().lerp(summit, 0.78); tg.y = groundY(tg.x, tg.z) + 150;
    return { pos: tg.clone().addScaledVector(f, 3000).addScaledVector(side, 5600).add(new THREE.Vector3(0, 2300, 0)), target: tg }; })(),
  peaks: { pos: summit.clone().add(new THREE.Vector3(2500, 900, 3200)), target: summit.clone().add(new THREE.Vector3(-1200, -300, -800)) },
  town: { pos: base.clone().add(new THREE.Vector3(900, 650, 1500)), target: base.clone().add(new THREE.Vector3(-400, 0, -600)) },
  street: { pos: townCenter.clone().add(new THREE.Vector3(260, 120, 330)), target: townCenter.clone().add(new THREE.Vector3(-60, 0, -40)) },
};
if (window.__runShot) { SHOTS.run = window.__runShot; SHOTS.eye = window.__hudShot; }
const shot = SHOTS[qs.get('shot')] || (qs.get('mock') === 'hud' ? SHOTS.eye : qs.get('mock') === 'card' ? SHOTS.run : SHOTS.hero);
const intro = !qs.has('frame') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
const startPos = look.clone().add(new THREE.Vector3(0, 32000, 14000));
camera.position.copy(intro ? startPos : shot.pos); controls.target.copy(shot.target); camera.lookAt(shot.target);
controls.enabled = !intro;
let introT = intro ? 0 : 1;

// ------------------------------------------------------------- UI wiring
$('#time').addEventListener('input', (e) => { hourOverride = +e.target.value; applyLook(); });
$('#time-now').addEventListener('click', () => { hourOverride = null; preset = null; document.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', 'false')); applyLook(); });
document.querySelectorAll('[data-preset]').forEach((btn) => btn.addEventListener('click', () => {
  preset = PRESETS[btn.dataset.preset]; hourOverride = null;
  document.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', String(x === btn)));
  applyLook();
}));
document.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', String(preset && PRESETS[x.dataset.preset] === preset)));
$('#q').value = String(QI);
$('#q').addEventListener('change', (e) => { const u = new URL(location.href); u.searchParams.set('q', ['low', 'med', 'high'][+e.target.value]); location.href = u.href; });
if (qs.has('frame')) document.body.classList.add('frame-mode');
if (qs.get('mock')) document.body.classList.add(`mock-${qs.get('mock')}`);

// ------------------------------------------------------------------ loop
$('#loading').classList.add('gone');
// ------------------------------------------------------------ season timeline
// Scrub or play the snowpack from bare ground to peak base using the station's measured
// daily depth; "Add a storm" layers new snow on top of whatever day is showing.
let seasons = null; let seasonKey = 'current'; let seasonIdx = 0; let playing = false; let stormIn = 0; let chartMap = null;
const seasonDays = () => (seasons ? (seasonKey === 'last' ? seasons.last : seasons.current) : []);
const stationElevM = data.snotel ? data.snotel.elevFt * 0.3048 : (data.base.elev + data.summit.elev) / 2;
const sTarget = { d0: 0, fresh: 0, fresh72: 0, ice: 0, tree: 0.2, sm: 0, deep: 0, bury: 0, snowing: 0 };
const sNow = { ...sTarget };
function fmtDate(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); }
function applySeason() {
  const days = seasonDays(); if (!days.length) return;
  const key = seasonKey === 'typical' ? 'typical' : 'depth';
  const r = readDay(days, seasonIdx, key);
  const base = r.base == null ? 0 : r.base; const fresh24 = r.new24 + stormIn; const fresh72 = r.new72 + stormIn;
  const m = +r.date.slice(5, 7);
  sTarget.d0 = (base + stormIn * 0.7) * 2.54;
  sTarget.fresh = Math.min(1, fresh24 / 4); sTarget.fresh72 = Math.min(1, fresh72 / 10);
  sTarget.ice = r.melt * 0.9; sTarget.tree = Math.max(0.08, Math.min(1, fresh72 / 8));
  sTarget.sm = (m >= 11 || m <= 3) ? 55 : (m === 10 ? 25 : 35); // machine-made base on groomers (approximate)
  sTarget.deep = Math.min(1, Math.max(0, (base - 40) / 50)); sTarget.bury = Math.max(0, base * 0.0254 * 0.8);
  sTarget.snowing = (r.new24 >= 1 && playing) || stormIn > 0 ? 2 : 0;
  // readout and gauge
  const fmt = (v) => `${Math.round(v)}″`;
  $('#s-date').textContent = `${fmtDate(r.date)}${r.date === seasons.today ? ' · today' : ''}`;
  $('#s-base2').textContent = r.base == null ? 'No reading' : `${fmt(base)} base`;
  $('#s-new2').textContent = fresh24 >= 0.5 ? `+${fmt(fresh24)} new` : '';
  $('#s-fresh').textContent = fmt(fresh24); $('#s-72').textContent = `72 h ${fmt(fresh72)}${stormIn ? ', with your storm' : key === 'typical' ? '' : ', measured'}`;
  $('#s-base').textContent = r.base == null ? '—' : fmt(base);
  $('#s-src').textContent = key === 'typical' ? 'Typical, from SNOTEL 1991–2020 median' : `SNOTEL ${data.snotel ? data.snotel.name : ''}, ${fmtDate(r.date)}`;
  setGauge(base, fresh24);
  drawChart();
}
function drawChart() {
  const days = seasonDays(); if (!days.length) return;
  const ti = seasonKey === 'current' ? days.findIndex((d) => d.date === seasons.today) : null;
  chartMap = drawSeason($('#s-chart'), days, seasonKey === 'typical' ? 'typical' : 'depth', seasonIdx, ti >= 0 ? ti : null);
}
function setSeasonIdx(i) { const n = seasonDays().length; seasonIdx = Math.max(0, Math.min(n - 1, i)); seasonOn = true; applySeason(); }
function goToday() {
  seasonKey = 'current'; document.querySelectorAll('#s-mode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === 'current')));
  const days = seasonDays(); seasonIdx = Math.max(0, days.findIndex((d) => d.date === seasons.today)); stormIn = 0; $('#s-new').value = 0; $('#s-new-v').textContent = '0″';
  seasonOn = false; playing = false; $('#s-play').setAttribute('aria-pressed', 'false'); $('#s-play').innerHTML = '&#9654;';
  drawChart(); applyLook();
  const r = readDay(days, seasonIdx); $('#s-date').textContent = `${fmtDate(r.date)} · today`; $('#s-base2').textContent = r.base == null ? '' : `${Math.round(r.base)}″ base`; $('#s-new2').textContent = '';
}
if (data.snotel) {
  loadSeasons(data.snotel.triplet).then((sz) => { seasons = sz; $('#s-src2').textContent = `Daily snow depth: NRCS SNOTEL ${data.snotel.name} (${Math.round(data.snotel.elevFt / 10) * 10} ft, ${data.snotel.km} km away)`; goToday(); })
    .catch((e) => { console.warn(e); $('#s-date').textContent = 'Season history unavailable right now'; });
} else $('#s-date').textContent = 'No SNOTEL station near this resort';
{
  const cv = $('#s-chart'); let drag = false;
  const at = (e) => { if (!chartMap) return; const r = cv.getBoundingClientRect(); setSeasonIdx(chartMap.idxAt(e.clientX - r.left)); };
  cv.addEventListener('pointerdown', (e) => { drag = true; cv.setPointerCapture(e.pointerId); playing = false; $('#s-play').setAttribute('aria-pressed', 'false'); $('#s-play').innerHTML = '&#9654;'; at(e); });
  cv.addEventListener('pointermove', (e) => { if (drag) at(e); });
  cv.addEventListener('pointerup', () => { drag = false; });
  cv.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') setSeasonIdx(seasonIdx + 1); if (e.key === 'ArrowLeft') setSeasonIdx(seasonIdx - 1); });
  cv.tabIndex = 0;
  $('#s-play').addEventListener('click', (e) => {
    if (!seasons) return; playing = !playing; e.currentTarget.setAttribute('aria-pressed', String(playing)); e.currentTarget.innerHTML = playing ? '&#10073;&#10073;' : '&#9654;';
    if (playing) { seasonOn = true; const n = seasonDays().length; if (seasonIdx >= n - 1) seasonIdx = 0; }
  });
  document.querySelectorAll('#s-mode button').forEach((b) => b.addEventListener('click', () => {
    seasonKey = b.dataset.m; document.querySelectorAll('#s-mode button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (seasons) { const days = seasonDays(); if (seasonKey === 'current') seasonIdx = Math.max(0, days.findIndex((d) => d.date === seasons.today)); else { let pk = 0; const k = seasonKey === 'typical' ? 'typical' : 'depth'; days.forEach((d, i) => { if ((d[k] || 0) > (days[pk][k] || 0)) pk = i; }); seasonIdx = pk; } setSeasonIdx(seasonIdx); }
  }));
  $('#s-new').addEventListener('input', (e) => { stormIn = +e.target.value; $('#s-new-v').textContent = `${stormIn}″`; if (seasons) setSeasonIdx(seasonIdx); });
  $('#s-live').addEventListener('click', () => { if (seasons) goToday(); });
}
let playAcc = 0;
function seasonTick(dt) {
  if (playing && seasons) { playAcc += dt; const step = 1 / 6.5; while (playAcc > step) { playAcc -= step; const n = seasonDays().length; if (seasonIdx >= n - 1 || (seasonKey === 'current' && seasonDays()[seasonIdx + 1].depth == null && seasonDays()[seasonIdx].date >= seasons.today)) { playing = false; $('#s-play').setAttribute('aria-pressed', 'false'); $('#s-play').innerHTML = '&#9654;'; break; } setSeasonIdx(seasonIdx + 1); } }
  if (!seasonOn) return;
  // ease every snow value toward its target so changes animate instead of popping
  const k = Math.min(1, dt * (qs.has('frame') ? 60 : 2.5));
  for (const key of Object.keys(sTarget)) sNow[key] += (sTarget[key] - sNow[key]) * k;
  snowU.uOk.value = 1; snowU.uD0.value = sNow.d0; snowU.uE0.value = stationElevM;
  snowU.uGrad.value = Math.max(0.03, profile.ok ? profile.grad : 0.05); snowU.uEb.value = data.base.elev; snowU.uEs.value = data.summit.elev;
  snowU.uWarmB.value = sNow.ice * 0.8; snowU.uWarmS.value = sNow.ice * 0.5;
  snowU.uFresh.value = sNow.fresh; snowU.uFresh72.value = sNow.fresh72; snowU.uIce.value = sNow.ice; snowU.uSM.value = sNow.sm; snowU.uDeep.value = sNow.deep;
  treeU.uTreeSnow.value = sNow.tree; rockU.uBury.value = sNow.bury; rockU.uRockSnow.value = Math.min(0.95, 0.3 + sNow.d0 / 150);
  flakes.visible = sTarget.snowing > 0; if (flakes.visible) flakes.material.size = 2.2;
}
let lensT = 0; let lensK = 0;
$('#lens').addEventListener('click', (e) => { lensT = lensT ? 0 : 1; e.currentTarget.setAttribute('aria-pressed', String(!!lensT)); document.body.classList.toggle('lens-on', !!lensT); labels.only = lensT ? ['resort', 'run', 'peak'] : null; });
if (qs.get('lens') === '1') $('#lens').click();
const clock = new THREE.Clock();
let frames = 0; let fpsT = 0;
function tick() {
  const dt = Math.min(0.05, clock.getDelta()); const t = clock.elapsedTime;
  if (introT < 1) {
    introT = Math.min(1, introT + dt / 7.5);
    const e = introT < 0.5 ? 4 * introT ** 3 : 1 - (-2 * introT + 2) ** 3 / 2;
    camera.position.lerpVectors(startPos, shot.pos, e); camera.lookAt(shot.target);
    if (introT >= 1) { controls.enabled = true; controls.update(); }
  } else {
    // guided flyover: pitch opens toward the horizon only as you get close, the pivot stays
    // on the terrain inside the resort, and zoom is capped
    const dist = camera.position.distanceTo(controls.target);
    const k = smooth(1200, 18000, dist);
    controls.maxPolarAngle = qs.get('mock') === 'hud' ? 1.62 : 1.42 - 0.42 * k;
    controls.update();
    const tb = controls.target; const pad = 1500;
    const cxl = Math.min(terr.x1, Math.max(terr.x0, tb.x)); const czl = Math.min(terr.z1, Math.max(terr.z0, tb.z));
    const ix0 = frame.x(inner.uMin) - pad; const ix1 = frame.x(inner.uMax) + pad; const iz0 = frame.z(inner.vMin) - pad; const iz1 = frame.z(inner.vMax) + pad;
    const nx = Math.min(ix1, Math.max(ix0, cxl)); const nz = Math.min(iz1, Math.max(iz0, czl));
    if (nx !== tb.x || nz !== tb.z) { camera.position.x += nx - tb.x; camera.position.z += nz - tb.z; tb.x = nx; tb.z = nz; }
    if (qs.get('mock') !== 'hud') { const gy = groundY(tb.x, tb.z); tb.y += (gy - tb.y) * Math.min(1, dt * 4); }
    const g = groundY(camera.position.x, camera.position.z);
    const minUp = qs.get('mock') === 'hud' ? 1.2 : 30;
    if (camera.position.y < g + minUp) camera.position.y = g + minUp;
  }
  const above = camera.position.y - groundY(camera.position.x, camera.position.z);
  const near = Math.min(300, Math.max(1.5, above * 0.06));
  if (Math.abs(near - camera.near) / camera.near > 0.15) { camera.near = near; camera.updateProjectionMatrix(); }
  atmo.uCam.value.copy(camera.position);
  snowU.uTime.value = t; treeU.uTime.value = t;
  seasonTick(dt);
  lensK += (lensT - lensK) * Math.min(1, dt * (qs.has('frame') ? 60 : 3)); snowU.uLens.value = lensK; treeU.uLensT.value = lensK;
  nearGround.update(camera);
  if (qs.get('mock') === 'hud' && introT >= 1) { const sy = surfaceY(camera.position.x, camera.position.z) + 1.7; if (Math.abs(camera.position.y - sy) > 0.05 && !controls.__dragging) camera.position.y = sy; }
  trees.update(camera, performance.now());
  lifts.update(dt);
  town.update(dt, t, camera, lookNight);
  boundary.update(camera);
  updateShadow();
  if (flakes.visible) {
    flakes.position.set(camera.position.x, camera.position.y - 250, camera.position.z);
    const a = fg.attributes.position.array; const wind = (getWeather(RESORT)?.summit?.windKmh || 12) * 0.15;
    for (let i = 0; i < SNOWN; i++) { a[i * 3 + 1] -= dt * 11; a[i * 3] += dt * wind; if (a[i * 3 + 1] < 0) a[i * 3 + 1] += 500; if (a[i * 3] > 350) a[i * 3] -= 700; }
    fg.attributes.position.needsUpdate = true;
  }
  post.composer.render(dt);
  labels.update(camera, innerWidth, innerHeight, dt);
  frames++; fpsT += dt;
  if (fpsT > 1) {
    const fps = frames / fpsT; $('#fps').textContent = `${Math.round(fps)} fps`; frames = 0; fpsT = 0;
    // dynamic resolution: hold ~60 fps by trading pixels, never detail
    if (!qs.has('frame') && !qs.has('pr')) {
      const maxPR = Math.min(devicePixelRatio || 1, TIER.dpr); let pr = renderer.getPixelRatio();
      if (fps < 52 && pr > 0.7) pr = Math.max(0.7, pr - (fps < 35 ? 0.3 : 0.12));
      else if (fps > 59 && pr < maxPR) pr = Math.min(maxPR, pr + 0.1);
      if (Math.abs(pr - renderer.getPixelRatio()) > 0.01) { renderer.setPixelRatio(pr); post.composer.setPixelRatio(pr); post.setSize(innerWidth, innerHeight); }
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
loadDetail().catch((e) => console.warn(e));
window.__v2 = { lightBake, rocks, boundary, mtn, mtnPois, nearGround, town, terr, sun, hemi, sky, skyU, atmo, snowU, treeU, renderer, scene, camera, controls, trees, post, profile: () => profile, treeMeta, applyLook };
