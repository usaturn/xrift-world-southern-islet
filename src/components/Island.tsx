import { CuboidCollider, RigidBody, TrimeshCollider } from '@react-three/rapier'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { WORLD_CONFIG } from '../constants.ts'
import { TAU } from '../world/noise.ts'
import { createSandMaterial } from '../world/shaders/sand.ts'
import { islandHeight, radiusForHeight } from '../world/terrain.ts'

function buildTerrainGeometry(extent: number, segments: number): THREE.BufferGeometry {
  const side = segments + 1
  const positions = new Float32Array(side * side * 3)
  const step = (extent * 2) / segments
  let vi = 0
  for (let iz = 0; iz < side; iz++) {
    const z = -extent + iz * step
    for (let ix = 0; ix < side; ix++) {
      const x = -extent + ix * step
      positions[vi * 3] = x
      positions[vi * 3 + 1] = islandHeight(x, z)
      positions[vi * 3 + 2] = z
      vi++
    }
  }

  const indices = new Uint32Array(segments * segments * 6)
  let ii = 0
  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iz * side + ix
      const b = a + 1
      const c = a + side
      const d = c + 1
      // Winding produces upward facing normals (x increases to the right, z towards viewer).
      indices[ii++] = a
      indices[ii++] = c
      indices[ii++] = b
      indices[ii++] = b
      indices[ii++] = c
      indices[ii++] = d
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

const BOUNDARY_SEGMENTS = 44

function buildBoundarySegments(): { position: [number, number, number]; rotation: [number, number, number]; halfWidth: number }[] {
  const result: { position: [number, number, number]; rotation: [number, number, number]; halfWidth: number }[] = []
  for (let i = 0; i < BOUNDARY_SEGMENTS; i++) {
    const theta = (i / BOUNDARY_SEGMENTS) * TAU
    const radius = radiusForHeight(theta, -0.95) + 0.35
    const x = Math.cos(theta) * radius
    const z = Math.sin(theta) * radius
    const halfWidth = (radius * Math.PI) / BOUNDARY_SEGMENTS + 0.7
    result.push({
      position: [x, 1.2, z],
      rotation: [0, -theta - Math.PI / 2, 0],
      halfWidth,
    })
  }
  return result
}

export const Island: React.FC = () => {
  const terrain = useMemo(
    () => buildTerrainGeometry(WORLD_CONFIG.terrainExtent, WORLD_CONFIG.terrainSegments),
    [],
  )
  const collider = useMemo(() => buildTerrainGeometry(54, 112), [])
  const colliderArrays = useMemo(
    () =>
      [
        collider.getAttribute('position').array as Float32Array,
        collider.getIndex()!.array as Uint32Array,
      ] as const,
    [collider],
  )
  const material = useMemo(() => createSandMaterial(), [])
  const boundary = useMemo(() => buildBoundarySegments(), [])

  useEffect(
    () => () => {
      terrain.dispose()
      collider.dispose()
      material.dispose()
    },
    [terrain, collider, material],
  )

  return (
    <>
      <mesh geometry={terrain} material={material} receiveShadow frustumCulled={false} />

      <RigidBody type="fixed" colliders={false} friction={1.25} restitution={0}>
        <TrimeshCollider args={[colliderArrays[0], colliderArrays[1]]} />
      </RigidBody>

      <RigidBody type="fixed" colliders={false}>
        {boundary.map((segment, i) => (
          <CuboidCollider
            key={i}
            args={[segment.halfWidth, 5, 0.6]}
            position={segment.position}
            rotation={segment.rotation}
          />
        ))}
      </RigidBody>
    </>
  )
}
