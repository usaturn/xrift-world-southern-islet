import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { createTubeGeometry, mergeGeometries, setVertexColors } from '../world/geometry.ts'
import { GHOST_CRAB_PATROLS, HERMIT_CRAB_SITES, PALMS, RED_CRAB_SITES, isInRockZone, isNearPool } from '../world/layout.ts'
import { clamp, createRng, fbm3, lerp, smoothstep, smootherstep, TAU } from '../world/noise.ts'
import { SWASH_WET_EXTRA, swashLevelAt, swashMaxAt } from '../world/swash.ts'
import { islandHeight, pointAtHeight, terrainNormal } from '../world/terrain.ts'

/* -------------------------------------------------------------------------- */
/*  Build-time helpers                                                         */
/* -------------------------------------------------------------------------- */

const _upAxis = new THREE.Vector3(0, 1, 0)
const _bDir = new THREE.Vector3()
const _bMid = new THREE.Vector3()
const _bOne = new THREE.Vector3(1, 1, 1)
const _bQuat = new THREE.Quaternion()
const _bEuler = new THREE.Euler()
const _bMat = new THREE.Matrix4()
const _bVec = new THREE.Vector3()
const _bVec2 = new THREE.Vector3()

/** Mutate a geometry with a TRS transform (scale first, then rotation, then translation). */
function transformGeometry(
  geom: THREE.BufferGeometry,
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.BufferGeometry {
  _bEuler.set(rx, ry, rz)
  _bQuat.setFromEuler(_bEuler)
  _bMat.compose(_bVec.set(px, py, pz), _bQuat, _bVec2.set(sx, sy, sz))
  geom.applyMatrix4(_bMat)
  return geom
}

/** Paint per-vertex colours using a callback with a reusable colour instance. */
function paintGeometry(
  geom: THREE.BufferGeometry,
  fn: (p: THREE.Vector3, c: THREE.Color) => void,
): THREE.BufferGeometry {
  const c = new THREE.Color()
  return setVertexColors(geom, (p) => {
    fn(p, c)
    return c
  })
}

/** A tapered cylinder between two points with a two-colour gradient. */
function coloredLimb(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  rA: number,
  rB: number,
  radial: number,
  caps: boolean,
  colorA: string,
  colorB: string,
): THREE.BufferGeometry {
  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  const len = Math.hypot(dx, dy, dz) || 1e-6
  const geom = new THREE.CylinderGeometry(rB, rA, len, radial, 1, !caps)
  _bQuat.setFromUnitVectors(_upAxis, _bDir.set(dx / len, dy / len, dz / len))
  _bMat.compose(_bMid.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5), _bQuat, _bOne)
  geom.applyMatrix4(_bMat)
  const ca = new THREE.Color(colorA)
  const cb = new THREE.Color(colorB)
  const inv = 1 / len
  paintGeometry(geom, (p, c) => {
    const t = clamp(((p.x - ax) * dx + (p.y - ay) * dy + (p.z - az) * dz) * inv, 0, 1)
    c.copy(ca).lerp(cb, t)
  })
  return geom
}

/* -------------------------------------------------------------------------- */
/*  Path sampling                                                              */
/* -------------------------------------------------------------------------- */

interface PathTable {
  n: number
  x: Float32Array
  y: Float32Array
  z: Float32Array
  nx: Float32Array
  ny: Float32Array
  nz: Float32Array
  /** Horizontal seaward (downhill) unit vector. */
  dx: Float32Array
  dz: Float32Array
  /** Horizontal uphill unit vector. */
  ux: Float32Array
  uz: Float32Array
  /** Height gained per horizontal metre walked uphill. */
  slope: Float32Array
  /** Horizontal tangent along increasing sample index. */
  tx: Float32Array
  tz: Float32Array
  /** Cumulative arc length at each sample. */
  cum: Float32Array
  length: number
}

interface PathSample {
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
  dx: number
  dz: number
  ux: number
  uz: number
  slope: number
  tx: number
  tz: number
}

const _sample: PathSample = {
  x: 0,
  y: 0,
  z: 0,
  nx: 0,
  ny: 1,
  nz: 0,
  dx: 0,
  dz: 1,
  ux: 0,
  uz: -1,
  slope: 0,
  tx: 1,
  tz: 0,
}

function createPathTable(n: number): PathTable {
  return {
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    nx: new Float32Array(n),
    ny: new Float32Array(n),
    nz: new Float32Array(n),
    dx: new Float32Array(n),
    dz: new Float32Array(n),
    ux: new Float32Array(n),
    uz: new Float32Array(n),
    slope: new Float32Array(n),
    tx: new Float32Array(n),
    tz: new Float32Array(n),
    cum: new Float32Array(n),
    length: 0,
  }
}

function setSampleTerrain(
  t: PathTable,
  i: number,
  x: number,
  y: number,
  z: number,
  normal: [number, number, number] | readonly [number, number, number],
): void {
  t.x[i] = x
  t.y[i] = y
  t.z[i] = z
  t.nx[i] = normal[0]
  t.ny[i] = normal[1]
  t.nz[i] = normal[2]
  const horiz = Math.hypot(normal[0], normal[2])
  let dx: number
  let dz: number
  if (horiz > 1e-5) {
    dx = normal[0] / horiz
    dz = normal[2] / horiz
  } else {
    const r = Math.hypot(x, z) || 1
    dx = x / r
    dz = z / r
  }
  t.dx[i] = dx
  t.dz[i] = dz
  t.ux[i] = -dx
  t.uz[i] = -dz
  t.slope[i] = horiz / Math.max(0.05, normal[1])
}

function finishPath(t: PathTable, closed: boolean): PathTable {
  const n = t.n
  let total = 0
  t.cum[0] = 0
  for (let i = 1; i < n; i++) {
    total += Math.hypot(t.x[i] - t.x[i - 1], t.z[i] - t.z[i - 1])
    t.cum[i] = total
  }
  if (closed) total += Math.hypot(t.x[0] - t.x[n - 1], t.z[0] - t.z[n - 1])
  t.length = total
  for (let i = 0; i < n; i++) {
    const i0 = closed ? (i - 1 + n) % n : Math.max(0, i - 1)
    const i1 = closed ? (i + 1) % n : Math.min(n - 1, i + 1)
    const dx = t.x[i1] - t.x[i0]
    const dz = t.z[i1] - t.z[i0]
    const len = Math.hypot(dx, dz) || 1
    t.tx[i] = dx / len
    t.tz[i] = dz / len
  }
  return t
}

/** Sample a polar patrol arc at the terrain height produced by heightAt(theta). */
function buildPolarPath(
  thetaMin: number,
  thetaMax: number,
  heightAt: (theta: number) => number,
  n: number,
): PathTable {
  const t = createPathTable(n)
  for (let i = 0; i < n; i++) {
    const theta = lerp(thetaMin, thetaMax, i / (n - 1))
    const p = pointAtHeight(theta, heightAt(theta))
    setSampleTerrain(t, i, p.x, p.y, p.z, p.normal)
  }
  return finishPath(t, false)
}

/** Sample a closed loop from XZ points, projecting each onto the terrain. */
function buildLoopPath(points: { x: number; z: number }[]): PathTable {
  const n = points.length
  const t = createPathTable(n)
  for (let i = 0; i < n; i++) {
    const x = points[i].x
    const z = points[i].z
    setSampleTerrain(t, i, x, islandHeight(x, z), z, terrainNormal(x, z))
  }
  return finishPath(t, true)
}

