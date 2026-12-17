import { useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { COLORS, SUN_DIRECTION, WORLD_CONFIG } from '../constants.ts'
import { SKY_FRAGMENT, SKY_VERTEX } from '../world/shaders/sky.ts'
import { sharedUniforms } from '../world/uniforms.ts'

function makeSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uSunDir: sharedUniforms.uSunDir,
      uSkyZenith: { value: new THREE.Color(COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(COLORS.skyHorizon) },
      uSunTint: { value: new THREE.Color(COLORS.sunTint) },
      uFog: { value: new THREE.Color(COLORS.fog) },
      uCloudBright: { value: new THREE.Color().setRGB(1.45, 1.48, 1.55) },
      uCloudShade: { value: new THREE.Color('#7b94b6') },
    },
  })
}

export const Sky: React.FC = () => {
  const gl = useThree((state) => state.gl)
  const scene = useThree((state) => state.scene)

  const material = useMemo(() => makeSkyMaterial(), [])
  const geometry = useMemo(() => new THREE.SphereGeometry(WORLD_CONFIG.skyRadius, 32, 20), [])

  useEffect(() => {
    const previousToneMapping = gl.toneMapping
    const previousExposure = gl.toneMappingExposure
    const previousFog = scene.fog
    const previousEnv = scene.environment
    const previousEnvIntensity = scene.environmentIntensity

    gl.toneMapping = THREE.ACESFilmicToneMapping
    gl.toneMappingExposure = 1.05
    scene.fog = new THREE.FogExp2(COLORS.fog, 0.0019)

    // Build a sky environment for PBR reflections (wet sand, glass, shells).
    const pmrem = new THREE.PMREMGenerator(gl)
    const envScene = new THREE.Scene()
    const envMaterial = makeSkyMaterial()
    const envGeometry = new THREE.SphereGeometry(100, 48, 32)
    const envDome = new THREE.Mesh(envGeometry, envMaterial)
    envDome.frustumCulled = false
    envScene.add(envDome)
    const envTarget = pmrem.fromScene(envScene, 0.03, 0.1, 300)
    scene.environment = envTarget.texture
    scene.environmentIntensity = 0.4
    envGeometry.dispose()
    envMaterial.dispose()
    pmrem.dispose()

    return () => {
      gl.toneMapping = previousToneMapping
      gl.toneMappingExposure = previousExposure
      scene.fog = previousFog
      scene.environment = previousEnv
      scene.environmentIntensity = previousEnvIntensity
      envTarget.dispose()
    }
  }, [gl, scene])

  useEffect(
    () => () => {
      material.dispose()
      geometry.dispose()
    },
    [material, geometry],
  )

  const sunPos: [number, number, number] = [
    SUN_DIRECTION[0] * 70,
    SUN_DIRECTION[1] * 70,
    SUN_DIRECTION[2] * 70,
  ]

  return (
    <>
      <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={-10} />

      <directionalLight
        position={sunPos}
        intensity={3.1}
        color="#fff1dc"
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-near={5}
        shadow-camera-far={170}
        shadow-camera-left={-36}
        shadow-camera-right={36}
        shadow-camera-top={34}
        shadow-camera-bottom={-32}
        shadow-bias={-0.0005}
        shadow-normalBias={0.04}
        shadow-radius={2.5}
      />
      <hemisphereLight args={['#9dc9f5', '#c6ab84', 0.55]} />
    </>
  )
}
