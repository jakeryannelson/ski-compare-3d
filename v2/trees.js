// Trees: instanced 3D conifers and aspens near the camera, camera-facing
// impostors further out, culled per cell. Fed either by the baked canopy-height
// data (real positions and heights) or, until that exists, by an approximation
// from the aerial photo, which the UI labels as approximate.
import { THREE, mergeGeometries } from './vendor.js';
import { lightU, lightPatch, LIGHT_GLSL } from './lightbake.js?v=1797214477';
import { ATMO_GLSL, atmo, withAtmo } from './atmo.js?v=1797214477';

export const treeU = { uTime: { value: 0 }, uWind: { value: 0.3 }, uTreeSnow: { value: 0.5 }, uSunDirT: { value: new THREE.Vector3(0, 1, 0) }, uNightT: { value: 0 }, uLensT: { value: 0 } };
const CONIFER = 0; const ASPEN = 1;

function coniferGeometry() {
  // narrow subalpine fir / Engelmann spruce: a short trunk and four stacked tiers
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.035, 0.05, 0.16, 6); trunk.translate(0, 0.08, 0);
  parts.push([trunk, [0.25, 0.17, 0.11]]);
  const tiers = [[0.14, 0.5, 0.36], [0.32, 0.42, 0.29], [0.5, 0.33, 0.21], [0.68, 0.3, 0.12]];
  tiers.forEach(([y0, h, r], i) => {
    const c = new THREE.ConeGeometry(r * 1.0, h, 10, 2, false); c.translate(0, y0 + h / 2, 0);
    // ragged bough edges: push rim vertices in and out so tiers don't read as perfect cones
    const P = c.attributes.position;
    for (let k = 0; k < P.count; k++) { const yy = P.getY(k); const rr = Math.hypot(P.getX(k), P.getZ(k)); if (rr > 0.01) { const a = Math.atan2(P.getZ(k), P.getX(k)); const f = 1 + 0.18 * Math.sin(a * 5 + i * 1.7) * Math.cos(a * 3 + i) ; P.setX(k, P.getX(k) * f); P.setZ(k, P.getZ(k) * f); P.setY(k, yy - (f - 1) * 0.05); } }
    c.computeVertexNormals();
    const g = 0.07 + i * 0.01;
    parts.push([c, [0.035, g, 0.05]]);
  });
  const geos = parts.map(([g, col]) => {
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(col, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    g.deleteAttribute('uv');
    return g;
  });
  return mergeGeometries(geos);
}
function aspenGeometry() {
  // white trunk with a bare, twiggy crown (winter)
  const trunk = new THREE.CylinderGeometry(0.03, 0.04, 0.75, 6); trunk.translate(0, 0.375, 0);
  const crown = new THREE.IcosahedronGeometry(0.22, 1); crown.scale(1, 1.5, 1); crown.translate(0, 0.72, 0);
  const geos = [[trunk, [0.82, 0.8, 0.74]], [crown, [0.42, 0.36, 0.33]]].map(([g, col]) => {
    const n = g.attributes.position.count; const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(col, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.deleteAttribute('uv');
    if (g.index) return g.toNonIndexed();
    return g;
  });
  return mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g)));
}

function instanced(base, cap) {
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  for (const k of Object.keys(base.attributes)) g.setAttribute(k, base.attributes[k]);
  const aTree = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); aTree.setUsage(THREE.DynamicDrawUsage);
  const aSeed = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1); aSeed.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aTree', aTree); g.setAttribute('aSeed', aSeed);
  g.instanceCount = 0;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return g;
}

