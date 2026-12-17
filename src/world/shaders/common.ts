/** Shared GLSL helpers injected into both custom shaders and patched standard materials. */

export const NOISE_GLSL = /* glsl */ `
float siHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 siHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float siNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = siHash12(i);
  float b = siHash12(i + vec2(1.0, 0.0));
  float c = siHash12(i + vec2(0.0, 1.0));
  float d = siHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float siFbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * siNoise(p);
    p = mat2(1.62, 1.18, -1.18, 1.62) * p + vec2(7.3, -3.1);
    amp *= 0.5;
  }
  return sum / 0.9375;
}

float siFbm5(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amp * siNoise(p);
    p = mat2(1.62, 1.18, -1.18, 1.62) * p + vec2(5.7, 2.9);
    amp *= 0.5;
  }
  return sum / 0.96875;
}

vec3 siSkyBase(vec3 dir, vec3 sunDir, vec3 zenith, vec3 mid, vec3 horizon, vec3 sunTint) {
  vec3 d = normalize(dir);
  float y = clamp(d.y, 0.0, 1.0);
  float e = pow(y, 0.55);
  vec3 col = mix(horizon, mid, smoothstep(0.0, 0.58, e));
  col = mix(col, zenith, smoothstep(0.42, 1.0, e));
  float sd = max(dot(d, sunDir), 0.0);
  col += sunTint * pow(sd, 9.0) * 0.10;
  col += sunTint * pow(sd, 220.0) * 0.7;
  return col;
}
`
