// Shared atmosphere: height-based aerial perspective (distant ridges fade into
// blue haze, a warm glow toward the sun) used by every custom material, so the
// terrain, trees, runs and town all sit in the same air.
import { THREE } from './vendor.js';

export const atmo = {
  uCam: { value: new THREE.Vector3() },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uHaze: { value: new THREE.Color(0.62, 0.72, 0.86) },
  uSunTint: { value: new THREE.Color(1.0, 0.82, 0.62) },
  uDensity: { value: 0.00006 },
  uFalloff: { value: 0.00045 },
  uBase: { value: 2600 },
};

export const ATMO_GLSL = /* glsl */`
  uniform vec3 uCam, uSunDir, uHaze, uSunTint;
  uniform float uDensity, uFalloff, uBase;
  vec3 applyAtmo(vec3 col, vec3 wp) {
    vec3 d = wp - uCam;
    float dist = length(d);
    vec3 rd = d / max(dist, 1e-3);
    float ry = abs(rd.y) < 1e-4 ? 1e-4 : rd.y;
    float h0 = max(uCam.y - uBase, 0.);
    // integral of exp(-h * falloff) along the view ray (Quilez height fog)
    float amt = uDensity / uFalloff * exp(-h0 * uFalloff) * (1. - exp(-dist * ry * uFalloff)) / ry;
    amt = max(amt, 0.);
    float sunAmt = pow(max(dot(rd, uSunDir), 0.), 6.);
    vec3 fogCol = mix(uHaze, uSunTint, sunAmt * .65);
    return mix(col, fogCol, 1. - exp(-amt));
  }`;

/** Patch a built-in material so its fog step uses applyAtmo. Needs vWPos (added here). */
export function withAtmo(material, extra) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (sh, r) => {
    Object.assign(sh.uniforms, atmo);
    if (!sh.vertexShader.includes('varying vec3 vWPos')) {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.)).xyz;\n#ifdef USE_INSTANCING\nvWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;\n#endif');
    }
    if (!sh.fragmentShader.includes('varying vec3 vWPos')) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${ATMO_GLSL}`)
      .replace('#include <fog_fragment>', 'gl_FragColor.rgb = applyAtmo(gl_FragColor.rgb, vWPos);');
    if (extra) extra(sh, r);
    if (prev) prev(sh, r);
  };
  material.customProgramCacheKey = () => `atmo-${material.uuid}`;
  return material;
}
