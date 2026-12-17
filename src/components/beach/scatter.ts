/**
 * Deterministic placement helpers for beach props.
 *
 * All props are placed by elevation band (wrack line, dry sand, swash band,
 * shallow water), clustered around seeded centres along the shoreline, and
 * oriented to the terrain normal. No allocation happens inside animation loops;
 * everything here runs once at scene build time.
 */
import * as THREE from 'three'
import { fbm2, randNormal, TAU, type Rng } from '../../world/noise.ts'
import { isClearForScatter } from '../../world/layout.ts'
import { islandHeight, pointAtHeight, terrainNormal } from '../../world/terrain.ts'

export interface ContactShadowSpec {
  x: number
  z: number
  radius: number
  y?: number
}

export type Band = 'wrack' | 'dry' | 'wet' | 'shallow'

export interface Spot {
  x: number
  y: number
  z: number
  theta: number
  normal: [number, number, number]
  band: Band
}

export type BandWeights = [wrack: number, dry: number, wet: number, shallow: number]

export const DEFAULT_BAND_WEIGHTS: BandWeights = [0.55, 0.15, 0.2, 0.1]

/** Cluster centres (shoreline polar angle) that make scatter locally dense. */
const CLUSTER_THETAS = [
  0.32, 0.48, 0.72, 0.88, 1.02, 1.1, 1.16, 1.24, 1.33, 1.46, 1.6, 1.78, 1.98, 2.12, 2.66, 3.05, 3.6, 4.2, 4.9, 5.6,
]

const UP = new THREE.Vector3(0, 1, 0)
const Y_AXIS = new THREE.Vector3(0, 1, 0)
const X_AXIS = new THREE.Vector3(1, 0, 0)

const _normal = new THREE.Vector3()
const _qSlope = new THREE.Quaternion()
const _qYaw = new THREE.Quaternion()
const _pos = new THREE.Vector3()
const _scale = new THREE.Vector3()

/** Unit tangent to the shoreline in the XZ plane (increasing theta direction). */
export function shoreTangent(theta: number): [number, number] {
  return [-Math.sin(theta), Math.cos(theta)]
}

/** Yaw (around +Y) that turns local +X onto the shoreline tangent. */
export function shoreYaw(theta: number): number {
  return -(theta + Math.PI / 2)
}

/** Yaw (around +Y) that turns local +Z towards the direction (dx, dz). */
export function yawToward(fromX: number, fromZ: number, toX: number, toZ: number): number {
  return Math.atan2(toX - fromX, toZ - fromZ)
}

/** Quaternion tilting local +Y towards the horizontal direction (dx, dz) by `angle`. */
export function tiltToward(dirX: number, dirZ: number, angle: number): THREE.Quaternion {
  const len = Math.hypot(dirX, dirZ) || 1
  const axis = new THREE.Vector3(dirZ / len, 0, -dirX / len).normalize()
  return new THREE.Quaternion().setFromAxisAngle(axis, angle)
}

export function spotAt(x: number, z: number, band: Band = 'wrack'): Spot {
  return {
    x,
    z,
    y: islandHeight(x, z),
    theta: Math.atan2(z, x),
    normal: terrainNormal(x, z),
    band,
  }
}

function bandHeight(rng: Rng, band: Band): number {
  switch (band) {
    case 'wrack':
      return 0.55 + rng() * 0.25
    case 'dry':
      return 0.86 + rng() * 0.28
    case 'wet':
      return 0.06 + rng() * 0.42
    case 'shallow':
      return -0.24 + rng() * 0.18
  }
}

function pickBand(rng: Rng, weights: BandWeights): Band {
  const total = weights[0] + weights[1] + weights[2] + weights[3]
  let r = rng() * total
  if ((r -= weights[0]) < 0) return 'wrack'
  if ((r -= weights[1]) < 0) return 'dry'
  if ((r -= weights[2]) < 0) return 'wet'
  return 'shallow'
}

export interface SpotOptions {
  weights?: BandWeights
  /** Standard deviation (metres) of the cluster jitter along the shore. */
  jitter?: number
  seed?: number
  /** Probability of sampling around a cluster centre instead of uniformly. */
  clusterChance?: number
  accept?: (spot: Spot) => boolean
}

