/**
 * Small beach finds: shells, coral, starfish, sea glass, shell fragments,
 * seaweed, pebbles, coconut husks and fallen palm fronds.
 *
 * Instanced types share a handful of vertex-coloured materials; the rarer
 * larger finds (conch, starfish, coral, husks, fronds, urchins, sand dollars)
 * are baked into one merged vertex-coloured mesh. Placement is deterministic,
 * elevation-band weighted and clustered by `scatter.ts`.
 */
import * as THREE from 'three'
import { COLORS } from '../../constants.ts'
import { clamp, createRng, fbm3, randRange, smoothstep, TAU } from '../../world/noise.ts'
import { createTubeGeometry, mergeGeometries } from '../../world/geometry.ts'
import { FLOWER_PATCHES, HERO, PALMS, ROCK_ZONE, distanceToSpawn } from '../../world/layout.ts'
import { POOL, POOL_RADIUS, SPAWN, islandHeight, terrainNormal } from '../../world/terrain.ts'
import {
  LAY_ON_SIDE,
  SpacingFilter,
  slopeAlignedQuaternion,
  type BandWeights,
  type ContactShadowSpec,
  placeOnTerrain,
  sampleNearAnchor,
  sampleSpot,
  shoreAlignedYaw,
  shoreYaw,
  spotAt,
  terrainQuaternion,
  yawToward,
  type Spot,
} from './scatter.ts'

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

type PosFn = (u: number, v: number, out: THREE.Vector3) => void
type ColorFn = (u: number, v: number, p: THREE.Vector3, out: THREE.Color) => void

/**
 * Build an indexed parametric surface. `u` spans [0,1] (wrapping if wrapU),
 * `v` spans [0,1] inclusive. Position and colour callbacks use scratch objects.
 */
function parametric(nu: number, nv: number, wrapU: boolean, posFn: PosFn, colorFn: ColorFn): THREE.BufferGeometry {
  const cols = wrapU ? nu : nu + 1
  const rows = nv + 1
  const positions = new Float32Array(cols * rows * 3)
  const colors = new Float32Array(cols * rows * 3)
  const p = new THREE.Vector3()
  const c = new THREE.Color()
  let vi = 0
  for (let j = 0; j < rows; j++) {
    const v = j / nv
    for (let i = 0; i < cols; i++) {
      const u = i / nu
      posFn(u, v, p)
      colorFn(u, v, p, c)
      positions[vi] = p.x
      positions[vi + 1] = p.y
      positions[vi + 2] = p.z
      colors[vi] = c.r
      colors[vi + 1] = c.g
      colors[vi + 2] = c.b
      vi += 3
    }
  }
  const indices: number[] = []
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const iNext = wrapU ? (i + 1) % nu : i + 1
      const a = j * cols + i
      const b = j * cols + iNext
      const c2 = (j + 1) * cols + i
      const d = (j + 1) * cols + iNext
      indices.push(a, c2, b, b, c2, d)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

function paintByPosition(
  geometry: THREE.BufferGeometry,
  fn: (p: THREE.Vector3, out: THREE.Color, index: number) => void,
): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position')
  const colors = new Float32Array(pos.count * 3)
  const p = new THREE.Vector3()
  const c = new THREE.Color()
  for (let i = 0; i < pos.count; i++) {
    p.set(pos.getX(i), pos.getY(i), pos.getZ(i))
    fn(p, c, i)
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

/**
 * Scale a geometry so its largest dimension is 1, centre it on its bounding
 * box and return the half extents. Instanced pieces are positioned with
 * `placeOnTerrain` using these half extents.
 */
function normalizeCentered(geometry: THREE.BufferGeometry): { half: [number, number, number] } {
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const maxDim = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) || 1
  geometry.scale(1 / maxDim, 1 / maxDim, 1 / maxDim)
  const metrics = recenter(geometry)
  return { half: metrics.half }
}

/** Shift a geometry so its bounding box bottom sits at y=0 and it is centred in XZ. */
function sitOnGround(geometry: THREE.BufferGeometry): { height: number } {
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const cx = (box.min.x + box.max.x) * 0.5
  const cz = (box.min.z + box.max.z) * 0.5
  geometry.translate(-cx, -box.min.y, -cz)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return { height: geometry.boundingBox!.max.y }
}

function triCount(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex()
  return index ? index.count / 3 : geometry.getAttribute('position').count / 3
}

function recenter(geometry: THREE.BufferGeometry): { half: [number, number, number] } {
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const cx = (box.min.x + box.max.x) * 0.5
  const cy = (box.min.y + box.max.y) * 0.5
  const cz = (box.min.z + box.max.z) * 0.5
  geometry.translate(-cx, -cy, -cz)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const b = geometry.boundingBox!
  return { half: [(b.max.x - b.min.x) * 0.5, (b.max.y - b.min.y) * 0.5, (b.max.z - b.min.z) * 0.5] }
}

// ---------------------------------------------------------------------------
// Instanced prop geometries
// ---------------------------------------------------------------------------

/** Ribbed fan scallop, canonical dome-up, normalised to size 1. */
function buildScallopGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const cream = new THREE.Color(COLORS.shellCream)
  const pink = new THREE.Color(COLORS.shellPink)
  const peach = new THREE.Color(COLORS.shellPeach)
  const brown = new THREE.Color('#b59478')
  const geometry = parametric(
    10,
    4,
    false,
    (u, v, out) => {
      const a = (u * 2 - 1) * 1.1
      const r = 0.07 + v * 0.93
      const rib = Math.abs(Math.sin(((a + 1.1) / 2.2) * Math.PI * 11))
      const dome = 0.2 * Math.sin(Math.PI * Math.pow(v, 0.82))
      const ridges = 0.07 * r * rib * (0.35 + 0.65 * Math.sin(Math.PI * v))
      out.set(r * Math.sin(a) * 0.6, dome + ridges, 0.05 + r * Math.cos(a))
    },
    (u, v, _p, out) => {
      const a = (u * 2 - 1) * 1.1
      const rib = Math.abs(Math.sin(((a + 1.1) / 2.2) * Math.PI * 11))
      const stripe = 0.5 + 0.5 * Math.sin(a * 12.5 + 0.7)
      const r = 0.07 + v * 0.93
      out.copy(cream)
      out.lerp(pink, 0.32 * stripe * smoothstep(0.12, 0.55, v))
      out.lerp(peach, 0.25 * smoothstep(0.55, 1.0, v) * (0.35 + 0.65 * rib))
      out.lerp(brown, 0.3 * (1 - smoothstep(0.0, 0.2, r)))
      out.multiplyScalar(0.84 + 0.2 * rib)
    },
  )
  const { half } = normalizeCentered(geometry)
  return { geometry, half }
}

function clamColor(u: number, v: number, out: THREE.Color, underside: boolean): void {
  const cream = new THREE.Color(COLORS.shellCream)
  const pink = new THREE.Color(COLORS.shellPink)
  const peach = new THREE.Color(COLORS.shellPeach)
  const tan = new THREE.Color('#c2ab88')
  const stripe = 0.5 + 0.5 * Math.sin(u * TAU * 4 + 0.9)
  out.copy(cream)
  out.lerp(pink, 0.26 * stripe * (0.4 + 0.6 * Math.sin(v * Math.PI)))
  out.lerp(peach, 0.16 * (0.5 + 0.5 * Math.sin(v * 16)))
  out.lerp(tan, underside ? 0.5 : 0.18 * (1 - smoothstep(0.0, 0.3, v)))
}

/** Closed clam: two valves as one ribbed ellipsoid. */
function buildClosedClamGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const geometry = parametric(
    10,
    5,
    true,
    (u, v, out) => {
      const theta = v * Math.PI
      const st = Math.max(0.03, Math.sin(theta))
      const ct = Math.cos(theta)
      const ribs = 1 + 0.045 * Math.cos(u * TAU * 5)
      const x = 0.42 * st * Math.cos(u * TAU) * ribs
      const z = 0.55 * st * Math.sin(u * TAU) * ribs
      const yBase = ct >= 0 ? 0.34 * ct : 0.2 * ct
      const ring = 0.03 * Math.sin(theta * 15 + u * TAU * 0.5) * st * (ct >= 0 ? 1 : 0.4)
      const rib = 0.025 * Math.abs(Math.sin(u * TAU * 4 + 0.4)) * st * st
      out.set(x, yBase + ring + rib, z)
    },
    (u, v, _p, out) => clamColor(u, v, out, v > 0.55),
  )
  const { half } = normalizeCentered(geometry)
  return { geometry, half }
}

