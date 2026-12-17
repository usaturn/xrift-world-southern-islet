import { NOISE_GLSL } from './common.ts'
import { SWASH_GLSL } from '../swash.ts'

export const OCEAN_VERTEX = /* glsl */ `
attribute float aBed;
uniform float uTime;
varying vec3 vWorld;
varying float vBed;
varying float vSwashBlend;

${SWASH_GLSL}

float waveComponent(vec2 p, float t, vec2 dir, float k, float w, float amp, float phase) {
  return amp * sin(dot(p, dir) * k - t * w + phase);
}

float openWaveHeight(vec2 p, float t) {
  vec2 d1 = normalize(vec2(-0.34, -1.0));
  vec2 d2 = normalize(vec2(0.55, -0.83));
  vec2 d3 = normalize(vec2(-0.8, -0.6));
  vec2 d4 = normalize(vec2(0.2, -1.0));
  float h = 0.0;
  h += waveComponent(p, t, d1, 0.45, 2.10, 0.205, 0.0);
  h += waveComponent(p, t, d2, 0.74, 2.66, 0.115, 1.3);
  h += waveComponent(p, t, d3, 1.19, 3.42, 0.058, 2.1);
  h += waveComponent(p, t, d4, 2.10, 4.50, 0.028, 0.7);
  return h;
}

void main() {
  vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
  vec2 p = wp.xz;
  float bed = aBed;

  float shoal = smoothstep(-4.0, -0.4, bed);
  float farAtten = 1.0 - smoothstep(140.0, 320.0, length(p));
  float openH = openWaveHeight(p, uTime) * mix(0.62, 1.12, shoal) * farAtten + 0.015;
  float swash = siSwashLevel(p, uTime);

  float blend = smoothstep(-1.35, -0.08, bed);
  float y = mix(openH, swash, blend);
  y += blend * 0.007 * sin(p.x * 4.3 + p.y * 3.1 + uTime * 2.4);

  wp.y = y;
  vWorld = wp;
  vBed = bed;
  vSwashBlend = blend;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`

export const OCEAN_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uLagoon;
uniform vec3 uShallow;
uniform vec3 uVeryShallow;
uniform vec3 uFoam;
uniform vec3 uFoamShade;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizon;
uniform vec3 uSunTint;
uniform vec3 uFog;

varying vec3 vWorld;
varying float vBed;
varying float vSwashBlend;

${NOISE_GLSL}
${SWASH_GLSL}

vec2 waveGradient(vec2 p, float t, float calm) {
  vec2 d1 = normalize(vec2(-0.34, -1.0));
  vec2 d2 = normalize(vec2(0.55, -0.83));
  vec2 d3 = normalize(vec2(-0.8, -0.6));
  vec2 d4 = normalize(vec2(0.2, -1.0));

  vec2 g = vec2(0.0);
  g += d1 * (0.205 * 0.45) * cos(dot(p, d1) * 0.45 - t * 2.10);
  g += d2 * (0.115 * 0.74) * cos(dot(p, d2) * 0.74 - t * 2.66 + 1.3);
  g += d3 * (0.058 * 1.19) * cos(dot(p, d3) * 1.19 - t * 3.42 + 2.1);
  g += d4 * (0.028 * 2.10) * cos(dot(p, d4) * 2.10 - t * 4.50 + 0.7);

  // Fine wind ripples for glitter and surface texture.
  vec2 r1 = normalize(vec2(0.9, 0.35));
  vec2 r2 = normalize(vec2(-0.4, 0.9));
  vec2 r3 = normalize(vec2(0.75, -0.65));
  g += r1 * (0.016 * 2.7) * cos(dot(p, r1) * 2.7 - t * 4.4 + siNoise(p * 0.4) * 2.0);
  g += r2 * (0.009 * 4.2) * cos(dot(p, r2) * 4.2 - t * 5.6 + 1.1);
  g += r3 * (0.0055 * 6.1) * cos(dot(p, r3) * 6.1 - t * 7.0 + 2.4);

  // Slight noise-driven perturbation.
  vec2 q = p * 2.6 + vec2(t * 0.18, -t * 0.11);
  float n0 = siNoise(q);
  float nx = siNoise(q + vec2(0.3, 0.0));
  float nz = siNoise(q + vec2(0.0, 0.3));
  g += vec2(nx - n0, nz - n0) * 0.11;

  return g * calm;
}