/**
 * Sample a precomputed path at arc distance s. For open paths s is clamped to
 * [0, length]; for closed paths it wraps. Writes into `out` without allocating.
 */
function samplePath(t: PathTable, s: number, closed: boolean, out: PathSample): void {
  const total = t.length
  const d = closed ? ((s % total) + total) % total : clamp(s, 0, total - 1e-7)
  let lo = 0
  // For closed loops the final segment wraps from the last sample back to the first.
  let hi = closed ? t.n : t.n - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (t.cum[mid] <= d) lo = mid
    else hi = mid
  }
  const i0 = lo
  const i1 = lo + 1 < t.n ? lo + 1 : 0
  const segStart = t.cum[i0]
  const segEnd = lo + 1 < t.n ? t.cum[lo + 1] : total
  const f = clamp((d - segStart) / Math.max(1e-6, segEnd - segStart), 0, 1)
  const g = 1 - f
  out.x = t.x[i0] * g + t.x[i1] * f
  out.y = t.y[i0] * g + t.y[i1] * f
  out.z = t.z[i0] * g + t.z[i1] * f
  out.nx = t.nx[i0] * g + t.nx[i1] * f
  out.ny = t.ny[i0] * g + t.ny[i1] * f
  out.nz = t.nz[i0] * g + t.nz[i1] * f
  out.dx = t.dx[i0] * g + t.dx[i1] * f
  out.dz = t.dz[i0] * g + t.dz[i1] * f
  out.ux = t.ux[i0] * g + t.ux[i1] * f
  out.uz = t.uz[i0] * g + t.uz[i1] * f
  out.slope = t.slope[i0] * g + t.slope[i1] * f
  out.tx = t.tx[i0] * g + t.tx[i1] * f
  out.tz = t.tz[i0] * g + t.tz[i1] * f
}

/* -------------------------------------------------------------------------- */
/*  Runtime scratch (no allocations inside useFrame)                           */
/* -------------------------------------------------------------------------- */

const _fUp = new THREE.Vector3()
const _fFwd = new THREE.Vector3()
const _fRight = new THREE.Vector3()
const _fBasis = new THREE.Matrix4()
const _fQuat = new THREE.Quaternion()

/** Place and orient `group` on the terrain: +Y follows the normal, +Z follows yaw. */
function applyGroundTransform(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  yaw: number,
): void {
  _fUp.set(nx, ny, nz).normalize()
  _fFwd.set(Math.sin(yaw), 0, Math.cos(yaw))
  _fFwd.addScaledVector(_fUp, -_fFwd.dot(_fUp))
  if (_fFwd.lengthSq() < 1e-8) {
    _fFwd.set(0, 0, 1).addScaledVector(_fUp, -_fUp.z)
  }
  _fFwd.normalize()
  _fRight.crossVectors(_fUp, _fFwd).normalize()
  _fBasis.makeBasis(_fRight, _fUp, _fFwd)
  _fQuat.setFromRotationMatrix(_fBasis)
  group.position.set(x, y, z)
  group.quaternion.copy(_fQuat)
}

/* -------------------------------------------------------------------------- */
/*  Geometry builders: ghost crab                                              */
/* -------------------------------------------------------------------------- */

function buildGhostBody(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()

  // Carapace: boxy sand-coloured shell, wider at the front, flattened belly.
  const cara = new THREE.SphereGeometry(1, 14, 9)
  const cp = cara.getAttribute('position')
  for (let i = 0; i < cp.count; i++) {
    const ux = cp.getX(i)
    const uy = cp.getY(i)
    const uz = cp.getZ(i)
    const widen = 1 + 0.1 * Math.max(0, uz)
    const flat = uy < 0 ? uy * 0.68 : uy
    cp.setXYZ(i, ux * 0.062 * widen, flat * 0.036 + 0.088, uz * 0.048 * (uz > 0 ? 1.04 : 0.96))
  }
  cara.computeVertexNormals()
  paintGeometry(cara, (p, c) => {
    const top = smoothstep(0.076, 0.122, p.y)
    const n = fbm3(p.x * 95 + 3.1, p.y * 95 - 1.7, p.z * 95 + 5.2, 2, 7)
    tmpA.set('#AD946F')
    tmpB.set('#DFCCA5')
    c.copy(tmpA).lerp(tmpB, clamp(0.22 + 0.55 * top + 0.42 * (n - 0.5), 0, 1))
    const fleck = smoothstep(0.72, 0.88, fbm3(p.x * 240, p.y * 240, p.z * 240, 2, 13))
    c.lerp(tmpA.set('#EDE1C6'), fleck * 0.35)
  })
  parts.push(cara)

  // Mouth plate tucked under the front edge.
  const mouth = new THREE.SphereGeometry(1, 8, 6)
  transformGeometry(mouth, 0, 0.06, 0.04, 0, 0, 0, 0.021, 0.012, 0.014)
  parts.push(paintGeometry(mouth, (_p, c) => { c.set('#B29A76') }))

  for (const s of [-1, 1]) {
    // Long vertical eye stalks with glossy black eyes.
    parts.push(
      coloredLimb(s * 0.02, 0.108, 0.03, s * 0.024, 0.16, 0.041, 0.0046, 0.0036, 5, false, '#CDB68D', '#B9A17A'),
    )
    const eye = new THREE.SphereGeometry(0.0095, 6, 4)
    transformGeometry(eye, s * 0.0245, 0.166, 0.043)
    parts.push(paintGeometry(eye, (_p, c) => { c.set('#0C0B0A') }))
    // Fine antennae sweeping forward and down.
    parts.push(
      coloredLimb(s * 0.012, 0.08, 0.048, s * 0.017, 0.058, 0.1, 0.0022, 0.0009, 4, false, '#CBB48B', '#9C8561'),
    )
  }
  return mergeGeometries(parts)
}

function buildGhostClaw(side: 1 | -1, size: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const s = side
  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()

  const elbow = [s * 0.02, 0.002, 0.027] as const
  const wrist = [s * 0.026, -0.004, 0.042] as const
  parts.push(coloredLimb(0, 0, 0, elbow[0], elbow[1], elbow[2], 0.0115, 0.0098, 6, true, '#D6BD93', '#C9B086'))
  parts.push(
    coloredLimb(elbow[0], elbow[1], elbow[2], wrist[0], wrist[1], wrist[2], 0.0098, 0.0102, 6, true, '#C9B086', '#DCC69D'),
  )

  let dx = s * 0.3
  let dy = -0.1
  let dz = 0.95
  const dl = Math.hypot(dx, dy, dz)
  dx /= dl
  dy /= dl
  dz /= dl
  const pcx = wrist[0] + dx * 0.016 * size
  const pcy = wrist[1] + dy * 0.016 * size
  const pcz = wrist[2] + dz * 0.016 * size

  const palm = new THREE.SphereGeometry(1, 10, 7)
  transformGeometry(
    palm,
    pcx,
    pcy,
    pcz,
    -Math.atan2(dy, dz),
    s * 0.3,
    0,
    0.0145 * size,
    0.0115 * size,
    0.022 * size,
  )
  paintGeometry(palm, (p, c) => {
    const n = fbm3(p.x * 120, p.y * 120, p.z * 120, 2, 21)
    const top = smoothstep(pcy - 0.006, pcy + 0.012, p.y)
    tmpA.set('#CDB48A')
    tmpB.set('#EADCBF')
    c.copy(tmpA).lerp(tmpB, clamp(0.35 + 0.45 * top + 0.3 * (n - 0.5), 0, 1))
  })
  parts.push(palm)

  const fx = pcx + dx * 0.015 * size
  const fy = pcy + dy * 0.015 * size
  const fz = pcz + dz * 0.015 * size
  const len = 0.03 * size
  // Fixed finger (lower) and movable finger (upper), slightly open.
  parts.push(
    coloredLimb(
      fx - s * 0.004 * size,
      fy - 0.003 * size,
      fz,
      fx + dx * len - s * 0.002 * size,
      fy + dy * len - 0.008 * size,
      fz + dz * len,
      0.0062 * size,
      0.0016 * size,
      5,
      true,
      '#E2D0AC',
      '#D0BB95',
    ),
  )
  parts.push(
    coloredLimb(
      fx + s * 0.006 * size,
      fy + 0.004 * size,
      fz - 0.002 * size,
      fx + dx * len + s * 0.004 * size,
      fy + dy * len + 0.007 * size,
      fz + dz * len - 0.003 * size,
      0.0056 * size,
      0.0014 * size,
      5,
      true,
      '#E6D6B4',
      '#D6C29C',
    ),
  )
  return mergeGeometries(parts)
}

