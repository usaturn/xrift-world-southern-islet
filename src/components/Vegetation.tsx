import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from '../world/geometry.ts'
import {
  FLOWER_PATCHES,
  HERO,
  SHRUB_SITES,
  isInRockZone,
  isNearPalm,
  isNearPool,
  isNearSpawn,
} from '../world/layout.ts'
import { createRng, fbm2, clamp, smoothstep, TAU } from '../world/noise.ts'
import { islandHeight, pointAtHeight, sampleBeach, sampleInland } from '../world/terrain.ts'
import { createWindDepthMaterial, patchWindMaterial } from '../world/wind.ts'

type V3 = readonly [number, number, number]

const SEED_GRASS = 0x3002
const SEED_BLADES = SEED_GRASS + 1
const SEED_MORNING_GLORY = SEED_GRASS + 41
const SEED_SHRUBS = SEED_GRASS + 83
const SEED_GROUND_COVER = SEED_GRASS + 127

/** Lowest terrain height where creeping beach plants are allowed (above swash / wrack line). */
const FLOWER_MIN_GROUND = 0.86

const PALETTE = {
  grassDark: new THREE.Color('#4d642e'),
  grassOlive: new THREE.Color('#7e9450'),
  grassLight: new THREE.Color('#97aa63'),
  grassDry: new THREE.Color('#c6b478'),
  grassStraw: new THREE.Color('#a7995f'),

  tuftDark: new THREE.Color('#3b5527'),
  tuftMid: new THREE.Color('#58743a'),
  tuftLight: new THREE.Color('#7d924d'),

  leafDark: new THREE.Color('#2e5724'),
  leafBase: new THREE.Color('#3f6e30'),
  leafLight: new THREE.Color('#4f8038'),
  leafYellow: new THREE.Color('#5e7f3a'),
  leafVein: new THREE.Color('#6f9a4c'),

  vineDark: new THREE.Color('#45602b'),
  vineMid: new THREE.Color('#5e6e3d'),

  blossomPink: new THREE.Color('#c56aa8'),
  blossomPinkDeep: new THREE.Color('#b05a96'),
  blossomPinkLight: new THREE.Color('#d88dbe'),
  blossomBase: new THREE.Color('#8b9973'),
  blossomThroat: new THREE.Color('#f7eef2'),
  blossomCenter: new THREE.Color('#e8c23a'),

  budGreen: new THREE.Color('#58733a'),
  budPink: new THREE.Color('#c66ca4'),

  barkDark: new THREE.Color('#493b2d'),
  barkMid: new THREE.Color('#65533e'),
  barkLight: new THREE.Color('#7a674d'),
  twigGreen: new THREE.Color('#6a6a45'),

  shrubLeafDark: new THREE.Color('#2b5322'),
  shrubLeafBase: new THREE.Color('#3b6b2d'),
  shrubLeafLight: new THREE.Color('#4f7d35'),
  shrubLeafYoung: new THREE.Color('#628b3d'),

  hibiscusDeep: new THREE.Color('#9c3329'),
  hibiscusBase: new THREE.Color('#d14b3b'),
  hibiscusLight: new THREE.Color('#e4634c'),
  hibiscusOuter: new THREE.Color('#dc5743'),
  hibiscusCenter: new THREE.Color('#7a2620'),
  stamenBase: new THREE.Color('#e2b44c'),
  stamenLight: new THREE.Color('#efce6a'),
  anther: new THREE.Color('#f4d35a'),

  budCalyx: new THREE.Color('#5c7a3b'),
  budMid: new THREE.Color('#9b6a52'),
  budRed: new THREE.Color('#d14b3b'),

  white: new THREE.Color('#ffffff'),
} as const

function mixColor(a: THREE.Color, b: THREE.Color, t: number): THREE.Color {
  return new THREE.Color().copy(a).lerp(b, t)
}

function wrap01(v: number): number {
  return ((v % 1) + 1) % 1
}

function quadBezier(p0: V3, p1: V3, p2: V3, t: number): V3 {
  const u = 1 - t
  const a = u * u
  const b = 2 * u * t
  const c = t * t
  return [a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1], a * p0[2] + b * p1[2] + c * p2[2]]
}

// ---------------------------------------------------------------------------
// Geometry accumulation helpers
// ---------------------------------------------------------------------------

interface GeoBuffers {
  positions: number[]
  normals: number[]
  colors: number[]
  winds: number[]
  phases: number[]
}

function emptyBuffers(): GeoBuffers {
  return { positions: [], normals: [], colors: [], winds: [], phases: [] }
}

function pushVertex(
  b: GeoBuffers,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  color: THREE.Color,
  wind: number,
  phase: number,
): void {
  b.positions.push(x, y, z)
  b.normals.push(nx, ny, nz)
  b.colors.push(color.r, color.g, color.b)
  b.winds.push(wind)
  b.phases.push(phase)
}

/** Add a triangle with optional explicit vertex normals (flat normal when omitted). */
function addTriangle(
  b: GeoBuffers,
  p0: V3,
  p1: V3,
  p2: V3,
  c0: THREE.Color,
  c1: THREE.Color,
  c2: THREE.Color,
  w0: number,
  w1: number,
  w2: number,
  phase: number,
  n0?: V3,
  n1?: V3,
  n2?: V3,
): void {
  let na: V3
  let nb: V3
  let nc: V3
  if (n0 && n1 && n2) {
    na = n0
    nb = n1
    nc = n2
  } else {
    const ux = p1[0] - p0[0]
    const uy = p1[1] - p0[1]
    const uz = p1[2] - p0[2]
    const vx = p2[0] - p0[0]
    const vy = p2[1] - p0[1]
    const vz = p2[2] - p0[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-10) return
    nx /= len
    ny /= len
    nz /= len
    na = [nx, ny, nz]
    nb = na
    nc = na
  }
  pushVertex(b, p0[0], p0[1], p0[2], na[0], na[1], na[2], c0, w0, phase)
  pushVertex(b, p1[0], p1[1], p1[2], nb[0], nb[1], nb[2], c1, w1, phase)
  pushVertex(b, p2[0], p2[1], p2[2], nc[0], nc[1], nc[2], c2, w2, phase)
}

function buffersToGeometry(b: GeoBuffers): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.positions), 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.normals), 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(b.colors), 3))
  geometry.setAttribute('aWind', new THREE.BufferAttribute(new Float32Array(b.winds), 1))
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(new Float32Array(b.phases), 1))
  return geometry
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = parts.length === 1 ? parts[0].clone() : mergeGeometries(parts)
  for (const part of parts) part.dispose()
  merged.computeBoundingSphere()
  return merged
}

interface MeshStats {
  geometry: THREE.BufferGeometry
  triangles: number
  vertices: number
}

function finishStats(geometry: THREE.BufferGeometry): MeshStats {
  const vertices = geometry.getAttribute('position').count
  return { geometry, vertices, triangles: vertices / 3 }
}

// ---------------------------------------------------------------------------
// Local frames
// ---------------------------------------------------------------------------

interface Frame {
  ox: number
  oy: number
  oz: number
  rx: number
  ry: number
  rz: number
  nx: number
  ny: number
  nz: number
  fx: number
  fy: number
  fz: number
}

function framePoint(f: Frame, lx: number, ly: number, lz: number): V3 {
  return [
    f.ox + f.rx * lx + f.nx * ly + f.fx * lz,
    f.oy + f.ry * lx + f.ny * ly + f.fy * lz,
    f.oz + f.rz * lx + f.nz * ly + f.fz * lz,
  ]
}

function frameNormal(f: Frame, lx: number, ly: number, lz: number): V3 {
  let x = f.rx * lx + f.nx * ly + f.fx * lz
  let y = f.ry * lx + f.ny * ly + f.fy * lz
  let z = f.rz * lx + f.nz * ly + f.fz * lz
  const len = Math.hypot(x, y, z) || 1
  return [x / len, y / len, z / len]
}

/** Leaf-like frame: local +X width, +Y normal, +Z leaf length pointing along `azimuth` and tilted up. */
function makeLeafFrame(origin: V3, azimuth: number, tilt: number, roll: number): Frame {
  const ca = Math.cos(azimuth)
  const sa = Math.sin(azimuth)
  const ct = Math.cos(tilt)
  const st = Math.sin(tilt)
  const fx = ca * ct
  const fy = st
  const fz = sa * ct
  const r0x = sa
  const r0y = 0
  const r0z = -ca
  // normal = forward x right
  const n0x = fy * r0z - fz * r0y
  const n0y = fz * r0x - fx * r0z
  const n0z = fx * r0y - fy * r0x
  const cr = Math.cos(roll)
  const sr = Math.sin(roll)
  const rx = r0x * cr + n0x * sr
  const ry = r0y * cr + n0y * sr
  const rz = r0z * cr + n0z * sr
  const nx = n0x * cr - r0x * sr
  const ny = n0y * cr - r0y * sr
  const nz = n0z * cr - r0z * sr
  return { ox: origin[0], oy: origin[1], oz: origin[2], rx, ry, rz, nx, ny, nz, fx, fy, fz }
}

