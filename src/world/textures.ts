import * as THREE from 'three'
import { clamp, createRng, fbm2, fbm3, hash2, lerp, smoothstep } from './noise.ts'

export interface TexturePair {
  map: THREE.CanvasTexture
  bumpMap: THREE.CanvasTexture
}

function makeCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context is unavailable')
  return { canvas, ctx }
}

function finishTexture(canvas: HTMLCanvasElement, srgb: boolean, repeatX: boolean, repeatY: boolean): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  texture.wrapS = repeatX ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping
  texture.wrapT = repeatY ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

function writePixels(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  fn: (x: number, y: number) => [number, number, number, number?],
): void {
  const image = ctx.createImageData(width, height)
  const data = image.data
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fn(x, y)
      const i = (y * width + x) * 4
      data[i] = clamp(Math.round(r), 0, 255)
      data[i + 1] = clamp(Math.round(g), 0, 255)
      data[i + 2] = clamp(Math.round(b), 0, 255)
      data[i + 3] = a === undefined ? 255 : clamp(Math.round(a), 0, 255)
    }
  }
  ctx.putImageData(image, 0, 0)
}

function rgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex)
  // Convert linear working space back to sRGB bytes for canvas painting.
  const s = c.clone().convertLinearToSRGB()
  return [s.r * 255, s.g * 255, s.b * 255]
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}

/** Palm trunk bark: subtle fibrous streaks with narrow ring scars and pale lichen. U wraps around the trunk. */
export function createBarkTextures(): TexturePair {
  const w = 512
  const h = 512
  const base = rgb('#93836c')
  const dark = rgb('#71624f')
  const light = rgb('#ac9c85')
  const lichen = rgb('#a3a48b')

  const field = new Float32Array(w * h)
  const ringLine = new Float32Array(w * h)
  const ringLip = new Float32Array(w * h)

  for (let y = 0; y < h; y++) {
    const v = y / h
    for (let x = 0; x < w; x++) {
      const u = x / w
      const cu = Math.cos(u * Math.PI * 2)
      const su = Math.sin(u * Math.PI * 2)
      // Fine vertical fibres (torus coordinates around the circumference).
      const fibre = fbm3(cu * 12.0, v * 1.6, su * 12.0, 3, 11)
      const blotch = fbm3(cu * 2.2, v * 2.2, su * 2.2, 3, 23)
      const warp = fbm3(cu * 1.7, v * 3.2, su * 1.7, 3, 31)
      const bands = 11.0
      const frac = (v * bands + warp * 0.55 + 0.12 * Math.sin(u * Math.PI * 4)) % 1
      const line = 1 - smoothstep(0.0, 0.055, Math.abs(frac - 0.5))
      const lip = smoothstep(0.055, 0.13, Math.abs(frac - 0.5)) * (1 - smoothstep(0.13, 0.3, Math.abs(frac - 0.5)))
      field[y * w + x] = fibre * 0.28 + blotch * 0.72
      ringLine[y * w + x] = line * (0.55 + 0.45 * blotch)
      ringLip[y * w + x] = lip * (0.4 + 0.6 * blotch)
    }
  }

  const { canvas: colorCanvas, ctx: colorCtx } = makeCanvas(w, h)
  writePixels(colorCtx, w, h, (x, y) => {
    const i = y * w + x
    const f = field[i]
    const line = ringLine[i]
    const lip = ringLip[i]
    // Mostly mid-tone bark with soft vertical variation.
    let c = mixRgb(dark, base, smoothstep(0.2, 0.78, f + 0.08))
    c = mixRgb(c, light, smoothstep(0.52, 0.9, f) * 0.34 + lip * 0.18)
    c = mixRgb(c, dark, line * 0.42)
    const lich = smoothstep(0.58, 0.78, fbm2((x / w) * 4.0, (y / h) * 7.0, 3, 51))
    c = mixRgb(c, lichen, lich * 0.22)
    return c
  })

  const { canvas: bumpCanvas, ctx: bumpCtx } = makeCanvas(w, h)
  writePixels(bumpCtx, w, h, (x, y) => {
    const i = y * w + x
    const v = clamp(0.48 + field[i] * 0.22 + ringLip[i] * 0.3 - ringLine[i] * 0.5, 0, 1) * 255
    return [v, v, v]
  })

  return {
    map: finishTexture(colorCanvas, true, true, true),
    bumpMap: finishTexture(bumpCanvas, false, true, true),
  }
}

