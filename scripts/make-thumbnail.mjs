// Deterministic 1280x720 thumbnail generator for the island world.
// Pure Node built-ins (node:fs, node:zlib, node:crypto): no external packages,
// no network, no canvas. Run with: node scripts/make-thumbnail.mjs
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const W = 1280
const H = 720
const HORIZON = 300
const SUN_X = 408
const SUN_Y = 122

// ---------------------------------------------------------------------------
// Deterministic RNG and noise
// ---------------------------------------------------------------------------

function createRng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hash2(ix, iy, seed = 0) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1274126177)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h = Math.imul(h ^ (h >>> 16), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function valueNoise2(x, y, seed = 0) {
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

function fbm2(x, y, octaves = 4, seed = 0, lacunarity = 2.03, gain = 0.5) {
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

// ---------------------------------------------------------------------------
// Math and colour helpers
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function lerp(a, b, t) {
  return a + (b - a) * t
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

function gauss(x, sigma) {
  const t = x / sigma
  return Math.exp(-0.5 * t * t)
}

function mix3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function gradient(stops, v) {
  if (v <= stops[0][0]) return stops[0][1].slice()
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [t0, c0] = stops[i - 1]
      const [t1, c1] = stops[i]
      return mix3(c0, c1, (v - t0) / (t1 - t0))
    }
  }
  return stops[stops.length - 1][1].slice()
}

// ---------------------------------------------------------------------------
// Framebuffer
// ---------------------------------------------------------------------------

const buf = new Float32Array(W * H * 3)

function blend(x, y, color, alpha) {
  if (x < 0 || y < 0 || x >= W || y >= H || alpha <= 0) return
  const i = (y * W + x) * 3
  const a = alpha > 1 ? 1 : alpha
  buf[i] += (color[0] - buf[i]) * a
  buf[i + 1] += (color[1] - buf[i + 1]) * a
  buf[i + 2] += (color[2] - buf[i + 2]) * a
}

// ---------------------------------------------------------------------------
// Scene geometry (shoreline, palms)
// ---------------------------------------------------------------------------

function shoreBaseY(x) {
  const u = x / W
  const arc = Math.sin(Math.PI * clamp(u * 1.02 + 0.01, 0, 1))
  return 506 - 62 * arc + 26 * u * u + 7 * Math.sin(u * 9.0 + 0.6)
}

const shoreY = new Float32Array(W)
const wetWidth = new Float32Array(W)
for (let x = 0; x < W; x++) {
  shoreY[x] =
    shoreBaseY(x) +
    4.5 * Math.sin(x * 0.019 + 1.1) +
    2.2 * Math.sin(x * 0.047 - 0.6) +
    10 * (valueNoise2(x * 0.004, 3.7, 91) - 0.5)
  wetWidth[x] = Math.max(
    12,
    24 + 14 * (valueNoise2(x * 0.006, 1.4, 73) - 0.5) * 2 + 5 * Math.sin(x * 0.035 + 0.5),
  )
}

const PALMS = [
  // Young palm on the left of the grove.
  {
    baseX: 902,
    baseY: 612,
    topX: 870,
    topY: 364,
    height: 248,
    baseR: 8.4,
    topR: 4.4,
    frondLen: 72,
    frondCount: 11,
    bend: 0.1,
    seed: 0x4101,
  },
  // Hero palm leaning out over the cove.
  {
    baseX: 1008,
    baseY: 634,
    topX: 904,
    topY: 246,
    height: 388,
    baseR: 13.6,
    topR: 6.6,
    frondLen: 118,
    frondCount: 14,
    bend: 0.13,
    seed: 0x4102,
  },
  // Tallest palm in the middle of the group.
  {
    baseX: 1136,
    baseY: 650,
    topX: 1088,
    topY: 204,
    height: 446,
    baseR: 15.0,
    topR: 7.0,
    frondLen: 128,
    frondCount: 15,
    bend: 0.1,
    seed: 0x4103,
  },
  // Right-hand palm leaning towards the edge of the frame.
  {
    baseX: 1222,
    baseY: 618,
    topX: 1258,
    topY: 294,
    height: 324,
    baseR: 12.4,
    topR: 6.0,
    frondLen: 106,
    frondCount: 13,
    bend: 0.12,
    seed: 0x4104,
  },
]

const palmShadows = []
for (const palm of PALMS) {
  const ux = 0.895
  const uy = 0.445
  const s = palm.height
  palmShadows.push({
    cx: palm.baseX + ux * s * 0.19,
    cy: palm.baseY + uy * s * 0.14,
    ux,
    uy,
    a: s * 0.32,
    b: 12 + s * 0.05,
    strength: 0.44,
  })
  palmShadows.push({
    cx: palm.baseX + ux * s * 0.46,
    cy: palm.baseY + uy * s * 0.34,
    ux,
    uy,
    a: s * 0.22,
    b: s * 0.12,
    strength: 0.24,
  })
}

// ---------------------------------------------------------------------------
// Base pass: sky, ocean, shore, sand, foam
// ---------------------------------------------------------------------------

const skyStops = [
  [0.0, [0.035, 0.19, 0.48]],
  [0.3, [0.075, 0.32, 0.66]],
  [0.62, [0.2, 0.52, 0.83]],
  [0.84, [0.58, 0.78, 0.9]],
  [1.0, [0.8, 0.9, 0.948]],
]

const oceanStops = [
  [0, [0.8, 0.9, 0.948]],
  [25, [0.68, 0.85, 0.91]],
  [60, [0.36, 0.69, 0.84]],
  [100, [0.13, 0.55, 0.75]],
  [150, [0.06, 0.46, 0.69]],
  [235, [0.035, 0.34, 0.59]],
]

function renderSky() {
  for (let y = 0; y < HORIZON + 4; y++) {
    for (let x = 0; x < W; x++) {
      const t = clamp01(y / HORIZON)
      let col = gradient(skyStops, t)

      // Warmer, brighter sky towards the sun and the horizon.
      const warm = gauss(x - SUN_X, 460) * (0.25 + 0.75 * t)
      col = mix3(col, [1.0, 0.93, 0.82], warm * 0.16)

      const dx = x - SUN_X
      const dy = y - SUN_Y
      const dist = Math.sqrt(dx * dx + dy * dy)
      const glowWide = Math.exp(-dist / 175)
      const glowMid = gauss(dist, 60)
      const glowCore = gauss(dist, 17)
      const disc = 1 - smoothstep(12.5, 18, dist)

      col = mix3(col, [1.0, 0.95, 0.84], clamp01(glowWide * 0.34 + glowMid * 0.46))
      col = mix3(col, [1.0, 0.975, 0.9], clamp01(glowCore * 0.7 + disc * 0.9))

      const i = (y * W + x) * 3
      buf[i] = col[0]
      buf[i + 1] = col[1]
      buf[i + 2] = col[2]
    }
  }
}

function renderOceanAndSand() {
  const halfDry = [0.56, 0.48, 0.37]
  const wetCol = [0.27, 0.235, 0.2]
  const deepWet = [0.185, 0.16, 0.14]
  const sheenCol = [0.56, 0.64, 0.69]
  const foamCol = [0.955, 0.988, 0.985]

  for (let y = HORIZON; y < H; y++) {
    const dpx = y - HORIZON
    const persp = dpx / (dpx + 60)
    const ny = dpx * (0.28 / (0.18 + persp))
    const horizonBlend = 1 - smoothstep(0, 30, dpx)

    for (let x = 0; x < W; x++) {
      const shore = shoreY[x]
      const f = y - shore // > 0 on sand, < 0 in water

      if (f < 0) {
        // ---------------- ocean / lagoon ----------------
        const edge = -f
        let col = gradient(oceanStops, dpx)

        // Perspective-compressed wave streaks.
        const streak = fbm2(x * 0.0085 + 2.3, ny * 0.12 + 0.7, 3, 57)
        const waveAmt = 0.42 + 0.58 * persp
        col[0] += (streak - 0.5) * 0.12 * waveAmt
        col[1] += (streak - 0.5) * 0.13 * waveAmt
        col[2] += (streak - 0.5) * 0.12 * waveAmt

        // Long, soft swell bands.
        const swell = Math.sin(dpx * (0.42 / (0.35 + persp)) + x * 0.004 + streak * 4.5)
        const swellAmt = swell * 0.016 * smoothstep(20, 70, dpx)
        col[0] += swellAmt
        col[1] += swellAmt * 1.05
        col[2] += swellAmt

        // Soft horizon haze.
        if (horizonBlend > 0) col = mix3(col, [0.8, 0.9, 0.948], horizonBlend * 0.7)

        // Sun glitter path below the sun.
        const glintCol = SUN_X + dpx * 0.05
        const gx = (x - glintCol) / (22 + dpx * 0.42)
        const glintMask = Math.exp(-gx * gx * 2.2)
        if (glintMask > 0.01) {
          const glintNoise = fbm2(x * 0.11, y * 0.35, 2, 149)
          const glint = glintMask * smoothstep(0.52, 0.72, glintNoise) * (0.3 + 0.4 * persp)
          col[0] += 0.8 * glint
          col[1] += 0.72 * glint
          col[2] += 0.52 * glint
        }

        // Sparse, soft whitecaps stretched along the swell.
        const capField =
          valueNoise2(x * 0.006 + 3.1, ny * 0.95 + 5.0, 121) * 0.6 +
          fbm2(x * 0.016 - 1.7, ny * 1.35 + 0.4, 2, 123) * 0.4
        const cap = smoothstep(0.66, 0.8, capField) * smoothstep(0.12, 0.45, persp)
        if (cap > 0.01) col = mix3(col, foamCol, cap * 0.24 * (1 - smoothstep(0.72, 1, persp) * 0.35))

        // Turquoise shallows over the sand shelf.
        const shallow = 1 - smoothstep(4, 112, edge)
        if (shallow > 0.001) {
          const aqua = 1 - smoothstep(0, 34, edge)
          const tcol = mix3([0.15, 0.62, 0.72], [0.4, 0.85, 0.83], clamp01(aqua * 0.85 + 0.15))
          const ca = fbm2(x * 0.035 + 1.0, y * 0.09, 3, 141)
          col = mix3(col, tcol, shallow * 0.92)
          col[0] += (ca - 0.5) * 0.1 * shallow
          col[1] += (ca - 0.5) * 0.08 * shallow
          col[2] += (ca - 0.5) * 0.05 * shallow

          // Pale sand showing through the very shallow water.
          const sandShow = (1 - smoothstep(0, 17, edge)) * 0.42
          col = mix3(col, [0.73, 0.75, 0.65], sandShow)
        }

        // Foam ribbon riding at the waterline.
        const patch = clamp01(
          fbm2(x * 0.016 + 0.5, 0.3, 3, 113) * 0.7 + fbm2(x * 0.04 - 2.1, 1.7, 3, 181) * 0.3,
        )
        const presence = smoothstep(0.3, 0.58, patch)
        const ribbonWave = 2.2 * Math.sin(x * 0.031 + 0.4)
        const ribbonWidth = 5.4 + 3.4 * valueNoise2(x * 0.05, 0.9, 183)
        const ribbon = (1 - smoothstep(0, ribbonWidth, Math.abs(f + 2.2 + ribbonWave))) * presence
        const lace = fbm2(x * 0.06 + 1.3, y * 0.16 - 0.8, 3, 131)
        const foamA = clamp01(ribbon * (0.55 + 0.75 * lace)) * 0.93
        if (foamA > 0.004) col = mix3(col, foamCol, foamA)

        // Secondary breaking wave further out with a broken, foamy crest.
        const off1 = 46 + 12 * Math.sin(x * 0.017 + 0.4) + 12 * (fbm2(x * 0.005, 2.0, 2, 191) - 0.5)
        const offPresence = smoothstep(0.4, 0.68, fbm2(x * 0.013 + 4.0, 0.8, 3, 193))
        const offBreak = 0.35 + 0.65 * valueNoise2(x * 0.075, 3.0, 195)
        const offFoam =
          (1 - smoothstep(0, 5.2, Math.abs(edge - off1))) * offPresence * offBreak * 0.46
        if (offFoam > 0.004) col = mix3(col, foamCol, offFoam)
        const off2 = 88 + 16 * Math.sin(x * 0.011 - 0.9) + 12 * (fbm2(x * 0.006, 5.0, 2, 197) - 0.5)
        const off2Presence = smoothstep(0.46, 0.72, fbm2(x * 0.01 + 9.0, 3.1, 3, 199))
        const off2Foam = (1 - smoothstep(0, 4.2, Math.abs(edge - off2))) * off2Presence * 0.27
        if (off2Foam > 0.004) col = mix3(col, foamCol, off2Foam)

        const i = (y * W + x) * 3
        buf[i] = col[0]
        buf[i + 1] = col[1]
        buf[i + 2] = col[2]
      } else {
        // ---------------- sand / wet band ----------------
        const s = f
        const wetNoise =
          (fbm2(x * 0.022 + 3.2, y * 0.02 + 1.1, 3, 97) - 0.5) * 20 +
          (fbm2(x * 0.07, y * 0.07, 2, 99) - 0.5) * 7
        const wetEdge = wetWidth[x] + wetNoise
        const wet = 1 - smoothstep(wetEdge - 7, wetEdge + 5, s)
        const damp = 1 - smoothstep(wetEdge + 1, wetEdge + 34, s)

        const macro = fbm2(x * 0.006 + 5.1, y * 0.009 - 2.3, 4, 83)
        const mid = fbm2(x * 0.021 - 1.7, y * 0.03 + 4.2, 3, 107)
        const fine = fbm2(x * 0.16 + 2.4, y * 0.24 - 1.3, 3, 17)
        let col = mix3(
          [0.85, 0.78, 0.62],
          [0.94, 0.87, 0.715],
          clamp01(0.22 + macro * 1.05 + (mid - 0.5) * 0.32),
        )

        // Gentle ripples running parallel to the shore.
        const rippleField = Math.sin(
          s * 0.3 + x * 0.009 + (fbm2(x * 0.02, y * 0.02, 2, 151) - 0.5) * 5.0,
        )
        const rippleAmt = rippleField * 0.016 * smoothstep(14, 75, s)
        col[0] += rippleAmt
        col[1] += rippleAmt * 0.95
        col[2] += rippleAmt * 0.82

        // Fine coral-sand variation, stronger in the foreground.
        const fineAmt = (fine - 0.5) * 0.075 * smoothstep(18, 110, s)
        col[0] += fineAmt
        col[1] += fineAmt * 0.93
        col[2] += fineAmt * 0.8

        // Warm foreground depth.
        const frontShade = smoothstep(590, 720, y) * 0.16
        col = mix3(col, [0.8, 0.71, 0.55], frontShade)

        // Palm shadows on the dry sand.
        let shade = 0
        for (const sh of palmShadows) {
          const rx = x - sh.cx
          const ry = y - sh.cy
          const u = (rx * sh.ux + ry * sh.uy) / sh.a
          const v = (-rx * sh.uy + ry * sh.ux) / sh.b
          const d2 = u * u + v * v
          if (d2 < 3.4) shade += sh.strength * Math.exp(-d2 * 1.4)
        }
        if (shade > 0.002) {
          const shadowAmt = clamp01(shade) * (1 - wet * 0.8)
          col = mix3(col, [0.3, 0.27, 0.25], shadowAmt * 0.72)
        }

        // Damp sand -> wet sand -> dark waterline.
        col = mix3(col, halfDry, damp * 0.55)
        col = mix3(col, wetCol, wet * 0.9)
        col = mix3(col, deepWet, (1 - smoothstep(0, 12, s)) * 0.6)

        // Wet sheen reflecting the sky.
        if (wet > 0.01) {
          const sheenNoise = fbm2(x * 0.02, y * 0.11, 3, 163)
          const sheen = (1 - smoothstep(0, 24, s)) * smoothstep(0.36, 0.68, sheenNoise)
          col = mix3(col, sheenCol, sheen * 0.6 * wet)
        }

        // Thin swash line and bubbles washing onto the sand.
        const edgeLine = (1 - smoothstep(0, 2.4, Math.abs(f - 0.6))) * 0.55
        const lace2 = fbm2(x * 0.06 + 1.3, y * 0.16 - 0.8, 3, 131)
        const wash =
          f < 13 ? (1 - smoothstep(0, 13, Math.abs(f - 3.5))) * smoothstep(0.52, 0.72, lace2) * 0.55 : 0
        const topFoam = clamp01(edgeLine + wash)
        if (topFoam > 0.004) col = mix3(col, foamCol, topFoam)

        const i = (y * W + x) * 3
        buf[i] = col[0]
        buf[i + 1] = col[1]
        buf[i + 2] = col[2]
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Clouds (puff clusters with fractal edge erosion)
// ---------------------------------------------------------------------------

function makeCloudCluster(def, rng) {
  const { cx, baseY, width, height, seed, haze = 0, towers = 3 } = def
  const puffs = []

  // Keep puffs large enough that low clouds merge into soft banks, not rows of balls.
  const minPuff = Math.max(height * 0.27, 24)

  // Base mass: wide, rounded billows sitting just above the flat base.
  const baseCount = Math.round(7 + width / 48)
  for (let i = 0; i < baseCount; i++) {
    const u = (i + 0.5) / baseCount - 0.5
    const px = cx + u * width * (0.88 + (rng() - 0.5) * 0.1)
    const py = baseY - height * (0.12 + rng() * 0.09)
    const pr = Math.max(
      height * (0.22 + 0.14 * (1 - Math.abs(u) * 1.5)) * (0.85 + rng() * 0.35),
      minPuff,
    )
    puffs.push([px, py, pr])
  }

  // Billowing towers create the irregular cumulus crown.
  for (let t = 0; t < towers; t++) {
    const tu = towers === 1 ? 0 : (t / (towers - 1) - 0.5) * 1.4 + (rng() - 0.5) * 0.2
    const towerX = cx + tu * width * 0.27
    const towerH = height * (0.55 + rng() * 0.48) * (1 - Math.abs(tu) * 0.16)
    const steps = 5
    for (let s = 0; s < steps; s++) {
      const sv = s / (steps - 1)
      const px = towerX + (rng() - 0.5) * width * 0.12 * sv
      const py = baseY - towerH * (0.26 + 0.66 * sv)
      const pr = Math.max(height * (0.27 - 0.07 * sv) * (0.85 + rng() * 0.32), minPuff * (1 - 0.28 * sv))
      puffs.push([px, py, pr])
    }
  }

  // Mid fillers bridge the towers so the silhouette reads as one cloud.
  const fillers = Math.round(towers * 2.4)
  for (let i = 0; i < fillers; i++) {
    const px = cx + (rng() - 0.5) * width * 0.66
    const py = baseY - height * (0.28 + rng() * 0.34)
    puffs.push([px, py, Math.max(height * (0.22 + rng() * 0.11), minPuff * 0.9)])
  }

  let minX = W
  let maxX = 0
  let minY = H
  let maxY = 0
  for (const puff of puffs) {
    if (puff[0] - puff[2] < minX) minX = puff[0] - puff[2]
    if (puff[0] + puff[2] > maxX) maxX = puff[0] + puff[2]
    if (puff[1] - puff[2] < minY) minY = puff[1] - puff[2]
    if (puff[1] + puff[2] > maxY) maxY = puff[1] + puff[2]
  }
  return { cx, baseY, width, height, puffs, seed, haze, minX, maxX, minY, maxY }
}

function drawClouds() {
  const rng = createRng(0xc10d)
  const defs = [
    // Low bank hugging the horizon on the left.
    { cx: 150, baseY: 294, width: 300, height: 52, towers: 3, seed: 201, haze: 0.32 },
    // Small high cloud left of the sun.
    { cx: 188, baseY: 168, width: 190, height: 58, towers: 2, seed: 203, haze: 0.04 },
    // Low puff between the sun and the hero cloud.
    { cx: 512, baseY: 292, width: 180, height: 40, towers: 2, seed: 205, haze: 0.28 },
    // Hero cumulus right of centre.
    { cx: 726, baseY: 262, width: 400, height: 152, towers: 3, seed: 207, haze: 0.04 },
    // Tall bright cumulus above the palms.
    { cx: 1036, baseY: 232, width: 330, height: 144, towers: 3, seed: 211, haze: 0.02 },
    // Low cloud on the far right.
    { cx: 1216, baseY: 288, width: 220, height: 56, towers: 2, seed: 213, haze: 0.26 },
    // Small cohesive cloud high up.
    { cx: 862, baseY: 104, width: 160, height: 44, towers: 2, seed: 217, haze: 0.0 },
  ]

  for (const def of defs) {
    const cluster = makeCloudCluster(def, rng)
    const { baseY, height, puffs, seed, haze } = cluster
    const minX = Math.max(0, Math.floor(cluster.minX - 24))
    const maxX = Math.min(W - 1, Math.ceil(cluster.maxX + 24))
    const minY = Math.max(0, Math.floor(cluster.minY - 24))
    const maxY = Math.min(HORIZON - 1, Math.ceil(baseY + 8))

    const shadowCol = [0.47, 0.58, 0.74]
    const brightCol = [1.0, 0.995, 0.97]
    const warmCol = [1.0, 0.955, 0.85]

    for (let y = minY; y <= maxY; y++) {
      const vt = (baseY - y) / height
      for (let x = minX; x <= maxX; x++) {
        // Domain warp billows the silhouette before sampling the puff field.
        const warpX = (fbm2(x * 0.011 + seed * 0.17, y * 0.014 + 2.0, 3, seed + 11) - 0.5) * 36
        const warpY = (fbm2(x * 0.011 + 7.0, y * 0.014 + seed * 0.11, 3, seed + 12) - 0.5) * 26
        const wx = x + warpX
        const wy = y + warpY

        let dens = 0
        let litSum = 0
        for (let p = 0; p < puffs.length; p++) {
          const puff = puffs[p]
          const dx = (wx - puff[0]) / puff[2]
          const dy = (wy - puff[1]) / puff[2]
          const q2 = dx * dx + dy * dy
          if (q2 >= 1.6) continue
          const w = 1 - q2 / 1.6
          const w2 = w * w
          dens += w2
          litSum += w2 * (-(dx * 0.55 + dy * 0.83))
        }
        if (dens < 0.02) continue

        const n1 = fbm2(x * 0.02 + seed * 0.13, y * 0.027 + 1.7, 4, seed)
        const n2 = valueNoise2(x * 0.07, y * 0.09, seed + 5)
        const billow = Math.abs(valueNoise2(x * 0.035 + seed * 0.07, y * 0.045 + 4.1, seed + 7) * 2 - 1)
        const field = dens + (n1 - 0.5) * 0.9 + (n2 - 0.5) * 0.34 + (billow - 0.5) * 0.16
        const baseClip = smoothstep(baseY + 6, baseY - 12, y + (n1 - 0.5) * 14)
        const alpha = smoothstep(0.42, 0.72, field) * baseClip
        if (alpha <= 0.003) continue

        const lightDir = litSum / Math.max(dens, 1e-4)
        const shade = clamp01(
          0.43 + 0.34 * lightDir + 0.4 * (vt - 0.42) + 0.16 * (n2 - 0.5) + 0.1 * (n1 - 0.5),
        )
        let col = mix3(shadowCol, brightCol, shade)

        // Warm sunlit rim on the side facing the sun.
        const sunNear = gauss(x - SUN_X, 260) * gauss(y - SUN_Y, 190)
        const warmAmt = clamp01(0.12 + sunNear * 0.55) * smoothstep(0.4, 0.88, shade)
        col = mix3(col, warmCol, warmAmt * 0.5)

        // Aerial haze for clouds low on the horizon.
        if (haze > 0) col = mix3(col, [0.8, 0.9, 0.95], haze * (0.55 + 0.45 * (1 - vt)))

        blend(x, y, col, alpha * 0.96)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Anti-aliased capsule rasterizer
// ---------------------------------------------------------------------------

function drawCapsule(x0, y0, x1, y1, r0, r1, colA, colB, alpha = 1) {
  const dx = x1 - x0
  const dy = y1 - y0
  const len2 = dx * dx + dy * dy
  const maxR = Math.max(r0, r1) + 1.2
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - maxR))
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + maxR))
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - maxR))
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + maxR))
  const edge = 1.1

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      let t = 0
      if (len2 > 1e-6) {
        t = ((px - x0) * dx + (py - y0) * dy) / len2
        if (t < 0) t = 0
        else if (t > 1) t = 1
      }
      const cx = x0 + dx * t
      const cy = y0 + dy * t
      const ddx = px - cx
      const ddy = py - cy
      const dist = Math.sqrt(ddx * ddx + ddy * ddy)
      const r = r0 + (r1 - r0) * t
      if (dist >= r + edge * 0.5) continue
      const cov = clamp01((r + edge * 0.5 - dist) / edge) * alpha
      if (cov <= 0.002) continue
      const i = (y * W + x) * 3
      const rcol = colA[0] + (colB[0] - colA[0]) * t
      const gcol = colA[1] + (colB[1] - colA[1]) * t
      const bcol = colA[2] + (colB[2] - colA[2]) * t
      buf[i] += (rcol - buf[i]) * cov
      buf[i + 1] += (gcol - buf[i + 1]) * cov
      buf[i + 2] += (bcol - buf[i + 2]) * cov
    }
  }
}