/** Frame whose local +Y is the given axis (right-handed: right x normal = forward). */
function makeUpFrame(origin: V3, ax: number, ay: number, az: number): Frame {
  const alen = Math.hypot(ax, ay, az) || 1
  const ux = ax / alen
  const uy = ay / alen
  const uz = az / alen
  // right = up x axis
  let rx = uz
  let ry = 0
  let rz = -ux
  let rlen = Math.hypot(rx, ry, rz)
  if (rlen < 1e-4) {
    rx = 1
    ry = 0
    rz = 0
    rlen = 1
  }
  rx /= rlen
  ry /= rlen
  rz /= rlen
  const fx = ry * uz - rz * uy
  const fy = rz * ux - rx * uz
  const fz = rx * uy - ry * ux
  return { ox: origin[0], oy: origin[1], oz: origin[2], rx, ry, rz, nx: ux, ny: uy, nz: uz, fx, fy, fz }
}

// ---------------------------------------------------------------------------
// Tubes, spindles, blades, leaves, flowers
// ---------------------------------------------------------------------------

interface RingVert {
  p: V3
  n: V3
  c: THREE.Color
  w: number
}

/**
 * Emit a closed band between two rings. With rings ordered low -> high this
 * faces outward for surfaces around the local +Y axis; flipping reverses it.
 */
function emitBand(b: GeoBuffers, ringA: RingVert[], ringB: RingVert[], phase: number, flip: boolean): void {
  const count = ringA.length
  for (let j = 0; j < count; j++) {
    const jn = (j + 1) % count
    const A = ringA[j]
    const B = ringB[j]
    const C = ringB[jn]
    const D = ringA[jn]
    if (!flip) {
      addTriangle(b, A.p, B.p, D.p, A.c, B.c, D.c, A.w, B.w, D.w, phase, A.n, B.n, D.n)
      addTriangle(b, B.p, C.p, D.p, B.c, C.c, D.c, B.w, C.w, D.w, phase, B.n, C.n, D.n)
    } else {
      addTriangle(b, A.p, D.p, B.p, A.c, D.c, B.c, A.w, D.w, B.w, phase, A.n, D.n, B.n)
      addTriangle(b, B.p, D.p, C.p, B.c, D.c, C.c, B.w, D.w, C.w, phase, B.n, D.n, C.n)
    }
  }
}

/** Tapered smooth tube through the given centre-line points. */
function addTube(
  b: GeoBuffers,
  points: V3[],
  radii: number[],
  colors: THREE.Color[],
  winds: number[],
  sides: number,
  phase: number,
): void {
  const count = points.length
  const tangents: V3[] = []
  for (let i = 0; i < count; i++) {
    const a = points[Math.max(0, i - 1)]
    const c = points[Math.min(count - 1, i + 1)]
    let tx = c[0] - a[0]
    let ty = c[1] - a[1]
    let tz = c[2] - a[2]
    const len = Math.hypot(tx, ty, tz) || 1
    tx /= len
    ty /= len
    tz /= len
    tangents.push([tx, ty, tz])
  }
  let nx = 0
  let ny = 1
  let nz = 0
  const rings: RingVert[][] = []
  for (let i = 0; i < count; i++) {
    const t = tangents[i]
    const tx = t[0]
    const ty = t[1]
    const tz = t[2]
    let d = nx * tx + ny * ty + nz * tz
    nx -= tx * d
    ny -= ty * d
    nz -= tz * d
    let nlen = Math.hypot(nx, ny, nz)
    if (nlen < 1e-4) {
      if (Math.abs(ty) < 0.9) {
        nx = tz
        ny = 0
        nz = -tx
      } else {
        nx = 1
        ny = 0
        nz = 0
      }
      d = nx * tx + ny * ty + nz * tz
      nx -= tx * d
      ny -= ty * d
      nz -= tz * d
      nlen = Math.hypot(nx, ny, nz) || 1
    }
    nx /= nlen
    ny /= nlen
    nz /= nlen
    // binormal = tangent x normal
    const bx = ty * nz - tz * ny
    const by = tz * nx - tx * nz
    const bz = tx * ny - ty * nx
    const ring: RingVert[] = []
    const center = points[i]
    const r = radii[i]
    for (let j = 0; j < sides; j++) {
      const ang = (j / sides) * TAU
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      const rnx = nx * ca + bx * sa
      const rny = ny * ca + by * sa
      const rnz = nz * ca + bz * sa
      ring.push({
        p: [center[0] + rnx * r, center[1] + rny * r, center[2] + rnz * r],
        n: [rnx, rny, rnz],
        c: colors[i],
        w: winds[i],
      })
    }
    rings.push(ring)
  }
  for (let i = 0; i < count - 1; i++) emitBand(b, rings[i], rings[i + 1], phase, true)
}

interface SpindleRing {
  t: number
  r: number
  color: THREE.Color
  wind: number
}

/** Closed ribbed shape around `axis`: profile rings from base toward an apex at `length`. */
function addSpindle(
  b: GeoBuffers,
  origin: V3,
  axis: V3,
  length: number,
  sides: number,
  profile: SpindleRing[],
  apexColor: THREE.Color,
  apexWind: number,
  phase: number,
): void {
  const f = makeUpFrame(origin, axis[0], axis[1], axis[2])
  const rings: RingVert[][] = []
  for (const entry of profile) {
    const ring: RingVert[] = []
    for (let j = 0; j < sides; j++) {
      const ang = (j / sides) * TAU
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      ring.push({
        p: framePoint(f, ca * entry.r, entry.t * length, sa * entry.r),
        n: frameNormal(f, ca * 0.94, 0.34, sa * 0.94),
        c: entry.color,
        w: entry.wind,
      })
    }
    rings.push(ring)
  }
  for (let i = 0; i < rings.length - 1; i++) emitBand(b, rings[i], rings[i + 1], phase, false)
  const apex: V3 = [origin[0] + axis[0] * length, origin[1] + axis[1] * length, origin[2] + axis[2] * length]
  const apexN: V3 = [axis[0], axis[1], axis[2]]
  const last = rings[rings.length - 1]
  for (let j = 0; j < sides; j++) {
    const jn = (j + 1) % sides
    const A = last[j]
    const C = last[jn]
    addTriangle(b, A.p, apex, C.p, A.c, apexColor, C.c, A.w, apexWind, C.w, phase, A.n, apexN, C.n)
  }
}

interface CurveSample {
  x: number
  y: number
  z: number
  tx: number
  ty: number
  tz: number
  angle: number
}

/** Position and tangent along a curved grass blade / stalk. */
function grassCurvePoint(
  x0: number,
  y0: number,
  z0: number,
  azimuth: number,
  lean: number,
  droop: number,
  length: number,
  t: number,
): CurveSample {
  const dx = Math.cos(azimuth)
  const dz = Math.sin(azimuth)
  const steps = 6
  let x = x0
  let y = y0
  let z = z0
  for (let s = 0; s < steps; s++) {
    const tm = (t * (s + 0.5)) / steps
    const a = lean + droop * Math.pow(tm, 1.35)
    const ds = (length * t) / steps
    x += dx * Math.sin(a) * ds
    y += Math.cos(a) * ds
    z += dz * Math.sin(a) * ds
  }
  const aEnd = lean + droop * Math.pow(t, 1.35)
  return { x, y, z, tx: dx * Math.sin(aEnd), ty: Math.cos(aEnd), tz: dz * Math.sin(aEnd), angle: aEnd }
}

function addGrassBlade(
  b: GeoBuffers,
  x0: number,
  y0: number,
  z0: number,
  azimuth: number,
  lean: number,
  droop: number,
  length: number,
  width: number,
  segments: number,
  baseColor: THREE.Color,
  tipColor: THREE.Color,
  windScale: number,
  phase: number,
): void {
  const sideX = -Math.sin(azimuth)
  const sideZ = Math.cos(azimuth)
  const dx = Math.cos(azimuth)
  const dz = Math.sin(azimuth)
  const ringVerts: { L: V3; R: V3; n: V3; c: THREE.Color; w: number }[] = []
  for (let k = 0; k < segments; k++) {
    const t = k / segments
    const p = grassCurvePoint(x0, y0, z0, azimuth, lean, droop, length, t)
    const ca = Math.cos(p.angle)
    const sa = Math.sin(p.angle)
    // face normal (opposite the lean direction, tilted up) blended with world up for soft shading
    let nx = -dx * ca * 0.72
    let ny = sa * 0.72 + 0.68
    let nz = -dz * ca * 0.72
    const nl = Math.hypot(nx, ny, nz) || 1
    nx /= nl
    ny /= nl
    nz /= nl
    const hw = width * 0.5 * (1 - 0.64 * t)
    const color = new THREE.Color().copy(baseColor).lerp(tipColor, smoothstep(0.04, 0.95, t))
    const wind = windScale * Math.pow(t, 1.55)
    ringVerts.push({
      L: [p.x - sideX * hw, p.y, p.z - sideZ * hw],
      R: [p.x + sideX * hw, p.y, p.z + sideZ * hw],
      n: [nx, ny, nz],
      c: color,
      w: wind,
    })
  }
  for (let k = 0; k < segments - 1; k++) {
    const a = ringVerts[k]
    const c = ringVerts[k + 1]
    addTriangle(b, a.L, a.R, c.L, a.c, a.c, c.c, a.w, a.w, c.w, phase, a.n, a.n, c.n)
    addTriangle(b, a.R, c.R, c.L, a.c, c.c, c.c, a.w, c.w, c.w, phase, a.n, c.n, c.n)
  }
  const tipP = grassCurvePoint(x0, y0, z0, azimuth, lean, droop, length, 1)
  const tca = Math.cos(tipP.angle)
  const tsa = Math.sin(tipP.angle)
  let tnx = -dx * tca * 0.72
  let tny = tsa * 0.72 + 0.68
  let tnz = -dz * tca * 0.72
  const tnl = Math.hypot(tnx, tny, tnz) || 1
  tnx /= tnl
  tny /= tnl
  tnz /= tnl
  const last = ringVerts[segments - 1]
  const tipPt: V3 = [tipP.x, tipP.y, tipP.z]
  addTriangle(b, last.L, last.R, tipPt, last.c, last.c, tipColor, last.w, last.w, windScale, phase, last.n, last.n, [tnx, tny, tnz])
}

