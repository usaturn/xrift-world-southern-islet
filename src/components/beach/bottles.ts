/**
 * Glass message bottles washed up on the beach.
 *
 * Glass uses MeshPhysicalMaterial without transmission: a tinted outer shell
 * (renderOrder 1.1) over a darker inner core (renderOrder 1.05), both below the
 * ocean's renderOrder 2 so shallow water overlays submerged bottles. Corks,
 * twine and a paper scroll share one opaque vertex-coloured material.
 *
 * Static bottles are merged into three meshes; two bottles (bottleSwash and
 * floatingBottle) are separate groups animated from the swash model.
 */
import * as THREE from 'three'
import { COLORS } from '../../constants.ts'
import { clamp, smoothstep } from '../../world/noise.ts'
import { createLatheGeometry, mergeGeometries } from '../../world/geometry.ts'
import { HERO } from '../../world/layout.ts'
import { SWASH_WET_EXTRA, swashLevelAt } from '../../world/swash.ts'
import { POOL, islandHeight } from '../../world/terrain.ts'
import {
  LAY_ON_SIDE,
  fixDegenerateNormals,
  tiltToward,
  type ContactShadowSpec,
  shoreTangent,
  shoreYaw,
  spotAt,
  terrainQuaternion,
  type Spot,
} from './scatter.ts'

type ShapeKey = 'b330' | 'b500' | 'bSmall' | 'bClear'
type GlassTint = 'green' | 'amber' | 'aqua' | 'clear'

interface BottleShape {
  height: number
  bodyRadius: number
  neckRadius: number
  bodyTop: number
  outer: [number, number][]
  core: [number, number][]
  neckTop: number
  corkRadius: number
  corkHeight: number
  twineRadius: number
}

function buildOuterProfile(H: number, R: number, n: number, bodyTop: number): { profile: [number, number][]; neckTop: number } {
  const shoulderEnd = bodyTop + (H - bodyTop) * 0.44
  const neckTop = H - 0.024
  const pts: [number, number][] = [
    [0, 0.005],
    [R * 0.7, 0.005],
    [R * 0.9, 0.0],
    [R, 0.013],
    [R, bodyTop * 0.55],
    [R * 0.992, bodyTop],
  ]
  for (let i = 1; i <= 4; i++) {
    const t = i / 5
    const rr = R + (n - R) * Math.pow(t, 1.3)
    pts.push([rr, bodyTop + (shoulderEnd - bodyTop) * t])
  }
  pts.push([n, shoulderEnd])
  pts.push([n, neckTop])
  // Reinforced lip ring.
  pts.push([n * 1.24, neckTop + 0.004])
  pts.push([n * 1.24, neckTop + 0.011])
  pts.push([n * 1.07, neckTop + 0.016])
  pts.push([n * 0.96, H])
  return { profile: pts, neckTop }
}

function buildCoreProfile(profile: [number, number][], H: number, neckTop: number, scale: number): [number, number][] {
  const inner = profile.slice(1, -4)
  const top = H - 0.03
  const bottom = 0.012
  const mapped: [number, number][] = [[0, bottom]]
  for (const [r, h] of inner) {
    const t = (h - 0.005) / Math.max(0.001, neckTop - 0.005)
    mapped.push([r * scale, bottom + (top - bottom) * clamp(t, 0, 1)])
  }
  mapped.push([0, top])
  return mapped
}

function buildShape(H: number, R: number, n: number, bodyTop: number): BottleShape {
  const { profile, neckTop } = buildOuterProfile(H, R, n, bodyTop)
  const core = buildCoreProfile(profile, H, neckTop, 0.84)
  return {
    height: H,
    bodyRadius: R,
    neckRadius: n,
    bodyTop,
    outer: profile,
    core,
    neckTop,
    corkRadius: n * 0.9,
    corkHeight: 0.038,
    twineRadius: n + 0.0028,
  }
}

const SHAPES: Record<ShapeKey, BottleShape> = {
  b330: buildShape(0.235, 0.033, 0.0128, 0.155),
  b500: buildShape(0.265, 0.034, 0.0132, 0.175),
  bSmall: buildShape(0.185, 0.028, 0.0115, 0.115),
  bClear: buildShape(0.225, 0.032, 0.0125, 0.148),
}

const TINTS: Record<GlassTint, string> = {
  green: COLORS.glassGreen,
  amber: COLORS.glassAmber,
  aqua: COLORS.glassAqua,
  clear: COLORS.glassClear,
}

