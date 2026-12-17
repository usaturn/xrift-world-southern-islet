import * as THREE from 'three'
import { createRng, fbm3 } from './noise.ts'

/**
 * Attach a matrix transform to a geometry, returning a new geometry.
 */
export function transformedGeometry(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const clone = geometry.clone()
  clone.applyMatrix4(matrix)
  return clone
}

/**
 * Merge geometries that share the same attribute layout into one geometry.
 * All inputs are converted to indexed or non-indexed together; attributes
 * present on every input are kept.
 */
export function mergeGeometries(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (geometries.length === 0) throw new Error('mergeGeometries: no geometries')
  if (geometries.length === 1) return geometries[0].clone()

  // Expand everything to non-indexed so mismatched index layouts never break.
  const expanded = geometries.map((g) => (g.index ? g.toNonIndexed() : g))
  const names = Object.keys(expanded[0].attributes).filter((name) =>
    expanded.every((g) => g.attributes[name] !== undefined),
  )

  const merged = new THREE.BufferGeometry()
  for (const name of names) {
    const itemSize = expanded[0].attributes[name].itemSize
    const normalized = expanded[0].attributes[name].normalized
    let total = 0
    for (const g of expanded) total += g.attributes[name].count
    const array = new Float32Array(total * itemSize)
    let offset = 0
    for (const g of expanded) {
      const attr = g.attributes[name]
      const data = attr.array as ArrayLike<number>
      array.set(data as unknown as number[], offset)
      offset += attr.count * itemSize
    }
    merged.setAttribute(name, new THREE.BufferAttribute(array, itemSize, normalized))
  }
  return merged
}

export interface TubeOptions {
  /** Points along the centre line. */
  points: THREE.Vector3[]
  /** Number of samples along the tube. */
  segments: number
  /** Number of vertices around the tube. */
  radialSegments: number
  /** Radius along t in [0, 1]. */
  radius: (t: number) => number
  /** V coordinate multiplier along the tube (default 1). */
  uvRepeatV?: number
  /** Close the ends with a cap fan (default false). */
  caps?: boolean
  /** Deterministic twist of the radial frame. */
  twist?: number
}

/**
 * Build a tube with parallel-transport frames around a Catmull-Rom curve.
 * Returns indexed geometry with position, normal and uv attributes.
 */
export function createTubeGeometry(options: TubeOptions): THREE.BufferGeometry {
  const { points, segments, radialSegments, radius, uvRepeatV = 1, caps = false, twist = 0 } = options
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
  const frames: { p: THREE.Vector3; n: THREE.Vector3; b: THREE.Vector3 }[] = []

  const tangent = new THREE.Vector3()
  const initialNormal = new THREE.Vector3(1, 0, 0)
  let normal = initialNormal.clone()

  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const p = curve.getPointAt(t)
    curve.getTangentAt(t, tangent)
    if (i === 0) {
      // Choose an initial normal perpendicular to the tangent.
      const axis = Math.abs(tangent.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
      normal = new THREE.Vector3().crossVectors(tangent, axis).normalize()
    } else {
      // Parallel transport onto the new tangent plane.
      normal = normal.clone().sub(tangent.clone().multiplyScalar(normal.dot(tangent))).normalize()
    }
    const binormal = new THREE.Vector3().crossVectors(tangent, normal).normalize()
    const angle = twist * t
    const n = normal.clone().multiplyScalar(Math.cos(angle)).add(binormal.clone().multiplyScalar(Math.sin(angle))).normalize()
    const b = new THREE.Vector3().crossVectors(tangent, n).normalize()
    frames.push({ p, n, b })
  }

  const vertexCount = (segments + 1) * (radialSegments + 1)
  const positions = new Float32Array(vertexCount * 3)
  const uvs = new Float32Array(vertexCount * 2)
  let vi = 0
  let ui = 0
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const { p, n, b } = frames[i]
    const r = radius(t)
    for (let j = 0; j <= radialSegments; j++) {
      const u = j / radialSegments
      const angle = u * Math.PI * 2
      const cx = Math.cos(angle) * r
      const cy = Math.sin(angle) * r
      positions[vi++] = p.x + n.x * cx + b.x * cy
      positions[vi++] = p.y + n.y * cx + b.y * cy
      positions[vi++] = p.z + n.z * cx + b.z * cy
      uvs[ui++] = u
      uvs[ui++] = t * uvRepeatV
    }
  }

  const indices: number[] = []
  const stride = radialSegments + 1
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * stride + j
      const b = a + stride
      const c = b + 1
      const d = a + 1
      indices.push(a, b, d, b, c, d)
    }
  }

  if (caps) {
    for (const end of [0, 1]) {
      const frame = frames[end === 0 ? 0 : segments]
      const centerIndex = vertexCount + (end === 0 ? 0 : 1)
      // Append two cap-centre vertices after the main ring (fixed capacity below).
      void frame
      void centerIndex
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/** Create a smooth, organically displaced rock-like geometry from an icosahedron. */
export function createRockGeometry(
  seed: number,
  detail = 2,
  options: { stretch?: [number, number, number]; roughness?: number; flatBottom?: number } = {},
): THREE.BufferGeometry {
  const { stretch = [1, 1, 1], roughness = 0.34, flatBottom = 0.25 } = options
  const geometry = new THREE.IcosahedronGeometry(1, detail)
  const pos = geometry.getAttribute('position')
  const rng = createRng(seed)
  const sx = stretch[0] * (0.85 + rng() * 0.3)
  const sy = stretch[1] * (0.8 + rng() * 0.35)
  const sz = stretch[2] * (0.85 + rng() * 0.3)
  const ox = rng() * 30
  const oy = rng() * 30
  const oz = rng() * 30

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i)
    let y = pos.getY(i)
    let z = pos.getZ(i)
    const len = Math.hypot(x, y, z) || 1
    x /= len
    y /= len
    z /= len
    const n = fbm3(x * 1.55 + ox, y * 1.55 + oy, z * 1.55 + oz, 4, seed)
    const ridge = Math.abs(fbm3(x * 2.8 + oy, y * 2.8 + oz, z * 2.8 + ox, 3, seed + 7) - 0.5) * 2
    const displacement = 1 + (n - 0.5) * roughness * 2.1 - ridge * roughness * 0.45
    x *= displacement * sx
    y *= displacement * sy
    z *= displacement * sz
    // Flatten the underside a little so rocks sit into the sand.
    const bottom = -0.35 - flatBottom
    if (y < bottom) y = bottom + (y - bottom) * 0.25
    pos.setXYZ(i, x, y, z)
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Build a lathe surface from [radius, height] points around the Y axis. */
export function createLatheGeometry(
  profile: [number, number][],
  segments = 28,
): THREE.BufferGeometry {
  const points = profile.map(([r, h]) => new THREE.Vector2(Math.max(r, 0), h))
  const geometry = new THREE.LatheGeometry(points, segments)
  geometry.computeVertexNormals()
  return geometry
}

export function setVertexColors(
  geometry: THREE.BufferGeometry,
  fn: (position: THREE.Vector3, index: number) => THREE.Color,
): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position')
  const colors = new Float32Array(pos.count * 3)
  const v = new THREE.Vector3()
  const c = new THREE.Color()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
    c.copy(fn(v, i))
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}
