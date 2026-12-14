// Lifts: towers with crossarms, terminals at both ends, two cables with sag, and
// chairs or cabins moving at believable speeds (illustrative positions).
import { THREE, mergeGeometries } from './vendor.js';
import { withAtmo } from './atmo.js?v=1797211951';

const SURFACE = ['magic_carpet', 'rope_tow', 'platter', 'drag_lift', 't-bar', 'j-bar'];
const colored = (g, rgb) => { const n = g.attributes.position.count; const c = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.set(rgb, i * 3); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); if (g.attributes.uv) g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; };

function poleGeo() { const pole = new THREE.CylinderGeometry(0.35, 0.5, 1, 8); pole.translate(0, 0.5, 0); return colored(pole, [0.38, 0.4, 0.43]); }
function armGeo() {
  const arm = new THREE.BoxGeometry(6.4, 0.35, 0.35);
  const sheave = new THREE.CylinderGeometry(0.3, 0.3, 0.2, 8); sheave.rotateZ(Math.PI / 2);
  const a = sheave.clone(); a.translate(2.9, -0.3, 0); const b = sheave.clone(); b.translate(-2.9, -0.3, 0);
  return mergeGeometries([colored(arm, [0.3, 0.32, 0.35]), colored(a, [0.2, 0.2, 0.22]), colored(b, [0.2, 0.2, 0.22])]);
}
function chairGeo() {
  const hanger = new THREE.CylinderGeometry(0.04, 0.04, 2.2, 4); hanger.translate(0, -1.1, 0);
  const seat = new THREE.BoxGeometry(2.4, 0.12, 0.6); seat.translate(0, -2.25, 0.15);
  const back = new THREE.BoxGeometry(2.4, 0.6, 0.1); back.translate(0, -1.95, -0.15);
  const bar = new THREE.BoxGeometry(2.4, 0.05, 0.05); bar.translate(0, -1.75, 0.55);
  return mergeGeometries([colored(hanger, [0.15, 0.16, 0.18]), colored(seat, [0.12, 0.13, 0.15]), colored(back, [0.12, 0.13, 0.15]), colored(bar, [0.6, 0.62, 0.65])]);
}
function cabinGeo() {
  const hanger = new THREE.CylinderGeometry(0.05, 0.05, 1.6, 4); hanger.translate(0, -0.8, 0);
  const body = new THREE.BoxGeometry(2, 2.1, 2); body.translate(0, -2.7, 0);
  const roof = new THREE.BoxGeometry(2.1, 0.2, 2.1); roof.translate(0, -1.6, 0);
  return mergeGeometries([colored(hanger, [0.15, 0.16, 0.18]), colored(body, [0.15, 0.32, 0.55]), colored(roof, [0.85, 0.87, 0.9])]);
}
function terminalGeo() {
  const base = new THREE.BoxGeometry(12, 6, 18); base.translate(0, 3, 0);
  const roof = new THREE.BoxGeometry(13.5, 0.8, 19.5); roof.translate(0, 6.4, 0);
  return mergeGeometries([colored(base, [0.32, 0.34, 0.37]), colored(roof, [0.88, 0.9, 0.94])]);
}

