/**
 * Procedural coconut palms for the southern islet.
 *
 * Everything here is deterministic (seeded RNG) and device independent.
 * Geometry is generated in world space so the whole grove can be drawn with
 * a single indexed trunk mesh and a single indexed frond mesh:
 *   - trunks: curved tapered tubes (createTubeGeometry) with root flares,
 *     ring bulges, exposed roots and a crown bud, bark texture + vertex colours
 *   - fronds: arched rachis tubes with folded V-section leaflets, vertex
 *     colours, wind attributes (aWind, aPhase) and dead hanging fronds
 *   - coconuts: instance transforms + colours for one global InstancedMesh
 *   - colliders: one vertical cylinder per palm around the lower trunk
 */
import * as THREE from 'three'
import { COLORS } from '../constants.ts'
import { createLatheGeometry, createTubeGeometry } from './geometry.ts'
import { PALMS, type PalmSpec } from './layout.ts'
import { TAU, clamp, createRng, fbm3, lerp, smoothstep, type Rng } from './noise.ts'
import { islandHeight } from './terrain.ts'

type RGB = [number, number, number]

function linearRGB(hex: string): RGB {
  const c = new THREE.Color(hex)
  return [c.r, c.g, c.b]
}

function mixRGB(a: RGB, b: RGB, t: number, out: RGB = [0, 0, 0]): RGB {
  out[0] = a[0] + (b[0] - a[0]) * t
  out[1] = a[1] + (b[1] - a[1]) * t
  out[2] = a[2] + (b[2] - a[2]) * t
  return out
}

function scaleRGB(c: RGB, k: number, out: RGB = [0, 0, 0]): RGB {
  out[0] = Math.min(1, c[0] * k)
  out[1] = Math.min(1, c[1] * k)
  out[2] = Math.min(1, c[2] * k)
  return out
}

function wrap01(v: number): number {
  const f = v - Math.floor(v)
  return f < 0 ? f + 1 : f
}

// ---------------------------------------------------------------------------
// Palettes (linear working-space RGB, converted from the shared sRGB palette)
// ---------------------------------------------------------------------------

const PAL = {
  leafShade: linearRGB(COLORS.frondGreenShade),
  leafMid: linearRGB(COLORS.frondGreen),
  leafSun: linearRGB(COLORS.frondGreenLight),
  leafTip: linearRGB(COLORS.frondDryLight),
  leafDry: linearRGB(COLORS.frondDry),
  leafDryDark: linearRGB('#6a512d'),
  rachisBase: linearRGB('#848a4c'),
  rachisMid: linearRGB('#56722f'),
  rachisTip: linearRGB('#6e9238'),
  coconutGreen: linearRGB('#5d7a2e'),
  coconutYellow: linearRGB('#8c8c3a'),
  coconutBrown: linearRGB('#6b4a2e'),
} as const

// ---------------------------------------------------------------------------
// Trunk model (curved spine shared by trunk mesh, crown, roots and collider)
// ---------------------------------------------------------------------------

const SPINE_SAMPLES = 64
const CONTROL_S = [0, 0.05, 0.13, 0.24, 0.38, 0.54, 0.7, 0.85, 0.95, 1] as const

interface TrunkModel {
  spec: PalmSpec
  leanX: number
  leanZ: number
  sx: Float32Array
  sy: Float32Array
  sz: Float32Array
  stx: Float32Array
  sty: Float32Array
  stz: Float32Array
  controlPoints: THREE.Vector3[]
  rBase: number
  rTop: number
  rings: number
  ringPhase: number
  wobblePhase: number
  flareExtra: number
  uvRepeatV: number
  topRadius: number
  topX: number
  topY: number
  topZ: number
}

function buildTrunkModel(spec: PalmSpec, rng: Rng): TrunkModel {
  const leanX = Math.cos(spec.leanAzimuth)
  const leanZ = Math.sin(spec.leanAzimuth)
  const perpX = -leanZ
  const perpZ = leanX

  const tiltPhase = rng() * TAU
  const perpPhase = rng() * TAU
  const perpAmp = spec.height * (0.020 + rng() * 0.016) * (spec.young ? 0.8 : 1)
  const swayPhase = rng() * TAU
  const swayAmp = spec.height * (0.008 + rng() * 0.008)

  const rBase = spec.young ? 0.100 + rng() * 0.014 : 0.168 + rng() * 0.030
  const rTop = spec.young ? 0.050 + rng() * 0.008 : 0.068 + rng() * 0.012
  const rings = Math.max(5, Math.round(spec.height * 0.82))
  const ringPhase = rng() * TAU
  const wobblePhase = rng() * TAU
  const flareExtra = spec.young ? 0.040 + rng() * 0.014 : 0.105 + rng() * 0.035
  const uvRepeatV = spec.height * 0.55

  const count = SPINE_SAMPLES + 1
  const sx = new Float32Array(count)
  const sy = new Float32Array(count)
  const sz = new Float32Array(count)
  const stx = new Float32Array(count)
  const sty = new Float32Array(count)
  const stz = new Float32Array(count)

  const arcLen = spec.height + 0.22
  const startY = -0.22
  const step = arcLen / SPINE_SAMPLES
  let px = 0
  let py = startY
  let pz = 0

  for (let j = 0; j <= SPINE_SAMPLES; j++) {
    const s = j / SPINE_SAMPLES
    if (j > 0) {
      const sMid = (j - 0.5) / SPINE_SAMPLES
      const bend = 0.3 + 0.7 * Math.pow(sMid, 1.12)
      const tilt = spec.lean * bend * (1 + 0.10 * Math.sin(sMid * Math.PI * 1.6 + tiltPhase))
      const h = Math.sin(tilt) * step
      px += h * leanX
      pz += h * leanZ
      py += Math.cos(tilt) * step
    }
    const perpOff = perpAmp * Math.sin(s * Math.PI * 1.3 + perpPhase) * Math.pow(s, 0.9)
    const swayOff = swayAmp * Math.sin(s * Math.PI * 2.2 + swayPhase) * Math.pow(s, 1.4)
    sx[j] = px + perpX * perpOff + leanX * swayOff
    sz[j] = pz + perpZ * perpOff + leanZ * swayOff
    sy[j] = py
  }

  for (let j = 0; j <= SPINE_SAMPLES; j++) {
    const lo = Math.max(0, j - 1)
    const hi = Math.min(SPINE_SAMPLES, j + 1)
    let tx = sx[hi] - sx[lo]
    let ty = sy[hi] - sy[lo]
    let tz = sz[hi] - sz[lo]
    const len = Math.hypot(tx, ty, tz) || 1
    tx /= len
    ty /= len
    tz /= len
    stx[j] = tx
    sty[j] = ty
    stz[j] = tz
  }

  const controlPoints = CONTROL_S.map((s) => {
    const f = s * SPINE_SAMPLES
    const i0 = Math.min(SPINE_SAMPLES - 1, Math.floor(f))
    const frac = f - i0
    return new THREE.Vector3(
      lerp(sx[i0], sx[i0 + 1], frac),
      lerp(sy[i0], sy[i0 + 1], frac),
      lerp(sz[i0], sz[i0 + 1], frac),
    )
  })

  const model: TrunkModel = {
    spec,
    leanX,
    leanZ,
    sx,
    sy,
    sz,
    stx,
    sty,
    stz,
    controlPoints,
    rBase,
    rTop,
    rings,
    ringPhase,
    wobblePhase,
    flareExtra,
    uvRepeatV,
    topRadius: 0,
    topX: sx[SPINE_SAMPLES],
    topY: sy[SPINE_SAMPLES],
    topZ: sz[SPINE_SAMPLES],
  }
  model.topRadius = trunkRadius(model, 1)
  return model
}

