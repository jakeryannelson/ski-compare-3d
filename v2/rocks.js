// Rugged ground: boulders and talus where the measured terrain is steep or above tree
// line, kept off the runs, with snow sitting on their tops. Placement follows real
// slope and elevation; the individual rocks are an approximation (no public dataset
// maps single boulders), so the UI calls them approximate.
import { THREE } from './vendor.js';
import { lightPatch } from './lightbake.js?v=1797218480';
import { withAtmo } from './atmo.js?v=1797218480';

export const rockU = { uRockSnow: { value: 0.7 }, uBury: { value: 0 } };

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
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRN; uniform float uBury;')
      .replace('#include <project_vertex>', 'vec4 mvPosition = modelMatrix * instanceMatrix * vec4(transformed, 1.); mvPosition.y -= uBury; mvPosition = viewMatrix * mvPosition; gl_Position = projectionMatrix * mvPosition;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);');
    sh.vertexShader = sh.vertexShader.replace('vWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;\n#endif', 'vWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;\n#endif\nvWPos.y -= uBury;');
    Object.assign(sh.uniforms, { uRA: { value: terr.rockTex.a }, uRN: { value: terr.rockTex.n } });
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRockSnow; uniform sampler2D uRA, uRN; varying vec3 vRN;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 tw = pow(abs(vRN), vec3(4.)); tw /= tw.x + tw.y + tw.z; vec3 q = vWPos / 3.5;
        vec3 rt = texture2D(uRA, q.zy).rgb * tw.x + texture2D(uRA, q.xz).rgb * tw.y + texture2D(uRA, q.xy).rgb * tw.z;
        diffuseColor.rgb = rt * 1.05;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.9, .93, .98), uRockSnow * smoothstep(.45, .8, vRN.y));`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 tw = pow(abs(vRN), vec3(4.)); tw /= tw.x + tw.y + tw.z; vec3 q = vWPos / 3.5;
          vec3 ax = texture2D(uRN, q.zy).xyz * 2. - 1.; vec3 ay = texture2D(uRN, q.xz).xyz * 2. - 1.; vec3 az = texture2D(uRN, q.xy).xyz * 2. - 1.;
          vec3 wn = normalize(vRN + (vec3(0., ax.y, ax.x) * tw.x + vec3(ay.x, 0., ay.y) * tw.y + vec3(az.x, az.y, 0.) * tw.z) * .9);
          normal = normalize((viewMatrix * vec4(wn, 0.)).xyz); }`);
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
