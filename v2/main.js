// Ski Compare 3D, renderer v2: Breckenridge style frames and the base for the full build.
import { THREE, MapControls, SunCalc } from './vendor.js';
import { Frame, loadHeightfield, loadImagery, loadOsm } from './geo.js?v=1797207353';
import { atmo, withAtmo } from './atmo.js?v=1797207353';
import { buildTerrain, buildRunMask, snowU } from './terrain.js?v=1797207353';
import { Trees, treeU, treesFromImagery } from './trees.js?v=1797207353';
import { buildLifts } from './lifts.js?v=1797207353';
import { Labels } from './labels.js?v=1797207353';
import { buildPost } from './post.js?v=1797207353';
import { refreshWeather, getWeather, snowingNow, freshSnow } from '../js/weather.js';
import { snowProfile, runCoverage } from '../js/snowmodel.js';

const RESORT = 'breckenridge';
const qs = new URLSearchParams(location.search);
const $ = (s) => document.querySelector(s);
const status = (t) => { $('#load-step').textContent = t; };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const coarse = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const QI = { low: 0, med: 1, high: 2 }[qs.get('q')] ?? (coarse ? 1 : 2);
const TIER = [
  { name: 'Low', demZ: 12, seg: 260, innerZ: 14, outerZ: 12, shadows: false, dpr: 1, ao: false, bloom: false, msaa: 0, treesMax: 120000, treesNear: 6000, treesMid: 25000, treeNearR: 350, treeMidR: 2200 },
  { name: 'Medium', demZ: 13, seg: 420, innerZ: 14, outerZ: 13, shadows: false, dpr: 1.5, ao: false, bloom: true, msaa: 0, treesMax: 350000, treesNear: 15000, treesMid: 80000, treeNearR: 600, treeMidR: 3500 },
  { name: 'High', demZ: 13, seg: 820, innerZ: 15, outerZ: 13, shadows: true, dpr: 2, ao: true, bloom: true, msaa: 4, treesMax: 1500000, treesNear: 60000, treesMid: 320000, treeNearR: 1100, treeMidR: 6500 },
][QI];

// ---------------------------------------------------------------- renderer
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: qs.has('frame') });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, TIER.dpr));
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
const treeMetaP = fetch(`../data/trees/${RESORT}.json?v=1797207353`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
status('Terrain');
const hf = await loadHeightfield(frame, TIER.demZ, (d, n) => status(`Terrain ${d}/${n}`));
status('Aerial imagery');
const [outerImg, innerImg] = await Promise.all([
  loadImagery(frame, TIER.outerZ, (d, n) => status(`Aerial imagery ${d}/${n}`)),
  loadImagery(inner, TIER.innerZ, (d, n) => status(`Close-up imagery ${d}/${n}`)),
]);
const runMask = buildRunMask(inner, data, QI === 2 ? 3 : 5);

// ------------------------------------------------------------------ terrain
const terr = buildTerrain({ frame, hf, seg: TIER.seg, outerImg, innerImg, runMask, renderer });
const { groundY } = terr;
scene.add(terr.mesh);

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
  uSunC: { value: new THREE.Color(1, 0.9, 0.75) }, uGlow: { value: 1 }, uNightS: { value: 0 }, uCloud: { value: 0 }, uGain: { value: 1.7 } };
const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
  uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position = p.xyww; }',
  fragmentShader: `uniform vec3 uZen, uHor, uSunD, uSunC; uniform float uGlow, uNightS, uCloud, uGain; varying vec3 vD;
    float h(vec3 p){ p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main(){
      vec3 d = normalize(vD); float up = max(d.y, 0.);
      vec3 c = mix(uHor, uZen, pow(up, .55));
      c = mix(c, uHor * .8, smoothstep(0., -.08, d.y));
      float s = max(dot(d, normalize(uSunD)), 0.);
      c += uSunC * (pow(s, 6.) * .35 + pow(s, 64.) * .5) * uGlow * (1. - uCloud * .8);
      c += uSunC * smoothstep(.9996, .99985, s) * 30. * (1. - uCloud) * step(0., uSunD.y + .02);
      vec3 q = floor(d * 700.); float st = step(.9985, h(q)) * up * uNightS * (1. - uCloud);
      c += vec3(st * 1.5);
      gl_FragColor = vec4(c * uGain, 1.);
    }` }));
sky.scale.setScalar(200000); sky.frustumCulled = false; sky.renderOrder = -1; scene.add(sky);

// --------------------------------------------------------------------- lifts
const liftGroup = new THREE.Group(); scene.add(liftGroup);
const lifts = buildLifts({ data, frame, groundY, group: liftGroup });

