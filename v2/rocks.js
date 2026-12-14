// Rugged ground: boulders and talus where the measured terrain is steep or above tree
// line, kept off the runs, with snow sitting on their tops. Placement follows real
// slope and elevation; the individual rocks are an approximation (no public dataset
// maps single boulders), so the UI calls them approximate.
import { THREE } from './vendor.js';
import { lightPatch } from './lightbake.js?v=1797214164';
import { withAtmo } from './atmo.js?v=1797214164';

export const rockU = { uRockSnow: { value: 0.7 } };

function rockGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i); const y = p.getY(i); const z = p.getZ(i);
    // faceted, blocky granite: flatten the bottom, squash, and chip the surface
    const n = 1 + 0.22 * Math.sin(x * 4.1 + y * 2.7) * Math.cos(z * 3.3 - x * 1.9) + 0.12 * Math.sin(y * 9.2 + z * 7.1);
    p.setXYZ(i, x * n * 1.15, Math.max(-0.35, y) * n * 0.72, z * n);
  }
  g.computeVertexNormals();
  return g;
}

export function buildRocks({ scene, terr, inner, frame, runMask, tier, shadows }) {
  const cap = tier.rocks || 0;
  if (!cap) return { count: 0 };
  const x0 = frame.x(inner.uMin); const x1 = frame.x(inner.uMax); const z0 = frame.z(inner.vMin); const z1 = frame.z(inner.vMax);
  const step = tier.rockStep || 14;
  let seed = 9; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out = [];
  for (let z = z0; z < z1; z += step) for (let x = x0; x < x1; x += step) {
    const y = terr.groundY(x, z);
    const dx = terr.groundY(x + 4, z) - terr.groundY(x - 4, z); const dz = terr.groundY(x, z + 4) - terr.groundY(x, z - 4);
    const slope = Math.atan(Math.hypot(dx, dz) / 8) * 180 / Math.PI;
    const alpine = Math.min(1, Math.max(0, (y - 3480) / 150));
    let p = Math.min(1, Math.max(0, (slope - 26) / 14)) * 0.9 + alpine * 0.3;
    if (p <= 0.02) continue;
    if (runMask.sample(x, z) > 0.15) p *= 0.08; // keep the runs clean
    const n = rnd() < p ? 1 + Math.floor(rnd() * 4 * p) : 0;
    for (let k = 0; k < n; k++) {
      const px = x + (rnd() - 0.5) * step; const pz = z + (rnd() - 0.5) * step;
      const s = 0.7 + Math.pow(rnd(), 1.7) * (2.6 + 3.2 * Math.min(1, Math.max(0, (slope - 25) / 20)) + 1.5 * alpine);
      out.push(px, terr.groundY(px, pz) - s * 0.3, pz, s, rnd());
    }
  }
  const N = Math.min(cap, out.length / 5);
  const keep = N / Math.max(1, out.length / 5);
  const mesh = new THREE.InstancedMesh(rockGeometry(), withAtmo(new THREE.MeshStandardMaterial({ color: 0x8a847b, roughness: 0.92 }), (sh) => {
    Object.assign(sh.uniforms, rockU);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRN;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRockSnow; varying vec3 vRN;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float lich = fract(sin(dot(floor(vWPos * 1.7), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        diffuseColor.rgb *= .7 + .45 * lich;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.9, .93, .98), uRockSnow * smoothstep(.45, .8, vRN.y));`);
    lightPatch(sh);
  }), Math.max(1, N));
  const m4 = new THREE.Matrix4(); const q = new THREE.Quaternion(); const e = new THREE.Euler(); const sc = new THREE.Vector3(); const p3 = new THREE.Vector3();
  let k = 0;
  for (let i = 0; i < out.length && k < N; i += 5) {
    if (((i / 5) * 0.6180339) % 1 > keep) continue;
    const r = out[i + 4]; e.set((r - 0.5) * 0.5, r * 6.28, (r * 7 % 1 - 0.5) * 0.5); q.setFromEuler(e);
    const s = out[i + 3]; sc.set(s * (0.8 + r * 0.6), s * (0.6 + (r * 3 % 1) * 0.5), s * (0.8 + (r * 5 % 1) * 0.6)); p3.set(out[i], out[i + 1], out[i + 2]);
    m4.compose(p3, q, sc); mesh.setMatrixAt(k++, m4);
  }
  mesh.count = k; mesh.castShadow = shadows; mesh.receiveShadow = shadows;
  scene.add(mesh);
  return { mesh, count: k };
}