/** Four walking legs merged into one bank. Coordinates are relative to the leg pivot. */
function buildGhostLegBank(side: 1 | -1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const zs = [0.03, 0.01, -0.01, -0.03]
  for (let i = 0; i < 4; i++) {
    const z0 = zs[i]
    const spread = (1.5 - i) * 0.01
    const hipX = side * 0.046
    const hipY = 0.002
    const hipZ = z0
    const kneeX = side * (0.086 + (i === 0 ? 0.004 : 0))
    const kneeY = 0.015 + (i === 3 ? 0.004 : 0)
    const kneeZ = z0 * 1.15 + spread * 0.6
    const ankleX = side * 0.114
    const ankleY = -0.028
    const ankleZ = z0 * 1.24 + spread
    const tipX = side * 0.126
    const tipY = -GHOST_LEG_PIVOT_Y
    const tipZ = z0 * 1.32 + spread * 1.5
    parts.push(coloredLimb(hipX, hipY, hipZ, kneeX, kneeY, kneeZ, 0.008, 0.0062, 5, false, '#D2B98F', '#C2A87E'))
    parts.push(coloredLimb(kneeX, kneeY, kneeZ, ankleX, ankleY, ankleZ, 0.0062, 0.0044, 5, false, '#C2A87E', '#B59B72'))
    parts.push(coloredLimb(ankleX, ankleY, ankleZ, tipX, tipY, tipZ, 0.0044, 0.0013, 5, false, '#B59B72', '#9C8561'))
  }
  return mergeGeometries(parts)
}

/* -------------------------------------------------------------------------- */
/*  Geometry builders: red land crab                                           */
/* -------------------------------------------------------------------------- */

function buildRedBody(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()

  const cara = new THREE.SphereGeometry(1, 14, 9)
  const cp = cara.getAttribute('position')
  for (let i = 0; i < cp.count; i++) {
    const ux = cp.getX(i)
    const uy = cp.getY(i)
    const uz = cp.getZ(i)
    const widen = 1 + 0.07 * Math.max(0, uz)
    const flat = uy < 0 ? uy * 0.7 : uy
    cp.setXYZ(i, ux * 0.08 * widen, flat * 0.05 + 0.103, uz * 0.066 * (uz > 0 ? 1.03 : 0.97))
  }
  cara.computeVertexNormals()
  paintGeometry(cara, (p, c) => {
    const top = smoothstep(0.082, 0.15, p.y)
    const n = fbm3(p.x * 70 + 4.4, p.y * 70 - 2.1, p.z * 70 + 1.3, 2, 17)
    tmpA.set('#8A3420')
    tmpB.set('#D05A2E')
    c.copy(tmpA).lerp(tmpB, clamp(0.26 + 0.5 * top + 0.42 * (n - 0.5), 0, 1))
    const fleck = smoothstep(0.74, 0.88, fbm3(p.x * 190, p.y * 190, p.z * 190, 2, 31))
    c.lerp(tmpA.set('#E4D3AE'), fleck * 0.42)
    // Darker mottled patches on the back.
    const patch = smoothstep(0.58, 0.72, fbm3(p.x * 34 + 1.2, p.y * 34, p.z * 34 + 7.7, 2, 43))
    c.lerp(tmpA.set('#7A2D1C'), patch * 0.35)
  })
  parts.push(cara)

  const mouth = new THREE.SphereGeometry(1, 8, 6)
  transformGeometry(mouth, 0, 0.07, 0.056, 0, 0, 0, 0.026, 0.014, 0.015)
  parts.push(paintGeometry(mouth, (_p, c) => { c.set('#9E3E27') }))

  for (const s of [-1, 1]) {
    parts.push(
      coloredLimb(s * 0.03, 0.138, 0.05, s * 0.034, 0.164, 0.058, 0.0048, 0.0038, 5, false, '#C8552F', '#A94329'),
    )
    const eye = new THREE.SphereGeometry(0.0095, 6, 4)
    transformGeometry(eye, s * 0.0345, 0.17, 0.06)
    parts.push(paintGeometry(eye, (_p, c) => { c.set('#0C0B0A') }))
    parts.push(
      coloredLimb(s * 0.014, 0.105, 0.062, s * 0.019, 0.085, 0.112, 0.0024, 0.0009, 4, false, '#C8552F', '#7E2F1E'),
    )
  }
  return mergeGeometries(parts)
}

function buildRedClaw(side: 1 | -1, size: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const s = side
  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()

  const elbow = [s * 0.03, 0.0, 0.032] as const
  const wrist = [s * 0.038, -0.01, 0.052] as const
  parts.push(coloredLimb(0, 0, 0, elbow[0], elbow[1], elbow[2], 0.015, 0.0125, 6, true, '#B04028', '#C8552F'))
  parts.push(
    coloredLimb(elbow[0], elbow[1], elbow[2], wrist[0], wrist[1], wrist[2], 0.0125, 0.0135, 6, true, '#C8552F', '#DC6A36'),
  )

  let dx = s * 0.32
  let dy = -0.12
  let dz = 0.94
  const dl = Math.hypot(dx, dy, dz)
  dx /= dl
  dy /= dl
  dz /= dl
  const pcx = wrist[0] + dx * 0.02 * size
  const pcy = wrist[1] + dy * 0.02 * size
  const pcz = wrist[2] + dz * 0.02 * size

  const palm = new THREE.SphereGeometry(1, 10, 7)
  transformGeometry(
    palm,
    pcx,
    pcy,
    pcz,
    -Math.atan2(dy, dz),
    s * 0.32,
    0,
    0.019 * size,
    0.0155 * size,
    0.03 * size,
  )
  paintGeometry(palm, (p, c) => {
    const n = fbm3(p.x * 110, p.y * 110, p.z * 110, 2, 37)
    const top = smoothstep(pcy - 0.008, pcy + 0.016, p.y)
    tmpA.set('#C8552F')
    tmpB.set('#E68040')
    c.copy(tmpA).lerp(tmpB, clamp(0.4 + 0.45 * top + 0.32 * (n - 0.5), 0, 1))
  })
  parts.push(palm)

  const fx = pcx + dx * 0.02 * size
  const fy = pcy + dy * 0.02 * size
  const fz = pcz + dz * 0.02 * size
  const len = 0.04 * size
  // Thick pincer fingers fading from orange to cream tips.
  parts.push(
    coloredLimb(
      fx - s * 0.006 * size,
      fy - 0.004 * size,
      fz,
      fx + dx * len - s * 0.003 * size,
      fy + dy * len - 0.011 * size,
      fz + dz * len,
      0.008 * size,
      0.002 * size,
      5,
      true,
      '#DE6A35',
      '#E9DBBB',
    ),
  )
  parts.push(
    coloredLimb(
      fx + s * 0.008 * size,
      fy + 0.005 * size,
      fz - 0.003 * size,
      fx + dx * len + s * 0.006 * size,
      fy + dy * len + 0.009 * size,
      fz + dz * len - 0.004 * size,
      0.0072 * size,
      0.0018 * size,
      5,
      true,
      '#DE6A35',
      '#E4D3AE',
    ),
  )
  return mergeGeometries(parts)
}