/** Sample a clustered, band-weighted spot on the beach (or in shallow water). */
export function sampleSpot(rng: Rng, opts: SpotOptions = {}): Spot {
  const weights = opts.weights ?? DEFAULT_BAND_WEIGHTS
  const jitter = opts.jitter ?? 0.5
  const clusterChance = opts.clusterChance ?? 0.8
  let fallback: Spot | null = null
  for (let attempt = 0; attempt < 160; attempt++) {
    const band = pickBand(rng, weights)
    let theta: number
    if (rng() < clusterChance) {
      const centre = CLUSTER_THETAS[Math.floor(rng() * CLUSTER_THETAS.length)]
      theta = centre + (randNormal(rng) * jitter) / 26
    } else {
      theta = rng() * TAU
    }
    const height = bandHeight(rng, band)
    const p = pointAtHeight(theta, height)
    if (band === 'shallow') {
      if (p.inside > -0.12) continue
    } else if (p.inside < 0.15) {
      continue
    }
    if (!isClearForScatter(p.x, p.z)) continue
    const spot: Spot = {
      x: p.x,
      y: p.y,
      z: p.z,
      theta,
      normal: terrainNormal(p.x, p.z),
      band,
    }
    if (!fallback) fallback = spot
    if (opts.seed !== undefined) {
      const density = fbm2(p.x * 0.42 + 3.1, p.z * 0.42 - 1.7, 3, opts.seed)
      if (density < 0.36) continue
    }
    if (opts.accept && !opts.accept(spot)) continue
    return spot
  }
  // Deterministic last resort so callers always receive a valid spot.
  for (const theta of CLUSTER_THETAS) {
    for (const h of [0.68, 0.62, 0.74, 0.42, 0.95]) {
      const p = pointAtHeight(theta, h)
      if (isClearForScatter(p.x, p.z)) {
        const spot: Spot = { x: p.x, y: p.y, z: p.z, theta, normal: terrainNormal(p.x, p.z), band: 'wrack' }
        if (!opts.accept || opts.accept(spot)) return spot
      }
    }
  }
  if (fallback) return fallback
  const p = pointAtHeight(1.45, 0.68)
  return { x: p.x, y: p.y, z: p.z, theta: 1.45, normal: terrainNormal(p.x, p.z), band: 'wrack' }
}

/** Sample inside a disc around an anchor (hero clusters), keeping clear of water and palms. */
export function sampleNearAnchor(
  rng: Rng,
  anchor: { x: number; z: number },
  radius: number,
  minHeight = 0.3,
  accept?: (spot: Spot) => boolean,
): Spot {
  for (let attempt = 0; attempt < 48; attempt++) {
    const a = rng() * TAU
    const r = radius * Math.pow(rng(), 0.62)
    const x = anchor.x + Math.cos(a) * r
    const z = anchor.z + Math.sin(a) * r
    const y = islandHeight(x, z)
    if (y < minHeight) continue
    const spot: Spot = { x, y, z, theta: Math.atan2(z, x), normal: terrainNormal(x, z), band: 'wrack' }
    if (accept && !accept(spot)) continue
    return spot
  }
  return spotAt(anchor.x, anchor.z)
}

/** Align local +Y to the terrain normal, then apply yaw around +Y, then an optional base orientation. */
export function terrainQuaternion(
  spot: Spot,
  yaw: number,
  baseQ?: THREE.Quaternion,
  out = new THREE.Quaternion(),
): THREE.Quaternion {
  _normal.set(spot.normal[0], spot.normal[1], spot.normal[2])
  _qSlope.setFromUnitVectors(UP, _normal)
  _qYaw.setFromAxisAngle(Y_AXIS, yaw)
  out.copy(_qSlope).multiply(_qYaw)
  if (baseQ) out.multiply(baseQ)
  return out
}

/** Convenience rest orientations for objects whose canonical axis is not +Y. */
export const LAY_ON_SIDE = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2)
export const LAY_ON_FRONT = new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 2)

export interface PlaceOptions {
  /** Base yaw (around the terrain normal). */
  yaw?: number
  /** Half range of deterministic yaw jitter (radians). */
  yawJitter?: number
  /** Orientation applied after the yaw (e.g. LAY_ON_SIDE). */
  baseQ?: THREE.Quaternion
  scale?: number | [number, number, number]
  /** Vertical half extent of the geometry at scale 1 in its resting orientation. */
  halfHeight: number
  /** Fraction (0..1) of the piece's height buried into the sand. */
  sink: number
  /** Extra offset along the terrain normal. */
  lift?: number
}

/**
 * Orientation for a long prop whose local +X lies along `yaw` horizontally:
 * the X axis is fitted to the terrain heights at both ends (`span` metres
 * apart) so the piece follows dips and rises instead of floating, and local Y
 * stays as close to the terrain normal as possible.
 */
export function slopeAlignedQuaternion(
  spot: Spot,
  yaw: number,
  span: number,
  out = new THREE.Quaternion(),
): { quaternion: THREE.Quaternion; midHeight: number } {
  const dx = Math.cos(yaw)
  const dz = -Math.sin(yaw)
  const half = span * 0.5
  const ha = islandHeight(spot.x - dx * half, spot.z - dz * half)
  const hb = islandHeight(spot.x + dx * half, spot.z + dz * half)
  const xAxis = new THREE.Vector3(dx * span, hb - ha, dz * span).normalize()
  const n = new THREE.Vector3(spot.normal[0], spot.normal[1], spot.normal[2])
  const yAxis = n.clone().sub(xAxis.clone().multiplyScalar(n.dot(xAxis)))
  if (yAxis.lengthSq() < 0.0001) yAxis.set(0, 1, 0)
  yAxis.normalize()
  const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize()
  const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis)
  out.setFromRotationMatrix(basis)
  return { quaternion: out, midHeight: (ha + hb) * 0.5 }
}