function drawDisc(cx, cy, radius, colLight, colDark, alpha = 1) {
  const minX = Math.max(0, Math.floor(cx - radius - 1))
  const maxX = Math.min(W - 1, Math.ceil(cx + radius + 1))
  const minY = Math.max(0, Math.floor(cy - radius - 1))
  const maxY = Math.min(H - 1, Math.ceil(cy + radius + 1))
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      const dx = (px - cx) / radius
      const dy = (py - cy) / radius
      const d = Math.sqrt(dx * dx + dy * dy)
      const cov = clamp01((1 - d) * radius + 0.5) * alpha
      if (cov <= 0.002) continue
      const light = clamp01(0.5 - (dx * 0.45 + dy * 0.55))
      const i = (y * W + x) * 3
      const rcol = colDark[0] + (colLight[0] - colDark[0]) * light
      const gcol = colDark[1] + (colLight[1] - colDark[1]) * light
      const bcol = colDark[2] + (colLight[2] - colDark[2]) * light
      buf[i] += (rcol - buf[i]) * cov
      buf[i + 1] += (gcol - buf[i + 1]) * cov
      buf[i + 2] += (bcol - buf[i + 2]) * cov
    }
  }
}

// ---------------------------------------------------------------------------
// Palms
// ---------------------------------------------------------------------------

