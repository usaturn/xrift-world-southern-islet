import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { mergeGeometries, setVertexColors } from '../world/geometry.ts'
import { FLOWER_PATCHES, SHRUB_SITES } from '../world/layout.ts'
import { clamp, createRng, fbm3, lerp, smoothstep, TAU } from '../world/noise.ts'
import { SWASH_WET_EXTRA, swashLevelAt, swashMaxAt } from '../world/swash.ts'
import { islandHeight, pointAtHeight } from '../world/terrain.ts'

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
/*  Path sampling (shorebirds)                                                 */
/* -------------------------------------------------------------------------- */

interface PathTable {
  n: number
  x: Float32Array
  y: Float32Array
  z: Float32Array
  nx: Float32Array
  ny: Float32Array
  nz: Float32Array
  ux: Float32Array
  uz: Float32Array
  slope: Float32Array
  tx: Float32Array
  tz: Float32Array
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
  ux: 0,
  uz: -1,
  slope: 0,
  tx: 1,
  tz: 0,
}

function buildPolarPath(
  thetaMin: number,
  thetaMax: number,
  heightAt: (theta: number) => number,
  n: number,
): PathTable {
  const t: PathTable = {
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    nx: new Float32Array(n),
    ny: new Float32Array(n),
    nz: new Float32Array(n),
    ux: new Float32Array(n),
    uz: new Float32Array(n),
    slope: new Float32Array(n),
    tx: new Float32Array(n),
    tz: new Float32Array(n),
    cum: new Float32Array(n),
    length: 0,
  }
  for (let i = 0; i < n; i++) {
    const theta = lerp(thetaMin, thetaMax, i / (n - 1))
    const p = pointAtHeight(theta, heightAt(theta))
    const [nx, ny, nz] = p.normal
    t.x[i] = p.x
    t.y[i] = p.y
    t.z[i] = p.z
    t.nx[i] = nx
    t.ny[i] = ny
    t.nz[i] = nz
    const horiz = Math.hypot(nx, nz)
    let dx: number
    let dz: number
    if (horiz > 1e-5) {
      dx = nx / horiz
      dz = nz / horiz
    } else {
      const r = Math.hypot(p.x, p.z) || 1
      dx = p.x / r
      dz = p.z / r
    }
    t.ux[i] = -dx
    t.uz[i] = -dz
    t.slope[i] = horiz / Math.max(0.05, ny)
  }
  t.cum[0] = 0
  for (let i = 1; i < n; i++) {
    t.cum[i] = t.cum[i - 1] + Math.hypot(t.x[i] - t.x[i - 1], t.z[i] - t.z[i - 1])
  }
  t.length = t.cum[n - 1]
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1)
    const i1 = Math.min(n - 1, i + 1)
    const dx = t.x[i1] - t.x[i0]
    const dz = t.z[i1] - t.z[i0]
    const len = Math.hypot(dx, dz) || 1
    t.tx[i] = dx / len
    t.tz[i] = dz / len
  }
  return t
}

function samplePath(t: PathTable, s: number, out: PathSample): void {
  const total = t.length
  const d = clamp(s, 0, total - 1e-7)
  let lo = 0
  let hi = t.n - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (t.cum[mid] <= d) lo = mid
    else hi = mid
  }
  const i0 = lo
  const i1 = lo + 1 < t.n ? lo + 1 : t.n - 1
  const segStart = t.cum[i0]
  const segEnd = t.cum[i1]
  const f = clamp((d - segStart) / Math.max(1e-6, segEnd - segStart), 0, 1)
  const g = 1 - f
  out.x = t.x[i0] * g + t.x[i1] * f
  out.y = t.y[i0] * g + t.y[i1] * f
  out.z = t.z[i0] * g + t.z[i1] * f
  out.nx = t.nx[i0] * g + t.nx[i1] * f
  out.ny = t.ny[i0] * g + t.ny[i1] * f
  out.nz = t.nz[i0] * g + t.nz[i1] * f
  out.ux = t.ux[i0] * g + t.ux[i1] * f
  out.uz = t.uz[i0] * g + t.uz[i1] * f
  out.slope = t.slope[i0] * g + t.slope[i1] * f
  out.tx = t.tx[i0] * g + t.tx[i1] * f
  out.tz = t.tz[i0] * g + t.tz[i1] * f
}

/* -------------------------------------------------------------------------- */
/*  Runtime scratch                                                            */
/* -------------------------------------------------------------------------- */

const _fUp = new THREE.Vector3()
const _fFwd = new THREE.Vector3()
const _fRight = new THREE.Vector3()
const _fBasis = new THREE.Matrix4()
const _fQuat = new THREE.Quaternion()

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

function angleDelta(from: number, to: number): number {
  let d = to - from
  d -= TAU * Math.round(d / TAU)
  return d
}

/* -------------------------------------------------------------------------- */
/*  Geometry builders: gull                                                    */
/* -------------------------------------------------------------------------- */

const GULL_SHOULDER_L: [number, number, number] = [-0.04, 0.03, 0.045]
const GULL_SHOULDER_R: [number, number, number] = [0.04, 0.03, 0.045]

