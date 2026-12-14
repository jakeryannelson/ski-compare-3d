// Terrain: one mesh over the area, aerial imagery (outer + close-up), the live snow
// shader, runs painted into the snow (edges, corduroy, moguls), micro detail and
// sparkle, all inside the shared atmosphere.
import { THREE } from './vendor.js';
import { lightPatch } from './lightbake.js?v=1797215936';
import { ATMO_GLSL, atmo } from './atmo.js?v=1797215936';

export const snowU = {
  uOk: { value: 0 }, uD0: { value: 0 }, uE0: { value: 3000 }, uGrad: { value: 0 }, uEb: { value: 2900 }, uEs: { value: 3900 },
  uWarmB: { value: 0 }, uWarmS: { value: 0 }, uFresh: { value: 0 }, uTime: { value: 0 },
  uNight: { value: 0 }, uFresh72: { value: 0 }, uWindV: { value: new THREE.Vector2(1, 0) }, uWindK: { value: 0 }, uIce: { value: 0 }, uLens: { value: 0 }, uSM: { value: 0 }, uDeep: { value: 0 },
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
  const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  // optional measured fine grid (USGS 3DEP) over the resort; blends into the coarse grid at its edge
  let F = null; const RAMP = 250;
  function fineW(x, z) { if (!F) return 0; const d = Math.min(x - F.x0, F.x1 - x, z - F.z0, F.z1 - z); return d <= 0 ? 0 : d >= RAMP ? 1 : d / RAMP; }
  function fineBil(x, z) {
    const fx = Math.min(F.W - 1.0001, Math.max(0, (x - F.x0) / (F.x1 - F.x0) * F.W - 0.5)); const fz = Math.min(F.H - 1.0001, Math.max(0, (z - F.z0) / (F.z1 - F.z0) * F.H - 0.5));
    const i = fx | 0; const j = fz | 0; const a = fx - i; const c = fz - j; const k = j * F.W + i; const D = F.data;
    return (D[k] * (1 - a) + D[k + 1] * a) * (1 - c) + (D[k + F.W] * (1 - a) + D[k + F.W + 1] * a) * c;
  }
  function fineCubic(x, z) {
    const fx = Math.min(F.W - 1.0001, Math.max(0, (x - F.x0) / (F.x1 - F.x0) * F.W - 0.5)); const fz = Math.min(F.H - 1.0001, Math.max(0, (z - F.z0) / (F.z1 - F.z0) * F.H - 0.5));
    const i = fx | 0; const j = fz | 0; const a = fx - i; const c = fz - j; const D = F.data;
    const g = (ii, jj) => D[Math.min(F.H - 1, Math.max(0, jj)) * F.W + Math.min(F.W - 1, Math.max(0, ii))];
    const r = [-1, 0, 1, 2].map((dj) => cr(g(i - 1, j + dj), g(i, j + dj), g(i + 1, j + dj), g(i + 2, j + dj), a));
    return cr(r[0], r[1], r[2], r[3], c);
  }
  function groundY(x, z) {
    const w = fineW(x, z);
    if (w >= 1) return fineBil(x, z);
    const cy = coarseY(x, z);
    return w > 0 ? cy + (fineBil(x, z) - cy) * w : cy;
  }
  function coarseY(x, z) {
    let fx = (x - x0) / (x1 - x0) * segX; let fz = (z - z0) / (z1 - z0) * segZ;
    fx = Math.min(segX - 1e-4, Math.max(0, fx)); fz = Math.min(segZ - 1e-4, Math.max(0, fz));
    const i = fx | 0; const j = fz | 0; const a = fx - i; const c = fz - j;
    const k = j * (segX + 1) + i;
    const h00 = grid[k]; const h10 = grid[k + 1]; const h01 = grid[k + segX + 1]; const h11 = grid[k + segX + 2];
    return a + c <= 1 ? h00 + (h10 - h00) * a + (h01 - h00) * c : h11 + (h01 - h11) * (1 - a) + (h10 - h11) * (1 - c);
  }
  // Catmull-Rom bicubic over the same grid: smooth ground for the eye-level patch
  const G = (i, j) => grid[Math.min(segZ, Math.max(0, j)) * (segX + 1) + Math.min(segX, Math.max(0, i))];
  function smoothY(x, z) {
    const w = fineW(x, z);
    if (w >= 1) return fineCubic(x, z);
    const cy = coarseCubic(x, z);
    return w > 0 ? cy + (fineCubic(x, z) - cy) * w : cy;
  }
  function coarseCubic(x, z) {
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
  const ltex = (path, srgb) => { const t = new THREE.TextureLoader().load(path); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  const U = {
    ...snowU,
    uRockA: { value: ltex('tex/rock_albedo.jpg', true) }, uRockN: { value: ltex('tex/rock_normal.jpg', false) }, uSnowN: { value: ltex('tex/snow_normal.jpg', false) },
    uInner: { value: tex(innerImg.canvas) }, uInnerBox: { value: box(innerImg) },
    uRuns: { value: tex(runMask.canvas, false) }, uRunBox: { value: box(runMask) },
    uNearC: { value: new THREE.Vector2() }, uNearR: { value: 1 }, uNearOn: { value: 0 },
    uMidBox: { value: new THREE.Vector4() }, uMidOn: { value: 0 },
    uDet: { value: null }, uDetBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uDetOn: { value: 0 },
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
        uniform float uOk, uD0, uE0, uGrad, uEb, uEs, uWarmB, uWarmS, uFresh, uTime, uNight, uFresh72, uWindK, uIce, uLens, uSM, uDeep; uniform vec2 uWindV;
        uniform sampler2D uInner, uRuns; uniform vec4 uInnerBox, uRunBox; uniform vec2 uNearC; uniform float uNearR, uNearOn; uniform vec4 uMidBox; uniform float uMidOn; uniform sampler2D uDet; uniform vec4 uDetBox; uniform float uDetOn; uniform sampler2D uRockA, uRockN, uSnowN;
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
        // effective snow depth in cm at a point: same estimate as js/snowmodel.js (used by the Snow lens)
        float effDepth(vec3 wp, vec3 n){
          float slope = degrees(acos(clamp(n.y, 0., 1.))); float hl = length(n.xz); float south = hl > 1e-4 ? n.z / hl : 0.;
          float depth = max(0., uD0 + uGrad * (wp.y - uE0)); float f = clamp((wp.y - uEb) / max(1., uEs - uEb), 0., 1.);
          float warm = mix(uWarmB, uWarmS, f); float a = south > 0. ? south : south * .25; float sf = clamp(slope / 20., 0., 1.);
          return depth * (1. - a * sf * (.12 + .5 * warm));
        }
        float gIce = 0.; float gScour = 0.; float gRunK = 0.; vec3 gLensC = vec3(0.); float gRockK = 0.; vec3 gBaseN = vec3(0., 1., 0.);
        vec2 boxUv(vec3 wp, vec4 b){ return vec2((wp.x - b.x) / (b.z - b.x), 1. - (wp.z - b.y) / (b.w - b.y)); }
        float inBox(vec2 uv, float e){ return smoothstep(0., e, uv.x) * smoothstep(1., 1. - e, uv.x) * smoothstep(0., e, uv.y) * smoothstep(1., 1. - e, uv.y); }
        vec3 diffColor(float d){ return d < 1.5 ? vec3(.10, .55, .25) : d < 2.5 ? vec3(.08, .36, .85) : vec3(.04, .045, .06); }
        float gRun = 0.; float gDiff = 0.; vec3 gNPert = vec3(0.);`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        { float nr = distance(vWPos.xz, uNearC);
          ${near === 'near' ? 'if (nr > uNearR * .97) discard;' : 'if (uNearOn > .5 && nr < uNearR * .9) discard;'}
          ${near === 'base' ? 'if (uMidOn > .5 && vWPos.x > uMidBox.x + 120. && vWPos.x < uMidBox.z - 120. && vWPos.z > uMidBox.y + 120. && vWPos.z < uMidBox.w - 120.) discard;' : ''} }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec2 iuv = boxUv(vWPos, uInnerBox);
        vec3 img = mix(diffuseColor.rgb, texture2D(uInner, iuv).rgb, inBox(iuv, .03));
        vec3 n = normalize(vWN);
        // measured 3-4 m terrain detail (USGS 3DEP) as a normal map: ribs, gullies, rock bands
        if (uDetOn > .5) {
          vec2 duv = vec2((vWPos.x - uDetBox.x) / (uDetBox.z - uDetBox.x), (vWPos.z - uDetBox.y) / (uDetBox.w - uDetBox.y));
          float dw = smoothstep(0., .015, duv.x) * smoothstep(1., .985, duv.x) * smoothstep(0., .015, duv.y) * smoothstep(1., .985, duv.y);
          vec3 dn = texture2D(uDet, duv).xyz * 2. - 1.;
          n = normalize(mix(n, normalize(dn), dw));
        }
        gBaseN = n;
        float cover = snowCover(vWPos, n);
        // runs: R = coverage, G = difficulty * 60, B = direction (0..pi)
        vec2 ruv = boxUv(vWPos, uRunBox);
        vec4 rm = texture2D(uRuns, ruv) * inBox(ruv, .002);
        gRun = rm.r; gDiff = floor(rm.g * 255. / 60. + .5);
        // snowmaking and grooming: greens and blues hold a machine-made base before nature fills in (approximate)
        cover = max(cover, smoothstep(2., 30., uSM * smoothstep(.4, .9, gRun) * step(gDiff, 2.5)) * uOk);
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
        float edge = smoothstep(.12, .45, gRun) * (1. - smoothstep(.45, .9, gRun)) * smoothstep(1400., 2800., length(vWPos - uCam));
        snow = mix(snow, snow * 1.05 + .02, smoothstep(.4, .9, gRun) * step(gDiff, 2.5));
        // --- the snow surface reads the weather (approximate look, driven by measured data) ---
        float hlen = length(n.xz) + 1e-4; vec2 nd = n.xz / hlen; float steep = smoothstep(.08, .45, hlen);
        // wind: slopes facing into the wind get scoured (grey, wind-packed, shiny); lee slopes get soft pillows
        float windward = clamp(dot(nd, -uWindV) * 1.6, 0., 1.) * steep * uWindK;
        float lee = clamp(dot(nd, uWindV) * 1.6, 0., 1.) * steep * uWindK;
        gScour = windward * (1. - gRun);
        snow = mix(snow, snow * vec3(.86, .9, .97), gScour * .55);
        snow = mix(snow, min(vec3(1.), snow * 1.06), lee * .6 * (1. - gRun));
        // fresh snow: brighter and untracked; old snow off-piste gets chopped up and tracked
        snow *= 1. + .05 * uFresh72;
        float chop = (1. - uFresh72) * (1. - gRun) * smoothstep(.45, .8, fbm(vWPos.xz * .32 + 7.));
        snow *= 1. - .07 * chop;
        // melt-freeze crust: sunny aspects glaze after warm days that refreeze
        float southF = clamp(nd.y * 1.4, 0., 1.) * steep;
        gIce = uIce * southF * (1. - uFresh72);
        float gRunK0 = smoothstep(.3, .7, gRun);
        snow = mix(snow, snow * vec3(.9, .93, .98), gIce * .4);
        // rugged rock: cliffs and steep faces show layered granite with snow caught on the ledges
        float slopeD = degrees(acos(clamp(n.y, 0., 1.)));
        float rockK = slopeD < 26. ? 0. : smoothstep(33. + 12. * uDeep, 46. + 12. * uDeep, slopeD + (fbm(vWPos.xz * .05) - .5) * 10.) * (1. - gRunK0);
        vec3 cliff = snow; float ledge = 0.;
        if (rockK > .001) {
          float warp = fbm(vWPos.xz * .015) * 9. + fbm(vWPos.xz * .06) * 3.;
          float strata = fbm(vec2(vWPos.y * .38 + warp, dot(vWPos.xz, vec2(.004, .003)) + warp * .2));
          vec3 rock = mix(vec3(.14, .14, .145), vec3(.43, .42, .41), smoothstep(.2, .8, strata));
          rock = mix(rock, rock * vec3(1.12, .98, .86), smoothstep(.55, .8, fbm(vWPos.xz * .03 + 3.)));
          rock *= .8 + .35 * vnoise(vWPos.xz * .9 + vWPos.y * .3);
          // triplanar granite: no stretching on vertical faces
          vec3 tw = pow(abs(n), vec3(4.)); tw /= (tw.x + tw.y + tw.z);
          vec3 rp3 = vWPos / 9.;
          vec3 rTex = texture2D(uRockA, rp3.zy).rgb * tw.x + texture2D(uRockA, rp3.xz).rgb * tw.y + texture2D(uRockA, rp3.xy).rgb * tw.z;
          rock = mix(rock, rTex * vec3(.95, .93, .9), .7);
          rock = mix(rock, img * 1.1, .18);
          ledge = smoothstep(.5, .72, fbm(vWPos.xz * .22 + vWPos.y * .05)) * c;
          cliff = mix(rock, snow * .96, ledge * .85);
        }
        vec3 base = mix(img * 1.04, snow, max(c, gRun * uOk));
        base = mix(base, cliff, rockK);
        gRockK = rockK * (1. - ledge);
        base = mix(base, diffColor(gDiff), edge * .85 * step(.5, gDiff) * (1. - uLens));
        // --- Snow lens: everything grey except runs, colored by estimated cover ---
        gRunK = smoothstep(.3, .7, gRun);
        if (uLens > .001) {
          float lumL = dot(base, vec3(.299, .587, .114)); vec3 grey = vec3(lumL * .7 + .12);
          float eff = effDepth(vWPos, n) * uOk;
          // continuous: bare (red) to thin (amber) at 20 cm, to good (green) by 50 cm, so aspect and elevation show
          vec3 lc = eff < 20. ? mix(vec3(.9, .2, .14), vec3(1., .66, .1), eff / 20.) : mix(vec3(1., .66, .1), vec3(.1, .78, .4), clamp((eff - 20.) / 30., 0., 1.));
          gLensC = lc;
          base = mix(base, mix(grey, lc * .28, gRunK), uLens);
        }
        diffuseColor.rgb = base;
        // normal detail: corduroy along groomers, moguls on blacks, ripples elsewhere
        float ang = rm.b * 3.14159;
        vec2 dir = vec2(cos(ang), sin(ang));
        vec2 across = vec2(-dir.y, dir.x);
        float fade = 1. - smoothstep(60., 320., length(vWPos - uCam));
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
        // rock: triplanar fractured-granite normal map at two scales
        {
          if (gRockK > .001) {
          vec3 tw2 = pow(abs(gBaseN), vec3(4.)); tw2 /= (tw2.x + tw2.y + tw2.z);
          vec3 q1 = vWPos / 9.; vec3 q2 = vWPos / 2.6;
          vec3 ax = texture2D(uRockN, q1.zy).xyz * 2. - 1. + (texture2D(uRockN, q2.zy).xyz * 2. - 1.) * .5;
          vec3 ay = texture2D(uRockN, q1.xz).xyz * 2. - 1. + (texture2D(uRockN, q2.xz).xyz * 2. - 1.) * .5;
          vec3 az = texture2D(uRockN, q1.xy).xyz * 2. - 1. + (texture2D(uRockN, q2.xy).xyz * 2. - 1.) * .5;
          vec3 dN = vec3(0., ax.y, ax.x) * tw2.x + vec3(ay.x, 0., ay.y) * tw2.y + vec3(az.x, az.y, 0.) * tw2.z;
          gNPert += dN * 1.1 * gRockK;
          }
          // snow: wind-packed grain and ripples from the snow normal map, oriented across the wind
          vec2 wv = uWindV; mat2 wr = mat2(wv.y, -wv.x, wv.x, wv.y);
          vec2 s1 = wr * vWPos.xz / 7.; vec2 s2 = wr * vWPos.xz / 1.9;
          vec2 sn = (texture2D(uSnowN, s1).xy * 2. - 1.) * .55 + (texture2D(uSnowN, s2).xy * 2. - 1.) * .3;
          gNPert.xz += (transpose(wr) * sn) * (1. - gRockK) * mix(1., .4, smoothstep(.5, .9, gRun)) * c;
        }
      }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 wn = normalize(gBaseN + gNPert); normal = normalize((viewMatrix * vec4(wn, 0.)).xyz); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(.95, mix(.62, .5, uFresh), smoothstep(.3, .9, gRun + .0));
        roughnessFactor = mix(roughnessFactor, .32, max(gIce * .8, gScour * .45));
        roughnessFactor = mix(roughnessFactor, .85, gRockK);
        roughnessFactor = mix(roughnessFactor, 1., uLens * .6);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          // sparkle: tiny bright glints on sunlit snow, toward the sun
          // sparkle: sub-pixel glints, only close to the camera
          vec2 gp = vWPos.xz * 16.; vec2 gc = floor(gp); vec2 gf = fract(gp) - .5;
          float sp = step(.994 - .004 * uFresh72, hash12(gc + floor(uTime * 1.5))) * smoothstep(.22, .05, length(gf)) * (1. - uNight) * (1. - uLens)
                   * (1. - smoothstep(15., 90., length(vWPos - uCam))) * (1. - gRockK);
          vec3 v = normalize(uCam - vWPos);
          float facing = pow(max(dot(reflect(-uSunDir, normalize(vWN)), v), 0.), 12.);
          totalEmissiveRadiance += vec3(1.) * sp * facing * 2.2;
          // lens: runs glow softly so they read at any distance; fresh snow glows brighter
          totalEmissiveRadiance += gLensC * gRunK * uLens * (.28 + .3 * uFresh72);
        }`)
      ;
    lightPatch(sh);
    sh.fragmentShader = sh.fragmentShader.replace('#include <fog_fragment>', '{ vec3 cl = gl_FragColor.rgb; gl_FragColor.rgb = mix(applyAtmo(cl, vWPos), cl, uLens * gRunK * .75); }');
  };
  mat.customProgramCacheKey = () => `terrain-v4-${near}`;
  return mat; };
  const mat = makeMat('base');
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  /** Install the measured fine grid and build the resort-scale mesh from it (stride in samples). */
  function setFine(fine, stride = 1) {
    F = fine;
    const W = Math.floor((fine.W - 1) / stride) + 1; const H = Math.floor((fine.H - 1) / stride) + 1;
    const n2 = W * H; const p2 = new Float32Array(n2 * 3); const uv2 = new Float32Array(n2 * 2);
    for (let j = 0, k = 0; j < H; j++) for (let i = 0; i < W; i++, k++) {
      const x = F.x0 + (i * stride + 0.5) / F.W * (F.x1 - F.x0); const z = F.z0 + (j * stride + 0.5) / F.H * (F.z1 - F.z0);
      p2[k * 3] = x; p2[k * 3 + 1] = groundY(x, z); p2[k * 3 + 2] = z;
      const [u, v] = outerUv(x, z); uv2[k * 2] = u; uv2[k * 2 + 1] = v;
    }
    const id2 = new Uint32Array((W - 1) * (H - 1) * 6);
    for (let j = 0, t = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) { const a = j * W + i; const b = a + 1; const c = a + W; const d = c + 1; id2[t++] = a; id2[t++] = c; id2[t++] = b; id2[t++] = c; id2[t++] = d; id2[t++] = b; }
    const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(p2, 3)); g2.setAttribute('uv', new THREE.BufferAttribute(uv2, 2)); g2.setIndex(new THREE.BufferAttribute(id2, 1)); g2.computeVertexNormals();
    const m2 = makeMat('mid'); m2.polygonOffset = true; m2.polygonOffsetFactor = -1; m2.polygonOffsetUnits = -1;
    const mid = new THREE.Mesh(g2, m2); mid.receiveShadow = true;
    U.uMidBox.value.set(F.x0, F.z0, F.x1, F.z1); U.uMidOn.value = 1;
    return mid;
  }
  /** Install a world-space normal map (rows north to south) over a box. */
  function setDetail(data, W, H, box) {
    const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat); t.flipY = false; t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); t.needsUpdate = true;
    U.uDet.value = t; U.uDetBox.value.set(box[0], box[1], box[2], box[3]); U.uDetOn.value = 1;
  }
  return { mesh, groundY, smoothY, outerUv, makeMat, setFine, setDetail, rockTex: { a: U.uRockA.value, n: U.uRockN.value }, hasFine: () => !!F, grid, segX, segZ, x0, x1, z0, z1, uniforms: U };
}

