// The ski town, Tesla-nav toy style: only the base town, clipped to a circle, no
// highways out to other towns. Real OSM streets and building footprints; the life
// on top of them (cars, people, chimney smoke, holiday lights, skiers on the runs)
// is illustrative animation, labeled as such in the UI.
import { THREE, mergeGeometries } from './vendor.js';
import { withAtmo, atmo, ATMO_GLSL as ATMO } from './atmo.js?v=1797214477';

const PALETTE = [0xf2c14e, 0xe76f51, 0x6cb4c7, 0xf4ede1, 0x8fc49a, 0xf4a259, 0x5b8bd9, 0xd96b6b, 0xfaf3e3, 0xb69ad6];
const LODGE = [0x8a5a3c, 0x9c4f34, 0x6e4b33, 0xa86b45];
const CARS = [0xf4f4f2, 0x1d1f22, 0xb8bcc2, 0x9a1b1e, 0x1f4e8c, 0x2f5d3a, 0xd9a521, 0x5a5f66, 0xe8e4da, 0x7a2b3c];
const JACKETS = [0xe53935, 0xfdd835, 0x1e88e5, 0x43a047, 0xfb8c00, 0x8e24aa, 0x00acc1, 0xf4f4f4, 0x263238, 0xd81b60];

function softDot() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,.75)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
}
function puff() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  for (let i = 0; i < 9; i++) { const x = 20 + Math.random() * 24; const y = 20 + Math.random() * 24; const r = g.createRadialGradient(x, y, 0, x, y, 18); r.addColorStop(0, 'rgba(255,255,255,.55)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); }
  return new THREE.CanvasTexture(c);
}

/** 8x8 atlas of 32 px tiles, each one 3 m x 3 m of facade or roof, painted pixel by pixel. */
function pixelAtlas() {
  const T = 32; const cv = document.createElement('canvas'); cv.width = cv.height = T * 8; const g = cv.getContext('2d');
  let sd = 5; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  const px = (cx, cy, x, y, w, h, c) => { g.fillStyle = c; g.fillRect(cx * T + x, cy * T + y, w, h); };
  const GLASS = 'rgb(42,60,90)'; const TRIM = '#f3eadb';
  const window_ = (cx, cy, x, y, w, h) => { px(cx, cy, x - 1, y - 1, w + 2, h + 2, TRIM); px(cx, cy, x, y, w, h, GLASS); px(cx, cy, x + (w >> 1), y, 1, h, TRIM); px(cx, cy, x, y + (h >> 1), w, 1, TRIM); px(cx, cy, x + 1, y + 1, 2, 1, 'rgb(120,150,190)'); };
  // row 0: Victorian clapboard in painted-lady colors, two windows each
  const paints = ['#e8b04a', '#c9573f', '#6aa6b8', '#efe6d2', '#86b07a', '#d98b54', '#5d82c4', '#b98bc9'];
  paints.forEach((c, i) => {
    px(i, 0, 0, 0, T, T, c);
    for (let y = 0; y < T; y += 3) px(i, 0, 0, y + 2, T, 1, 'rgba(0,0,0,.16)');
    window_(i, 0, 5, 9, 7, 11); window_(i, 0, 20, 9, 7, 11);
    px(i, 0, 0, 0, 2, T, TRIM); px(i, 0, 0, 0, T, 2, 'rgba(255,255,255,.35)');
  });
  // row 1: brick storefronts (0-3), log cabins (4-5), stone (6-7)
  ['#8e3b2e', '#6f4a3a', '#2f5a4a', '#3a4f78'].forEach((c, i) => {
    px(i, 1, 0, 0, T, T, c);
    for (let y = 0; y < T; y += 4) for (let x = (y / 4) % 2 ? 0 : 3; x < T; x += 6) px(i, 1, x, y, 5, 3, 'rgba(255,255,255,.08)');
    px(i, 1, 2, 10, 18, 16, TRIM); px(i, 1, 3, 11, 16, 14, GLASS); px(i, 1, 4, 12, 4, 2, 'rgb(120,150,190)');
    px(i, 1, 22, 9, 8, 23, TRIM); px(i, 1, 23, 10, 6, 22, '#4a2f22'); px(i, 1, 27, 20, 1, 2, '#e6c35a');
    px(i, 1, 0, 3, T, 4, ['#d94b3b', '#2e7d5b', '#e6c35a', '#3b6fb6'][i]); for (let x = 0; x < T; x += 4) px(i, 1, x, 3, 2, 4, 'rgba(255,255,255,.55)');
  });
  for (const i of [4, 5]) { px(i, 1, 0, 0, T, T, i === 4 ? '#7a4f30' : '#8a5a36'); for (let y = 0; y < T; y += 5) { px(i, 1, 0, y + 3, T, 2, 'rgba(0,0,0,.28)'); px(i, 1, 0, y, T, 1, 'rgba(255,255,255,.12)'); } window_(i, 1, 11, 10, 9, 10); }
  for (const i of [6, 7]) { px(i, 1, 0, 0, T, T, '#8f8a82'); for (let k = 0; k < 40; k++) px(i, 1, (rnd() * 28) | 0, (rnd() * 28) | 0, 4 + ((rnd() * 4) | 0), 3, rnd() < .5 ? '#a7a198' : '#76716a'); window_(i, 1, 12, 10, 8, 10); }
  // row 2: roof shingles (0-3), pixel snow (4-5), false-front cornices (6-7)
  ['#3d5a45', '#8a3a2e', '#5a4636', '#4a5160'].forEach((c, i) => { px(i, 2, 0, 0, T, T, c); for (let y = 0; y < T; y += 4) for (let x = (y / 4) % 2 ? 0 : 4; x < T; x += 8) { px(i, 2, x, y, 7, 3, 'rgba(255,255,255,.07)'); px(i, 2, x, y + 3, 8, 1, 'rgba(0,0,0,.3)'); } });
  for (const i of [4, 5]) { px(i, 2, 0, 0, T, T, '#f4f7fc'); for (let k = 0; k < 26; k++) px(i, 2, (rnd() * 31) | 0, (rnd() * 31) | 0, 2, 1, '#cfdcef'); px(i, 2, 0, 30, T, 2, '#b9c9e2'); }
  ['#e9dcc0', '#c96f4a'].forEach((c, k) => { const i = 6 + k; px(i, 2, 0, 0, T, T, c); px(i, 2, 0, 0, T, 4, '#5b3b2a'); for (let x = 1; x < T; x += 4) px(i, 2, x, 4, 2, 3, '#5b3b2a'); px(i, 2, 4, 12, 24, 9, k ? '#f4e9d3' : '#7b2f24'); for (let x = 6; x < 26; x += 3) px(i, 2, x, 15, 2, 3, k ? '#7b2f24' : '#f4e9d3'); px(i, 2, 0, 28, T, 4, '#5b3b2a'); });
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestMipmapLinearFilter; tex.generateMipmaps = true;
  return tex;
}

/** Pixel people: 8 characters x 4 walk frames, 16 x 24 px each, plus a snowman. */
function spriteAtlas() {
  const W = 16; const H = 24; const cv = document.createElement('canvas'); cv.width = W * 9; cv.height = H * 4; const g = cv.getContext('2d');
  const jackets = ['#e53935', '#fdd835', '#1e88e5', '#43a047', '#fb8c00', '#8e24aa', '#00acc1', '#f4f4f4'];
  const hats = ['#263238', '#d81b60', '#fdd835', '#1e88e5', '#e53935', '#43a047', '#f4f4f4', '#fb8c00'];
  const p = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  for (let c = 0; c < 8; c++) for (let f = 0; f < 4; f++) {
    const ox = c * W; const oy = f * H; const bob = f % 2;
    const leg = [0, 1, 0, -1][f];
    p(ox + 5, oy + 1 + bob, 6, 3, hats[c]); p(ox + 7, oy, 2, 1, hats[(c + 3) % 8]);
    p(ox + 5, oy + 4 + bob, 6, 4, '#f1c7a5'); p(ox + 6, oy + 5 + bob, 1, 1, '#2b2b2b'); p(ox + 9, oy + 5 + bob, 1, 1, '#2b2b2b');
    p(ox + 4, oy + 8 + bob, 8, 8, jackets[c]); p(ox + 4, oy + 8 + bob, 8, 1, 'rgba(255,255,255,.35)');
    p(ox + 2, oy + 9 + bob + (leg > 0 ? 1 : 0), 2, 6, jackets[c]); p(ox + 12, oy + 9 + bob + (leg < 0 ? 1 : 0), 2, 6, jackets[c]);
    p(ox + 2, oy + 15 + bob, 2, 1, '#f1c7a5'); p(ox + 12, oy + 15 + bob, 2, 1, '#f1c7a5');
    p(ox + 5, oy + 16 + bob, 6, 1, '#1f2a36');
    p(ox + 5, oy + 17, 2, 5 + Math.max(0, leg), '#2c3e50'); p(ox + 9, oy + 17, 2, 5 + Math.max(0, -leg), '#2c3e50');
    p(ox + 4, oy + 22 + Math.max(0, leg), 3, 2, '#3b2a20'); p(ox + 9, oy + 22 + Math.max(0, -leg), 3, 2, '#3b2a20');
    if (c % 3 === 0) { p(ox + 13, oy + 2, 1, 18, '#d0d4da'); p(ox + 14, oy + 2, 1, 18, '#9aa3ad'); } // skis on the shoulder
  }
  // snowman in column 8
  for (let f = 0; f < 4; f++) { const ox = 8 * W; const oy = f * H;
    p(ox + 3, oy + 13, 10, 10, '#f4f7fc'); p(ox + 4, oy + 6, 8, 8, '#f4f7fc'); p(ox + 5, oy + 1, 6, 6, '#f4f7fc');
    p(ox + 5, oy, 6, 2, '#222'); p(ox + 4, oy + 2, 8, 1, '#222'); p(ox + 6, oy + 3, 1, 1, '#222'); p(ox + 9, oy + 3, 1, 1, '#222'); p(ox + 7, oy + 4, 3, 1, '#f08a24');
    p(ox + 4, oy + 7, 8, 2, '#d32f2f'); p(ox + 7, oy + 9, 1, 1, '#222'); p(ox + 7, oy + 11, 1, 1, '#222'); p(ox + 7, oy + 15, 1, 1, '#222'); }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false;
  return tex;
}

/** Instanced camera-facing pixel sprites with walk-cycle frames. */
function spriteLayer(count, U) {
  const g = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1.5); quad.translate(0, 0.75, 0);
  g.index = quad.index; g.setAttribute('position', quad.attributes.position); g.setAttribute('uv', quad.attributes.uv);
  const aP = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, count) * 4), 4); aP.setUsage(THREE.DynamicDrawUsage);
  const aC = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, count) * 2), 2);
  g.setAttribute('aP', aP); g.setAttribute('aC', aC); g.instanceCount = count; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: spriteAtlas() }, uTime: { value: 0 }, uNight: U.uNightB, uSun: { value: 1 }, ...atmo },
    vertexShader: `attribute vec4 aP; attribute vec2 aC; uniform float uTime; uniform vec3 uCam; varying vec2 vUv; varying vec3 vWPos;
      void main(){ vec3 to = uCam - aP.xyz; to.y = 0.; vec3 r = normalize(cross(vec3(0., 1., 0.), normalize(to + 1e-4)));
        float s = aP.w; vec3 wp = aP.xyz + r * position.x * s + vec3(0., position.y * s, 0.);
        float fr = aC.y < 0. ? 0. : floor(mod(uTime * 7. + aC.y, 4.));
        vUv = vec2((aC.x + uv.x) / 9., (3. - fr + uv.y) / 4.); vWPos = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.); }`,
    fragmentShader: `uniform sampler2D uMap; uniform float uNight, uSun; varying vec2 vUv; varying vec3 vWPos;
      ${ATMO}
      void main(){ vec4 t = texture2D(uMap, vUv); if (t.a < .5) discard; vec3 c = t.rgb * mix(1., .35, uNight) * uSun;
        gl_FragColor = vec4(applyAtmo(c, vWPos), 1.);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false;
  return { mesh, aP, aC, mat };
}

const colorize = (g, hex) => { const c = new THREE.Color(hex); const n = g.attributes.position.count; const a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
const plain = (g) => { const h = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(h.attributes)) if (!['position', 'normal', 'color'].includes(k)) h.deleteAttribute(k); return h; };

/** Polylines with cumulative length, for anything that moves along a line. */
function lineOf(pts) {
  const d = [0];
  for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, d, len: d[d.length - 1] };
}
function along(L, s, out) {
  s = Math.min(L.len, Math.max(0, s));
  let lo = 0; let hi = L.d.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.d[m] <= s) lo = m; else hi = m; }
  const a = L.pts[lo]; const b = L.pts[hi]; const seg = L.d[hi] - L.d[lo] || 1; const f = (s - L.d[lo]) / seg;
  out[0] = a[0] + (b[0] - a[0]) * f; out[1] = a[1] + (b[1] - a[1]) * f; out[2] = (b[0] - a[0]) / seg; out[3] = (b[1] - a[1]) / seg;
  return out;
}

export function buildTown({ scene, frame, osm, groundY, heightAt, center, radius, tier, data, mountain = null, pixel = true }) {
  const U = { uNightB: { value: 0 }, uRoofSnow: { value: 1 }, uTownC: { value: new THREE.Vector3(center.x, 0, center.z) }, uTownR: { value: radius } };
  const toXZ = (uv) => [frame.x(uv[0]), frame.z(uv[1])];
  const inTown = (x, z, k = 1) => Math.hypot(x - center.x, z - center.z) < radius * k;
  const group = new THREE.Group(); scene.add(group);

  // ------------------------------------------------------------ streets
  const W = { motorway: 13, trunk: 11, primary: 9, secondary: 8, tertiary: 7, minor: 5.5, service: 3.5 };
  const lines = [];
  {
    const pos = [];
    for (const r of osm.roads) {
      const pts = r.pts.map(toXZ);
      const dense = [pts[0]];
      for (let i = 1; i < pts.length; i++) { const a = pts[i - 1]; const c = pts[i]; const d = Math.hypot(c[0] - a[0], c[1] - a[1]); const k = Math.max(1, Math.ceil(d / 8)); for (let s = 1; s <= k; s++) dense.push([a[0] + (c[0] - a[0]) * s / k, a[1] + (c[1] - a[1]) * s / k]); }
      const keep = dense.filter((p) => inTown(p[0], p[1], 0.98));
      if (keep.length > 3 && r.cls !== 'service') lines.push({ cls: r.cls, L: lineOf(keep) });
      const w = W[r.cls] / 2;
      for (let i = 0; i < dense.length - 1; i++) {
        const a = dense[i]; const c = dense[i + 1];
        if (!inTown(a[0], a[1])) continue;
        let dx = c[0] - a[0]; let dz = c[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
        const ox = -dz * w; const oz = dx * w;
        const P = (p, s) => [p[0] + ox * s, groundY(p[0] + ox * s, p[1] + oz * s) + 1.2, p[1] + oz * s];
        for (const v of [P(a, 1), P(c, 1), P(a, -1), P(a, -1), P(c, 1), P(c, -1)]) pos.push(...v);
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
    const m = withAtmo(new THREE.MeshStandardMaterial({ color: 0x8d949e, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, transparent: true }), (sh) => {
      Object.assign(sh.uniforms, U);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uTownC; uniform float uTownR; uniform float uNightB;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.a = 1. - smoothstep(uTownR * .7, uTownR, distance(vWPos.xz, uTownC.xz));
          // plowed, slushy asphalt with packed snow at the edges
          float n = fract(sin(dot(floor(vWPos.xz * 1.3), vec2(12.9898, 78.233))) * 43758.5453);
          diffuseColor.rgb = mix(diffuseColor.rgb * (.9 + .15 * n), vec3(.82, .85, .9), .25 * step(.82, n));`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += vec3(1., .7, .4) * .05 * uNightB;`);
    });
    const mesh = new THREE.Mesh(g, m); mesh.receiveShadow = true; group.add(mesh);
  }

  // ------------------------------------------- buildings: old-fashioned pixel town
  // Real OSM footprints; walls and roofs wear a hand-painted pixel atlas (Victorian
  // clapboard, brick storefronts, log cabins), Main Street gets false-front facades,
  // roofs carry dithered pixel snow, windows glow at night.
  const atlas = pixelAtlas();
  if (!pixel) { atlas.magFilter = THREE.LinearFilter; atlas.minFilter = THREE.LinearMipmapLinearFilter; }
  const mainsXZ = (osm.streets || []).filter((st) => /^main street$/i.test(st.name)).map((st) => st.pts.map(toXZ));
  const distMain = (x, z) => { let best = 1e9; for (const pts of mainsXZ) for (let i = 1; i < pts.length; i++) { const [ax, az] = pts[i - 1]; const [bx, bz] = pts[i]; const vx = bx - ax; const vz = bz - az; const L2 = vx * vx + vz * vz || 1; const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L2)); best = Math.min(best, Math.hypot(ax + vx * t - x, az + vz * t - z)); } return best; };
  const chimneys = [];
  {
    const P = []; const UV = []; const CELL = []; const KIND = []; const LIT = [];
    const vtx = (p, uv, cell, kind, lit) => { P.push(...p); UV.push(...uv); CELL.push(...cell); KIND.push(kind); LIT.push(lit); };
    const tri = (a, b, c, ua, ub, uc, cell, kind, lit) => { vtx(a, ua, cell, kind, lit); vtx(b, ub, cell, kind, lit); vtx(c, uc, cell, kind, lit); };
    const quad = (a, b, c, d, ua, ub, uc, ud, cell, kind, lit) => { tri(a, b, c, ua, ub, uc, cell, kind, lit); tri(a, c, d, ua, uc, ud, cell, kind, lit); };
    const all = [...((mountain && mountain.buildings) || []).map((b) => [b, true]), ...osm.buildings.map((b) => [b, false])];
    for (const [bd, isMtn] of all) {
      const ring = bd.ring.map(toXZ);
      if (ring.length < 4) continue;
      if (isMtn ? (inTown(ring[0][0], ring[0][1], 0.92) || groundY(ring[0][0], ring[0][1]) < center.y + 30) : !inTown(ring[0][0], ring[0][1], 0.92)) continue;
      if (ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
      let area = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
      area = Math.abs(area) / 2;
      let gMin = Infinity; let gMax = -Infinity;
      for (const p of ring) { const y = groundY(p[0], p[1]); gMin = Math.min(gMin, y); gMax = Math.max(gMax, y); }
      let h = bd.id | 0; h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = (h ^ (h >>> 16)) >>> 0; const lit = (h % 1000) / 1000;
      const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length; const cz = ring.reduce((a, p) => a + p[1], 0) / ring.length;
      const onMain = !isMtn && mainsXZ.length && distMain(cx, cz) < 34 && area < 1400;
      // atlas cells: [upper wall col,row, ground floor col,row, roof col,row]
      const wallCell = isMtn ? [4 + (h % 2), 1] : [h % 8, 0];
      const groundCell = onMain ? [h % 4, 1] : wallCell;
      const roofCell = [h % 4, 2];
      const cellUp = [...wallCell, ...groundCell]; const cellRoof = [...roofCell, ...roofCell];
      const base = gMin - 1;
      const floors = onMain ? 2 : Math.max(1, Math.min(4, Math.round(((bd.h - bd.h0) || 5) / 3.4)));
      const gable = (area < 700 || (isMtn && area < 2500)) && ring.length <= 14;
      const eave = gMax + floors * 3;
      // walls: u runs along the perimeter, one atlas tile per 3 m and per floor
      let per = 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]; const c = ring[(i + 1) % ring.length]; const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
        const u0 = per / 3; const u1 = (per + L) / 3; per += L;
        const v0 = (base - gMax) / 3; const v1 = floors;
        quad([a[0], base, a[1]], [c[0], base, c[1]], [c[0], eave, c[1]], [a[0], eave, a[1]], [u0, v0], [u1, v0], [u1, v1], [u0, v1], cellUp, 0, lit);
      }
      // Main Street false front: a tall square parapet on the street side, Old West style
      if (onMain) {
        let bi = 0; let bd2 = 1e9;
        for (let i = 0; i < ring.length; i++) { const a = ring[i]; const c = ring[(i + 1) % ring.length]; const d2 = distMain((a[0] + c[0]) / 2, (a[1] + c[1]) / 2); if (d2 < bd2) { bd2 = d2; bi = i; } }
        const a = ring[bi]; const c = ring[(bi + 1) % ring.length]; const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
        const ff = eave + 2.6 + (h % 3) * 0.6; const cell = [6 + (h % 2), 2, 6 + (h % 2), 2];
        quad([a[0], eave, a[1]], [c[0], eave, c[1]], [c[0], ff, c[1]], [a[0], ff, a[1]], [0, 0], [L / 3, 0], [L / 3, 1], [0, 1], cell, 2, lit);
        quad([c[0], eave, c[1]], [a[0], eave, a[1]], [a[0], ff, a[1]], [c[0], ff, c[1]], [L / 3, 0], [0, 0], [0, 1], [L / 3, 1], cell, 2, lit);
      }
      if (!gable) {
        for (const t of THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[0], p[1])), [])) {
          const A = ring[t[0]]; const B = ring[t[2]]; const C = ring[t[1]];
          tri([A[0], eave, A[1]], [B[0], eave, B[1]], [C[0], eave, C[1]], [A[0] / 3, A[1] / 3], [B[0] / 3, B[1] / 3], [C[0] / 3, C[1] / 3], cellRoof, 1, lit);
        }
        continue;
      }
      let best = null;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]; const c = ring[(i + 1) % ring.length]; const ang = Math.atan2(c[1] - a[1], c[0] - a[0]);
        const cs = Math.cos(ang); const sn = Math.sin(ang);
        let u0 = 1e9; let u1 = -1e9; let v0 = 1e9; let v1 = -1e9;
        for (const p of ring) { const u = p[0] * cs + p[1] * sn; const v = -p[0] * sn + p[1] * cs; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        const A = (u1 - u0) * (v1 - v0); if (!best || A < best.A) best = { A, cs, sn, u0, u1, v0, v1 };
      }
      let { cs, sn, u0, u1, v0, v1 } = best;
      if (v1 - v0 > u1 - u0) { [cs, sn] = [-sn, cs]; [u0, u1, v0, v1] = [v0, v1, -u1, -u0]; }
      const ov = 0.6; u0 -= ov; u1 += ov; v0 -= ov; v1 += ov;
      const W2 = (u, v, y) => [u * cs - v * sn, y, u * sn + v * cs];
      const vm = (v0 + v1) / 2; const ridge = eave + (v1 - v0) * 0.5; const slopeL = Math.hypot(vm - v0, ridge - eave);
      quad(W2(u0, v0, eave), W2(u1, v0, eave), W2(u1, vm, ridge), W2(u0, vm, ridge), [u0 / 3, 0], [u1 / 3, 0], [u1 / 3, slopeL / 3], [u0 / 3, slopeL / 3], cellRoof, 1, lit);
      quad(W2(u1, v1, eave), W2(u0, v1, eave), W2(u0, vm, ridge), W2(u1, vm, ridge), [u1 / 3, 0], [u0 / 3, 0], [u0 / 3, slopeL / 3], [u1 / 3, slopeL / 3], cellRoof, 1, lit);
      const gw = (v1 - v0 - 2 * ov) / 3;
      tri(W2(u0 + ov, v0 + ov, eave), W2(u0 + ov, vm, ridge - 0.3), W2(u0 + ov, v1 - ov, eave), [0, floors], [gw / 2, floors + (ridge - eave) / 3], [gw, floors], cellUp, 0, lit);
      tri(W2(u1 - ov, v1 - ov, eave), W2(u1 - ov, vm, ridge - 0.3), W2(u1 - ov, v0 + ov, eave), [0, floors], [gw / 2, floors + (ridge - eave) / 3], [gw, floors], cellUp, 0, lit);
      if (isMtn || (h % 3) === 0) {
        const ch = W2(u0 + (u1 - u0) * 0.78, vm + (v1 - v0) * 0.2, ridge + 0.5); chimneys.push(ch); const k = 0.55; const brick = [3, 1, 3, 1];
        for (const [aa, bb] of [[[-k, -k], [k, -k]], [[k, -k], [k, k]], [[k, k], [-k, k]], [[-k, k], [-k, -k]]])
          quad([ch[0] + aa[0], ridge - 2, ch[2] + aa[1]], [ch[0] + bb[0], ridge - 2, ch[2] + bb[1]], [ch[0] + bb[0], ch[1] + 1, ch[2] + bb[1]], [ch[0] + aa[0], ch[1] + 1, ch[2] + aa[1]], [0, 0], [0.37, 0], [0.37, 1], [0, 1], brick, 3, 0);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aT', new THREE.Float32BufferAttribute(UV, 2));
    g.setAttribute('aCell', new THREE.Float32BufferAttribute(CELL, 4)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(KIND, 1)); g.setAttribute('aLit', new THREE.Float32BufferAttribute(LIT, 1));
    g.computeVertexNormals();
    const m = withAtmo(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, side: THREE.DoubleSide, envMapIntensity: 0.5 }), (sh) => {
      Object.assign(sh.uniforms, U, { uAtlas: { value: atlas } });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aT; attribute vec4 aCell; attribute float aKind, aLit; varying vec2 vT; varying vec4 vCell; varying float vKind, vLit; varying vec3 vBN;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvT = aT; vCell = aCell; vKind = aKind; vLit = aLit; vBN = normalize(mat3(modelMatrix) * objectNormal);');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        uniform sampler2D uAtlas; uniform float uNightB, uRoofSnow; varying vec2 vT; varying vec4 vCell; varying float vKind, vLit; varying vec3 vBN;
        float bayer4(vec2 p){ vec2 q = mod(floor(p), 4.); int i = int(q.x) + int(q.y) * 4;
          float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.); return (m[i] + .5) / 16.; }`)
        .replace('#include <map_fragment>', `
          vec2 cell = (vKind < .5 && vT.y < 1.) ? vCell.zw : vCell.xy;
          vec2 tf = fract(vT); vec2 px = floor(tf * 32.);
          // canvas textures are flipped: atlas row r (from the top) sits at v = (7 - r) / 8
          #define ATL(c, p) texture2D(uAtlas, vec2((c).x + ((p).x + .5) / 32., 7. - (c).y + ((p).y + .5) / 32.) / 8.)
          vec4 tex = ${pixel ? 'ATL(cell, px)' : 'texture2D(uAtlas, vec2(cell.x + clamp(tf.x, .02, .98), 7. - cell.y + clamp(tf.y, .02, .98)) / 8.)'};
          vec3 col = tex.rgb;
          float glass = step(distance(tex.rgb, vec3(.023, .045, .102)), .02); // window glass (42,60,90) in linear
          if (vKind > .5 && vKind < 1.5) { // roofs: dithered pixel snow
            float sn = uRoofSnow * smoothstep(.2, .6, abs(vBN.y));
            vec4 snowT = ATL(vec2(4. + mod(floor(vT.x), 2.), 2.), px);
            col = mix(col, snowT.rgb, ${pixel ? 'step(bayer4(px), sn)' : 'clamp(sn * 1.15, 0., 1.)'});
          }
          diffuseColor.rgb = col;`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          { float on = step(.38, fract(sin(dot(floor(vT), vec2(12.9898, 78.233)) + vLit * 43.1) * 43758.5453));
            totalEmissiveRadiance += vec3(1., .55, .2) * 2.4 * glass * on * uNightB; }`);
    });
    m.customProgramCacheKey = () => `pixel-town-v2-${pixel}`;
    const mesh = new THREE.Mesh(g, m); mesh.castShadow = tier.shadows; mesh.receiveShadow = tier.shadows; group.add(mesh);
  }

  // ----------------------------------------------------- road graph for traffic
  const key = (p) => `${Math.round(p[0] / 4)},${Math.round(p[1] / 4)}`;
  const nodes = new Map();
  lines.forEach((ln, i) => { for (const [end, s] of [[ln.L.pts[0], 0], [ln.L.pts[ln.L.pts.length - 1], 1]]) { const k = key(end); if (!nodes.has(k)) nodes.set(k, []); nodes.get(k).push([i, s]); } });
  const drivable = lines.map((l, i) => i).filter((i) => lines[i].L.len > 40 && inTown(lines[i].L.pts[0][0], lines[i].L.pts[0][1], 0.62));
  const tmp = [0, 0, 0, 0];

  // cars: toy bodies, real streets, headlights and taillights after dark
  const carGeo = (() => {
    const body = new THREE.BoxGeometry(1.9, 0.75, 4.4); body.translate(0, 0.62, 0);
    const cabin = new THREE.BoxGeometry(1.7, 0.6, 2.3); cabin.translate(0, 1.27, -0.2);
    const glass = new THREE.BoxGeometry(1.72, 0.42, 2.0); glass.translate(0, 1.3, -0.2);
    const wheels = []; for (const [x, z] of [[-0.9, 1.4], [0.9, 1.4], [-0.9, -1.4], [0.9, -1.4]]) { const w = new THREE.CylinderGeometry(0.34, 0.34, 0.28, 10); w.rotateZ(Math.PI / 2); w.translate(x, 0.34, z); wheels.push(colorize(plain(w), 0x16171a)); }
    return mergeGeometries([colorize(plain(body), 0xffffff), colorize(plain(cabin), 0xffffff), colorize(plain(glass), 0x1b2430), ...wheels]);
  })();
  const NC = drivable.length ? tier.cars : 0;
  const carMat = withAtmo(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.4 }));
  const cars = new THREE.InstancedMesh(carGeo, carMat, Math.max(1, NC)); cars.count = NC; cars.frustumCulled = false; cars.castShadow = tier.shadows;
  group.add(cars);
  const carState = [];
  for (let i = 0; i < NC; i++) {
    const li = drivable[(Math.random() * drivable.length) | 0];
    carState.push({ li, s: Math.random() * lines[li].L.len, dir: Math.random() < 0.5 ? 1 : -1, v: 8 + Math.random() * 6, pause: 0 });
    const c = new THREE.Color(CARS[(Math.random() * CARS.length) | 0]); cars.setColorAt(i, c);
  }
  if (NC) cars.instanceColor.needsUpdate = true;
  const lightGeo = new THREE.BufferGeometry(); const lightPos = new Float32Array(Math.max(1, NC) * 4 * 3); const lightCol = new Float32Array(Math.max(1, NC) * 4 * 3);
  for (let i = 0; i < NC; i++) { lightCol.set([1, 0.92, 0.75, 1, 0.92, 0.75, 1, 0.12, 0.08, 1, 0.12, 0.08], i * 12); }
  lightGeo.setAttribute('position', new THREE.BufferAttribute(lightPos, 3)); lightGeo.setAttribute('color', new THREE.BufferAttribute(lightCol, 3));
  const dot = softDot();
  const carLights = new THREE.Points(lightGeo, new THREE.PointsMaterial({ size: 2.2, map: dot, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
  carLights.frustumCulled = false; group.add(carLights);

  // pixel people on the sidewalks downtown, crowds around the lodges, snowmen in yards
  const walkLines = lines.map((l, i) => i).filter((i) => ['minor', 'tertiary', 'secondary', 'primary'].includes(lines[i].cls) && inTown(lines[i].L.pts[0][0], lines[i].L.pts[0][1], 0.5));
  const NP = walkLines.length ? tier.people : 0;
  const spots = (mountain && mountain.spots) || [];
  const PER = 9; const NCr = Math.min(spots.length * PER, tier.people);
  const NSn = walkLines.length ? Math.round(tier.people / 12) : 0;
  const sprites = spriteLayer(NP + NCr + NSn, U); group.add(sprites.mesh);
  const pState = []; const cState = [];
  for (let i = 0; i < NP; i++) {
    const li = walkLines[(Math.random() * walkLines.length) | 0];
    pState.push({ li, s: Math.random() * lines[li].L.len, dir: Math.random() < 0.5 ? 1 : -1, v: 1.1 + Math.random() * 0.5, side: Math.random() < 0.5 ? 1 : -1 });
    sprites.aC.setXY(i, (Math.random() * 8) | 0, Math.random() * 4);
  }
  for (let i = 0; i < NCr; i++) { const sp = spots[Math.floor(i / PER) % spots.length]; cState.push({ cx: sp[0], cz: sp[1], a: Math.random() * 6.28, r: 6 + Math.random() * 14, w: (Math.random() - 0.5) * 0.25 }); sprites.aC.setXY(NP + i, (Math.random() * 8) | 0, Math.random() * 4); }
  for (let i = 0; i < NSn; i++) {
    const li = walkLines[(Math.random() * walkLines.length) | 0]; along(lines[li].L, Math.random() * lines[li].L.len, tmp);
    const side = Math.random() < 0.5 ? 1 : -1; const x = tmp[0] - tmp[3] * 11 * side; const z = tmp[1] + tmp[2] * 11 * side;
    sprites.aP.setXYZW(NP + NCr + i, x, groundY(x, z) + 0.6, z, 1.1); sprites.aC.setXY(NP + NCr + i, 8, -1);
  }
  sprites.aC.needsUpdate = true;

  // skiers on real runs (illustrative): carve S-turns top to bottom, then start again
  const runs = data.runs.filter((r) => r.c.length > 2 && r.len > 250 && r.k !== 'nordic').map((r) => {
    let pts = r.c.map(([lo, la]) => frame.fromLonLat(lo, la));
    if (groundY(...pts[0]) < groundY(...pts[pts.length - 1])) pts = pts.reverse();
    return { L: lineOf(pts), d: r.d };
  });
  const NS = runs.length ? tier.skiers : 0;
  const skierGeo = (() => {
    const ski1 = new THREE.BoxGeometry(0.1, 0.04, 1.7); ski1.translate(-0.14, 0.02, 0.1);
    const ski2 = new THREE.BoxGeometry(0.1, 0.04, 1.7); ski2.translate(0.14, 0.02, 0.1);
    const legs = new THREE.CylinderGeometry(0.12, 0.1, 0.8, 6); legs.rotateX(0.35); legs.translate(0, 0.45, 0.08);
    const torso = new THREE.CylinderGeometry(0.22, 0.18, 0.62, 7); torso.rotateX(0.45); torso.translate(0, 1.05, 0.22);
    const head = new THREE.SphereGeometry(0.15, 8, 6); head.translate(0, 1.5, 0.38);
    return mergeGeometries([colorize(plain(ski1), 0x111111), colorize(plain(ski2), 0x111111), colorize(plain(legs), 0x22252b), colorize(plain(torso), 0xffffff), colorize(plain(head), 0x30343b)]);
  })();
  const skiers = new THREE.InstancedMesh(skierGeo, withAtmo(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })), Math.max(1, NS));
  skiers.count = NS; skiers.frustumCulled = false; skiers.castShadow = tier.shadows; group.add(skiers);
  const SPEED = { novice: 5, easy: 7, intermediate: 10, advanced: 12, expert: 13 };
  const sState = [];
  const totalLen = runs.reduce((a, r) => a + r.L.len, 0);
  const pickRun = () => { let x = Math.random() * totalLen; for (let i = 0; i < runs.length; i++) { x -= runs[i].L.len; if (x <= 0) return i; } return 0; };
  for (let i = 0; i < NS; i++) {
    const ri = pickRun();
    sState.push({ ri, s: Math.random() * runs[ri].L.len, v: (SPEED[runs[ri].d] || 9) * (0.8 + Math.random() * 0.4), amp: 4 + Math.random() * 6, wl: 22 + Math.random() * 16, ph: Math.random() * 6 });
    skiers.setColorAt(i, new THREE.Color(JACKETS[(Math.random() * JACKETS.length) | 0]));
  }
  if (NS) skiers.instanceColor.needsUpdate = true;

  // chimney smoke
  const PPC = 9; const NSm = Math.min(chimneys.length, tier.chimneys);
  const smPos = new Float32Array(Math.max(1, NSm * PPC) * 3); const smA = new Float32Array(Math.max(1, NSm * PPC)); const smS = new Float32Array(Math.max(1, NSm * PPC));
  const smGeo = new THREE.BufferGeometry(); smGeo.setAttribute('position', new THREE.BufferAttribute(smPos, 3)); smGeo.setAttribute('aA', new THREE.BufferAttribute(smA, 1)); smGeo.setAttribute('aS', new THREE.BufferAttribute(smS, 1));
  const smokeMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: puff() }, uNight: U.uNightB, uScale: { value: innerHeight / 2 } }, transparent: true, depthWrite: false,
    vertexShader: 'attribute float aA, aS; varying float vA; uniform float uScale; void main(){ vA = aA; vec4 mv = modelViewMatrix * vec4(position, 1.); gl_PointSize = aS * uScale / -mv.z; gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform sampler2D uMap; uniform float uNight; varying float vA; void main(){ vec4 t = texture2D(uMap, gl_PointCoord); vec3 c = mix(vec3(.62, .65, .72), vec3(.3, .32, .4), uNight); gl_FragColor = vec4(c, t.a * vA); }',
  });
  const smoke = new THREE.Points(smGeo, smokeMat); smoke.frustumCulled = false; smoke.visible = NSm > 0; group.add(smoke);

  // street lights along town streets, holiday lights on Main Street
  const SL = []; const HL = []; const HC = [];
  for (const ln of lines) { for (let s = 0; s < ln.L.len; s += 38) { along(ln.L, s, tmp); const ox = -tmp[3] * 6; const oz = tmp[2] * 6; SL.push(tmp[0] + ox, groundY(tmp[0] + ox, tmp[1] + oz) + 6.5, tmp[1] + oz); } }
  const mains = (osm.streets || []).filter((st) => /^main street$/i.test(st.name)).map((st) => st.pts.map(toXZ)).filter((p) => p.some((q) => inTown(q[0], q[1], 0.6)));
  const HOL = [[1, 0.25, 0.2], [0.25, 1, 0.35], [0.3, 0.5, 1], [1, 0.8, 0.3], [1, 1, 1]];
  for (const pts of mains) { const L = lineOf(pts); for (let s = 0; s < L.len; s += 1.6) { along(L, s, tmp); for (const side of [-1, 1]) { const ox = -tmp[3] * 8 * side; const oz = tmp[2] * 8 * side; HL.push(tmp[0] + ox, groundY(tmp[0] + ox, tmp[1] + oz) + 4.2 + Math.sin(s * 0.4) * 0.5, tmp[1] + oz); HC.push(...HOL[(s * 7 | 0) % HOL.length]); } } }
  const mkPts = (arr, col, size) => {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr.length ? arr : [0, -1e5, 0], 3));
    if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col.length ? col : [0, 0, 0], 3));
    const m = new THREE.PointsMaterial({ size, map: dot, color: col ? 0xffffff : 0xff9a3c, vertexColors: !!col, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
    const p = new THREE.Points(g, m); p.frustumCulled = false; group.add(p); return p;
  };
  const street = mkPts(SL, null, 4.5); const holiday = mkPts(HL, HC, 2.4);
  const NL = Math.min(SL.length / 3, 900);
  const lampGeo = (() => { const post = new THREE.BoxGeometry(0.22, 6.2, 0.22); post.translate(0, 3.1, 0); const arm = new THREE.BoxGeometry(0.16, 0.16, 1.1); arm.translate(0, 6.1, 0.45); const lamp = new THREE.BoxGeometry(0.55, 0.5, 0.55); lamp.translate(0, 6.4, 0.95);
    return mergeGeometries([colorize(plain(post), 0x1d2a33), colorize(plain(arm), 0x1d2a33), colorize(plain(lamp), 0xffe2a8)]); })();
  const lamps = new THREE.InstancedMesh(lampGeo, withAtmo(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), (sh) => {
    Object.assign(sh.uniforms, U);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNightB;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3(1., .7, .35) * 3. * uNightB * step(.85, vColor.r);');
  }), Math.max(1, NL));
  lamps.count = NL; lamps.frustumCulled = false; group.add(lamps);
  { const mm = new THREE.Matrix4(); for (let i = 0; i < NL; i++) { mm.makeTranslation(SL[i * 3], SL[i * 3 + 1] - 6.5, SL[i * 3 + 2]); lamps.setMatrixAt(i, mm); } }

  // ------------------------------------------------------------- per frame
  const m4 = new THREE.Matrix4(); const q = new THREE.Quaternion(); const e = new THREE.Euler(); const sc = new THREE.Vector3(); const p3 = new THREE.Vector3();
  const lodScale = (x, y, z, cam, k, cap) => Math.min(cap, Math.max(1, Math.hypot(x - cam.x, y - cam.y, z - cam.z) / k));
  let wind = [1, 0];
  function update(dt, t, camera, night) {
    const cam = camera.position;
    const camFar = cam.y - center.y > 14000;
    group.visible = !camFar;
    if (camFar) return;
    // cars
    for (let i = 0; i < NC; i++) {
      const c = carState[i]; const ln = lines[c.li].L;
      if (c.pause > 0) c.pause -= dt; else c.s += c.v * dt * c.dir;
      if (c.s < 0 || c.s > ln.len) {
        const end = c.s < 0 ? ln.pts[0] : ln.pts[ln.pts.length - 1];
        const opts = (nodes.get(key(end)) || []).filter(([j]) => j !== c.li && lines[j].L.len > 30);
        if (opts.length) { const [j, sEnd] = opts[(Math.random() * opts.length) | 0]; c.li = j; c.dir = sEnd === 0 ? 1 : -1; c.s = sEnd === 0 ? 0 : lines[j].L.len; c.pause = Math.random() < 0.3 ? 1 + Math.random() * 2 : 0; }
        else { c.dir *= -1; c.s = Math.min(ln.len, Math.max(0, c.s)); }
      }
      along(lines[c.li].L, c.s, tmp);
      const hx = tmp[2] * c.dir; const hz = tmp[3] * c.dir;
      const x = tmp[0] - hz * 2.3; const z = tmp[1] + hx * 2.3; // keep right
      const y = groundY(x, z) + 1.2;
      const k = lodScale(x, y, z, cam, 320, 6);
      e.set(0, Math.atan2(hx, hz), 0); q.setFromEuler(e); sc.set(k, k, k); p3.set(x, y, z);
      m4.compose(p3, q, sc); cars.setMatrixAt(i, m4);
      const fx = hx * 2.2 * k; const fz = hz * 2.2 * k; const sx = -hz * 0.7 * k; const sz = hx * 0.7 * k; const ly = y + 0.7 * k;
      lightPos.set([x + fx + sx, ly, z + fz + sz, x + fx - sx, ly, z + fz - sz, x - fx + sx, ly, z - fz + sz, x - fx - sx, ly, z - fz - sz], i * 12);
    }
    if (NC) { cars.instanceMatrix.needsUpdate = true; lightGeo.attributes.position.needsUpdate = true; }
    carLights.material.opacity = Math.min(1, night * 1.3 + 0.08); carLights.material.size = 2.4 + night * 1.5;
    // pixel people (walkers, then lodge crowds; snowmen stay put)
    const aP = sprites.aP;
    for (let i = 0; i < NP; i++) {
      const pp = pState[i]; const ln = lines[pp.li].L;
      pp.s += pp.v * dt * pp.dir; if (pp.s < 0 || pp.s > ln.len) { pp.dir *= -1; pp.s = Math.min(ln.len, Math.max(0, pp.s)); }
      along(ln, pp.s, tmp);
      const x = tmp[0] - tmp[3] * 6.2 * pp.side; const z = tmp[1] + tmp[2] * 6.2 * pp.side; const y = groundY(x, z) + 0.6;
      aP.setXYZW(i, x, y, z, 1.2 * lodScale(x, y, z, cam, 120, 7));
    }
    for (let i = 0; i < NCr; i++) {
      const c = cState[i]; c.a += c.w * dt; const x = c.cx + Math.cos(c.a) * c.r; const z = c.cz + Math.sin(c.a) * c.r; const y = groundY(x, z) + 0.6;
      aP.setXYZW(NP + i, x, y, z, 1.2 * lodScale(x, y, z, cam, 120, 7));
    }
    if (NP + NCr) aP.needsUpdate = true;
    for (let i = 0; i < NSn; i++) { const k = NP + NCr + i; const x = aP.getX(k); const y = aP.getY(k); const z = aP.getZ(k); aP.setW(k, 1.1 * lodScale(x, y, z, cam, 160, 6)); }
    sprites.mat.uniforms.uTime.value = t; sprites.mat.uniforms.uSun.value = 1;
    // skiers
    for (let i = 0; i < NS; i++) {
      const sk = sState[i]; const r = runs[sk.ri];
      sk.s += sk.v * dt;
      if (sk.s > r.L.len) { sk.ri = pickRun(); sk.s = 0; sk.v = (SPEED[runs[sk.ri].d] || 9) * (0.8 + Math.random() * 0.4); }
      along(runs[sk.ri].L, sk.s, tmp);
      const ph = sk.s / sk.wl * Math.PI * 2 + sk.ph; const lat = Math.sin(ph) * sk.amp; const dl = Math.cos(ph) * sk.amp * (Math.PI * 2 / sk.wl);
      const x = tmp[0] - tmp[3] * lat; const z = tmp[1] + tmp[2] * lat;
      const hx = tmp[2] - tmp[3] * dl; const hz = tmp[3] + tmp[2] * dl;
      const y = (heightAt ? heightAt(x, z) : groundY(x, z)) + 0.05;
      const k = lodScale(x, y, z, cam, 190, 7);
      e.set(0, Math.atan2(hx, hz), -Math.sin(ph) * 0.45, 'YXZ'); q.setFromEuler(e); sc.set(k, k, k); p3.set(x, y, z);
      m4.compose(p3, q, sc); skiers.setMatrixAt(i, m4);
    }
    if (NS) skiers.instanceMatrix.needsUpdate = true;
    // smoke
    for (let c = 0; c < NSm; c++) {
      const ch = chimneys[c];
      for (let j = 0; j < PPC; j++) {
        const life = ((t * 0.09 + j / PPC + c * 0.137) % 1);
        const k = c * PPC + j;
        smPos[k * 3] = ch[0] + wind[0] * life * 14 + Math.sin(t + j) * 0.6; smPos[k * 3 + 1] = ch[1] + life * 16; smPos[k * 3 + 2] = ch[2] + wind[1] * life * 14;
        smA[k] = Math.sin(life * Math.PI) * 0.7; smS[k] = 4 + life * 14;
      }
    }
    if (NSm) { smGeo.attributes.position.needsUpdate = true; smGeo.attributes.aA.needsUpdate = true; smGeo.attributes.aS.needsUpdate = true; smokeMat.uniforms.uScale.value = innerHeight * Math.min(2, devicePixelRatio || 1) / 2 / Math.tan(camera.fov * Math.PI / 360); }
    street.material.opacity = night; holiday.material.opacity = night * (0.75 + 0.25 * Math.sin(t * 2.3));
    holiday.material.size = 2.4;
  }
  function setLook({ night, roofSnow, windDirDeg }) {
    U.uNightB.value = night; U.uRoofSnow.value = roofSnow;
    if (windDirDeg != null) { const a = (windDirDeg + 180) * Math.PI / 180; wind = [Math.sin(a), -Math.cos(a)]; }
  }
  return { update, setLook, group, counts: { cars: NC, people: NP, crowd: NCr, snowmen: NSn, skiers: NS, chimneys: NSm, holidayLights: HL.length / 3 } };
}
