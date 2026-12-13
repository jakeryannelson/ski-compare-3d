// Prototype A: three.js. Breckenridge with real terrain, USGS/USDA aerial imagery,
// a live-snow shader, OpenStreetMap roads, buildings and towns, real sun, and
// illustrative life (chairs, skiers, cars).
import { THREE, MapControls, Sky, SunCalc } from './vendor.js';
import { Frame, loadHeightfield, loadImagery, loadOsm } from './geo.js?v=1797204488';
import { refreshWeather, getWeather, snowingNow } from '../../js/weather.js';
import { snowProfile } from '../../js/snowmodel.js';

const RESORT = 'breckenridge';
const qs = new URLSearchParams(location.search);
const coarse = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const Q = { low: 0, med: 1, high: 2 }[qs.get('q')] ?? (coarse ? 1 : 2);
const TIER = [
  { name: 'Low', demZ: 12, seg: 220, innerZ: 14, outerZ: 12, shadows: false, dpr: 1, skiers: 60, carsMax: 80 },
  { name: 'Medium', demZ: 13, seg: 400, innerZ: 14, outerZ: 13, shadows: false, dpr: 1.5, skiers: 160, carsMax: 200 },
  { name: 'High', demZ: 13, seg: 760, innerZ: 15, outerZ: 13, shadows: true, dpr: 2, skiers: 420, carsMax: 420 },
][Q];

const $ = (s) => document.querySelector(s);
const status = (t) => { $('#load-step').textContent = t; };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ renderer
const canvas = $('#c');
// No logarithmic depth: it disables polygonOffset, which roads and runs need to sit on the terrain.
// The near plane follows the camera's height instead (see tick).
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, TIER.dpr));
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.55;
renderer.shadowMap.enabled = TIER.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 10, 400000);

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

// ------------------------------------------------------------------- data
const index = await (await fetch('../../data/resorts.json')).json();
const meta = index.find((r) => r.id === RESORT);
const data = await (await fetch(`../../data/resorts/${RESORT}.json`)).json();
const b = data.bounds; // [w, s, e, n] of runs and lifts
const inner = new Frame([b[0] - 0.025, b[1] - 0.02, b[2] + 0.03, b[3] + 0.02]);
const frame = new Frame([b[0] - 0.09, b[1] - 0.07, b[2] + 0.09, b[3] + 0.07]);

status('Live weather');
refreshWeather([meta]).catch(() => {});
status('Terrain');
const hf = await loadHeightfield(frame, TIER.demZ, (d, n) => status(`Terrain ${d}/${n}`));
status('Aerial imagery');
const [outerImg, innerImg] = await Promise.all([
  loadImagery(frame, TIER.outerZ, (d, n) => status(`Aerial imagery ${d}/${n}`)),
  loadImagery(inner, TIER.innerZ, (d, n) => status(`Close-up imagery ${d}/${n}`)),
]);

