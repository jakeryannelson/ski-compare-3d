// Trees: instanced 3D conifers and aspens near the camera, camera-facing
// impostors further out, culled per cell. Fed either by the baked canopy-height
// data (real positions and heights) or, until that exists, by an approximation
// from the aerial photo, which the UI labels as approximate.
import { THREE, mergeGeometries } from './vendor.js';
import { ATMO_GLSL, atmo, withAtmo } from './atmo.js?v=1797207353';

export const treeU = { uTime: { value: 0 }, uWind: { value: 0.3 }, uTreeSnow: { value: 0.5 }, uSunDirT: { value: new THREE.Vector3(0, 1, 0) }, uNightT: { value: 0 } };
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

function meshMaterial(widthK, aspen) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: false, alphaHash: aspen });
  withAtmo(m, (sh) => {
    Object.assign(sh.uniforms, treeU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aTree; attribute float aSeed; uniform float uTime, uWind; varying vec3 vTN; varying float vTY; varying float vSd;')
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        float rot = aSeed * 6.2832; mat2 R = mat2(cos(rot), -sin(rot), sin(rot), cos(rot));
        objectNormal.xz = R * objectNormal.xz;`)
      .replace('#include <begin_vertex>', `
        float hT = aTree.w; float wT = hT * (${widthK.toFixed(3)} + aSeed * .08);
        vec3 p = position; p.xz = R * p.xz;
        vec3 transformed = vec3(p.x * wT, p.y * hT, p.z * wT);
        transformed.x += sin(uTime * 1.2 + aSeed * 40.) * uWind * .015 * p.y * p.y * hT;
        transformed += aTree.xyz;
        vTY = p.y; vSd = aSeed;`)
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTN = normalize(objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTreeSnow; varying vec3 vTN; varying float vTY; varying float vSd;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float up = smoothstep(.15, .75, vTN.y);
        float speck = fract(sin(dot(floor(vWPos.xz * 2.) + floor(vWPos.y * 2.), vec2(12.9898, 78.233))) * 43758.5453);
        // needle clumps, darker undersides, a little hue variety per tree
        float clump = fract(sin(dot(floor(vWPos * 5.), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        diffuseColor.rgb *= (.72 + .5 * clump) * mix(.5, 1., smoothstep(-.3, .5, vTN.y)) * (.85 + .3 * vSd);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(.85, 1., 1.15), step(.5, fract(vSd * 7.)));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.86, .89, .95), uTreeSnow * up * (.55 + .45 * speck) * step(.18, vTY));`);
  });
  m.customProgramCacheKey = () => `tree-mesh-${aspen ? 'a' : 'c'}`;
  return m;
}

function impostorMaterial(aspen) {
  return new THREE.ShaderMaterial({
    uniforms: { ...treeU, ...atmo },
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
      uniform float uTreeSnow, uNightT; uniform vec3 uSunDirT;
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
        vec3 c = col * lit;
        gl_FragColor = vec4(applyAtmo(c, vWPos), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
  });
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
    if (!force && (now - this.lastT < 250 || p.distanceTo(this.last) < 40)) return;
    this.lastT = now; this.last.copy(p);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const Rn = this.tier.treeNearR; const Rm = this.tier.treeMidR;
    const cs = this.cellSize;
    const bufs = [...this.near, ...this.mid].map((m) => ({ m, t: m.geometry.attributes.aTree.array, s: m.geometry.attributes.aSeed.array, n: 0, cap: m === this.near[0] || m === this.near[1] ? this.capNear : this.capMid }));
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
        if (dd < Rn) b = bufs[type];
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
