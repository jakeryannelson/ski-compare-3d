// Ski area boundary from OpenStreetMap (landuse=winter_sports): an orange and black
// rope line draped on the terrain that stays readable from far away, real-looking
// poles with rope when you're close, and "Ski area boundary" tags along it.
import { THREE } from './vendor.js';
import { withAtmo } from './atmo.js?v=1797215936';

export function buildBoundary({ scene, data, frame, groundY, labels, shadows }) {
  const rings = (data.boundaryRings || []).filter((r) => r.length > 3);
  const group = new THREE.Group(); scene.add(group);
  if (!rings.length) return { update() {}, group, length: 0 };
  // densify each ring to ~6 m steps on the terrain
  const lines = rings.map((r) => {
    const pts = r.map(([lo, la]) => frame.fromLonLat(lo, la)); const out = [];
    for (let i = 0; i < pts.length - 1; i++) { const [ax, az] = pts[i]; const [bx, bz] = pts[i + 1]; const L = Math.hypot(bx - ax, bz - az); const k = Math.max(1, Math.ceil(L / 6));
      for (let s = 0; s < k; s++) { const x = ax + (bx - ax) * s / k; const z = az + (bz - az) * s / k; out.push([x, groundY(x, z) + 0.9, z]); } }
    out.push(out[0]); return out;
  });
  // ribbon: centerline vertices doubled, widened in the vertex shader so it keeps a
  // minimum on-screen width at any distance
  const P = []; const D = []; const S = []; const T = []; const I = [];
  let total = 0;
  for (const ln of lines) {
    let d = 0; const base = P.length / 3;
    for (let i = 0; i < ln.length; i++) {
      const a = ln[Math.max(0, i - 1)]; const b = ln[Math.min(ln.length - 1, i + 1)];
      const tx = b[0] - a[0]; const tz = b[2] - a[2]; const tl = Math.hypot(tx, tz) || 1;
      if (i) d += Math.hypot(ln[i][0] - ln[i - 1][0], ln[i][2] - ln[i - 1][2]);
      for (const side of [-1, 1]) { P.push(...ln[i]); D.push(d); S.push(side); T.push(tx / tl, tz / tl); }
      if (i) { const q = base + (i - 1) * 2; I.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
    }
    total += d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aD', new THREE.Float32BufferAttribute(D, 1));
  g.setAttribute('aS', new THREE.Float32BufferAttribute(S, 1)); g.setAttribute('aT', new THREE.Float32BufferAttribute(T, 2)); g.setIndex(I);
  const U = { uCam: { value: new THREE.Vector3() }, uPx: { value: 0.0016 }, uNear: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false,
    vertexShader: `attribute float aD, aS; attribute vec2 aT; uniform vec3 uCam; uniform float uPx; varying float vD; varying float vS; varying float vFar;
      void main(){ vec3 p = position; float dist = distance(p, uCam); float w = max(1.2, dist * uPx);
        p.xz += vec2(-aT.y, aT.x) * aS * w; p.y += w * .25; vD = aD / max(1., w * 3.); vS = aS; vFar = smoothstep(300., 900., dist);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
    fragmentShader: `varying float vD; varying float vS; varying float vFar; uniform float uNear;
      void main(){ float dash = step(.5, fract(vD * .5)); vec3 c = mix(vec3(.08, .07, .07), vec3(1., .42, .08), dash);
        float edge = 1. - smoothstep(.75, 1., abs(vS));
        gl_FragColor = vec4(c, (.35 + .6 * edge) * mix(.0, 1., vFar)); }`,
  });
  const ribbon = new THREE.Mesh(g, mat); ribbon.frustumCulled = false; ribbon.renderOrder = 2; group.add(ribbon);

  // close-range: poles every 10 m with sagging rope between them
  const poles = [];
  for (const ln of lines) { let acc = 0; for (let i = 1; i < ln.length; i++) { acc += Math.hypot(ln[i][0] - ln[i - 1][0], ln[i][2] - ln[i - 1][2]); if (acc >= 10) { acc = 0; poles.push(ln[i]); } } }
  const poleGeo = new THREE.CylinderGeometry(0.035, 0.045, 1.6, 6); poleGeo.translate(0, 0.8, 0);
  const pc = new Float32Array(poleGeo.attributes.position.count * 3);
  for (let i = 0; i < poleGeo.attributes.position.count; i++) { const y = poleGeo.attributes.position.getY(i); const band = Math.floor(y / 0.27) % 2; pc.set(band ? [0.06, 0.06, 0.06] : [1, 0.38, 0.05], i * 3); }
  poleGeo.setAttribute('color', new THREE.BufferAttribute(pc, 3));
  const MAXP = 1600;
  const poleMesh = new THREE.InstancedMesh(poleGeo, withAtmo(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })), MAXP);
  poleMesh.count = 0; poleMesh.castShadow = shadows; poleMesh.frustumCulled = false; group.add(poleMesh);
  const ropeGeo = new THREE.BufferGeometry(); const ropePos = new Float32Array(MAXP * 6 * 3); ropeGeo.setAttribute('position', new THREE.BufferAttribute(ropePos, 3));
  const rope = new THREE.LineSegments(ropeGeo, new THREE.LineBasicMaterial({ color: 0xff6a14 })); rope.frustumCulled = false; group.add(rope);

  // tags along the line, about every 1.5 km
  for (const ln of lines) { let acc = 1e9; for (let i = 1; i < ln.length; i++) { acc += Math.hypot(ln[i][0] - ln[i - 1][0], ln[i][2] - ln[i - 1][2]); if (acc > 2500) { acc = 0; labels.add({ text: 'Ski area boundary', kind: 'boundary', pos: new THREE.Vector3(ln[i][0], ln[i][1] + 14, ln[i][2]), maxD: 3500 }); } } }

  const m4 = new THREE.Matrix4(); let lastC = new THREE.Vector3(1e9, 0, 0);
  function update(camera) {
    U.uCam.value.copy(camera.position);
    const c = camera.position; if (c.distanceTo(lastC) < 15) return; lastC = c.clone();
    let n = 0; let r = 0; const R2 = 520 * 520; let prev = null;
    for (const p of poles) {
      const dx = p[0] - c.x; const dz = p[2] - c.z;
      if (dx * dx + dz * dz > R2 || n >= MAXP) { prev = null; continue; }
      m4.makeTranslation(p[0], p[1] - 0.9, p[2]); poleMesh.setMatrixAt(n++, m4);
      if (prev && Math.hypot(prev[0] - p[0], prev[2] - p[2]) < 14) {
        // two segments per span with a little sag
        const mx = (prev[0] + p[0]) / 2; const mz = (prev[2] + p[2]) / 2; const my = (prev[1] + p[1]) / 2 + 0.35;
        ropePos.set([prev[0], prev[1] + 0.6, prev[2], mx, my, mz, mx, my, mz, p[0], p[1] + 0.6, p[2]], r * 12); r++;
      }
      prev = p;
    }
    poleMesh.count = n; poleMesh.instanceMatrix.needsUpdate = true;
    ropeGeo.setDrawRange(0, r * 4); ropeGeo.attributes.position.needsUpdate = true;
  }
  return { update, group, length: total };
}