/** All eight legs of the red crab merged in one mesh, relative to the roll pivot. */
function buildRedLegs(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const zs = [0.038, 0.014, -0.014, -0.038]
  for (const s of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const z0 = zs[i]
      const spread = (1.5 - i) * 0.011
      const hipX = s * 0.06
      const hipY = 0.004
      const hipZ = z0
      const kneeX = s * 0.112
      const kneeY = 0.014
      const kneeZ = z0 * 1.12 + spread * 0.6
      const ankleX = s * 0.148
      const ankleY = -0.032
      const ankleZ = z0 * 1.2 + spread
      const tipX = s * 0.164
      const tipY = -RED_LEG_PIVOT_Y
      const tipZ = z0 * 1.26 + spread * 1.45
      parts.push(coloredLimb(hipX, hipY, hipZ, kneeX, kneeY, kneeZ, 0.0105, 0.008, 5, false, '#B94A2E', '#A33E29'))
      parts.push(coloredLimb(kneeX, kneeY, kneeZ, ankleX, ankleY, ankleZ, 0.008, 0.0055, 5, false, '#A33E29', '#933524'))
      parts.push(coloredLimb(ankleX, ankleY, ankleZ, tipX, tipY, tipZ, 0.0055, 0.0016, 5, false, '#933524', '#6E2A1F'))
    }
  }
  return mergeGeometries(parts)
}

/* -------------------------------------------------------------------------- */
/*  Geometry builders: hermit crab                                             */
/* -------------------------------------------------------------------------- */

interface HermitGeometry {
  shell: THREE.BufferGeometry
  body: THREE.BufferGeometry
}

function buildHermitGeometry(): HermitGeometry {
  // Spiral shell built as a tube along a conical helix with a flared aperture.
  const axis = new THREE.Vector3(0, 0.42, -0.91).normalize()
  const e1 = new THREE.Vector3(1, 0, 0)
  const e2 = new THREE.Vector3().crossVectors(axis, e1).normalize()
  const L = 0.04
  const N = 26
  const points: THREE.Vector3[] = []
  for (let i = 0; i <= N; i++) {
    const t = i / N
    const ang = t * TAU * 2.35
    const R = 0.003 + 0.012 * Math.pow(1 - t, 1.15)
    points.push(
      new THREE.Vector3()
        .addScaledVector(axis, t * L)
        .addScaledVector(e1, Math.cos(ang) * R)
        .addScaledVector(e2, Math.sin(ang) * R),
    )
  }
  const shell = createTubeGeometry({
    points,
    segments: 26,
    radialSegments: 7,
    radius: (t) => 0.003 + 0.012 * Math.pow(1 - t, 0.85),
  })

  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()
  paintGeometry(shell, (p, c) => {
    const t = clamp((p.x * axis.x + p.y * axis.y + p.z * axis.z) / L, 0, 1)
    const n = fbm3(p.x * 160 + 2.2, p.y * 160, p.z * 160 - 1.1, 2, 41)
    const band = smoothstep(0.38, 0.72, 0.5 + 0.5 * Math.sin(t * TAU * 3.1 + (n - 0.5) * 3.2 + 0.6))
    tmpA.set('#D8C7A4')
    tmpB.set('#7A5B3F')
    c.set('#B8A27C').lerp(tmpA, 0.35 + 0.65 * (1 - t * 0.45))
    c.lerp(tmpB, band * 0.78)
    c.lerp(tmpB, smoothstep(0.8, 1.0, t) * 0.35)
  })

  // Normalise: sit on y = 0, centred in x/z, aperture rotated to face +Z.
  shell.computeBoundingBox()
  const bb = shell.boundingBox!
  const cx = (bb.min.x + bb.max.x) * 0.5
  const cz = (bb.min.z + bb.max.z) * 0.5
  shell.translate(-cx, -bb.min.y, -cz)
  const apx = points[0].x - cx
  const apz = points[0].z - cz
  shell.rotateY(-Math.atan2(apx, apz))
  shell.computeVertexNormals()

  // Small body, eyes, antennae, legs and claws emerging from the aperture.
  const parts: THREE.BufferGeometry[] = []
  const bodyCore = new THREE.SphereGeometry(1, 10, 7)
  transformGeometry(bodyCore, 0, 0.018, 0.028, -0.15, 0, 0, 0.0115, 0.0105, 0.0155)
  paintGeometry(bodyCore, (p, c) => {
    const n = fbm3(p.x * 200 + 1.1, p.y * 200, p.z * 200 - 0.7, 2, 47)
    tmpA.set('#B08E63')
    tmpB.set('#D2B486')
    c.copy(tmpA).lerp(tmpB, clamp(0.45 + 0.5 * (n - 0.5) + (p.y - 0.015) * 8, 0, 1))
  })
  parts.push(bodyCore)

  for (const s of [-1, 1]) {
    parts.push(
      coloredLimb(s * 0.007, 0.025, 0.036, s * 0.0095, 0.034, 0.044, 0.0018, 0.0014, 4, false, '#C2A478', '#A98A60'),
    )
    const eye = new THREE.SphereGeometry(0.0036, 5, 4)
    transformGeometry(eye, s * 0.0095, 0.0365, 0.0455)
    parts.push(paintGeometry(eye, (_p, c) => { c.set('#0C0B0A') }))
    parts.push(
      coloredLimb(s * 0.005, 0.02, 0.04, s * 0.013, 0.014, 0.07, 0.0012, 0.0005, 4, false, '#C2A478', '#8F7450'),
    )
    // Two small walking legs per side.
    for (let k = 0; k < 2; k++) {
      const hz = 0.03 + k * 0.008
      const hipX = s * 0.009
      const hipY = 0.014
      const kneeX = s * (0.021 + k * 0.004)
      const kneeY = 0.015 - k * 0.001
      const kneeZ = hz + 0.008 - k * 0.004
      const tipX = s * (0.029 + k * 0.006)
      const tipZ = hz + 0.016 - k * 0.008
      parts.push(coloredLimb(hipX, hipY, hz, kneeX, kneeY, kneeZ, 0.0032, 0.0026, 4, false, '#CBA97C', '#B5936A'))
      parts.push(coloredLimb(kneeX, kneeY, kneeZ, tipX, 0.0, tipZ, 0.0026, 0.001, 4, false, '#B5936A', '#8F7450'))
    }
    // Small cheliped, slightly asymmetric.
    const k = s > 0 ? 1.15 : 0.85
    const wx = s * 0.012 * k
    const wy = 0.013
    const wz = 0.052 + 0.006 * k
    parts.push(coloredLimb(s * 0.008, 0.018, 0.038, wx, wy, wz, 0.003, 0.0034, 4, true, '#CBA97C', '#D8B98A'))
    const palm = new THREE.SphereGeometry(1, 6, 5)
    transformGeometry(palm, wx + s * 0.002, wy - 0.001, wz + 0.006, 0, s * 0.15, 0, 0.0046 * k, 0.004 * k, 0.0075 * k)
    parts.push(paintGeometry(palm, (p, c) => {
      c.set('#D8B98A').lerp(tmpA.set('#E6D2AC'), clamp(0.5 + (p.y - 0.012) * 18, 0, 1))
    }))
    const fx = wx + s * 0.002
    const fy = wy - 0.001
    const fz = wz + 0.012
    parts.push(
      coloredLimb(
        fx - s * 0.0015,
        fy + 0.0018 * k,
        fz,
        fx - s * 0.0035,
        fy + 0.0025 * k,
        fz + 0.012 - 0.002 * k,
        0.0024 * k,
        0.0008,
        4,
        true,
        '#D8B98A',
        '#E0CDA8',
      ),
    )
    parts.push(
      coloredLimb(
        fx + s * 0.0015,
        fy - 0.0018 * k,
        fz,
        fx + s * 0.0015,
        fy - 0.003 * k,
        fz + 0.012 - 0.002 * k,
        0.0022 * k,
        0.0008,
        4,
        true,
        '#D8B98A',
        '#E0CDA8',
      ),
    )
  }
  return { shell, body: mergeGeometries(parts) }
}

