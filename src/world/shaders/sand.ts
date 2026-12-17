import * as THREE from 'three'
import { COLORS } from '../../constants.ts'
import { SWASH_GLSL } from '../swash.ts'
import { sharedUniforms } from '../uniforms.ts'
import { NOISE_GLSL } from './common.ts'

/**
 * Patch a MeshStandardMaterial into the procedural coral-sand surface.
 * Wetness follows the same swash model as the ocean, so the sand darkens and
 * becomes glossy exactly where the water reaches it.
 */
export function createSandMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.92,
    metalness: 0,
    envMapIntensity: 0.45,
  })

  const uniforms = {
    uTime: sharedUniforms.uTime,
    uSunDir: sharedUniforms.uSunDir,
    uSandDry: { value: new THREE.Color(COLORS.sandDry) },
    uSandWarm: { value: new THREE.Color(COLORS.sandWarm) },
    uSandHalfDry: { value: new THREE.Color(COLORS.sandHalfDry) },
    uSandWet: { value: new THREE.Color(COLORS.sandWet) },
    uSandDeepWet: { value: new THREE.Color(COLORS.sandDeepWet) },
    uSandUnderwater: { value: new THREE.Color(COLORS.sandUnderwater) },
    uSoil: { value: new THREE.Color('#485a30') },
  }

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerrainPos;
varying vec3 vTerrainNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vTerrainPos = position;
vTerrainNormal = normal;`,
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSandDry;
uniform vec3 uSandWarm;
uniform vec3 uSandHalfDry;
uniform vec3 uSandWet;
uniform vec3 uSandDeepWet;
uniform vec3 uSandUnderwater;
uniform vec3 uSoil;
varying vec3 vTerrainPos;
varying vec3 vTerrainNormal;
${NOISE_GLSL}
${SWASH_GLSL}
float siWet = 0.0;
float siGloss = 0.0;
float siSubmerged = 0.0;
float siGrain = 0.5;
float siDistanceFade = 1.0;
float siFilm = 0.0;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 p = vTerrainPos.xz;
  float h = vTerrainPos.y;
  float t = uTime;
  float level = siSwashLevel(p, t);
  float maxLevel = siSwashMaxLevel(p, t);

  // Slightly irregular swash and high-water lines.
  float edgeJitter = (siFbm(p * 2.4 + 3.0) - 0.5) * 0.11 + (siNoise(p * 6.0) - 0.5) * 0.025;
  float lvl = level + edgeJitter * 0.3;
  float maxLvl = maxLevel + edgeJitter;

  float submerged = 1.0 - smoothstep(lvl - 0.025, lvl + 0.012, h);
  float swashWet = 1.0 - smoothstep(lvl - 0.02, lvl + 0.065, h);
  float wetCore = 1.0 - smoothstep(maxLvl - 0.13, maxLvl + 0.03, h);
  float damp = 1.0 - smoothstep(maxLvl - 0.01, maxLvl + 0.28, h);
  float wet = clamp(max(swashWet, wetCore * 0.86), 0.0, 1.0);

  float macro = siFbm(p * 0.16 + 2.0);
  float mid = siFbm(p * 0.75 - 4.0);
  float grain = siNoise(p * 42.0) * 0.5 + siNoise(p * 17.0) * 0.5;
  float distFade = 1.0 - smoothstep(7.0, 24.0, length(vViewPosition));

  siWet = wet;
  siSubmerged = submerged;
  siGrain = grain;
  siDistanceFade = distFade;

  // Dry coral sand: warm ivory with subtle variation.
  vec3 dry = mix(uSandWarm, uSandDry, smoothstep(0.25, 0.8, macro * 0.65 + mid * 0.35));

  // Darker mineral streaks running along the shore.
  float streakPhase = length(p) * 1.15 + siFbm(p * 0.25 + 4.0) * 2.2;
  float streak = smoothstep(0.72, 0.94, 0.5 + 0.5 * sin(streakPhase));
  dry *= 1.0 - streak * 0.065 * smoothstep(0.42, 0.9, h) * (1.0 - wetCore);

  // Fine shell chips and mineral grains, kept subtle to avoid a snowy look.
  float fleck = step(0.986, siHash12(floor(p * 95.0)));
  float darkGrain = step(0.977, siHash12(floor(p * 73.0) + 17.0));
  dry = mix(dry, vec3(0.95, 0.92, 0.83), fleck * 0.34 * distFade);
  dry = mix(dry, dry * 0.68, darkGrain * 0.42 * distFade);
  dry += (grain - 0.5) * 0.04 * distFade;
  dry = mix(uSandDry * 0.96, dry, 0.62 + 0.38 * distFade);

  // Humus and low ground cover on the hill behind the dunes.
  float inlandMask = smoothstep(1.35, 2.35, h + (siFbm(p * 0.22 + 5.0) - 0.5) * 0.85);
  vec3 soil = mix(uSoil, uSoil * 0.68, siFbm(p * 0.7 + 1.3));
  dry = mix(dry, soil, inlandMask * 0.9 * (1.0 - wetCore));

  // Dark wrack line just above the highest swash.
  float wrackH = 0.70 + (siFbm(p * 0.28 + 7.0) - 0.5) * 0.18;
  float wrackBand = 1.0 - smoothstep(0.0, 0.065, abs(h - wrackH));
  float wrackNoise = smoothstep(0.5, 0.72, siNoise(p * 8.0) * 0.55 + siFbm(p * 2.0) * 0.45);
  dry = mix(dry, vec3(0.11, 0.09, 0.055), wrackBand * wrackNoise * 0.55);

  // Damp sand darkens gradually, then the water film turns almost black.
  vec3 halfDry = uSandHalfDry * (0.9 + 0.2 * mid);
  vec3 sandCol = mix(dry, halfDry, clamp(damp, 0.0, 1.0) * 0.92);

  vec3 wetCol = mix(uSandWet, uSandDeepWet, smoothstep(0.55, 1.0, wet) * 0.68 + swashWet * 0.24);
  wetCol *= 0.76 + 0.48 * mid;
  sandCol = mix(sandCol, wetCol, smoothstep(0.0, 0.88, wet) * 0.98);

  // Underwater sand sits slightly lighter and cooler.
  float depthUnder = max(level - h, 0.0);
  sandCol = mix(sandCol, mix(sandCol, uSandUnderwater * 0.8, 0.35), submerged);

  // Animated caustics under the shallow water.
  float c1 = siFbm(p * 1.8 + vec2(t * 0.16, -t * 0.12));
  float c2 = siFbm(p * 2.6 - vec2(t * 0.11, t * 0.14) + c1 * 1.3);
  float cLines = pow(max(0.0, 1.0 - abs(c2 - 0.5) * 3.4), 4.0);
  float cMask = smoothstep(0.0, 0.035, depthUnder) * exp(-depthUnder * 0.85);
  sandCol += vec3(0.56, 0.54, 0.42) * cLines * cMask * 0.6;

  siGloss = smoothstep(0.3, 0.95, wet);
  siFilm = swashWet;

  diffuseColor.rgb = sandCol;
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.27, siGloss);
roughnessFactor = mix(roughnessFactor, 0.075 + 0.025 * (1.0 - siSubmerged), siFilm);
roughnessFactor = clamp(roughnessFactor + (siGrain - 0.5) * 0.09 * (1.0 - siGloss), 0.06, 1.0);`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
{
  vec2 p = vTerrainPos.xz;
  float r = max(length(p), 0.001);
  vec2 radial = p / r;

  // Soft shore-parallel sand ripples.
  float ripplePhase = r * 3.8 + siFbm(p * 0.25 + 1.7) * 2.8 + vTerrainPos.y * 4.0;
  float rippleAmp = 0.042 * (1.0 - siGloss * 0.88);
  vec2 g = radial * cos(ripplePhase) * rippleAmp;

  // Fine wind ripples on dry sand (perpendicular to the trade wind).
  float dryness = 1.0 - clamp(siWet * 1.8, 0.0, 1.0);
  vec2 windDir = vec2(0.94, 0.34);
  float windPhase = dot(p, windDir) * 58.0 + siNoise(p * 1.8) * 3.0;
  g += windDir * cos(windPhase) * 0.065 * dryness * siDistanceFade;

  // Fine grain bumps.
  float bumpScale = 0.024 * (1.0 - siGloss) * siDistanceFade;
  g += (vec2(siNoise(p * 23.0), siNoise(p * 23.0 + 9.0)) - 0.5) * bumpScale;

  vec3 wn = normalize(vTerrainNormal + vec3(-g.x, 0.0, -g.y));
  normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
}`,
      )
  }

  material.customProgramCacheKey = () => 'southern-islet-sand-v4'
  return material
}