// ------------------------------------------------------------------ terrain
const segX = TIER.seg;
const segZ = Math.round(TIER.seg * frame.depth / frame.width);
const grid = new Float32Array((segX + 1) * (segZ + 1));
const x0 = frame.x(frame.uMin); const x1 = frame.x(frame.uMax);
const z0 = frame.z(frame.vMin); const z1 = frame.z(frame.vMax);
{
  for (let j = 0; j <= segZ; j++) for (let i = 0; i <= segX; i++) {
    grid[j * (segX + 1) + i] = hf.sample(frame.uMin + (frame.uMax - frame.uMin) * i / segX, frame.vMin + (frame.vMax - frame.vMin) * j / segZ);
  }
}
/** Height of the rendered terrain surface (same triangles as the mesh), so overlays sit on it. */
function groundY(x, z) {
  let fx = (x - x0) / (x1 - x0) * segX; let fz = (z - z0) / (z1 - z0) * segZ;
  fx = Math.min(segX - 1e-4, Math.max(0, fx)); fz = Math.min(segZ - 1e-4, Math.max(0, fz));
  const i = fx | 0; const j = fz | 0; const a = fx - i; const c = fz - j;
  const k = j * (segX + 1) + i;
  const h00 = grid[k]; const h10 = grid[k + 1]; const h01 = grid[k + segX + 1]; const h11 = grid[k + segX + 2];
  // match the mesh's triangle split (00-01-10, 01-11-10)
  return a + c <= 1 ? h00 + (h10 - h00) * a + (h01 - h00) * c : h11 + (h01 - h11) * (1 - a) + (h10 - h11) * (1 - c);
}
const terrainGeo = new THREE.BufferGeometry();
{
  const n = (segX + 1) * (segZ + 1);
  const pos = new Float32Array(n * 3); const uv = new Float32Array(n * 2);
  for (let j = 0, k = 0; j <= segZ; j++) for (let i = 0; i <= segX; i++, k++) {
    const u = frame.uMin + (frame.uMax - frame.uMin) * i / segX; const v = frame.vMin + (frame.vMax - frame.vMin) * j / segZ;
    pos[k * 3] = frame.x(u); pos[k * 3 + 1] = grid[k]; pos[k * 3 + 2] = frame.z(v);
    uv[k * 2] = (u - outerImg.uMin) / (outerImg.uMax - outerImg.uMin);
    uv[k * 2 + 1] = 1 - (v - outerImg.vMin) / (outerImg.vMax - outerImg.vMin);
  }
  const idx = new Uint32Array(segX * segZ * 6);
  for (let j = 0, t = 0; j < segZ; j++) for (let i = 0; i < segX; i++) {
    const a = j * (segX + 1) + i; const b2 = a + 1; const c = a + segX + 1; const d = c + 1;
    idx[t++] = a; idx[t++] = c; idx[t++] = b2; idx[t++] = c; idx[t++] = d; idx[t++] = b2;
  }
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  terrainGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  terrainGeo.computeVertexNormals();
}
const tex = (img) => {
  const t = new THREE.CanvasTexture(img.canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
};
const snowU = {
  uOk: { value: 0 }, uD0: { value: 0 }, uE0: { value: 3000 }, uGrad: { value: 0 }, uEb: { value: 2900 }, uEs: { value: 3900 },
  uWarmB: { value: 0 }, uWarmS: { value: 0 },
  uInner: { value: tex(innerImg) },
  // close-up imagery bounds in the main frame's metres
  uInnerBox: { value: new THREE.Vector4(frame.x(innerImg.uMin), frame.z(innerImg.vMin), frame.x(innerImg.uMax), frame.z(innerImg.vMax)) },
};

const SNOW_GLSL = /* glsl */`
  float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.-2.*f);
    return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y); }
  // The same estimate as the app's coverage model (js/snowmodel.js), per pixel.
  float snowCover(vec3 wp, vec3 n){
    float slope = degrees(acos(clamp(n.y, 0., 1.)));
    float hl = length(n.xz);
    float south = hl > 1e-4 ? n.z / hl : 0.;
    float depth = max(0., uD0 + uGrad * (wp.y - uE0));
    float f = clamp((wp.y - uEb) / max(1., uEs - uEb), 0., 1.);
    float warm = mix(uWarmB, uWarmS, f);
    float a = south > 0. ? south : south * .25;
    float sf = clamp(slope / 20., 0., 1.);
    float eff = depth * (1. - a * sf * (.12 + .5 * warm));
    float c = smoothstep(2., 30., eff + (vnoise(wp.xz * .02) - .5) * 10.) * uOk;
    return c * (1. - smoothstep(40., 58., slope)); // cliffs shed snow
  }`;

const terrainMat = new THREE.MeshStandardMaterial({ map: tex(outerImg), roughness: 0.92, metalness: 0 });
terrainMat.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, snowU);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWN;')
    .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vWPos; varying vec3 vWN;
      uniform float uOk, uD0, uE0, uGrad, uEb, uEs, uWarmB, uWarmS;
      uniform sampler2D uInner; uniform vec4 uInnerBox;
      ${SNOW_GLSL}`)
    .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec2 iuv = vec2((vWPos.x - uInnerBox.x) / (uInnerBox.z - uInnerBox.x), 1. - (vWPos.z - uInnerBox.y) / (uInnerBox.w - uInnerBox.y));
        float inside = smoothstep(0., .03, iuv.x) * smoothstep(1., .97, iuv.x) * smoothstep(0., .03, iuv.y) * smoothstep(1., .97, iuv.y);
        vec3 img = mix(diffuseColor.rgb, texture2D(uInner, iuv).rgb, inside);
        vec3 n = normalize(vWN);
        float cover = snowCover(vWPos, n);
        float lum = dot(img, vec3(.2126, .7152, .0722));
        // conifers: dark, green-leaning pixels in the summer imagery keep dark gaps with snow-loaded tops
        float tree = smoothstep(.085, .035, lum) * smoothstep(-.004, .012, img.g - img.r * .95);
        float grain = vnoise(vWPos.xz * .9) * .6 + vnoise(vWPos.xz * 3.1) * .4;
        float c = mix(cover, cover * .38 * smoothstep(.35, .8, grain), tree);
        img = mix(img, img * vec3(.85, 1.08, .9) * 1.25, tree); // conifers read dark green, not grey
        vec3 snow = vec3(.80, .84, .90) * (.94 + .06 * vnoise(vWPos.xz * .15));
        diffuseColor.rgb = mix(img * 1.05, snow, c);
      }`);
};
const terrain = new THREE.Mesh(terrainGeo, terrainMat);
terrain.receiveShadow = true;
terrain.castShadow = TIER.shadows;
scene.add(terrain);

