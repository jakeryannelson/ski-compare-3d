// Mountain-scale light from the measured heightfield, baked into one texture:
//   R = sun visibility (peaks cast soft shadows across valleys at low sun)
//   G = sky visibility (gullies and couloirs darker, ridges open)
// The local shadow map still handles trees, lodges and boulders near the camera.
import { THREE } from './vendor.js';

export const lightU = { uLightTex: { value: null }, uLightBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uLightOn: { value: 0 } };

export const LIGHT_GLSL = /* glsl */`
  uniform sampler2D uLightTex; uniform vec4 uLightBox; uniform float uLightOn;
  vec2 bakedLight(vec3 wp){
    vec2 uv = vec2((wp.x - uLightBox.x) / (uLightBox.z - uLightBox.x), (wp.z - uLightBox.y) / (uLightBox.w - uLightBox.y));
    if (uLightOn < .5 || uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) return vec2(1.);
    return texture2D(uLightTex, uv).rg;
  }`;
/** Patch a MeshStandardMaterial so baked sun visibility scales direct light and sky visibility scales ambient. */
export function lightPatch(sh, posVar = 'vWPos') {
  Object.assign(sh.uniforms, lightU);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${LIGHT_GLSL}`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      { vec2 bl = bakedLight(${posVar}); float sunV = mix(.06, 1., bl.r); float skyV = mix(.42, 1.08, bl.g);
        reflectedLight.directDiffuse *= sunV; reflectedLight.directSpecular *= sunV;
        reflectedLight.indirectDiffuse *= skyV; reflectedLight.indirectSpecular *= skyV; }`);
}

export class LightBake {
  constructor(terr, box, res) {
    this.terr = terr; this.box = box; // [x0, z0, x1, z1]
    const w = res; const h = Math.round(res * (box[3] - box[1]) / (box[2] - box[0]));
    this.W = w; this.H = h; this.dx = (box[2] - box[0]) / w; this.dz = (box[3] - box[1]) / h;
    this.Hgt = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.Hgt[j * w + i] = terr.groundY(box[0] + (i + 0.5) * this.dx, box[1] + (j + 0.5) * this.dz);
    this.data = new Uint8Array(w * h * 4);
    this.tex = new THREE.DataTexture(this.data, w, h, THREE.RGBAFormat);
    this.tex.flipY = false; this.tex.magFilter = THREE.LinearFilter; this.tex.minFilter = THREE.LinearFilter; this.tex.needsUpdate = true;
    lightU.uLightTex.value = this.tex; lightU.uLightBox.value.set(box[0], box[1], box[2], box[3]);
    this.lastDir = new THREE.Vector3(0, -1, 0);
    this.sky();
  }
  h(i, j) { i = i < 0 ? 0 : i >= this.W ? this.W - 1 : i | 0; j = j < 0 ? 0 : j >= this.H ? this.H - 1 : j | 0; return this.Hgt[j * this.W + i]; }

  /** Sky visibility: average openness over 12 directions, horizon search out to ~2 km. */
  sky() {
    const { W, H, dx } = this; const dirs = 12; const t0 = performance.now();
    const cs = []; for (let k = 0; k < dirs; k++) cs.push([Math.cos(k / dirs * Math.PI * 2), Math.sin(k / dirs * Math.PI * 2)]);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const h0 = this.Hgt[j * W + i]; let occ = 0;
      for (const [c, s] of cs) {
        let maxS = 0; let t = 1.5;
        while (t * dx < 2200) { const hh = this.h(i + c * t, j + s * t * dx / this.dz); const sl = (hh - h0) / (t * dx); if (sl > maxS) maxS = sl; t *= 1.45; }
        occ += maxS / Math.sqrt(1 + maxS * maxS);
      }
      this.data[(j * W + i) * 4 + 1] = Math.round(255 * Math.max(0, 1 - occ / dirs * 1.25));
    }
    this.skyMs = performance.now() - t0;
  }

  /** Sun visibility with a soft penumbra; reruns only when the sun has moved. */
  sun(dir) {
    if (dir.y <= 0.005) { for (let k = 0; k < this.W * this.H; k++) this.data[k * 4] = 0; this.tex.needsUpdate = true; lightU.uLightOn.value = 1; return; }
    if (this.lastDir.angleTo(dir) < 0.006) return;
    this.lastDir.copy(dir);
    const { W, H, dx, dz } = this; const t0 = performance.now();
    const hl = Math.hypot(dir.x, dir.z) || 1e-6; const sx = dir.x / hl; const sz = dir.z / hl; const tanA = dir.y / hl;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const h0 = this.Hgt[j * W + i] + 1.5; let vis = 1; let t = 1.2;
      while (true) {
        const d = t * dx; if (d > 9000) break;
        const ii = i + sx * t; const jj = j + sz * d / dz;
        if (ii < 0 || jj < 0 || ii >= W || jj >= H) break;
        const ray = h0 + d * tanA; const hh = this.h(ii, jj);
        const k = (ray - hh) / (d * 0.06 + 6); // penumbra widens with distance
        if (k < vis) { vis = k; if (vis <= 0) { vis = 0; break; } }
        t *= 1.12;
      }
      this.data[(j * W + i) * 4] = Math.round(255 * Math.min(1, Math.max(0, vis)));
    }
    this.tex.needsUpdate = true; lightU.uLightOn.value = 1;
    this.sunMs = performance.now() - t0;
  }
}