/* -------------------------------------------------------------------------- */
/*  Rig definitions & path creation                                            */
/* -------------------------------------------------------------------------- */

const GHOST_COUNT = 4
const RED_COUNT = 2
const HERMIT_COUNT = 3
const GHOST_LEG_PIVOT_Y = 0.075
const RED_LEG_PIVOT_Y = 0.08
const GHOST_SHOULDER_L: [number, number, number] = [-0.04, 0.082, 0.036]
const GHOST_SHOULDER_R: [number, number, number] = [0.04, 0.082, 0.036]
const RED_SHOULDER_L: [number, number, number] = [-0.06, 0.098, 0.046]
const RED_SHOULDER_R: [number, number, number] = [0.06, 0.098, 0.046]

interface GhostGeometries {
  body: THREE.BufferGeometry
  clawL: THREE.BufferGeometry
  clawR: THREE.BufferGeometry
  legL: THREE.BufferGeometry
  legR: THREE.BufferGeometry
}

interface RedGeometries {
  body: THREE.BufferGeometry
  clawL: THREE.BufferGeometry
  clawR: THREE.BufferGeometry
  legs: THREE.BufferGeometry
}

interface GhostSeg {
  duration: number
  speed: number
  /** 0 walk, 1 scuttle, 2 forage pause, 3 alert pause. */
  kind: number
}

interface GhostRig {
  path: PathTable
  scale: number
  phase: number
  segments: GhostSeg[]
  cycle: number
  phaseTime: number
  fleeTarget: number
  s: number
  patrolT: number
  /** 0 patrol, 1 fleeing uphill, 2 holding uphill, 3 returning. */
  mode: number
  modeT: number
  flee: number
  facing: number
  legPhase: number
  clawPhase: number
  curKind: number
}

interface RedRig {
  path: PathTable
  scale: number
  phase: number
  rate: number
  pausePeriod: number
  sideAmp: number
  sidePeriod: number
  clawRate: number
  steps: number
  u: number
}

interface HermitRig {
  path: PathTable
  scale: number
  phase: number
  rate: number
  pausePeriod: number
  steps: number
  u: number
  hiding: boolean
  tuck: number
}

function createGhostRigs(): GhostRig[] {
  // Skip patrol arcs that would cross the rock outcrop or the tide pool.
  const safePatrols = GHOST_CRAB_PATROLS.filter((patrol) => {
    for (let k = 0; k <= 12; k++) {
      const p = pointAtHeight(lerp(patrol.thetaMin, patrol.thetaMax, k / 12), patrol.height)
      if (isInRockZone(p.x, p.z, 1.2) || isNearPool(p.x, p.z, 0.8)) return false
    }
    return true
  })
  const rigs: GhostRig[] = []
  const count = Math.min(GHOST_COUNT, safePatrols.length)
  for (let i = 0; i < count; i++) {
    const patrol = safePatrols[i]
    const rng = createRng(0x4100 + i * 131)
    const path = buildPolarPath(
      patrol.thetaMin,
      patrol.thetaMax,
      (theta) =>
        patrol.height + 0.035 * Math.sin(theta * 13 + patrol.phase * TAU) + 0.018 * Math.sin(theta * 29 + 1.7),
      64,
    )
    const segments: GhostSeg[] = []
    let cycle = 0
    for (let k = 0; k < 4; k++) {
      const walkDur = 2.2 + rng() * 2.6
      segments.push({ duration: walkDur, speed: patrol.speed * (0.85 + rng() * 0.32), kind: 0 })
      cycle += walkDur
      if (k === 1) {
        const scuttleDur = 0.35 + rng() * 0.25
        segments.push({ duration: scuttleDur, speed: patrol.speed * 2.1, kind: 1 })
        cycle += scuttleDur
      }
      const pauseDur = 1.5 + rng() * 3.0
      segments.push({ duration: pauseDur, speed: 0, kind: k % 2 === 1 ? 3 : 2 })
      cycle += pauseDur
    }
    rigs.push({
      path,
      scale: patrol.scale * 1.35,
      phase: patrol.phase,
      segments,
      cycle,
      phaseTime: patrol.phase * cycle,
      fleeTarget: 0.42 + rng() * 0.16,
      s: patrol.phase * path.length,
      patrolT: 0,
      mode: 0,
      modeT: 0,
      flee: 0,
      facing: 0,
      legPhase: rng() * TAU,
      clawPhase: rng() * TAU,
      curKind: 2,
    })
  }
  return rigs
}

function buildRedPath(site: { x: number; z: number; phase: number; distance: number }, index: number): PathTable {
  const rng = createRng(0x4300 + index * 53)
  const p1 = site.phase * TAU
  const p2 = rng() * TAU
  const rx = site.distance * 0.3
  const rz = site.distance * 0.25
  const maxLoopR = site.distance * 0.44
  const N = 96

  const loopOffset = (a: number): [number, number] => {
    let ox = rx * Math.cos(a) + 0.22 * Math.cos(2 * a + p1) + 0.12 * Math.cos(3 * a + p2)
    let oz = rz * Math.sin(a) + 0.18 * Math.sin(2 * a + p2) + 0.09 * Math.sin(3 * a + p1)
    const d = Math.hypot(ox, oz)
    if (d > maxLoopR) {
      ox *= maxLoopR / d
      oz *= maxLoopR / d
    }
    return [ox, oz]
  }

  // Choose a loop centre near the site whose whole circuit clears every palm
  // trunk and stays on dry land; prefer the smallest offset from the site.
  let bestX = site.x
  let bestZ = site.z
  let bestScore = -Infinity
  const offsets = [0, 0.4, 0.75, 1.1, 1.4]
  const directions = 16
  for (const offset of offsets) {
    for (let k = 0; k < directions; k++) {
      const ang = (k / directions) * TAU
      const cx = site.x + Math.cos(ang) * offset
      const cz = site.z + Math.sin(ang) * offset
      let minPalm = Infinity
      let minHeight = Infinity
      let maxSite = 0
      for (let i = 0; i < 32; i++) {
        const [ox, oz] = loopOffset((i / 32) * TAU)
        const x = cx + ox
        const z = cz + oz
        for (const palm of PALMS) minPalm = Math.min(minPalm, Math.hypot(x - palm.x, z - palm.z))
        minHeight = Math.min(minHeight, islandHeight(x, z))
        maxSite = Math.max(maxSite, Math.hypot(x - site.x, z - site.z))
      }
      const valid = minPalm >= 1.12 && minHeight >= 0.64 && maxSite <= site.distance * 0.92
      const score = valid ? 1000 - offset * 10 + minHeight * 0.5 : minPalm * 2 + minHeight * 2 - offset
      if (score > bestScore) {
        bestScore = score
        bestX = cx
        bestZ = cz
      }
    }
  }

  const pts: { x: number; z: number }[] = []
  for (let i = 0; i < N; i++) {
    const [ox, oz] = loopOffset((i / N) * TAU)
    pts.push({ x: bestX + ox, z: bestZ + oz })
  }
  return buildLoopPath(pts)
}