function trunkRadius(model: TrunkModel, t: number): number {
  const { spec, rBase, rTop, rings, ringPhase, wobblePhase, flareExtra } = model
  let r = lerp(rBase, rTop, Math.pow(t, 0.82))
  r *= 1 + 0.03 * Math.sin(t * 8.7 + wobblePhase)
  const ring = Math.pow(0.5 + 0.5 * Math.sin(t * rings * TAU + ringPhase), 2.4)
  r *= 1 + (spec.young ? 0.025 : 0.055) * ring * (1 - 0.4 * t)
  const flare = Math.pow(1 - smoothstep(0, 0.08, t), 1.5)
  r += flareExtra * flare
  const shaft = smoothstep(0.93, 0.995, t)
  r *= 1 + (spec.young ? 0.10 : 0.17) * shaft
  return r
}

const spineScratch = new THREE.Vector3()

function sampleSpine(model: TrunkModel, s: number, out: THREE.Vector3 = spineScratch): THREE.Vector3 {
  const f = clamp(s, 0, 1) * SPINE_SAMPLES
  const i0 = Math.min(SPINE_SAMPLES - 1, Math.floor(f))
  const frac = f - i0
  out.set(
    lerp(model.sx[i0], model.sx[i0 + 1], frac),
    lerp(model.sy[i0], model.sy[i0 + 1], frac),
    lerp(model.sz[i0], model.sz[i0 + 1], frac),
  )
  return out
}

/** Horizontal offset of the spine where it reaches a given local height. */
function spineAtHeight(model: TrunkModel, targetY: number): [number, number] {
  for (let j = 0; j < SPINE_SAMPLES; j++) {
    const y0 = model.sy[j]
    const y1 = model.sy[j + 1]
    if ((y0 <= targetY && y1 >= targetY) || (y1 <= targetY && y0 >= targetY)) {
      const frac = y1 === y0 ? 0 : (targetY - y0) / (y1 - y0)
      return [lerp(model.sx[j], model.sx[j + 1], frac), lerp(model.sz[j], model.sz[j + 1], frac)]
    }
  }
  return [model.topX, model.topZ]
}

// ---------------------------------------------------------------------------
// Trunk / roots / crown bud geometry
// ---------------------------------------------------------------------------

function setColorAttribute(geometry: THREE.BufferGeometry, colors: Float32Array): void {
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

function paintTrunkTube(tube: THREE.BufferGeometry, model: TrunkModel): void {
  const pos = tube.getAttribute('position')
  const uv = tube.getAttribute('uv')
  const colors = new Float32Array(pos.count * 3)
  const ox = model.spec.phase * 37.1
  const oz = model.spec.phase * 21.7
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const t = clamp(uv.getY(i) / model.uvRepeatV, 0, 1)

    // Damp, slightly darker bark near the sand.
    const damp = 1 - smoothstep(-0.05, 1.05, y)
    const dark = lerp(0.84, 1.0, smoothstep(-0.05, 1.0, y))
    let r = dark * lerp(1, 0.94, damp)
    let g = dark * lerp(1, 0.96, damp)
    let b = dark * lerp(1, 0.98, damp)

    // Greenish crown shaft near the top.
    const shaft = smoothstep(0.9, 0.995, t)
    r *= lerp(1, 0.8, shaft)
    g *= lerp(1, 0.93, shaft)
    b *= lerp(1, 0.58, shaft)

    // Ring scars crease slightly darker.
    const ring = Math.pow(0.5 + 0.5 * Math.sin(t * model.rings * TAU + model.ringPhase), 2.4)
    const ringDark = 1 - 0.08 * ring * (1 - t)
    r *= ringDark
    g *= ringDark
    b *= ringDark

    // Subtle per-vertex mottling so vertices do not read as flat bands.
    const n = fbm3(x * 1.6 + ox, y * 1.1, z * 1.6 + oz, 2, 733)
    const m = 0.95 + 0.12 * n
    colors[i * 3] = Math.min(1.1, r * m)
    colors[i * 3 + 1] = Math.min(1.1, g * m)
    colors[i * 3 + 2] = Math.min(1.1, b * m)
  }
  setColorAttribute(tube, colors)
}

function buildTrunkTube(model: TrunkModel): THREE.BufferGeometry {
  const spec = model.spec
  const tube = createTubeGeometry({
    points: model.controlPoints,
    segments: spec.young ? 14 : 18,
    radialSegments: spec.young ? 10 : 12,
    radius: (t) => trunkRadius(model, t),
    uvRepeatV: model.uvRepeatV,
  })
  paintTrunkTube(tube, model)
  return tube
}