/** Rasterize runs into a mask over the frame: coverage, difficulty, direction. */
export function buildRunMask(frame, data, metresPerPx = 4, treesLL = null) {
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
  // Trail edges from the real tree line: OSM gives a run's centerline but rarely its width,
  // and the canopy data shows exactly where the forest was cut. Grow each run outward up
  // to 35 m over open snow and stop at the trees. Groomed runs also get a tree-free core.
  let groomedCore = null;
  if (treesLL && treesLL.n) {
    const core = ctx.getImageData(0, 0, W, H); const cd = core.data;
    const mk = () => { const c = new OffscreenCanvas(W, H); const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.lineCap = 'round'; g.lineJoin = 'round'; return [c, g]; };
    const [wcv, wctx] = mk(); const [gcv, gctx] = mk();
    for (const r of data.runs) {
      const d = DIFF[r.d] || 0; const pts = r.c.map(([lon, lat]) => px(lon, lat)); if (pts.length < 2) continue;
      wctx.lineWidth = 56 * sx;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1]; const [bx, by] = pts[i];
        let ang = Math.atan2(by - ay, bx - ax); if (ang < 0) ang += Math.PI; if (ang >= Math.PI) ang -= Math.PI;
        wctx.strokeStyle = `rgb(255,${d * 60},${Math.round(ang / Math.PI * 255)})`; wctx.beginPath(); wctx.moveTo(ax, ay); wctx.lineTo(bx, by); wctx.stroke();
      }
      const groomed = r.gr === 'classic' || (!r.gr && (r.d === 'easy' || r.d === 'intermediate' || r.d === 'novice'));
      if (groomed) { gctx.lineWidth = 16 * sx; gctx.strokeStyle = '#fff'; gctx.beginPath(); pts.forEach(([x, y], i) => (i ? gctx.lineTo(x, y) : gctx.moveTo(x, y))); gctx.stroke(); }
    }
    const wd = wctx.getImageData(0, 0, W, H).data; const gd = gctx.getImageData(0, 0, W, H).data;
    groomedCore = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) groomedCore[i] = gd[i * 4] > 127 ? 1 : 0;
    const occ = new Uint8Array(W * H);
    for (let t = 0; t < treesLL.n; t++) {
      const [x, z] = frame.fromLonLat(treesLL.lon[t], treesLL.lat[t]);
      const cx = (x - X0) * sx; const cy = (z - Z0) * sz; const ci = cx | 0; const cj = cy | 0;
      if (ci < 0 || cj < 0 || ci >= W || cj >= H || !wd[(cj * W + ci) * 4]) continue;
      if (groomedCore[cj * W + ci]) continue; // a tree in a groomed core is canopy bleed, not forest edge
      const rr = (1.3 + treesLL.h[t] * 0.1) * sx; const R2 = rr * rr; const rI = Math.ceil(rr);
      for (let j = -rI; j <= rI; j++) for (let i = -rI; i <= rI; i++) if (i * i + j * j <= R2) { const a = ci + i; const b = cj + j; if (a >= 0 && b >= 0 && a < W && b < H) occ[b * W + a] = 1; }
    }
    for (let i = 0; i < W * H; i++) {
      if (cd[i * 4] > 0 || !wd[i * 4] || occ[i]) continue;
      cd[i * 4] = 255; cd[i * 4 + 1] = wd[i * 4 + 1]; cd[i * 4 + 2] = wd[i * 4 + 2]; cd[i * 4 + 3] = 255;
    }
    ctx.putImageData(core, 0, 0);
  }
  return { canvas: cv, uMin: frame.uMin, uMax: frame.uMax, vMin: frame.vMin, vMax: frame.vMax, W, H,
    inGroomedCore(x, z) { if (!groomedCore) return false; const i = Math.floor((x - X0) * sx); const j = Math.floor((z - Z0) * sz); return i >= 0 && j >= 0 && i < W && j < H && groomedCore[j * W + i] === 1; },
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
