import { CylinderCollider, RigidBody } from '@react-three/rapier'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import {
  FALLEN_COCONUT,
  buildPalmWorldData,
  createCoconutGeometry,
} from '../world/palmGeometry.ts'
import { createBarkTextures } from '../world/textures.ts'
import { createWindDepthMaterial, patchWindMaterial } from '../world/wind.ts'
import { ContactShadow } from './ContactShadow.tsx'

/**
 * Coconut palm grove for the southern islet.
 *
 * All 13 palms are merged into two world-space meshes (one for the trunks,
 * one for the wind-animated fronds) plus a single InstancedMesh for the
 * coconuts and the fallen coconut beside the hero palm, so the whole grove
 * costs four draw calls in the main pass.
 */
export const Palms: React.FC = () => {
  const data = useMemo(() => buildPalmWorldData(), [])
  const bark = useMemo(() => createBarkTextures(), [])
  const coconutGeometry = useMemo(() => createCoconutGeometry(), [])
  const instancedRef = useRef<THREE.InstancedMesh>(null)

  const trunkMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        map: bark.map,
        bumpMap: bark.bumpMap,
        bumpScale: 0.03,
        roughness: 0.9,
        metalness: 0,
        vertexColors: true,
      }),
    [bark],
  )

  const leafMaterial = useMemo(() => {
    const material = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.72,
      metalness: 0,
      side: THREE.DoubleSide,
      vertexColors: true,
    })
    return patchWindMaterial(material)
  }, [])

  const leafDepthMaterial = useMemo(() => {
    const material = createWindDepthMaterial()
    material.side = THREE.DoubleSide
    return material
  }, [])

  const coconutMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.68,
        metalness: 0,
        vertexColors: true,
      }),
    [],
  )

  useEffect(
    () => () => {
      data.trunkGeometry.dispose()
      data.frondGeometry.dispose()
      coconutGeometry.dispose()
      bark.map.dispose()
      bark.bumpMap.dispose()
      trunkMaterial.dispose()
      leafMaterial.dispose()
      leafDepthMaterial.dispose()
      coconutMaterial.dispose()
    },
    [
      data,
      coconutGeometry,
      bark,
      trunkMaterial,
      leafMaterial,
      leafDepthMaterial,
      coconutMaterial,
    ],
  )

  useLayoutEffect(() => {
    const mesh = instancedRef.current
    if (!mesh) return
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    data.coconuts.forEach((coconut, index) => {
      dummy.position.set(coconut.position[0], coconut.position[1], coconut.position[2])
      dummy.quaternion.set(
        coconut.quaternion[0],
        coconut.quaternion[1],
        coconut.quaternion[2],
        coconut.quaternion[3],
      )
      dummy.scale.set(coconut.scale[0], coconut.scale[1], coconut.scale[2])
      dummy.updateMatrix()
      mesh.setMatrixAt(index, dummy.matrix)
      color.setRGB(coconut.color[0], coconut.color[1], coconut.color[2])
      mesh.setColorAt(index, color)
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [data])

  return (
    <group name="palms">
      {data.colliders.map((collider) => (
        <RigidBody
          key={collider.id}
          type="fixed"
          colliders={false}
          position={collider.base}
        >
          <CylinderCollider args={[collider.halfHeight, collider.radius]} position={collider.offset} />
        </RigidBody>
      ))}

      <mesh
        name="palm-trunks"
        geometry={data.trunkGeometry}
        material={trunkMaterial}
        castShadow
        receiveShadow
      />

      <mesh
        name="palm-fronds"
        geometry={data.frondGeometry}
        material={leafMaterial}
        customDepthMaterial={leafDepthMaterial}
        castShadow
      />

      <instancedMesh
        ref={instancedRef}
        name="palm-coconuts"
        args={[coconutGeometry, coconutMaterial, data.coconuts.length]}
        castShadow
        receiveShadow
        frustumCulled={false}
      />

      <ContactShadow
        x={FALLEN_COCONUT.x}
        z={FALLEN_COCONUT.z}
        radius={0.13}
        y={FALLEN_COCONUT.y}
      />
    </group>
  )
}
