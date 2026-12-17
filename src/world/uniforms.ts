import * as THREE from 'three'
import { SUN_DIRECTION } from '../constants.ts'

/** Uniforms shared by every animated shader; updated once per frame. */
export const sharedUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(...SUN_DIRECTION).normalize() },
  uWindDir: { value: new THREE.Vector3(0.45, 0.0, -0.89).normalize() },
  uWindStrength: { value: 1.0 },
}
