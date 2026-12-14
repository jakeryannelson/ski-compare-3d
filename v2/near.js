// Eye-level ground: a fine grid that follows the camera when it is close to the
// snow. Heights are the real terrain model, smoothed (bicubic), plus snow relief
// that is shaped by what the run mask says is there: wind drifts off-piste, flat
// groomed corduroy on greens and blues, real 3D moguls on blacks. The relief is a
// visual approximation; every elevation, pitch and length number still comes from
// the terrain model itself. The patch blends into the main terrain at its edge.
import { THREE } from './vendor.js';

const hash = (x, y) => { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function vnoise(x, y) {
  const xi = Math.floor(x); const yi = Math.floor(y); const xf = x - xi; const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf); const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi); const b = hash(xi + 1, yi); const c = hash(xi, yi + 1); const d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x, y) => vnoise(x, y) * 0.5 + vnoise(x * 2.03 + 17, y * 2.03 + 3) * 0.25 + vnoise(x * 4.1 + 5, y * 4.1 + 11) * 0.125;

export class NearGround {
  constructor({ terr, runMask, tier, scene, localToMerc, fetch3dep }) {
    this.terr = terr; this.runMask = runMask; this.localToMerc = localToMerc; this.fetch3dep = fetch3dep;
    this.tiles = new Map(); this.TILE = 512; // 1 m measured terrain, in 512 m tiles, fetched as the camera gets close
    this.N = tier.nearN; this.step = tier.nearStep; this.R = (this.N * this.step) / 2;
    this.enabled = this.N > 0;
    if (!this.enabled) return;
    const N = this.N; const n = (N + 1) * (N + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    const idx = new Uint32Array(N * N * 6);
    for (let j = 0, t = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i; const b = a + 1; const c = a + N + 1; const d = c + 1;
      idx[t++] = a; idx[t++] = c; idx[t++] = b; idx[t++] = c; idx[t++] = d; idx[t++] = b;
    }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const mat = terr.makeMat('near');
    mat.polygonOffset = true; mat.polygonOffsetFactor = -1; mat.polygonOffsetUnits = -2;
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.receiveShadow = true; this.mesh.frustumCulled = false; this.mesh.visible = false;
    scene.add(this.mesh);
    this.center = new THREE.Vector2(1e9, 1e9);
    this.tmp = [0, 0, 0];
  }

  /** Snow relief in metres at a point (approximate, visual only). */
  relief(x, z) {
    const m = this.runMask.at(x, z, this.tmp);
    const run = m[0]; const diff = m[1]; const ang = m[2];
    // off-piste: wind drifts, sastrugi and soft pillows
    const drift = (fbm(x * 0.045, z * 0.045) - 0.3) * 1.2 + (vnoise(x * 0.32, z * 0.32) - 0.5) * 0.18;
    const sas = Math.max(0, Math.sin((x * 0.8 + z * 0.6) * 0.9 + fbm(x * 0.1, z * 0.1) * 6)) * 0.07;
    const off = (drift + sas) * (this.lidarHere ? 0.55 : 1);
    if (run < 0.05) return off;
    let on;
    if (diff >= 3) {
      // moguls: staggered bumps in the fall line, about 4-6 m apart
      const dx = Math.cos(ang); const dz = Math.sin(ang);
      const u = x * dx + z * dz; const v = -x * dz + z * dx;
      const b = Math.sin(u * 1.15 + 1.4 * Math.sin(v * 0.55)) * Math.sin(v * 1.05 + 0.9 * Math.sin(u * 0.45));
      on = Math.max(-0.25, b) * 0.75 + (vnoise(x * 0.5, z * 0.5) - 0.5) * 0.12;
    } else {
      // groomed: nearly flat, a cat-track crown and faint long waves
      on = (vnoise(x * 0.06, z * 0.06) - 0.5) * 0.12;
    }
    const k = Math.min(1, Math.max(0, (run - 0.15) / 0.6));
    return off + (on - off) * k;
  }

  update(camera) {
    if (!this.enabled) return;
    const t = this.terr;
    const above = camera.position.y - t.groundY(camera.position.x, camera.position.z);
    const on = above < 450;
    this.mesh.visible = on; t.uniforms.uNearOn.value = on ? 1 : 0;
    if (!on) return;
    // center the patch a little ahead of the camera, snapped so the grid never swims
    const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); fwd.y = 0; if (fwd.lengthSq() > 1e-6) fwd.normalize();
    const snap = this.step * 8;
    const cx = Math.round((camera.position.x + fwd.x * this.R * 0.35) / snap) * snap;
    const cz = Math.round((camera.position.z + fwd.z * this.R * 0.35) / snap) * snap;
    if (Math.hypot(cx - this.center.x, cz - this.center.y) < snap * 2.5) return;
    this.requestTiles(cx, cz);
    this.rebuild(cx, cz);
  }