function createRedRigs(): RedRig[] {
  const rigs: RedRig[] = []
  for (let i = 0; i < RED_COUNT; i++) {
    const site = RED_CRAB_SITES[i]
    const rng = createRng(0x4380 + i * 53)
    rigs.push({
      path: buildRedPath(site, i),
      scale: i === 0 ? 1.06 : 1.16,
      phase: site.phase,
      rate: 0.024 + rng() * 0.006,
      pausePeriod: 9.5 + rng() * 3.5,
      sideAmp: 0.45 + rng() * 0.25,
      sidePeriod: 13 + rng() * 5,
      clawRate: 1.6 + rng() * 0.5,
      steps: 14,
      u: site.phase,
    })
  }
  return rigs
}

function buildHermitPath(site: { theta: number; height: number; phase: number }, index: number): PathTable {
  const rng = createRng(0x4400 + index * 71)
  const thetaAmp = 0.0085 + rng() * 0.002
  const heightAmp = 0.016 + rng() * 0.006
  const hPhase = rng() * TAU
  const N = 48
  const pts: { x: number; z: number }[] = []
  for (let i = 0; i < N; i++) {
    const a = (i / N) * TAU
    const theta = site.theta + thetaAmp * Math.cos(a)
    const h = site.height + heightAmp * Math.sin(a) + 0.006 * Math.sin(2 * a + hPhase)
    const p = pointAtHeight(theta, h)
    pts.push({ x: p.x, z: p.z })
  }
  return buildLoopPath(pts)
}

function createHermitRigs(): HermitRig[] {
  const rigs: HermitRig[] = []
  const count = Math.min(HERMIT_COUNT, HERMIT_CRAB_SITES.length)
  for (let i = 0; i < count; i++) {
    const site = HERMIT_CRAB_SITES[i]
    const rng = createRng(0x4480 + i * 71)
    rigs.push({
      path: buildHermitPath(site, i),
      scale: 1.05 + rng() * 0.22,
      phase: site.phase,
      rate: 0.038 + rng() * 0.008,
      pausePeriod: 11 + rng() * 4,
      steps: 9,
      u: rng(),
      hiding: false,
      tuck: 0,
    })
  }
  return rigs
}

/* -------------------------------------------------------------------------- */
/*  Per-frame updates                                                          */
/* -------------------------------------------------------------------------- */

function updateGhost(
  rig: GhostRig,
  t: number,
  dt: number,
  group: THREE.Group,
  body: THREE.Mesh | null,
  clawL: THREE.Group | null,
  clawR: THREE.Group | null,
  legL: THREE.Group | null,
  legR: THREE.Group | null,
): void {
  const L = rig.path.length
  let q = rig.s / L
  let tw = q - 2 * Math.floor(q / 2)
  let u = tw < 1 ? tw : 2 - tw
  samplePath(rig.path, u * L, false, _sample)
  const baseGround = _sample.y
  const seaX = _sample.dx
  const seaZ = _sample.dz
  const upX = _sample.ux
  const upZ = _sample.uz
  const slope = _sample.slope
  const curX = _sample.x + upX * rig.flee
  const curZ = _sample.z + upZ * rig.flee
  const curGround = rig.flee > 1e-4 ? islandHeight(curX, curZ) : baseGround
  const swash = swashLevelAt(curX, curZ, t)

  let speed = 0
  if (rig.mode === 0) {
    let tt = (rig.patrolT + rig.phaseTime) % rig.cycle
    if (tt < 0) tt += rig.cycle
    let segSpeed = 0
    let segKind = 2
    for (let i = 0; i < rig.segments.length; i++) {
      const seg = rig.segments[i]
      if (tt < seg.duration) {
        segSpeed = seg.speed
        segKind = seg.kind
        break
      }
      tt -= seg.duration
    }
    rig.curKind = segKind
    rig.patrolT += dt
    const slow = smoothstep(0, 0.1, Math.min(u, 1 - u))
    speed = segSpeed * slow
    rig.s += speed * dt
    if (swash > curGround - 0.07) {
      // Run uphill far enough that the highest run-up of the current set stays below the feet.
      const peak = Math.max(swash, swashMaxAt(curX, curZ, t) - SWASH_WET_EXTRA)
      const needed = (peak + 0.05 - baseGround) / Math.max(0.05, slope)
      rig.fleeTarget = clamp(needed, 0.35, 1.7)
      rig.mode = 1
      rig.modeT = 0
    }
  } else if (rig.mode === 1) {
    const rate = 1.2
    rig.flee = Math.min(rig.fleeTarget, rig.flee + rate * dt)
    speed = rate
    if (rig.flee >= rig.fleeTarget - 1e-5) {
      rig.mode = 2
      rig.modeT = 0
    }
  } else if (rig.mode === 2) {
    rig.modeT += dt
    if (rig.fleeTarget < 1.89 && swash > curGround + 0.01) {
      rig.fleeTarget = Math.min(1.9, rig.fleeTarget + 0.2)
      rig.mode = 1
      rig.modeT = 0
    } else if ((rig.modeT > 0.35 && swash < curGround - 0.1) || rig.modeT > 5.5) {
      rig.mode = 3
      rig.modeT = 0
    }
  } else {
    rig.modeT += dt
    if (swash > curGround + 0.01) {
      // Water rising again before the crab reached the track: run back uphill.
      rig.mode = 1
      rig.modeT = 0
    } else if (rig.flee > 0) {
      // Follow the receding water edge downhill, pausing when it gets close.
      if (swash < curGround - 0.04) {
        const rate = 0.7
        rig.flee = Math.max(0, rig.flee - rate * dt)
        speed = rate
      }
    } else if (swash < baseGround - 0.09) {
      rig.mode = 0
      rig.modeT = 0
    }
  }

  // Final sample at the updated path position and flee offset.
  q = rig.s / L
  tw = q - 2 * Math.floor(q / 2)
  u = tw < 1 ? tw : 2 - tw
  samplePath(rig.path, u * L, false, _sample)
  const px = _sample.x + _sample.ux * rig.flee
  const pz = _sample.z + _sample.uz * rig.flee
  const py = islandHeight(px, pz)

  // Face seaward normally, turn uphill while fleeing/holding.
  const seaYaw = Math.atan2(seaX, seaZ)
  const faceTarget = rig.mode === 1 || rig.mode === 2 ? 1 : 0
  rig.facing += (faceTarget - rig.facing) * Math.min(1, dt * 8)
  const yaw = seaYaw + Math.PI * rig.facing
  applyGroundTransform(group, px, py, pz, _sample.nx, _sample.ny, _sample.nz, yaw)

  // Gait, body and claw animation.
  const gait = clamp(speed / 0.5, 0, 1)
  rig.legPhase += dt * TAU * (0.55 + speed * 7.2)
  rig.clawPhase += dt * (1.6 + rig.phase * 1.1)
  const sw = Math.sin(rig.legPhase)
  const liftR = (0.0045 * Math.max(0, sw) + 0.0055 * Math.max(0, -sw)) * gait
  const liftL = (0.0045 * Math.max(0, -sw) + 0.0055 * Math.max(0, sw)) * gait
  if (legR) {
    legR.rotation.z = 0.045 * sw * gait
    legR.rotation.x = 0.03 * Math.sin(rig.legPhase + 0.8) * gait
    legR.position.y = GHOST_LEG_PIVOT_Y + liftR
    legR.scale.x = 1 + 0.035 * Math.cos(rig.legPhase) * gait
  }
  if (legL) {
    legL.rotation.z = 0.045 * sw * gait
    legL.rotation.x = -0.03 * Math.sin(rig.legPhase + 0.8) * gait
    legL.position.y = GHOST_LEG_PIVOT_Y + liftL
    legL.scale.x = 1 + 0.035 * Math.cos(rig.legPhase) * gait
  }

  let idle = 1 - gait
  if (rig.mode === 0 && rig.curKind === 3) idle *= 0.25
  if (rig.mode === 1 || rig.mode === 3) idle *= 0.2
  const cp = rig.clawPhase
  if (clawR) {
    clawR.rotation.x = lerp(-0.1, 0.1 + 0.34 * (0.5 + 0.5 * Math.sin(cp)), idle)
    clawR.rotation.y = lerp(0.05, 0.14 + 0.2 * Math.sin(cp * 0.73 + rig.phase * 11 + 1.2), idle)
  }
  if (clawL) {
    clawL.rotation.x = lerp(-0.12, 0.12 + 0.36 * (0.5 + 0.5 * Math.sin(cp * 1.12 + 2.4)), idle)
    clawL.rotation.y = lerp(-0.05, -0.16 - 0.2 * Math.sin(cp * 0.81 + rig.phase * 9 + 3.1), idle)
  }
  if (body) {
    body.position.set(0, 0.0016 * Math.sin(rig.legPhase * 2) * gait * 0.5 + 0.0008 * Math.sin(t * 2.1 + rig.phase * 19), 0)
    body.rotation.x = 0.045 * gait + idle * (0.05 + 0.05 * Math.sin(t * 2.7 + rig.phase * 17))
    body.rotation.z = 0.018 * sw * gait
  }
}

