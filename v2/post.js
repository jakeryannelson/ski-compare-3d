// Post-processing: ambient occlusion, bloom, filmic tone mapping and a color
// grade that follows time of day and weather. Scaled by quality tier.
import { THREE, EffectComposer, RenderPass, GTAOPass, UnrealBloomPass, ShaderPass, OutputPass, SMAAPass } from './vendor.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uLift: { value: new THREE.Vector3(0, 0, 0) },
    uGamma: { value: new THREE.Vector3(1, 1, 1) },
    uGain: { value: new THREE.Vector3(1, 1, 1) },
    uSat: { value: 1.05 }, uContrast: { value: 1.04 }, uVignette: { value: 0.22 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform vec3 uLift, uGamma, uGain; uniform float uSat, uContrast, uVignette; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = c * uGain + uLift * (1. - c);
      c = pow(max(c, 0.), 1. / uGamma);
      float l = dot(c, vec3(.2126, .7152, .0722));
      c = mix(vec3(l), c, uSat);
      c = (c - .5) * uContrast + .5;
      vec2 d = vUv - .5; c *= 1. - uVignette * dot(d, d) * 1.6;
      gl_FragColor = vec4(clamp(c, 0., 1.), 1.);
    }`,
};

export function buildPost(renderer, scene, camera, tier) {
  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: tier.msaa }));
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.addPass(new RenderPass(scene, camera));
  let ao = null;
  if (tier.ao) {
    ao = new GTAOPass(scene, camera, size.x, size.y);
    ao.updateGtaoMaterial({ radius: 18, distanceExponent: 1.5, thickness: 6, scale: 1.0, samples: 12, distanceFallOff: 1, screenSpaceRadius: false });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    ao.blendIntensity = 0.85;
    composer.addPass(ao);
  }
  // keep HDR finite before bloom: half-float overflow (sun disc, glints) would turn into NaN and spread
  const safe = new ShaderPass({ uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); bvec3 bad = isnan(c.rgb); c.rgb = vec3(bad.x ? 0. : c.r, bad.y ? 0. : c.g, bad.z ? 0. : c.b); gl_FragColor = vec4(clamp(c.rgb, 0., 48.), 1.); }' });
  if (tier.bloom) composer.addPass(safe);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.25, 0.55, 0.92);
  if (tier.bloom) composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  if (!tier.msaa) composer.addPass(new SMAAPass());
  return {
    composer, ao, bloom, grade,
    setSize(w, h) { composer.setSize(w, h); if (ao) ao.setSize(w, h); },
    /** Blend between grade looks: day, golden, night, storm (weights sum to ~1). */
    setLook({ day = 1, golden = 0, night = 0, storm = 0 }) {
      const L = (a) => new THREE.Vector3(...a);
      const mix = (k) => {
        const looks = {
          day: { lift: [0.0, 0.004, 0.012], gamma: [1, 1, 1.01], gain: [1.0, 1.0, 1.01], sat: 1.08, con: 1.05, bloom: 0.18 },
          golden: { lift: [0.02, 0.008, 0.0], gamma: [1.04, 0.99, 0.94], gain: [1.06, 0.98, 0.9], sat: 1.12, con: 1.06, bloom: 0.35 },
          night: { lift: [0.0, 0.012, 0.035], gamma: [0.92, 0.97, 1.08], gain: [0.85, 0.92, 1.12], sat: 0.8, con: 1.1, bloom: 0.75 },
          storm: { lift: [0.03, 0.035, 0.045], gamma: [0.98, 1.0, 1.03], gain: [0.96, 0.98, 1.02], sat: 0.72, con: 0.94, bloom: 0.12 },
        };
        const w = { day, golden, night, storm }; const tot = day + golden + night + storm || 1;
        const out = { lift: [0, 0, 0], gamma: [0, 0, 0], gain: [0, 0, 0], sat: 0, con: 0, bloom: 0 };
        for (const [name, lk] of Object.entries(looks)) {
          const f = w[name] / tot;
          for (const key of ['lift', 'gamma', 'gain']) for (let i = 0; i < 3; i++) out[key][i] += lk[key][i] * f;
          out.sat += lk.sat * f; out.con += lk.con * f; out.bloom += lk.bloom * f;
        }
        return out;
      };
      const g = mix();
      grade.uniforms.uLift.value.copy(L(g.lift)); grade.uniforms.uGamma.value.copy(L(g.gamma)); grade.uniforms.uGain.value.copy(L(g.gain));
      grade.uniforms.uSat.value = g.sat; grade.uniforms.uContrast.value = g.con;
      bloom.strength = g.bloom;
    },
  };
}