/** Slightly open clam (two bowls + pearl) merged into one geometry. */
function buildOpenClamGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const cream = new THREE.Color('#efe6d3')
  const pink = new THREE.Color(COLORS.shellPeach)
  const tan = new THREE.Color('#c2ab88')
  const pearl = new THREE.Color('#f5efe6')

  const bowl = (domeUp: boolean): THREE.BufferGeometry =>
    parametric(
      10,
      3,
      true,
      (u, v, out) => {
        const a = u * TAU
        const r = Math.max(0.04, v)
        const ribs = 1 + 0.04 * Math.cos(a * 5)
        const x = 0.4 * r * Math.cos(a) * ribs
        const z = 0.52 * r * Math.sin(a) * ribs
        const depth = 0.24 * (1 - r * r)
        const ribY = 0.02 * Math.abs(Math.sin(a * 4 + 0.4)) * (1 - r * 0.4)
        out.set(x, domeUp ? depth + ribY : -depth - ribY, z)
      },
      (u, v, _p, out) => {
        const stripe = 0.5 + 0.5 * Math.sin(u * TAU * 5 + 0.4)
        out.copy(cream)
        out.lerp(pink, domeUp ? 0.32 * stripe : 0.16 + 0.2 * stripe)
        out.lerp(tan, domeUp ? 0.22 * v : 0.1 * v)
        out.multiplyScalar(0.88 + 0.14 * Math.sin(v * Math.PI))
      },
    )

  const lower = bowl(false)
  const upper = bowl(true)
  // Hinge the upper valve open at its back edge.
  const hinge = new THREE.Matrix4()
    .makeTranslation(0, 0, -0.5)
    .multiply(new THREE.Matrix4().makeRotationX(-0.34))
    .multiply(new THREE.Matrix4().makeTranslation(0, 0.055, 0.5))
  upper.applyMatrix4(hinge)

  const pearlGeometry = new THREE.IcosahedronGeometry(0.075, 0)
  pearlGeometry.scale(1, 0.9, 1)
  pearlGeometry.translate(0.02, -0.155, 0.05)
  paintByPosition(pearlGeometry, (_p, out) => out.copy(pearl))

  const merged = mergeGeometries([lower, upper, pearlGeometry])
  lower.dispose()
  upper.dispose()
  pearlGeometry.dispose()
  const { half } = normalizeCentered(merged)
  return { geometry: merged, half }
}

/** Turret shell: stacked whorls with a helical suture, normalised to size 1. */
function buildSpiralGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const cream = new THREE.Color(COLORS.shellCream)
  const brown = new THREE.Color(COLORS.shellBrown)
  const peach = new THREE.Color(COLORS.shellPeach)
  const pale = new THREE.Color('#f3ead8')
  const whorls = 10
  const geometry = parametric(
    6,
    20,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const ridge = 0.5 + 0.5 * Math.cos(TAU * whorls * v + ang * 0.8)
      const baseR = 0.46 * (0.028 + 0.972 * Math.pow(v, 0.9))
      const grow = 1 + 0.15 * Math.pow(ridge, 1.25) * (0.3 + 0.7 * v)
      let r = baseR * grow
      const aperture = smoothstep(0.8, 1.0, v) * Math.pow(Math.max(0, Math.cos(ang)), 3)
      r *= 1 + 0.24 * aperture
      out.set(r * Math.cos(ang), (0.5 - v) * 1.9, r * Math.sin(ang) * 0.86)
    },
    (u, v, _p, out) => {
      const ang = u * TAU
      const ridge = 0.5 + 0.5 * Math.cos(TAU * whorls * v + ang * 0.8)
      out.copy(cream)
      out.lerp(brown, 0.55 * Math.pow(1 - ridge, 1.6) * (0.35 + 0.65 * v))
      out.lerp(peach, 0.22 * smoothstep(0.1, 0.9, v) * ridge)
      const aperture = smoothstep(0.82, 1.0, v) * Math.pow(Math.max(0, Math.cos(ang)), 3)
      out.lerp(pale, 0.6 * aperture)
      out.multiplyScalar(0.86 + 0.2 * ridge)
    },
  )
  const { half } = normalizeCentered(geometry)
  return { geometry, half }
}

/** Globular cowrie with spotted mantle, flattened base and dark slit. */
function buildCowrieGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const cream = new THREE.Color('#e6d6b4')
  const tan = new THREE.Color('#c7ae84')
  const spot = new THREE.Color('#6b4b2e')
  const dark = new THREE.Color('#3a2a1c')
  const geometry = parametric(
    12,
    6,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const theta = v * Math.PI
      const st = Math.max(0.02, Math.sin(theta))
      const ct = Math.cos(theta)
      const rs = st * (1 + 0.06 * ct)
      out.set(0.44 * rs * Math.cos(ang), ct * (ct >= 0 ? 0.36 : 0.2), 0.62 * rs * Math.sin(ang))
    },
    (u, v, p, out) => {
      const ang = u * TAU
      const theta = v * Math.PI
      const ct = Math.cos(theta)
      const n = fbm3(Math.cos(ang) * 2.4 + 1.3, ct * 2.6 + 0.7, Math.sin(ang) * 2.4 - 0.4, 2, 0x3005 + 91)
      const spots = smoothstep(0.55, 0.67, n)
      const bands = smoothstep(0.35, 0.6, 0.5 + 0.5 * Math.sin(theta * 9 + Math.cos(ang) * 2))
      out.copy(cream)
      out.lerp(tan, 0.4 * bands)
      out.lerp(spot, 0.85 * spots)
      // underside / aperture margin
      const under = smoothstep(-0.15, -0.75, ct)
      out.lerp(tan, 0.45 * under)
      const slit = under * (1 - smoothstep(0.02, 0.16, Math.abs(p.x) / 0.44))
      out.lerp(dark, 0.9 * slit)
    },
  )
  const { half } = normalizeCentered(geometry)
  return { geometry, half }
}

/** Small irregular rounded pebble (radius ~1, displaced). */
function buildPebbleGeometry(): { geometry: THREE.BufferGeometry; half: number } {
  const geometry = parametric(
    8,
    4,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const theta = Math.max(0.05, Math.min(Math.PI - 0.05, v * Math.PI))
      const dx = Math.sin(theta) * Math.cos(ang)
      const dy = Math.cos(theta)
      const dz = Math.sin(theta) * Math.sin(ang)
      const n = fbm3(dx * 1.7 + 3.1, dy * 1.7 - 2.2, dz * 1.7 + 0.9, 2, 0x3003 + 707)
      const r = 0.88 + 0.34 * n + 0.06 * Math.sin(ang * 3 + theta * 2)
      out.set(dx * r, dy * r, dz * r)
    },
    (_u, _v, p, out) => {
      const shade = 0.84 + 0.2 * fbm3(p.x * 2.1, p.y * 2.1, p.z * 2.1, 2, 0x3003 + 709)
      out.setRGB(shade, shade, shade)
    },
  )
  geometry.computeVertexNormals()
  return { geometry, half: 1.12 }
}

/** Shell fragment: a bent 2-triangle chip, normalised to size 1. */
function buildFragmentGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const corners: [number, number, number, number][] = [
    [-0.5, 0.0, -0.34, 0.86],
    [0.46, 0.1, -0.46, 0.98],
    [0.5, 0.03, 0.42, 1.04],
    [-0.38, 0.09, 0.5, 0.9],
  ]
  const order = [0, 2, 1, 0, 3, 2]
  const pos = new Float32Array(order.length * 3)
  const col = new Float32Array(order.length * 3)
  order.forEach((src, i) => {
    const [x, y, z, shade] = corners[src]
    pos[i * 3] = x
    pos[i * 3 + 1] = y
    pos[i * 3 + 2] = z
    col[i * 3] = shade
    col[i * 3 + 1] = shade
    col[i * 3 + 2] = shade
  })
  const chip = new THREE.BufferGeometry()
  chip.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  chip.setAttribute('color', new THREE.BufferAttribute(col, 3))
  chip.computeVertexNormals()
  const { half } = normalizeCentered(chip)
  return { geometry: chip, half }
}

/** Frosted sea glass pebble (radius ~1, irregular elongated). */
function buildGlassGeometry(): { geometry: THREE.BufferGeometry } {
  const geometry = parametric(
    6,
    3,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const theta = Math.max(0.08, Math.min(Math.PI - 0.08, v * Math.PI))
      const dx = Math.sin(theta) * Math.cos(ang)
      const dy = Math.cos(theta)
      const dz = Math.sin(theta) * Math.sin(ang)
      const n = fbm3(dx * 1.9 + 0.7, dy * 1.9 + 4.1, dz * 1.9 - 1.3, 2, 0x3006 + 17)
      const r = 0.82 + 0.4 * n
      out.set(dx * r, dy * r, dz * r)
    },
    (_u, _v, p, out) => {
      const shade = 0.9 + 0.16 * fbm3(p.x * 2.4, p.y * 2.4, p.z * 2.4, 2, 0x3006 + 19)
      out.setRGB(shade, shade, shade)
    },
  )
  geometry.computeVertexNormals()
  return { geometry }
}