// ---------------------------------------------------------------- lighting
const sun = new THREE.DirectionalLight(0xffffff, 3);
const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b6253, 0.9);
scene.add(sun, sun.target, hemi);
if (TIER.shadows) {
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const s = Math.max(frame.width, frame.depth) * 0.55;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 100, far: 120000 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 30;
}
const sky = new Sky();
sky.scale.setScalar(300000);
scene.add(sky);
scene.fog = new THREE.FogExp2(0xdfe8f2, 1 / 60000);

// ----------------------------------------------------------- ribbons helper
function ribbon(pointsXZ, width, lift, colorFn, out) {
  // pointsXZ: [[x,z],...] densified; pushes triangles into out.pos/out.col
  const n = pointsXZ.length;
  if (n < 2) return;
  const L = []; const R = [];
  for (let i = 0; i < n; i++) {
    const p = pointsXZ[i];
    const a = pointsXZ[Math.max(0, i - 1)]; const c = pointsXZ[Math.min(n - 1, i + 1)];
    let dx = c[0] - a[0]; let dz = c[1] - a[1]; const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    const ox = -dz * width / 2; const oz = dx * width / 2;
    L.push([p[0] + ox, groundY(p[0] + ox, p[1] + oz) + lift, p[1] + oz]);
    R.push([p[0] - ox, groundY(p[0] - ox, p[1] - oz) + lift, p[1] - oz]);
  }
  const col = colorFn();
  for (let i = 0; i < n - 1; i++) {
    // wound so the face points up (three.js culls back faces)
    for (const v of [L[i], L[i + 1], R[i], R[i], L[i + 1], R[i + 1]]) { out.pos.push(v[0], v[1], v[2]); out.col.push(col[0], col[1], col[2]); }
  }
}
function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]; const c = pts[i]; const d = Math.hypot(c[0] - a[0], c[1] - a[1]); const k = Math.max(1, Math.ceil(d / step));
    for (let s = 1; s <= k; s++) out.push([a[0] + (c[0] - a[0]) * s / k, a[1] + (c[1] - a[1]) * s / k]);
  }
  return out;
}
const inFrame = (p) => p[0] > x0 && p[0] < x1 && p[1] > z0 && p[1] < z1;
const toXZ = (uv) => [frame.x(uv[0]), frame.z(uv[1])];
const geoFrom = (out) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 3));
  g.computeVertexNormals();
  return g;
};

// ---------------------------------------------------------- runs and lifts
const DIFF = { novice: [0.16, 0.62, 0.29], easy: [0.16, 0.62, 0.29], intermediate: [0.12, 0.44, 0.88], advanced: [0.05, 0.06, 0.08], expert: [0.05, 0.06, 0.08], freeride: [0.05, 0.06, 0.08] };
const runsGroup = new THREE.Group(); scene.add(runsGroup);
const runPaths = [];
{
  const out = { pos: [], col: [] };
  for (const r of data.runs) {
    const pts = densify(r.c.map(([lon, lat]) => frame.fromLonLat(lon, lat)), 8);
    const c = DIFF[r.d] || [0.45, 0.5, 0.56];
    ribbon(pts, 4.5, 2.2, () => c, out);
    if (pts.length > 4) {
      const ya = groundY(...pts[0]); const yb = groundY(...pts[pts.length - 1]);
      runPaths.push(ya >= yb ? pts : [...pts].reverse());
    }
  }
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6, fog: true });
  runsGroup.add(new THREE.Mesh(geoFrom(out), m));
}
const liftsGroup = new THREE.Group(); scene.add(liftsGroup);
const cables = [];
{
  const linePos = []; const towers = [];
  for (const l of data.lifts) {
    if (['magic_carpet', 'rope_tow', 'platter', 'drag_lift', 't-bar', 'j-bar'].includes(l.t)) continue;
    const raw = l.c.map(([lon, lat]) => frame.fromLonLat(lon, lat));
    let pts = densify(raw, 20);
    if (groundY(...pts[0]) > groundY(...pts[pts.length - 1])) pts = pts.reverse(); // bottom to top
    const ga = groundY(...pts[0]) + 12; const gb = groundY(...pts[pts.length - 1]) + 12;
    let total = 0; const cum = [0];
    for (let i = 1; i < pts.length; i++) { total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); cum.push(total); }
    const sag = Math.min(25, total * 0.02);
    const path = pts.map((p, i) => {
      const t = cum[i] / total;
      const y = Math.max(groundY(p[0], p[1]) + 7, ga + (gb - ga) * t - 4 * sag * t * (1 - t));
      return new THREE.Vector3(p[0], y, p[1]);
    });
    for (const side of [1, -1]) {
      const off = path.map((p, i) => {
        const a = path[Math.max(0, i - 1)]; const c = path[Math.min(path.length - 1, i + 1)];
        const dx = c.x - a.x; const dz = c.z - a.z; const len = Math.hypot(dx, dz) || 1;
        return new THREE.Vector3(p.x - dz / len * 2.6 * side, p.y, p.z + dx / len * 2.6 * side);
      });
      for (let i = 0; i < off.length - 1; i++) linePos.push(off[i].x, off[i].y, off[i].z, off[i + 1].x, off[i + 1].y, off[i + 1].z);
      cables.push({ path: off, cum, total, up: side === 1, type: l.t, name: l.n });
    }
    for (let d = 0; d <= total; d += 180) {
      const i = cum.findIndex((c) => c >= d);
      const p = path[Math.max(0, i)];
      towers.push([p.x, groundY(p.x, p.z), p.z, p.y]);
    }
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
  liftsGroup.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x2a2d33, transparent: true, opacity: 0.85 })));
  const tg = new THREE.CylinderGeometry(0.45, 0.6, 1, 6); tg.translate(0, 0.5, 0);
  const tm = new THREE.InstancedMesh(tg, new THREE.MeshStandardMaterial({ color: 0x55595f, roughness: 0.6, metalness: 0.4 }), towers.length);
  const m4 = new THREE.Matrix4();
  towers.forEach((t, i) => { m4.makeScale(1, t[3] - t[1] + 1.5, 1); m4.setPosition(t[0], t[1], t[2]); tm.setMatrixAt(i, m4); });
  tm.castShadow = TIER.shadows;
  liftsGroup.add(tm);
}