/** Instanced tree placement, shared by the color pass and the shadow (depth) pass. */
function treeVertex(widthK) {
  return `
        float rotT = aSeed * 6.2832; mat2 RT = mat2(cos(rotT), -sin(rotT), sin(rotT), cos(rotT));
        float hT = aTree.w; float wT = hT * (${widthK.toFixed(3)} + aSeed * .08);
        vec3 p = position; p.xz = RT * p.xz;
        vec3 transformed = vec3(p.x * wT, p.y * hT, p.z * wT);
        float sway = sin(uTime * 1.2 + aSeed * 40.) + .35 * sin(uTime * 2.9 + aSeed * 17.);
        transformed.x += sway * uWind * .015 * p.y * p.y * hT;
        transformed.z += cos(uTime * 1.05 + aSeed * 23.) * uWind * .008 * p.y * p.y * hT;
        transformed += aTree.xyz;
        vTY = p.y; vSd = aSeed;`;
}

function meshMaterial(widthK, aspen) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: false, alphaHash: aspen, envMapIntensity: 0.35 });
  withAtmo(m, (sh) => {
    Object.assign(sh.uniforms, treeU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aTree; attribute float aSeed; uniform float uTime, uWind; varying vec3 vTN; varying float vTY; varying float vSd;')
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        float rot = aSeed * 6.2832; mat2 R = mat2(cos(rot), -sin(rot), sin(rot), cos(rot));
        objectNormal.xz = R * objectNormal.xz;`)
      .replace('#include <begin_vertex>', treeVertex(widthK))
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTN = normalize(objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTreeSnow, uLensT; varying vec3 vTN; varying float vTY; varying float vSd;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float up = smoothstep(.15, .75, vTN.y);
        float speck = .5 + .5 * sin(vWPos.x * 1.7 + sin(vWPos.y * 2.3) * 2.) * sin(vWPos.z * 1.9 + vWPos.y * 1.1);
        // needle clumps, darker undersides, a little hue variety per tree
        float clump = .5 + .5 * sin(vWPos.x * 4.1 + vWPos.y * 3.3) * sin(vWPos.z * 3.7 - vWPos.y * 2.9);
        diffuseColor.rgb *= (.72 + .5 * clump) * mix(.5, 1., smoothstep(-.3, .5, vTN.y)) * (.85 + .3 * vSd);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(.85, 1., 1.15), step(.5, fract(vSd * 7.)));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.86, .89, .95), uTreeSnow * up * (.55 + .45 * speck) * step(.18, vTY));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(.3, .59, .11)) * 1.4 + .05), uLensT * .85);`);
  });
  { const prev = m.onBeforeCompile; m.onBeforeCompile = (sh, r) => { prev(sh, r); lightPatch(sh); }; }
  m.customProgramCacheKey = () => `tree-mesh-${aspen ? 'a' : 'c'}`;
  return m;
}