export function buildLifts({ data, frame, groundY, group }) {
  const cables = []; const towers = []; const terms = [];
  const linePos = [];
  for (const l of data.lifts) {
    if (SURFACE.includes(l.t)) continue;
    const raw = l.c.map(([lon, lat]) => frame.fromLonLat(lon, lat));
    const dens = [raw[0]];
    for (let i = 1; i < raw.length; i++) { const a = raw[i - 1]; const b = raw[i]; const d = Math.hypot(b[0] - a[0], b[1] - a[1]); const k = Math.max(1, Math.ceil(d / 15)); for (let s = 1; s <= k; s++) dens.push([a[0] + (b[0] - a[0]) * s / k, a[1] + (b[1] - a[1]) * s / k]); }
    let pts = dens;
    if (groundY(...pts[0]) > groundY(...pts[pts.length - 1])) pts = pts.reverse();
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[cum.length - 1];
    if (total < 80) continue;
    const ga = groundY(...pts[0]) + 9; const gb = groundY(...pts[pts.length - 1]) + 9;
    // towers every ~170 m; cable sags between towers and never dips below 7 m clearance
    const towerAt = []; for (let d = 170; d < total - 60; d += 170) towerAt.push(d);
    const path = pts.map((p, i) => {
      const t = cum[i] / total;
      let y = ga + (gb - ga) * t;
      const prev = Math.max(0, ...towerAt.filter((d) => d <= cum[i])); const next = Math.min(total, ...towerAt.filter((d) => d > cum[i]));
      const span = Math.max(1, next - prev); const s = (cum[i] - prev) / span;
      y -= 4 * Math.min(6, span * 0.025) * s * (1 - s);
      return new THREE.Vector3(p[0], Math.max(groundY(p[0], p[1]) + 7, y), p[1]);
    });
    const dirAt = (i) => { const a = path[Math.max(0, i - 1)]; const c = path[Math.min(path.length - 1, i + 1)]; const dx = c.x - a.x; const dz = c.z - a.z; const L = Math.hypot(dx, dz) || 1; return [dx / L, dz / L]; };
    for (const side of [1, -1]) {
      const off = path.map((p, i) => { const [dx, dz] = dirAt(i); return new THREE.Vector3(p.x - dz * 2.9 * side, p.y, p.z + dx * 2.9 * side); });
      for (let i = 0; i < off.length - 1; i++) linePos.push(off[i].x, off[i].y, off[i].z, off[i + 1].x, off[i + 1].y, off[i + 1].z);
      cables.push({ path: off, cum, total, up: side === 1, type: l.t, name: l.n });
    }
    for (const d of towerAt) {
      const i = cum.findIndex((c) => c >= d); const p = path[i]; const [dx, dz] = dirAt(i);
      towers.push({ x: p.x, y0: groundY(p.x, p.z), y1: p.y + 0.6, z: p.z, yaw: Math.atan2(dx, dz) });
    }
    for (const end of [0, path.length - 1]) { const p = path[end]; const [dx, dz] = dirAt(end); terms.push({ x: p.x, y: groundY(p.x, p.z) - 0.5, z: p.z, yaw: Math.atan2(dx, dz) }); }
  }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
  // cables: hazed like everything else, and faded out with distance so 1 px lines don't draw scratches across the map
  group.add(new THREE.LineSegments(lg, withAtmo(new THREE.LineBasicMaterial({ color: 0x1f2226, transparent: true, opacity: 0.9 }), (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('gl_FragColor.rgb = applyAtmo(gl_FragColor.rgb, vWPos);',
      'gl_FragColor.rgb = applyAtmo(gl_FragColor.rgb, vWPos); gl_FragColor.a *= 1. - smoothstep(1800., 5200., distance(vWPos, uCam));');
  })));
  const m4 = new THREE.Matrix4(); const q = new THREE.Quaternion(); const up = new THREE.Vector3(0, 1, 0); const v = new THREE.Vector3(); const s = new THREE.Vector3();
  const std = () => withAtmo(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
  const tm = new THREE.InstancedMesh(poleGeo(), std(), Math.max(1, towers.length));
  const am = new THREE.InstancedMesh(armGeo(), std(), Math.max(1, towers.length));
  towers.forEach((t, i) => {
    q.setFromAxisAngle(up, t.yaw + Math.PI / 2);
    m4.compose(v.set(t.x, t.y0, t.z), q, s.set(1, t.y1 - t.y0, 1)); tm.setMatrixAt(i, m4);
    m4.compose(v.set(t.x, t.y1, t.z), q, s.set(1, 1, 1)); am.setMatrixAt(i, m4);
  });
  tm.castShadow = true; am.castShadow = true; group.add(tm, am);
  const term = new THREE.InstancedMesh(terminalGeo(), std(), Math.max(1, terms.length));
  terms.forEach((t, i) => { q.setFromAxisAngle(up, t.yaw); m4.compose(v.set(t.x, t.y, t.z), q, s.set(1, 1, 1)); term.setMatrixAt(i, m4); });
  term.castShadow = true; term.receiveShadow = true; group.add(term);
  const chairs = [];
  for (const cb of cables) {
    const cabin = cb.type === 'gondola' || cb.type === 'cable_car' || cb.type === 'mixed_lift';
    const gap = cabin ? 55 : 26;
    for (let d = 0; d < cb.total; d += gap) chairs.push({ cb, d: cb.up ? d : cb.total - d, cabin });
  }
  const chairMesh = new THREE.InstancedMesh(chairGeo(), std(), Math.max(1, chairs.filter((c) => !c.cabin).length));
  const cabinMesh = new THREE.InstancedMesh(cabinGeo(), std(), Math.max(1, chairs.filter((c) => c.cabin).length));
  group.add(chairMesh, cabinMesh);
  const pAt = (path, cum, d, out) => {
    let lo = 0; let hi = cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
    const t = (d - cum[lo]) / Math.max(1e-6, cum[hi] - cum[lo]); const a = path[lo]; const c = path[hi];
    out.set(a.x + (c.x - a.x) * t, a.y + (c.y - a.y) * t, a.z + (c.z - a.z) * t);
    return Math.atan2(c.x - a.x, c.z - a.z);
  };
  return {
    count: { towers: towers.length, chairs: chairs.length },
    update(dt) {
      let ci = 0; let gi = 0;
      for (const c of chairs) {
        const spd = c.cabin ? 6 : 5;
        c.d = (c.d + (c.cb.up ? spd : -spd) * dt + c.cb.total) % c.cb.total;
        const yaw = pAt(c.cb.path, c.cb.cum, c.d, v) + (c.cb.up ? 0 : Math.PI);
        q.setFromAxisAngle(up, yaw); m4.compose(v, q, s.set(1, 1, 1));
        if (c.cabin) cabinMesh.setMatrixAt(gi++, m4); else chairMesh.setMatrixAt(ci++, m4);
      }
      chairMesh.instanceMatrix.needsUpdate = true; cabinMesh.instanceMatrix.needsUpdate = true;
    },
  };
}
