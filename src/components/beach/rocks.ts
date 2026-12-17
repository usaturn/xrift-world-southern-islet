/**
 * Rock outcrop, tide-pool rim and east reef rocks.
 *
 * Rocks are generated deterministically, merged into three meshes (headland,
 * pool rim, wet east reef) and painted with vertex colours that darken the wet
 * band near and below the waterline, with moss/algae around the swash limit.
 */
import * as THREE from 'three'
import { fbm2, smoothstep } from '../../world/noise.ts'
import { createRockGeometry, mergeGeometries } from '../../world/geometry.ts'
import { HERO } from '../../world/layout.ts'
import { POOL, ROCK_ANGLE, islandHeight, pointAtHeight } from '../../world/terrain.ts'
import type { TexturePair } from '../../world/textures.ts'
import { type ContactShadowSpec } from './scatter.ts'

export interface RockCollider {
  halfExtents: [number, number, number]
  position: [number, number, number]
  quaternion: [number, number, number, number]
}

interface RockSpec {
  x: number
  z: number
  size: [number, number, number]
  yaw: number
  tiltX: number
  tiltZ: number
  seed: number
  detail: number
  roughness: number
  sink: number
  group: 'headland' | 'rim' | 'reef'
  collider: boolean
  shadow: boolean
}

export interface RockBuild {
  group: THREE.Group
  colliders: RockCollider[]
  shadows: ContactShadowSpec[]
  disposal: { dispose(): void }[]
  stats: { rocks: number; triangles: number; drawCalls: number }
}