/** Heart-shaped beach morning glory leaf (8 triangles, cupped along the midrib). */
function addHeartLeaf(
  b: GeoBuffers,
  origin: V3,
  azimuth: number,
  tilt: number,
  roll: number,
  length: number,
  halfWidth: number,
  leafColor: THREE.Color,
  edgeColor: THREE.Color,
  spineColor: THREE.Color,
  windBase: number,
  windTip: number,
  phase: number,
): void {
  const f = makeLeafFrame(origin, azimuth, tilt, roll)
  const L = length
  const hw = halfWidth
  const notch = framePoint(f, 0, 0.14 * hw, 0.1 * L)
  const lobeL = framePoint(f, -0.72 * hw, -0.07 * hw, -0.1 * L)
  const lobeR = framePoint(f, 0.72 * hw, -0.07 * hw, -0.1 * L)
  const spineMid = framePoint(f, 0, 0.16 * hw, 0.44 * L)
  const midL = framePoint(f, -hw, -0.1 * hw, 0.36 * L)
  const midR = framePoint(f, hw, -0.1 * hw, 0.36 * L)
  const frontL = framePoint(f, -0.62 * hw, -0.04 * hw, 0.74 * L)
  const frontR = framePoint(f, 0.62 * hw, -0.04 * hw, 0.74 * L)
  const tip = framePoint(f, 0, 0.04 * hw, L)
  const wm = windBase + (windTip - windBase) * 0.45
  const wt = windBase + (windTip - windBase) * 0.8
  // left half
  addTriangle(b, notch, lobeL, midL, edgeColor, edgeColor, edgeColor, windBase, wm, wm, phase)
  addTriangle(b, notch, midL, spineMid, edgeColor, edgeColor, spineColor, windBase, wm, wt, phase)
  addTriangle(b, spineMid, midL, frontL, spineColor, edgeColor, leafColor, wt, wm, wt, phase)
  addTriangle(b, spineMid, frontL, tip, spineColor, leafColor, spineColor, wt, wt, windTip, phase)
  // right half
  addTriangle(b, notch, midR, lobeR, edgeColor, edgeColor, edgeColor, windBase, wm, wm, phase)
  addTriangle(b, notch, spineMid, midR, edgeColor, spineColor, edgeColor, windBase, wt, wm, phase)
  addTriangle(b, spineMid, frontR, midR, spineColor, leafColor, edgeColor, wt, wt, wm, phase)
  addTriangle(b, spineMid, tip, frontR, spineColor, spineColor, leafColor, wt, windTip, wt, phase)
}

/** Ovate leaf with a folded midrib and pointed tip (4 triangles). */
function addOvateLeaf(
  b: GeoBuffers,
  origin: V3,
  azimuth: number,
  tilt: number,
  roll: number,
  length: number,
  halfWidth: number,
  leafColor: THREE.Color,
  edgeColor: THREE.Color,
  tipColor: THREE.Color,
  windBase: number,
  windTip: number,
  phase: number,
): void {
  const f = makeLeafFrame(origin, azimuth, tilt, roll)
  const L = length
  const hw = halfWidth
  const base = framePoint(f, 0, 0.06 * hw, 0)
  const l1 = framePoint(f, -hw, -0.09 * hw, 0.32 * L)
  const r1 = framePoint(f, hw, -0.09 * hw, 0.32 * L)
  const l2 = framePoint(f, -0.58 * hw, -0.06 * hw, 0.7 * L)
  const r2 = framePoint(f, 0.58 * hw, -0.06 * hw, 0.7 * L)
  const tip = framePoint(f, 0, 0.08 * hw, L)
  const w1 = windBase + (windTip - windBase) * 0.55
  const w2 = windBase + (windTip - windBase) * 0.82
  const baseCol = new THREE.Color().copy(leafColor).lerp(edgeColor, 0.35)
  addTriangle(b, base, l1, r1, baseCol, edgeColor, edgeColor, windBase, w1, w1, phase)
  addTriangle(b, l1, l2, r2, edgeColor, leafColor, leafColor, w1, w2, w2, phase)
  addTriangle(b, l1, r2, r1, edgeColor, leafColor, edgeColor, w1, w2, w1, phase)
  addTriangle(b, l2, tip, r2, leafColor, tipColor, leafColor, w2, windTip, w2, phase)
}

/** Funnel-shaped morning glory flower with five fused petal lobes, white throat and yellow center. */
function addFunnelFlower(
  b: GeoBuffers,
  origin: V3,
  axis: V3,
  scale: number,
  petalColor: THREE.Color,
  petalMid: THREE.Color,
  phase: number,
): void {
  const f = makeUpFrame(origin, axis[0], axis[1], axis[2])
  const segs = 10
  const baseColor = PALETTE.blossomBase
  const innerRimColor = mixColor(petalColor, PALETTE.blossomThroat, 0.2)
  const throatColor = PALETTE.blossomThroat
  const centerColor = PALETTE.blossomCenter

  const ring = (
    radius: (ang: number) => number,
    y: number,
    up: number,
    radialSign: number,
    color: THREE.Color,
    wind: number,
  ): RingVert[] => {
    const out: RingVert[] = []
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * TAU
      const r = radius(ang) * scale
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      out.push({
        p: framePoint(f, ca * r, y * scale, sa * r),
        n: frameNormal(f, radialSign * ca, up, radialSign * sa),
        c: color,
        w: wind,
      })
    }
    return out
  }

  const rimRadius = (ang: number): number => 0.0242 * (0.9 + 0.1 * Math.cos(5 * ang))
  const ringBase = ring(() => 0.0034, 0.0, 0.25, 1, baseColor, 0.06)
  const ringThroat = ring(() => 0.009, 0.016, 0.35, 1, petalMid, 0.12)
  const ringRim = ring(rimRadius, 0.032, 0.85, 1, petalColor, 0.3)
  const ringInnerRim = ring((a) => rimRadius(a) * 0.97, 0.0315, 0.9, -1, innerRimColor, 0.3)
  const ringInnerThroat = ring(() => 0.0092, 0.019, 0.8, -1, throatColor, 0.1)
  emitBand(b, ringBase, ringThroat, phase, false)
  emitBand(b, ringThroat, ringRim, phase, false)
  // inner wall runs from the lip down into the throat, so it faces inward
  emitBand(b, ringInnerRim, ringInnerThroat, phase, false)
  const centerP = framePoint(f, 0, 0.0145 * scale, 0)
  const centerN = frameNormal(f, 0, 1, 0)
  for (let j = 0; j < segs; j++) {
    const jn = (j + 1) % segs
    const A = ringInnerThroat[j]
    const C = ringInnerThroat[jn]
    addTriangle(b, A.p, centerP, C.p, throatColor, centerColor, throatColor, 0.1, 0.07, 0.1, phase, A.n, centerN, C.n)
  }
}