/** Compose a world matrix for a prop resting on the terrain. */
export function placeOnTerrain(spot: Spot, opts: PlaceOptions, rng?: Rng): THREE.Matrix4 {
  const scale = opts.scale ?? 1
  const sx = Array.isArray(scale) ? scale[0] : scale
  const sy = Array.isArray(scale) ? scale[1] : scale
  const sz = Array.isArray(scale) ? scale[2] : scale
  const yaw = (opts.yaw ?? 0) + (rng ? (rng() * 2 - 1) * (opts.yawJitter ?? 0) : 0)
  const q = terrainQuaternion(spot, yaw, opts.baseQ)
  const offset = opts.halfHeight * sy * (1 - 2 * opts.sink) + (opts.lift ?? 0.003)
  _pos.set(spot.x + spot.normal[0] * offset, spot.y + spot.normal[1] * offset, spot.z + spot.normal[2] * offset)
  _scale.set(sx, sy, sz)
  return new THREE.Matrix4().compose(_pos, q, _scale)
}

/** Compose a world matrix from an explicit point, quaternion and scale. */
export function composeMatrix(
  x: number,
  y: number,
  z: number,
  q: THREE.Quaternion,
  scale: number | [number, number, number],
): THREE.Matrix4 {
  const sx = Array.isArray(scale) ? scale[0] : scale
  const sy = Array.isArray(scale) ? scale[1] : scale
  const sz = Array.isArray(scale) ? scale[2] : scale
  _pos.set(x, y, z)
  _scale.set(sx, sy, sz)
  return new THREE.Matrix4().compose(_pos, q, _scale)
}

/** Recentre a geometry on its bounding-box centre and return its half extents. */
export function recenterGeometry(geometry: THREE.BufferGeometry): { half: [number, number, number]; size: [number, number, number] } {
  geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (!box) return { half: [0.5, 0.5, 0.5], size: [1, 1, 1] }
  const cx = (box.min.x + box.max.x) * 0.5
  const cy = (box.min.y + box.max.y) * 0.5
  const cz = (box.min.z + box.max.z) * 0.5
  geometry.translate(-cx, -cy, -cz)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const b = geometry.boundingBox!
  const half: [number, number, number] = [(b.max.x - b.min.x) * 0.5, (b.max.y - b.min.y) * 0.5, (b.max.z - b.min.z) * 0.5]
  return { half, size: [half[0] * 2, half[1] * 2, half[2] * 2] }
}

/** Uniformly scale a geometry so its largest bounding-box dimension becomes `size`. */
export function normalizeGeometrySize(geometry: THREE.BufferGeometry, size: number): { half: [number, number, number]; scale: number } {
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const maxDim = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) || 1
  const s = size / maxDim
  geometry.scale(s, s, s)
  const metrics = recenterGeometry(geometry)
  return { half: metrics.half, scale: s }
}

/** Deterministic yaw roughly aligned with the shoreline tangent (± maxJitter). */
export function shoreAlignedYaw(spot: Spot, rng: Rng, maxJitter = (35 * Math.PI) / 180): number {
  return shoreYaw(spot.theta) + (rng() * 2 - 1) * maxJitter
}

/** Minimum-distance registry so pieces of the same type do not stack. */
export class SpacingFilter {
  private points: [number, number][] = []
  private readonly minDistance: number

  constructor(minDistance: number) {
    this.minDistance = minDistance
  }

  accept = (spot: Spot): boolean => {
    for (const [x, z] of this.points) {
      if (Math.hypot(spot.x - x, spot.z - z) < this.minDistance) return false
    }
    this.points.push([spot.x, spot.z])
    return true
  }

  add(x: number, z: number): void {
    this.points.push([x, z])
  }
}

/**
 * Replace degenerate (zero-length) normals at collapsed tube ends or lathe
 * poles with a sensible fallback direction so shading never produces NaNs.
 */
export function fixDegenerateNormals(
  geometry: THREE.BufferGeometry,
  fallback: (x: number, y: number, z: number) => [number, number, number],
): void {
  const nor = geometry.getAttribute('normal')
  if (!nor) return
  const pos = geometry.getAttribute('position')
  for (let i = 0; i < nor.count; i++) {
    const nx = nor.getX(i)
    const ny = nor.getY(i)
    const nz = nor.getZ(i)
    const len = Math.hypot(nx, ny, nz)
    if (!Number.isFinite(len) || len < 0.5) {
      const [fx, fy, fz] = fallback(pos.getX(i), pos.getY(i), pos.getZ(i))
      const fl = Math.hypot(fx, fy, fz) || 1
      nor.setXYZ(i, fx / fl, fy / fl, fz / fl)
    }
  }
  nor.needsUpdate = true
}

export { X_AXIS, Y_AXIS }