// -------------------------------------------------------- roads, buildings
status('Roads and towns');
let osm = { roads: [], buildings: [], places: [], shields: [] };
try { osm = await loadOsm(frame, (d, n) => status(`Roads and towns ${d}/${n}`)); } catch (e) { console.warn('osm', e); }
const ROAD = { motorway: [15, [0.20, 0.21, 0.23]], trunk: [12, [0.21, 0.22, 0.24]], primary: [10, [0.22, 0.23, 0.25]], secondary: [8.5, [0.24, 0.25, 0.27]], tertiary: [7, [0.27, 0.28, 0.30]], minor: [5.5, [0.30, 0.31, 0.33]], service: [3.5, [0.33, 0.34, 0.36]] };
const roadPaths = [];
{
  const out = { pos: [], col: [] };
  for (const r of osm.roads) {
    const pts = densify(r.pts.map(toXZ), 8).filter(inFrame);
    if (pts.length < 2) continue;
    const [w, c] = ROAD[r.cls];
    ribbon(pts, w, 1.4, () => c, out);
    if (['motorway', 'trunk', 'primary', 'secondary'].includes(r.cls) && pts.length > 6) roadPaths.push({ pts, cls: r.cls });
  }
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const roads = new THREE.Mesh(geoFrom(out), m);
  roads.receiveShadow = true;
  scene.add(roads);
}
const bUniforms = { uNight: { value: 0 }, uRoofSnow: { value: 1 } };
{
  const pos = []; const col = []; const lit = [];
  const PALETTE = [[0.42, 0.30, 0.22], [0.55, 0.42, 0.30], [0.62, 0.55, 0.45], [0.36, 0.25, 0.20], [0.70, 0.66, 0.58], [0.30, 0.34, 0.38], [0.48, 0.20, 0.16]];
  for (const bd of osm.buildings) {
    const ring = bd.ring.map(toXZ);
    if (ring.length < 4 || !inFrame(ring[0])) continue;
    if (ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
    let gMin = Infinity; let gMax = -Infinity;
    for (const p of ring) { const g = groundY(p[0], p[1]); gMin = Math.min(gMin, g); gMax = Math.max(gMax, g); }
    const base = gMin - 1; const top = gMax + Math.max(3, bd.h - bd.h0);
    const wall = PALETTE[(bd.id * 2654435761 >>> 0) % PALETTE.length];
    const on = ((bd.id * 40503) % 100) / 100;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]; const c = ring[(i + 1) % ring.length];
      for (const v of [[a, base], [c, base], [a, top], [c, base], [c, top], [a, top]]) { pos.push(v[0][0], v[1], v[0][1]); col.push(...wall); lit.push(on); }
    }
    const tri = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[0], p[1])), []);
    for (const t of tri) for (const k of [t[0], t[2], t[1]]) { pos.push(ring[k][0], top, ring[k][1]); col.push(0.33, 0.27, 0.22); lit.push(on); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aLit', new THREE.Float32BufferAttribute(lit, 1));
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, bUniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aLit; varying float vLit; varying vec3 vBP; varying vec3 vBN;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvLit = aLit; vBP = (modelMatrix * vec4(transformed, 1.)).xyz; vBN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight, uRoofSnow; varying float vLit; varying vec3 vBP; varying vec3 vBN;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vBN.y > .5) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.86, .89, .94), uRoofSnow);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (vBN.y < .3) {
          vec2 w = vec2((vBP.x + vBP.z) / 2.8, vBP.y / 3.1);
          float win = step(.35, fract(w.x)) * step(.4, fract(w.y)) * step(fract(w.y), .85);
          float on = step(.42, fract(sin(dot(floor(w), vec2(12.9898, 78.233)) + vLit * 43.1) * 43758.5453));
          totalEmissiveRadiance += vec3(1., .72, .38) * 2.2 * win * on * uNight;
        }`);
  };
  const bm = new THREE.Mesh(g, m);
  bm.castShadow = TIER.shadows; bm.receiveShadow = TIER.shadows;
  scene.add(bm);
}

// ------------------------------------------------------- life (illustrative)
const lifeGroup = new THREE.Group(); scene.add(lifeGroup);
const m4 = new THREE.Matrix4(); const q = new THREE.Quaternion(); const v3 = new THREE.Vector3(); const s3 = new THREE.Vector3(1, 1, 1); const up = new THREE.Vector3(0, 1, 0);
function pathAt(path, cum, d, out) {
  let lo = 0; let hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
  const t = (d - cum[lo]) / Math.max(1e-6, cum[hi] - cum[lo]);
  const a = path[lo]; const c = path[hi];
  out.set(a.x + (c.x - a.x) * t, a.y + (c.y - a.y) * t, a.z + (c.z - a.z) * t);
  return Math.atan2(c.x - a.x, c.z - a.z);
}
// chairs and gondola cabins
const chairs = [];
for (const cb of cables) {
  const gap = cb.type === 'gondola' || cb.type === 'cable_car' ? 60 : 28;
  for (let d = 0; d < cb.total; d += gap) chairs.push({ cb, d: cb.up ? d : cb.total - d });
}
const chairGeo = new THREE.BoxGeometry(2.2, 1.4, 1.2); chairGeo.translate(0, -2.2, 0);
const chairMesh = new THREE.InstancedMesh(chairGeo, new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.5, metalness: 0.3 }), Math.max(1, chairs.length));
lifeGroup.add(chairMesh);
// skiers
const skiers = [];
for (let i = 0; i < TIER.skiers && runPaths.length; i++) {
  const pts = runPaths[(Math.random() * runPaths.length) | 0];
  skiers.push({ pts, d: Math.random(), speed: 7 + Math.random() * 9, sway: Math.random() * 6.3, lane: (Math.random() - 0.5) * 18 });
}
for (const s of skiers) {
  const p = s.pts.map((q2) => new THREE.Vector3(q2[0], groundY(q2[0], q2[1]) + 1.1, q2[1]));
  const cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + p[i].distanceTo(p[i - 1]));
  s.path = p; s.cum = cum; s.total = cum[cum.length - 1]; s.d *= s.total;
}
const skierMesh = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.35, 1.0, 2, 6), new THREE.MeshStandardMaterial({ roughness: 0.6 }), Math.max(1, skiers.length));
const JACKETS = [0xd7263d, 0x1b998b, 0xf46036, 0x2e294e, 0xc5d86d, 0x3a86ff, 0xffbe0b];
skiers.forEach((s, i) => skierMesh.setColorAt(i, new THREE.Color(JACKETS[i % JACKETS.length])));
lifeGroup.add(skierMesh);
// cars
const cars = [];
const roadTotal = roadPaths.reduce((a, r) => a + r.pts.length * 15, 0);
const nCars = Math.min(TIER.carsMax, Math.round(roadTotal / 220));
for (const r of roadPaths) {
  const p = r.pts.map((q2) => new THREE.Vector3(q2[0], groundY(q2[0], q2[1]) + 1.6, q2[1]));
  const cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + p[i].distanceTo(p[i - 1]));
  r.path = p; r.cum = cum; r.total = cum[cum.length - 1];
}
const longRoads = roadPaths.filter((r) => r.total > 300);
for (let i = 0; i < nCars && longRoads.length; i++) {
  const r = longRoads[(Math.random() * longRoads.length) | 0];
  cars.push({ r, d: Math.random() * r.total, dir: Math.random() < 0.5 ? 1 : -1, speed: (r.cls === 'motorway' ? 29 : r.cls === 'trunk' ? 24 : 16) * (0.8 + Math.random() * 0.35) });
}
const carMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 1.5, 4.6), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.5 }), Math.max(1, cars.length));
const PAINT = [0xeeeeee, 0x111111, 0x8a8f96, 0x9b1d20, 0x1d3557, 0xe9c46a, 0x2a9d8f];
cars.forEach((c, i) => carMesh.setColorAt(i, new THREE.Color(PAINT[i % PAINT.length])));
lifeGroup.add(carMesh);
const headGeo = new THREE.BufferGeometry();
headGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, cars.length) * 3), 3));
const headPts = new THREE.Points(headGeo, new THREE.PointsMaterial({ color: 0xffe6a8, size: 5, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false }));
lifeGroup.add(headPts);

// falling snow, shown when it is snowing at the summit (or ?snow=1 to preview)
const SNOWN = Q === 2 ? 9000 : 4000;
const flakePos = new Float32Array(SNOWN * 3);
for (let i = 0; i < SNOWN; i++) { flakePos[i * 3] = (Math.random() - 0.5) * 600; flakePos[i * 3 + 1] = Math.random() * 400; flakePos[i * 3 + 2] = (Math.random() - 0.5) * 600; }
const flakeGeo = new THREE.BufferGeometry(); flakeGeo.setAttribute('position', new THREE.BufferAttribute(flakePos, 3));
const flakes = new THREE.Points(flakeGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, transparent: true, opacity: 0.85, depthWrite: false }));
flakes.visible = false;
scene.add(flakes);

// --------------------------------------------------------------- labels
const labels = [];
const lab = $('#labels');
const addLabel = (text, cls, x, z, lift = 0) => {
  const el = document.createElement('div');
  el.className = `lbl ${cls}`;
  el.textContent = text;
  lab.append(el);
  labels.push({ el, p: new THREE.Vector3(x, groundY(x, z) + lift, z) });
};
for (const p of osm.places) { const [x, z] = toXZ(p.uv); if (inFrame([x, z])) addLabel(p.name, `place ${p.cls}`, x, z, 40); }
for (const s of osm.shields) {
  const [x, z] = toXZ(s.uv);
  if (!inFrame([x, z])) continue;
  const net = /interstate/.test(s.network) ? 'i' : /us-highway/.test(s.network) ? 'us' : 'st';
  addLabel(s.ref, `shield ${net}`, x, z, 10);
}
for (const pk of data.points.filter((p) => p.k === 'peak')) { const [x, z] = frame.fromLonLat(...pk.at); addLabel(pk.n, 'peak', x, z, 30); }

// --------------------------------------------------------------- weather
let profile = { ok: false };
function applyWeather() {
  const wx = getWeather(RESORT);
  profile = snowProfile(data, wx);
  const p = profile;
  snowU.uOk.value = p.ok ? 1 : 0;
  if (p.ok) {
    snowU.uD0.value = p.d0; snowU.uE0.value = p.e0; snowU.uGrad.value = p.grad;
    snowU.uEb.value = p.eb; snowU.uEs.value = p.es; snowU.uWarmB.value = p.warmB; snowU.uWarmS.value = p.warmS;
  }
  const s = wx && wx.summit;
  const visM = s && s.visM != null ? s.visM : 30000;
  scene.fog.density = 1 / Math.max(2500, Math.min(70000, visM * 3));
  bUniforms.uRoofSnow.value = p.ok ? Math.min(1, Math.max(0.2, p.d0 / 30)) : 0.3;
  flakes.visible = qs.get('snow') === '1' || snowingNow(wx) > 0;
  const el = $('#wx');
  if (!wx) { el.textContent = 'Weather loading…'; return; }
  const depth = wx.snotel && wx.snotel.depthIn != null ? `${wx.snotel.depthIn} in measured at ${wx.snotel.name}` : 'no measured depth';
  el.textContent = `Snow drawn from live data: ${depth}${s && s.tempC != null ? ` · summit ${Math.round(s.tempC * 9 / 5 + 32)}°F` : ''}`;
}
applyWeather();
refreshWeather([meta]).then(applyWeather).catch(() => {});

// ------------------------------------------------------------------- sun
const center = (() => {
  const [bx, bz] = frame.fromLonLat(...data.base.at); const [sx, sz] = frame.fromLonLat(...data.summit.at);
  return { base: new THREE.Vector3(bx, groundY(bx, bz), bz), summit: new THREE.Vector3(sx, groundY(sx, sz), sz) };
})();
const lat0 = (b[1] + b[3]) / 2; const lon0 = (b[0] + b[2]) / 2;
let hourOverride = null;
function denverHour(d) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(d);
  const h = +parts.find((p) => p.type === 'hour').value % 24; const m = +parts.find((p) => p.type === 'minute').value;
  return h + m / 60;
}
function applySun() {
  const now = new Date();
  const date = hourOverride == null ? now : new Date(now.getTime() + (hourOverride - denverHour(now)) * 3600e3);
  const { altitude: alt, azimuth: az } = SunCalc.getPosition(date, lat0, lon0);
  const dir = new THREE.Vector3(-Math.sin(az) * Math.cos(alt), Math.sin(alt), Math.cos(az) * Math.cos(alt));
  const day = smooth(-0.1, 0.12, alt);
  const night = 1 - smooth(-0.14, 0.02, alt);
  const wx = getWeather(RESORT);
  const cloud = wx && wx.summit.cloud != null ? wx.summit.cloud / 100 : 0.2;
  sky.material.uniforms.sunPosition.value.copy(dir);
  sky.material.uniforms.turbidity.value = 2 + cloud * 8;
  sky.material.uniforms.rayleigh.value = 1.2 + cloud;
  sky.material.uniforms.mieCoefficient.value = 0.004 + cloud * 0.01;
  sky.material.uniforms.mieDirectionalG.value = 0.8;
  const warmth = smooth(0.0, 0.45, alt);
  sun.color.setRGB(1, 0.62 + 0.38 * warmth, 0.38 + 0.62 * warmth);
  sun.intensity = 3.2 * smooth(-0.02, 0.25, alt) * (1 - cloud * 0.6);
  hemi.intensity = 0.15 + 0.95 * day;
  hemi.color.setRGB(0.55 + 0.25 * day, 0.62 + 0.27 * day, 0.85 + 0.15 * day);
  scene.fog.color.setRGB(0.10 + 0.78 * day, 0.13 + 0.78 * day, 0.22 + 0.73 * day);
  renderer.toneMappingExposure = 0.42 + 0.18 * day;
  const mid = center.base.clone().lerp(center.summit, 0.5);
  sun.target.position.copy(mid);
  sun.position.copy(mid).addScaledVector(alt > 0 ? dir : new THREE.Vector3(0.3, 0.8, 0.2), 60000);
  bUniforms.uNight.value = night;
  headPts.material.opacity = night;
  $('#tod').textContent = hourOverride == null ? `Now, ${date.toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit' })} at the resort` : `${date.toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit' })} (preview)`;
}
applySun();
setInterval(() => hourOverride == null && applySun(), 60000);
$('#time').addEventListener('input', (e) => { hourOverride = +e.target.value; applySun(); });
$('#time-now').addEventListener('click', () => { hourOverride = null; $('#time').value = denverHour(new Date()); applySun(); });
$('#time').value = denverHour(new Date());

// --------------------------------------------------------------- camera
const controls = new MapControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = 1.42;
controls.minDistance = 120;
controls.maxDistance = 45000;
controls.zoomToCursor = true;
controls.enabled = false;
const look = center.base.clone().lerp(center.summit, 0.45);
const bearing = Math.atan2(center.summit.x - center.base.x, center.summit.z - center.base.z);
const endPos = look.clone().add(new THREE.Vector3(-Math.sin(bearing) * 6500, 3200, -Math.cos(bearing) * 6500));
const startPos = look.clone().add(new THREE.Vector3(0, 26000, 9000));
camera.position.copy(startPos);
controls.target.copy(look);
camera.lookAt(look);
let introT = 0;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (reduced) introT = 1;

// ---------------------------------------------------------------- toggles
const vis = { runs: true, lifts: true, life: true };
for (const k of Object.keys(vis)) {
  const cb = document.querySelector(`#t-${k}`);
  cb.addEventListener('change', () => {
    vis[k] = cb.checked;
    runsGroup.visible = vis.runs; liftsGroup.visible = vis.lifts; lifeGroup.visible = vis.life;
  });
}
$('#q').value = String(Q);
$('#q').addEventListener('change', (e) => { const u = new URL(location.href); u.searchParams.set('q', ['low', 'med', 'high'][+e.target.value]); location.href = u.href; });
$('#tier').textContent = TIER.name;