/** Red hibiscus flower with five broad overlapping petals and a protruding yellow stamen column. */
function addHibiscusFlower(
  b: GeoBuffers,
  origin: V3,
  axis: V3,
  scale: number,
  petalBase: THREE.Color,
  petalMid: THREE.Color,
  petalEdge: THREE.Color,
  rng: () => number,
  phase: number,
): void {
  const f = makeUpFrame(origin, axis[0], axis[1], axis[2])
  const L = 0.046 * scale
  const W = 0.0225 * scale
  const yAt = (r: number): number => 0.004 * scale + 0.29 * r * (r / L)
  const outerColor = new THREE.Color().copy(petalEdge).lerp(PALETTE.hibiscusOuter, 0.5)
  const petals = 5
  for (let k = 0; k < petals; k++) {
    const theta = (k / petals) * TAU + (rng() - 0.5) * 0.1
    const cs = Math.cos(theta)
    const sn = Math.sin(theta)
    const pt = (lat: number, y: number, r: number): V3 => {
      const lx = lat * cs + r * sn
      const lz = -lat * sn + r * cs
      return framePoint(f, lx, y, lz)
    }
    const pSize = 0.94 + rng() * 0.12
    const l = L * pSize
    const w = W * pSize
    const base = pt(0, 0.004 * scale, 0.004 * scale)
    const midL = pt(-w, yAt(0.42 * l) - 0.0015 * scale, 0.42 * l)
    const midR = pt(w, yAt(0.42 * l) - 0.0015 * scale, 0.42 * l)
    const outerL = pt(-0.82 * w, yAt(0.9 * l) - 0.0025 * scale, 0.9 * l)
    const outerC = pt(0, yAt(1.03 * l) + 0.001 * scale, 1.03 * l)
    const outerR = pt(0.82 * w, yAt(0.9 * l) - 0.0025 * scale, 0.9 * l)
    addTriangle(b, base, midL, midR, petalBase, petalMid, petalMid, 0.2, 0.27, 0.27, phase)
    addTriangle(b, midL, outerL, outerC, petalMid, petalEdge, outerColor, 0.27, 0.35, 0.36, phase)
    addTriangle(b, midL, outerC, midR, petalMid, outerColor, petalMid, 0.27, 0.36, 0.27, phase)
    addTriangle(b, midR, outerC, outerR, petalMid, outerColor, petalEdge, 0.27, 0.36, 0.35, phase)
  }
  // deep crimson throat disc
  const centerP = framePoint(f, 0, 0.009 * scale, 0)
  const centerN = frameNormal(f, 0, 1, 0)
  const discRing: RingVert[] = []
  for (let j = 0; j < 5; j++) {
    const ang = (j / 5) * TAU
    discRing.push({
      p: framePoint(f, Math.cos(ang) * 0.011 * scale, 0.0055 * scale, Math.sin(ang) * 0.011 * scale),
      n: centerN,
      c: PALETTE.hibiscusCenter,
      w: 0.2,
    })
  }
  for (let j = 0; j < 5; j++) {
    const jn = (j + 1) % 5
    const A = discRing[j]
    const C = discRing[jn]
    addTriangle(b, A.p, centerP, C.p, A.c, A.c, C.c, 0.2, 0.2, 0.2, phase, centerN, centerN, centerN)
  }
  // stamen column curving slightly out of the throat
  const s0 = framePoint(f, 0, 0.005 * scale, 0)
  const s1 = framePoint(f, 0.002 * scale, 0.022 * scale, 0.001 * scale)
  const s2 = framePoint(f, 0.0045 * scale, 0.04 * scale, 0.002 * scale)
  addTube(
    b,
    [s0, s1, s2],
    [0.0034 * scale, 0.0025 * scale, 0.0023 * scale],
    [PALETTE.stamenBase, PALETTE.stamenBase, PALETTE.stamenLight],
    [0.2, 0.23, 0.26],
    4,
    phase,
  )
  let ax = s2[0] - s1[0]
  let ay = s2[1] - s1[1]
  let az = s2[2] - s1[2]
  const al = Math.hypot(ax, ay, az) || 1
  ax /= al
  ay /= al
  az /= al
  const antherOrigin: V3 = [s2[0] - ax * 0.004 * scale, s2[1] - ay * 0.004 * scale, s2[2] - az * 0.004 * scale]
  addSpindle(
    b,
    antherOrigin,
    [ax, ay, az],
    0.018 * scale,
    5,
    [
      { t: 0, r: 0.0024 * scale, color: PALETTE.stamenLight, wind: 0.26 },
      { t: 0.36, r: 0.0052 * scale, color: PALETTE.anther, wind: 0.27 },
    ],
    PALETTE.anther,
    0.28,
    phase,
  )
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

interface HeroAnchor {
  x: number
  z: number
}

const HERO_ANCHORS: HeroAnchor[] = []
for (const entry of Object.values(HERO)) {
  if (typeof entry === 'object' && entry !== null && 'y' in entry) {
    HERO_ANCHORS.push({ x: entry.x, z: entry.z })
  }
}

interface GrassClump {
  x: number
  y: number
  z: number
  phase: number
  size: number
}

function isDuneGrassOk(x: number, z: number, y: number, inside: number): boolean {
  if (y < 0.95 || y > 1.68) return false
  if (inside < 3.6) return false
  if (isNearSpawn(x, z, 1.8)) return false
  if (isNearPalm(x, z, 0.9)) return false
  if (isInRockZone(x, z, 0.4)) return false
  if (isNearPool(x, z, 0.5)) return false
  for (const patch of FLOWER_PATCHES) {
    if (Math.hypot(x - patch.x, z - patch.z) < patch.radius + 0.35) return false
  }
  for (const shrub of SHRUB_SITES) {
    if (Math.hypot(x - shrub.x, z - shrub.z) < 0.95) return false
  }
  for (const hero of HERO_ANCHORS) {
    if (Math.hypot(x - hero.x, z - hero.z) < 0.8) return false
  }
  return true
}

function placeDuneGrassClumps(): GrassClump[] {
  const rng = createRng(SEED_GRASS)
  const clumps: GrassClump[] = []
  const target = 56

  // Place one small cluster in a polar-angle band.
  const addCluster = (thetaA: number, thetaB: number, maxSize: number): number => {
    const center = sampleBeach(rng, thetaA, thetaB, 1.02, 1.52, (p) => isDuneGrassOk(p.x, p.z, p.y, p.inside))
    if (!isDuneGrassOk(center.x, center.z, center.y, center.inside)) return 0
    let added = 0
    const cluster = 1 + Math.floor(rng() * maxSize)
    for (let i = 0; i < cluster && clumps.length < target; i++) {
      if (i === 0) {
        clumps.push({ x: center.x, y: center.y, z: center.z, phase: rng(), size: 0.82 + rng() * 0.38 })
        added++
        continue
      }
      for (let attempt = 0; attempt < 6; attempt++) {
        const dTheta = (rng() * 2 - 1) * 0.034
        const targetH = clamp(center.y + (rng() * 2 - 1) * 0.22, 0.97, 1.62)
        const p = pointAtHeight(center.theta + dTheta, targetH)
        if (Math.hypot(p.x - center.x, p.z - center.z) > 1.05) continue
        if (!isDuneGrassOk(p.x, p.z, p.y, p.inside)) continue
        let tooClose = false
        for (const c of clumps) {
          if (Math.hypot(c.x - p.x, c.z - p.z) < 0.24) {
            tooClose = true
            break
          }
        }
        if (tooClose) continue
        clumps.push({ x: p.x, y: p.y, z: p.z, phase: rng(), size: 0.8 + rng() * 0.4 })
        added++
        break
      }
    }
    return added
  }

  // A few tufts on the sunny hill slope so the interior reads as pasture.
  const hillClump = (x: number, z: number, size: number): void => {
    const h = islandHeight(x, z)
    if (h < 1.65 || h > 3.6) return
    if (isNearSpawn(x, z, 2.4)) return
    if (isNearPalm(x, z, 1.0)) return
    if (isInRockZone(x, z, 0.6)) return
    if (isNearPool(x, z, 0.8)) return
    for (const shrub of SHRUB_SITES) {
      if (Math.hypot(x - shrub.x, z - shrub.z) < 1.1) return
    }
    for (const c of clumps) {
      if (Math.hypot(c.x - x, c.z - z) < 0.6) return
    }
    clumps.push({ x, y: h, z, phase: rng(), size })
  }
  let hillAttempts = 0
  while (clumps.length < 10 && hillAttempts < 260) {
    hillAttempts++
    const p = sampleInland(rng, 0, TAU, 8.0, 19.0)
    hillClump(p.x, p.z, 0.72 + rng() * 0.32)
  }

  // Stratify cluster centres around the whole island so every stretch of dune
  // gets pasture while individual clumps still grow in natural groups.
  const strata = 24
  for (let k = 0; k < strata && clumps.length < target; k++) {
    addCluster((k / strata) * TAU, ((k + 1) / strata) * TAU, 3)
  }
  let guard = 0
  while (clumps.length < target && guard < 160) {
    guard++
    addCluster(0, TAU, 4)
  }
  // Fallback when clusters stopped early: fill the rest with single clumps.
  let tries = 0
  while (clumps.length < target && tries < 500) {
    tries++
    const p = sampleBeach(rng, 0, TAU, 0.98, 1.6, (q) => isDuneGrassOk(q.x, q.z, q.y, q.inside))
    if (!isDuneGrassOk(p.x, p.z, p.y, p.inside)) continue
    let tooClose = false
    for (const c of clumps) {
      if (Math.hypot(c.x - p.x, c.z - p.z) < 0.3) {
        tooClose = true
        break
      }
    }
    if (tooClose) continue
    clumps.push({ x: p.x, y: p.y, z: p.z, phase: rng(), size: 0.82 + rng() * 0.38 })
  }
  return clumps
}

// ---------------------------------------------------------------------------
// Dune grass
// ---------------------------------------------------------------------------

interface DuneGrassResult extends MeshStats {
  clumps: GrassClump[]
  bladeCount: number
  headCount: number
}

function buildDuneGrass(): DuneGrassResult {
  const clumps = placeDuneGrassClumps()
  const rng = createRng(SEED_BLADES)
  const bladeBuf = emptyBuffers()
  const headBuf = emptyBuffers()
  let bladeCount = 0
  let headCount = 0

  for (const clump of clumps) {
    const total = 28 + Math.floor(rng() * 15)
    const clumpWind = 1.35 + rng() * 0.55
    const baseYaw = clump.phase * TAU
    for (let i = 0; i < total; i++) {
      const az = baseYaw + (i / total) * TAU + (rng() - 0.5) * 0.45
      const baseR = 0.02 + rng() * 0.11
      const bx = clump.x + Math.cos(az) * baseR
      const bz = clump.z + Math.sin(az) * baseR
      const by = islandHeight(bx, bz) - 0.02
      const lean = 0.1 + rng() * 0.38 + baseR * 1.1
      const droop = 0.2 + rng() * 0.6
      const length = clamp((0.3 + rng() * 0.4) * (0.85 + 0.15 * clump.size), 0.3, 0.7)
      const width = 0.005 + rng() * 0.005
      const segments = length > 0.47 ? 3 : 2
      let dry = Math.pow(rng(), 1.35) * 0.85
      if (rng() < 0.16) dry = 0.72 + rng() * 0.28
      const greenBase = mixColor(PALETTE.grassDark, PALETTE.grassOlive, 0.35 + rng() * 0.55)
      const baseCol = dry > 0.6 ? mixColor(greenBase, PALETTE.grassStraw, 0.55) : greenBase
      const greenTip = mixColor(PALETTE.grassOlive, PALETTE.grassLight, rng() * 0.75)
      const tipCol = mixColor(greenTip, PALETTE.grassDry, dry)
      const windScale = Math.min(3.0, clumpWind * (0.75 + rng() * 0.5) * (length / 0.5))
      const phase = wrap01(clump.phase + (rng() - 0.5) * 0.12)
      addGrassBlade(bladeBuf, bx, by, bz, az, lean, droop, length, width, segments, baseCol, tipCol, windScale, phase)
      bladeCount++
    }

    if (rng() < 0.44) {
      const heads = 1 + Math.floor(rng() * 3)
      for (let h = 0; h < heads; h++) {
        const az = baseYaw + rng() * TAU
        const baseR = 0.02 + rng() * 0.08
        const bx = clump.x + Math.cos(az) * baseR
        const bz = clump.z + Math.sin(az) * baseR
        const by = islandHeight(bx, bz) - 0.02
        const lean = 0.12 + rng() * 0.3
        const droop = 0.18 + rng() * 0.35
        const stalkLen = (0.46 + rng() * 0.34) * (0.85 + clump.size * 0.15)
        const windScale = clumpWind * 0.9
        const phase = wrap01(clump.phase + (rng() - 0.5) * 0.08)
        const stalkBase = mixColor(PALETTE.grassStraw, PALETTE.grassOlive, 0.35)
        const stalkTip = mixColor(PALETTE.grassStraw, PALETTE.grassDry, 0.5)
        addGrassBlade(bladeBuf, bx, by, bz, az, lean, droop, stalkLen, 0.0065, 2, stalkBase, stalkTip, windScale, phase)
        const tip = grassCurvePoint(bx, by, bz, az, lean, droop, stalkLen, 1)
        const axisLen = Math.hypot(tip.tx, tip.ty, tip.tz) || 1
        const axis: V3 = [tip.tx / axisLen, tip.ty / axisLen, tip.tz / axisLen]
        const origin: V3 = [tip.x - axis[0] * 0.008, tip.y - axis[1] * 0.008, tip.z - axis[2] * 0.008]
        const headLen = 0.072 + rng() * 0.038
        const headR = 0.013 + rng() * 0.005
        const headColorA = mixColor(PALETTE.grassStraw, PALETTE.grassDry, 0.4 + rng() * 0.25)
        const headColorB = headColorA.clone().lerp(PALETTE.grassDry, 0.55)
        addSpindle(
          headBuf,
          origin,
          axis,
          headLen,
          4,
          [
            { t: 0, r: headR * 0.35, color: headColorA, wind: windScale },
            { t: 0.4, r: headR, color: headColorB, wind: windScale * 1.12 },
          ],
          headColorB.clone().lerp(PALETTE.grassLight, 0.18),
          windScale * 1.22,
          phase,
        )
        headCount++
      }
    }
  }

  const bladeGeo = buffersToGeometry(bladeBuf)
  const geometry = headCount > 0 ? mergeParts([bladeGeo, buffersToGeometry(headBuf)]) : bladeGeo
  return { ...finishStats(geometry), clumps, bladeCount, headCount }
}

// ---------------------------------------------------------------------------
// Beach morning glory
// ---------------------------------------------------------------------------

interface MorningGloryResult {
  foliage: MeshStats
  blossoms: MeshStats
  patches: number
  leaves: number
  flowers: number
  buds: number
  vines: number
}

function buildMorningGlory(): MorningGloryResult {
  const foliageParts: THREE.BufferGeometry[] = []
  const blossomParts: THREE.BufferGeometry[] = []
  let leaves = 0
  let flowers = 0
  let buds = 0
  let vines = 0

  for (let pi = 0; pi < FLOWER_PATCHES.length; pi++) {
    const patch = FLOWER_PATCHES[pi]
    const rng = createRng(SEED_MORNING_GLORY + pi * 17)
    const foliage = emptyBuffers()
    const blossoms = emptyBuffers()
    const patchPhase = patch.phase
    const ph = patch.phase * TAU

    const edgeAt = (angle: number): number => {
      const ripple =
        0.8 +
        0.14 * Math.sin(angle * 3 + ph * 2.1) +
        0.09 * Math.sin(angle * 5 - ph * 3.7 + 1.1) +
        0.07 * Math.sin(angle * 2 + 0.6)
      return patch.radius * clamp(ripple, 0.6, 1.03)
    }

    const groundFor = (x: number, z: number): number => {
      const h = islandHeight(x, z)
      return h >= FLOWER_MIN_GROUND ? h : -1
    }

    const addLeafAt = (
      x: number,
      z: number,
      ground: number,
      az: number,
      lift: number,
      basePhase: number,
      rootX: number,
      rootZ: number,
    ): void => {
      if (isNearPalm(x, z, 0.28)) return
      const length = 0.05 + rng() * 0.032
      const hw = length * (0.42 + rng() * 0.08)
      const tilt = 0.06 + rng() * 0.26
      const roll = (rng() - 0.5) * 0.55
      const tone = rng()
      let leafCol = mixColor(PALETTE.leafBase, rng() < 0.5 ? PALETTE.leafDark : PALETTE.leafLight, tone * 0.7)
      if (rng() < 0.1) leafCol = leafCol.clone().lerp(PALETTE.leafYellow, 0.45)
      const edgeCol = leafCol.clone().lerp(PALETTE.leafDark, 0.42)
      const spineCol = leafCol.clone().lerp(PALETTE.leafVein, 0.48)
      const windBase = 0.045 + rng() * 0.03
      const windTip = 0.32 + rng() * 0.22
      const phase = wrap01(basePhase + (rng() - 0.5) * 0.06)
      const top: V3 = [x, ground + lift, z]
      addHeartLeaf(foliage, top, az, tilt, roll, length, hw, leafCol, edgeCol, spineCol, windBase, windTip, phase)
      // Short petiole joining the leaf to the creeping vine or the sand.
      const rootY = islandHeight(rootX, rootZ) + 0.004
      const root: V3 = [rootX, rootY, rootZ]
      const pdx = top[0] - root[0]
      const pdz = top[2] - root[2]
      const hl = Math.hypot(pdx, pdz)
      let sx: number
      let sz: number
      if (hl > 0.006) {
        sx = -pdz / hl
        sz = pdx / hl
      } else {
        sx = -Math.sin(az)
        sz = Math.cos(az)
      }
      const rL: V3 = [root[0] - sx * 0.0015, root[1], root[2] - sz * 0.0015]
      const rR: V3 = [root[0] + sx * 0.0015, root[1], root[2] + sz * 0.0015]
      const tL: V3 = [top[0] - sx * 0.001, top[1], top[2] - sz * 0.001]
      const tR: V3 = [top[0] + sx * 0.001, top[1], top[2] + sz * 0.001]
      const stemCol = mixColor(PALETTE.vineDark, leafCol, 0.35)
      addTriangle(foliage, rL, rR, tL, stemCol, stemCol, stemCol, windBase, windBase, windBase, phase)
      addTriangle(foliage, rR, tR, tL, stemCol, stemCol, stemCol, windBase, windBase, windBase, phase)
      leaves++
    }

    // Creeping vines radiating from the crown, denser near the middle.
    const vineTotal = 20 + Math.floor(rng() * 5)
    for (let v = 0; v < vineTotal; v++) {
      const a0 = rng() * TAU
      const r0 = rng() * 0.3
      let x = patch.x + Math.cos(a0) * r0
      let z = patch.z + Math.sin(a0) * r0
      let g = groundFor(x, z)
      if (g < 0) {
        x = patch.x
        z = patch.z
        g = groundFor(x, z)
        if (g < 0) continue
      }
      let heading = a0 + (rng() - 0.5) * 1.6
      const targetLen = patch.radius * (0.55 + rng() * 0.5)
      const stepLen = 0.105 + rng() * 0.035
      const maxSteps = Math.min(26, Math.max(4, Math.ceil(targetLen / stepLen)))
      const vinePhase = wrap01(patchPhase + (rng() - 0.5) * 0.1)
      const vineColorA = mixColor(PALETTE.vineDark, PALETTE.vineMid, rng() * 0.6)
      const vineColorB = vineColorA.clone().lerp(PALETTE.vineMid, 0.35)
      const halfW = 0.0011 + rng() * 0.0006
      const pathPts: { x: number; z: number; g: number; dx: number; dz: number }[] = []
      let leafSide = rng() < 0.5 ? 1 : -1

      for (let s = 0; s <= maxSteps; s++) {
        if (s > 0) {
          heading += (rng() - 0.5) * 0.42
          const nx = x + Math.cos(heading) * stepLen
          const nz = z + Math.sin(heading) * stepLen
          const angC = Math.atan2(nz - patch.z, nx - patch.x)
          const distC = Math.hypot(nx - patch.x, nz - patch.z)
          if (distC > edgeAt(angC)) break
          const ng = groundFor(nx, nz)
          if (ng < 0) break
          x = nx
          z = nz
          g = ng
        }
        const dx = Math.cos(heading)
        const dz = Math.sin(heading)
        pathPts.push({ x, z, g, dx, dz })

        if (s > 0) {
          const sx = -dz
          const sz = dx
          const placeOnSide = (side: number): void => {
            const along = 0.02 + rng() * 0.04
            const pxn = x + sx * side * along + dx * (rng() - 0.5) * 0.025
            const pzn = z + sz * side * along + dz * (rng() - 0.5) * 0.025
            const angC = Math.atan2(pzn - patch.z, pxn - patch.x)
            const distC = Math.hypot(pxn - patch.x, pzn - patch.z)
            if (distC > edgeAt(angC)) return
            const lg = groundFor(pxn, pzn)
            if (lg < 0) return
            const lift = 0.028 + rng() * 0.05
            addLeafAt(pxn, pzn, lg, angC + (rng() - 0.5) * 1.7, lift, vinePhase, x, z)
          }
          if (rng() < 0.78) {
            placeOnSide(leafSide)
            leafSide = -leafSide
          }
          if (rng() < 0.56) placeOnSide(leafSide)
        }
      }

      if (pathPts.length < 2) continue
      vines++
      // Vine ribbon hugging the terrain.
      for (let s = 0; s < pathPts.length - 1; s++) {
        const a = pathPts[s]
        const b = pathPts[s + 1]
        const adx = b.x - a.x
        const adz = b.z - a.z
        const al = Math.hypot(adx, adz) || 1
        const asx = (-adz / al) * halfW
        const asz = (adx / al) * halfW
        const bsx = asx
        const bsz = asz
        const aL: V3 = [a.x - asx, a.g + 0.007, a.z - asz]
        const aR: V3 = [a.x + asx, a.g + 0.007, a.z + asz]
        const bL: V3 = [b.x - bsx, b.g + 0.007, b.z - bsz]
        const bR: V3 = [b.x + bsx, b.g + 0.007, b.z + bsz]
        const c0 = s % 2 === 0 ? vineColorA : vineColorB
        const c1 = s % 2 === 0 ? vineColorB : vineColorA
        addTriangle(foliage, aL, aR, bL, c0, c0, c1, 0.05, 0.05, 0.05, vinePhase)
        addTriangle(foliage, aR, bR, bL, c0, c1, c1, 0.05, 0.05, 0.05, vinePhase)
      }
    }

    // Extra crown leaves so the centre of each mat is thickest.
    const crownLeaves = 80 + Math.floor(rng() * 28)
    for (let i = 0; i < crownLeaves; i++) {
      const a = rng() * TAU
      const rr = 0.06 + Math.pow(rng(), 0.65) * 0.62
      const x = patch.x + Math.cos(a) * rr
      const z = patch.z + Math.sin(a) * rr
      if (rr > edgeAt(a)) continue
      const g = groundFor(x, z)
      if (g < 0) continue
      const lift = 0.025 + rng() * 0.05
      const crownAz = a + (rng() - 0.5) * 1.8
      addLeafAt(x, z, g, crownAz, lift, patchPhase, x - Math.cos(crownAz) * 0.014, z - Math.sin(crownAz) * 0.014)
    }

    // Pink funnel flowers, concentrated toward the middle.
    const flowerTotal = 18 + Math.floor(rng() * 13)
    const flowerSpots: { x: number; z: number }[] = []
    for (let i = 0; i < flowerTotal; i++) {
      let fx = 0
      let fz = 0
      let fg = -1
      for (let attempt = 0; attempt < 24; attempt++) {
        const a = rng() * TAU
        const rr = edgeAt(a) * (0.1 + 0.84 * Math.pow(rng(), 1.35))
        const cx = patch.x + Math.cos(a) * rr
        const cz = patch.z + Math.sin(a) * rr
        const g = groundFor(cx, cz)
        if (g < 0 || isNearPalm(cx, cz, 0.35)) continue
        let clash = false
        for (const q of flowerSpots) {
          if (Math.hypot(q.x - cx, q.z - cz) < 0.22) {
            clash = true
            break
          }
        }
        if (clash) continue
        fx = cx
        fz = cz
        fg = g
        break
      }
      if (fg < 0) continue
      flowerSpots.push({ x: fx, z: fz })
      flowers++
      const baseY = fg + 0.034 + rng() * 0.04
      const tiltAz = rng() * TAU
      const tilt = 0.12 + rng() * 0.62
      const axis: V3 = [Math.sin(tilt) * Math.cos(tiltAz), Math.cos(tilt), Math.sin(tilt) * Math.sin(tiltAz)]
      const phase = wrap01(patchPhase + (rng() - 0.5) * 0.06)
      const stemA = mixColor(PALETTE.vineDark, PALETTE.leafBase, 0.4)
      const stemB = mixColor(PALETTE.leafBase, PALETTE.leafLight, 0.25)
      addTube(
        blossoms,
        [
          [fx, fg - 0.005, fz],
          [fx + axis[0] * 0.008, baseY - 0.003, fz + axis[2] * 0.008],
        ],
        [0.0022, 0.0019],
        [stemA, stemB],
        [0.04, 0.06],
        3,
        phase,
      )
      const scale = 1.02 + rng() * 0.2
      const petalColor = mixColor(PALETTE.blossomPink, rng() < 0.5 ? PALETTE.blossomPinkDeep : PALETTE.blossomPinkLight, rng() * 0.45)
      const petalMid = mixColor(petalColor, PALETTE.blossomPinkLight, 0.45)
      addFunnelFlower(blossoms, [fx, baseY, fz], axis, scale, petalColor, petalMid, phase)
    }

    // Closed buds scattered around the mat.
    const budTotal = 9 + Math.floor(rng() * 7)
    for (let i = 0; i < budTotal; i++) {
      let bx = 0
      let bz = 0
      let bg = -1
      for (let attempt = 0; attempt < 16; attempt++) {
        const a = rng() * TAU
        const rr = edgeAt(a) * (0.12 + 0.8 * Math.sqrt(rng()))
        const cx = patch.x + Math.cos(a) * rr
        const cz = patch.z + Math.sin(a) * rr
        const g = groundFor(cx, cz)
        if (g < 0 || isNearPalm(cx, cz, 0.35)) continue
        bx = cx
        bz = cz
        bg = g
        break
      }
      if (bg < 0) continue
      buds++
      const az = rng() * TAU
      const tilt = 0.22 + rng() * 0.55
      const axis: V3 = [Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)]
      const len = 0.022 + rng() * 0.011
      const rad = 0.0065 + rng() * 0.003
      const baseY = bg + 0.03 + rng() * 0.03
      const phase = wrap01(patchPhase + (rng() - 0.5) * 0.07)
      addTube(
        blossoms,
        [
          [bx, bg - 0.005, bz],
          [bx + axis[0] * 0.006, baseY - 0.002, bz + axis[2] * 0.006],
        ],
        [0.0019, 0.0017],
        [PALETTE.vineDark, PALETTE.vineMid],
        [0.04, 0.06],
        3,
        phase,
      )
      const pink = mixColor(PALETTE.budPink, PALETTE.blossomPinkLight, rng() * 0.4)
      addSpindle(
        blossoms,
        [bx, baseY, bz],
        axis,
        len,
        5,
        [
          { t: 0, r: rad * 0.42, color: PALETTE.budGreen, wind: 0.06 },
          { t: 0.38, r: rad, color: mixColor(PALETTE.budGreen, pink, 0.55), wind: 0.14 },
        ],
        pink,
        0.26,
        phase,
      )
    }

    foliageParts.push(buffersToGeometry(foliage))
    blossomParts.push(buffersToGeometry(blossoms))
  }

  const foliageGeo = mergeParts(foliageParts)
  const blossomGeo = mergeParts(blossomParts)
  return {
    foliage: finishStats(foliageGeo),
    blossoms: finishStats(blossomGeo),
    patches: FLOWER_PATCHES.length,
    leaves,
    flowers,
    buds,
    vines,
  }
}