/** Dried seaweed tuft: thin tangled blades lying in a low mound (size 1). */
function buildSeaweedGeometry(): { geometry: THREE.BufferGeometry; half: [number, number, number] } {
  const base = new THREE.Color('#4f3d2a')
  const tip = new THREE.Color('#7a5f3f')
  const rng = createRng(0x3005 + 505)
  const positions: number[] = []
  const colors: number[] = []
  const blades = 7
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * TAU + randRange(rng, -0.35, 0.35)
    const len = randRange(rng, 0.32, 0.52)
    const curve = randRange(rng, -0.22, 0.22)
    const width = randRange(rng, 0.07, 0.12)
    const dx = Math.cos(a)
    const dz = Math.sin(a)
    const px = -dz
    const pz = dx
    const lift = randRange(rng, 0.1, 0.3)
    const segs = 2
    for (let s = 0; s < segs; s++) {
      const t0 = s / segs
      const t1 = (s + 1) / segs
      const bx0 = dx * len * t0 + px * curve * t0 * t0
      const bz0 = dz * len * t0 + pz * curve * t0 * t0
      const bx1 = dx * len * t1 + px * curve * t1 * t1
      const bz1 = dz * len * t1 + pz * curve * t1 * t1
      const by0 = 0.03 + lift * Math.sin(Math.PI * t0) * 0.5
      const by1 = 0.03 + lift * Math.sin(Math.PI * t1) * 0.5
      const w0 = width * (1 - t0 * 0.65)
      const w1 = width * (1 - t1 * 0.65)
      const quad = [
        [bx0 - px * w0, by0, bz0 - pz * w0, t0],
        [bx0 + px * w0, by0, bz0 + pz * w0, t0],
        [bx1 + px * w1, by1, bz1 + pz * w1, t1],
        [bx0 - px * w0, by0, bz0 - pz * w0, t0],
        [bx1 + px * w1, by1, bz1 + pz * w1, t1],
        [bx1 - px * w1, by1, bz1 - pz * w1, t1],
      ]
      for (const [x, y, z, t] of quad) {
        positions.push(x, y, z)
        const c = base.clone().lerp(tip, t)
        colors.push(c.r, c.g, c.b)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  const { half } = normalizeCentered(geometry)
  return { geometry, half }
}

// ---------------------------------------------------------------------------
// Merged "finds" geometries (canonical bottom at y = 0, XZ centred)
// ---------------------------------------------------------------------------

function buildUrchinGeometry(): THREE.BufferGeometry {
  const dark = new THREE.Color(COLORS.urchin)
  const ridgeCol = new THREE.Color('#6b5368')
  const pale = new THREE.Color('#8a7488')
  const geometry = parametric(
    12,
    5,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const theta = Math.max(0.04, v * Math.PI * 0.88)
      const st = Math.sin(theta)
      const ridge = 1 + 0.06 * Math.cos(ang * 10) * st
      const rr = 0.5 * st * ridge
      out.set(rr * Math.cos(ang), 0.36 * Math.cos(theta), rr * Math.sin(ang))
    },
    (u, v, _p, out) => {
      const ridge = Math.cos(u * TAU * 10)
      out.copy(dark)
      out.lerp(ridgeCol, 0.6 * smoothstep(0.4, 0.95, ridge))
      const pore = smoothstep(0.5, 0.8, 0.5 + 0.5 * Math.sin(u * TAU * 20) * Math.sin(v * Math.PI * 8))
      out.lerp(pale, 0.22 * pore)
      out.multiplyScalar(0.82 + 0.25 * (1 - v))
    },
  )
  sitOnGround(geometry)
  return geometry
}

function buildSandDollarGeometry(): THREE.BufferGeometry {
  const cream = new THREE.Color('#e8ddc0')
  const petal = new THREE.Color('#a9987e')
  const rim = new THREE.Color('#f2ead6')
  const geometry = parametric(
    16,
    4,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const t = v * Math.PI
      const outline = 0.5 * (1 + 0.035 * Math.cos(ang * 5))
      const rad = Math.max(0.035, Math.sin(t)) * outline
      out.set(rad * Math.cos(ang), 0.075 * Math.cos(t), rad * Math.sin(ang))
    },
    (u, v, _p, out) => {
      const ang = u * TAU
      const t = v * Math.PI
      const dist = Math.abs(Math.sin(t))
      const f = Math.abs(((ang * 5) / TAU + 0.5) % 1 - 0.5) * 2
      const petalMask =
        (1 - smoothstep(0.1, 0.55, f)) * smoothstep(0.14, 0.32, dist) * (1 - smoothstep(0.62, 0.82, dist))
      const pores = smoothstep(0.6, 0.85, 0.5 + 0.5 * Math.sin(ang * 5 + dist * 14)) * petalMask * 0.5
      out.copy(cream)
      out.lerp(petal, 0.72 * petalMask + 0.3 * pores)
      out.lerp(rim, 0.45 * smoothstep(0.82, 1.0, dist))
      if (Math.cos(t) < 0) out.multiplyScalar(0.85)
    },
  )
  sitOnGround(geometry)
  return geometry
}

function buildStarfishGeometry(): THREE.BufferGeometry {
  const base = new THREE.Color(COLORS.starfish)
  const ridge = new THREE.Color('#ea8a5a')
  const bumpCol = new THREE.Color('#f3b184')
  const tipCol = new THREE.Color('#b84325')
  const geometry = parametric(
    20,
    4,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const armPhase = ang * 5
      const off = ((armPhase / TAU) % 1 + 1) % 1
      const offC = (off - 0.5) * 2
      const arm = 0.5 + 0.5 * Math.cos(offC * Math.PI)
      const R = 0.34 + 0.66 * Math.pow(arm, 0.72)
      const rad = 0.012 + v * 0.5 * R
      const cup = 1 - Math.pow(v, 1.6)
      const armCentre = 1 - Math.abs(offC)
      const bumps = 0.032 * Math.pow(Math.max(0, Math.sin(v * 9.5 + 0.4)), 2) * (0.35 + 0.65 * arm)
      const ridgeBump = 0.018 * Math.cos(offC * Math.PI * 4) * v * (1 - v * 0.3)
      const y = 0.145 * cup * (0.45 + 0.55 * arm) + bumps + ridgeBump - 0.02 * v * v - 0.03 * smoothstep(0.55, 1, armCentre) * v
      out.set(rad * Math.cos(ang), y, rad * Math.sin(ang))
    },
    (u, v, _p, out) => {
      const ang = u * TAU
      const off = ((ang * 5) / TAU % 1 + 1) % 1
      const offC = (off - 0.5) * 2
      const armCentre = 1 - Math.abs(offC)
      const bump = Math.pow(Math.max(0, Math.sin(v * 9.5 + 0.4)), 2)
      out.copy(base)
      out.lerp(ridge, 0.55 * armCentre * (0.4 + 0.6 * v))
      out.lerp(bumpCol, 0.7 * bump * armCentre * (0.4 + 0.6 * v))
      out.lerp(tipCol, 0.55 * smoothstep(0.65, 1.0, v) * armCentre)
      out.multiplyScalar(0.85 + 0.2 * (1 - v))
    },
  )
  sitOnGround(geometry)
  return geometry
}

