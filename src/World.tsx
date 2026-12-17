import { useFrame } from '@react-three/fiber'
import { SpawnPoint } from '@xrift/world-components'
import { AmbientAudio } from './components/AmbientAudio.tsx'
import { BeachProps } from './components/BeachProps.tsx'
import { Crabs } from './components/Crabs.tsx'
import { Island } from './components/Island.tsx'
import { Ocean } from './components/Ocean.tsx'
import { Palms } from './components/Palms.tsx'
import { Sky } from './components/Sky.tsx'
import { Vegetation } from './components/Vegetation.tsx'
import { Wildlife } from './components/Wildlife.tsx'
import { SPAWN, islandHeight } from './world/terrain.ts'
import { sharedUniforms } from './world/uniforms.ts'

export interface WorldProps {
  position?: [number, number, number]
  scale?: number
}

export const World: React.FC<WorldProps> = ({ position = [0, 0, 0], scale = 1 }) => {
  useFrame(({ clock }) => {
    sharedUniforms.uTime.value = clock.elapsedTime
  })

  const spawnY = islandHeight(SPAWN.x, SPAWN.z)

  return (
    <group position={position} scale={scale}>
      <Sky />
      <Island />
      <Ocean />
      <Palms />
      <Vegetation />
      <BeachProps />
      <Crabs />
      <Wildlife />
      <AmbientAudio />

      <group position={[SPAWN.x, spawnY, SPAWN.z]}>
        <SpawnPoint yaw={SPAWN.yaw} />
      </group>
    </group>
  )
}
