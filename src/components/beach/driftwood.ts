/**
 * Weathered driftwood: a hero log near the opening view, a half-buried log in
 * the west and a small piece near the rock outcrop. All pieces are merged into
 * a single wood-textured mesh; only the hero log gets a capsule collider.
 */
import * as THREE from 'three'
import { clamp, fbm3, smoothstep } from '../../world/noise.ts'
import { createTubeGeometry, mergeGeometries } from '../../world/geometry.ts'
import { HERO } from '../../world/layout.ts'
import { pointAtHeight } from '../../world/terrain.ts'
import type { TexturePair } from '../../world/textures.ts'
import { fixDegenerateNormals, type ContactShadowSpec, shoreYaw, slopeAlignedQuaternion, spotAt, type Spot } from './scatter.ts'

export interface DriftwoodCollider {
  halfHeight: number
  radius: number
  position: [number, number, number]
  quaternion: [number, number, number, number]
}

export interface DriftwoodBuild {
  mesh: THREE.Mesh
  collider: DriftwoodCollider
  shadows: ContactShadowSpec[]
  disposal: { dispose(): void }[]
  stats: { pieces: number; triangles: number; drawCalls: number }
}

interface StubSpec {
  /** Position along the log (0..1). */
  t: number
  points: [number, number, number][]
  radiusStart: number
  radiusEnd: number
}

interface LogOptions {
  length: number
  radius: number
  segments: number
  radial: number
  seed: number
  twist: number
  bendY: number
  bendZ: number
  uvRepeatV: number
  stubs?: StubSpec[]
}

const WET_TINT = new THREE.Color(0.54, 0.48, 0.4)
const WARM_TINT = new THREE.Color(1.2, 1.02, 0.82)

function centerY(t: number, bendY: number): number {
  return bendY * Math.sin(Math.PI * t) * 0.6 - bendY * 0.15 * Math.sin(Math.PI * 2 * t)
}

function centerZ(t: number, bendZ: number): number {
  return bendZ * Math.sin(Math.PI * t + 0.4) * 0.5 - bendZ * 0.12
}

function logRadius(t: number, radius: number, seed: number): number {
  const taper = 0.86 + 0.14 * Math.sin(Math.PI * t)
  const knots = 1 + 0.07 * Math.sin(t * 9.1 + seed * 0.37) + 0.045 * Math.sin(t * 17.3 + 1.7)
  const knotBulge = 1 + 0.09 * Math.exp(-Math.pow((t - 0.63) / 0.045, 2))
  const ends = Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.27)
  return radius * taper * knots * knotBulge * ends
}

