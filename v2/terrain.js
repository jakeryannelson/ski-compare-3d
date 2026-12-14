// Terrain: one mesh over the area, aerial imagery (outer + close-up), the live snow
// shader, runs painted into the snow (edges, corduroy, moguls), micro detail and
// sparkle, all inside the shared atmosphere.
import { THREE } from './vendor.js';
import { ATMO_GLSL, atmo } from './atmo.js?v=1797208897';

export const snowU = {
  uOk: { value: 0 }, uD0: { value: 0 }, uE0: { value: 3000 }, uGrad: { value: 0 }, uEb: { value: 2900 }, uEs: { value: 3900 },
  uWarmB: { value: 0 }, uWarmS: { value: 0 }, uFresh: { value: 0 }, uTime: { value: 0 },
  uNight: { value: 0 },
};

export function buildTerrain({ frame, hf, seg, outerImg, innerImg, runMask, renderer }) {
  const segX = seg;
  const segZ = Math.round(seg * frame.depth / frame.width);
  const grid = new Float32Array((segX + 1) * (segZ + 1));
  const x0 = frame.x(frame.uMin); const x1 = frame.x(frame.uMax);
  const z0 = frame.z(frame.vMin); const z1 = frame.z(frame.vMax);
  for (let j = 0; j <= segZ; j++) for (let i = 0; i <= segX; i++) {
    grid[j * (segX + 1) + i] = hf.sample(frame.uMin + (frame.uMax - frame.uMin) * i / segX, frame.vMin + (frame.vMax - frame.vMin) * j / segZ);
  }
  function groundY(x, z) {
    let fx = (x - x0) / (x1 - x0) * segX; let fz = (z - z0) / (z1 - z0) * segZ;
    fx = Math.min(segX - 1e-4, Math.max(0, fx)); fz = Math.min(segZ - 1e-4, Math.max(0, fz));
    const i = fx | 0; const j = fz | 0; const a = fx - i; const c = fz - j;
    const k = j * (segX + 1) + i;
    const h00 = grid[k]; const h10 = grid[k + 1]; const h01 = grid[k + segX + 1]; const h11 = grid[k + segX + 2];
    return a + c <= 1 ? h00 + (h10 - h00) * a + (h01 - h00) * c : h11 + (h01 - h11) * (1 - a) + (h10 - h11) * (1 - c);
  }
  // Catmull-Rom bicubic over the same grid: smooth ground for the eye-level patch
  const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const G = (i, j) => grid[Math.min(segZ, Math.max(0, j)) * (segX + 1) + Math.min(segX, Math.max(0, i))];
  function smoothY(x, z) {
    const fx = Math.min(segX - 1e-4, Math.max(0, (x - x0) / (x1 - x0) * segX)); const fz = Math.min(segZ - 1e-4, Math.max(0, (z - z0) / (z1 - z0) * segZ));
    const i = fx | 0; const j = fz | 0; const a = fx - i; const c = fz - j;
    const r = [-1, 0, 1, 2].map((dj) => cr(G(i - 1, j + dj), G(i, j + dj), G(i + 1, j + dj), G(i + 2, j + dj), a));
    return cr(r[0], r[1], r[2], r[3], c);
  }
  const outerUv = (x, z) => {
    const u = frame.uMin + (x - x0) / (x1 - x0) * (frame.uMax - frame.uMin); const v = frame.vMin + (z - z0) / (z1 - z0) * (frame.vMax - frame.vMin);
    return [(u - outerImg.uMin) / (outerImg.uMax - outerImg.uMin), 1 - (v - outerImg.vMin) / (outerImg.vMax - outerImg.vMin)];
  };
  const geo = new THREE.BufferGeometry();
  const n = (segX + 1) * (segZ + 1);
  const pos = new Float32Array(n * 3); const uv = new Float32Array(n * 2);
  for (let j = 0, k = 0; j <= segZ; j++) for (let i = 0; i <= segX; i++, k++) {
    const u = frame.uMin + (frame.uMax - frame.uMin) * i / segX; const v = frame.vMin + (frame.vMax - frame.vMin) * j / segZ;
    pos[k * 3] = frame.x(u); pos[k * 3 + 1] = grid[k]; pos[k * 3 + 2] = frame.z(v);
    uv[k * 2] = (u - outerImg.uMin) / (outerImg.uMax - outerImg.uMin);
    uv[k * 2 + 1] = 1 - (v - outerImg.vMin) / (outerImg.vMax - outerImg.vMin);
  }
  const idx = new Uint32Array(segX * segZ * 6);
  for (let j = 0, t = 0; j < segZ; j++) for (let i = 0; i < segX; i++) {
    const a = j * (segX + 1) + i; const b = a + 1; const c = a + segX + 1; const d = c + 1;
    idx[t++] = a; idx[t++] = c; idx[t++] = b; idx[t++] = c; idx[t++] = d; idx[t++] = b;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();

  const tex = (canvas, srgb = true) => {
    const t = new THREE.CanvasTexture(canvas);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    t.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  };
  const box = (img) => new THREE.Vector4(frame.x(img.uMin), frame.z(img.vMin), frame.x(img.uMax), frame.z(img.vMax));
  const U = {
    ...snowU,
    uInner: { value: tex(innerImg.canvas) }, uInnerBox: { value: box(innerImg) },
    uRuns: { value: tex(runMask.canvas, false) }, uRunBox: { value: box(runMask) },
    uNearC: { value: new THREE.Vector2() }, uNearR: { value: 1 }, uNearOn: { value: 0 },
  };
  U.uRuns.value.generateMipmaps = false;
  U.uRuns.value.minFilter = THREE.LinearFilter;

  const outerTex = tex(outerImg.canvas);
  const makeMat = (near) => { const mat = new THREE.MeshStandardMaterial({ map: outerTex, roughness: 0.9, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, atmo);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWN;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; varying vec3 vWN;
        uniform float uOk, uD0, uE0, uGrad, uEb, uEs, uWarmB, uWarmS, uFresh, uTime, uNight;
        uniform sampler2D uInner, uRuns; uniform vec4 uInnerBox, uRunBox; uniform vec2 uNearC; uniform float uNearR, uNearOn;
        ${ATMO_GLSL}
        float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.-2.*f);
          return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y); }
        float fbm(vec2 p){ return vnoise(p) * .5 + vnoise(p * 2.03) * .25 + vnoise(p * 4.1) * .125; }
        // Same estimate as js/snowmodel.js, per pixel.
        float snowCover(vec3 wp, vec3 n){
          float slope = degrees(acos(clamp(n.y, 0., 1.)));
          float hl = length(n.xz);
          float south = hl > 1e-4 ? n.z / hl : 0.;
          float depth = max(0., uD0 + uGrad * (wp.y - uE0));
          float f = clamp((wp.y - uEb) / max(1., uEs - uEb), 0., 1.);
          float warm = mix(uWarmB, uWarmS, f);
          float a = south > 0. ? south : south * .25;
          float sf = clamp(slope / 20., 0., 1.);
          float eff = depth * (1. - a * sf * (.12 + .5 * warm));
          float c = smoothstep(2., 30., eff + (fbm(wp.xz * .015) - .5) * 14.) * uOk;
          return c * (1. - smoothstep(42., 60., slope));
        }
        vec2 boxUv(vec3 wp, vec4 b){ return vec2((wp.x - b.x) / (b.z - b.x), 1. - (wp.z - b.y) / (b.w - b.y)); }
        float inBox(vec2 uv, float e){ return smoothstep(0., e, uv.x) * smoothstep(1., 1. - e, uv.x) * smoothstep(0., e, uv.y) * smoothstep(1., 1. - e, uv.y); }
        vec3 diffColor(float d){ return d < 1.5 ? vec3(.10, .55, .25) : d < 2.5 ? vec3(.08, .36, .85) : vec3(.04, .045, .06); }
        float gRun = 0.; float gDiff = 0.; vec3 gNPert = vec3(0.);`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        { float nr = distance(vWPos.xz, uNearC);
          ${near ? 'if (nr > uNearR * .97) discard;' : 'if (uNearOn > .5 && nr < uNearR * .9) discard;'} }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec2 iuv = boxUv(vWPos, uInnerBox);
        vec3 img = mix(diffuseColor.rgb, texture2D(uInner, iuv).rgb, inBox(iuv, .03));
        vec3 n = normalize(vWN);
        float cover = snowCover(vWPos, n);
        // runs: R = coverage, G = difficulty * 60, B = direction (0..pi)
        vec2 ruv = boxUv(vWPos, uRunBox);
        vec4 rm = texture2D(uRuns, ruv) * inBox(ruv, .002);
        gRun = rm.r; gDiff = floor(rm.g * 255. / 60. + .5);
        float lum = dot(img, vec3(.2126, .7152, .0722));
        float tree = smoothstep(.085, .035, lum) * smoothstep(-.004, .012, img.g - img.r * .95) * (1. - gRun);
        float grain = fbm(vWPos.xz * .8);
        // real 3D trees stand on top now, so the forest floor is snow in shade, not the dark canopy photo
        // far away the instanced trees thin out, so the canopy photo carries the forest; close in, the floor is snow in shade
        float farK = smoothstep(900., 3200., length(vWPos - uCam));
        float c = mix(cover, mix(cover * (.7 + .2 * grain), cover * .3 * smoothstep(.35, .8, grain), farK), tree);
        img = mix(img, img * vec3(.82, 1.06, .9) * 1.2, tree);
        // snow: soft, cold, faintly blue; fresh snow brighter
        vec3 snow = mix(vec3(.80, .84, .91), vec3(.88, .91, .96), uFresh) * (.95 + .05 * vnoise(vWPos.xz * .12));
        // wind ripples / sastrugi on open, non-run snow
        float rip = fbm(vec2(dot(vWPos.xz, vec2(.8, .6)) * .35, dot(vWPos.xz, vec2(-.6, .8)) * 1.6));
        snow *= .97 + .05 * rip * (1. - gRun);
        // runs read as groomed, brighter corridors; difficulty color at the edges
        // difficulty color at run edges is a map cue: it fades out up close so eye level reads as plain snow
        float edge = smoothstep(.12, .45, gRun) * (1. - smoothstep(.45, .9, gRun)) * smoothstep(120., 500., length(vWPos - uCam));
        snow = mix(snow, snow * 1.05 + .02, smoothstep(.4, .9, gRun) * step(gDiff, 2.5));
        vec3 base = mix(img * 1.04, snow, max(c, gRun * uOk));
        base = mix(base, diffColor(gDiff), edge * .85 * step(.5, gDiff));
        diffuseColor.rgb = base;
        // normal detail: corduroy along groomers, moguls on blacks, ripples elsewhere
        float ang = rm.b * 3.14159;
        vec2 dir = vec2(cos(ang), sin(ang));
        vec2 across = vec2(-dir.y, dir.x);
        float fade = 1. - smoothstep(150., 900., length(vWPos - uCam));
        float cph = dot(vWPos.xz, across) * 10.47;
        float caa = 1. - smoothstep(.6, 1.8, fwidth(cph)); // fade before the 0.6 m ridges alias into moire
        float cord = sin(cph) * caa * smoothstep(.5, .9, gRun) * step(gDiff, 2.5);
        vec2 mg = vec2(vnoise(vWPos.xz * .18), vnoise(vWPos.xz * .18 + 17.)) - .5;
        float mog = smoothstep(.5, .9, gRun) * step(2.5, gDiff);
        gNPert = vec3(across.x * cord * .25 + mg.x * mog * 1.1, 0., across.y * cord * .25 + mg.y * mog * 1.1) * fade;
        gNPert.xz += (vec2(vnoise(vWPos.xz * .5), vnoise(vWPos.xz * .5 + 9.)) - .5) * .18 * (1. - gRun) * c;
        // eye-level micro relief: wind-packed texture and boot/ski scuffs, faded before it can alias
        float maa = 1. - smoothstep(.25, .9, fwidth(vWPos.x * 2.2) + fwidth(vWPos.z * 2.2));
        vec2 mp = vWPos.xz * 2.2;
        gNPert.xz += (vec2(vnoise(mp), vnoise(mp + 31.)) - .5) * .22 * maa * mix(1., .35, smoothstep(.5, .9, gRun));
        vec2 sp2 = vWPos.xz * 7.;
        float maa2 = 1. - smoothstep(.25, .9, fwidth(sp2.x) + fwidth(sp2.y));
        gNPert.xz += (vec2(vnoise(sp2), vnoise(sp2 + 7.)) - .5) * .12 * maa2;
      }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 wn = normalize(vWN + gNPert); normal = normalize((viewMatrix * vec4(wn, 0.)).xyz); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(.95, mix(.62, .5, uFresh), smoothstep(.3, .9, gRun + .0));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          // sparkle: tiny bright glints on sunlit snow, toward the sun
          float sp = step(.985, hash12(floor(vWPos.xz * 3.) + floor(uTime * 2.))) * (1. - uNight);
          vec3 v = normalize(uCam - vWPos);
          float facing = pow(max(dot(reflect(-uSunDir, normalize(vWN)), v), 0.), 12.);
          totalEmissiveRadiance += vec3(1.) * sp * facing * 1.4 * (1. - smoothstep(200., 1500., length(vWPos - uCam)));
        }`)
      .replace('#include <fog_fragment>', 'gl_FragColor.rgb = applyAtmo(gl_FragColor.rgb, vWPos);');
  };
  mat.customProgramCacheKey = () => `terrain-v3-${near ? 'near' : 'base'}`;
  return mat; };
  const mat = makeMat(false);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return { mesh, groundY, smoothY, outerUv, makeMat, grid, segX, segZ, x0, x1, z0, z1, uniforms: U };
}

