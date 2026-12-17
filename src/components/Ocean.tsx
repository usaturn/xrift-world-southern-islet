import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { COLORS, WORLD_CONFIG } from '../constants.ts'
import { OCEAN_FRAGMENT, OCEAN_VERTEX } from '../world/shaders/ocean.ts'
import { islandHeight } from '../world/terrain.ts'
import { sharedUniforms } from '../world/uniforms.ts'
import { TAU } from '../world/noise.ts'

function buildOceanGeometry(): THREE.BufferGeometry {
  const angular = 168
  const radii: number[] = []
  for (let r = 0.45; r < 42; r += 0.55) radii.push(r)
  for (let r = 42; r < 92; r += 3.5) radii.push(r)
  const outerSteps = 28
  for (let i = 1; i <= outerSteps; i++) {
    radii.push(92 * Math.pow(WORLD_CONFIG.oceanRadius / 92, i / outerSteps))
  }

  const ringCount = radii.length
  const vertexCount = ringCount * angular
  const positions = new Float32Array(vertexCount * 3)
  const beds = new Float32Array(vertexCount)

  let vi = 0
  for (let i = 0; i < ringCount; i++) {
    const r = radii[i]
    for (let j = 0; j < angular; j++) {
      const theta = (j / angular) * TAU
      const x = Math.cos(theta) * r
      const z = Math.sin(theta) * r
      positions[vi * 3] = x
      positions[vi * 3 + 1] = 0
      positions[vi * 3 + 2] = z
      beds[vi] = islandHeight(x, z)
      vi++
    }
  }

  const indexCount = (ringCount - 1) * angular * 6
  const indices = new Uint32Array(indexCount)
  let ii = 0
  for (let i = 0; i < ringCount - 1; i++) {
    for (let j = 0; j < angular; j++) {
      const jn = (j + 1) % angular
      const a = i * angular + j
      const b = i * angular + jn
      const c = (i + 1) * angular + j
      const d = (i + 1) * angular + jn
      indices[ii++] = a
      indices[ii++] = b
      indices[ii++] = c
      indices[ii++] = b
      indices[ii++] = d
      indices[ii++] = c
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aBed', new THREE.BufferAttribute(beds, 1))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), WORLD_CONFIG.oceanRadius + 5)
  return geometry
}

export const Ocean: React.FC = () => {
  const geometry = useMemo(() => buildOceanGeometry(), [])
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: OCEAN_VERTEX,
        fragmentShader: OCEAN_FRAGMENT,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.FrontSide,
        fog: false,
        uniforms: {
          uTime: sharedUniforms.uTime,
          uSunDir: sharedUniforms.uSunDir,
          uDeep: { value: new THREE.Color(COLORS.deepSea) },
          uMid: { value: new THREE.Color(COLORS.midSea) },
          uLagoon: { value: new THREE.Color(COLORS.lagoonSea) },
          uShallow: { value: new THREE.Color(COLORS.shallowSea) },
          uVeryShallow: { value: new THREE.Color(COLORS.veryShallowSea) },
          uFoam: { value: new THREE.Color(COLORS.foam) },
          uFoamShade: { value: new THREE.Color(COLORS.foamShade) },
          uSkyZenith: { value: new THREE.Color(COLORS.skyZenith) },
          uSkyMid: { value: new THREE.Color(COLORS.skyMid) },
          uSkyHorizon: { value: new THREE.Color(COLORS.skyHorizon) },
          uSunTint: { value: new THREE.Color(COLORS.sunTint) },
          uFog: { value: new THREE.Color(COLORS.fog) },
        },
      }),
    [],
  )

  useEffect(
    () => () => {
      geometry.dispose()
      material.dispose()
    },
    [geometry, material],
  )

  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={2} />
}