/** Multiply the rock texture with a wet band, moss band and subtle variation. */
function paintRock(geometry: THREE.BufferGeometry, seed: number, wetOnly: boolean, wetBias: number): void {
  const pos = geometry.getAttribute('position')
  const nor = geometry.getAttribute('normal')
  const colors = new Float32Array(pos.count * 3)
  const c = new THREE.Color()
  const wet = new THREE.Color()
  const moss = new THREE.Color()
  // Texture is darker than white, so the wet multiplier is a strong dark teal-grey.
  wet.setRGB(0.2, 0.21, 0.23)
  moss.setRGB(0.55, 0.72, 0.46)

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const ny = nor.getY(i)
    const patch = fbm2(x * 0.85 + 11.3, z * 0.85 - 4.7, 3, seed + 3)
    const fine = fbm2(x * 2.1 - 3.3, z * 2.1 + 7.1, 2, seed + 11)
    const wetLine = 0.32 + 0.16 * patch + wetBias
    let wetF = 1 - smoothstep(wetLine - 0.1, wetLine + 0.14, y)
    if (wetOnly) wetF = Math.max(wetF, 0.86 + 0.14 * fine)
    const mossBand = smoothstep(wetLine - 0.24, wetLine + 0.01, y) * (1 - smoothstep(wetLine + 0.22, wetLine + 0.95, y))
    const mossF = mossBand * smoothstep(0.4, 0.68, fine) * smoothstep(0.0, 0.5, ny) * 0.72
    const variation = 1.06 + 0.24 * patch + 0.08 * fine
    c.setRGB(variation, variation, variation)
    c.lerp(moss, mossF)
    c.lerp(wet, wetF * 0.82)
    // Slightly green-brown damp algae right at the waterline.
    if (!wetOnly) {
      const algae = (1 - smoothstep(0.0, 0.18, Math.abs(y - wetLine))) * smoothstep(0.45, 0.7, fine) * 0.22
      c.lerp(new THREE.Color(0.38, 0.46, 0.34), algae)
    }
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

function buildSpecs(): RockSpec[] {
  const specs: RockSpec[] = []

  // Pool rim ring: local angles around the pool centre, leaving the approach from the beach open.
  const ringDefs: {
    d: number
    r: number
    h: number
    w: number
    dep: number
    collider?: boolean
    shadow?: boolean
  }[] = [
    { d: 0.0, r: 0.95, h: 1.22, w: 1.3, dep: 1.05, collider: true, shadow: true },
    { d: 0.36, r: 0.7, h: 0.9, w: 1.0, dep: 0.86, collider: true, shadow: true },
    { d: -0.38, r: 0.78, h: 0.98, w: 1.06, dep: 0.92, collider: true },
    { d: 0.8, r: 0.62, h: 0.76, w: 0.86, dep: 0.76, collider: true },
    { d: -0.84, r: 0.66, h: 0.82, w: 0.9, dep: 0.8, collider: true },
    { d: 1.22, r: 0.55, h: 0.66, w: 0.74, dep: 0.68 },
    { d: -1.28, r: 0.58, h: 0.72, w: 0.8, dep: 0.72 },
    { d: 1.66, r: 0.5, h: 0.6, w: 0.72, dep: 0.64 },
    { d: -1.72, r: 0.52, h: 0.7, w: 0.78, dep: 0.7, collider: true },
    { d: -2.55, r: 0.3, h: 0.42, w: 0.46, dep: 0.42 },
    { d: -2.98, r: 0.58, h: 0.85, w: 0.86, dep: 0.78, collider: true },
    { d: -3.4, r: 0.48, h: 0.66, w: 0.7, dep: 0.64 },
  ]
  for (const def of ringDefs) {
    const localAngle = ROCK_ANGLE + def.d
    const dist = 2.52 + def.r * 0.92
    const x = POOL.x + Math.cos(localAngle) * dist
    const z = POOL.z + Math.sin(localAngle) * dist
    specs.push({
      x,
      z,
      size: [def.w, def.h, def.dep],
      yaw: localAngle + 0.4 + def.d * 0.6,
      tiltX: 0,
      tiltZ: 0,
      seed: 0x3003 + specs.length * 13,
      detail: def.h >= 0.88 ? 3 : 2,
      roughness: 0.34,
      sink: 0.2,
      group: 'rim',
      collider: Boolean(def.collider),
      shadow: Boolean(def.shadow),
    })
  }

  // Headland extending seaward from the pool into shallow water.
  const headlandDefs: {
    d: number
    dist: number
    w: number
    h: number
    dep: number
    collider?: boolean
    shadow?: boolean
  }[] = [
    { d: 0.06, dist: 4.5, w: 2.2, h: 1.8, dep: 2.6, collider: true, shadow: true },
    { d: -0.34, dist: 5.5, w: 1.7, h: 1.35, dep: 1.9, collider: true, shadow: true },
    { d: 0.4, dist: 5.1, w: 1.55, h: 1.15, dep: 1.65, collider: true },
    { d: 0.72, dist: 6.4, w: 1.35, h: 0.95, dep: 1.3, collider: true },
    { d: -0.62, dist: 6.7, w: 1.25, h: 0.9, dep: 1.2, collider: true },
    { d: 0.1, dist: 7.4, w: 1.1, h: 0.78, dep: 1.15, collider: true },
    { d: -0.15, dist: 6.1, w: 0.95, h: 0.72, dep: 0.95 },
    { d: 1.12, dist: 4.7, w: 1.0, h: 0.75, dep: 0.92 },
    { d: -1.05, dist: 5.0, w: 1.15, h: 0.82, dep: 1.05, collider: true },
  ]
  for (const def of headlandDefs) {
    const angle = ROCK_ANGLE + def.d
    const x = POOL.x + Math.cos(angle) * def.dist
    const z = POOL.z + Math.sin(angle) * def.dist
    specs.push({
      x,
      z,
      size: [def.w, def.h, def.dep],
      yaw: angle * 1.6 + 0.9,
      tiltX: 0.05 * Math.sin(def.dist * 3.1),
      tiltZ: 0.04 * Math.cos(def.dist * 2.3),
      seed: 0x3003 + 200 + specs.length * 17,
      detail: def.h >= 0.88 ? 3 : 2,
      roughness: 0.36,
      sink: 0.24,
      group: 'headland',
      collider: Boolean(def.collider),
      shadow: Boolean(def.shadow),
    })
  }

  // Two loose outcrop rocks at the landward edge of the rock zone.
  const outcropDefs: { theta: number; height: number; w: number; h: number; dep: number; collider: boolean }[] = [
    { theta: 2.66, height: 0.32, w: 0.82, h: 0.56, dep: 0.72, collider: false },
    { theta: 2.58, height: 0.4, w: 0.66, h: 0.44, dep: 0.58, collider: false },
  ]
  for (const def of outcropDefs) {
    const p = pointAtHeight(def.theta, def.height)
    specs.push({
      x: p.x,
      z: p.z,
      size: [def.w, def.h, def.dep],
      yaw: def.theta + 1.1,
      tiltX: 0,
      tiltZ: 0,
      seed: 0x3003 + 400 + specs.length * 19,
      detail: 2,
      roughness: 0.33,
      sink: 0.26,
      group: 'headland',
      collider: def.collider,
      shadow: false,
    })
  }

  // East reef rocks sitting in shallow water near the shoreline.
  const reefDefs: { theta: number; height: number; w: number; h: number; dep: number }[] = [
    { theta: 0.27, height: -0.2, w: 1.05, h: 0.82, dep: 0.98 },
    { theta: 0.31, height: -0.3, w: 1.42, h: 1.0, dep: 1.18 },
    { theta: 0.35, height: -0.15, w: 0.84, h: 0.68, dep: 0.88 },
    { theta: 0.39, height: -0.28, w: 1.2, h: 0.88, dep: 1.08 },
    { theta: 0.43, height: -0.17, w: 0.78, h: 0.6, dep: 0.82 },
    { theta: 0.47, height: -0.32, w: 1.0, h: 0.76, dep: 0.96 },
  ]
  for (const def of reefDefs) {
    const p = pointAtHeight(def.theta, def.height)
    specs.push({
      x: p.x,
      z: p.z,
      size: [def.w, def.h, def.dep],
      yaw: def.theta * 2.4 + 0.7,
      tiltX: 0.04,
      tiltZ: -0.03,
      seed: 0x3003 + 600 + specs.length * 23,
      detail: def.h >= 0.88 ? 3 : 2,
      roughness: 0.3,
      sink: 0.18,
      group: 'reef',
      collider: def.h >= 0.86,
      shadow: false,
    })
  }

  return specs
}

function buildRock(spec: RockSpec): {
  geometry: THREE.BufferGeometry
  collider: RockCollider | null
  shadow: ContactShadowSpec | null
} {
  const ground = islandHeight(spec.x, spec.z)
  const [w, h, d] = spec.size

  const raw = createRockGeometry(spec.seed, spec.detail, { roughness: spec.roughness, flatBottom: 0.34 })
  raw.computeBoundingBox()
  const box = raw.boundingBox!
  const sx = w / (box.max.x - box.min.x)
  const sy = h / (box.max.y - box.min.y)
  const sz = d / (box.max.z - box.min.z)
  raw.scale(sx, sy, sz)
  raw.computeBoundingBox()
  const b2 = raw.boundingBox!
  raw.translate(-(b2.min.x + b2.max.x) * 0.5, -b2.min.y, -(b2.min.z + b2.max.z) * 0.5)

  const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spec.yaw)
  const qTilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(spec.tiltX, 0, spec.tiltZ, 'XYZ'))
  const q = qYaw.clone().multiply(qTilt)
  const baseY = ground - spec.sink * h
  const m = new THREE.Matrix4().compose(new THREE.Vector3(spec.x, baseY, spec.z), q, new THREE.Vector3(1, 1, 1))
  raw.applyMatrix4(m)
  raw.computeBoundingBox()
  raw.computeBoundingSphere()

  // Wet band gets slightly lower on high, dry rocks and higher on waterline rocks.
  const wetBias = spec.group === 'reef' ? 0 : ground > 0.5 ? -0.28 : ground > 0.15 ? -0.08 : 0.1
  paintRock(raw, spec.seed, spec.group === 'reef', wetBias)

  let collider: RockCollider | null = null
  if (spec.collider) {
    const centreY = baseY + h * 0.5
    const qy = qYaw.toArray() as [number, number, number, number]
    collider = {
      halfExtents: [w * 0.4, h * 0.43, d * 0.4],
      position: [spec.x, centreY, spec.z],
      quaternion: qy,
    }
  }

  let shadow: ContactShadowSpec | null = null
  if (spec.shadow) {
    shadow = { x: spec.x, z: spec.z, radius: Math.max(w, d) * 0.6 }
  }
  return { geometry: raw, collider, shadow }
}

