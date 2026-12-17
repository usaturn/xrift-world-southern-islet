/**
 * Beach props: rock headland and tide pool, east reef rocks, driftwood,
 * shells and beach finds, sea glass, pebbles, coral, and message bottles.
 *
 * All geometry is procedural and deterministic. Static meshes are merged or
 * instanced to keep draw calls low; only two bottles animate and are driven
 * from the shared swash model.
 */
import { useFrame } from '@react-three/fiber'
import { CapsuleCollider, CuboidCollider, RigidBody } from '@react-three/rapier'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { createRockTextures, createWoodTextures } from '../world/textures.ts'
import { ContactShadow } from './ContactShadow.tsx'
import { buildBottles, updateBottles, type BottleRuntime } from './beach/bottles.ts'
import { buildDriftwood, type DriftwoodCollider } from './beach/driftwood.ts'
import { buildRocks, type RockCollider } from './beach/rocks.ts'
import type { ContactShadowSpec } from './beach/scatter.ts'
import { buildShells } from './beach/shells.ts'

interface BeachScene {
  group: THREE.Group
  shadows: ContactShadowSpec[]
  rockColliders: RockCollider[]
  driftwoodCollider: DriftwoodCollider
  bottles: BottleRuntime
  dispose: () => void
}

function buildBeachScene(): BeachScene {
  const rockTextures = createRockTextures()
  const woodTextures = createWoodTextures()
  // Break up tiling across merged rock meshes.
  rockTextures.map.repeat.set(2.2, 2.2)
  rockTextures.bumpMap.repeat.set(2.2, 2.2)

  const rocks = buildRocks(rockTextures)
  const driftwood = buildDriftwood(woodTextures)
  const shells = buildShells()
  const bottles = buildBottles()

  const group = new THREE.Group()
  group.name = 'BeachProps'
  group.add(rocks.group, driftwood.mesh, shells.group, bottles.group)

  const disposers: { dispose(): void }[] = [
    ...rocks.disposal,
    ...driftwood.disposal,
    ...shells.disposal,
    ...bottles.disposal,
    rockTextures.map,
    rockTextures.bumpMap,
    woodTextures.map,
    woodTextures.bumpMap,
  ]
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const item of disposers) item.dispose()
  }

  const shadows: ContactShadowSpec[] = [...rocks.shadows, ...driftwood.shadows, ...shells.shadows, ...bottles.shadows]
  const rockColliders = [...rocks.colliders]

  return {
    group,
    shadows,
    rockColliders,
    driftwoodCollider: driftwood.collider,
    bottles: bottles.runtime,
    dispose,
  }
}

export const BeachProps: React.FC = () => {
  const scene = useMemo(() => buildBeachScene(), [])

  useEffect(() => () => scene.dispose(), [scene])

  useFrame((state) => {
    updateBottles(scene.bottles, state.clock.elapsedTime)
  })

  const log = scene.driftwoodCollider

  return (
    <>
      <primitive object={scene.group} />

      <RigidBody type="fixed" colliders={false} friction={0.9} restitution={0}>
        {scene.rockColliders.map((c, i) => (
          <CuboidCollider
            key={`beach-rock-${i}`}
            args={c.halfExtents}
            position={c.position}
            quaternion={c.quaternion}
            friction={0.9}
          />
        ))}
        <CapsuleCollider
          args={[log.halfHeight, log.radius]}
          position={log.position}
          quaternion={log.quaternion}
          friction={0.8}
        />
      </RigidBody>

      {scene.shadows.map((s, i) => (
        <ContactShadow key={`beach-shadow-${i}`} x={s.x} z={s.z} radius={s.radius} y={s.y} />
      ))}
    </>
  )
}