function bezier(p0, p1, p2, t) {
  const it = 1 - t
  return [it * it * p0[0] + 2 * it * t * p1[0] + t * t * p2[0], it * it * p0[1] + 2 * it * t * p1[1] + t * t * p2[1]]
}

function bezierTangent(p0, p1, p2, t) {
  const it = 1 - t
  return [
    2 * it * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0]),
    2 * it * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1]),
  ]
}

function trunkCurve(palm) {
  const p0 = [palm.baseX, palm.baseY]
  const p2 = [palm.topX, palm.topY]
  const p1 = [
    palm.baseX + (palm.topX - palm.baseX) * 0.16 + palm.bend * palm.height,
    palm.baseY - palm.height * 0.58,
  ]
  return { p0, p1, p2 }
}

function drawTrunk(palm) {
  const { p0, p1, p2 } = trunkCurve(palm)
  const segments = 36
  const pts = []
  const radii = []
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const pt = bezier(p0, p1, p2, t)
    pts.push(pt)
    const r = lerp(palm.baseR, palm.topR, Math.pow(t, 0.8)) * (1 + 0.35 * Math.pow(1 - t, 6))
    radii.push(r)
  }

  let minX = W
  let maxX = 0
  let minY = H
  let maxY = 0
  for (let i = 0; i <= segments; i++) {
    const r = radii[i] + 2
    if (pts[i][0] - r < minX) minX = pts[i][0] - r
    if (pts[i][0] + r > maxX) maxX = pts[i][0] + r
    if (pts[i][1] - r < minY) minY = pts[i][1] - r
    if (pts[i][1] + r > maxY) maxY = pts[i][1] + r
  }
  minX = Math.max(0, Math.floor(minX))
  maxX = Math.min(W - 1, Math.ceil(maxX))
  minY = Math.max(0, Math.floor(minY))
  maxY = Math.min(H - 1, Math.ceil(maxY))

  const shadowBark = [0.22, 0.175, 0.125]
  const midBark = [0.4, 0.32, 0.225]
  const sunBark = [0.69, 0.57, 0.41]
  const hiBark = [0.84, 0.73, 0.54]

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      let best = 1e9
      let bestI = 0
      let bestT = 0
      let bestCx = 0
      let bestCy = 0
      let bestTx = 0
      let bestTy = 0
      for (let i = 0; i < segments; i++) {
        const ax = pts[i][0]
        const ay = pts[i][1]
        const bx = pts[i + 1][0]
        const by = pts[i + 1][1]
        const dx = bx - ax
        const dy = by - ay
        const len2 = dx * dx + dy * dy
        const tt = clamp01(((px - ax) * dx + (py - ay) * dy) / len2)
        const cx = ax + dx * tt
        const cy = ay + dy * tt
        const ex = px - cx
        const ey = py - cy
        const d2 = ex * ex + ey * ey
        if (d2 < best) {
          best = d2
          bestI = i
          bestT = tt
          bestCx = cx
          bestCy = cy
          bestTx = dx
          bestTy = dy
        }
      }
      const dist = Math.sqrt(best)
      const radius = lerp(radii[bestI], radii[bestI + 1], bestT)
      if (dist >= radius + 0.9) continue
      const cov = clamp01(radius + 0.55 - dist)
      if (cov <= 0.002) continue

      const segLen = Math.sqrt(bestTx * bestTx + bestTy * bestTy)
      const side = ((px - bestCx) * bestTy - (py - bestCy) * bestTx) / segLen
      const sn = clamp(side / radius, -1, 1)
      const light = clamp01(0.42 + 0.55 * sn)
      const sAlong = (bestI + bestT) / segments

      const ring =
        0.94 +
        0.06 * Math.sin(sAlong * palm.height * 0.36 + valueNoise2(px * 0.08, py * 0.08, 71) * 2.2) +
        0.05 * (valueNoise2(px * 0.32, py * 0.12, 75) - 0.5)
      const mottle = 0.92 + 0.16 * valueNoise2(px * 0.18, py * 0.09, 73)

      let col = mix3(shadowBark, midBark, light)
      col = mix3(col, sunBark, smoothstep(0.55, 0.95, light) * 0.75)
      const spec = Math.exp(-Math.pow((sn - 0.42) / 0.26, 2))
      col = mix3(col, hiBark, spec * 0.32)
      col[0] *= ring * mottle
      col[1] *= ring * mottle
      col[2] *= ring * mottle

      const i = (y * W + x) * 3
      buf[i] += (col[0] - buf[i]) * cov
      buf[i + 1] += (col[1] - buf[i + 1]) * cov
      buf[i + 2] += (col[2] - buf[i + 2]) * cov
    }
  }
}

