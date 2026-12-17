import { createRng } from './noise.ts'
import { POOL, SPAWN, islandHeight, pointAtHeight } from './terrain.ts'

export interface PalmSpec {
  id: string
  x: number
  y: number
  z: number
  height: number
  /** Lean angle from vertical in radians. */
  lean: number
  /** Azimuth of the lean direction in the XZ plane (atan2(z, x) convention). */
  leanAzimuth: number
  phase: number
  fronds: number
  deadFronds: number
  coconuts: number
  young: boolean
}

const PALM_DEFS: {
  id: string
  theta: number
  height: number
  treeHeight: number
  leanDeg: number
  leanAz: number
  fronds: number
  deadFronds: number
  coconuts: number
  young?: boolean
}[] = [
  { id: 'A', theta: 1.30, height: 0.78, treeHeight: 8.6, leanDeg: 22, leanAz: 1.25, fronds: 16, deadFronds: 5, coconuts: 6 },
  { id: 'B', theta: 1.62, height: 0.88, treeHeight: 9.4, leanDeg: 12, leanAz: 1.55, fronds: 16, deadFronds: 4, coconuts: 5 },
  { id: 'C', theta: 0.62, height: 0.90, treeHeight: 7.6, leanDeg: 9, leanAz: 0.62, fronds: 15, deadFronds: 4, coconuts: 5 },
  { id: 'D', theta: 1.92, height: 0.96, treeHeight: 8.8, leanDeg: 6, leanAz: 1.85, fronds: 15, deadFronds: 4, coconuts: 4 },
  { id: 'E', theta: 2.24, height: 1.00, treeHeight: 7.4, leanDeg: 5, leanAz: 2.2, fronds: 15, deadFronds: 5, coconuts: 4 },
  { id: 'F', theta: 1.50, height: 2.00, treeHeight: 9.6, leanDeg: 4, leanAz: 1.5, fronds: 15, deadFronds: 4, coconuts: 6 },
  { id: 'G', theta: 1.12, height: 1.80, treeHeight: 8.2, leanDeg: 3, leanAz: 1.12, fronds: 15, deadFronds: 3, coconuts: 5 },
  { id: 'H', theta: 0.78, height: 1.45, treeHeight: 7.0, leanDeg: 5, leanAz: 0.78, fronds: 14, deadFronds: 4, coconuts: 4 },
  { id: 'I', theta: 0.42, height: 1.00, treeHeight: 8.4, leanDeg: 26, leanAz: 0.42, fronds: 16, deadFronds: 5, coconuts: 5 },
  { id: 'J', theta: 0.25, height: 0.85, treeHeight: 5.8, leanDeg: 8, leanAz: 0.25, fronds: 14, deadFronds: 3, coconuts: 3 },
  { id: 'K', theta: 1.78, height: 0.92, treeHeight: 3.4, leanDeg: 6, leanAz: 1.78, fronds: 11, deadFronds: 2, coconuts: 0, young: true },
  { id: 'L', theta: 1.72, height: 1.15, treeHeight: 4.2, leanDeg: 5, leanAz: 1.72, fronds: 12, deadFronds: 2, coconuts: 0, young: true },
  { id: 'M', theta: 0.55, height: 1.20, treeHeight: 4.8, leanDeg: 8, leanAz: 0.55, fronds: 12, deadFronds: 2, coconuts: 0, young: true },
]

const palmRng = createRng(0x3001)
export const PALMS: PalmSpec[] = PALM_DEFS.map((def) => {
  const p = pointAtHeight(def.theta, def.height)
  return {
    id: def.id,
    x: p.x,
    y: p.y,
    z: p.z,
    height: def.treeHeight,
    lean: (def.leanDeg * Math.PI) / 180,
    leanAzimuth: def.leanAz,
    phase: palmRng(),
    fronds: def.fronds,
    deadFronds: def.deadFronds,
    coconuts: def.coconuts,
    young: Boolean(def.young),
  }
})

/** Dense rock outcrop and tide pool on the western shore. */
export const ROCK_ZONE = {
  x: -20.0,
  z: 17.0,
  radius: 6.8,
  pool: POOL,
}

export interface GroundAnchor {
  x: number
  y: number
  z: number
  height: number
}

function anchor(theta: number, height: number): GroundAnchor {
  const p = pointAtHeight(theta, height)
  return { x: p.x, y: p.y, z: p.z, height }
}

/** Hand-placed hero props visible from the opening view. */
export const HERO = {
  spawn: { x: SPAWN.x, z: SPAWN.z, yaw: SPAWN.yaw },
  driftwood: anchor(1.22, 0.74),
  conch: anchor(1.32, 0.66),
  shellCluster: anchor(1.13, 0.66),
  bottleSwash: anchor(1.16, 0.60),
  uprightBottle: anchor(1.55, 0.78),
  floatingBottle: anchor(1.36, 0.18),
  aquaBottle: anchor(1.22, -0.25),
  eastDryBottle: anchor(0.72, 1.05),
  westAmberBottle: anchor(2.1, 0.72),
  westDriftwood: anchor(2.05, 0.42),
  glassCluster: anchor(1.18, 0.70),
  crabHero: anchor(1.42, 0.30),
  shoreBird: anchor(1.38, 0.16),
  tidePoolBottle: { x: POOL.x + 2.55, y: 0.24, z: POOL.z - 1.05, height: 0.24 },
} as const

export interface FlowerPatch {
  x: number
  y: number
  z: number
  radius: number
  phase: number
}