function paintLog(geometry: THREE.BufferGeometry, options: LogOptions): void {
  const pos = geometry.getAttribute('position')
  const colors = new Float32Array(pos.count * 3)
  const c = new THREE.Color()
  const half = options.length * 0.5
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const t = clamp((x + half) / options.length, 0.01, 0.99)
    const r = Math.max(0.02, logRadius(t, options.radius, options.seed))
    const dy = y - centerY(t, options.bendY)
    const under = clamp(0.24 - dy / (2 * r), 0, 1)
    const endFactor = smoothstep(0.84, 0.99, Math.abs(t - 0.5) * 2)
    const n = fbm3(x * 2.3, y * 4.1, z * 2.3, 2, options.seed)
    const variation = 1.08 + 0.16 * n
    c.setRGB(variation, variation, variation)
    const split = 0.42 * endFactor + 0.16 * smoothstep(0.55, 0.85, n) * (1 - under)
    c.lerp(WARM_TINT, split)
    c.lerp(WET_TINT, Math.pow(under, 1.45) * 0.78)
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

function buildStubGeometry(stub: StubSpec, seed: number): THREE.BufferGeometry {
  const points = stub.points.map(([x, y, z]) => new THREE.Vector3(x, y, z))
  const geometry = createTubeGeometry({
    points,
    segments: 7,
    radialSegments: 7,
    radius: (t) => {
      const bulge = 1 + 0.12 * Math.sin(t * 7.3 + seed * 0.11)
      const ends = Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(0.985, 0.05 + t * 0.95))), 0.16)
      return (stub.radiusStart + (stub.radiusEnd - stub.radiusStart) * t) * bulge * ends
    },
    uvRepeatV: 0.4,
    twist: 0.5,
  })
  const axisDir = points[points.length - 1].clone().sub(points[0]).normalize()
  fixDegenerateNormals(geometry, () => [axisDir.x, axisDir.y, axisDir.z])
  // Paint: dark damp base to split warm broken tip.
  const pos = geometry.getAttribute('position')
  const colors = new Float32Array(pos.count * 3)
  const base = points[0]
  const tip = points[points.length - 1]
  const axis = tip.clone().sub(base)
  const axisLen2 = axis.lengthSq() || 1
  const p = new THREE.Vector3()
  const c = new THREE.Color()
  for (let i = 0; i < pos.count; i++) {
    p.set(pos.getX(i), pos.getY(i), pos.getZ(i))
    const along = clamp(p.clone().sub(base).dot(axis) / axisLen2, 0, 1)
    const n = fbm3(p.x * 5.1, p.y * 5.3, p.z * 5.2, 2, seed + 5)
    const variation = 0.86 + 0.2 * n
    c.setRGB(variation, variation, variation)
    c.lerp(WARM_TINT, 0.5 + 0.35 * along)
    c.lerp(WET_TINT, (1 - smoothstep(0.0, 0.35, along)) * 0.55)
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

function buildLogGeometry(options: LogOptions): THREE.BufferGeometry {
  const control = 7
  const points: THREE.Vector3[] = []
  for (let i = 0; i < control; i++) {
    const t = i / (control - 1)
    points.push(new THREE.Vector3((t - 0.5) * options.length, centerY(t, options.bendY), centerZ(t, options.bendZ)))
  }
  const tube = createTubeGeometry({
    points,
    segments: options.segments,
    radialSegments: options.radial,
    radius: (t) => logRadius(t, options.radius, options.seed),
    uvRepeatV: options.uvRepeatV,
    twist: options.twist,
  })
  paintLog(tube, options)

  fixDegenerateNormals(tube, (x) => [x < 0 ? -1 : 1, 0, 0])
  const parts: THREE.BufferGeometry[] = [tube]
  for (const stub of options.stubs ?? []) parts.push(buildStubGeometry(stub, options.seed))
  return parts.length === 1 ? tube : mergeGeometries(parts)
}

export function buildDriftwood(textures: TexturePair): DriftwoodBuild {
  const disposeList: { dispose(): void }[] = []
  const shadows: ContactShadowSpec[] = []

  // --- Hero log -------------------------------------------------------------
  const heroRadius = 0.118
  const heroLength = 2.6
  const heroStub: StubSpec = {
    t: 0.58,
    points: [
      [0.16, 0.02, 0.02],
      [0.2, 0.1, 0.06],
      [0.25, 0.19, 0.1],
      [0.29, 0.27, 0.13],
    ],
    radiusStart: 0.05,
    radiusEnd: 0.023,
  }
  const heroTwig: StubSpec = {
    t: 0.3,
    points: [
      [-0.5, -0.01, 0.0],
      [-0.57, 0.045, -0.13],
      [-0.63, 0.14, -0.24],
    ],
    radiusStart: 0.028,
    radiusEnd: 0.014,
  }
  const heroGeometry = buildLogGeometry({
    length: heroLength,
    radius: heroRadius,
    segments: 24,
    radial: 12,
    seed: 0x3004,
    twist: 0.55,
    bendY: 0.055,
    bendZ: 0.045,
    uvRepeatV: 2.4,
    stubs: [heroStub, heroTwig],
  })

  const heroSpot = spotAt(HERO.driftwood.x, HERO.driftwood.z)
  const heroYaw = shoreYaw(heroSpot.theta) + 1.12
  const heroFit = slopeAlignedQuaternion(heroSpot, heroYaw, heroLength * 0.92)
  const heroQ = heroFit.quaternion
  const heroOffset = heroRadius * (1 - 2 * 0.17) + 0.006
  const heroPos = new THREE.Vector3(
    heroSpot.x + heroSpot.normal[0] * heroOffset,
    heroFit.midHeight + heroSpot.normal[1] * heroOffset,
    heroSpot.z + heroSpot.normal[2] * heroOffset,
  )
  heroGeometry.applyMatrix4(new THREE.Matrix4().compose(heroPos, heroQ, new THREE.Vector3(1, 1, 1)))
  heroGeometry.computeBoundingSphere()
  shadows.push({ x: heroPos.x, z: heroPos.z, radius: 0.62 })

  // --- West driftwood (half buried) ----------------------------------------
  const westRadius = 0.075
  const westSpot = spotAt(HERO.westDriftwood.x, HERO.westDriftwood.z)
  const westGeometry = buildLogGeometry({
    length: 1.2,
    radius: westRadius,
    segments: 12,
    radial: 9,
    seed: 0x3004 + 41,
    twist: 0.35,
    bendY: 0.045,
    bendZ: 0.035,
    uvRepeatV: 1.15,
    stubs: [
      {
        t: 0.36,
        points: [
          [-0.16, 0.015, 0.01],
          [-0.22, 0.09, 0.09],
          [-0.27, 0.17, 0.15],
        ],
        radiusStart: 0.026,
        radiusEnd: 0.012,
      },
    ],
  })
  const westFit = slopeAlignedQuaternion(westSpot, shoreYaw(westSpot.theta) + 0.42, 1.1)
  const westOffset = westRadius * (1 - 2 * 0.5) - 0.006
  const westPos = new THREE.Vector3(
    westSpot.x + westSpot.normal[0] * westOffset,
    westFit.midHeight + westSpot.normal[1] * westOffset,
    westSpot.z + westSpot.normal[2] * westOffset,
  )
  westGeometry.applyMatrix4(new THREE.Matrix4().compose(westPos, westFit.quaternion, new THREE.Vector3(1, 1, 1)))
  westGeometry.computeBoundingSphere()
  shadows.push({ x: westPos.x, z: westPos.z, radius: 0.6 })

  // --- Small piece near the rocks ------------------------------------------
  const smallSpot: Spot = (() => {
    const p = pointAtHeight(2.2, 0.5)
    return { x: p.x, y: p.y, z: p.z, theta: p.theta, normal: p.normal, band: 'wrack' }
  })()
  const smallGeometry = buildLogGeometry({
    length: 0.78,
    radius: 0.055,
    segments: 10,
    radial: 8,
    seed: 0x3004 + 83,
    twist: 0.3,
    bendY: 0.03,
    bendZ: 0.03,
    uvRepeatV: 0.8,
    stubs: [
      {
        t: 0.62,
        points: [
          [0.08, 0.02, 0.01],
          [0.12, 0.09, 0.05],
          [0.17, 0.15, 0.08],
        ],
        radiusStart: 0.018,
        radiusEnd: 0.008,
      },
    ],
  })
  const smallFit = slopeAlignedQuaternion(smallSpot, shoreYaw(smallSpot.theta) + 0.9, 0.7)
  const smallOffset = 0.055 * (1 - 2 * 0.42) + 0.003
  const smallPos = new THREE.Vector3(
    smallSpot.x + smallSpot.normal[0] * smallOffset,
    smallFit.midHeight + smallSpot.normal[1] * smallOffset,
    smallSpot.z + smallSpot.normal[2] * smallOffset,
  )
  smallGeometry.applyMatrix4(new THREE.Matrix4().compose(smallPos, smallFit.quaternion, new THREE.Vector3(1, 1, 1)))
  smallGeometry.computeBoundingSphere()

  const merged = mergeGeometries([heroGeometry, westGeometry, smallGeometry])
  heroGeometry.dispose()
  westGeometry.dispose()
  smallGeometry.dispose()

  const material = new THREE.MeshStandardMaterial({
    map: textures.map,
    bumpMap: textures.bumpMap,
    bumpScale: 0.03,
    vertexColors: true,
    roughness: 0.86,
    metalness: 0,
  })
  disposeList.push(merged, material)

  const mesh = new THREE.Mesh(merged, material)
  mesh.name = 'Driftwood'
  mesh.castShadow = true
  mesh.receiveShadow = true

  // Capsule collider along the hero log.
  const capsuleLocal = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2)
  const capsuleQ = heroQ.clone().multiply(capsuleLocal)
  const collider: DriftwoodCollider = {
    halfHeight: (heroLength - heroRadius * 2) * 0.5 - 0.05,
    radius: heroRadius + 0.01,
    position: [heroPos.x, heroPos.y, heroPos.z],
    quaternion: capsuleQ.toArray() as [number, number, number, number],
  }

  const triangles = merged.getAttribute('position').count / 3

  return {
    mesh,
    collider,
    shadows,
    disposal: disposeList,
    stats: { pieces: 3, triangles, drawCalls: 1 },
  }
}