function makeFronds(palm) {
  const rng = createRng(palm.seed)
  const fronds = []
  const nTop = palm.frondCount - 4

  const addFrond = (az, lengthFactor, droop, lift, shade) => {
    const dirX = Math.cos(az)
    const dirY = Math.sin(az)
    const L = palm.frondLen * lengthFactor
    const p0 = [palm.topX, palm.topY]
    const p1 = [p0[0] + dirX * L * 0.46, p0[1] + dirY * L * 0.46 - L * lift]
    const p2 = [p0[0] + dirX * L, p0[1] + dirY * L + L * droop]
    fronds.push({ az, L, p0, p1, p2, shade })
  }

  // Upper fan.
  for (let i = 0; i < nTop; i++) {
    const u = nTop === 1 ? 0.5 : i / (nTop - 1)
    const az = -Math.PI + 0.07 + u * (Math.PI - 0.14) + (rng() - 0.5) * 0.09
    const lengthFactor = 0.82 + rng() * 0.28 - Math.abs(u - 0.5) * 0.06
    const droop = 0.22 + rng() * 0.2 + (u === 0 || u === 1 ? 0.12 : 0)
    const lift = 0.16 + rng() * 0.13
    const shade = 0.72 + rng() * 0.3
    addFrond(az, lengthFactor, droop, lift, shade)
  }
  // Drooping side fronds.
  const sideAz = [0.16, 0.4, Math.PI - 0.16, Math.PI - 0.38]
  for (const baseAz of sideAz) {
    const az = baseAz + (rng() - 0.5) * 0.08
    const lengthFactor = 0.7 + rng() * 0.18
    const droop = 0.5 + rng() * 0.2
    const lift = 0.03 + rng() * 0.08
    const shade = 0.62 + rng() * 0.22
    addFrond(az, lengthFactor, droop, lift, shade)
  }

  // Deterministic depth ordering: mark some as behind the trunk.
  for (const frond of fronds) frond.behind = rng() < 0.38
  return fronds
}