/** Weathered basalt: mottled grey-brown rock with pale barnacle specks and dark fissures. */
export function createRockTextures(): TexturePair {
  const w = 512
  const h = 512
  const base = rgb('#6b645a')
  const dry = rgb('#978b79')
  const moss = rgb('#5d6b47')
  const pale = rgb('#e0d9ca')

  const { canvas: colorCanvas, ctx: colorCtx } = makeCanvas(w, h)
  const heightData = new Float32Array(w * h)
  writePixels(colorCtx, w, h, (x, y) => {
    const u = x / w
    const v = y / h
    const n1 = fbm2(u * 4.0, v * 4.0, 4, 101)
    const n2 = fbm2(u * 11.0 + 3.3, v * 11.0 - 1.7, 3, 113)
    const crack = Math.pow(Math.max(0, 1 - Math.abs(fbm2(u * 5.0 + 1.1, v * 5.0 + 2.3, 3, 127) - 0.5) * 7.0), 2)
    const speck = hash2(Math.floor(x / 2), Math.floor(y / 2), 131)
    let c = mixRgb(base, dry, smoothstep(0.3, 0.78, n1 * 0.65 + n2 * 0.35))
    c = mixRgb(c, base, crack * 0.7)
    c = mixRgb(c, moss, smoothstep(0.62, 0.8, n2) * 0.3)
    if (speck > 0.985) c = mixRgb(c, pale, 0.65)
    else if (speck < 0.02) c = mixRgb(c, base, 0.5)
    heightData[y * w + x] = n1 * 0.6 + n2 * 0.4 - crack * 0.6
    return c
  })

  const { canvas: bumpCanvas, ctx: bumpCtx } = makeCanvas(w, h)
  writePixels(bumpCtx, w, h, (x, y) => {
    const vv = clamp(0.45 + heightData[y * w + x] * 0.4, 0, 1) * 255
    return [vv, vv, vv]
  })

  return {
    map: finishTexture(colorCanvas, true, true, true),
    bumpMap: finishTexture(bumpCanvas, false, true, true),
  }
}

/** Bleached driftwood with long grain lines and cracks. Grain runs along V. */
export function createWoodTextures(): TexturePair {
  const w = 512
  const h = 512
  const light = rgb('#c8beac')
  const dark = rgb('#847666')
  const split = rgb('#b08e67')
  const rng = createRng(0x3004)
  const knots = Array.from({ length: 4 }, () => ({ u: rng(), v: rng(), r: 0.04 + rng() * 0.05 }))

  const { canvas: colorCanvas, ctx: colorCtx } = makeCanvas(w, h)
  const heightData = new Float32Array(w * h)
  writePixels(colorCtx, w, h, (x, y) => {
    const u = x / w
    const v = y / h
    let warp = 0
    for (const k of knots) {
      const du = (u - k.u) * 2.2
      const dv = v - k.v
      const d = Math.sqrt(du * du + dv * dv)
      warp += Math.exp(-(d * d) / (k.r * k.r)) * 0.05
    }
    const grain = fbm2(u * 9.0 + warp * 12.0, v * 2.0 + warp * 3.0, 4, 211)
    const fine = fbm2(u * 26.0 + warp * 20.0, v * 5.5, 3, 223)
    const crackLine = Math.pow(Math.max(0, 1 - Math.abs(fbm2(u * 5.0 + warp * 8.0, v * 1.3, 3, 239) - 0.5) * 12.0), 3)
    let c = mixRgb(dark, light, smoothstep(0.25, 0.8, grain * 0.7 + fine * 0.3))
    c = mixRgb(c, split, smoothstep(0.7, 0.9, fine) * 0.35)
    c = mixRgb(c, dark, crackLine * 0.8)
    heightData[y * w + x] = grain * 0.5 + fine * 0.35 - crackLine * 0.5
    return c
  })

  const { canvas: bumpCanvas, ctx: bumpCtx } = makeCanvas(w, h)
  writePixels(bumpCtx, w, h, (x, y) => {
    const vv = clamp(0.48 + heightData[y * w + x] * 0.4, 0, 1) * 255
    return [vv, vv, vv]
  })

  return {
    map: finishTexture(colorCanvas, true, true, true),
    bumpMap: finishTexture(bumpCanvas, false, true, true),
  }
}

/** Crab carapace: mottled orange-red with dark flecks and pale sand specks. */
export function createCrabTexture(): THREE.CanvasTexture {
  const w = 256
  const h = 256
  const base = rgb('#b94a2e')
  const dark = rgb('#8a3420')
  const light = rgb('#d9622e')
  const cream = rgb('#e4d3ae')
  const { canvas, ctx } = makeCanvas(w, h)
  writePixels(ctx, w, h, (x, y) => {
    const u = x / w
    const v = y / h
    const n = fbm2(u * 6.0, v * 6.0, 4, 307)
    const m = fbm2(u * 18.0 + 2.0, v * 18.0, 3, 311)
    const speck = hash2(x, y, 313)
    let c = mixRgb(dark, base, smoothstep(0.25, 0.7, n))
    c = mixRgb(c, light, smoothstep(0.55, 0.85, m) * 0.65)
    if (speck > 0.985) c = mixRgb(c, cream, 0.75)
    else if (speck < 0.08) c = mixRgb(c, dark, 0.4)
    return c
  })
  return finishTexture(canvas, true, true, true)
}

/** Soft round contact shadow (white RGB + radial alpha); tint with material color. */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128
  const { canvas, ctx } = makeCanvas(size, size)
  const image = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5
      const dy = (y + 0.5) / size - 0.5
      const d = Math.sqrt(dx * dx + dy * dy) * 2
      const a = Math.pow(clamp(1 - d, 0, 1), 1.7)
      const i = (y * size + x) * 4
      image.data[i] = 255
      image.data[i + 1] = 255
      image.data[i + 2] = 255
      image.data[i + 3] = Math.round(a * 255)
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}