/** Conch: spiral spire along -Z with a flared pink-mouthed lip facing +Z. Normalised to max dim 1. */
function buildConchGeometry(): THREE.BufferGeometry {
  const outer = new THREE.Color('#cdb897')
  const groove = new THREE.Color('#8a6f4c')
  const inner = new THREE.Color('#e79b86')
  const innerDeep = new THREE.Color('#c9735f')
  const algae = new THREE.Color('#7f8c5c')
  const pale = new THREE.Color('#efe4cd')

  const spire = parametric(
    8,
    10,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const ridge = 0.5 + 0.5 * Math.cos(TAU * 5 * v + ang * 0.8)
      const baseR = 0.45 * (0.035 + 0.965 * Math.pow(v, 1.35))
      const grow = 1 + 0.14 * Math.pow(ridge, 1.2) * (0.3 + 0.7 * v)
      const r = baseR * grow
      out.set(r * Math.cos(ang), r * 0.82 * Math.sin(ang) + 0.05, -0.62 + v * 0.74)
    },
    (u, v, p, out) => {
      const ang = u * TAU
      const ridge = 0.5 + 0.5 * Math.cos(TAU * 5 * v + ang * 0.8)
      const n = fbm3(p.x * 2.6 + 1.1, p.y * 2.6 - 0.6, p.z * 2.6 + 2.3, 3, 0x3005 + 301)
      out.copy(outer)
      out.lerp(groove, 0.6 * Math.pow(1 - ridge, 1.5) * (0.4 + 0.6 * v))
      out.lerp(pale, 0.3 * ridge * smoothstep(0.2, 0.9, v))
      out.lerp(algae, 0.55 * smoothstep(0.55, 0.72, n))
      out.multiplyScalar(0.86 + 0.16 * ridge)
    },
  )

  const lip = parametric(
    8,
    4,
    false,
    (u, v, out) => {
      const a = (u * 2 - 1) * 1.25
      const r = 0.05 + v * 0.95
      const rim = 1 + 0.05 * Math.sin(a * 8) * r
      const R = (0.06 + 0.52 * r) * rim
      const x = R * Math.sin(a) * 0.8
      const z = 0.16 + R * Math.cos(a) * 0.9
      const y = -0.18 + r * (0.24 + 0.2 * Math.cos(a)) + 0.05 * Math.sin(r * Math.PI) * Math.sin(a * 2)
      out.set(x, y, z)
    },
    (u, v, p, out) => {
      const a = (u * 2 - 1) * 1.25
      const mouth = 1 - smoothstep(0.12, 0.62, v)
      const n = fbm3(p.x * 3.1 - 0.7, p.y * 3.1 + 1.9, p.z * 3.1 - 2.2, 3, 0x3005 + 317)
      out.copy(outer)
      out.lerp(inner, mouth * 0.92)
      out.lerp(innerDeep, mouth * 0.55 * smoothstep(0.3, 1.0, Math.abs(a)))
      out.lerp(algae, 0.6 * smoothstep(0.52, 0.7, n) * (1 - mouth))
      out.lerp(pale, 0.4 * smoothstep(0.82, 1.0, v) * (1 - mouth * 0.5))
      out.multiplyScalar(0.9 + 0.12 * Math.cos(a))
    },
  )

  const merged = mergeGeometries([spire, lip])
  spire.dispose()
  lip.dispose()
  normalizeCentered(merged)
  sitOnGround(merged)
  return merged
}

interface CoralBranchSpec {
  points: [number, number, number][]
  r0: number
  r1: number
}

function buildCoralGeometry(seed: number, size: number, pinkTint: boolean): THREE.BufferGeometry {
  const rng = createRng(seed)
  const baseCol = new THREE.Color(pinkTint ? '#d9a390' : '#e2d5bb')
  const tipCol = new THREE.Color(pinkTint ? '#f0c4b2' : '#f5ecd9')
  const cavity = new THREE.Color('#7d6a55')

  const s = size
  const branches: CoralBranchSpec[] = []
  // Main stem with two side branches and a fork.
  const leanX = randRange(rng, -0.05, 0.05)
  const leanZ = randRange(rng, -0.04, 0.04)
  branches.push({
    points: [
      [0, 0, 0],
      [leanX * 0.5, s * 0.38, leanZ * 0.5],
      [leanX, s * 0.74, leanZ],
    ],
    r0: s * 0.085,
    r1: s * 0.048,
  })
  branches.push({
    points: [
      [leanX * 0.4, s * 0.32, leanZ * 0.4],
      [leanX * 0.4 - s * 0.18, s * 0.52, leanZ * 0.4 + s * 0.06],
      [leanX * 0.4 - s * 0.3, s * 0.76, leanZ * 0.4 + s * 0.14],
    ],
    r0: s * 0.055,
    r1: s * 0.032,
  })
  branches.push({
    points: [
      [leanX * 0.8, s * 0.6, leanZ * 0.8],
      [leanX * 0.8 + s * 0.2, s * 0.78, leanZ * 0.8 - s * 0.08],
      [leanX * 0.8 + s * 0.32, s * 0.92, leanZ * 0.8 - s * 0.12],
    ],
    r0: s * 0.046,
    r1: s * 0.026,
  })
  branches.push({
    points: [
      [leanX * 0.2, s * 0.16, leanZ * 0.2],
      [leanX * 0.2 + s * 0.16, s * 0.24, leanZ * 0.2 + s * 0.12],
      [leanX * 0.2 + s * 0.24, s * 0.38, leanZ * 0.2 + s * 0.2],
    ],
    r0: s * 0.04,
    r1: s * 0.024,
  })

  const parts: THREE.BufferGeometry[] = []
  for (const branch of branches) {
    const pts = branch.points.map(([x, y, z]) => new THREE.Vector3(x, y, z))
    const tube = createTubeGeometry({
      points: pts,
      segments: 4,
      radialSegments: 5,
      radius: (t) => {
        const taper = branch.r0 + (branch.r1 - branch.r0) * Math.pow(t, 0.8)
        const bulge = 1 + 0.1 * Math.sin(t * 8 + seed * 0.1)
        const end = Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(0.985, 0.08 + t * 0.92))), 0.25)
        return taper * bulge * end
      },
      uvRepeatV: 1,
      twist: 0.4,
    })
    const pos = tube.getAttribute('position')
    const uv = tube.getAttribute('uv')
    const colors = new Float32Array(pos.count * 3)
    const c = new THREE.Color()
    for (let i = 0; i < pos.count; i++) {
      const t = clamp(uv.getY(i), 0, 1)
      const n = fbm3(pos.getX(i) * 12, pos.getY(i) * 12, pos.getZ(i) * 12, 2, seed + 3)
      c.copy(baseCol).lerp(tipCol, smoothstep(0.15, 1.0, t))
      c.lerp(cavity, (1 - smoothstep(0.0, 0.22, t)) * 0.6)
      c.multiplyScalar(0.88 + 0.2 * n)
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
    }
    tube.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    parts.push(tube)
  }
  const merged = mergeGeometries(parts)
  for (const p of parts) p.dispose()
  sitOnGround(merged)
  return merged
}

function buildCoconutHuskGeometry(flipped: boolean): THREE.BufferGeometry {
  const outer = new THREE.Color('#6b4e36')
  const outerDark = new THREE.Color('#4f3a29')
  const inner = new THREE.Color('#c7ab80')
  const rim = new THREE.Color('#8a6a49')
  const geometry = parametric(
    10,
    6,
    true,
    (u, v, out) => {
      const ang = u * TAU
      const outerSide = v < 0.5
      const t = outerSide ? v * 2 : (1 - v) * 2
      const th = t * Math.PI * 0.5
      const rr = (outerSide ? 0.13 : 0.114) * Math.sin(Math.max(0.04, th))
      const yy = 0.085 * (1 - Math.cos(th)) + (outerSide ? 0 : 0.004)
      out.set(rr * Math.cos(ang) * (1 + 0.03 * Math.sin(ang * 3)), yy, rr * Math.sin(ang))
    },
    (u, v, p, out) => {
      const ang = u * TAU
      const outerSide = v < 0.5
      const fiber = fbm3(Math.cos(ang) * 4.0, p.y * 26, Math.sin(ang) * 4.0, 3, 0x3005 + 401)
      if (outerSide) {
        out.copy(outer).lerp(outerDark, smoothstep(0.35, 0.75, fiber))
        out.lerp(rim, 0.35 * smoothstep(0.4, 0.5, v))
      } else {
        out.copy(inner).lerp(rim, 0.25 * smoothstep(0.7, 1.0, v))
        out.multiplyScalar(0.9 + 0.12 * fiber)
      }
    },
  )
  if (flipped) geometry.rotateX(Math.PI)
  sitOnGround(geometry)
  return geometry
}

