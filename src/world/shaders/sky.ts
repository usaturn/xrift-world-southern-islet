import { NOISE_GLSL } from './common.ts'

export const SKY_VERTEX = /* glsl */ `
varying vec3 vSkyDir;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vSkyDir = worldPos.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`

export const SKY_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizon;
uniform vec3 uSunTint;
uniform vec3 uFog;
uniform vec3 uCloudBright;
uniform vec3 uCloudShade;

varying vec3 vSkyDir;

${NOISE_GLSL}

const float CLOUD_SCALE = 1.0 / 330.0;
const float WIND_SPEED = 1.4;

float gauss(float x, float sigma) {
  float t = x / sigma;
  return exp(-0.5 * t * t);
}

// Hand-placed cloud clusters so the opening view has hero cumulus.
float cloudBias(float az, float el) {
  float a = degrees(az);
  float e = degrees(el);
  // Keep the zenith mostly clear deep blue.
  float clearHigh = 1.0 - smoothstep(32.0, 52.0, e);
  float bias = 0.0;
  // Hero cumulus ahead of the spawn view, around azimuth 250°, elevation 14°.
  bias += 0.95 * gauss(a - 252.0, 15.0) * gauss(e - 14.5, 6.0);
  // Cloud bank left of it, low over the lagoon (sun sits higher at az 235°, el 46°).
  bias += 0.78 * gauss(a - 209.0, 11.0) * gauss(e - 11.5, 3.8);
  // Cumulus above the palms and hill on the right.
  bias += 0.72 * gauss(a - 300.0, 14.0) * gauss(e - 16.0, 5.8);
  // Sparse scattered clouds elsewhere in the sky.
  bias += 0.20 * gauss(a + 55.0, 22.0) * gauss(e - 13.0, 5.5);
  bias += 0.18 * gauss(a + 130.0, 22.0) * gauss(e - 12.0, 5.0);
  bias += 0.16 * gauss(a - 170.0, 20.0) * gauss(e - 15.0, 5.0);
  return bias * clearHigh;
}

float cloudField(vec2 q) {
  vec2 warp = vec2(
    siFbm(q * 0.34 + vec2(11.2, 3.7)),
    siFbm(q * 0.34 + vec2(-7.4, 5.1))
  ) - 0.5;
  return siFbm5(q + warp * 0.62);
}

void main() {
  vec3 dir = normalize(vSkyDir);
  float elev = dir.y;

  if (elev <= 0.0) {
    vec3 below = mix(uSkyHorizon, uFog, 1.0 - smoothstep(-0.12, 0.0, elev));
    gl_FragColor = vec4(below, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  // Clear-sky gradient: pale horizon, mid sky, deep zenith blue.
  float e = pow(clamp(elev, 0.0, 1.0), 0.55);
  vec3 col = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.58, e));
  col = mix(col, uSkyZenith, smoothstep(0.42, 1.0, e));

  float sd = max(dot(dir, uSunDir), 0.0);
  col += uSunTint * pow(sd, 2.0) * 0.035;
  col += uSunTint * pow(sd, 8.0) * 0.16;
  col += uSunTint * pow(sd, 48.0) * 0.5;
  float disc = smoothstep(0.99965, 0.99990, dot(dir, uSunDir));
  col += vec3(38.0, 34.0, 26.0) * disc;

  // Cumulus layer, projected onto a plane at 900 m altitude.
  if (elev > 0.025) {
    float az = atan(dir.x, -dir.z + 1e-5);
    float el = asin(clamp(elev, 0.0, 1.0));
    float windU = uTime * WIND_SPEED;
    vec2 q0 = dir.xz / (max(elev, 0.02) + 0.08) * 900.0 * CLOUD_SCALE + vec2(0.45, -0.89) * windU * CLOUD_SCALE;

    float hero = cloudBias(az, el);
    float base0 = siFbm(q0);
    float field = base0 + hero;

    // Skip cloud detail on clear blue sky.
    if (field > 0.48) {
      float q = cloudField(q0 + vec2(0.0005 * uTime, -0.0003 * uTime));
      float billow = abs(2.0 * siNoise(q0 * 2.7 + vec2(3.1, 8.4)) - 1.0);
      float erode = siNoise(q0 * 5.2 + vec2(-2.0, 4.1));
      float clouds = q + hero + billow * 0.10 + (erode - 0.5) * 0.05;
      float density = smoothstep(0.665, 0.745, clouds);
      density = density * density * (3.0 - 2.0 * density);

      // Self-shadowing: sample upstream towards the sun.
      vec2 sunFlat = normalize(uSunDir.xz + vec2(0.0001));
      float s1 = siFbm(q0 + sunFlat * 0.32);
      float s2 = siFbm(q0 + sunFlat * 0.9);
      float sunSide = s1 * 0.62 + s2 * 0.38;
      float lit = clamp(0.44 + (base0 - sunSide) * 4.4 + billow * 0.16, 0.0, 1.0);

      vec3 cloudCol = mix(uCloudShade, uCloudBright, lit);
      cloudCol += uSunTint * pow(sd, 6.0) * 0.3 * (1.0 - density * 0.35);

      float horizonFade = smoothstep(0.075, 0.22, elev);
      float alpha = clamp(density * horizonFade, 0.0, 1.0);
      col = mix(col, cloudCol, alpha);
    }
  }

  // Warm haze hugging the horizon, matching the ocean fog colour.
  float haze = pow(1.0 - clamp(elev, 0.0, 1.0), 9.0);
  col = mix(col, uFog, haze * 0.38);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`
