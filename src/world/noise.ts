/**
 * Deterministic noise, RNG and math helpers shared by the procedural island.
 * Every generator in the world uses these so the layout is identical on every device.
 */

export type Rng = () => number

/** Small fast deterministic PRNG (mulberry32). */
export function createRng(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

export function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * t * (t * (t * 6 - 15) + 10)
}

export function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** Deterministic 2D hash in [0, 1). */
export function hash2(ix: number, iy: number, seed = 0): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1274126177)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h = Math.imul(h ^ (h >>> 16), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Deterministic 3D hash in [0, 1). */
export function hash3(ix: number, iy: number, iz: number, seed = 0): number {
  let h =
    Math.imul(ix | 0, 374761393) ^
    Math.imul(iy | 0, 668265263) ^
    Math.imul(iz | 0, 2147483647) ^
    Math.imul(seed | 0, 1274126177)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h = Math.imul(h ^ (h >>> 16), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth value noise in [0, 1]. */
export function valueNoise2(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = fade(x - ix)
  const fy = fade(y - iy)
  const a = hash2(ix, iy, seed)
  const b = hash2(ix + 1, iy, seed)
  const c = hash2(ix, iy + 1, seed)
  const d = hash2(ix + 1, iy + 1, seed)
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy)
}

/** Fractal value noise in [0, 1]. */
export function fbm2(x: number, y: number, octaves = 4, seed = 0, lacunarity = 2.03, gain = 0.5): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let px = x
  let py = y
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(px, py, seed + i * 131)
    norm += amp
    px = px * lacunarity + 17.17
    py = py * lacunarity - 9.41
    amp *= gain
  }
  return sum / norm
}

/** Ridged fractal noise in [0, 1], sharp crests at 1. */
export function ridge2(x: number, y: number, octaves = 4, seed = 0): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let px = x
  let py = y
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise2(px, py, seed + i * 197) * 2 - 1)
    sum += amp * n * n
    norm += amp
    px = px * 2.07 + 5.3
    py = py * 2.07 - 3.7
    amp *= 0.5
  }
  return sum / norm
}

export function valueNoise3(x: number, y: number, z: number, seed = 0): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = fade(x - ix)
  const fy = fade(y - iy)
  const fz = fade(z - iz)
  const n000 = hash3(ix, iy, iz, seed)
  const n100 = hash3(ix + 1, iy, iz, seed)
  const n010 = hash3(ix, iy + 1, iz, seed)
  const n110 = hash3(ix + 1, iy + 1, iz, seed)
  const n001 = hash3(ix, iy, iz + 1, seed)
  const n101 = hash3(ix + 1, iy, iz + 1, seed)
  const n011 = hash3(ix, iy + 1, iz + 1, seed)
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed)
  const nx00 = lerp(n000, n100, fx)
  const nx10 = lerp(n010, n110, fx)
  const nx01 = lerp(n001, n101, fx)
  const nx11 = lerp(n011, n111, fx)
  return lerp(lerp(nx00, nx10, fy), lerp(nx01, nx11, fy), fz)
}

export function fbm3(
  x: number,
  y: number,
  z: number,
  octaves = 4,
  seed = 0,
  lacunarity = 2.03,
  gain = 0.5,
): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let px = x
  let py = y
  let pz = z
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise3(px, py, pz, seed + i * 151)
    norm += amp
    px = px * lacunarity + 11.3
    py = py * lacunarity - 7.7
    pz = pz * lacunarity + 3.9
    amp *= gain
  }
  return sum / norm
}

/** Uniform random in [min, max). */
export function randRange(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng()
}

/** Approximately normal random number (mean 0, stddev 1). */
export function randNormal(rng: Rng): number {
  return (rng() + rng() + rng() + rng() - 2) * 1.224744871391589
}

export function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))]
}

export const TAU = Math.PI * 2
export const DEG2RAD = Math.PI / 180