function paint(geometry: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position')
  const arr = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    arr[i * 3] = color.r
    arr[i * 3 + 1] = color.g
    arr[i * 3 + 2] = color.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return geometry
}

interface BuiltBottle {
  outer: THREE.BufferGeometry
  core: THREE.BufferGeometry
  opaque: THREE.BufferGeometry
}

/** Build a bottle in local base-origin space with vertex colours applied. */
function buildBottleGeometry(shape: BottleShape, tint: GlassTint, withScroll: boolean): BuiltBottle {
  const glass = new THREE.Color(TINTS[tint])
  const coreColor = glass.clone().multiplyScalar(0.38)
  const corkCol = new THREE.Color(COLORS.cork)
  const twineCol = new THREE.Color('#8a7355')
  const paperCol = new THREE.Color(COLORS.paper)

  const outer = createLatheGeometry(shape.outer, 14)
  fixDegenerateNormals(outer, (_x, y) => [0, y < shape.height * 0.5 ? -1 : 1, 0])
  paint(outer, glass)
  const core = createLatheGeometry(shape.core, 12)
  fixDegenerateNormals(core, (_x, y) => [0, y < shape.height * 0.5 ? -1 : 1, 0])
  paint(core, coreColor)

  const opaqueParts: THREE.BufferGeometry[] = []

  const cork = new THREE.CylinderGeometry(shape.corkRadius * 0.94, shape.corkRadius, shape.corkHeight, 7, 1, false)
  cork.translate(0, shape.height - 0.036 + shape.corkHeight * 0.5, 0)
  paint(cork, corkCol)
  opaqueParts.push(cork)

  const twine = new THREE.TorusGeometry(shape.twineRadius, 0.0019, 4, 10)
  twine.rotateX(Math.PI / 2)
  twine.translate(0, shape.neckTop - 0.005, 0)
  paint(twine, twineCol)
  opaqueParts.push(twine)

  if (withScroll) {
    const scroll = new THREE.CylinderGeometry(0.0072, 0.0072, 0.072, 8, 1, false)
    scroll.rotateZ(0.22)
    scroll.rotateY(0.4)
    scroll.translate(0.006, shape.bodyTop * 0.55, -0.003)
    paint(scroll, paperCol)
    opaqueParts.push(scroll)
    const band = new THREE.TorusGeometry(0.0076, 0.0012, 4, 8)
    band.rotateX(Math.PI / 2)
    band.rotateZ(0.22)
    band.translate(0.006, shape.bodyTop * 0.55, -0.003)
    paint(band, twineCol)
    opaqueParts.push(band)
  }

  const opaque = mergeGeometries(opaqueParts)
  for (const part of opaqueParts) part.dispose()
  return { outer, core, opaque }
}

interface BottlePlacement {
  basePos: THREE.Vector3
  quaternion: THREE.Quaternion
}

function groundPoint(spot: Spot, normalOffset: number): THREE.Vector3 {
  return new THREE.Vector3(
    spot.x + spot.normal[0] * normalOffset,
    spot.y + spot.normal[1] * normalOffset,
    spot.z + spot.normal[2] * normalOffset,
  )
}

/** Place a lying bottle: `centre` is the world position of the bottle's midpoint. */
function lyingPlacement(spot: Spot, yaw: number, roll: number, centreOffset: number, halfLength: number): {
  placement: BottlePlacement
  centre: THREE.Vector3
  restQ: THREE.Quaternion
} {
  const rollQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), roll)
  const baseQ = LAY_ON_SIDE.clone().multiply(rollQ)
  const restQ = terrainQuaternion(spot, yaw, baseQ)
  const centre = groundPoint(spot, centreOffset)
  const axis = new THREE.Vector3(0, halfLength, 0).applyQuaternion(restQ)
  const basePos = centre.clone().sub(axis)
  return { placement: { basePos, quaternion: restQ }, centre, restQ }
}

function applyPlacement(geometry: THREE.BufferGeometry, p: BottlePlacement): THREE.BufferGeometry {
  geometry.applyMatrix4(new THREE.Matrix4().compose(p.basePos, p.quaternion, new THREE.Vector3(1, 1, 1)))
  return geometry
}