function buildRoots(
  model: TrunkModel,
  rng: Rng,
  baseX: number,
  baseY: number,
  baseZ: number,
): THREE.BufferGeometry[] {
  const spec = model.spec
  const count = spec.young ? 1 : rng() < 0.55 ? 3 : 2
  const startAngle = rng() * TAU
  const roots: THREE.BufferGeometry[] = []
  for (let i = 0; i < count; i++) {
    const angle = startAngle + (i / count) * TAU + (rng() - 0.5) * 0.5
    const dirX = Math.cos(angle)
    const dirZ = Math.sin(angle)
    const sideX = -dirZ
    const sideZ = dirX
    const reach = (spec.young ? 0.26 : 0.4) + rng() * 0.18
    const bend = (rng() - 0.5) * 0.2
    const r0 = (spec.young ? 0.03 : 0.046) + rng() * 0.014
    const shade = (spec.young ? 0.86 : 0.8) + rng() * 0.12
    const p1x = dirX * 0.23 + sideX * bend * 0.3
    const p1z = dirZ * 0.23 + sideZ * bend * 0.3
    const p2x = dirX * reach * 0.7 + sideX * bend * 0.8
    const p2z = dirZ * reach * 0.7 + sideZ * bend * 0.8
    const p3x = dirX * reach + sideX * bend
    const p3z = dirZ * reach + sideZ * bend
    // Hug the actual sand surface so roots never float on sloped ground.
    const ground = (lx: number, lz: number): number => islandHeight(baseX + lx, baseZ + lz) - baseY
    const points = [
      new THREE.Vector3(dirX * 0.08, 0.14, dirZ * 0.08),
      new THREE.Vector3(p1x, Math.max(0.06, ground(p1x, p1z) + 0.055), p1z),
      new THREE.Vector3(p2x, ground(p2x, p2z) + 0.006, p2z),
      new THREE.Vector3(p3x, ground(p3x, p3z) - 0.085, p3z),
    ]
    const geo = createTubeGeometry({
      points,
      segments: spec.young ? 4 : 6,
      radialSegments: 5,
      radius: (t) => lerp(r0, 0.016, Math.pow(t, 0.75)) * (1 + 0.08 * Math.sin(t * 11 + i * 1.7)),
      uvRepeatV: 1.5,
    })
    const pos = geo.getAttribute('position')
    const uv = geo.getAttribute('uv')
    const colors = new Float32Array(pos.count * 3)
    for (let v = 0; v < pos.count; v++) {
      const t = clamp(uv.getY(v) / 1.5, 0, 1)
      const k = shade * lerp(0.86, 1.1, t)
      colors[v * 3] = Math.min(1, 0.96 * k)
      colors[v * 3 + 1] = Math.min(1, 0.9 * k)
      colors[v * 3 + 2] = Math.min(1, 0.78 * k)
    }
    setColorAttribute(geo, colors)
    roots.push(geo)
  }
  return roots
}

function buildCrownBud(model: TrunkModel): THREE.BufferGeometry {
  const r = model.topRadius
  const bud = createLatheGeometry(
    [
      [r * 1.02, -0.03],
      [r * 0.74, 0.04],
      [r * 0.34, 0.095],
      [0.003, 0.135],
    ],
    8,
  )
  const pos = bud.getAttribute('position')
  const uv = bud.getAttribute('uv')
  const colors = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const t = clamp(uv.getY(i), 0, 1)
    // Brown-green collar shading into a paler emerging spear.
    colors[i * 3] = lerp(0.72, 0.9, t)
    colors[i * 3 + 1] = lerp(0.82, 0.96, t)
    colors[i * 3 + 2] = lerp(0.5, 0.62, t)
  }
  setColorAttribute(bud, colors)
  bud.translate(model.topX, model.topY, model.topZ)
  return bud
}

// ---------------------------------------------------------------------------
// Indexed geometry merge
// ---------------------------------------------------------------------------

function mergeIndexed(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const names = Object.keys(geometries[0].attributes)
  let vertexTotal = 0
  let indexTotal = 0
  for (const g of geometries) {
    vertexTotal += g.getAttribute('position').count
    indexTotal += g.getIndex() ? g.getIndex()!.count : g.getAttribute('position').count
  }
  const merged = new THREE.BufferGeometry()
  for (const name of names) {
    const itemSize = geometries[0].getAttribute(name).itemSize
    const array = new Float32Array(vertexTotal * itemSize)
    let offset = 0
    for (const g of geometries) {
      const attr = g.getAttribute(name)
      if (!attr) continue
      array.set(attr.array as Float32Array, offset)
      offset += attr.count * itemSize
    }
    merged.setAttribute(name, new THREE.BufferAttribute(array, itemSize))
  }
  const indices = new Uint32Array(indexTotal)
  let indexOffset = 0
  let vertexOffset = 0
  for (const g of geometries) {
    const index = g.getIndex()
    const count = g.getAttribute('position').count
    if (index) {
      const src = index.array as ArrayLike<number>
      for (let i = 0; i < index.count; i++) indices[indexOffset + i] = src[i] + vertexOffset
      indexOffset += index.count
    } else {
      for (let i = 0; i < count; i++) indices[indexOffset + i] = i + vertexOffset
      indexOffset += count
    }
    vertexOffset += count
  }
  merged.setIndex(new THREE.BufferAttribute(indices, 1))
  merged.computeBoundingSphere()
  return merged
}

// ---------------------------------------------------------------------------
// Rachis centreline table & frame sampling
// ---------------------------------------------------------------------------

const RACHIS_SAMPLES = 32

interface RachisTable {
  x: Float32Array
  y: Float32Array
  z: Float32Array
  tx: Float32Array
  ty: Float32Array
  tz: Float32Array
}

interface FrondFrame {
  px: number
  py: number
  pz: number
  tx: number
  ty: number
  tz: number
  /** Up-ish normal perpendicular to the tangent. */
  wx: number
  wy: number
  wz: number
  /** Lateral vector (cross(tangent, up)). */
  sx: number
  sy: number
  sz: number
}

function createRachisTable(): RachisTable {
  const n = RACHIS_SAMPLES + 1
  return {
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    tx: new Float32Array(n),
    ty: new Float32Array(n),
    tz: new Float32Array(n),
  }
}

function createFrondFrame(): FrondFrame {
  return { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, wx: 0, wy: 0, wz: 0, sx: 0, sy: 0, sz: 0 }
}

function fillRachisTable(
  table: RachisTable,
  ox: number,
  oy: number,
  oz: number,
  azimuth: number,
  length: number,
  phi0: number,
  phiTip: number,
  bendPower: number,
  lateral: number,
): void {
  const dx = Math.cos(azimuth)
  const dz = Math.sin(azimuth)
  const lx = -dz
  const lz = dx
  const step = length / RACHIS_SAMPLES
  let x = ox
  let y = oy
  let z = oz
  for (let j = 0; j <= RACHIS_SAMPLES; j++) {
    const s = j / RACHIS_SAMPLES
    if (j > 0) {
      const sMid = (j - 0.5) / RACHIS_SAMPLES
      const phi = phi0 - (phi0 - phiTip) * Math.pow(sMid, bendPower)
      const flat = Math.cos(phi) * step
      x += dx * flat
      z += dz * flat
      y += Math.sin(phi) * step
    }
    const lat = lateral * Math.pow(s, 1.7)
    table.x[j] = x + lx * lat
    table.y[j] = y
    table.z[j] = z + lz * lat
  }
  for (let j = 0; j <= RACHIS_SAMPLES; j++) {
    const lo = Math.max(0, j - 1)
    const hi = Math.min(RACHIS_SAMPLES, j + 1)
    let tx = table.x[hi] - table.x[lo]
    let ty = table.y[hi] - table.y[lo]
    let tz = table.z[hi] - table.z[lo]
    const len = Math.hypot(tx, ty, tz) || 1
    tx /= len
    ty /= len
    tz /= len
    table.tx[j] = tx
    table.ty[j] = ty
    table.tz[j] = tz
  }
}