/** Rasterize runs into a mask over the frame: coverage, difficulty, direction. */
export function buildRunMask(frame, data, metresPerPx = 4) {
  const W = Math.min(4096, Math.ceil(frame.width / metresPerPx));
  const H = Math.min(4096, Math.ceil(frame.depth / metresPerPx));
  const cv = new OffscreenCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const sx = W / frame.width; const sz = H / frame.depth;
  const X0 = frame.x(frame.uMin); const Z0 = frame.z(frame.vMin);
  const px = (lon, lat) => { const [x, z] = frame.fromLonLat(lon, lat); return [(x - X0) * sx, (z - Z0) * sz]; };
  const DIFF = { novice: 1, easy: 1, intermediate: 2, advanced: 3, expert: 4, freeride: 4, extreme: 4 };
  // areas first (bowls, groomed areas), then runs on top
  for (const a of data.areas) {
    const d = DIFF[a.d] || 0;
    ctx.fillStyle = `rgb(255,${d * 60},0)`;
    ctx.beginPath();
    for (const ring of a.rings) ring.forEach(([lon, lat], i) => { const [x, y] = px(lon, lat); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.fill('evenodd');
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const r of data.runs) {
    const d = DIFF[r.d] || 0;
    const pts = r.c.map(([lon, lat]) => px(lon, lat));
    if (pts.length < 2) continue;
    const widthM = r.k === 'snow_park' ? 40 : 26; // modest default width; OSM rarely tags piste width
    ctx.lineWidth = Math.max(1.5, widthM * sx);
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1]; const [bx, by] = pts[i];
      let ang = Math.atan2(by - ay, bx - ax); if (ang < 0) ang += Math.PI; if (ang >= Math.PI) ang -= Math.PI;
      ctx.strokeStyle = `rgb(255,${d * 60},${Math.round(ang / Math.PI * 255)})`;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    }
  }
  return { canvas: cv, uMin: frame.uMin, uMax: frame.uMax, vMin: frame.vMin, vMax: frame.vMax, W, H,
    sample(x, z) { // coverage 0..1 at a world point (CPU, for tree placement)
      if (!this._px) this._px = ctx.getImageData(0, 0, W, H).data;
      const i = Math.floor((x - X0) * sx); const j = Math.floor((z - Z0) * sz);
      if (i < 0 || j < 0 || i >= W || j >= H) return 0;
      return this._px[(j * W + i) * 4] / 255;
    },
    at(x, z, out) { // [coverage 0..1, difficulty 0..4, direction 0..pi] at a world point, bilinear-free nearest
      if (!this._px) this._px = ctx.getImageData(0, 0, W, H).data;
      const i = Math.floor((x - X0) * sx); const j = Math.floor((z - Z0) * sz);
      if (i < 0 || j < 0 || i >= W || j >= H) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
      const k = (j * W + i) * 4; out[0] = this._px[k] / 255; out[1] = Math.round(this._px[k + 1] / 60); out[2] = this._px[k + 2] / 255 * Math.PI; return out;
    } };
}