function buildPalmFrondGeometry(seed: number): THREE.BufferGeometry {
  const rng = createRng(seed)
  const rachisDark = new THREE.Color('#7d6036')
  const rachisLight = new THREE.Color('#a79a52')
  const leafBase = new THREE.Color('#8b6b3a')
  const leafTip = new THREE.Color('#b89b63')
  const leafDark = new THREE.Color('#6f5630')

  const length = randRange(rng, 2.0, 2.25)
  const arch = randRange(rng, 0.16, 0.24)
  const sideCurve = randRange(rng, -0.18, 0.18)
  const pointAt = (t: number): [number, number, number] => {
    const x = -length * 0.5 + t * length
    const y = 0.04 + arch * Math.sin(Math.PI * t * 0.9) - 0.09 * t * t
    const z = sideCurve * Math.sin(t * 2.2 + 0.3) - sideCurve * 0.4
    return [x, y, z]
  }
  const control: THREE.Vector3[] = []
  for (let i = 0; i < 7; i++) {
    const [x, y, z] = pointAt(i / 6)
    control.push(new THREE.Vector3(x, y, z))
  }
  const rachis = createTubeGeometry({
    points: control,
    segments: 8,
    radialSegments: 4,
    radius: (t) => 0.024 * (1 - 0.72 * t) * Math.pow(Math.max(0, Math.sin(Math.PI * (0.06 + t * 0.94))), 0.2),
    uvRepeatV: 1,
    twist: 0.3,
  })
  const rp = rachis.getAttribute('position')
  const rcols = new Float32Array(rp.count * 3)
  const rc = new THREE.Color()
  for (let i = 0; i < rp.count; i++) {
    const t = clamp((rp.getX(i) + length * 0.5) / length, 0, 1)
    rc.copy(rachisDark).lerp(rachisLight, smoothstep(0.2, 1.0, t))
    rc.multiplyScalar(0.88 + 0.18 * fbm3(rp.getX(i) * 7, rp.getY(i) * 7, rp.getZ(i) * 7, 2, seed + 1))
    rcols[i * 3] = rc.r
    rcols[i * 3 + 1] = rc.g
    rcols[i * 3 + 2] = rc.b
  }
  rachis.setAttribute('color', new THREE.BufferAttribute(rcols, 3))

  // Leaflets as thin tapered quads on both sides of the rachis.
  const positions: number[] = []
  const colors: number[] = []
  const stations = 18
  for (let k = 0; k < stations; k++) {
    const t = 0.16 + (k / (stations - 1)) * 0.8
    const base = pointAt(t)
    const next = pointAt(Math.min(1, t + 0.02))
    const fx = next[0] - base[0]
    const fz = next[2] - base[2]
    const fl = Math.hypot(fx, fz) || 1
    const ux = fx / fl
    const uz = fz / fl
    for (const side of [-1, 1]) {
      const L = (0.36 * (1 - 0.55 * t) + 0.07) * randRange(rng, 0.85, 1.12)
      const droop = randRange(rng, 0.05, 0.12)
      const lateralX = -uz * side
      const lateralZ = ux * side
      const w0 = 0.026
      const bx = base[0] + lateralX * 0.02
      const by = base[1] - 0.006
      const bz = base[2] + lateralZ * 0.02
      const mx = base[0] + lateralX * L * 0.55 + ux * 0.05
      const my = base[1] - droop * 0.3 + 0.035 * Math.sin(t * 3.1)
      const mz = base[2] + lateralZ * L * 0.55 + uz * 0.05
      const tx = base[0] + lateralX * L + ux * 0.11
      const ty = base[1] - droop - 0.02
      const tz = base[2] + lateralZ * L + uz * 0.11
      const w1 = w0 * 0.8
      // Three triangles per leaflet: quad from base to mid, then a tapering tip triangle.
      const b0 = [bx - ux * w0, by, bz - uz * w0]
      const b1 = [bx + ux * w0, by, bz + uz * w0]
      const m0 = [mx - ux * w1, my, mz - uz * w1]
      const m1 = [mx + ux * w1, my, mz + uz * w1]
      const verts = [b0, b1, m1, b0, m1, m0, m0, m1, [tx, ty, tz]]
      for (let vi = 0; vi < verts.length; vi++) {
        const vtx = verts[vi]
        positions.push(vtx[0], vtx[1], vtx[2])
        const col = leafBase.clone().lerp(leafTip, vi % 3 === 2 ? 1 : vi % 3 === 1 ? 0.55 : 0.1)
        if (randRange(rng, 0, 1) < 0.25) col.lerp(leafDark, 0.5)
        colors.push(col.r, col.g, col.b)
      }
    }
  }
  const leaflets = new THREE.BufferGeometry()
  leaflets.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  leaflets.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  leaflets.computeVertexNormals()

  const merged = mergeGeometries([rachis, leaflets])
  rachis.dispose()
  leaflets.dispose()
  // Sit the frond so its lowest leaflet tip is at y = 0.
  sitOnGround(merged)
  return merged
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

interface ExcludeCircle {
  x: number
  z: number
  r: number
}

interface InstancedSpec {
  name: string
  geometry: THREE.BufferGeometry
  transforms: THREE.Matrix4[]
  colors: THREE.Color[] | null
  material: THREE.Material
  castShadow: boolean
  receiveShadow: boolean
  renderOrder?: number
  triangles: number
}

export interface ShellBuild {
  group: THREE.Group
  shadows: ContactShadowSpec[]
  disposal: { dispose(): void }[]
  stats: { drawCalls: number; triangles: number; instancedTriangles: number; mergedTriangles: number; counts: Record<string, number> }
}

function makeExcludes(extra: ExcludeCircle[] = []): ExcludeCircle[] {
  return [
    { x: HERO.conch.x, z: HERO.conch.z, r: 0.26 },
    { x: HERO.bottleSwash.x, z: HERO.bottleSwash.z, r: 0.3 },
    { x: HERO.floatingBottle.x, z: HERO.floatingBottle.z, r: 0.24 },
    { x: HERO.driftwood.x, z: HERO.driftwood.z, r: 0.42 },
    { x: HERO.uprightBottle.x, z: HERO.uprightBottle.z, r: 0.16 },
    { x: HERO.westAmberBottle.x, z: HERO.westAmberBottle.z, r: 0.14 },
    { x: HERO.westDriftwood.x, z: HERO.westDriftwood.z, r: 0.42 },
    { x: HERO.shellCluster.x, z: HERO.shellCluster.z, r: 0.72 },
    { x: HERO.glassCluster.x, z: HERO.glassCluster.z, r: 0.46 },
    ...extra,
  ]
}

function clearOf(excludes: ExcludeCircle[], spot: Spot): boolean {
  for (const e of excludes) {
    if (Math.hypot(spot.x - e.x, spot.z - e.z) < e.r) return false
  }
  return true
}

function scatterAccept(excludes: ExcludeCircle[], spacing?: SpacingFilter) {
  return (spot: Spot): boolean => {
    if (!clearOf(excludes, spot)) return false
    if (spacing && !spacing.accept(spot)) return false
    return true
  }
}

function makeInstancedMesh(spec: InstancedSpec): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(spec.geometry, spec.material, spec.transforms.length)
  mesh.name = spec.name
  for (let i = 0; i < spec.transforms.length; i++) mesh.setMatrixAt(i, spec.transforms[i])
  mesh.instanceMatrix.needsUpdate = true
  if (spec.colors) {
    for (let i = 0; i < spec.colors.length; i++) mesh.setColorAt(i, spec.colors[i])
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }
  mesh.castShadow = spec.castShadow
  mesh.receiveShadow = spec.receiveShadow
  if (spec.renderOrder !== undefined) mesh.renderOrder = spec.renderOrder
  mesh.frustumCulled = false
  return mesh
}

/** Place a merged find geometry (already sitting on y=0, centred in XZ) on the terrain. */
function placeFind(
  geometry: THREE.BufferGeometry,
  height: number,
  spot: Spot,
  yaw: number,
  scale: number,
  sink: number,
  lift = 0,
): THREE.BufferGeometry {
  const q = terrainQuaternion(spot, yaw)
  const dip = sink * height * scale - lift
  const pos = new THREE.Vector3(
    spot.x - spot.normal[0] * dip,
    spot.y - spot.normal[1] * dip,
    spot.z - spot.normal[2] * dip,
  )
  const m = new THREE.Matrix4().compose(pos, q, new THREE.Vector3(scale, scale, scale))
  geometry.applyMatrix4(m)
  return geometry
}