function sampleRachis(table: RachisTable, s: number, out: FrondFrame): void {
  const f = clamp(s, 0, 1) * RACHIS_SAMPLES
  const i0 = Math.min(RACHIS_SAMPLES - 1, Math.floor(f))
  const frac = f - i0
  out.px = table.x[i0] + (table.x[i0 + 1] - table.x[i0]) * frac
  out.py = table.y[i0] + (table.y[i0 + 1] - table.y[i0]) * frac
  out.pz = table.z[i0] + (table.z[i0 + 1] - table.z[i0]) * frac
  let tx = table.tx[i0] + (table.tx[i0 + 1] - table.tx[i0]) * frac
  let ty = table.ty[i0] + (table.ty[i0 + 1] - table.ty[i0]) * frac
  let tz = table.tz[i0] + (table.tz[i0 + 1] - table.tz[i0]) * frac
  const len = Math.hypot(tx, ty, tz) || 1
  tx /= len
  ty /= len
  tz /= len
  out.tx = tx
  out.ty = ty
  out.tz = tz
}

/** Build the up-ish (W) and lateral (S) basis from the tangent in the frame. */
function computeFrondFrame(frame: FrondFrame, outwardX: number, outwardZ: number): void {
  const { tx, ty, tz } = frame
  let wx = -tx * ty
  let wy = 1 - ty * ty
  let wz = -tz * ty
  let wl = Math.hypot(wx, wy, wz)
  if (wl < 0.08) {
    // Tangent is nearly vertical (hanging dead frond tip): use horizontal outward.
    const dotO = tx * outwardX + tz * outwardZ
    wx = outwardX - tx * dotO
    wy = -ty * dotO
    wz = outwardZ - tz * dotO
    wl = Math.hypot(wx, wy, wz) || 1
  }
  wx /= wl
  wy /= wl
  wz /= wl
  frame.wx = wx
  frame.wy = wy
  frame.wz = wz
  // S = T x W (lateral axis, roughly horizontal)
  frame.sx = ty * wz - tz * wy
  frame.sy = tz * wx - tx * wz
  frame.sz = tx * wy - ty * wx
}

// ---------------------------------------------------------------------------
// Frond mesh buffers
// ---------------------------------------------------------------------------

interface FrondBuffers {
  positions: number[]
  colors: number[]
  winds: number[]
  phases: number[]
  indices: number[]
  vertexCount: number
}

function createFrondBuffers(): FrondBuffers {
  return { positions: [], colors: [], winds: [], phases: [], indices: [], vertexCount: 0 }
}

function pushVertex(
  buf: FrondBuffers,
  x: number,
  y: number,
  z: number,
  c: RGB,
  wind: number,
  phase: number,
): number {
  const idx = buf.vertexCount++
  buf.positions.push(x, y, z)
  buf.colors.push(c[0], c[1], c[2])
  buf.winds.push(wind)
  buf.phases.push(phase)
  return idx
}

function pushTri(buf: FrondBuffers, a: number, b: number, c: number): void {
  buf.indices.push(a, b, c)
}

// ---------------------------------------------------------------------------
// Rachis tube mesh (triangular prism, 6 triangles per segment)
// ---------------------------------------------------------------------------

interface RachisStyle {
  segments: number
  baseRadius: number
  tipRadius: number
  phase: number
  windPower: number
  windScale: number
  dead: boolean
}

function addRachis(
  buf: FrondBuffers,
  table: RachisTable,
  bx: number,
  by: number,
  bz: number,
  outwardX: number,
  outwardZ: number,
  frame: FrondFrame,
  style: RachisStyle,
  rng: Rng,
): void {
  const first = buf.vertexCount
  const segments = style.segments
  const tone = 0.92 + rng() * 0.16
  const colorScratch: RGB = [0, 0, 0]
  const colorShade: RGB = [0, 0, 0]

  for (let j = 0; j <= segments; j++) {
    const s = j / segments
    sampleRachis(table, s, frame)
    computeFrondFrame(frame, outwardX, outwardZ)
    const radius = lerp(style.baseRadius, style.tipRadius, Math.pow(s, 0.68))
    const rUp = radius * 0.84
    const rSide = radius * 1.16
    const wind = Math.min(1, Math.pow(s, style.windPower) * style.windScale)

    if (style.dead) {
      mixRGB(PAL.leafDryDark, PAL.leafDry, smoothstep(0, 0.25, s), colorScratch)
      mixRGB(colorScratch, PAL.leafTip, smoothstep(0.3, 1, s) * 0.65, colorScratch)
    } else {
      mixRGB(PAL.rachisBase, PAL.rachisMid, smoothstep(0, 0.24, s), colorScratch)
      mixRGB(colorScratch, PAL.rachisTip, smoothstep(0.38, 1, s) * 0.8, colorScratch)
    }
    const stationTone = tone * (0.94 + 0.12 * rng())
    for (let k = 0; k < 3; k++) {
      const ang = (k / 3) * TAU
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      const nx = frame.wx * ca * rUp + frame.sx * sa * rSide
      const ny = frame.wy * ca * rUp + frame.sy * sa * rSide
      const nz = frame.wz * ca * rUp + frame.sz * sa * rSide
      // Top face is lit, lower faces are shaded.
      const shade = (k === 0 ? 1.05 : 0.86) * stationTone
      scaleRGB(colorScratch, shade, colorShade)
      pushVertex(
        buf,
        bx + frame.px + nx,
        by + frame.py + ny,
        bz + frame.pz + nz,
        colorShade,
        wind,
        style.phase,
      )
    }
  }

  for (let j = 0; j < segments; j++) {
    for (let k = 0; k < 3; k++) {
      const k1 = (k + 1) % 3
      const a = first + j * 3 + k
      const d = first + j * 3 + k1
      const b = a + 3
      const c = d + 3
      pushTri(buf, a, d, b)
      pushTri(buf, b, d, c)
    }
  }
}

// ---------------------------------------------------------------------------
// Leaflets (7 vertices, 6 triangles, V-folded blade)
// ---------------------------------------------------------------------------