export interface BottleRuntime {
  swash: {
    group: THREE.Object3D
    restQ: THREE.Quaternion
    basePos: THREE.Vector3
    x: number
    z: number
    ground: number
  }
  floating: {
    group: THREE.Object3D
    restQ: THREE.Quaternion
    baseQuat: THREE.Quaternion
    x: number
    z: number
    ground: number
    tangentX: number
    tangentZ: number
    radialX: number
    radialZ: number
  }
}

export interface BottleBuild {
  group: THREE.Group
  shadows: ContactShadowSpec[]
  runtime: BottleRuntime
  disposal: { dispose(): void }[]
  stats: { bottles: number; triangles: number; drawCalls: number }
}

const Y_AXIS = new THREE.Vector3(0, 1, 0)
const X_AXIS = new THREE.Vector3(1, 0, 0)
const _qA = new THREE.Quaternion()
const _qB = new THREE.Quaternion()

/** Per-frame update for the two animated bottles (uses preallocated temporaries). */
export function updateBottles(runtime: BottleRuntime, t: number): void {
  // --- Swash bottle: rocks gently only while the run-up reaches it ----------
  {
    const s = runtime.swash
    const water = swashLevelAt(s.x, s.z, t)
    const reach = water + SWASH_WET_EXTRA * 2.0 - s.ground
    const damp = clamp(reach / 0.07, 0, 1)
    const angle = damp * (0.05 * Math.sin(t * 2.4 + 0.3) + 0.024 * Math.sin(t * 3.7 + 1.1))
    _qA.setFromAxisAngle(Y_AXIS, angle)
    s.group.quaternion.copy(s.restQ).multiply(_qA)
    s.group.position.copy(s.basePos)
    s.group.position.y += damp * 0.004 * (0.5 + 0.5 * Math.sin(t * 2.1))
  }

  // --- Floating bottle: lifted and rocked by each swash pulse ---------------
  {
    const f = runtime.floating
    const water = swashLevelAt(f.x, f.z, t)
    const y = Math.max(f.ground + 0.05, water + 0.02)
    const float = smoothstep(f.ground + 0.05, f.ground + 0.16, water)
    const driftT = float * 0.038 * Math.sin(t * 0.9 + 0.4)
    const driftR = float * 0.014 * Math.cos(t * 0.63 + 1.2)
    f.group.position.set(
      f.x + f.tangentX * driftT + f.radialX * driftR,
      y + float * 0.01 * (0.5 + 0.5 * Math.sin(t * 1.7)),
      f.z + f.tangentZ * driftT + f.radialZ * driftR,
    )
    const roll = float * (0.17 * Math.sin(t * 1.6) + 0.085 * Math.sin(t * 2.7 + 1.1))
    const pitch = float * 0.075 * Math.sin(t * 1.9 + 0.5)
    _qA.setFromAxisAngle(Y_AXIS, roll)
    _qB.setFromAxisAngle(X_AXIS, pitch)
    f.group.quaternion.copy(f.baseQuat).multiply(_qA).multiply(_qB)
  }
}