function buildGullBody(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()

  const torso = new THREE.SphereGeometry(1, 12, 8)
  transformGeometry(torso, 0, 0, 0, 0, 0, 0, 0.056, 0.052, 0.165)
  paintGeometry(torso, (p, c) => {
    const n = fbm3(p.x * 38 + 1.3, p.y * 38, p.z * 38 - 2.1, 2, 5)
    tmpA.set('#EFEFEC')
    tmpB.set('#FBF9F4')
    c.copy(tmpA).lerp(tmpB, clamp(0.5 - p.y * 9 + (n - 0.5) * 0.5, 0, 1))
  })
  parts.push(torso)

  const breast = new THREE.SphereGeometry(1, 9, 6)
  transformGeometry(breast, 0, 0.01, 0.12, 0, 0, 0, 0.046, 0.046, 0.075)
  parts.push(paintGeometry(breast, (_p, c) => { c.set('#F8F7F3') }))

  parts.push(coloredLimb(0, 0.015, 0.15, 0, 0.05, 0.195, 0.04, 0.03, 8, false, '#F2F1ED', '#F8F7F3'))

  const head = new THREE.SphereGeometry(1, 9, 6)
  transformGeometry(head, 0, 0.052, 0.19, 0, 0, 0, 0.04, 0.038, 0.043)
  parts.push(paintGeometry(head, (_p, c) => { c.set('#F9F8F5') }))

  // Yellow bill with a darker tip.
  parts.push(coloredLimb(0, 0.047, 0.222, 0, 0.033, 0.288, 0.012, 0.002, 6, true, '#EDB83C', '#D4972A'))

  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.0055, 5, 4)
    transformGeometry(eye, s * 0.031, 0.06, 0.213)
    parts.push(paintGeometry(eye, (_p, c) => { c.set('#101010') }))
    // Legs tucked back under the tail during flight.
    parts.push(coloredLimb(s * 0.022, -0.036, -0.05, s * 0.027, -0.046, -0.15, 0.0065, 0.0035, 4, true, '#DB902C', '#B97A20'))
  }

  // Folded fan tail: flattened four-sided cone pointing backwards.
  const tail = new THREE.ConeGeometry(0.075, 0.175, 4)
  transformGeometry(tail, 0, 0.006, -0.24, Math.PI / 2, 0, 0, 1, 1, 0.14)
  paintGeometry(tail, (p, c) => {
    c.set('#F6F5F1').lerp(tmpA.set('#D5DBDE'), 1 - smoothstep(-0.34, -0.19, p.z))
  })
  parts.push(tail)

  const merged = mergeGeometries(parts)
  merged.computeBoundingSphere()
  return merged
}

interface WingStation {
  x: number
  yl: number
  yt: number
  lead: number
  trail: number
  /** 0 grey, 1 black tip, 2 black tip with white trailing patch. */
  edge: number
}

const GULL_STATIONS: WingStation[] = [
  { x: 0.0, yl: 0.0, yt: 0.0, lead: 0.115, trail: -0.125, edge: 0 },
  { x: 0.13, yl: 0.014, yt: 0.01, lead: 0.118, trail: -0.132, edge: 0 },
  { x: 0.29, yl: 0.022, yt: 0.016, lead: 0.096, trail: -0.138, edge: 0 },
  { x: 0.42, yl: 0.018, yt: 0.012, lead: 0.062, trail: -0.13, edge: 0 },
  { x: 0.445, yl: 0.016, yt: 0.01, lead: 0.054, trail: -0.127, edge: 0 },
  { x: 0.46, yl: 0.015, yt: 0.009, lead: 0.05, trail: -0.125, edge: 1 },
  { x: 0.52, yl: 0.009, yt: 0.004, lead: 0.028, trail: -0.104, edge: 2 },
  { x: 0.565, yl: 0.003, yt: -0.002, lead: -0.01, trail: -0.076, edge: 2 },
]

function upperWingColors(edge: number): [string, string] {
  if (edge === 0) return ['#B6BDC3', '#9DA6AE']
  if (edge === 1) return ['#2D3137', '#2D3137']
  return ['#2D3137', '#ECEEEB']
}

function lowerWingColors(edge: number): [string, string] {
  if (edge === 0) return ['#ECEEEC', '#D5DBDD']
  if (edge === 1) return ['#2D3137', '#2D3137']
  return ['#2D3137', '#E9ECEA']
}