// ---------------------------------------------------------------------------
// Shrubs and hibiscus
// ---------------------------------------------------------------------------

interface Branch {
  p0: V3
  p1: V3
  p2: V3
  dir: V3
}

interface ShrubsResult extends MeshStats {
  shrubs: number
  leaves: number
  flowers: number
  buds: number
}

function buildShrubs(): ShrubsResult {
  const rng = createRng(SEED_SHRUBS)
  const parts: THREE.BufferGeometry[] = []
  let leaves = 0
  let flowers = 0
  let buds = 0

  for (let index = 0; index < SHRUB_SITES.length; index++) {
    const site = SHRUB_SITES[index]
    const b = emptyBuffers()
    const H = site.height
    const scale = H / 1.8
    const phase = site.phase
    const baseY = site.y - 0.06
    const baseYaw = site.phase * TAU + index * 1.7
    const branches: Branch[] = []
    const twigs: { end: V3; dir: V3 }[] = []
    const stemTops: V3[] = []
    const stemCount = 4

    // Four spreading woody stems, each carrying three tiers of branches so the
    // canopy forms a compact rounded bush rather than a few bare poles.
    for (let s = 0; s < stemCount; s++) {
      const az = baseYaw + (s / stemCount) * TAU + (rng() - 0.5) * 0.55
      const lean = 0.14 + rng() * 0.24
      const len = H * (0.66 + rng() * 0.2)
      const dx = Math.cos(az)
      const dz = Math.sin(az)
      const startR = 0.04 + rng() * 0.05
      const p0: V3 = [site.x + dx * startR * 0.35, baseY, site.z + dz * startR * 0.35]
      const p1: V3 = [
        site.x + dx * (startR + len * 0.42 * Math.sin(lean)),
        site.y + len * 0.42 * Math.cos(lean),
        site.z + dz * (startR + len * 0.42 * Math.sin(lean)),
      ]
      const p2: V3 = [
        site.x + dx * (startR + len * Math.sin(lean)),
        site.y + len * Math.cos(lean),
        site.z + dz * (startR + len * Math.sin(lean)),
      ]
      addTube(
        b,
        [p0, p1, p2],
        [0.032 * scale + 0.006, 0.021 * scale + 0.004, 0.012 * scale + 0.003],
        [PALETTE.barkDark, PALETTE.barkMid, PALETTE.barkLight],
        [0, 0.05, 0.12],
        5,
        phase,
      )
      stemTops.push(p2)
      for (let tier = 0; tier < 3; tier++) {
        const tBase = tier === 0 ? 0.24 : tier === 1 ? 0.5 : 0.75
        const t = tBase + rng() * 0.12
        const bp = quadBezier(p0, p1, p2, t)
        const spread = tier === 0 ? 1.65 : tier === 1 ? 1.35 : 1.0
        const bAz = az + (rng() - 0.5) * 2 * spread
        const elev = tier === 0 ? 0.12 + rng() * 0.34 : tier === 1 ? 0.34 + rng() * 0.34 : 0.56 + rng() * 0.38
        const bLen = H * (tier === 0 ? 0.15 + rng() * 0.08 : tier === 1 ? 0.14 + rng() * 0.08 : 0.12 + rng() * 0.08)
        const bdx = Math.cos(bAz) * Math.cos(elev)
        const bdy = Math.sin(elev)
        const bdz = Math.sin(bAz) * Math.cos(elev)
        const end: V3 = [bp[0] + bdx * bLen, bp[1] + bdy * bLen, bp[2] + bdz * bLen]
        const mid: V3 = [bp[0] + bdx * bLen * 0.5, bp[1] + bdy * bLen * 0.5 + 0.025, bp[2] + bdz * bLen * 0.5]
        addTube(
          b,
          [bp, mid, end],
          [0.013 * scale + 0.003, 0.0085 * scale + 0.002, 0.005 * scale + 0.0015],
          [PALETTE.barkMid, PALETTE.barkLight, PALETTE.twigGreen],
          [0.1, 0.16, 0.22],
          3,
          phase + (rng() - 0.5) * 0.03,
        )
        branches.push({ p0: bp, p1: mid, p2: end, dir: [bdx, bdy, bdz] })
        if (rng() < 0.55) {
          const tt = 0.5 + rng() * 0.35
          const tp = quadBezier(bp, mid, end, tt)
          const tAz = bAz + (rng() - 0.5) * 2.8
          const tEl = 0.15 + rng() * 0.75
          const tLen = 0.11 + rng() * 0.16
          const tdx = Math.cos(tAz) * Math.cos(tEl)
          const tdy = Math.sin(tEl)
          const tdz = Math.sin(tAz) * Math.cos(tEl)
          const te: V3 = [tp[0] + tdx * tLen, tp[1] + tdy * tLen, tp[2] + tdz * tLen]
          addTube(
            b,
            [tp, te],
            [0.0055 * scale + 0.0015, 0.003 * scale + 0.001],
            [PALETTE.barkLight, PALETTE.twigGreen],
            [0.18, 0.24],
            3,
            phase + (rng() - 0.5) * 0.04,
          )
          twigs.push({ end: te, dir: [tdx, tdy, tdz] })
        }
      }
    }

    // Leaf anchors along the branches, weighted toward branch and twig tips.
    const anchors: V3[] = []
    for (const br of branches) {
      for (const t of [0.42, 0.68, 0.88, 1, 1]) {
        const p = quadBezier(br.p0, br.p1, br.p2, t)
        anchors.push([p[0] + (rng() - 0.5) * 0.05, p[1] + (rng() - 0.5) * 0.04, p[2] + (rng() - 0.5) * 0.05])
      }
    }
    for (const tw of twigs) {
      anchors.push([tw.end[0], tw.end[1], tw.end[2]])
      anchors.push([tw.end[0], tw.end[1], tw.end[2]])
      anchors.push([tw.end[0] - tw.dir[0] * 0.07, tw.end[1] - tw.dir[1] * 0.07, tw.end[2] - tw.dir[2] * 0.07])
    }
    for (const top of stemTops) {
      anchors.push([top[0], top[1], top[2]])
      anchors.push([top[0], top[1], top[2]])
    }
    const anchorCount = anchors.length
    if (anchorCount > 0) {
      const leafCount = Math.round(120 + (H - 1.2) * 30)
      for (let i = 0; i < leafCount; i++) {
        const anchor = anchors[Math.floor(rng() * anchorCount)]
        let x = anchor[0] + (rng() - 0.5) * 0.1
        let y = anchor[1] + (rng() - 0.5) * 0.08
        let z = anchor[2] + (rng() - 0.5) * 0.1
        const rx = x - site.x
        const rz = z - site.z
        const rxz = Math.hypot(rx, rz)
        if (rxz > 0.95) {
          const k = 0.95 / rxz
          x = site.x + rx * k
          z = site.z + rz * k
        }
        const minY = site.y + 0.16
        if (y < minY) y = minY + rng() * 0.12
        const outAz = Math.atan2(z - site.z, x - site.x)
        const az = outAz + (rng() - 0.5) * 2.0
        const tilt = 0.1 + rng() * 0.8
        const roll = (rng() < 0.5 ? 1 : -1) * (0.15 + rng() * 0.9)
        const length = 0.128 + rng() * 0.072
        const hw = length * (0.34 + rng() * 0.055)
        const tone = rng()
        const leafCol = mixColor(PALETTE.shrubLeafBase, rng() < 0.5 ? PALETTE.shrubLeafDark : PALETTE.shrubLeafLight, tone * 0.7)
        if (rng() < 0.12) leafCol.lerp(PALETTE.shrubLeafYoung, 0.5)
        const edgeCol = leafCol.clone().lerp(PALETTE.shrubLeafDark, 0.42)
        const tipCol = leafCol.clone().lerp(PALETTE.shrubLeafLight, 0.32)
        const windBase = 0.13 + rng() * 0.06
        const windTip = 0.38 + rng() * 0.3
        const leafPhase = wrap01(phase + (rng() - 0.5) * 0.07)
        addOvateLeaf(
          b,
          [x, y, z],
          az,
          tilt,
          roll,
          length,
          hw,
          leafCol,
          edgeCol,
          tipCol,
          windBase,
          windTip,
          leafPhase,
        )
        leaves++
      }
    }

    if (site.hibiscus && branches.length > 0) {
      // Red hibiscus flowers on branch tips, facing outward and upward.
      const flowerTotal = 5 + Math.floor(rng() * 4)
      const placed: V3[] = []
      for (let f = 0; f < flowerTotal; f++) {
        let chosen: Branch | null = null
        let spot: V3 | null = null
        for (let attempt = 0; attempt < 12; attempt++) {
          const br = branches[Math.floor(rng() * branches.length)]
          const cand: V3 = [
            br.p2[0] + br.dir[0] * 0.06 + (rng() - 0.5) * 0.08,
            br.p2[1] + br.dir[1] * 0.06 + (rng() - 0.5) * 0.08,
            br.p2[2] + br.dir[2] * 0.06 + (rng() - 0.5) * 0.08,
          ]
          if (cand[1] < site.y + 0.35) continue
          let clash = false
          for (const p of placed) {
            if (Math.hypot(p[0] - cand[0], p[1] - cand[1], p[2] - cand[2]) < 0.16) {
              clash = true
              break
            }
          }
          if (clash) continue
          chosen = br
          spot = cand
          break
        }
        if (!chosen || !spot) continue
        placed.push(spot)
        flowers++
        const outAz = Math.atan2(spot[2] - site.z, spot[0] - site.x) + (rng() - 0.5) * 0.9
        const tilt = 0.55 + rng() * 0.5
        const axis: V3 = [Math.sin(tilt) * Math.cos(outAz), Math.cos(tilt), Math.sin(tilt) * Math.sin(outAz)]
        const origin: V3 = [spot[0] + axis[0] * 0.02, spot[1] + axis[1] * 0.02, spot[2] + axis[2] * 0.02]
        const phaseF = wrap01(phase + (rng() - 0.5) * 0.05)
        addTube(
          b,
          [chosen.p2, origin],
          [0.0032 * scale, 0.0028 * scale],
          [PALETTE.twigGreen, PALETTE.budCalyx],
          [0.2, 0.2],
          3,
          phaseF,
        )
        const scaleF = 0.88 + rng() * 0.16
        const petalMid = mixColor(PALETTE.hibiscusBase, PALETTE.hibiscusLight, 0.15 + rng() * 0.35)
        const petalBase = petalMid.clone().lerp(PALETTE.hibiscusDeep, 0.55)
        const petalEdge = petalMid.clone().lerp(PALETTE.hibiscusLight, 0.45)
        addHibiscusFlower(b, origin, axis, scaleF, petalBase, petalMid, petalEdge, rng, phaseF)
      }

      // A few unopened red buds beside the blooms.
      const budTotal = 4 + Math.floor(rng() * 3)
      for (let i = 0; i < budTotal; i++) {
        const br = branches[Math.floor(rng() * branches.length)]
        const spot: V3 = [
          br.p2[0] + (rng() - 0.5) * 0.1 + br.dir[0] * 0.03,
          br.p2[1] + (rng() - 0.5) * 0.08 + br.dir[1] * 0.03,
          br.p2[2] + (rng() - 0.5) * 0.1 + br.dir[2] * 0.03,
        ]
        if (spot[1] < site.y + 0.35) continue
        buds++
        const outAz = Math.atan2(spot[2] - site.z, spot[0] - site.x) + (rng() - 0.5) * 1.0
        const tilt = 0.3 + rng() * 0.55
        const axis: V3 = [Math.sin(tilt) * Math.cos(outAz), Math.cos(tilt), Math.sin(tilt) * Math.sin(outAz)]
        const origin: V3 = [spot[0] + axis[0] * 0.012, spot[1] + axis[1] * 0.012, spot[2] + axis[2] * 0.012]
        const phaseB = wrap01(phase + (rng() - 0.5) * 0.06)
        addTube(
          b,
          [br.p2, origin],
          [0.0024 * scale, 0.002 * scale],
          [PALETTE.twigGreen, PALETTE.budCalyx],
          [0.2, 0.22],
          3,
          phaseB,
        )
        const len = 0.026 + rng() * 0.012
        const rad = 0.008 + rng() * 0.003
        addSpindle(
          b,
          origin,
          axis,
          len,
          5,
          [
            { t: 0, r: rad * 0.42, color: PALETTE.budCalyx, wind: 0.2 },
            { t: 0.36, r: rad, color: PALETTE.budMid, wind: 0.25 },
          ],
          PALETTE.budRed,
          0.3,
          phaseB,
        )
      }
    }

    parts.push(buffersToGeometry(b))
  }

  const geometry = mergeParts(parts)
  return { ...finishStats(geometry), shrubs: SHRUB_SITES.length, leaves, flowers, buds }
}