export function buildRocks(textures: TexturePair): RockBuild {
  const specs = buildSpecs()
  const merged: Record<RockSpec['group'], THREE.BufferGeometry[]> = { headland: [], rim: [], reef: [] }
  const colliders: RockCollider[] = []
  const shadows: ContactShadowSpec[] = []
  let triangles = 0

  for (const spec of specs) {
    const rock = buildRock(spec)
    merged[spec.group].push(rock.geometry)
    triangles += rock.geometry.getAttribute('position').count / 3
    if (rock.collider) {
      // Never place a collider near the spawn point.
      const [cx, , cz] = rock.collider.position
      if (Math.hypot(cx - HERO.spawn.x, cz - HERO.spawn.z) > 1.6) colliders.push(rock.collider)
    }
    if (rock.shadow) shadows.push(rock.shadow)
  }

  const disposeList: { dispose(): void }[] = []
  const headlandGeometry = mergeGeometries(merged.headland)
  const rimGeometry = mergeGeometries(merged.rim)
  const reefGeometry = mergeGeometries(merged.reef)
  for (const list of Object.values(merged)) for (const g of list) g.dispose()
  disposeList.push(headlandGeometry, rimGeometry, reefGeometry)

  const rockMaterial = new THREE.MeshStandardMaterial({
    map: textures.map,
    bumpMap: textures.bumpMap,
    bumpScale: 0.075,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0,
  })
  const wetRockMaterial = new THREE.MeshStandardMaterial({
    map: textures.map,
    bumpMap: textures.bumpMap,
    bumpScale: 0.05,
    vertexColors: true,
    roughness: 0.34,
    metalness: 0,
    envMapIntensity: 1.25,
  })
  disposeList.push(rockMaterial, wetRockMaterial)

  const group = new THREE.Group()
  group.name = 'BeachRocks'
  const headlandMesh = new THREE.Mesh(headlandGeometry, rockMaterial)
  headlandMesh.name = 'RockHeadland'
  headlandMesh.castShadow = true
  headlandMesh.receiveShadow = true
  const rimMesh = new THREE.Mesh(rimGeometry, rockMaterial)
  rimMesh.name = 'RockPoolRim'
  rimMesh.castShadow = true
  rimMesh.receiveShadow = true
  const reefMesh = new THREE.Mesh(reefGeometry, wetRockMaterial)
  reefMesh.name = 'RockReef'
  reefMesh.castShadow = true
  reefMesh.receiveShadow = true
  group.add(headlandMesh, rimMesh, reefMesh)

  // Keep the brown rock texture from being disposed twice when materials are disposed.
  // Textures are owned by the caller (BeachProps).
  for (const g of [headlandGeometry, rimGeometry, reefGeometry]) g.computeBoundingSphere()

  return {
    group,
    colliders,
    shadows,
    disposal: disposeList,
    stats: { rocks: specs.length, triangles, drawCalls: 3 },
  }
}