function impostorMaterial(aspen) {
  return new THREE.ShaderMaterial({
    uniforms: { ...treeU, ...atmo, ...lightU },
    vertexShader: /* glsl */`
      attribute vec4 aTree; attribute float aSeed;
      uniform vec3 uCam; uniform float uTime, uWind;
      varying vec2 vUv; varying vec3 vWPos; varying float vSeed; varying vec3 vRight;
      void main(){
        vUv = uv; vSeed = aSeed;
        vec3 toCam = uCam - aTree.xyz; toCam.y = 0.;
        vec3 right = normalize(cross(vec3(0., 1., 0.), normalize(toCam + vec3(1e-4))));
        vRight = right;
        float h = aTree.w; float w = h * ${aspen ? '0.55' : '0.36'};
        vec3 wp = aTree.xyz + right * (uv.x - .5) * w + vec3(0., uv.y * h, 0.);
        wp.x += sin(uTime * 1.2 + aSeed * 40.) * uWind * .015 * uv.y * uv.y * h;
        vWPos = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.);
      }`,
    fragmentShader: /* glsl */`
      ${ATMO_GLSL}
      ${LIGHT_GLSL}
      uniform float uTreeSnow, uNightT, uLensT; uniform vec3 uSunDirT;
      varying vec2 vUv; varying vec3 vWPos; varying float vSeed; varying vec3 vRight;
      float h1(float n){ return fract(sin(n) * 43758.5453); }
      void main(){
        float x = vUv.x - .5; float y = vUv.y;
        ${aspen ? `
        float trunk = step(abs(x), .03) * step(y, .8);
        float crown = step(length(vec2(x * 1.6, (y - .7) * 1.1)), .32) * step(.5, h1(floor(vUv.x * 40.) + floor(vUv.y * 40.) * 57. + vSeed * 100.));
        if (trunk + crown < .5) discard;
        vec3 col = trunk > .5 ? vec3(.80, .78, .72) : vec3(.40, .35, .32);
        ` : `
        float tier = fract(y * 4.2 + vSeed);
        float wdt = (1. - y) * .48 * (.72 + .28 * (1. - tier));
        if (abs(x) > wdt || y < .06) { if (!(abs(x) < .03 && y < .12)) discard; }
        vec3 col = vec3(.04, .1, .06) * (.85 + .3 * h1(vSeed * 13.));
        float snowy = uTreeSnow * smoothstep(.55, .95, 1. - tier) * step(.12, y);
        col = mix(col, vec3(.86, .89, .95), snowy * .8);
        `}
        float lit = .65 + .5 * x * dot(vRight, normalize(vec3(uSunDirT.x, 0., uSunDirT.z))) * 2. ;
        lit *= mix(1., .25, uNightT) * clamp(uSunDirT.y * 2. + .35, .25, 1.15);
        { vec2 bl = bakedLight(vWPos); lit *= mix(.45, 1., bl.r) * mix(.7, 1.05, bl.g); }
        vec3 c = col * lit;
        c = mix(c, vec3(dot(c, vec3(.3, .59, .11)) * 1.4 + .05), uLensT * .85);
        gl_FragColor = vec4(applyAtmo(c, vWPos), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
  });
}

// ------------------------------------------------------------------ hero trees
// Close to the camera, trees switch to game-style models: alpha-tested needle
// sprays on drooping boughs around a dense core, real bark, snow loaded on the
// tops of boughs, and they cast shadows. Textures are painted procedurally.
let ATLAS = null;
function treeAtlas() {
  if (ATLAS) return ATLAS;
  const W = 1024; const H = 1024; const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  let sd = 7; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  // bough spray: top 3/4 of the atlas, stem from bottom (t=0, at the trunk) to top (tip)
  const top = 0; const bot = H * 0.75; const cx = W / 2;
  const needle = (x, y, ang, len, col) => { g.strokeStyle = col; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len); g.stroke(); };
  const greens = ['#16301f', '#1b3a25', '#21452b', '#284f31', '#2e5a37', '#1a3523', '#33613b'];
  g.lineCap = 'round';
  // stem
  g.strokeStyle = '#3b2a1c'; g.lineWidth = 6; g.beginPath(); g.moveTo(cx, bot); g.lineTo(cx, top + 30); g.stroke();
  for (let i = 0; i < 46; i++) {
    const t = i / 46; const y = bot - t * (bot - top - 40);
    const env = Math.pow(1 - t, 0.55) * Math.min(1, t * 6 + 0.25); // spray outline: full near the base, tapering to the tip
    for (const side of [-1, 1]) {
      const len = (W * 0.46) * env * (0.75 + rnd() * 0.3);
      const ang = -Math.PI / 2 + side * (0.95 + rnd() * 0.25);
      const ex = cx + Math.cos(ang) * len; const ey = y + Math.sin(ang) * len;
      g.strokeStyle = '#3a2b1e'; g.lineWidth = 2.6; g.beginPath(); g.moveTo(cx, y); g.lineTo(ex, ey); g.stroke();
      // needles along the twig, thicker toward the stem
      const n = Math.floor(len / 3.2);
      for (let k = 0; k < n; k++) {
        const f = k / n; const px = cx + (ex - cx) * f; const py = y + (ey - y) * f;
        g.lineWidth = 2.1 - f * 0.6;
        const L = 14 + rnd() * 10 - f * 5;
        needle(px, py, ang - 0.9 - rnd() * 0.5, L, greens[(rnd() * greens.length) | 0]);
        needle(px, py, ang + 0.9 + rnd() * 0.5, L, greens[(rnd() * greens.length) | 0]);
        if (rnd() < 0.5) needle(px, py, ang - 0.2 + rnd() * 0.4, L * 0.7, greens[(rnd() * greens.length) | 0]);
      }
      // a lighter tip of new growth
      g.lineWidth = 2; for (let k = 0; k < 10; k++) needle(ex, ey, ang + (rnd() - 0.5) * 1.6, 9 + rnd() * 6, '#4a7a45');
    }
  }
  // spruce bark (left half of the bottom strip) and aspen bark (right half)
  const by = H * 0.76; const bh = H - by;
  g.fillStyle = '#4a3a2e'; g.fillRect(0, by, W / 2, bh);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${30 + rnd() * 40},${22 + rnd() * 30},${16 + rnd() * 20},${0.5 + rnd() * 0.5})`; g.fillRect(rnd() * W / 2, by + rnd() * bh, 2 + rnd() * 10, 6 + rnd() * 30); }
  g.fillStyle = '#d9d6cc'; g.fillRect(W / 2, by, W / 2, bh);
  for (let i = 0; i < 220; i++) { g.fillStyle = `rgba(${150 + rnd() * 50},${150 + rnd() * 45},${140 + rnd() * 40},.6)`; g.fillRect(W / 2 + rnd() * W / 2, by + rnd() * bh, 6 + rnd() * 30, 1 + rnd() * 3); }
  for (let i = 0; i < 40; i++) { const x = W / 2 + rnd() * W / 2; const y = by + rnd() * bh; g.fillStyle = 'rgba(30,26,24,.85)'; g.beginPath(); g.ellipse(x, y, 4 + rnd() * 9, 2 + rnd() * 4, 0, 0, Math.PI * 2); g.fill(); }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  ATLAS = tex; return tex;
}

function heroConifer() {
  const K = 0.3; // the shader stretches x/z by height * 0.3; build in real proportions and divide that back out
  const P = []; const N = []; const UV = []; const C = []; const I = [];
  const push = (p, n, uv, c) => { P.push(p[0] / K, p[1], p[2] / K); N.push(...n); UV.push(...uv); C.push(...c); return P.length / 3 - 1; };
  let sd = 3; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  const radius = (y) => 0.13 * Math.pow(Math.max(0, 1 - y), 0.92) + 0.006;
  // trunk
  const TS = 7;
  for (let k = 0; k <= TS; k++) { const a = k / TS * Math.PI * 2; for (const y of [0, 0.97]) { const r = 0.013 * (1 - y * 0.85); push([Math.cos(a) * r, y, Math.sin(a) * r], [Math.cos(a), 0, Math.sin(a)], [k / TS * 0.5, 0.76 + y * 0.23], [1, 1, 1]); } }
  for (let k = 0; k < TS; k++) { const a = k * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  // dense inner core so the crown doesn't read as see-through
  const CS = 10; const c0 = P.length / 3; const rows = 6;
  for (let j = 0; j <= rows; j++) { const y = 0.1 + 0.88 * j / rows; const r = radius(y) * 0.32; for (let k = 0; k <= CS; k++) { const a = k / CS * Math.PI * 2; push([Math.cos(a) * r, y, Math.sin(a) * r], [Math.cos(a), 0.15, Math.sin(a)], [0.47 + (k / CS) * 0.06, 0.1 + 0.6 * j / rows], [0.4, 0.4, 0.4]); } }
  for (let j = 0; j < rows; j++) for (let k = 0; k < CS; k++) { const a = c0 + j * (CS + 1) + k; const b = a + CS + 1; I.push(a, b, a + 1, a + 1, b, b + 1); }
  // boughs: drooping alpha-tested needle sprays in whorls
  const T = 24;
  for (let i = 0; i < T; i++) {
    const y0 = 0.07 + 0.9 * Math.pow(i / (T - 1), 1.08);
    const R = radius(y0); const nb = Math.max(5, Math.round(6 + R / 0.13 * 5));
    const droop = 0.42 - 0.3 * (i / T);
    for (let b = 0; b < nb; b++) {
      const a = i * 2.39996 + b * (Math.PI * 2 / nb) + (rnd() - 0.5) * 0.5;
      const L = R * (0.85 + rnd() * 0.35); const dx = Math.cos(a); const dz = Math.sin(a);
      for (const tilt of [0, 1]) {
      const ax = -dz; const az = dx; const bank = tilt ? 0.85 * (rnd() < 0.5 ? -1 : 1) : (rnd() - 0.5) * 0.35;
      const S = 4; const base = P.length / 3;
      for (let k = 0; k <= S; k++) {
        const t = k / S; const h = t * L; const y = y0 - droop * L * Math.pow(t, 1.6) + 0.06 * L * Math.pow(t, 4);
        const w = L * (tilt ? 0.55 : 0.85) * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.95)));
        const cxp = dx * h; const czp = dz * h;
        // soft "volume" normal: outward from the crown axis, biased up, so needles light like a canopy not a card
        const nrm = (sx) => { const nx = dx * 0.7 + ax * sx * 0.3; const nz = dz * 0.7 + az * sx * 0.3; const ny = 0.55 + bank * sx; const l = Math.hypot(nx, ny, nz); return [nx / l, ny / l, nz / l]; };
        const shade = 0.75 + 0.25 * t;
        push([cxp + ax * w * 0.5, y + bank * w * 0.5, czp + az * w * 0.5], nrm(1), [1, t * 0.74], [shade, shade, shade]);
        push([cxp - ax * w * 0.5, y - bank * w * 0.5, czp - az * w * 0.5], nrm(-1), [0, t * 0.74], [shade, shade, shade]);
      }
      for (let k = 0; k < S; k++) { const q = base + k * 2; I.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.setIndex(I);
  return g;
}

function heroAspen() {
  const K = 0.5; const P = []; const N = []; const UV = []; const C = []; const I = [];
  let sd = 11; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  const limb = (a, b, r0, r1, seg = 5) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d); const u = d.map((v) => v / l);
    const t1 = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let x = [u[1] * t1[2] - u[2] * t1[1], u[2] * t1[0] - u[0] * t1[2], u[0] * t1[1] - u[1] * t1[0]]; const xl = Math.hypot(...x); x = x.map((v) => v / xl);
    const y = [u[1] * x[2] - u[2] * x[1], u[2] * x[0] - u[0] * x[2], u[0] * x[1] - u[1] * x[0]];
    const base = P.length / 3;
    for (let k = 0; k <= seg; k++) { const an = k / seg * Math.PI * 2; const n = x.map((v, i) => Math.cos(an) * v + Math.sin(an) * y[i]);
      for (const [pt, r, v] of [[a, r0, 0], [b, r1, 1]]) { P.push((pt[0] + n[0] * r) / K, pt[1] + n[1] * r, (pt[2] + n[2] * r) / K); N.push(...n); UV.push(0.5 + k / seg * 0.5, 0.76 + v * 0.23); C.push(1, 1, 1); } }
    for (let k = 0; k < seg; k++) { const q = base + k * 2; I.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  };
  limb([0, 0, 0], [0, 0.96, 0], 0.012, 0.003, 8);
  for (let i = 0; i < 9; i++) {
    const y = 0.42 + 0.5 * i / 9 + rnd() * 0.04; const a = i * 2.4 + rnd(); const L = 0.12 + rnd() * 0.12;
    const up = 0.6 + rnd() * 0.4; const e = [Math.cos(a) * L, y + L * up, Math.sin(a) * L];
    limb([0, y, 0], e, 0.004, 0.0015, 4);
    for (let k = 0; k < 3; k++) { const f = 0.4 + k * 0.25; const s = [e[0] * f, y + (e[1] - y) * f, e[2] * f]; const a2 = a + (rnd() - 0.5) * 2; const l2 = 0.04 + rnd() * 0.05;
      limb(s, [s[0] + Math.cos(a2) * l2, s[1] + l2 * 0.8, s[2] + Math.sin(a2) * l2], 0.0016, 0.0006, 3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.setIndex(I);
  return g;
}

function heroMaterial(widthK) {
  const m = new THREE.MeshStandardMaterial({ map: treeAtlas(), vertexColors: true, roughness: 0.85, alphaTest: 0.42, side: THREE.DoubleSide, envMapIntensity: 0.35 });
  m.alphaToCoverage = true;
  withAtmo(m, (sh) => {
    Object.assign(sh.uniforms, treeU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aTree; attribute float aSeed; uniform float uTime, uWind; varying vec3 vTN; varying float vTY; varying float vSd;')
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        float rotN = aSeed * 6.2832; objectNormal.xz = mat2(cos(rotN), -sin(rotN), sin(rotN), cos(rotN)) * objectNormal.xz;`)
      .replace('#include <begin_vertex>', treeVertex(widthK))
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTN = normalize(objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTreeSnow, uNightT, uLensT; uniform vec3 uSunDirT; varying vec3 vTN; varying float vTY; varying float vSd;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= .85 + .3 * vSd;
        // snow sits on the tops of boughs, in clumps, more on the lower, wider whorls
        float foliage = step(vMapUv.y, .75);
        vec3 q3 = vWPos * 1.7; vec3 qi = floor(q3); vec3 qf = fract(q3); qf = qf * qf * (3. - 2. * qf);
        #define H3(o) fract(sin(dot(qi + o, vec3(12.9898, 78.233, 37.719))) * 43758.5453)
        float clumpS = mix(mix(mix(H3(vec3(0,0,0)), H3(vec3(1,0,0)), qf.x), mix(H3(vec3(0,1,0)), H3(vec3(1,1,0)), qf.x), qf.y),
                           mix(mix(H3(vec3(0,0,1)), H3(vec3(1,0,1)), qf.x), mix(H3(vec3(0,1,1)), H3(vec3(1,1,1)), qf.x), qf.y), qf.z);
        float isBough = step(.7, vColor.r);
        float snowA = uTreeSnow * smoothstep(.3, .75, vTN.y) * smoothstep(.35, .7, clumpS + uTreeSnow * .35) * foliage * isBough * (gl_FrontFacing ? 1. : .5);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.9, .93, .98), snowA);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(.3, .59, .11)) * 1.4 + .05), uLensT * .85);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // light through the needles when the sun is behind the tree
        { vec3 V = normalize(uCam - vWPos); float back = pow(max(dot(-V, uSunDirT), 0.), 4.) * (1. - uNightT);
          totalEmissiveRadiance += diffuseColor.rgb * vec3(.6, .9, .5) * back * .6 * step(vMapUv.y, .75); }`);
  });
  { const prev = m.onBeforeCompile; m.onBeforeCompile = (sh, r) => { prev(sh, r); lightPatch(sh); }; }
  m.customProgramCacheKey = () => `tree-hero-${widthK}`;
  return m;
}
function heroDepth(widthK) {
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: treeAtlas(), alphaTest: 0.42, side: THREE.DoubleSide });
  d.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, treeU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aTree; attribute float aSeed; uniform float uTime, uWind; varying float vTY; varying float vSd;')
      .replace('#include <begin_vertex>', treeVertex(widthK));
  };
  d.customProgramCacheKey = () => `tree-hero-depth-${widthK}`;
  return d;
}

export class Trees {
  constructor(scene, tier) {
    this.tier = tier;
    this.cellSize = 250;
    this.cells = new Map();
    this.capNear = tier.treesNear; this.capMid = tier.treesMid;
    const quad = new THREE.PlaneGeometry(1, 1); quad.translate(0.5, 0.5, 0);
    // PlaneGeometry uv already 0..1; shift so x is centered in the shader via uv
    quad.translate(-0.5, 0, 0);
    this.capHero = tier.treesHero || 0;
    this.hero = this.capHero ? [[heroConifer(), 0.3], [heroAspen(), 0.5]].map(([g, k]) => {
      const mesh = new THREE.Mesh(instanced(g, this.capHero), heroMaterial(k));
      mesh.customDepthMaterial = heroDepth(k);
      mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.castShadow = true;
      scene.add(mesh); return mesh;
    }) : [];
    this.near = [coniferGeometry(), aspenGeometry()].map((g, t) => {
      const ig = instanced(g, this.capNear);
      const mesh = new THREE.Mesh(ig, meshMaterial(t === CONIFER ? 0.3 : 0.5, t === ASPEN));
      mesh.frustumCulled = false; mesh.receiveShadow = true;
      scene.add(mesh); return mesh;
    });
    this.mid = [false, true].map((aspen) => {
      const ig = instanced(quad, this.capMid);
      const mesh = new THREE.Mesh(ig, impostorMaterial(aspen));
      mesh.frustumCulled = false;
      scene.add(mesh); return mesh;
    });
    this.last = new THREE.Vector3(1e9, 0, 0);
    this.lastT = 0;
    this.count = 0;
    this.source = 'none';
    this.frustum = new THREE.Frustum(); this.m4 = new THREE.Matrix4(); this.box = new THREE.Box3();
  }

  /** trees: Float32Array of [x, y, z, h, type] in local metres. */
  setTrees(arr, source) {
    this.cells.clear();
    this.count = arr.length / 5;
    this.source = source;
    const cs = this.cellSize;
    for (let i = 0; i < arr.length; i += 5) {
      const key = `${Math.floor(arr[i] / cs)},${Math.floor(arr[i + 2] / cs)}`;
      let c = this.cells.get(key);
      if (!c) { c = { list: [], minY: 1e9, maxY: -1e9, cx: (Math.floor(arr[i] / cs) + 0.5) * cs, cz: (Math.floor(arr[i + 2] / cs) + 0.5) * cs }; this.cells.set(key, c); }
      c.list.push(arr[i], arr[i + 1], arr[i + 2], arr[i + 3], arr[i + 4]);
      c.minY = Math.min(c.minY, arr[i + 1]); c.maxY = Math.max(c.maxY, arr[i + 1] + arr[i + 3]);
    }
    for (const c of this.cells.values()) c.list = Float32Array.from(c.list);
    this.last.set(1e9, 0, 0);
  }

  update(camera, now, force = false) {
    const p = camera.position;
    const moveK = this.capHero ? 14 : 40;
    if (!force && (now - this.lastT < 200 || p.distanceTo(this.last) < moveK)) return;
    this.lastT = now; this.last.copy(p);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const Rn = this.tier.treeNearR; const Rm = this.tier.treeMidR;
    const cs = this.cellSize;
    const Rh = this.capHero ? (this.tier.treeHeroR || 0) : 0;
    const bufs = [...this.near, ...this.mid, ...this.hero].map((m) => ({ m, t: m.geometry.attributes.aTree.array, s: m.geometry.attributes.aSeed.array, n: 0,
      cap: this.hero.includes(m) ? this.capHero : (m === this.near[0] || m === this.near[1]) ? this.capNear : this.capMid }));
    // estimate how many trees fall in mid range to pick a thinning ratio that fits the cap
    let midEst = 0; const visible = [];
    for (const c of this.cells.values()) {
      const dx = c.cx - p.x; const dz = c.cz - p.z; const d = Math.hypot(dx, dz);
      if (d > Rm + cs) continue;
      this.box.min.set(c.cx - cs / 2, c.minY, c.cz - cs / 2); this.box.max.set(c.cx + cs / 2, c.maxY, c.cz + cs / 2);
      if (!this.frustum.intersectsBox(this.box)) continue;
      visible.push([c, d]);
      if (d > Rn - cs) midEst += c.list.length / 5;
    }
    const keepMid = Math.min(1, this.capMid / Math.max(1, midEst * 1.1));
    for (const [c, d] of visible) {
      const L = c.list;
      for (let i = 0; i < L.length; i += 5) {
        const dx = L[i] - p.x; const dz = L[i + 2] - p.z; const dd = Math.hypot(dx, dz);
        const type = L[i + 4] | 0;
        const seed = (L[i] * 0.137 + L[i + 2] * 0.291) % 1; const sd = seed < 0 ? seed + 1 : seed;
        let b;
        if (dd < Rh && bufs[4 + type].n < bufs[4 + type].cap) b = bufs[4 + type];
        else if (dd < Rn) b = bufs[type];
        else if (dd < Rm) { if (sd > keepMid * Math.min(1, 1.35 - dd / Rm)) continue; b = bufs[2 + type]; }
        else continue;
        if (b.n >= b.cap) continue;
        b.t[b.n * 4] = L[i]; b.t[b.n * 4 + 1] = L[i + 1] - 0.4; b.t[b.n * 4 + 2] = L[i + 2]; b.t[b.n * 4 + 3] = L[i + 3];
        b.s[b.n] = sd; b.n++;
      }
    }
    for (const b of bufs) {
      b.m.geometry.instanceCount = b.n;
      const at = b.m.geometry.attributes.aTree; const as = b.m.geometry.attributes.aSeed;
      at.clearUpdateRanges(); at.addUpdateRange(0, b.n * 4); at.needsUpdate = true;
      as.clearUpdateRanges(); as.addUpdateRange(0, b.n); as.needsUpdate = true;
    }
    this.stats = bufs.map((b) => b.n);
  }
}

/**
 * Approximate trees from the aerial photo: dark, green-leaning pixels are conifers,
 * bright leafy green (summer imagery) are aspens. Heights are estimated and shrink
 * toward tree line. Used only until baked canopy-height data is available.
 */
export function treesFromImagery({ img, frame, groundY, runMask, maxCount, stepPx = 2 }) {
  const ctx = img.canvas.getContext('2d');
  const W = img.canvas.width; const H = img.canvas.height;
  const px = ctx.getImageData(0, 0, W, H).data;
  const out = [];
  let seed = 1337;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let j = 0; j < H; j += stepPx) for (let i = 0; i < W; i += stepPx) {
    const ii = Math.min(W - 1, i + ((rnd() * stepPx) | 0)); const jj = Math.min(H - 1, j + ((rnd() * stepPx) | 0));
    const k = (jj * W + ii) * 4; const r = px[k]; const g = px[k + 1]; const b = px[k + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let type = -1;
    if (lum < 78 && g >= r * 0.95 && g >= b * 0.88) type = CONIFER;
    else if (lum >= 78 && lum < 160 && g > r * 1.1 && g > b * 1.2) type = ASPEN;
    if (type < 0) continue;
    const u = img.uMin + (img.uMax - img.uMin) * (ii + 0.5) / W; const v = img.vMin + (img.vMax - img.vMin) * (jj + 0.5) / H;
    const x = frame.x(u); const z = frame.z(v);
    if (runMask.sample(x, z) > 0.2) continue;
    const y = groundY(x, z);
    if (y > 3580) continue; // above Colorado tree line
    const line = Math.min(1, Math.max(0.25, (3620 - y) / 320));
    const h = (type === CONIFER ? 11 + rnd() * 11 : 8 + rnd() * 7) * line;
    out.push(x + (rnd() - 0.5) * 3, y, z + (rnd() - 0.5) * 3, h, type);
  }
  let arr = Float32Array.from(out);
  const n = arr.length / 5;
  if (n > maxCount) { // thin evenly
    const keep = maxCount / n; const t = [];
    for (let i = 0; i < arr.length; i += 5) if (((i / 5) * 0.618034) % 1 < keep) t.push(arr[i], arr[i + 1], arr[i + 2], arr[i + 3], arr[i + 4]);
    arr = Float32Array.from(t);
  }
  return arr;
}
