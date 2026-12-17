import * as THREE from 'three'
import { sharedUniforms } from './uniforms.ts'

const WIND_VERTEX_PARS = /* glsl */ `
attribute float aWind;
attribute float aPhase;
uniform float uTime;
uniform vec3 uWindDir;
uniform float uWindStrength;
`

const WIND_VERTEX_BODY = /* glsl */ `
{
  float siWindPhase = aPhase * 6.2831853;
  vec2 siOrigin = modelMatrix[3].xz;
  float siGustWave = sin(
    uTime * 0.62 - dot(position.xz + siOrigin, vec2(0.45, -0.89)) * 0.19 + siWindPhase * 0.35
  );
  float siGust = 0.62 + 0.38 * siGustWave * siGustWave;
  float siSway =
    sin(uTime * 1.1 + siWindPhase + position.y * 0.3) * 0.55 +
    sin(uTime * 1.95 + siWindPhase * 2.1) * 0.25;
  float siFlutter = sin(
    uTime * 4.6 + siWindPhase * 5.0 + position.x * 3.2 + position.z * 2.6 + position.y * 4.1
  );
  float siW = aWind;
  vec3 siOff = uWindDir * (siSway * 0.10 * siW * siGust * uWindStrength);
  siOff.y += (siFlutter * 0.022 - abs(siSway) * 0.03) * siW * siGust * uWindStrength;
  transformed += siOff;
}
`

function patchVertexShader(vertexShader: string): string {
  return vertexShader
    .replace('#include <common>', `#include <common>\n${WIND_VERTEX_PARS}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WIND_VERTEX_BODY}`)
}

/**
 * Add wind-driven vertex motion to a lit standard/physical material.
 * The geometry must carry `aWind` (bend weight) and `aPhase` (0..1) attributes.
 */
export function patchWindMaterial(material: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime
    shader.uniforms.uWindDir = sharedUniforms.uWindDir
    shader.uniforms.uWindStrength = sharedUniforms.uWindStrength
    shader.vertexShader = patchVertexShader(shader.vertexShader)
  }
  material.customProgramCacheKey = () => 'southern-islet-wind-v1'
  return material
}

/** Matching depth material so wind-animated geometry casts moving shadows. */
export function createWindDepthMaterial(): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial()
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime
    shader.uniforms.uWindDir = sharedUniforms.uWindDir
    shader.uniforms.uWindStrength = sharedUniforms.uWindStrength
    shader.vertexShader = patchVertexShader(shader.vertexShader)
  }
  material.customProgramCacheKey = () => 'southern-islet-wind-depth-v1'
  return material
}