interface LeafletStyle {
  count: number
  sMin: number
  sMax: number
  maxLength: number
  width: number
  sweep: number
  hang: number
  sagFactor: number
  twist: number
  foldScale: number
  windPower: number
  windScale: number
  /** 0 = young central frond, 1 = old outer frond. */
  age: number
  dead: boolean
  shedChance: number
  phase: number
  minLength: number
  maxLengthCap: number
  minWidth: number
  maxWidth: number
}

function addLeaflets(
  buf: FrondBuffers,
  table: RachisTable,
  bx: number,
  by: number,
  bz: number,
  outwardX: number,
  outwardZ: number,
  frame: FrondFrame,
  style: LeafletStyle,
  rng: Rng,
): void {
  const baseC: RGB = [0, 0, 0]
  const midC: RGB = [0, 0, 0]
  const tipC: RGB = [0, 0, 0]

  for (const side of [-1, 1] as const) {
    const slotOffset = side > 0 ? 0.0 : 0.5
    for (let k = 0; k < style.count; k++) {
      if (style.shedChance > 0 && rng() < style.shedChance) continue
      const t = clamp((k + slotOffset) / style.count, 0, 1)
      const s = clamp(
        lerp(style.sMin, style.sMax, t) + (rng() - 0.5) * 0.012,
        0.12,
        0.99,
      )
      sampleRachis(table, s, frame)
      computeFrondFrame(frame, outwardX, outwardZ)

      const attachX = frame.px + frame.sx * side * 0.012 + frame.tx * 0.006
      const attachY = frame.py + frame.sy * side * 0.012 + frame.ty * 0.006
      const attachZ = frame.pz + frame.sz * side * 0.012 + frame.tz * 0.006

      const profile = Math.pow(Math.sin(Math.PI * clamp(t * 0.94 + 0.03, 0, 1)), 0.8)
      const lengthProfile = 0.62 + 0.38 * profile
      const leafLength = clamp(
        style.maxLength * lengthProfile * (0.88 + 0.24 * rng()),
        style.minLength,
        style.maxLengthCap,
      )
      const leafWidth = clamp(style.width * (0.9 + 0.22 * rng()), style.minWidth, style.maxWidth)
      const sweep = style.sweep + (rng() - 0.5) * 0.2
      const hang = Math.max(0.02, style.hang + (rng() - 0.5) * 0.16)

      // Leaflet centre axis: sideways from the rachis, swept forward, drooping down.
      let dx = frame.sx * side + frame.tx * sweep
      let dy = frame.sy * side + frame.ty * sweep - hang
      let dz = frame.sz * side + frame.tz * sweep
      const dl = Math.hypot(dx, dy, dz) || 1
      dx /= dl
      dy /= dl
      dz /= dl

      // Fold axis: frond-up projected perpendicular to the leaflet axis.
      const dw = dx * frame.wx + dy * frame.wy + dz * frame.wz
      let ux = frame.wx - dx * dw
      let uy = frame.wy - dy * dw
      let uz = frame.wz - dz * dw
      let ul = Math.hypot(ux, uy, uz)
      if (ul < 0.08) {
        const ds = dx * frame.sx + dy * frame.sy + dz * frame.sz
        ux = frame.sx - dx * ds
        uy = frame.sy - dy * ds
        uz = frame.sz - dz * ds
        ul = Math.hypot(ux, uy, uz) || 1
      }
      ux /= ul
      uy /= ul
      uz /= ul
      // w0 = dir x u (unit, right-handed with up = u)
      const w0x = dy * uz - dz * uy
      const w0y = dz * ux - dx * uz
      const w0z = dx * uy - dy * ux

      // Sag direction: world down projected perpendicular to the leaflet axis.
      const lenSq = 1 - dy * dy
      let sgx: number
      let sgy: number
      let sgz: number
      if (lenSq > 0.08) {
        sgx = dx * dy
        sgy = -1 + dy * dy
        sgz = dz * dy
        const sl = Math.sqrt(lenSq)
        sgx /= sl
        sgy /= sl
        sgz /= sl
      } else {
        sgx = -ux
        sgy = -uy
        sgz = -uz
      }
      const sag =
        leafLength * Math.max(0.04, style.sagFactor + (rng() - 0.5) * 0.07 + (style.dead ? 0.18 : 0))

      const twist = style.twist + (rng() - 0.5) * 0.4
      const ct = Math.cos(twist)
      const stw = Math.sin(twist)
      // Twisted basis at the leaflet midpoint.
      const u1x = ux * ct + w0x * stw
      const u1y = uy * ct + w0y * stw
      const u1z = uz * ct + w0z * stw
      const w1x = w0x * ct - ux * stw
      const w1y = w0y * ct - uy * stw
      const w1z = w0z * ct - uz * stw

      const hw0 = leafWidth * 0.5
      const hw1 = hw0 * 0.76
      const fold = leafWidth * (style.dead ? 0.44 : 0.32) * style.foldScale

      // Station positions: base centre, mid centre, tip.
      const midX = attachX + dx * leafLength * 0.44 + sgx * sag * 0.36 + ux * fold * 0.12
      const midY = attachY + dy * leafLength * 0.44 + sgy * sag * 0.36 + uy * fold * 0.12
      const midZ = attachZ + dz * leafLength * 0.44 + sgz * sag * 0.36 + uz * fold * 0.12
      const tipX = attachX + dx * leafLength + sgx * sag - ux * fold * 0.22
      const tipY = attachY + dy * leafLength + sgy * sag - uy * fold * 0.22
      const tipZ = attachZ + dz * leafLength + sgz * sag - uz * fold * 0.22

      // ---- Colours -------------------------------------------------------
      const varA = rng()
      const varB = rng()
      const varC = rng()
      const sideMul = (side > 0 ? 1.035 : 0.965) * (0.93 + 0.14 * rng())
      if (style.dead) {
        mixRGB(PAL.leafDryDark, PAL.leafDry, 0.25 + 0.6 * varA, baseC)
        mixRGB(PAL.leafDry, PAL.leafTip, 0.2 + 0.55 * varB, midC)
        mixRGB(PAL.leafTip, PAL.leafDryDark, 0.15 + 0.5 * varC, tipC)
      } else {
        mixRGB(PAL.leafShade, PAL.leafMid, clamp(0.2 + 0.3 * varA + 0.16 * style.age, 0, 1), baseC)
        mixRGB(PAL.leafMid, PAL.leafSun, clamp(0.3 + 0.42 * varB + 0.14 * style.age, 0, 1), midC)
        mixRGB(PAL.leafSun, PAL.leafTip, clamp(0.22 + 0.46 * varC + 0.32 * style.age, 0, 1), tipC)
        // Older fronds bleach and dry out unevenly.
        const dryChance = 0.04 + 0.2 * style.age
        if (rng() < dryChance) {
          const dryT = 0.35 + 0.4 * rng()
          mixRGB(baseC, PAL.leafDry, dryT * 0.7, baseC)
          mixRGB(midC, PAL.leafDry, dryT * 0.8, midC)
          mixRGB(tipC, PAL.leafTip, dryT, tipC)
        }
        if (rng() < 0.07 + 0.2 * style.age) {
          mixRGB(tipC, PAL.leafDryDark, 0.55 + 0.35 * rng(), tipC)
        }
      }
      // Crease slightly darker than folded edges.
      const colC0 = scaleRGB(baseC, 0.84 * sideMul, [0, 0, 0])
      const colE0 = scaleRGB(mixRGB(baseC, PAL.leafTip, 0.06), 1.04 * sideMul, [0, 0, 0])
      const colC1 = scaleRGB(midC, 0.86 * sideMul, [0, 0, 0])
      const colE1 = scaleRGB(mixRGB(midC, PAL.leafTip, 0.12), 1.05 * sideMul, [0, 0, 0])
      const colT = scaleRGB(tipC, 1.02 * sideMul, [0, 0, 0])

      // ---- Wind weights --------------------------------------------------
      const wBase = Math.pow(s, style.windPower) * style.windScale
      const wBaseV = Math.min(1.2, wBase)
      const wMidV = Math.min(1.22, wBase + 0.07)
      const wTipV = Math.min(1.26, wBase + 0.18)
      const phase = wrap01(style.phase + (rng() - 0.5) * 0.06)

      // ---- Vertices ------------------------------------------------------
      const iC0 = pushVertex(buf, bx + attachX, by + attachY, bz + attachZ, colC0, wBaseV, phase)
      const iL0 = pushVertex(
        buf,
        bx + attachX - w0x * hw0 + ux * fold,
        by + attachY - w0y * hw0 + uy * fold,
        bz + attachZ - w0z * hw0 + uz * fold,
        colE0,
        wBaseV,
        phase,
      )
      const iR0 = pushVertex(
        buf,
        bx + attachX + w0x * hw0 + ux * fold,
        by + attachY + w0y * hw0 + uy * fold,
        bz + attachZ + w0z * hw0 + uz * fold,
        colE0,
        wBaseV,
        phase,
      )
      const iC1 = pushVertex(buf, bx + midX, by + midY, bz + midZ, colC1, wMidV, phase)
      const iL1 = pushVertex(
        buf,
        bx + midX - w1x * hw1 + u1x * fold * 0.7,
        by + midY - w1y * hw1 + u1y * fold * 0.7,
        bz + midZ - w1z * hw1 + u1z * fold * 0.7,
        colE1,
        wMidV,
        phase,
      )
      const iR1 = pushVertex(
        buf,
        bx + midX + w1x * hw1 + u1x * fold * 0.7,
        by + midY + w1y * hw1 + u1y * fold * 0.7,
        bz + midZ + w1z * hw1 + u1z * fold * 0.7,
        colE1,
        wMidV,
        phase,
      )
      const iTip = pushVertex(buf, bx + tipX, by + tipY, bz + tipZ, colT, wTipV, phase)

      // Winding faces the fold-up direction.
      pushTri(buf, iC0, iC1, iL0)
      pushTri(buf, iL0, iC1, iL1)
      pushTri(buf, iL1, iC1, iTip)
      pushTri(buf, iC0, iR0, iC1)
      pushTri(buf, iR0, iR1, iC1)
      pushTri(buf, iC1, iR1, iTip)
    }
  }
}