function drawFrond(frond, rng) {
  const { p0, p1, p2, L, shade } = frond
  const lightX = -0.55
  const lightY = -0.83
  const leafMax = L * 0.26
  const pairs = Math.max(7, Math.round(L / 5.8))
  const spineSegments = 12

  const spinePts = []
  for (let i = 0; i <= spineSegments; i++) spinePts.push(bezier(p0, p1, p2, i / spineSegments))

  // Leaflets on both sides of the spine.
  const dark = [0.13 + 0.02 * shade, 0.2 + 0.03 * shade, 0.09 + 0.015 * shade]
  const mid = [0.27, 0.39, 0.16]
  const light = [0.5, 0.58, 0.27]
  const dryTip = [0.56, 0.5, 0.26]

  for (let j = 1; j < pairs; j++) {
    const t = 0.09 + 0.88 * (j / (pairs - 1))
    const pt = bezier(p0, p1, p2, t)
    const tan = bezierTangent(p0, p1, p2, t)
    const tlen = Math.sqrt(tan[0] * tan[0] + tan[1] * tan[1]) || 1
    const tx = tan[0] / tlen
    const ty = tan[1] / tlen
    const nx = -ty
    const ny = tx
    const profile = Math.pow(Math.sin(Math.PI * clamp01(0.12 + 0.78 * t)), 0.75)

    for (let side = -1; side <= 1; side += 2) {
      const len = leafMax * profile * (0.82 + rng() * 0.32)
      if (len < 2.2) continue
      let ldx = nx * side * 0.92 + tx * 0.42
      let ldy = ny * side * 0.92 + ty * 0.42
      const llen = Math.sqrt(ldx * ldx + ldy * ldy) || 1
      ldx /= llen
      ldy /= llen
      const midX = pt[0] + ldx * len * 0.58
      const midY = pt[1] + ldy * len * 0.58
      const tipX = pt[0] + ldx * len
      const tipY = pt[1] + ldy * len + len * 0.1

      const sunDot = ldx * lightX + ldy * lightY
      const lit = clamp01(0.48 + 0.52 * sunDot)
      const jitter = (rng() - 0.5) * 0.1
      const amt = clamp01(lit * shade * 0.95 + jitter)
      let colA = mix3(dark, mid, clamp01(0.35 + amt * 0.9))
      let colB = mix3(mid, light, clamp01(amt * 1.05))
      if (t > 0.82) colB = mix3(colB, dryTip, 0.25)

      drawCapsule(pt[0], pt[1], midX, midY, 1.5, 0.85, colA, colA, 0.97)
      drawCapsule(midX, midY, tipX, tipY, 0.85, 0.28, colA, colB, 0.95)
    }
  }

  // Spine / rachis on top.
  const spineA = [0.24, 0.28, 0.13]
  const spineB = [0.42, 0.41, 0.2]
  for (let i = 0; i < spineSegments; i++) {
    const t0 = i / spineSegments
    const t1 = (i + 1) / spineSegments
    const r0 = lerp(2.3, 0.55, t0)
    const r1 = lerp(2.3, 0.55, t1)
    drawCapsule(spinePts[i][0], spinePts[i][1], spinePts[i + 1][0], spinePts[i + 1][1], r0, r1, spineA, spineB, 0.95)
  }
}