const flowerRng = createRng(0x3002)
const FLOWER_DEFS: [number, number, number][] = [
  [1.14, 0.98, 2.3],
  [0.82, 1.02, 2.0],
  [1.78, 0.95, 2.2],
  [2.86, 0.92, 1.8],
]
export const FLOWER_PATCHES: FlowerPatch[] = FLOWER_DEFS.map(([theta, height, radius]) => {
  const p = pointAtHeight(theta, height)
  return { x: p.x, y: p.y, z: p.z, radius, phase: flowerRng() }
})

export interface ShrubSite {
  x: number
  y: number
  z: number
  height: number
  phase: number
  hibiscus: boolean
}

const SHRUB_DEFS: [number, number, boolean][] = [
  [1.35, 2.05, true],
  [1.76, 2.35, false],
  [2.12, 1.75, true],
  [2.68, 1.85, false],
  [3.2, 1.65, false],
  [0.55, 1.85, false],
  // Visible south-east slope of the hill, facing the spawn beach.
  [0, 0, false],
  [0, 0, false],
  [0, 0, false],
  [0, 0, false],
]
const SHRUB_EXPLICIT: [number, number][] = [
  [8.0, 13.0],
  [4.0, 14.0],
  [7.0, 11.0],
  [10.0, 9.0],
]
const shrubRng = createRng(0x3002 + 17)
export const SHRUB_SITES: ShrubSite[] = SHRUB_DEFS.map(([theta, height, hibiscus], index) => {
  let x: number
  let z: number
  let y: number
  if (theta === 0 && height === 0) {
    const [ex, ez] = SHRUB_EXPLICIT[index - 6]
    x = ex
    z = ez
    y = islandHeight(ex, ez)
  } else {
    const p = pointAtHeight(theta, height)
    x = p.x
    y = p.y
    z = p.z
  }
  return {
    x,
    y,
    z,
    height: 1.2 + shrubRng() * 1.2,
    phase: shrubRng(),
    hibiscus,
  }
})

export interface CrabPatrol {
  thetaMin: number
  thetaMax: number
  height: number
  speed: number
  direction: 1 | -1
  phase: number
  scale: number
}

const crabRng = createRng(0x3007)
export const GHOST_CRAB_PATROLS: CrabPatrol[] = [
  { thetaMin: 1.06, thetaMax: 1.58, height: 0.3, speed: 0.62, direction: 1, phase: crabRng(), scale: 1.0 },
  { thetaMin: 1.22, thetaMax: 1.86, height: 0.26, speed: 0.55, direction: -1, phase: crabRng(), scale: 0.9 },
  { thetaMin: 0.62, thetaMax: 1.08, height: 0.28, speed: 0.68, direction: 1, phase: crabRng(), scale: 1.05 },
  { thetaMin: 1.9, thetaMax: 2.46, height: 0.28, speed: 0.58, direction: -1, phase: crabRng(), scale: 0.95 },
  { thetaMin: 1.38, thetaMax: 2.02, height: 0.34, speed: 0.48, direction: 1, phase: crabRng(), scale: 0.85 },
  { thetaMin: 0.86, thetaMax: 1.35, height: 0.34, speed: 0.52, direction: -1, phase: crabRng(), scale: 0.88 },
  { thetaMin: 2.55, thetaMax: 3.0, height: 0.3, speed: 0.5, direction: 1, phase: crabRng(), scale: 0.92 },
  { thetaMin: 3.4, thetaMax: 3.9, height: 0.3, speed: 0.45, direction: -1, phase: crabRng(), scale: 0.86 },
]

/** Red land crabs live near the palms and leaf litter. */
export const RED_CRAB_SITES: { x: number; z: number; phase: number; distance: number }[] = [
  { x: PALMS[0].x + 1.4, z: PALMS[0].z - 1.2, phase: crabRng(), distance: 3.4 },
  { x: PALMS[3].x + 1.9, z: PALMS[3].z - 0.8, phase: crabRng(), distance: 2.8 },
  { x: PALMS[6].x + 1.2, z: PALMS[6].z - 1.7, phase: crabRng(), distance: 3.0 },
  { x: PALMS[7].x + 1.0, z: PALMS[7].z + 0.4, phase: crabRng(), distance: 2.4 },
]

/** Hermit crabs wander the wrack line. */
export const HERMIT_CRAB_SITES: { theta: number; height: number; phase: number }[] = [
  { theta: 1.12, height: 0.66, phase: crabRng() },
  { theta: 1.28, height: 0.7, phase: crabRng() },
  { theta: 1.55, height: 0.74, phase: crabRng() },
  { theta: 0.86, height: 0.72, phase: crabRng() },
  { theta: 2.02, height: 0.7, phase: crabRng() },
  { theta: 0.55, height: 0.68, phase: crabRng() },
]

export function distanceToSpawn(x: number, z: number): number {
  return Math.hypot(x - SPAWN.x, z - SPAWN.z)
}

export function isNearSpawn(x: number, z: number, radius = 1.6): boolean {
  return distanceToSpawn(x, z) < radius
}

export function isInRockZone(x: number, z: number, margin = 0): boolean {
  return Math.hypot(x - ROCK_ZONE.x, z - ROCK_ZONE.z) < ROCK_ZONE.radius + margin
}

export function isNearPool(x: number, z: number, margin = 0): boolean {
  return Math.hypot(x - POOL.x, z - POOL.z) < 3.1 + margin
}

export function isNearPalm(x: number, z: number, margin = 1.1): boolean {
  for (const palm of PALMS) {
    if (Math.hypot(x - palm.x, z - palm.z) < margin) return true
  }
  return false
}

/** True if a scattered small prop has enough room at (x, z). */
export function isClearForScatter(x: number, z: number, spawnRadius = 1.8): boolean {
  return (
    !isNearSpawn(x, z, spawnRadius) &&
    !isNearPool(x, z, 0.4) &&
    !isNearPalm(x, z, 0.8) &&
    !isInRockZone(x, z, -0.6)
  )
}