  rebuild(cx, cz) {
    const t0 = performance.now();
    const N = this.N; const s = this.step; const R = this.R;
    const pos = this.mesh.geometry.attributes.position.array; const uv = this.mesh.geometry.attributes.uv.array;
    const t = this.terr;
    for (let j = 0, k = 0; j <= N; j++) for (let i = 0; i <= N; i++, k++) {
      const x = cx - R + i * s; const z = cz - R + j * s;
      const r = Math.hypot(x - cx, z - cz) / R;
      const e = Math.min(1, Math.max(0, (r - 0.72) / 0.2)); const fade = e * e * (3 - 2 * e);
      const fine = this.baseY(x, z) + this.relief(x, z);
      const y = fine + (t.groundY(x, z) - fine) * fade;
      pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
      const [u, v] = t.outerUv(x, z); uv[k * 2] = u; uv[k * 2 + 1] = v;
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.uv.needsUpdate = true;
    g.computeVertexNormals();
    this.center.set(cx, cz);
    t.uniforms.uNearC.value.set(cx, cz); t.uniforms.uNearR.value = R;
    this.ms = performance.now() - t0;
  }

  /** Height of the visible snow surface (for cameras and skiers standing on it). */
  heightAt(x, z) {
    if (!this.enabled || !this.mesh.visible) return this.terr.groundY(x, z);
    const r = Math.hypot(x - this.center.x, z - this.center.y) / this.R;
    if (r > 0.95) return this.terr.groundY(x, z);
    const e = Math.min(1, Math.max(0, (r - 0.72) / 0.2)); const fade = e * e * (3 - 2 * e);
    const fine = this.baseY(x, z) + this.relief(x, z);
    return fine + (this.terr.groundY(x, z) - fine) * fade;
  }

  /** 1 m lidar where loaded, otherwise the smooth resort-scale terrain. */
  baseY(x, z) {
    const T = this.TILE; const i = Math.floor(x / T); const j = Math.floor(z / T);
    const tile = this.tiles.get(`${i},${j}`);
    if (!tile || !tile.data) return this.terr.smoothY(x, z);
    const fx = Math.min(T - 1.001, Math.max(0, x - i * T - 0.5)); const fz = Math.min(T - 1.001, Math.max(0, z - j * T - 0.5));
    const a = fx | 0; const c = fz | 0; const u = fx - a; const v = fz - c; const D = tile.data; const k = c * T + a;
    return (D[k] * (1 - u) + D[k + 1] * u) * (1 - v) + (D[k + T] * (1 - u) + D[k + T + 1] * u) * v;
  }

  requestTiles(cx, cz) {
    if (!this.fetch3dep) return;
    const T = this.TILE; const R = this.R;
    for (let j = Math.floor((cz - R) / T); j <= Math.floor((cz + R) / T); j++) for (let i = Math.floor((cx - R) / T); i <= Math.floor((cx + R) / T); i++) {
      const key = `${i},${j}`; if (this.tiles.has(key)) continue;
      const tile = { data: null }; this.tiles.set(key, tile);
      const [mx0, my1] = this.localToMerc(i * T, j * T); const [mx1, my0] = this.localToMerc((i + 1) * T, (j + 1) * T);
      this.fetch3dep(mx0, my0, mx1, my1, T, T, { timeoutMs: 60000 }).then((d) => {
        if (!d) return;
        // keep the lidar tile consistent with the resort mesh: remove any constant offset between the two models
        let off = 0; let n = 0; for (let y = 16; y < T; y += 64) for (let x = 16; x < T; x += 64) { off += d[y * T + x] - this.terr.groundY(i * T + x + 0.5, j * T + y + 0.5); n++; }
        off /= n; if (Math.abs(off) > 0.05) for (let q = 0; q < d.length; q++) d[q] -= off;
        tile.data = d; this.center.set(1e9, 1e9); // force a rebuild with the new detail
      });
    }
  }
}