function drawPalm(palm) {
  const rng = createRng(palm.seed ^ 0x9e37)
  const fronds = makeFronds(palm)
  const back = fronds.filter((f) => f.behind)
  const front = fronds.filter((f) => !f.behind)

  for (const frond of back) drawFrond({ ...frond, shade: frond.shade * 0.72 }, rng)

  drawTrunk(palm)

  // Coconuts tucked under the crown.
  const coconutCount = palm.height > 300 ? 4 : 2
  for (let i = 0; i < coconutCount; i++) {
    const a = -1.9 + i * 0.55 + rng() * 0.3
    const dist = 5 + rng() * 5
    const cx = palm.topX + Math.cos(a) * dist
    const cy = palm.topY + Math.abs(Math.sin(a)) * dist + 3
    const r = 5.5 + rng() * 2.5
    drawDisc(cx, cy, r, [0.46, 0.39, 0.2], [0.2, 0.17, 0.09], 0.95)
  }

  for (const frond of front) drawFrond(frond, rng)
}

// ---------------------------------------------------------------------------
// Beach details: shells and pebbles on the dry sand
// ---------------------------------------------------------------------------

function drawShell(cx, cy, rx, ry, rot, baseCol, ridgeAmount = 0.14, shadowStrength = 0.28) {
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  const pad = Math.max(rx, ry) * 2.6 + 6
  const minX = Math.max(0, Math.floor(cx - pad))
  const maxX = Math.min(W - 1, Math.ceil(cx + pad))
  const minY = Math.max(0, Math.floor(cy - pad))
  const maxY = Math.min(H - 1, Math.ceil(cy + pad))
  const darkCol = [baseCol[0] * 0.42, baseCol[1] * 0.4, baseCol[2] * 0.38]
  const hiCol = [Math.min(1, baseCol[0] * 0.65 + 0.35), Math.min(1, baseCol[1] * 0.65 + 0.35), Math.min(1, baseCol[2] * 0.65 + 0.35)]
  const minR = Math.min(rx, ry)

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      // Soft cast shadow to the lower-right (sun is upper-left).
      const shx = px - (cx + rx * 0.55)
      const shy = py - (cy + ry * 0.62)
      const su = (shx * cos + shy * sin) / (rx * 1.25)
      const sv = (-shx * sin + shy * cos) / (ry * 1.25)
      const sd = Math.sqrt(su * su + sv * sv)
      if (sd < 1.7) {
        const i = (y * W + x) * 3
        const a = (1 - smoothstep(0.35, 1.6, sd)) * shadowStrength
        buf[i] += (0.24 - buf[i]) * a
        buf[i + 1] += (0.215 - buf[i + 1]) * a
        buf[i + 2] += (0.19 - buf[i + 2]) * a
      }

      const dx = px - cx
      const dy = py - cy
      const u = (dx * cos + dy * sin) / rx
      const v = (-dx * sin + dy * cos) / ry
      const d = Math.sqrt(u * u + v * v)
      if (d >= 1.04) continue
      const cov = clamp01((1 - d) * minR + 0.5)
      if (cov <= 0.002) continue

      const light = clamp01(0.56 - (u * 0.48 + v * 0.62) * 0.72)
      // Ribbed growth lines across the shell.
      const ribs = 1 - ridgeAmount * (0.5 + 0.5 * Math.cos(u * Math.PI * 4.2 + v * 0.6))
      let col = mix3(darkCol, baseCol, light)
      col = mix3(col, hiCol, smoothstep(0.62, 0.95, light) * 0.7)
      const spec = Math.exp(-((u + 0.28) * (u + 0.28) + (v + 0.34) * (v + 0.34)) * 7)
      col = mix3(col, [1, 0.99, 0.96], spec * 0.45)
      const rim = smoothstep(0.78, 1.02, d) * 0.25
      col[0] *= ribs * (1 - rim)
      col[1] *= ribs * (1 - rim)
      col[2] *= ribs * (1 - rim)

      const i = (y * W + x) * 3
      buf[i] += (col[0] - buf[i]) * cov
      buf[i + 1] += (col[1] - buf[i + 1]) * cov
      buf[i + 2] += (col[2] - buf[i + 2]) * cov
    }
  }
}

