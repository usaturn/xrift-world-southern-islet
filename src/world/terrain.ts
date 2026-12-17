import { fbm2, smoothstep, TAU } from './noise.ts'

/** Sea level of the world. */
export const SEA_LEVEL = 0

/** Mean coastline radius in metres. */
const COAST_MEAN = 27

/** Radius of the shoreline as a function of the polar angle. */
export function islandRadius(theta: number): number {
  return (
    COAST_MEAN +
    3.4 * Math.cos(2 * theta - 0.35) +
    1.9 * Math.sin(3 * theta + 0.4) +
    1.25 * Math.cos(5 * theta + 1.2) +
    0.55 * Math.sin(7 * theta - 0.6)
  )
}

/** Rock outcrop and tide pool on the western shore. */
export const ROCK_ANGLE = 2.38
export const POOL_INSIDE = 3.3
export const POOL_RADIUS = 2.35
export const POOL_DEPTH = 0.64

const poolRadiusCoord = islandRadius(ROCK_ANGLE) - POOL_INSIDE
export const POOL = {
  x: Math.cos(ROCK_ANGLE) * poolRadiusCoord,
  z: Math.sin(ROCK_ANGLE) * poolRadiusCoord,
}

export interface TerrainSample {
  x: number
  z: number
  y: number
  theta: number
  inside: number
}

/**
 * Signed distance from the coastline in metres (positive inland, negative offshore).
 * A low-frequency warp breaks the otherwise circular shoreline.
 */
export function insideDistance(x: number, z: number): number {
  const r = Math.hypot(x, z)
  const theta = Math.atan2(z, x)
  const coast = islandRadius(theta)
  const warp = (fbm2(x * 0.085 + 1.3, z * 0.085 - 2.2, 3, 71) - 0.5) * 2.2
  return coast - r + warp
}

/** Terrain elevation in metres at world x/z. Sea level is y = 0. */
export function islandHeight(x: number, z: number): number {
  const inside = insideDistance(x, z)

  if (inside >= 0) {
    // Wide gentle beach that meets the water at roughly a 1:7.4 slope.
    const beach = 0.135 * Math.min(inside, 9.0)

    // Low dunes at the back of the beach.
    const duneMask = smoothstep(2.6, 6.8, inside) * (1 - smoothstep(8.5, 12.5, inside))
    const dunes = duneMask * (0.18 + 0.46 * fbm2(x * 0.17 + 4.2, z * 0.17 - 1.7, 3, 11))

    // Wooded hill in the middle of the island.
    const hillMask = smoothstep(6.2, 17.5, inside)
    const hillNoise = fbm2(x * 0.055 + 2.3, z * 0.055 - 4.1, 4, 23)
    const hill = hillMask * (1.55 + 3.35 * hillNoise)

    // Fine surface irregularity (never enough to disturb placement).
    const micro =
      (fbm2(x * 1.05, z * 1.05, 3, 31) - 0.5) * 0.065 +
      (fbm2(x * 3.6, z * 3.6, 2, 41) - 0.5) * 0.022

    let h = beach + dunes + hill + micro

    // Tide pool basin next to the rocks.
    const pd = Math.hypot(x - POOL.x, z - POOL.z)
    if (pd < POOL_RADIUS) {
      const bowl = smoothstep(POOL_RADIUS, 0, pd)
      h -= POOL_DEPTH * Math.pow(bowl, 1.35)
    }

    return h
  }

  // Offshore: shallow turquoise shelf, then a drop to deep water.
  const off = -inside
  const shelf =
    -0.082 * off -
    0.34 * smoothstep(0.0, 9.0, off) -
    2.25 * smoothstep(8.0, 28.0, off) -
    4.8 * smoothstep(26.0, 78.0, off)
  const bars =
    (fbm2(x * 0.11 + 7.1, z * 0.11 - 3.3, 3, 53) - 0.5) *
    0.5 *
    smoothstep(0.5, 10.0, off) *
    (1 - smoothstep(25.0, 55.0, off))
  const ripples = (fbm2(x * 0.55, z * 0.55, 2, 67) - 0.5) * 0.075
  return shelf + bars + ripples
}

