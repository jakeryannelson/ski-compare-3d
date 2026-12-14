// Labels on the terrain: priority by kind and zoom, screen-space collision,
// fade in and out instead of popping. Run names follow the slope's direction.
import { THREE } from './vendor.js';

const KIND = { resort: 0, peak: 1, town: 1, boundary: 2, poi: 2, lift: 2, run: 3, shield: 2, place: 3 };
export class Labels {
  constructor(host, max = 14) { this.host = host; this.max = max; this.items = []; this.v = new THREE.Vector3(); this.v2 = new THREE.Vector3(); }
  add({ text, kind, pos, dirTo = null, cls = '', minD = 0, maxD = 20000, sub = '' }) {
    const el = document.createElement('div');
    el.className = `lbl lbl-${kind} ${cls}`;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; el.append(document.createTextNode(text), s); } else el.textContent = text;
    el.style.opacity = '0';
    this.host.append(el);
    this.items.push({ el, kind, pri: KIND[kind] ?? 4, pos, dirTo, minD, maxD, shown: false, a: 0, w: 0, h: 0 });
  }
  update(camera, W, H, dt) {
    const placed = [];
    const vis = [];
    for (const it of this.items) {
      const d = camera.position.distanceTo(it.pos);
      this.v.copy(it.pos).project(camera);
      const on = this.v.z < 1 && Math.abs(this.v.x) < 1.05 && Math.abs(this.v.y) < 1.05 && d >= it.minD && d <= it.maxD;
      it.sx = (this.v.x * 0.5 + 0.5) * W; it.sy = (-this.v.y * 0.5 + 0.5) * H; it.d = d; it.on = on;
      if (on) vis.push(it);
    }
    vis.sort((a, b) => a.pri - b.pri || a.d - b.d);
    for (const it of vis) {
      if (!it.w) { it.w = it.el.offsetWidth || 60; it.h = it.el.offsetHeight || 16; }
      let ang = 0;
      if (it.dirTo) {
        this.v2.copy(it.dirTo).project(camera);
        const dx = (this.v2.x * 0.5 + 0.5) * W - it.sx; const dy = (-this.v2.y * 0.5 + 0.5) * H - it.sy;
        ang = Math.atan2(dy, dx); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
        ang = Math.max(-0.9, Math.min(0.9, ang));
      }
      const r = { x: it.sx - it.w / 2 - 4, y: it.sy - it.h / 2 - 3, w: it.w + 8, h: it.h + 6 };
      const hit = placed.length >= this.max || (this.only && !this.only.includes(it.kind)) || placed.some((p) => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y);
      it.want = !hit;
      if (!hit) placed.push(r);
      it.ang = ang;
    }
    const k = Math.min(1, dt * 6);
    for (const it of this.items) {
      const target = it.on && it.want ? 1 : 0;
      it.a += (target - it.a) * k;
      if (it.a < 0.01 && !target) { if (it.shown) { it.el.style.opacity = '0'; it.el.style.visibility = 'hidden'; it.shown = false; } continue; }
      it.shown = true;
      it.el.style.visibility = 'visible';
      it.el.style.opacity = it.a.toFixed(3);
      it.el.style.transform = `translate(${it.sx.toFixed(1)}px, ${it.sy.toFixed(1)}px) translate(-50%, -50%) rotate(${(it.ang || 0).toFixed(3)}rad)`;
    }
  }
}