function buildGullWingGeometry(side: 1 | -1): THREE.BufferGeometry {
  const pos: number[] = []
  const col: number[] = []
  const c = new THREE.Color()
  const vert = (x: number, y: number, z: number, hex: string): void => {
    pos.push(side * x, y, z)
    c.set(hex)
    col.push(c.r, c.g, c.b)
  }
  const tri = (
    ax: number,
    ay: number,
    az: number,
    ah: string,
    bx: number,
    by: number,
    bz: number,
    bh: string,
    cx: number,
    cy: number,
    cz: number,
    ch: string,
  ): void => {
    // Mirroring x flips winding, so swap the last two vertices for the left wing.
    if (side > 0) {
      vert(ax, ay, az, ah)
      vert(bx, by, bz, bh)
      vert(cx, cy, cz, ch)
    } else {
      vert(ax, ay, az, ah)
      vert(cx, cy, cz, ch)
      vert(bx, by, bz, bh)
    }
  }

  for (let i = 0; i < GULL_STATIONS.length - 1; i++) {
    const a = GULL_STATIONS[i]
    const b = GULL_STATIONS[i + 1]
    for (const top of [true, false]) {
      const off = top ? 0.006 : -0.006
      const [al, at] = top ? upperWingColors(a.edge) : lowerWingColors(a.edge)
      const [bl, bt] = top ? upperWingColors(b.edge) : lowerWingColors(b.edge)
      const aly = a.yl + off
      const aty = a.yt + off
      const bly = b.yl + off
      const bty = b.yt + off
      if (top) {
        tri(a.x, aly, a.lead, al, b.x, bly, b.lead, bl, a.x, aty, a.trail, at)
        tri(b.x, bly, b.lead, bl, b.x, bty, b.trail, bt, a.x, aty, a.trail, at)
      } else {
        tri(a.x, aly, a.lead, al, a.x, aty, a.trail, at, b.x, bly, b.lead, bl)
        tri(b.x, bly, b.lead, bl, a.x, aty, a.trail, at, b.x, bty, b.trail, bt)
      }
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geom.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  geom.computeVertexNormals()
  geom.computeBoundingSphere()
  return geom
}

/* -------------------------------------------------------------------------- */
/*  Geometry builders: butterfly                                               */
/* -------------------------------------------------------------------------- */

type ButterflyPalette = 'yellow' | 'orange' | 'blue'

interface PaletteColors {
  base: string
  mid: string
  edge: string
  spot: string
  body: string
}

const BUTTERFLY_PALETTES: Record<ButterflyPalette, PaletteColors> = {
  yellow: { base: '#E8D77A', mid: '#D8B64C', edge: '#B68B34', spot: '#F4EABC', body: '#3A2E1E' },
  orange: { base: '#D77A33', mid: '#C9641F', edge: '#241C18', spot: '#F0E2C2', body: '#2A211B' },
  blue: { base: '#6F8FD0', mid: '#5474BC', edge: '#32477F', spot: '#DCE6F5', body: '#23201C' },
}

type WingVertex = [number, number, number, string]

function buildButterflyGeometry(side: 1 | -1, includeBody: boolean, pal: PaletteColors): THREE.BufferGeometry {
  const pos: number[] = []
  const col: number[] = []
  const c = new THREE.Color()
  const vert = (x: number, y: number, z: number, hex: string): void => {
    pos.push(side * x, y, z)
    c.set(hex)
    col.push(c.r, c.g, c.b)
  }
  const rawVert = (x: number, y: number, z: number, hex: string): void => {
    pos.push(x, y, z)
    c.set(hex)
    col.push(c.r, c.g, c.b)
  }
  const tri = (a: WingVertex, b: WingVertex, d: WingVertex): void => {
    if (side > 0) {
      vert(a[0], a[1], a[2], a[3])
      vert(b[0], b[1], b[2], b[3])
      vert(d[0], d[1], d[2], d[3])
    } else {
      vert(a[0], a[1], a[2], a[3])
      vert(d[0], d[1], d[2], d[3])
      vert(b[0], b[1], b[2], b[3])
    }
  }

  // Forewing: swept forward and outward, darker along the leading tip.
  const fRootF: WingVertex = [0.004, 0.001, 0.015, pal.base]
  const fLead: WingVertex = [0.036, 0.005, 0.034, pal.edge]
  const fTip: WingVertex = [0.047, 0.004, 0.012, pal.edge]
  const fTrail: WingVertex = [0.026, 0.002, -0.004, pal.mid]
  const fRootB: WingVertex = [0.004, 0.001, 0.002, pal.base]
  tri(fRootF, fLead, fTip)
  tri(fRootF, fTip, fTrail)
  tri(fRootF, fTrail, fRootB)
  // Spot accent near the wing tip.
  tri(
    [0.04, 0.006, 0.027, pal.spot],
    [0.045, 0.0055, 0.017, pal.edge],
    [0.033, 0.005, 0.026, pal.edge],
  )

  // Hindwing: rounded lobe behind the forewing.
  const hRootF: WingVertex = [0.004, 0.0, -0.004, pal.base]
  const hOutF: WingVertex = [0.03, 0.003, -0.004, pal.mid]
  const hOutR: WingVertex = [0.034, 0.002, -0.022, pal.edge]
  const hInR: WingVertex = [0.018, 0.0, -0.031, pal.edge]
  const hRootR: WingVertex = [0.004, 0.0, -0.016, pal.base]
  tri(hRootF, hOutF, hOutR)
  tri(hRootF, hOutR, hInR)
  tri(hRootF, hInR, hRootR)

  if (includeBody) {
    // Thin body along the hinge axis (Z). Rotating with the left wing rolls it
    // about its own axis, so it remains visually steady while flapping.
    const bx = 0.0022
    const bz0 = -0.014
    const bz1 = 0.019
    // Horizontal strip.
    rawVert(-bx, 0, bz0, pal.body)
    rawVert(bx, 0, bz0, pal.body)
    rawVert(bx, 0, bz1, pal.body)
    rawVert(-bx, 0, bz0, pal.body)
    rawVert(bx, 0, bz1, pal.body)
    rawVert(-bx, 0, bz1, pal.body)
    // Vertical strip.
    rawVert(0, -bx, bz0, pal.body)
    rawVert(0, bx, bz0, pal.body)
    rawVert(0, bx, bz1, pal.body)
    rawVert(0, -bx, bz0, pal.body)
    rawVert(0, bx, bz1, pal.body)
    rawVert(0, -bx, bz1, pal.body)
    // Thorax bulge.
    rawVert(-0.0034, 0.001, 0.002, pal.body)
    rawVert(0.0034, 0.001, 0.002, pal.body)
    rawVert(0, 0.001, 0.012, pal.body)
    rawVert(0, -0.002, 0.002, pal.body)
    rawVert(0, 0.004, 0.002, pal.body)
    rawVert(0, 0.001, 0.012, pal.body)
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geom.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  geom.computeVertexNormals()
  geom.computeBoundingSphere()
  return geom
}

/* -------------------------------------------------------------------------- */
/*  Geometry builders: shorebird                                               */
/* -------------------------------------------------------------------------- */

function buildShorebirdBody(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const tmpA = new THREE.Color()
  const tmpB = new THREE.Color()

  const paintPlumage = (p: THREE.Vector3, c: THREE.Color): void => {
    const belly = 1 - smoothstep(0.07, 0.094, p.y)
    const n = fbm3(p.x * 150 + 2.3, p.y * 150, p.z * 150 - 1.7, 2, 61)
    tmpA.set('#8A7A66')
    tmpB.set('#6C5F50')
    c.copy(tmpA).lerp(tmpB, clamp((n - 0.5) * 1.1, 0, 0.5))
    // Pale buff wash on the belly and lower flanks.
    c.lerp(tmpA.set('#F0EBE0'), belly * 0.94)
  }

  const torso = new THREE.SphereGeometry(1, 10, 7)
  transformGeometry(torso, 0, 0.084, 0, 0, 0, 0, 0.03, 0.028, 0.052)
  parts.push(paintGeometry(torso, paintPlumage))

  const neck = new THREE.SphereGeometry(1, 8, 6)
  transformGeometry(neck, 0, 0.106, 0.036, -0.25, 0, 0, 0.021, 0.024, 0.025)
  parts.push(paintGeometry(neck, paintPlumage))

  const head = new THREE.SphereGeometry(1, 9, 6)
  transformGeometry(head, 0, 0.122, 0.042, 0, 0, 0, 0.021, 0.02, 0.023)
  parts.push(paintGeometry(head, paintPlumage))

  // Slender dark bill.
  parts.push(coloredLimb(0, 0.121, 0.058, 0, 0.109, 0.106, 0.0048, 0.0012, 5, true, '#2C2621', '#1E1A16'))

  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.0036, 5, 4)
    transformGeometry(eye, s * 0.0155, 0.13, 0.055)
    parts.push(paintGeometry(eye, (_p, c) => { c.set('#121110') }))
    // Folded wing panel with darker mottling.
    const wing = new THREE.SphereGeometry(1, 6, 5)
    transformGeometry(wing, s * 0.024, 0.096, -0.006, 0, 0, s * -0.12, 0.009, 0.021, 0.045)
    parts.push(
      paintGeometry(wing, (p, c) => {
        const n = fbm3(p.x * 170 + 4.1, p.y * 170, p.z * 170, 2, 67)
        c.set('#7B6C59').lerp(tmpB.set('#5E5346'), clamp(0.35 + (n - 0.5) * 1.2, 0, 0.8))
        if (n > 0.68) c.lerp(tmpA.set('#D9CFBC'), 0.4)
      }),
    )
  }

  // Short pointed tail.
  const tail = new THREE.ConeGeometry(0.026, 0.065, 4)
  transformGeometry(tail, 0, 0.084, -0.072, -Math.PI / 2, 0, 0, 1, 1, 0.3)
  paintGeometry(tail, (p, c) => {
    const n = fbm3(p.x * 180, p.y * 180, p.z * 180, 2, 71)
    c.set('#8A7A66').lerp(tmpB.set('#CFC6B4'), clamp(0.15 + (n - 0.5) * 0.8 + (p.x > 0.01 ? 0.2 : 0), 0, 0.6))
  })
  parts.push(tail)

  const merged = mergeGeometries(parts)
  merged.computeBoundingSphere()
  return merged
}

function buildShorebirdLegs(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  for (const s of [-1, 1]) {
    parts.push(coloredLimb(s * 0.015, 0.0, 0.002, s * 0.017, -0.07, 0.0, 0.0028, 0.0022, 4, true, '#3A332C', '#2B2621'))
    parts.push(coloredLimb(s * 0.017, -0.07, 0.0, s * 0.017, -0.07, 0.016, 0.0022, 0.0014, 4, true, '#2B2621', '#221E1A'))
    parts.push(coloredLimb(s * 0.017, -0.07, 0.0, s * 0.017, -0.07, -0.007, 0.0022, 0.0012, 4, true, '#2B2621', '#221E1A'))
  }
  const merged = mergeGeometries(parts)
  merged.computeBoundingSphere()
  return merged
}

/* -------------------------------------------------------------------------- */
/*  Rig definitions                                                            */
/* -------------------------------------------------------------------------- */

interface GullRig {
  cx: number
  cz: number
  alt: number
  rx: number
  rz: number
  dir: 1 | -1
  omega: number
  phase: number
  bobPhase: number
  bankPhase: number
  flapPeriod: number
  flapLen: number
  flapHz: number
  flapOffset: number
  seed: number
  scale: number
}

interface ButterflySpot {
  x: number
  y: number
  z: number
}

interface ButterflyRig {
  index: number
  ax: number
  az: number
  rx: number
  rz: number
  spots: ButterflySpot[]
  cycle: number
  phase: number
  flapFreq: number
  p1: number
  p2: number
  p3: number
  p4: number
  p5: number
  p6: number
  h1: number
  h2: number
  h3: number
  hBase: number
  hAmp: number
  scale: number
  wingPhase: number
  yaw: number
  pitch: number
  roll: number
  prevX: number
  prevY: number
  prevZ: number
  started: boolean
}

interface BirdSeg {
  duration: number
  speed: number
  /** 0 run, 2 probe pause, 3 alert pause. */
  kind: number
}

interface ShoreRig {
  path: PathTable
  scale: number
  phase: number
  segments: BirdSeg[]
  cycle: number
  phaseTime: number
  fleeTarget: number
  s: number
  patrolT: number
  mode: number
  modeT: number
  flee: number
  legPhase: number
  curKind: number
  yaw: number
}

const GULL_DEFS: { cx: number; cz: number; alt: number; rx: number; rz: number; dir: 1 | -1; speed: number }[] = [
  { cx: -6, cz: 27, alt: 10.5, rx: 13, rz: 11, dir: -1, speed: 8.5 },
  { cx: 7, cz: 1, alt: 16.5, rx: 26, rz: 21, dir: -1, speed: 10 },
  { cx: -11, cz: -3, alt: 20.5, rx: 28, rz: 24, dir: 1, speed: 10.5 },
]

function createGullRigs(): GullRig[] {
  const rng = createRng(0x3008)
  return GULL_DEFS.map((d) => {
    const flapPeriod = 3.4 + rng() * 2.0
    return {
      cx: d.cx,
      cz: d.cz,
      alt: d.alt,
      rx: d.rx,
      rz: d.rz,
      dir: d.dir,
      omega: d.speed / ((d.rx + d.rz) * 0.5),
      phase: rng(),
      bobPhase: rng() * TAU,
      bankPhase: rng() * TAU,
      flapPeriod,
      flapLen: 0.85 + rng() * 0.45,
      flapHz: 2.5 + rng() * 0.5,
      flapOffset: rng() * flapPeriod,
      seed: 0.1 + rng() * 0.9,
      scale: 0.92 + rng() * 0.08,
    }
  })
}

const BUTTERFLY_PALETTE_ORDER: ButterflyPalette[] = ['yellow', 'yellow', 'orange', 'orange', 'blue']

function createButterflyRigs(): ButterflyRig[] {
  const rng = createRng(0x3009)
  const hibiscus = SHRUB_SITES.find((s) => s.hibiscus) ?? SHRUB_SITES[0]
  const anchors: { x: number; z: number; radius: number; shrub: boolean }[] = [
    { x: FLOWER_PATCHES[0].x, z: FLOWER_PATCHES[0].z, radius: FLOWER_PATCHES[0].radius, shrub: false },
    { x: FLOWER_PATCHES[1].x, z: FLOWER_PATCHES[1].z, radius: FLOWER_PATCHES[1].radius, shrub: false },
    { x: FLOWER_PATCHES[2].x, z: FLOWER_PATCHES[2].z, radius: FLOWER_PATCHES[2].radius, shrub: false },
    { x: FLOWER_PATCHES[3].x, z: FLOWER_PATCHES[3].z, radius: FLOWER_PATCHES[3].radius, shrub: false },
    { x: hibiscus.x, z: hibiscus.z, radius: 1.15, shrub: true },
  ]
  return anchors.map((anchor, index) => {
    const spots: ButterflySpot[] = []
    for (let k = 0; k < 5; k++) {
      const a = rng() * TAU
      const r = anchor.radius * (0.15 + 0.58 * rng())
      const sx = anchor.x + Math.cos(a) * r
      const sz = anchor.z + Math.sin(a) * r
      const perchH = anchor.shrub ? 0.95 + rng() * 0.8 : 0.45 + rng() * 0.4
      spots.push({ x: sx, y: islandHeight(sx, sz) + perchH, z: sz })
    }
    const rx = anchor.radius * (0.58 + 0.18 * rng())
    const rz = anchor.radius * (0.55 + 0.2 * rng())
    return {
      index,
      ax: anchor.x,
      az: anchor.z,
      rx,
      rz,
      spots,
      cycle: 17 + rng() * 9,
      phase: rng(),
      flapFreq: 7 + rng() * 2.8,
      p1: rng() * TAU,
      p2: rng() * TAU,
      p3: rng() * TAU,
      p4: rng() * TAU,
      p5: rng() * TAU,
      p6: rng() * TAU,
      h1: rng() * TAU,
      h2: rng() * TAU,
      h3: rng() * TAU,
      hBase: anchor.shrub ? 1.35 : 0.85,
      hAmp: 0.32,
      scale: 0.8 + rng() * 0.22,
      wingPhase: rng() * TAU,
      yaw: rng() * TAU,
      pitch: 0,
      roll: 0,
      prevX: anchor.x,
      prevY: 0,
      prevZ: anchor.z,
      started: false,
    }
  })
}

function createShoreRigs(): ShoreRig[] {
  const defs = [
    { thetaMin: 1.25, thetaMax: 1.5, hBase: 0.15, hAmp: 0.022, hPhase: 0.4, seed: 0x4500, scale: 0.82 },
    { thetaMin: 1.42, thetaMax: 1.66, hBase: 0.16, hAmp: 0.02, hPhase: 2.2, seed: 0x4550, scale: 0.88 },
  ]
  return defs.map((d) => {
    const rng = createRng(d.seed)
    const path = buildPolarPath(
      d.thetaMin,
      d.thetaMax,
      (theta) => d.hBase + d.hAmp * Math.sin(theta * 17 + d.hPhase) + 0.009 * Math.sin(theta * 41 + d.hPhase * 2),
      56,
    )
    const segments: BirdSeg[] = []
    let cycle = 0
    for (let k = 0; k < 4; k++) {
      const runDur = 0.8 + rng() * 1.4
      segments.push({ duration: runDur, speed: 0.6 + rng() * 0.4, kind: 0 })
      cycle += runDur
      const pauseDur = 0.5 + rng() * 1.5
      segments.push({ duration: pauseDur, speed: 0, kind: k % 2 === 0 ? 2 : 3 })
      cycle += pauseDur
    }
    return {
      path,
      scale: d.scale,
      phase: rng(),
      segments,
      cycle,
      phaseTime: rng() * cycle,
      fleeTarget: 0.42 + rng() * 0.1,
      s: rng() * path.length,
      patrolT: 0,
      mode: 0,
      modeT: 0,
      flee: 0,
      legPhase: rng() * TAU,
      curKind: 2,
      yaw: 0,
    }
  })
}

/* -------------------------------------------------------------------------- */
/*  Per-frame updates                                                          */
/* -------------------------------------------------------------------------- */

function updateGull(
  rig: GullRig,
  t: number,
  group: THREE.Group,
  wingL: THREE.Group | null,
  wingR: THREE.Group | null,
): void {
  const a = rig.dir * rig.omega * t + rig.phase * TAU
  const x = rig.cx + rig.rx * Math.cos(a)
  const z = rig.cz + rig.rz * Math.sin(a)
  const y = rig.alt + 0.32 * Math.sin(a * 2 + rig.bobPhase) + 0.14 * Math.sin(t * 0.37 + rig.bobPhase * 1.7)
  const vx = -rig.rx * Math.sin(a) * rig.dir * rig.omega
  const vz = rig.rz * Math.cos(a) * rig.dir * rig.omega
  const yaw = Math.atan2(vx, vz)
  const bank = rig.dir * (0.25 + 0.1 * Math.sin(a + rig.bankPhase))
  const pitch = -0.07 * Math.cos(a * 2 + rig.bobPhase) + 0.02 * Math.sin(t * 0.5 + rig.seed * 7)
  group.position.set(x, y, z)
  group.rotation.set(pitch, yaw, bank, 'YXZ')

  let ft = (t + rig.flapOffset) % rig.flapPeriod
  if (ft < 0) ft += rig.flapPeriod
  let env = 0
  if (ft < rig.flapLen) {
    env = smoothstep(0, 0.22, ft) * (1 - smoothstep(rig.flapLen - 0.22, rig.flapLen, ft))
  }
  const flapPhase = TAU * rig.flapHz * ft
  const flap = env * 0.62 * Math.sin(flapPhase)
  const dihedral = 0.1 + 0.025 * Math.sin(t * 0.9 + rig.seed * 11) + flap
  const sweep = 0.06 + 0.1 * env * Math.sin(flapPhase - 0.9)
  if (wingR) wingR.rotation.set(0, sweep, dihedral)
  if (wingL) wingL.rotation.set(0, -sweep, -dihedral)
}

function updateButterfly(
  rig: ButterflyRig,
  t: number,
  dt: number,
  group: THREE.Group,
  wingL: THREE.Mesh | null,
  wingR: THREE.Mesh | null,
): void {
  const cycTime = t + rig.phase * rig.cycle
  const cycleIndex = Math.floor(cycTime / rig.cycle)
  const tau = cycTime - cycleIndex * rig.cycle
  const flyEnd = rig.cycle * 0.7
  let p = 0
  if (tau > flyEnd) {
    const inT = tau - flyEnd
    const outT = rig.cycle - tau
    p = smoothstep(0, 1.6, inT) * smoothstep(0, 1.3, outT)
  }
  const spotCount = rig.spots.length
  const spot = rig.spots[(((cycleIndex * 3 + rig.index * 2) % spotCount) + spotCount) % spotCount]

  // Irregular Lissajous wander around the flower patch or shrub.
  const wx =
    rig.ax +
    rig.rx *
      (0.62 * Math.sin(t * 0.25 + rig.p1) + 0.32 * Math.sin(t * 0.5 + rig.p2) + 0.16 * Math.sin(t * 0.82 + rig.p3))
  const wz =
    rig.az +
    rig.rz *
      (0.62 * Math.cos(t * 0.28 + rig.p4) + 0.32 * Math.sin(t * 0.47 + rig.p5) + 0.16 * Math.sin(t * 0.78 + rig.p6))
  const groundW = islandHeight(wx, wz)
  const hOff = rig.hBase + rig.hAmp * (0.55 * Math.sin(t * 0.4 + rig.h1) + 0.35 * Math.sin(t * 0.77 + rig.h2) + 0.15 * Math.sin(t * 1.2 + rig.h3))
  const wy = groundW + clamp(hOff, 0.42, rig.hBase > 1 ? 1.85 : 1.5)
  const x = lerp(wx, spot.x, p)
  const y = lerp(wy, spot.y, p)
  const z = lerp(wz, spot.z, p)

  if (!rig.started) {
    rig.prevX = x
    rig.prevY = y
    rig.prevZ = z
    rig.started = true
  }
  const invDt = dt > 1e-4 ? 1 / dt : 0
  const vx = (x - rig.prevX) * invDt
  const vy = (y - rig.prevY) * invDt
  const vz = (z - rig.prevZ) * invDt
  const hSpeed = Math.hypot(vx, vz)
  let targetYaw = rig.yaw
  if (p > 0.8) targetYaw = Math.atan2(rig.ax - x, rig.az - z)
  else if (hSpeed > 0.08) targetYaw = Math.atan2(vx, vz)
  const dyaw = angleDelta(rig.yaw, targetYaw)
  rig.yaw = (rig.yaw + dyaw * Math.min(1, dt * 5) + TAU) % TAU
  const targetPitch = p > 0.8 ? -0.35 : -clamp(vy * 0.35, -0.35, 0.35)
  rig.pitch += (targetPitch - rig.pitch) * Math.min(1, dt * 6)
  const targetRoll = p > 0.8 ? 0 : clamp(-dyaw * 0.5, -0.35, 0.35)
  rig.roll += (targetRoll - rig.roll) * Math.min(1, dt * 5)
  group.position.set(x, y, z)
  group.rotation.set(rig.pitch, rig.yaw, rig.roll, 'YXZ')
  rig.prevX = x
  rig.prevY = y
  rig.prevZ = z

  // Fast flutter in flight, slow opening/closing while perched.
  const freq = lerp(rig.flapFreq, 0.85, p)
  rig.wingPhase += dt * TAU * freq * (0.92 + 0.16 * Math.sin(rig.wingPhase * 0.13 + rig.phase * 9))
  const center = lerp(0.56, 0.58, p)
  const amp = lerp(0.45, 0.42, p)
  const ang = center + amp * Math.sin(rig.wingPhase)
  if (wingL) wingL.rotation.z = -ang
  if (wingR) wingR.rotation.z = ang
}

function updateShore(
  rig: ShoreRig,
  t: number,
  dt: number,
  group: THREE.Group,
  body: THREE.Mesh | null,
  legs: THREE.Group | null,
): void {
  const L = rig.path.length
  let q = rig.s / L
  let tw = q - 2 * Math.floor(q / 2)
  let u = tw < 1 ? tw : 2 - tw
  samplePath(rig.path, u * L, _sample)
  const baseGround = _sample.y
  const curX = _sample.x + _sample.ux * rig.flee
  const curZ = _sample.z + _sample.uz * rig.flee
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
    const slow = smoothstep(0, 0.12, Math.min(u, 1 - u))
    speed = segSpeed * slow
    rig.s += speed * dt
    if (swash > curGround - 0.035) {
      // Run far enough uphill that the highest run-up of the current set stays below the feet.
      const peak = Math.max(swash, swashMaxAt(curX, curZ, t) - SWASH_WET_EXTRA)
      const needed = (peak + 0.04 - baseGround) / Math.max(0.05, _sample.slope)
      rig.fleeTarget = clamp(needed, 0.35, 1.6)
      rig.mode = 1
      rig.modeT = 0
      speed = 0
    }
  } else if (rig.mode === 1) {
    const rate = 1.15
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
    } else if ((rig.modeT > 0.35 && swash < curGround - 0.06) || rig.modeT > 5.5) {
      rig.mode = 3
      rig.modeT = 0
    }
  } else {
    rig.modeT += dt
    if (swash > curGround + 0.015) {
      // Water rising again before the bird reached the waterline: run back uphill.
      rig.mode = 1
      rig.modeT = 0
    } else if (rig.flee > 0) {
      // Follow the receding water edge downhill, pausing when it gets close.
      if (swash < curGround - 0.025) {
        const rate = 0.75
        rig.flee = Math.max(0, rig.flee - rate * dt)
        speed = rate
      }
    } else if (swash < baseGround - 0.055) {
      rig.mode = 0
      rig.modeT = 0
    }
  }

  q = rig.s / L
  tw = q - 2 * Math.floor(q / 2)
  u = tw < 1 ? tw : 2 - tw
  const arcDir = tw < 1 ? 1 : -1
  samplePath(rig.path, u * L, _sample)
  const px = _sample.x + _sample.ux * rig.flee
  const pz = _sample.z + _sample.uz * rig.flee
  const py = islandHeight(px, pz)

  let targetYaw = rig.yaw
  if (rig.mode === 1 || rig.mode === 2) targetYaw = Math.atan2(_sample.ux, _sample.uz)
  else if (rig.mode === 3) targetYaw = Math.atan2(-_sample.ux, -_sample.uz)
  else if (speed > 0.03) targetYaw = Math.atan2(arcDir * _sample.tx, arcDir * _sample.tz)
  rig.yaw = (rig.yaw + angleDelta(rig.yaw, targetYaw) * Math.min(1, dt * 10) + TAU) % TAU
  applyGroundTransform(group, px, py, pz, _sample.nx, _sample.ny, _sample.nz, rig.yaw)

  const gait = clamp(speed / 0.55, 0, 1)
  rig.legPhase += dt * TAU * (1.1 + speed * 9.5)
  const run = Math.sin(rig.legPhase)
  if (legs) legs.rotation.x = 0.58 * run * gait

  let idle = 0
  if (rig.mode === 0) idle = (1 - gait) * (rig.curKind === 3 ? 0.35 : 1)
  const peck = 0.5 + 0.5 * Math.sin(t * 7.2 + rig.phase * 23)
  if (body) {
    body.position.set(0, 0.0035 * Math.abs(Math.sin(rig.legPhase)) * gait - 0.004 * idle * peck, 0)
    body.rotation.x = 0.09 * gait + idle * (0.12 + 0.34 * peck)
    body.rotation.z = 0.02 * run * gait
  }
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                  */
/* -------------------------------------------------------------------------- */