function drawBeachDetails() {
  const cream = [0.94, 0.89, 0.79]
  const white = [0.97, 0.95, 0.9]
  const pink = [0.91, 0.7, 0.61]
  const peach = [0.93, 0.73, 0.57]
  const pebble = [0.56, 0.51, 0.45]

  drawShell(206, 656, 11, 7.4, -0.25, cream, 0.16, 0.3)
  drawShell(238, 668, 5.2, 3.6, 0.4, pink)
  drawShell(372, 612, 8.2, 5.6, 0.2, peach, 0.15)
  drawShell(472, 664, 12, 8, -0.15, white, 0.17, 0.3)
  drawShell(498, 677, 5, 3.4, 0.6, pink)
  drawShell(566, 618, 7, 4.6, 0.3, cream)
  drawShell(660, 671, 6, 4.1, -0.5, pink)
  drawShell(742, 641, 9, 6, 0.1, cream, 0.15)
  drawShell(806, 683, 8, 5.5, -0.3, peach)
  drawShell(160, 640, 5, 3.4, 0.2, pebble, 0.04, 0.24)
  drawShell(430, 690, 4.2, 2.9, 0.6, pebble, 0.04, 0.24)
  drawShell(620, 632, 3.6, 2.5, -0.2, pebble, 0.04, 0.22)
  drawShell(768, 707, 5, 3.2, 0.4, pebble, 0.04, 0.24)
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

renderSky()
renderOceanAndSand()
drawBeachDetails()
drawClouds()
// Draw the left (younger) and right palms first so the taller central palms overlap them naturally.
const palmOrder = [0, 3, 1, 2]
for (const index of palmOrder) drawPalm(PALMS[index])

// ---------------------------------------------------------------------------
// Finish: vignette, subtle grade, dither, clamp -> RGB bytes
// ---------------------------------------------------------------------------

const rgb = Buffer.alloc(W * H * 3)
for (let y = 0; y < H; y++) {
  const ny = y / H - 0.5
  for (let x = 0; x < W; x++) {
    const nx = x / W - 0.5
    const r = Math.sqrt(nx * nx * 1.1 + ny * ny * 1.15)
    const vig = 1 - 0.34 * smoothstep(0.3, 0.72, r)
    const i = (y * W + x) * 3
    // Step of 3 levels keeps gradients smooth while keeping the PNG compact.
    // The sky band uses step 2 for extra-smooth gradation where it is most visible.
    const step = y < HORIZON ? 2 : 3
    for (let c = 0; c < 3; c++) {
      let v = buf[i + c] * vig
      // Keep highlights from clipping to flat white.
      if (v > 0.82) v = 0.82 + (1 - Math.exp(-(v - 0.82) / 0.18)) * 0.18
      const level = Math.min(255, Math.max(0, Math.round((clamp01(v) * 255) / step) * step))
      rgb[i + c] = level
    }
  }
}

// ---------------------------------------------------------------------------
// PNG writer (CRC32 + adaptive scanline filters + zlib)
// ---------------------------------------------------------------------------

const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  crcTable[n] = c >>> 0
}