function updateRed(
  rig: RedRig,
  t: number,
  dt: number,
  group: THREE.Group,
  body: THREE.Mesh | null,
  legs: THREE.Group | null,
  clawL: THREE.Group | null,
  clawR: THREE.Group | null,
): void {
  const cyc = Math.cos((TAU * t) / rig.pausePeriod + rig.phase * TAU)
  const motion = 0.06 + 0.94 * smootherstep(0.25, 0.85, 0.5 + 0.5 * cyc)
  const len = rig.path.length
  rig.u = (rig.u + dt * rig.rate * motion) % 1
  samplePath(rig.path, rig.u * len, true, _sample)
  const speed = motion * rig.rate * len
  const gait = clamp(speed / 0.14, 0, 1)
  const idle = 1 - gait
  const sideYaw = rig.sideAmp * (0.5 - 0.5 * Math.cos((TAU * t) / rig.sidePeriod + rig.phase * 17 + 1.3))
  const yaw = Math.atan2(_sample.tx, _sample.tz) + sideYaw
  applyGroundTransform(group, _sample.x, islandHeight(_sample.x, _sample.z), _sample.z, _sample.nx, _sample.ny, _sample.nz, yaw)

  const ph = rig.u * TAU * rig.steps + rig.phase * 9
  if (legs) {
    legs.rotation.z = 0.034 * Math.sin(ph) * gait
    legs.rotation.y = 0.05 * Math.cos(ph) * gait
    legs.position.y = RED_LEG_PIVOT_Y + 0.0045 * Math.abs(Math.sin(ph)) * gait
  }
  if (body) {
    body.position.set(0, 0.0014 * Math.sin(ph * 2) * gait + 0.0006 * Math.sin(t * 1.3 + rig.phase * 23), 0)
    body.rotation.x = 0.045 * gait + idle * (0.09 + 0.055 * Math.sin(rig.clawRate * t + rig.phase * 13))
    body.rotation.z = 0.016 * Math.sin(ph) * gait
  }
  const cr = rig.clawRate
  if (clawR) {
    clawR.rotation.x = lerp(-0.08, 0.2 + 0.34 * (0.5 + 0.5 * Math.sin(cr * t + rig.phase * 19)), idle)
    clawR.rotation.y = lerp(0.05, 0.16 + 0.2 * Math.sin(cr * 0.71 * t + rig.phase * 29 + 1.1), idle)
  }
  if (clawL) {
    clawL.rotation.x = lerp(-0.08, 0.2 + 0.36 * (0.5 + 0.5 * Math.sin(cr * 1.13 * t + rig.phase * 31 + 2.2)), idle)
    clawL.rotation.y = lerp(-0.05, -0.15 - 0.2 * Math.sin(cr * 0.79 * t + rig.phase * 37 + 3.4), idle)
  }
}