interface ButterflyGeometryPair {
  left: THREE.BufferGeometry
  right: THREE.BufferGeometry
}

export const Wildlife: React.FC = () => {
  const gullBody = useMemo(() => buildGullBody(), [])
  const gullWingL = useMemo(() => buildGullWingGeometry(-1), [])
  const gullWingR = useMemo(() => buildGullWingGeometry(1), [])
  const gullMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.66,
        metalness: 0.0,
        side: THREE.DoubleSide,
        envMapIntensity: 0.75,
      }),
    [],
  )

  const butterflyGeoms = useMemo<ButterflyGeometryPair[]>(
    () =>
      BUTTERFLY_PALETTE_ORDER.map((palette) => ({
        left: buildButterflyGeometry(-1, true, BUTTERFLY_PALETTES[palette]),
        right: buildButterflyGeometry(1, false, BUTTERFLY_PALETTES[palette]),
      })),
    [],
  )
  const butterflyMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.72,
        metalness: 0.0,
        side: THREE.DoubleSide,
        envMapIntensity: 0.7,
      }),
    [],
  )

  const shoreBody = useMemo(() => buildShorebirdBody(), [])
  const shoreLegs = useMemo(() => buildShorebirdLegs(), [])
  const shoreMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.72,
        metalness: 0.0,
        envMapIntensity: 0.7,
      }),
    [],
  )

  const gullRigs = useMemo(() => createGullRigs(), [])
  const butterflyRigs = useMemo(() => createButterflyRigs(), [])
  const shoreRigs = useMemo(() => createShoreRigs(), [])

  const gullGroupRefs = useRef<(THREE.Group | null)[]>([])
  const gullWingLRefs = useRef<(THREE.Group | null)[]>([])
  const gullWingRRefs = useRef<(THREE.Group | null)[]>([])
  const butterflyGroupRefs = useRef<(THREE.Group | null)[]>([])
  const butterflyWingLRefs = useRef<(THREE.Mesh | null)[]>([])
  const butterflyWingRRefs = useRef<(THREE.Mesh | null)[]>([])
  const shoreGroupRefs = useRef<(THREE.Group | null)[]>([])
  const shoreBodyRefs = useRef<(THREE.Mesh | null)[]>([])
  const shoreLegRefs = useRef<(THREE.Group | null)[]>([])

  useEffect(
    () => () => {
      gullBody.dispose()
      gullWingL.dispose()
      gullWingR.dispose()
      gullMat.dispose()
      for (const pair of butterflyGeoms) {
        pair.left.dispose()
        pair.right.dispose()
      }
      butterflyMat.dispose()
      shoreBody.dispose()
      shoreLegs.dispose()
      shoreMat.dispose()
    },
    [gullBody, gullWingL, gullWingR, gullMat, butterflyGeoms, butterflyMat, shoreBody, shoreLegs, shoreMat],
  )

  useFrame((state, delta) => {
    const t = state.clock.elapsedTime
    const dt = Math.min(delta, 0.05)

    for (let i = 0; i < gullRigs.length; i++) {
      const g = gullGroupRefs.current[i]
      if (!g) continue
      updateGull(gullRigs[i], t, g, gullWingLRefs.current[i] ?? null, gullWingRRefs.current[i] ?? null)
    }

    for (let i = 0; i < butterflyRigs.length; i++) {
      const g = butterflyGroupRefs.current[i]
      if (!g) continue
      updateButterfly(
        butterflyRigs[i],
        t,
        dt,
        g,
        butterflyWingLRefs.current[i] ?? null,
        butterflyWingRRefs.current[i] ?? null,
      )
    }

    for (let i = 0; i < shoreRigs.length; i++) {
      const g = shoreGroupRefs.current[i]
      if (!g) continue
      updateShore(shoreRigs[i], t, dt, g, shoreBodyRefs.current[i] ?? null, shoreLegRefs.current[i] ?? null)
    }
  })

  return (
    <group name="wildlife">
      {gullRigs.map((rig, i) => (
        <group key={`gull-${i}`} ref={(el) => { gullGroupRefs.current[i] = el }} scale={rig.scale}>
          <mesh geometry={gullBody} material={gullMat} />
          <group ref={(el) => { gullWingLRefs.current[i] = el }} position={GULL_SHOULDER_L}>
            <mesh geometry={gullWingL} material={gullMat} />
          </group>
          <group ref={(el) => { gullWingRRefs.current[i] = el }} position={GULL_SHOULDER_R}>
            <mesh geometry={gullWingR} material={gullMat} />
          </group>
        </group>
      ))}

      {butterflyRigs.map((rig, i) => (
        <group key={`butterfly-${i}`} ref={(el) => { butterflyGroupRefs.current[i] = el }} scale={rig.scale}>
          <mesh
            ref={(el) => { butterflyWingLRefs.current[i] = el }}
            geometry={butterflyGeoms[i].left}
            material={butterflyMat}
          />
          <mesh
            ref={(el) => { butterflyWingRRefs.current[i] = el }}
            geometry={butterflyGeoms[i].right}
            material={butterflyMat}
          />
        </group>
      ))}

      {shoreRigs.map((rig, i) => (
        <group key={`shore-${i}`} ref={(el) => { shoreGroupRefs.current[i] = el }} scale={rig.scale}>
          <mesh ref={(el) => { shoreBodyRefs.current[i] = el }} geometry={shoreBody} material={shoreMat} />
          <group ref={(el) => { shoreLegRefs.current[i] = el }} position={[0, 0.07, 0]}>
            <mesh geometry={shoreLegs} material={shoreMat} />
          </group>
        </group>
      ))}
    </group>
  )
}
