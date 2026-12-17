import { useMemo } from 'react'
import * as THREE from 'three'
import { createContactShadowTexture } from '../world/textures.ts'
import { islandHeight, terrainNormal } from '../world/terrain.ts'

export interface ContactShadowProps {
  x: number
  z: number
  /** Diameter of the soft shadow patch in metres. */
  radius: number
  y?: number
}

interface SharedResources {
  geometry: THREE.PlaneGeometry
  material: THREE.MeshBasicMaterial
  texture: THREE.CanvasTexture
}

let shared: SharedResources | null = null

function getShared(): SharedResources {
  if (!shared) {
    const texture = createContactShadowTexture()
    shared = {
      texture,
      geometry: new THREE.PlaneGeometry(1, 1),
      material: new THREE.MeshBasicMaterial({
        map: texture,
        color: '#0b0906',
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    }
  }
  return shared
}

const UP = new THREE.Vector3(0, 1, 0)
const FLAT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)

/**
 * A soft dark disc lying on the terrain that grounds small props and pale
 * shadows. Resources are shared across every instance.
 */
export const ContactShadow: React.FC<ContactShadowProps> = ({ x, z, radius, y }) => {
  const resources = useMemo(() => getShared(), [])
  const normal = useMemo(() => terrainNormal(x, z), [x, z])
  const quaternion = useMemo(() => {
    const q = new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(...normal).normalize())
    return q.multiply(FLAT)
  }, [normal])

  const groundY = y ?? islandHeight(x, z)

  return (
    <mesh
      geometry={resources.geometry}
      material={resources.material}
      position={[x + normal[0] * 0.02, groundY + normal[1] * 0.025, z + normal[2] * 0.02]}
      quaternion={quaternion}
      scale={[radius * 2, radius * 2, 1]}
      renderOrder={1}
    />
  )
}