// --------------------------------------------------------------------- trees
status('Trees');
const trees = new Trees(scene, TIER);
treeMeta = await treeMetaP;
let treeNote = '';
async function loadBakedTrees() {
  const buf = await (await fetch(`../data/trees/${RESORT}.bin?v=1797207353`)).arrayBuffer();
  const dv = new DataView(buf); const n = buf.byteLength / 6; const bb = treeMeta.bbox;
  const stride = Math.max(1, Math.ceil(n / TIER.treesMax));
  const out = new Float32Array(Math.ceil(n / stride) * 5); let k = 0;
  for (let i = 0; i < n; i += stride) {
    const o = i * 6;
    const lon = bb[0] + dv.getUint16(o, true) / 65535 * (bb[2] - bb[0]);
    const lat = bb[1] + dv.getUint16(o + 2, true) / 65535 * (bb[3] - bb[1]);
    const [x, z] = frame.fromLonLat(lon, lat);
    out[k++] = x; out[k++] = groundY(x, z); out[k++] = z; out[k++] = Math.max(2.5, dv.getUint8(o + 4) / 4); out[k++] = dv.getUint8(o + 5);
  }
  return out.subarray(0, k);
}
try {
  if (treeMeta && treeMeta.count) {
    trees.setTrees(await loadBakedTrees(), 'canopy');
    treeNote = `Trees: ${treeMeta.count.toLocaleString()} from Meta/WRI canopy height${treeMeta.sources.type !== 'none' ? ', types from NLCD' : ''}`;
  } else throw new Error('no baked trees yet');
} catch {
  trees.setTrees(treesFromImagery({ img: innerImg, frame, groundY, runMask, maxCount: TIER.treesMax, stepPx: QI === 2 ? 2 : 1 }), 'imagery');
  treeNote = 'Trees placed from the aerial photo (approximate). Canopy-height trees load once baked.';
}