// ---------------------------------------------------------------------------
// Hill ground cover
// ---------------------------------------------------------------------------

interface GroundCoverResult extends MeshStats {
  tufts: number
  sprigs: number
}

function buildGroundCover(clumps: GrassClump[]): GroundCoverResult {
  const rng = createRng(SEED_GROUND_COVER)
  const tuftBuf = emptyBuffers()
  const sprigBuf = emptyBuffers()
  const target = 140
  let placed = 0
  let tufts = 0
  let sprigs = 0
  let attempts = 0

  while (placed < target && attempts < 4000) {
    attempts++
    const p = sampleInland(rng, 0, TAU, 7.5, 20.5)
    if (p.y <= 1.4) continue
    if (isNearSpawn(p.x, p.z, 2.0)) continue
    if (isNearPalm(p.x, p.z, 1.1)) continue
    if (isNearPool(p.x, p.z, 0.6)) continue
    if (isInRockZone(p.x, p.z, 0.7)) continue
    let blocked = false
    for (const s of SHRUB_SITES) {
      if (Math.hypot(p.x - s.x, p.z - s.z) < 1.0) {
        blocked = true
        break
      }
    }
    if (blocked) continue
    for (const f of FLOWER_PATCHES) {
      if (Math.hypot(p.x - f.x, p.z - f.z) < f.radius + 0.3) {
        blocked = true
        break
      }
    }
    if (blocked) continue
    for (const c of clumps) {
      if (Math.hypot(p.x - c.x, p.z - c.z) < 0.55) {
        blocked = true
        break
      }
    }
    if (blocked) continue
    const clusterNoise = fbm2(p.x * 0.14 + 4.1, p.z * 0.14 - 2.3, 3, 61)
    const density = smoothstep(0.42, 0.68, clusterNoise)
    if (rng() > 0.06 + density * 0.94) continue

    placed++
    const tuftPhase = rng()
    if (rng() < 0.72) {
      tufts++
      const blades = 4 + Math.floor(rng() * 4)
      for (let i = 0; i < blades; i++) {
        const az = (i / blades) * TAU + (rng() - 0.5) * 0.7 + tuftPhase * TAU
        const r0 = rng() * 0.06
        const bx = p.x + Math.cos(az) * r0
        const bz = p.z + Math.sin(az) * r0
        const by = islandHeight(bx, bz) - 0.015
        const len = 0.13 + rng() * 0.19
        const width = 0.004 + rng() * 0.0035
        const lean = 0.15 + rng() * 0.5
        const droop = 0.2 + rng() * 0.55
        const dry = rng() < 0.18 ? rng() * 0.7 : rng() * 0.2
        const base = mixColor(PALETTE.tuftDark, PALETTE.tuftMid, rng() * 0.8)
        const tip = mixColor(mixColor(PALETTE.tuftMid, PALETTE.tuftLight, rng() * 0.8), PALETTE.grassDry, dry)
        const windScale = (0.7 + rng() * 0.4) * (len / 0.28)
        const phase = wrap01(tuftPhase + (rng() - 0.5) * 0.08)
        addGrassBlade(tuftBuf, bx, by, bz, az, lean, droop, len, width, 2, base, tip, windScale, phase)
      }
    } else {
      sprigs++
      const leaves = 3 + Math.floor(rng() * 3)
      const baseY = p.y - 0.012
      for (let i = 0; i < leaves; i++) {
        const az = (i / leaves) * TAU + (rng() - 0.5) * 0.8
        const tilt = 0.35 + rng() * 0.8
        const roll = (rng() - 0.5) * 0.8
        const length = 0.05 + rng() * 0.05
        const hw = length * (0.3 + rng() * 0.06)
        const leafCol = mixColor(PALETTE.leafDark, PALETTE.tuftMid, rng() * 0.8)
        const edgeCol = mixColor(leafCol, PALETTE.tuftDark, 0.4)
        const tipCol = mixColor(leafCol, PALETTE.tuftLight, 0.35)
        const phase = wrap01(tuftPhase + (rng() - 0.5) * 0.05)
        addOvateLeaf(
          sprigBuf,
          [p.x + Math.cos(az) * 0.015, baseY, p.z + Math.sin(az) * 0.015],
          az,
          tilt,
          roll,
          length,
          hw,
          leafCol,
          edgeCol,
          tipCol,
          0.02,
          0.3 + rng() * 0.18,
          phase,
        )
      }
    }
  }

  const tuftGeo = buffersToGeometry(tuftBuf)
  const geometry = sprigs > 0 ? mergeParts([tuftGeo, buffersToGeometry(sprigBuf)]) : tuftGeo
  return { ...finishStats(geometry), tufts, sprigs }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const Vegetation: React.FC = () => {
  const resources = useMemo(() => {
    const grass = buildDuneGrass()
    const morningGlory = buildMorningGlory()
    const shrubs = buildShrubs()
    const groundCover = buildGroundCover(grass.clumps)

    const windDepth = createWindDepthMaterial()
    windDepth.side = THREE.DoubleSide

    const grassMaterial = patchWindMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.84,
        metalness: 0,
        side: THREE.DoubleSide,
      }),
    )
    const foliageMaterial = patchWindMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.74,
        metalness: 0,
        side: THREE.DoubleSide,
      }),
    )
    const blossomMaterial = patchWindMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.5,
        metalness: 0,
        side: THREE.DoubleSide,
      }),
    )
    const shrubMaterial = patchWindMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.7,
        metalness: 0,
        side: THREE.DoubleSide,
      }),
    )

    return {
      grass,
      morningGlory,
      shrubs,
      groundCover,
      windDepth,
      grassMaterial,
      foliageMaterial,
      blossomMaterial,
      shrubMaterial,
    }
  }, [])

  useEffect(
    () => () => {
      resources.grass.geometry.dispose()
      resources.morningGlory.foliage.geometry.dispose()
      resources.morningGlory.blossoms.geometry.dispose()
      resources.shrubs.geometry.dispose()
      resources.groundCover.geometry.dispose()
      resources.grassMaterial.dispose()
      resources.foliageMaterial.dispose()
      resources.blossomMaterial.dispose()
      resources.shrubMaterial.dispose()
      resources.windDepth.dispose()
    },
    [resources],
  )

  return (
    <group name="vegetation">
      <mesh
        name="dune-grass"
        geometry={resources.grass.geometry}
        material={resources.grassMaterial}
        castShadow={false}
        receiveShadow={false}
        customDepthMaterial={resources.windDepth}
      />
      <mesh
        name="morning-glory-foliage"
        geometry={resources.morningGlory.foliage.geometry}
        material={resources.foliageMaterial}
        castShadow={false}
        receiveShadow={false}
      />
      <mesh
        name="morning-glory-blossoms"
        geometry={resources.morningGlory.blossoms.geometry}
        material={resources.blossomMaterial}
        castShadow={false}
        receiveShadow={false}
      />
      <mesh
        name="shrubs"
        geometry={resources.shrubs.geometry}
        material={resources.shrubMaterial}
        castShadow
        receiveShadow
        customDepthMaterial={resources.windDepth}
      />
      <mesh
        name="ground-cover"
        geometry={resources.groundCover.geometry}
        material={resources.grassMaterial}
        castShadow={false}
        receiveShadow={false}
        customDepthMaterial={resources.windDepth}
      />
    </group>
  )
}