function updateHermit(
  rig: HermitRig,
  t: number,
  dt: number,
  group: THREE.Group,
  shell: THREE.Mesh | null,
  body: THREE.Group | null,
): void {
  const len = rig.path.length
  samplePath(rig.path, rig.u * len, true, _sample)
  const groundY = _sample.y
  const swash = swashLevelAt(_sample.x, _sample.z, t)
  if (rig.hiding) {
    if (swash < groundY - 0.03) rig.hiding = false
  } else if (swash > groundY + 0.015) {
    rig.hiding = true
  }
  rig.tuck += ((rig.hiding ? 1 : 0) - rig.tuck) * Math.min(1, dt * 7)

  const cyc = Math.cos((TAU * t) / rig.pausePeriod + rig.phase * TAU)
  const motion = 0.08 + 0.92 * smootherstep(0.25, 0.85, 0.5 + 0.5 * cyc)
  const move = motion * (1 - rig.tuck)
  rig.u = (rig.u + dt * rig.rate * move) % 1
  samplePath(rig.path, rig.u * len, true, _sample)
  const yaw = Math.atan2(_sample.tx, _sample.tz)
  applyGroundTransform(group, _sample.x, _sample.y, _sample.z, _sample.nx, _sample.ny, _sample.nz, yaw)

  const speed = move * rig.rate * len
  const gait = clamp(speed / 0.03, 0, 1)
  const ph = rig.u * TAU * rig.steps + rig.phase * 7
  if (shell) {
    shell.position.y = 0.0012 * Math.sin(ph * 2) * gait + 0.0004 * Math.sin(t * 1.2 + rig.phase * 9)
    shell.rotation.z = 0.03 * Math.sin(ph) * gait
    shell.rotation.x = -0.14 * rig.tuck + 0.015 * Math.sin(t * 1.6 + rig.phase * 5) * (1 - rig.tuck)
  }
  if (body) {
    body.position.set(
      0.0012 * Math.sin(ph) * gait,
      0.0008 * Math.max(0, Math.sin(ph)) * gait,
      -0.017 * rig.tuck,
    )
    body.scale.setScalar(lerp(1, 0.38, rig.tuck))
    body.rotation.z = 0.05 * Math.sin(ph * 2) * gait * (1 - rig.tuck)
    body.rotation.x = 0.04 * Math.sin(ph) * gait * (1 - rig.tuck) - 0.1 * rig.tuck
    body.visible = rig.tuck < 0.96
  }
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                  */
/* -------------------------------------------------------------------------- */

export const Crabs: React.FC = () => {
  const ghostGeom = useMemo<GhostGeometries>(
    () => ({
      body: buildGhostBody(),
      clawL: buildGhostClaw(-1, 0.82),
      clawR: buildGhostClaw(1, 1.3),
      legL: buildGhostLegBank(-1),
      legR: buildGhostLegBank(1),
    }),
    [],
  )
  const redGeom = useMemo<RedGeometries>(
    () => ({
      body: buildRedBody(),
      clawL: buildRedClaw(-1, 0.94),
      clawR: buildRedClaw(1, 1.12),
      legs: buildRedLegs(),
    }),
    [],
  )
  const hermitGeom = useMemo<HermitGeometry>(() => buildHermitGeometry(), [])
  const material = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.44,
        metalness: 0.02,
        envMapIntensity: 0.85,
      }),
    [],
  )
  const ghostRigs = useMemo(() => createGhostRigs(), [])
  const redRigs = useMemo(() => createRedRigs(), [])
  const hermitRigs = useMemo(() => createHermitRigs(), [])

  const ghostGroupRefs = useRef<(THREE.Group | null)[]>([])
  const ghostBodyRefs = useRef<(THREE.Mesh | null)[]>([])
  const ghostClawLRefs = useRef<(THREE.Group | null)[]>([])
  const ghostClawRRefs = useRef<(THREE.Group | null)[]>([])
  const ghostLegLRefs = useRef<(THREE.Group | null)[]>([])
  const ghostLegRRefs = useRef<(THREE.Group | null)[]>([])

  const redGroupRefs = useRef<(THREE.Group | null)[]>([])
  const redBodyRefs = useRef<(THREE.Mesh | null)[]>([])
  const redClawLRefs = useRef<(THREE.Group | null)[]>([])
  const redClawRRefs = useRef<(THREE.Group | null)[]>([])
  const redLegRefs = useRef<(THREE.Group | null)[]>([])

  const hermitGroupRefs = useRef<(THREE.Group | null)[]>([])
  const hermitShellRefs = useRef<(THREE.Mesh | null)[]>([])
  const hermitBodyRefs = useRef<(THREE.Group | null)[]>([])

  useEffect(
    () => () => {
      const geoms: THREE.BufferGeometry[] = [
        ghostGeom.body,
        ghostGeom.clawL,
        ghostGeom.clawR,
        ghostGeom.legL,
        ghostGeom.legR,
        redGeom.body,
        redGeom.clawL,
        redGeom.clawR,
        redGeom.legs,
        hermitGeom.shell,
        hermitGeom.body,
      ]
      for (const g of geoms) g.dispose()
      material.dispose()
    },
    [ghostGeom, redGeom, hermitGeom, material],
  )

  useFrame((state, delta) => {
    const t = state.clock.elapsedTime
    const dt = Math.min(delta, 0.05)

    for (let i = 0; i < ghostRigs.length; i++) {
      const g = ghostGroupRefs.current[i]
      if (!g) continue
      updateGhost(
        ghostRigs[i],
        t,
        dt,
        g,
        ghostBodyRefs.current[i] ?? null,
        ghostClawLRefs.current[i] ?? null,
        ghostClawRRefs.current[i] ?? null,
        ghostLegLRefs.current[i] ?? null,
        ghostLegRRefs.current[i] ?? null,
      )
    }

    for (let i = 0; i < redRigs.length; i++) {
      const g = redGroupRefs.current[i]
      if (!g) continue
      updateRed(
        redRigs[i],
        t,
        dt,
        g,
        redBodyRefs.current[i] ?? null,
        redLegRefs.current[i] ?? null,
        redClawLRefs.current[i] ?? null,
        redClawRRefs.current[i] ?? null,
      )
    }

    for (let i = 0; i < hermitRigs.length; i++) {
      const g = hermitGroupRefs.current[i]
      if (!g) continue
      updateHermit(hermitRigs[i], t, dt, g, hermitShellRefs.current[i] ?? null, hermitBodyRefs.current[i] ?? null)
    }
  })

  return (
    <group name="crabs">
      {ghostRigs.map((rig, i) => (
        <group key={`ghost-${i}`} ref={(el) => { ghostGroupRefs.current[i] = el }} scale={rig.scale}>
          <mesh
            ref={(el) => { ghostBodyRefs.current[i] = el }}
            geometry={ghostGeom.body}
            material={material}
            castShadow
          />
          <group ref={(el) => { ghostClawLRefs.current[i] = el }} position={GHOST_SHOULDER_L}>
            <mesh geometry={ghostGeom.clawL} material={material} />
          </group>
          <group ref={(el) => { ghostClawRRefs.current[i] = el }} position={GHOST_SHOULDER_R}>
            <mesh geometry={ghostGeom.clawR} material={material} />
          </group>
          <group ref={(el) => { ghostLegLRefs.current[i] = el }} position={[0, GHOST_LEG_PIVOT_Y, 0]}>
            <mesh geometry={ghostGeom.legL} material={material} />
          </group>
          <group ref={(el) => { ghostLegRRefs.current[i] = el }} position={[0, GHOST_LEG_PIVOT_Y, 0]}>
            <mesh geometry={ghostGeom.legR} material={material} />
          </group>
        </group>
      ))}

      {redRigs.map((rig, i) => (
        <group key={`red-${i}`} ref={(el) => { redGroupRefs.current[i] = el }} scale={rig.scale}>
          <mesh
            ref={(el) => { redBodyRefs.current[i] = el }}
            geometry={redGeom.body}
            material={material}
            castShadow
          />
          <group ref={(el) => { redClawLRefs.current[i] = el }} position={RED_SHOULDER_L}>
            <mesh geometry={redGeom.clawL} material={material} />
          </group>
          <group ref={(el) => { redClawRRefs.current[i] = el }} position={RED_SHOULDER_R}>
            <mesh geometry={redGeom.clawR} material={material} />
          </group>
          <group ref={(el) => { redLegRefs.current[i] = el }} position={[0, RED_LEG_PIVOT_Y, 0]}>
            <mesh geometry={redGeom.legs} material={material} />
          </group>
        </group>
      ))}

      {hermitRigs.map((rig, i) => (
        <group key={`hermit-${i}`} ref={(el) => { hermitGroupRefs.current[i] = el }} scale={rig.scale}>
          <mesh
            ref={(el) => { hermitShellRefs.current[i] = el }}
            geometry={hermitGeom.shell}
            material={material}
            castShadow
          />
          <group ref={(el) => { hermitBodyRefs.current[i] = el }}>
            <mesh geometry={hermitGeom.body} material={material} />
          </group>
        </group>
      ))}
    </group>
  )
}