function crc32(data) {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function encodePng(width, height, pixels) {
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  const rows = []
  for (let y = 0; y < height; y++) {
    rows.push(pixels.subarray(y * stride, (y + 1) * stride))
  }
  const candidates = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride))
  const outRow = Buffer.alloc(stride)

  for (let y = 0; y < height; y++) {
    const row = rows[y]
    const prev = y > 0 ? rows[y - 1] : null
    let bestType = 0
    let bestScore = Infinity
    for (let type = 0; type < 5; type++) {
      const cand = candidates[type]
      let score = 0
      for (let i = 0; i < stride; i++) {
        const x = row[i]
        const a = i >= 3 ? row[i - 3] : 0
        const b = prev ? prev[i] : 0
        const c = prev && i >= 3 ? prev[i - 3] : 0
        let v
        if (type === 0) v = x
        else if (type === 1) v = x - a
        else if (type === 2) v = x - b
        else if (type === 3) v = x - ((a + b) >> 1)
        else v = x - paeth(a, b, c)
        v &= 255
        cand[i] = v
        score += v < 128 ? v : 256 - v
      }
      if (score < bestScore) {
        bestScore = score
        bestType = type
        outRow.set(cand)
      }
    }
    raw[y * (stride + 1)] = bestType
    outRow.copy(raw, y * (stride + 1) + 1)
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // colour type: RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const png = encodePng(W, H, rgb)
const outUrl = new URL('../public/thumbnail.png', import.meta.url)
writeFileSync(outUrl, png)
const sha256 = createHash('sha256').update(png).digest('hex')
console.log(
  `wrote public/thumbnail.png ${W}x${H} size=${png.length} sha256=${sha256} signature=${png
    .subarray(0, 8)
    .toString('hex')} ihdr=${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`,
)