export function terrainNormal(x: number, z: number, eps = 0.16): [number, number, number] {
  const hl = islandHeight(x - eps, z)
  const hr = islandHeight(x + eps, z)
  const hd = islandHeight(x, z - eps)
  const hu = islandHeight(x, z + eps)
  const nx = (hl - hr) / (2 * eps)
  const nz = (hd - hu) / (2 * eps)
  const len = Math.hypot(nx, 1, nz)
  return [nx / len, 1 / len, nz / len]
}

/** Slope steepness (0 flat .. 1 vertical-ish) from the gradient magnitude. */
export function terrainSlope(x: number, z: number): number {
  const n = terrainNormal(x, z)
  return 1 - n[1]
}

export function sampleTerrain(x: number, z: number): TerrainSample {
  return {
    x,
    z,
    y: islandHeight(x, z),
    theta: Math.atan2(z, x),
    inside: insideDistance(x, z),
  }
}

/**
 * Radius along a polar angle where the terrain reaches the requested height.
 * The search starts from the shoreline band, where elevation falls monotonically with radius.
 */
export function radiusForHeight(theta: number, targetHeight: number): number {
  const sin = Math.sin(theta)
  const cos = Math.cos(theta)
  let lo = Math.max(1, islandRadius(theta) - 16)
  let hi = islandRadius(theta) + 18
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) * 0.5
    const h = islandHeight(cos * mid, sin * mid)
    if (h > targetHeight) lo = mid
    else hi = mid
  }
  return (lo + hi) * 0.5
}

export interface BeachPoint extends TerrainSample {
  normal: [number, number, number]
}

/** Point on the beach at a given polar angle and elevation band. */
export function pointAtHeight(theta: number, targetHeight: number): BeachPoint {
  const r = radiusForHeight(theta, targetHeight)
  const x = Math.cos(theta) * r
  const z = Math.sin(theta) * r
  return {
    x,
    z,
    y: islandHeight(x, z),
    theta,
    inside: insideDistance(x, z),
    normal: terrainNormal(x, z),
  }
}

/** Sample a point in the intertidal / dry-sand band along the coast. */
export function sampleBeach(
  rng: () => number,
  thetaMin: number,
  thetaMax: number,
  minHeight: number,
  maxHeight: number,
  accept?: (point: BeachPoint) => boolean,
): BeachPoint {
  for (let attempt = 0; attempt < 40; attempt++) {
    const theta = thetaMin + (thetaMax - thetaMin) * rng()
    const h = minHeight + (maxHeight - minHeight) * rng()
    const point = pointAtHeight(theta, h)
    if (point.inside < 0.1) continue
    if (!accept || accept(point)) return point
  }
  return pointAtHeight((thetaMin + thetaMax) * 0.5, (minHeight + maxHeight) * 0.5)
}

/** Point on the hill interior, sampled by polar angle and inland distance. */
export function sampleInland(
  rng: () => number,
  thetaMin: number,
  thetaMax: number,
  insideMin: number,
  insideMax: number,
): BeachPoint {
  const theta = thetaMin + (thetaMax - thetaMin) * rng()
  const inside = insideMin + (insideMax - insideMin) * rng()
  const r = Math.max(1, islandRadius(theta) - inside)
  const x = Math.cos(theta) * r
  const z = Math.sin(theta) * r
  return {
    x,
    z,
    y: islandHeight(x, z),
    theta,
    inside: insideDistance(x, z),
    normal: terrainNormal(x, z),
  }
}

/** Convert a polar angle to a normalised [0, 2π) value. */
export function wrapAngle(theta: number): number {
  return ((theta % TAU) + TAU) % TAU
}

/** Spawn point on the south-east beach, looking south-west along the shore. */
export const SPAWN = { x: 12.2, z: 19.86, yaw: 112 }