// --------------------------------------------------------- town (style A placeholder)
status('Town');
let osm = { roads: [], buildings: [], places: [], shields: [] };
const townCenter = (() => { const [x, z] = frame.fromLonLat(...data.base.at); return new THREE.Vector3(x, 0, z); })();
const TOWN_R = 2600;
try { osm = await loadOsm(new Frame([data.base.at[0] - 0.04, data.base.at[1] - 0.03, data.base.at[0] + 0.04, data.base.at[1] + 0.03])); } catch (e) { console.warn(e); }
const toXZ = (uv) => [frame.x(uv[0]), frame.z(uv[1])];
const townU = { uNightB: { value: 0 }, uRoofSnow: { value: 1 }, uTownC: { value: new THREE.Vector3(townCenter.x, 0, townCenter.z) }, uTownR: { value: TOWN_R } };
{
  // streets: soft, plowed, fading out at the town edge (no highways between towns)
  const pos = []; const fade = [];
  const W = { motorway: 13, trunk: 11, primary: 9, secondary: 8, tertiary: 7, minor: 5.5, service: 3.5 };
  for (const r of osm.roads) {
    const pts = r.pts.map(toXZ);
    const dense = [pts[0]];
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1]; const c = pts[i]; const d = Math.hypot(c[0] - a[0], c[1] - a[1]); const k = Math.max(1, Math.ceil(d / 8)); for (let s = 1; s <= k; s++) dense.push([a[0] + (c[0] - a[0]) * s / k, a[1] + (c[1] - a[1]) * s / k]); }
    const w = W[r.cls] / 2;
    for (let i = 0; i < dense.length - 1; i++) {
      const a = dense[i]; const c = dense[i + 1];
      const da = Math.hypot(a[0] - townCenter.x, a[1] - townCenter.z);
      if (da > TOWN_R) continue;
      let dx = c[0] - a[0]; let dz = c[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      const ox = -dz * w; const oz = dx * w;
      const P = (p, s) => [p[0] + ox * s, groundY(p[0] + ox * s, p[1] + oz * s) + 1.2, p[1] + oz * s];
      for (const v of [P(a, 1), P(c, 1), P(a, -1), P(a, -1), P(c, 1), P(c, -1)]) pos.push(...v);
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
  const m = withAtmo(new THREE.MeshStandardMaterial({ color: 0x8d949e, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, transparent: true }), (sh) => {
    Object.assign(sh.uniforms, townU);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uTownC; uniform float uTownR;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.a = 1. - smoothstep(uTownR * .7, uTownR, distance(vWPos.xz, uTownC.xz));');
  });
  scene.add(new THREE.Mesh(g, m));
}
{
  // buildings, Tesla-nav clean: soft matte blocks, snowy roofs, warm windows at night
  const pos = []; const lit = [];
  for (const bd of osm.buildings) {
    const ring = bd.ring.map(toXZ);
    if (ring.length < 4) continue;
    if (Math.hypot(ring[0][0] - townCenter.x, ring[0][1] - townCenter.z) > TOWN_R * 0.92) continue;
    if (ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
    let gMin = Infinity; let gMax = -Infinity;
    for (const p of ring) { const y = groundY(p[0], p[1]); gMin = Math.min(gMin, y); gMax = Math.max(gMax, y); }
    const base = gMin - 1; const top = gMax + Math.max(4, bd.h - bd.h0);
    const on = ((bd.id * 40503) % 100) / 100;
    for (let i = 0; i < ring.length; i++) { const a = ring[i]; const c = ring[(i + 1) % ring.length]; for (const v of [[a, base], [c, base], [a, top], [c, base], [c, top], [a, top]]) { pos.push(v[0][0], v[1], v[0][1]); lit.push(on); } }
    for (const t of THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[0], p[1])), [])) for (const k of [t[0], t[2], t[1]]) { pos.push(ring[k][0], top, ring[k][1]); lit.push(on); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aLit', new THREE.Float32BufferAttribute(lit, 1)); g.computeVertexNormals();
  const m = withAtmo(new THREE.MeshStandardMaterial({ color: 0xd9d4cc, roughness: 0.95, side: THREE.DoubleSide }), (sh) => {
    Object.assign(sh.uniforms, townU);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aLit; varying float vLit; varying vec3 vBN;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvLit = aLit; vBN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNightB, uRoofSnow; varying float vLit; varying vec3 vBN;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float roof = step(.5, abs(vBN.y));
        diffuseColor.rgb = mix(diffuseColor.rgb * vec3(.96, .95, .97), vec3(.93, .95, .99), roof * uRoofSnow);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (abs(vBN.y) < .3) {
          vec2 w = vec2((vWPos.x + vWPos.z) / 2.6, vWPos.y / 3.0);
          float win = step(.3, fract(w.x)) * step(fract(w.x), .8) * step(.35, fract(w.y)) * step(fract(w.y), .8);
          float on = step(.38, fract(sin(dot(floor(w), vec2(12.9898, 78.233)) + vLit * 43.1) * 43758.5453));
          totalEmissiveRadiance += vec3(1., .66, .32) * 3.2 * win * on * uNightB;
        }`);
  });
  const bm = new THREE.Mesh(g, m); bm.castShadow = TIER.shadows; bm.receiveShadow = TIER.shadows; scene.add(bm);
}

// -------------------------------------------------------------------- labels
const labels = new Labels($('#labels'));
const pos3 = (lon, lat, up = 0) => { const [x, z] = frame.fromLonLat(lon, lat); return new THREE.Vector3(x, groundY(x, z) + up, z); };
labels.add({ text: 'Breckenridge', kind: 'resort', pos: pos3(...data.summit.at, 200), minD: 3000, maxD: 60000, sub: 'Epic pass, Colorado' });
for (const p of data.points.filter((q) => q.k === 'peak')) labels.add({ text: p.n, kind: 'peak', pos: pos3(...p.at, 25), maxD: 26000 });
for (const p of osm.places.filter((q) => ['town', 'village', 'city'].includes(q.cls))) { const [x, z] = toXZ(p.uv); if (Math.hypot(x - townCenter.x, z - townCenter.z) < TOWN_R) labels.add({ text: p.name, kind: 'town', pos: new THREE.Vector3(x, groundY(x, z) + 60, z), maxD: 22000 }); }
for (const l of data.lifts) { if (!l.n || l.c.length < 2) continue; const m = l.c[Math.floor(l.c.length / 2)]; const e = l.c[l.c.length - 1]; labels.add({ text: l.n, kind: 'lift', pos: pos3(m[0], m[1], 24), dirTo: pos3(e[0], e[1], 24), maxD: 7000 }); }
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
  treeU.uTreeSnow.value = Math.max(0.15, Math.min(1, f72 / 15) * (1 - Math.min(1, Math.max(0, wind - 25) / 30)) * (1 - warm));
  treeU.uWind.value = Math.min(1.5, wind / 30);
  townU.uRoofSnow.value = p.ok ? Math.min(1, Math.max(0.3, p.d0 / 30)) : 0.4;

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
  hemi.intensity = 0.2 + 0.35 * day + storm * 0.5 + (1 - day) * 0.4;
  hemi.color.setRGB(0.42 + 0.13 * day + storm * 0.3, 0.52 + 0.16 * day + storm * 0.25, 0.85 + 0.1 * day);
  hemi.groundColor.setRGB(0.12 + 0.13 * day, 0.13 + 0.11 * day, 0.18 + 0.06 * day);
  renderer.toneMappingExposure = 0.66 + 0.55 * (1 - day) + storm * 0.2;
  const mid = new THREE.Vector3((terr.x0 + terr.x1) / 2, 3200, (terr.z0 + terr.z1) / 2);
  sun.target.position.copy(mid); sun.position.copy(mid).addScaledVector(alt > 0.02 ? dir : new THREE.Vector3(0.3, 0.8, 0.2), 70000);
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
  snowU.uNight.value = night; townU.uNightB.value = night;
  flakes.visible = snowing > 0;
  flakes.material.size = [0, 1.6, 2.2, 2.8][snowing] || 2;
  post.setLook({ day: day * (1 - golden) * (1 - storm), golden, night, storm });
  $('#tod').textContent = `${preset && hourOverride == null ? preset.label + ' preview · ' : ''}${date.toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit' })} at the resort`;
  updatePanel(wx);
}
let hourOverride = null;

// ------------------------------------------------------------------ panel
function updatePanel(wx) {
  const s = wx && wx.summit; const sn = wx && wx.snotel;
  const f = (cm) => (cm == null ? '—' : `${Math.round(cm / 2.54)}″`);
  const t = (c) => (c == null ? '—' : `${Math.round(c * 9 / 5 + 32)}°`);
  $('#m-depth').textContent = sn && sn.depthIn != null ? `${sn.depthIn}″` : f(s && s.depthCm);
  $('#m-new').textContent = f(freshSnow(wx, 'snow24').cm);
  $('#m-temp').textContent = t(s && s.tempC);
  $('#m-wind').textContent = s && s.windKmh != null ? `${Math.round(s.windKmh / 1.609)}` : '—';
  $('#tree-note').textContent = treeNote;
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
controls.enableDamping = true; controls.dampingFactor = 0.07; controls.maxPolarAngle = 1.45; controls.minDistance = qs.get('mock') === 'hud' ? 1 : 80; controls.maxDistance = 50000; controls.zoomToCursor = true;
const base = pos3(...data.base.at); const summit = pos3(...data.summit.at);
const look = base.clone().lerp(summit, 0.42);
const bearing = Math.atan2(summit.x - base.x, summit.z - base.z);
const SHOTS = {
  // hero: from above town looking up at the peaks
  hero: { pos: look.clone().add(new THREE.Vector3(-Math.sin(bearing) * 5200 + 1400, 1900, -Math.cos(bearing) * 5200 + 600)), target: look.clone().add(new THREE.Vector3(0, 250, 0)) },
  peaks: { pos: summit.clone().add(new THREE.Vector3(2500, 900, 3200)), target: summit.clone().add(new THREE.Vector3(-1200, -300, -800)) },
  town: { pos: base.clone().add(new THREE.Vector3(900, 650, 1500)), target: base.clone().add(new THREE.Vector3(-400, 0, -600)) },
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
    controls.update();
    const g = groundY(camera.position.x, camera.position.z);
    const minUp = qs.get('mock') === 'hud' ? 1.2 : 30;
    if (camera.position.y < g + minUp) camera.position.y = g + minUp;
  }
  const above = camera.position.y - groundY(camera.position.x, camera.position.z);
  const near = Math.min(300, Math.max(1.5, above * 0.06));
  if (Math.abs(near - camera.near) / camera.near > 0.15) { camera.near = near; camera.updateProjectionMatrix(); }
  atmo.uCam.value.copy(camera.position);
  snowU.uTime.value = t; treeU.uTime.value = t;
  trees.update(camera, performance.now());
  lifts.update(dt);
  if (flakes.visible) {
    flakes.position.set(camera.position.x, camera.position.y - 250, camera.position.z);
    const a = fg.attributes.position.array; const wind = (getWeather(RESORT)?.summit?.windKmh || 12) * 0.15;
    for (let i = 0; i < SNOWN; i++) { a[i * 3 + 1] -= dt * 11; a[i * 3] += dt * wind; if (a[i * 3 + 1] < 0) a[i * 3 + 1] += 500; if (a[i * 3] > 350) a[i * 3] -= 700; }
    fg.attributes.position.needsUpdate = true;
  }
  post.composer.render(dt);
  labels.update(camera, innerWidth, innerHeight, dt);
  frames++; fpsT += dt;
  if (fpsT > 1) { $('#fps').textContent = `${Math.round(frames / fpsT)} fps`; frames = 0; fpsT = 0; }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
window.__v2 = { terr, sun, hemi, sky, skyU, atmo, snowU, treeU, renderer, scene, camera, controls, trees, post, profile: () => profile, treeMeta, applyLook };