export function buildShells(): ShellBuild {
  const disposal: { dispose(): void }[] = []
  const shadows: ContactShadowSpec[] = []
  const group = new THREE.Group()
  group.name = 'BeachFinds'

  // Shared materials ---------------------------------------------------------
  const shellMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.48,
    metalness: 0,
    side: THREE.DoubleSide,
  })
  const matteMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    metalness: 0,
    side: THREE.DoubleSide,
  })
  const cowrieMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.18,
    metalness: 0,
    clearcoat: 0.85,
    clearcoatRoughness: 0.1,
    ior: 1.5,
    envMapIntensity: 1.2,
    side: THREE.DoubleSide,
  })
  const seaGlassMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    roughness: 0.42,
    metalness: 0,
    clearcoat: 0.35,
    clearcoatRoughness: 0.25,
    ior: 1.45,
    depthWrite: true,
    envMapIntensity: 1.1,
    side: THREE.FrontSide,
  })
  disposal.push(shellMat, matteMat, cowrieMat, seaGlassMat)

  const specs: InstancedSpec[] = []
  const counts: Record<string, number> = {}

  const heroSpotAt = (anchor: { x: number; z: number }): Spot => spotAt(anchor.x, anchor.z)

  // -------------------------------------------------------------------------
  // Scallops (30): 8 in the hero shell cluster, 22 scattered
  // -------------------------------------------------------------------------
  {
    const rng = createRng(0x3005 + 1)
    const { geometry, half } = buildScallopGeometry()
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#e9ddc8', '#dda48c', '#e79b86', '#f0e6d4', '#cf9a80', '#e3c9a8']
    const add = (spot: Spot, size: number) => {
      const yaw = shoreAlignedYaw(spot, rng)
      const sink = randRange(rng, 0.18, 0.38)
      transforms.push(placeOnTerrain(spot, { yaw, scale: size, halfHeight: half[1], sink, lift: 0.002 }))
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.86, 1.06))
      colors.push(c)
    }
    const clusterSpacing = new SpacingFilter(0.075)
    for (let i = 0; i < 8; i++) {
      const spot = sampleNearAnchor(rng, HERO.shellCluster, 0.55, 0.35, (s) => {
        if (Math.hypot(s.x - HERO.bottleSwash.x, s.z - HERO.bottleSwash.z) < 0.3) return false
        return clusterSpacing.accept(s)
      })
      add(spot, randRange(rng, 0.062, 0.088))
    }
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.07)
    for (let i = 0; i < 22; i++) {
      const spot = sampleSpot(rng, { seed: 0x3005 + 1, jitter: 0.55, accept: scatterAccept(excludes, spacing) })
      add(spot, randRange(rng, 0.06, 0.09))
    }
    specs.push({ name: 'Scallops', geometry, transforms, colors, material: shellMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.scallops = transforms.length
  }

  // -------------------------------------------------------------------------
  // Clams: 15 closed + 9 slightly open (hero cluster: 4 closed, 2 open)
  // -------------------------------------------------------------------------
  {
    const { geometry, half } = buildClosedClamGeometry()
    const rng = createRng(0x3005 + 2)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#e9ddc8', '#d9c3a0', '#dda48c', '#f0e6d6', '#c7ac8b']
    const add = (spot: Spot, size: number) => {
      const yaw = shoreAlignedYaw(spot, rng)
      transforms.push(
        placeOnTerrain(spot, { yaw, scale: size, halfHeight: half[1], sink: randRange(rng, 0.24, 0.4), lift: 0.002 }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.86, 1.05))
      colors.push(c)
    }
    const clusterSpacing = new SpacingFilter(0.07)
    for (let i = 0; i < 4; i++) {
      const spot = sampleNearAnchor(rng, HERO.shellCluster, 0.58, 0.35, (s) => {
        if (Math.hypot(s.x - HERO.bottleSwash.x, s.z - HERO.bottleSwash.z) < 0.3) return false
        return clusterSpacing.accept(s)
      })
      add(spot, randRange(rng, 0.045, 0.066))
    }
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.075)
    for (let i = 0; i < 11; i++) {
      const spot = sampleSpot(rng, { seed: 0x3005 + 2, jitter: 0.5, accept: scatterAccept(excludes, spacing) })
      add(spot, randRange(rng, 0.04, 0.065))
    }
    specs.push({ name: 'ClamsClosed', geometry, transforms, colors, material: shellMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.clamsClosed = transforms.length
  }
  {
    const { geometry, half } = buildOpenClamGeometry()
    const rng = createRng(0x3005 + 22)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#f1e7d6', '#e6d3bb', '#dcb9a0', '#f4ece0']
    const add = (spot: Spot, size: number) => {
      const yaw = shoreAlignedYaw(spot, rng)
      transforms.push(
        placeOnTerrain(spot, { yaw, scale: size, halfHeight: half[1], sink: randRange(rng, 0.2, 0.34), lift: 0.002 }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      colors.push(c)
    }
    const clusterSpacing = new SpacingFilter(0.08)
    for (let i = 0; i < 2; i++) {
      const spot = sampleNearAnchor(rng, HERO.shellCluster, 0.5, 0.35, (s) => {
        if (Math.hypot(s.x - HERO.bottleSwash.x, s.z - HERO.bottleSwash.z) < 0.32) return false
        return clusterSpacing.accept(s)
      })
      add(spot, randRange(rng, 0.05, 0.07))
    }
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.1)
    for (let i = 0; i < 7; i++) {
      const spot = sampleSpot(rng, { seed: 0x3005 + 22, jitter: 0.5, accept: scatterAccept(excludes, spacing) })
      add(spot, randRange(rng, 0.045, 0.07))
    }
    specs.push({ name: 'ClamsOpen', geometry, transforms, colors, material: shellMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.clamsOpen = transforms.length
  }

  // -------------------------------------------------------------------------
  // Spiral / turret shells (28): 6 hero cluster, 22 scattered
  // -------------------------------------------------------------------------
  {
    const { geometry, half } = buildSpiralGeometry()
    const rng = createRng(0x3005 + 3)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#e9ddc8', '#d8c2a0', '#dda48c', '#c9ab84', '#f0e6d4', '#b99a78']
    const lyingHalf = Math.max(half[0], half[2])
    const add = (spot: Spot, size: number) => {
      const yaw = shoreAlignedYaw(spot, rng, (45 * Math.PI) / 180)
      transforms.push(
        placeOnTerrain(spot, {
          yaw,
          baseQ: LAY_ON_SIDE,
          scale: size,
          halfHeight: lyingHalf,
          sink: randRange(rng, 0.16, 0.36),
          lift: 0.002,
        }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.85, 1.05))
      colors.push(c)
    }
    const clusterSpacing = new SpacingFilter(0.065)
    for (let i = 0; i < 6; i++) {
      const spot = sampleNearAnchor(rng, HERO.shellCluster, 0.54, 0.35, (s) => {
        if (Math.hypot(s.x - HERO.bottleSwash.x, s.z - HERO.bottleSwash.z) < 0.3) return false
        return clusterSpacing.accept(s)
      })
      add(spot, randRange(rng, 0.048, 0.088))
    }
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.07)
    for (let i = 0; i < 22; i++) {
      const spot = sampleSpot(rng, { seed: 0x3005 + 3, jitter: 0.5, accept: scatterAccept(excludes, spacing) })
      add(spot, randRange(rng, 0.045, 0.09))
    }
    specs.push({ name: 'SpiralShells', geometry, transforms, colors, material: shellMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.spirals = transforms.length
  }

  // -------------------------------------------------------------------------
  // Cowries (6)
  // -------------------------------------------------------------------------
  {
    const { geometry, half } = buildCowrieGeometry()
    const rng = createRng(0x3005 + 4)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#f0e2c4', '#e3cfa8', '#d4b78e', '#cab593']
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.25)
    const weights: BandWeights = [0.55, 0.2, 0.25, 0]
    for (let i = 0; i < 6; i++) {
      const spot = sampleSpot(rng, { weights, seed: 0x3005 + 4, jitter: 0.45, accept: scatterAccept(excludes, spacing) })
      const yaw = shoreAlignedYaw(spot, rng)
      transforms.push(
        placeOnTerrain(spot, {
          yaw,
          scale: randRange(rng, 0.05, 0.08),
          halfHeight: half[1],
          sink: randRange(rng, 0.2, 0.36),
          lift: 0.002,
        }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.88, 1.05))
      colors.push(c)
    }
    specs.push({ name: 'Cowries', geometry, transforms, colors, material: cowrieMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.cowries = transforms.length
  }

  // -------------------------------------------------------------------------
  // Shell fragments (120): 12 around hero cluster, 108 scattered
  // -------------------------------------------------------------------------
  {
    const { geometry, half } = buildFragmentGeometry()
    const rng = createRng(0x3005 + 5)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#e9ddc8', '#f0e6d4', '#dda48c', '#e79b86', '#d8c2a0', '#c9a27e', '#b98d70']
    const add = (spot: Spot, size: number) => {
      const yaw = rng() * TAU
      transforms.push(
        placeOnTerrain(spot, { yaw, scale: size, halfHeight: half[1], sink: randRange(rng, 0.28, 0.45), lift: 0.002 }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.86, 1.05))
      colors.push(c)
    }
    const heroExcl = makeExcludes()
    for (let i = 0; i < 12; i++) {
      const spot = sampleNearAnchor(rng, HERO.shellCluster, 0.62, 0.35, (s) => clearOf(heroExcl, s))
      add(spot, randRange(rng, 0.014, 0.03))
    }
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.022)
    for (let i = 0; i < 108; i++) {
      const spot = sampleSpot(rng, { seed: 0x3005 + 5, jitter: 0.6, accept: scatterAccept(excludes, spacing) })
      add(spot, randRange(rng, 0.012, 0.03))
    }
    specs.push({ name: 'ShellFragments', geometry, transforms, colors, material: shellMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.fragments = transforms.length
  }

  // -------------------------------------------------------------------------
  // Sea glass (40): 25 in the hero glass cluster, 15 scattered
  // -------------------------------------------------------------------------
  {
    const { geometry } = buildGlassGeometry()
    const rng = createRng(0x3006)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#9FD4C4', '#9FD4C4', '#B9DDE0', '#B9DDE0', '#7BA57C', '#E3D6B8']
    const add = (spot: Spot, size: number) => {
      const yaw = shoreAlignedYaw(spot, rng, (60 * Math.PI) / 180)
      const sx = size * randRange(rng, 0.85, 1.3)
      const sy = size * randRange(rng, 0.36, 0.5)
      const sz = size * randRange(rng, 0.72, 1.05)
      transforms.push(
        placeOnTerrain(spot, {
          yaw,
          scale: [sx, sy, sz],
          halfHeight: 1,
          sink: randRange(rng, 0.22, 0.44),
          lift: 0.0015,
        }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      colors.push(c)
    }
    const clusterSpacing = new SpacingFilter(0.028)
    for (let i = 0; i < 25; i++) {
      const spot = sampleNearAnchor(rng, HERO.glassCluster, 0.5, 0.35, (s) => {
        if (Math.hypot(s.x - HERO.bottleSwash.x, s.z - HERO.bottleSwash.z) < 0.22) return false
        if (Math.hypot(s.x - HERO.conch.x, s.z - HERO.conch.z) < 0.26) return false
        return clusterSpacing.accept(s)
      })
      add(spot, randRange(rng, 0.007, 0.0125))
    }
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.05)
    for (let i = 0; i < 15; i++) {
      const spot = sampleSpot(rng, { seed: 0x3006, jitter: 0.5, accept: scatterAccept(excludes, spacing) })
      add(spot, randRange(rng, 0.007, 0.0125))
    }
    specs.push({ name: 'SeaGlass', geometry, transforms, colors, material: seaGlassMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.seaGlass = transforms.length
  }

  // -------------------------------------------------------------------------
  // Dried seaweed tufts (24)
  // -------------------------------------------------------------------------
  {
    const { geometry, half } = buildSeaweedGeometry()
    const rng = createRng(0x3005 + 7)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = ['#5b4630', '#6b5338', '#4f3d2a', '#7a5f3f', '#5a4a33']
    const excludes = makeExcludes()
    const spacing = new SpacingFilter(0.16)
    const weights: BandWeights = [0.6, 0.08, 0.27, 0.05]
    for (let i = 0; i < 24; i++) {
      const spot = sampleSpot(rng, { weights, seed: 0x3005 + 7, jitter: 0.55, accept: scatterAccept(excludes, spacing) })
      const yaw = rng() * TAU
      transforms.push(
        placeOnTerrain(spot, {
          yaw,
          scale: randRange(rng, 0.055, 0.105),
          halfHeight: half[1],
          sink: randRange(rng, 0.18, 0.36),
          lift: 0.002,
        }),
      )
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.85, 1.08))
      colors.push(c)
    }
    specs.push({ name: 'Seaweed', geometry, transforms, colors, material: matteMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.seaweed = transforms.length
  }

  // -------------------------------------------------------------------------
  // Pebbles and coral rubble (72)
  // -------------------------------------------------------------------------
  {
    const { geometry, half } = buildPebbleGeometry()
    const rng = createRng(0x3003 + 900)
    const transforms: THREE.Matrix4[] = []
    const colors: THREE.Color[] = []
    const palette = [
      '#6d6a64',
      '#8a857c',
      '#b3a58c',
      '#59493c',
      '#9c9488',
      '#d2c6ac',
      '#7a6650',
      '#c9a08e',
      '#a39a8a',
    ]
    const addAt = (spot: Spot, size: number) => {
      const yaw = rng() * TAU
      const sx = size * randRange(rng, 0.85, 1.2)
      const sy = size * randRange(rng, 0.48, 0.72)
      const sz = size * randRange(rng, 0.78, 1.25)
      transforms.push(placeOnTerrain(spot, { yaw, scale: [sx, sy, sz], halfHeight: half, sink: randRange(rng, 0.22, 0.42), lift: 0.001 }))
      const c = new THREE.Color(palette[Math.floor(rng() * palette.length)])
      c.multiplyScalar(randRange(rng, 0.85, 1.08))
      colors.push(c)
    }
    // 1) Around the tide pool rim and rock zone (24)
    let placed = 0
    let guard = 0
    while (placed < 24 && guard++ < 400) {
      const localAngle = rng() * TAU
      const dist = POOL_RADIUS + randRange(rng, 0.7, 4.6)
      const x = POOL.x + Math.cos(localAngle) * dist
      const z = POOL.z + Math.sin(localAngle) * dist
      if (Math.hypot(x - POOL.x, z - POOL.z) < POOL_RADIUS + 0.6) continue
      if (Math.hypot(x - ROCK_ZONE.x, z - ROCK_ZONE.z) > ROCK_ZONE.radius + 3.2) continue
      if (distanceToSpawn(x, z) < 1.8) continue
      if (Math.hypot(x - HERO.tidePoolBottle.x, z - HERO.tidePoolBottle.z) < 0.3) continue
      const y = islandHeight(x, z)
      if (y < -0.4 || y > 1.35) continue
      const spot: Spot = { x, y, z, theta: Math.atan2(z, x), normal: terrainNormal(x, z), band: 'wrack' }
      addAt(spot, randRange(rng, 0.025, 0.07))
      placed++
    }
    // 2) East reef rubble and shallow water east (10)
    const eastAccept = (spot: Spot) => {
      if (spot.x < 22 || spot.z > 20) return false
      return true
    }
    for (let i = 0; i < 10; i++) {
      const spot = sampleSpot(rng, {
        weights: [0.15, 0, 0.35, 0.5],
        seed: 0x3003 + 901,
        jitter: 0.75,
        clusterChance: 1,
        accept: eastAccept,
      })
      addAt(spot, randRange(rng, 0.03, 0.075))
    }
    // 3) Tide line scatter (20)
    const excludes = makeExcludes()
    const tideSpacing = new SpacingFilter(0.14)
    for (let i = 0; i < 20; i++) {
      const spot = sampleSpot(rng, {
        weights: [0.72, 0, 0.28, 0],
        seed: 0x3003 + 902,
        jitter: 0.6,
        accept: scatterAccept(excludes, tideSpacing),
      })
      addAt(spot, randRange(rng, 0.025, 0.062))
    }
    // 4) Under shallow water (18)
    const shallowSpacing = new SpacingFilter(0.14)
    for (let i = 0; i < 18; i++) {
      const spot = sampleSpot(rng, {
        weights: [0, 0, 0, 1],
        seed: 0x3003 + 903,
        jitter: 0.7,
        accept: scatterAccept(excludes, shallowSpacing),
      })
      addAt(spot, randRange(rng, 0.028, 0.068))
    }
    specs.push({ name: 'Pebbles', geometry, transforms, colors, material: matteMat, castShadow: false, receiveShadow: true, triangles: triCount(geometry) })
    counts.pebbles = transforms.length
  }

  // -------------------------------------------------------------------------
  // Merged finds: conch, starfish, coral, urchins, sand dollars, husks, fronds
  // -------------------------------------------------------------------------
  const findParts: THREE.BufferGeometry[] = []

  // Conches (3): hero 22cm lip towards the spawn, plus two scattered on the wrack line.
  {
    const geometry = buildConchGeometry()
    geometry.computeBoundingBox()
    const height = geometry.boundingBox!.max.y - geometry.boundingBox!.min.y
    const hero = heroSpotAt(HERO.conch)
    const yaw = yawToward(hero.x, hero.z, SPAWN.x, SPAWN.z)
    const heroGeom = geometry.clone()
    // Slight roll so the pink lip reads from the spawn view.
    heroGeom.rotateZ(0.09)
    placeFind(heroGeom, height, hero, yaw, 0.22, 0.1, 0.004)
    findParts.push(heroGeom)
    shadows.push({ x: hero.x, z: hero.z, radius: 0.24 })
    counts.conch = 3

    const rng = createRng(0x3005 + 303)
    const excludes = makeExcludes()
    const spotA = sampleSpot(rng, { weights: [0.85, 0.15, 0, 0], seed: 0x3005 + 303, jitter: 0.7, accept: scatterAccept(excludes) })
    const geomA = geometry.clone()
    placeFind(geomA, height, spotA, rng() * TAU, randRange(rng, 0.15, 0.18), randRange(rng, 0.12, 0.2), 0.003)
    findParts.push(geomA)
    const spotB = sampleSpot(rng, { weights: [0.85, 0.0, 0.15, 0], seed: 0x3005 + 303, jitter: 0.7, accept: scatterAccept(excludes) })
    const geomB = geometry.clone()
    placeFind(geomB, height, spotB, rng() * TAU, randRange(rng, 0.14, 0.17), randRange(rng, 0.12, 0.2), 0.003)
    findParts.push(geomB)
    geometry.dispose()
  }

  // Starfish (3): one near the hero conch, two on the wet band.
  {
    const geometry = buildStarfishGeometry()
    geometry.computeBoundingBox()
    const height = geometry.boundingBox!.max.y - geometry.boundingBox!.min.y
    const heroStarSpot = spotAt(HERO.conch.x + 0.45, HERO.conch.z + 0.8)
    const g0 = geometry.clone()
    placeFind(g0, height, heroStarSpot, 0.9, 0.14, 0.14, 0.004)
    findParts.push(g0)
    shadows.push({ x: heroStarSpot.x, z: heroStarSpot.z, radius: 0.2 })
    const rng = createRng(0x3005 + 8)
    const excludes = makeExcludes([{ x: heroStarSpot.x, z: heroStarSpot.z, r: 0.3 }])
    const weights: BandWeights = [0.12, 0, 0.88, 0]
    for (const size of [0.105, 0.085]) {
      const spot = sampleSpot(rng, { weights, seed: 0x3005 + 8, jitter: 0.6, accept: scatterAccept(excludes) })
      const g = geometry.clone()
      placeFind(g, height, spot, rng() * TAU, size, randRange(rng, 0.12, 0.2), 0.003)
      findParts.push(g)
    }
    geometry.dispose()
    counts.starfish = 3
  }

  // Urchin tests (2)
  {
    const geometry = buildUrchinGeometry()
    geometry.computeBoundingBox()
    const height = geometry.boundingBox!.max.y - geometry.boundingBox!.min.y
    const rng = createRng(0x3005 + 9)
    const excludes = makeExcludes()
    const weights: BandWeights = [0.1, 0, 0.45, 0.45]
    for (let i = 0; i < 2; i++) {
      const spot = sampleSpot(rng, { weights, seed: 0x3005 + 9, jitter: 0.5, accept: scatterAccept(excludes) })
      const g = geometry.clone()
      placeFind(g, height, spot, rng() * TAU, 0.04, randRange(rng, 0.18, 0.3), 0.002)
      findParts.push(g)
    }
    geometry.dispose()
    counts.urchins = 2
  }

  // Sand dollars (3)
  {
    const geometry = buildSandDollarGeometry()
    geometry.computeBoundingBox()
    const height = geometry.boundingBox!.max.y - geometry.boundingBox!.min.y
    const rng = createRng(0x3005 + 10)
    const excludes = makeExcludes()
    const weights: BandWeights = [0.15, 0, 0.65, 0.2]
    for (let i = 0; i < 3; i++) {
      const spot = sampleSpot(rng, { weights, seed: 0x3005 + 10, jitter: 0.55, accept: scatterAccept(excludes) })
      const g = geometry.clone()
      placeFind(g, height, spot, rng() * TAU, randRange(rng, 0.05, 0.07), randRange(rng, 0.14, 0.24), 0.002)
      findParts.push(g)
    }
    geometry.dispose()
    counts.sandDollars = 3
  }

  // Coral branch pieces (4): two in shallow water, two near the wrack line.
  {
    const rng = createRng(0x3005 + 11)
    const excludes = makeExcludes()
    const defs: { weights: BandWeights; size: number; pink: boolean }[] = [
      { weights: [0, 0, 0, 1], size: 0.2, pink: false },
      { weights: [0, 0, 0, 1], size: 0.17, pink: true },
      { weights: [0.5, 0, 0.5, 0], size: 0.22, pink: false },
      { weights: [0.45, 0.1, 0.45, 0], size: 0.16, pink: true },
    ]
    defs.forEach((def, i) => {
      const geometry = buildCoralGeometry(0x3005 + 320 + i * 31, def.size, def.pink)
      geometry.computeBoundingBox()
      const height = geometry.boundingBox!.max.y - geometry.boundingBox!.min.y
      const spot = sampleSpot(rng, { weights: def.weights, seed: 0x3005 + 11, jitter: 0.5, accept: scatterAccept(excludes) })
      placeFind(geometry, height, spot, rng() * TAU, 1, 0.16, 0.002)
      findParts.push(geometry)
    })
    counts.coral = defs.length
  }

  // Coconut husk halves (2) on dry sand near the palms.
  {
    const rng = createRng(0x3005 + 12)
    const excludes = makeExcludes()
    const palmAccept = (spot: Spot): boolean => {
      if (!clearOf(excludes, spot)) return false
      let near = false
      for (const palm of PALMS) {
        const d = Math.hypot(spot.x - palm.x, spot.z - palm.z)
        if (d < 0.9) return false
        if (d < 3.2) near = true
      }
      if (!near) return false
      for (const patch of FLOWER_PATCHES) {
        if (Math.hypot(spot.x - patch.x, spot.z - patch.z) < patch.radius + 0.5) return false
      }
      return true
    }
    const weights: BandWeights = [0.25, 0.75, 0, 0]
    const spotA = sampleSpot(rng, { weights, seed: 0x3005 + 12, jitter: 0.7, clusterChance: 0.6, accept: palmAccept })
    const gA = buildCoconutHuskGeometry(false)
    gA.computeBoundingBox()
    placeFind(gA, gA.boundingBox!.max.y - gA.boundingBox!.min.y, spotA, rng() * TAU, 0.58, 0.34, 0.002)
    findParts.push(gA)
    const spotB = sampleSpot(rng, { weights, seed: 0x3005 + 12, jitter: 0.7, clusterChance: 0.6, accept: palmAccept })
    const gB = buildCoconutHuskGeometry(true)
    gB.computeBoundingBox()
    placeFind(gB, gB.boundingBox!.max.y - gB.boundingBox!.min.y, spotB, rng() * TAU, 0.55, 0.22, 0.002)
    findParts.push(gB)
    counts.coconutHalves = 2
  }

  // Fallen dry palm fronds (2) lying half-buried on dry sand near the palms.
  {
    const rng = createRng(0x3005 + 13)
    const excludes = makeExcludes()
    const palmAccept = (spot: Spot): boolean => {
      if (!clearOf(excludes, spot)) return false
      let near = false
      for (const palm of PALMS) {
        const d = Math.hypot(spot.x - palm.x, spot.z - palm.z)
        if (d < 0.9) return false
        if (d < 3.8) near = true
      }
      if (!near) return false
      for (const patch of FLOWER_PATCHES) {
        if (Math.hypot(spot.x - patch.x, spot.z - patch.z) < patch.radius + 0.7) return false
      }
      return true
    }
    const weights: BandWeights = [0.15, 0.85, 0, 0]
    const frondSpacing = new SpacingFilter(1.7)
    const frondAccept = (spot: Spot) => palmAccept(spot) && frondSpacing.accept(spot)
    for (let i = 0; i < 2; i++) {
      const geometry = buildPalmFrondGeometry(0x3005 + 360 + i * 17)
      geometry.computeBoundingBox()
      const height = geometry.boundingBox!.max.y - geometry.boundingBox!.min.y
      const spot = sampleSpot(rng, { weights, seed: 0x3005 + 13, jitter: 0.65, clusterChance: 0.7, accept: frondAccept })
      const yaw = shoreYaw(spot.theta) + randRange(rng, -0.9, 0.9)
      // Fit the frond to the terrain along its length and bury its arch partially.
      const fit = slopeAlignedQuaternion(spot, yaw, 2.0)
      const scale = randRange(rng, 0.88, 1.0)
      const dip = 0.24 * height * scale - 0.002
      const pos = new THREE.Vector3(
        spot.x - spot.normal[0] * dip,
        fit.midHeight - spot.normal[1] * dip,
        spot.z - spot.normal[2] * dip,
      )
      geometry.applyMatrix4(new THREE.Matrix4().compose(pos, fit.quaternion, new THREE.Vector3(scale, scale, scale)))
      findParts.push(geometry)
    }
    counts.palmFronds = 2
  }

  // Merge finds into a single mesh --------------------------------------------
  const findsGeometry = mergeGeometries(findParts)
  for (const part of findParts) part.dispose()
  disposal.push(findsGeometry)
  const findsMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.74,
    metalness: 0,
    side: THREE.DoubleSide,
  })
  disposal.push(findsMaterial)
  const findsMesh = new THREE.Mesh(findsGeometry, findsMaterial)
  findsMesh.name = 'BeachFindsMerged'
  findsMesh.castShadow = true
  findsMesh.receiveShadow = true
  group.add(findsMesh)

  // Instanced meshes ----------------------------------------------------------
  let instancedTriangles = 0
  for (const spec of specs) {
    const mesh = makeInstancedMesh(spec)
    group.add(mesh)
    instancedTriangles += spec.triangles * spec.transforms.length
    disposal.push(spec.geometry)
  }
  const mergedTriangles = findsGeometry.getAttribute('position').count / 3

  return {
    group,
    shadows,
    disposal,
    stats: {
      drawCalls: specs.length + 1,
      triangles: instancedTriangles + mergedTriangles,
      instancedTriangles,
      mergedTriangles,
      counts,
    },
  }
}