// ---------------------------------------------------------------------------
// Living & dead fronds per palm
// ---------------------------------------------------------------------------

function addLivingFronds(
  buf: FrondBuffers,
  table: RachisTable,
  frame: FrondFrame,
  model: TrunkModel,
  rng: Rng,
  bx: number,
  by: number,
  bz: number,
): void {
  const spec = model.spec
  const n = spec.fronds
  const young = spec.young

  // Shuffle age ranks so upright young fronds and drooping old fronds interleave.
  const ranks = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = ranks[i]
    ranks[i] = ranks[j]
    ranks[j] = tmp
  }

  const sizeScale = young ? 0.72 : clamp(spec.height / 8.6, 0.84, 1.08)
  const crown = sampleSpine(model, 0.972, new THREE.Vector3())
  const baseLen = 3.56 * sizeScale

  for (let i = 0; i < n; i++) {
    const azimuth = spec.phase * TAU + (i / n) * TAU + (rng() - 0.5) * (0.34 * TAU / n)
    const outwardX = Math.cos(azimuth)
    const outwardZ = Math.sin(azimuth)
    const u = ranks[i] / Math.max(1, n - 1) // 0 oldest drooping .. 1 youngest upright
    const age = 1 - u

    const lengthProfile = 0.86 + 0.24 * Math.sin(Math.PI * Math.pow(u, 0.85))
    let length = baseLen * lengthProfile * (0.93 + 0.13 * rng())
    length = young ? clamp(length, 2.25, 3.2) : clamp(length, 3.0, 4.5)

    const phi0 = lerp(0.26, 1.0, u) + (rng() - 0.5) * 0.18
    const phiTip = lerp(-1.38, -0.68, u) + (rng() - 0.5) * 0.18
    const bendPower = lerp(1.06, 0.86, u) + (rng() - 0.5) * 0.12
    const lateral = (rng() - 0.5) * 0.22 * length
    const phase = wrap01(spec.phase + rng() * 0.73)

    const ox = crown.x + outwardX * (0.05 + rng() * 0.05) + (rng() - 0.5) * 0.02
    const oy = crown.y + 0.02 - age * 0.06 + (rng() - 0.5) * 0.025
    const oz = crown.z + outwardZ * (0.05 + rng() * 0.05) + (rng() - 0.5) * 0.02

    fillRachisTable(table, ox, oy, oz, azimuth, length, phi0, phiTip, bendPower, lateral)

    const perSide = young
      ? Math.round(clamp(13 + (length - 2.3) * 3.2, 13, 16))
      : Math.round(clamp(16 + (length - 3.0) * 4.0, 16, 23))
    const maxLeafLen = (young ? 0.6 : 0.78) * (0.94 + 0.12 * rng())
    const leafWidth = (young ? 0.028 : 0.035) * (0.9 + 0.24 * rng())
    const r0 = (young ? 0.03 : 0.044) + rng() * 0.012
    const rTip = 0.009 + rng() * 0.004

    addRachis(
      buf,
      table,
      bx,
      by,
      bz,
      outwardX,
      outwardZ,
      frame,
      {
        segments: young ? 5 : 7,
        baseRadius: r0,
        tipRadius: rTip,
        phase,
        windPower: 1.45,
        windScale: 1,
        dead: false,
      },
      rng,
    )

    addLeaflets(
      buf,
      table,
      bx,
      by,
      bz,
      outwardX,
      outwardZ,
      frame,
      {
        count: perSide,
        sMin: 0.16 + rng() * 0.04,
        sMax: 0.965,
        maxLength: maxLeafLen,
        width: leafWidth,
        sweep: 0.42 + 0.16 * rng(),
        hang: lerp(0.1, 0.42, age) + 0.06 * rng(),
        sagFactor: lerp(0.3, 0.13, age),
        twist: (rng() - 0.5) * 0.5,
        foldScale: 1,
        windPower: 1.45,
        windScale: 1,
        age,
        dead: false,
        shedChance: 0,
        phase,
        minLength: young ? 0.34 : 0.45,
        maxLengthCap: young ? 0.64 : 0.86,
        minWidth: young ? 0.023 : 0.026,
        maxWidth: young ? 0.034 : 0.04,
      },
      rng,
    )
  }
}