void main() {
  vec2 p = vWorld.xz;
  float t = uTime;
  float depth = vWorld.y - vBed;
  if (depth < -0.004) discard;
  depth = max(depth, 0.0);

  float camDist = length(cameraPosition - vWorld);
  float calm = mix(1.0, 0.42, vSwashBlend);
  calm *= mix(0.35, 1.0, smoothstep(0.0, 0.10, depth));
  calm *= 1.0 - smoothstep(90.0, 300.0, camDist) * 0.92;
  vec2 g = waveGradient(p, t, calm);
  vec3 N = normalize(vec3(-g.x, 1.0, -g.y));

  vec3 V = normalize(cameraPosition - vWorld);
  float ndv = max(dot(N, V), 0.0);
  float fresnel = 0.02 + 0.82 * pow(1.0 - ndv, 5.0);

  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.02;
  vec3 refl = siSkyBase(R, uSunDir, uSkyZenith, uSkyMid, uSkyHorizon, uSunTint);
  // Soft cloud reflections.
  float cloudRefl = smoothstep(0.50, 0.70, siFbm(R.xz / (max(R.y, 0.0) + 0.24) * 1.5 + vec2(t * 0.004, 0.0)));
  refl = mix(refl, vec3(0.95, 0.97, 1.0), cloudRefl * 0.24 * (1.0 - smoothstep(120.0, 420.0, length(cameraPosition - vWorld))));

  // Water body colour by depth.
  vec3 body = mix(uVeryShallow, uShallow, smoothstep(0.0, 0.22, depth));
  body = mix(body, uLagoon, smoothstep(0.18, 1.25, depth));
  body = mix(body, uMid, smoothstep(1.15, 4.5, depth));
  body = mix(body, uDeep, smoothstep(4.0, 10.0, depth));

  vec3 H = normalize(V + uSunDir);
  float ndh = max(dot(N, H), 0.0);
  float spec = pow(ndh, 260.0) * 5.0 + pow(ndh, 42.0) * 0.18;

  // Foam.
  float foamNoise = siFbm(p * 1.55 + vec2(t * 0.10, -t * 0.07));
  float foamFine = siNoise(p * 5.2 + vec2(t * 0.32, t * 0.18));

  float edgeBand = 1.0 - smoothstep(0.0, 0.085, depth);
  float edgeLace = smoothstep(0.30, 0.62, foamNoise * 0.72 + foamFine * 0.34);
  float edgeFoam = edgeBand * (0.28 + 0.72 * edgeLace);

  vec2 shoreDir = normalize(vec2(-0.34, -1.0));
  float linePhase = dot(p, shoreDir) * 0.68 - t * 1.16 + siFbm(p * 0.3 + 4.0) * 2.3;
  float lines = smoothstep(0.7, 0.97, 0.5 + 0.5 * sin(linePhase));
  float lineDepth = (1.0 - smoothstep(0.2, 1.15, depth)) * smoothstep(-1.2, -0.15, vBed);
  float breakers = lines * lineDepth * (0.45 + 0.55 * smoothstep(0.25, 0.68, foamNoise + foamFine * 0.25));

  float crest = smoothstep(0.20, 0.34, vWorld.y) * (1.0 - vSwashBlend) * smoothstep(0.25, 0.72, foamNoise + foamFine * 0.2);
  float foam = clamp(edgeFoam * 0.9 + breakers * 0.86 + crest * 0.5, 0.0, 1.0);

  vec3 foamColor = mix(uFoamShade, uFoam, 0.55 + 0.45 * max(dot(N, uSunDir), 0.0));
  foamColor *= 0.92 + 0.12 * foamFine;

  vec3 col = mix(body, refl, fresnel);
  col += uSunTint * spec;
  col = mix(col, foamColor, foam);

  float alpha = 1.0 - exp(-depth * 0.92);
  alpha = clamp(alpha * (1.0 - fresnel * 0.35) + fresnel * 0.72, 0.0, 1.0);
  alpha = max(alpha, foam);
  alpha = max(alpha, smoothstep(0.62, 0.9, cloudRefl) * fresnel);

  float fogFactor = 1.0 - exp(-pow(camDist * 0.0019, 2.0));
  col = mix(col, uFog, fogFactor);
  alpha = max(alpha, fogFactor * 0.96);

  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`