// ------------------------------------------------------------------ loop
$('#loading').classList.add('gone');
const clock = new THREE.Clock();
let frames = 0; let fpsT = 0;
const proj = new THREE.Vector3();
function tick() {
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;
  if (introT < 1) {
    introT = Math.min(1, introT + dt / 7);
    const e = introT < 0.5 ? 4 * introT ** 3 : 1 - (-2 * introT + 2) ** 3 / 2;
    camera.position.lerpVectors(startPos, endPos, e);
    camera.lookAt(look);
    if (introT >= 1) { controls.enabled = true; controls.update(); }
  } else {
    controls.update();
    const g = groundY(camera.position.x, camera.position.z);
    if (camera.position.y < g + 35) camera.position.y = g + 35;
    controls.target.y += (groundY(controls.target.x, controls.target.z) - controls.target.y) * 0.1;
  }
  if (lifeGroup.visible && !reduced) {
    chairs.forEach((c, i) => {
      const spd = c.cb.type === 'gondola' ? 6 : 5;
      c.d = (c.d + (c.cb.up ? spd : -spd) * dt + c.cb.total) % c.cb.total;
      const yaw = pathAt(c.cb.path, c.cb.cum, c.d, v3) + (c.cb.up ? 0 : Math.PI);
      q.setFromAxisAngle(up, yaw); m4.compose(v3, q, s3); chairMesh.setMatrixAt(i, m4);
    });
    chairMesh.instanceMatrix.needsUpdate = true;
    skiers.forEach((s, i) => {
      s.d += s.speed * dt;
      if (s.d >= s.total) { s.d = 0; }
      const yaw = pathAt(s.path, s.cum, s.d, v3);
      const lat = Math.sin(t * 1.3 + s.sway) * 6 + s.lane;
      v3.x += Math.cos(yaw) * lat; v3.z -= Math.sin(yaw) * lat;
      v3.y = groundY(v3.x, v3.z) + 1.1;
      q.setFromAxisAngle(up, yaw); m4.compose(v3, q, s3); skierMesh.setMatrixAt(i, m4);
    });
    skierMesh.instanceMatrix.needsUpdate = true;
    const hp = headGeo.attributes.position.array;
    cars.forEach((c, i) => {
      c.d += c.speed * c.dir * dt;
      if (c.d > c.r.total || c.d < 0) { const r = longRoads[(Math.random() * longRoads.length) | 0]; c.r = r; c.d = c.dir > 0 ? 0 : r.total; }
      let yaw = pathAt(c.r.path, c.r.cum, c.d, v3);
      if (c.dir < 0) yaw += Math.PI;
      v3.x += Math.cos(yaw) * 2.2; v3.z -= Math.sin(yaw) * 2.2; // keep right
      q.setFromAxisAngle(up, yaw); m4.compose(v3, q, s3); carMesh.setMatrixAt(i, m4);
      hp[i * 3] = v3.x + Math.sin(yaw) * 2.6; hp[i * 3 + 1] = v3.y + 0.6; hp[i * 3 + 2] = v3.z + Math.cos(yaw) * 2.6;
    });
    carMesh.instanceMatrix.needsUpdate = true;
    headGeo.attributes.position.needsUpdate = true;
  }
  if (flakes.visible) {
    flakes.position.set(camera.position.x, camera.position.y - 200, camera.position.z);
    const fp = flakeGeo.attributes.position.array;
    const wind = getWeather(RESORT)?.summit?.windKmh || 10;
    for (let i = 0; i < SNOWN; i++) {
      fp[i * 3 + 1] -= dt * 9; fp[i * 3] += dt * wind * 0.12;
      if (fp[i * 3 + 1] < 0) fp[i * 3 + 1] += 400;
      if (fp[i * 3] > 300) fp[i * 3] -= 600;
    }
    flakeGeo.attributes.position.needsUpdate = true;
  }
  const above = camera.position.y - groundY(camera.position.x, camera.position.z);
  const near = Math.min(400, Math.max(2, above * 0.08));
  if (Math.abs(near - camera.near) / camera.near > 0.15) { camera.near = near; camera.updateProjectionMatrix(); }
  renderer.render(scene, camera);
  // labels
  const W2 = innerWidth / 2; const H2 = innerHeight / 2;
  for (const L of labels) {
    proj.copy(L.p).project(camera);
    const dist = camera.position.distanceTo(L.p);
    const show = proj.z < 1 && Math.abs(proj.x) < 1.1 && Math.abs(proj.y) < 1.1 && dist < (L.el.classList.contains('shield') ? 14000 : 30000);
    L.el.style.display = show ? '' : 'none';
    if (show) L.el.style.transform = `translate(${(proj.x * W2 + W2).toFixed(1)}px, ${(-proj.y * H2 + H2).toFixed(1)}px) translate(-50%, -50%)`;
  }
  frames++; fpsT += dt;
  if (fpsT > 1) { $('#fps').textContent = `${Math.round(frames / fpsT)} fps · ${renderer.info.render.calls} draws`; frames = 0; fpsT = 0; }
  requestAnimationFrame(tick);
}
document.addEventListener('visibilitychange', () => clock.getDelta());
requestAnimationFrame(tick);
window.__proto = { renderer, scene, camera, controls, chairs: chairs.length, skiers: skiers.length, cars: cars.length, buildings: osm.buildings.length, roads: osm.roads.length, profile: () => profile };