function addDeadFronds(
  buf: FrondBuffers,
  table: RachisTable,
  frame: FrondFrame,
  model: TrunkModel,
  rng: Rng,
  bx: number,
  by: number,
  bz: number,
): void {
  const spec = model.spec
  const n = spec.deadFronds
  if (n <= 0) return
  const crown = sampleSpine(model, 0.955, new THREE.Vector3())
  const young = spec.young

  for (let i = 0; i < n; i++) {
    const azimuth = spec.phase * TAU + i * 2.399963 + (rng() - 0.5) * 0.55
    const outwardX = Math.cos(azimuth)
    const outwardZ = Math.sin(azimuth)
    let length = young ? 1.65 + rng() * 0.65 : 2.55 + rng() * 0.9
    length = clamp(length, 1.5, 3.6)

    const phi0 = lerp(-0.28, 0.24, rng())
    const phiTip = lerp(-1.32, -1.56, rng())
    const bendPower = 0.9 + rng() * 0.25
    const lateral = (rng() - 0.5) * 0.18 * length
    const phase = wrap01(spec.phase + rng())

    const ox = crown.x + outwardX * (0.06 + rng() * 0.045)
    const oy = crown.y - 0.03 - rng() * 0.12
    const oz = crown.z + outwardZ * (0.06 + rng() * 0.045)

    fillRachisTable(table, ox, oy, oz, azimuth, length, phi0, phiTip, bendPower, lateral)

    addRachis(
      buf,
      table,
      bx,
      by,
      bz,
      outwardX,
      outwardZ,
      frame,
      {
        segments: 5,
        baseRadius: 0.03 + rng() * 0.008,
        tipRadius: 0.007 + rng() * 0.003,
        phase,
        windPower: 1.2,
        windScale: 0.86,
        dead: true,
      },
      rng,
    )

    addLeaflets(
      buf,
      table,
      bx,
      by,
      bz,
      outwardX,
      outwardZ,
      frame,
      {
        count: 5 + Math.floor(rng() * 3),
        sMin: 0.24 + rng() * 0.06,
        sMax: 0.975,
        maxLength: 0.42 + rng() * 0.14,
        width: 0.02 + rng() * 0.008,
        sweep: 0.22 + rng() * 0.12,
        hang: 0.62 + rng() * 0.16,
        sagFactor: 0.46 + rng() * 0.12,
        twist: (rng() - 0.5) * 1.3,
        foldScale: 1.15,
        windPower: 1.2,
        windScale: 0.86,
        age: 1,
        dead: true,
        shedChance: 0.2,
        phase,
        minLength: 0.24,
        maxLengthCap: 0.6,
        minWidth: 0.016,
        maxWidth: 0.028,
      },
      rng,
    )
  }
}

// ---------------------------------------------------------------------------
// Coconuts
// ---------------------------------------------------------------------------

export interface CoconutInstance {
  position: [number, number, number]
  quaternion: [number, number, number, number]
  scale: [number, number, number]
  /** Linear RGB tint. */
  color: [number, number, number]
}

export interface PalmColliderSpec {
  id: string
  /** RigidBody position (palm base, sunk slightly into the sand). */
  base: [number, number, number]
  /** Collider centre in the palm's local space. */
  offset: [number, number, number]
  halfHeight: number
  radius: number
}

export interface PalmWorldData {
  trunkGeometry: THREE.BufferGeometry
  frondGeometry: THREE.BufferGeometry
  coconuts: CoconutInstance[]
  colliders: PalmColliderSpec[]
  stats: {
    palms: number
    trunkTriangles: number
    frondTriangles: number
    coconutCount: number
    coconutTrianglesEach: number
    fallenCoconut: { x: number; y: number; z: number }
  }
}

function fallbackFallenAnchor(): { x: number; z: number; y: number } {
  const rng = createRng(0x3001)
  const x = PALMS[0].x + 1.25 + (rng() - 0.5) * 0.14
  const z = PALMS[0].z - 0.9 + (rng() - 0.5) * 0.14
  return { x, z, y: islandHeight(x, z) }
}

/** Anchor of the fallen coconut beside the hero palm A. */
export const FALLEN_COCONUT = fallbackFallenAnchor()

function pushCoconutColor(out: RGB, base: RGB, shade: number): void {
  out[0] = clamp(base[0] * shade, 0, 1)
  out[1] = clamp(base[1] * shade, 0, 1)
  out[2] = clamp(base[2] * shade, 0, 1)
}