export function buildBottles(): BottleBuild {
  const disposal: { dispose(): void }[] = []
  const shadows: ContactShadowSpec[] = []
  const group = new THREE.Group()
  group.name = 'GlassBottles'

  const outerMaterial = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.68,
    roughness: 0.07,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    ior: 1.5,
    envMapIntensity: 1.7,
    depthWrite: true,
    side: THREE.FrontSide,
  })
  const coreMaterial = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.4,
    roughness: 0.12,
    metalness: 0,
    clearcoat: 0.8,
    clearcoatRoughness: 0.08,
    ior: 1.5,
    envMapIntensity: 1.0,
    depthWrite: true,
    side: THREE.FrontSide,
  })
  const opaqueMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0,
    side: THREE.DoubleSide,
  })
  disposal.push(outerMaterial, coreMaterial, opaqueMaterial)

  // --- Static bottles -------------------------------------------------------
  const staticOuter: THREE.BufferGeometry[] = []
  const staticCore: THREE.BufferGeometry[] = []
  const staticOpaque: THREE.BufferGeometry[] = []

  // 1. Upright green bottle near the palm roots, tilted 15°, base half buried.
  {
    const spot = spotAt(HERO.uprightBottle.x, HERO.uprightBottle.z)
    const shape = SHAPES.b330
    const built = buildBottleGeometry(shape, 'green', false)
    const tilt = tiltToward(-0.8, -0.6, (15 * Math.PI) / 180)
    const q = terrainQuaternion(spot, 0, tilt)
    const basePos = groundPoint(spot, -0.07)
    const p: BottlePlacement = { basePos, quaternion: q }
    staticOuter.push(applyPlacement(built.outer, p))
    staticCore.push(applyPlacement(built.core, p))
    staticOpaque.push(applyPlacement(built.opaque, p))
    shadows.push({ x: spot.x, z: spot.z, radius: 0.17 })
  }

  // 2. Amber bottle wedged among the pool-rim rocks, tilted 22° towards the pool.
  {
    const spot = spotAt(HERO.tidePoolBottle.x, HERO.tidePoolBottle.z)
    const built = buildBottleGeometry(SHAPES.b330, 'amber', false)
    const toPoolX = POOL.x - spot.x
    const toPoolZ = POOL.z - spot.z
    const tilt = tiltToward(toPoolX, toPoolZ, (22 * Math.PI) / 180)
    const q = terrainQuaternion(spot, 0, tilt)
    const basePos = groundPoint(spot, -0.06)
    const p: BottlePlacement = { basePos, quaternion: q }
    staticOuter.push(applyPlacement(built.outer, p))
    staticCore.push(applyPlacement(built.core, p))
    staticOpaque.push(applyPlacement(built.opaque, p))
    shadows.push({ x: spot.x, z: spot.z, radius: 0.17 })
  }

  // 3. Aqua 500ml bottle lying half buried in shallow water (~0.25 m deep).
  {
    const spot = spotAt(HERO.aquaBottle.x, HERO.aquaBottle.z)
    const shape = SHAPES.b500
    const built = buildBottleGeometry(shape, 'aqua', false)
    const yaw = shoreYaw(spot.theta) + 0.9
    const { placement } = lyingPlacement(spot, yaw, 0.18, shape.bodyRadius * 0.08, shape.height * 0.5)
    staticOuter.push(applyPlacement(built.outer, placement))
    staticCore.push(applyPlacement(built.core, placement))
    staticOpaque.push(applyPlacement(built.opaque, placement))
  }

  // 4. Clear bottle lying on dry sand in the east, with a paper message scroll inside.
  {
    const spot = spotAt(HERO.eastDryBottle.x, HERO.eastDryBottle.z)
    const shape = SHAPES.bClear
    const built = buildBottleGeometry(shape, 'clear', true)
    const yaw = shoreYaw(spot.theta) - 0.35
    const { placement } = lyingPlacement(spot, yaw, 0.24, shape.bodyRadius * 0.64, shape.height * 0.5)
    staticOuter.push(applyPlacement(built.outer, placement))
    staticCore.push(applyPlacement(built.core, placement))
    staticOpaque.push(applyPlacement(built.opaque, placement))
    shadows.push({ x: spot.x, z: spot.z, radius: 0.25 })
  }

  // 5. Small amber bottle lying on the wrack line in the west.
  {
    const spot = spotAt(HERO.westAmberBottle.x, HERO.westAmberBottle.z)
    const shape = SHAPES.bSmall
    const built = buildBottleGeometry(shape, 'amber', false)
    const yaw = shoreYaw(spot.theta) + 0.4
    const { placement } = lyingPlacement(spot, yaw, 0.3, shape.bodyRadius * 0.62, shape.height * 0.5)
    staticOuter.push(applyPlacement(built.outer, placement))
    staticCore.push(applyPlacement(built.core, placement))
    staticOpaque.push(applyPlacement(built.opaque, placement))
    shadows.push({ x: spot.x, z: spot.z, radius: 0.18 })
  }

  const staticOuterGeometry = mergeGeometries(staticOuter)
  const staticCoreGeometry = mergeGeometries(staticCore)
  const staticOpaqueGeometry = mergeGeometries(staticOpaque)
  for (const g of [...staticOuter, ...staticCore, ...staticOpaque]) g.dispose()
  disposal.push(staticOuterGeometry, staticCoreGeometry, staticOpaqueGeometry)

  const staticOuterMesh = new THREE.Mesh(staticOuterGeometry, outerMaterial)
  staticOuterMesh.name = 'BottleGlassStatic'
  staticOuterMesh.renderOrder = 1.1
  staticOuterMesh.castShadow = true
  staticOuterMesh.receiveShadow = true
  const staticCoreMesh = new THREE.Mesh(staticCoreGeometry, coreMaterial)
  staticCoreMesh.name = 'BottleCoreStatic'
  staticCoreMesh.renderOrder = 1.05
  const staticOpaqueMesh = new THREE.Mesh(staticOpaqueGeometry, opaqueMaterial)
  staticOpaqueMesh.name = 'BottleCorkStatic'
  staticOpaqueMesh.castShadow = true
  staticOpaqueMesh.receiveShadow = true
  group.add(staticCoreMesh, staticOuterMesh, staticOpaqueMesh)

  // --- Animated bottles -----------------------------------------------------
  const makeAnimatedBottle = (
    name: string,
    shape: BottleShape,
    tint: GlassTint,
  ): { inner: THREE.Group } => {
    const built = buildBottleGeometry(shape, tint, false)
    const recenter = new THREE.Matrix4().makeTranslation(0, -shape.height * 0.5, 0)
    built.outer.applyMatrix4(recenter)
    built.core.applyMatrix4(recenter)
    built.opaque.applyMatrix4(recenter)
    disposal.push(built.outer, built.core, built.opaque)
    const inner = new THREE.Group()
    inner.name = name
    const outerMesh = new THREE.Mesh(built.outer, outerMaterial)
    outerMesh.renderOrder = 1.1
    outerMesh.castShadow = true
    outerMesh.receiveShadow = true
    const coreMesh = new THREE.Mesh(built.core, coreMaterial)
    coreMesh.renderOrder = 1.05
    const opaqueMesh = new THREE.Mesh(built.opaque, opaqueMaterial)
    opaqueMesh.castShadow = true
    opaqueMesh.receiveShadow = true
    outerMesh.frustumCulled = false
    coreMesh.frustumCulled = false
    opaqueMesh.frustumCulled = false
    inner.add(coreMesh, outerMesh, opaqueMesh)
    return { inner }
  }

  // 6. Green bottle on the swash / wrack line; rocks only when waves reach it.
  const swashShape = SHAPES.b330
  const swashSpot = spotAt(HERO.bottleSwash.x, HERO.bottleSwash.z)
  const swashYaw = shoreYaw(swashSpot.theta) + 0.55
  const swashLying = lyingPlacement(swashSpot, swashYaw, 0.35, swashShape.bodyRadius * 0.62 + 0.003, swashShape.height * 0.5)
  const { inner: swashGroup } = makeAnimatedBottle('BottleSwash', swashShape, 'green')
  swashGroup.position.copy(swashLying.centre)
  swashGroup.quaternion.copy(swashLying.restQ)
  group.add(swashGroup)
  shadows.push({ x: swashSpot.x, z: swashSpot.z, radius: 0.22 })

  // 7. Floating green bottle that bobs with the swash and rests when the water recedes.
  const floatShape = SHAPES.b330
  const floatSpot = spotAt(HERO.floatingBottle.x, HERO.floatingBottle.z)
  const floatGround = islandHeight(floatSpot.x, floatSpot.z)
  const floatYaw = shoreYaw(floatSpot.theta) + 0.22
  const rollQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.42)
  const floatQ = terrainQuaternion(floatSpot, floatYaw, LAY_ON_SIDE.clone().multiply(rollQ))
  const floatRestCentre = new THREE.Vector3(floatSpot.x, floatGround + 0.05, floatSpot.z)
  const { inner: floatGroup } = makeAnimatedBottle('BottleFloating', floatShape, 'green')
  floatGroup.position.copy(floatRestCentre)
  floatGroup.quaternion.copy(floatQ)
  group.add(floatGroup)

  const [tanX, tanZ] = shoreTangent(floatSpot.theta)
  const runtime: BottleRuntime = {
    swash: {
      group: swashGroup,
      restQ: swashLying.restQ.clone(),
      basePos: swashLying.centre.clone(),
      x: swashSpot.x,
      z: swashSpot.z,
      ground: swashSpot.y,
    },
    floating: {
      group: floatGroup,
      restQ: floatQ.clone(),
      baseQuat: floatQ.clone(),
      x: floatSpot.x,
      z: floatSpot.z,
      ground: floatGround,
      tangentX: tanX,
      tangentZ: tanZ,
      radialX: Math.cos(floatSpot.theta),
      radialZ: Math.sin(floatSpot.theta),
    },
  }

  let triangles = 0
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.isMesh && mesh.geometry) {
      const g = mesh.geometry as THREE.BufferGeometry
      triangles += g.getIndex() ? g.getIndex()!.count / 3 : g.getAttribute('position').count / 3
    }
  })

  return {
    group,
    shadows,
    runtime,
    disposal,
    stats: { bottles: 7, triangles, drawCalls: 9 },
  }
}