function addPalmCoconuts(
  model: TrunkModel,
  rng: Rng,
  baseX: number,
  baseY: number,
  baseZ: number,
  out: CoconutInstance[],
): void {
  const spec = model.spec
  if (spec.young || spec.coconuts <= 0) return
  const crown = sampleSpine(model, 0.985, new THREE.Vector3())
  const clusterAz = rng() * TAU
  const placed: { x: number; y: number; z: number }[] = []
  const euler = new THREE.Euler(0, 0, 0, 'YXZ')
  const quat = new THREE.Quaternion()
  const tint: RGB = [0, 0, 0]

  for (let i = 0; i < spec.coconuts; i++) {
    let lx = crown.x + Math.cos(clusterAz) * 0.2
    let ly = crown.y - 0.2
    let lz = crown.z + Math.sin(clusterAz) * 0.2
    for (let attempt = 0; attempt < 24; attempt++) {
      const az = clusterAz + (rng() - 0.5) * 2.2
      const r = 0.115 + Math.pow(rng(), 1.5) * 0.095
      const x = crown.x + Math.cos(az) * r
      const y = crown.y - 0.055 - rng() * 0.23
      const z = crown.z + Math.sin(az) * r
      let free = true
      for (const p of placed) {
        if (Math.hypot(p.x - x, p.y - y, p.z - z) < 0.105) {
          free = false
          break
        }
      }
      lx = x
      ly = y
      lz = z
      if (free) break
    }
    placed.push({ x: lx, y: ly, z: lz })

    const radius = 0.056 + rng() * 0.012
    const roll = rng()
    const base =
      roll < 0.42 ? PAL.coconutGreen : roll < 0.72 ? PAL.coconutYellow : PAL.coconutBrown
    pushCoconutColor(tint, base, 0.84 + rng() * 0.28)
    euler.set((rng() - 0.5) * 0.8, rng() * TAU, (rng() - 0.5) * 0.8, 'YXZ')
    quat.setFromEuler(euler)
    out.push({
      position: [baseX + lx, baseY + ly, baseZ + lz],
      quaternion: [quat.x, quat.y, quat.z, quat.w],
      scale: [
        radius * (0.94 + rng() * 0.08),
        radius * (1.06 + rng() * 0.12),
        radius * (0.94 + rng() * 0.08),
      ],
      color: [tint[0], tint[1], tint[2]],
    })
  }
}

function appendFallenCoconut(out: CoconutInstance[]): void {
  const rng = createRng(0x3001)
  const jx = rng() - 0.5
  const jz = rng() - 0.5
  const x = PALMS[0].x + 1.25 + jx * 0.14
  const z = PALMS[0].z - 0.9 + jz * 0.14
  const ground = islandHeight(x, z)
  const radius = 0.064 + rng() * 0.008
  const yaw = rng() * TAU
  const tiltX = (rng() - 0.5) * 0.3
  const tiltZ = (rng() - 0.5) * 0.3
  const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, yaw, tiltZ, 'YXZ'))
  // Slightly damp/darkened shell resting in the sand.
  const tint: RGB = [0, 0, 0]
  pushCoconutColor(tint, PAL.coconutBrown, 0.78 + rng() * 0.12)
  const y = ground + 0.056 + rng() * 0.008
  out.push({
    position: [x, y, z],
    quaternion: [quat.x, quat.y, quat.z, quat.w],
    scale: [radius * 1.1, radius * 0.94, radius * 0.98],
    color: [tint[0], tint[1], tint[2]],
  })
}

/** Low-poly ellipsoid base for the coconut InstancedMesh (unit radius, tint gradient). */
export function createCoconutGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 7, 5)
  const pos = geometry.getAttribute('position')
  const colors = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const y = clamp(pos.getY(i), -1, 1)
    // Darker underside, slightly lighter top with a faint ridge at the poles.
    const shade = 0.78 + 0.26 * (y * 0.5 + 0.5)
    colors[i * 3] = shade
    colors[i * 3 + 1] = shade * (0.97 + 0.05 * (y * 0.5 + 0.5))
    colors[i * 3 + 2] = shade * 0.93
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

// ---------------------------------------------------------------------------
// Colliders
// ---------------------------------------------------------------------------

function makeCollider(spec: PalmSpec, model: TrunkModel): PalmColliderSpec {
  const young = spec.young
  const halfHeight = young ? 1.0 : 1.5
  const radius = young ? 0.16 : 0.32
  const [ox, oz] = spineAtHeight(model, halfHeight)
  return {
    id: spec.id,
    base: [spec.x, spec.y - 0.04, spec.z],
    offset: [ox, halfHeight, oz],
    halfHeight,
    radius,
  }
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

export function buildPalmWorldData(palms: readonly PalmSpec[] = PALMS): PalmWorldData {
  const trunkPieces: THREE.BufferGeometry[] = []
  const frondBuf = createFrondBuffers()
  const coconuts: CoconutInstance[] = []
  const colliders: PalmColliderSpec[] = []
  const table = createRachisTable()
  const frame = createFrondFrame()
  let trunkTriangles = 0

  palms.forEach((spec) => {
    const rng = createRng((0x4100 + Math.round(spec.phase * 0xffffff) + spec.id.charCodeAt(0) * 131) >>> 0)
    const model = buildTrunkModel(spec, rng)
    const baseX = spec.x
    const baseY = spec.y - 0.04
    const baseZ = spec.z

    const pieces = [
      buildTrunkTube(model),
      ...buildRoots(model, rng, baseX, baseY, baseZ),
      buildCrownBud(model),
    ]
    for (const piece of pieces) {
      piece.translate(baseX, baseY, baseZ)
      const index = piece.getIndex()
      trunkTriangles += (index ? index.count : piece.getAttribute('position').count) / 3
      trunkPieces.push(piece)
    }

    addLivingFronds(frondBuf, table, frame, model, rng, baseX, baseY, baseZ)
    addDeadFronds(frondBuf, table, frame, model, rng, baseX, baseY, baseZ)
    addPalmCoconuts(model, rng, baseX, baseY, baseZ, coconuts)
    colliders.push(makeCollider(spec, model))
  })

  if (palms.includes(PALMS[0])) appendFallenCoconut(coconuts)

  const frondGeometry = new THREE.BufferGeometry()
  frondGeometry.setAttribute('position', new THREE.Float32BufferAttribute(frondBuf.positions, 3))
  frondGeometry.setAttribute('color', new THREE.Float32BufferAttribute(frondBuf.colors, 3))
  frondGeometry.setAttribute('aWind', new THREE.Float32BufferAttribute(frondBuf.winds, 1))
  frondGeometry.setAttribute('aPhase', new THREE.Float32BufferAttribute(frondBuf.phases, 1))
  frondGeometry.setIndex(new THREE.Uint32BufferAttribute(frondBuf.indices, 1))
  frondGeometry.computeVertexNormals()
  frondGeometry.computeBoundingSphere()

  const trunkGeometry = mergeIndexed(trunkPieces)
  for (const piece of trunkPieces) piece.dispose()

  const coconutProbe = createCoconutGeometry()
  const coconutTrianglesEach = coconutProbe.getIndex()!.count / 3
  coconutProbe.dispose()

  return {
    trunkGeometry,
    frondGeometry,
    coconuts,
    colliders,
    stats: {
      palms: palms.length,
      trunkTriangles,
      frondTriangles: frondBuf.indices.length / 3,
      coconutCount: coconuts.length,
      coconutTrianglesEach,
      fallenCoconut: { x: FALLEN_COCONUT.x, y: FALLEN_COCONUT.y, z: FALLEN_COCONUT.z },
    },
  }
}
