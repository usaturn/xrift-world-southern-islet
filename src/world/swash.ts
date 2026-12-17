/**
 * Swash (wave run-up and recession) model shared between the ocean shader,
 * the sand shader, and CPU-driven props such as crabs and the floating bottle.
 *
 * The same formulas are expressed in GLSL (SWASH_GLSL) and TypeScript.
 */

const TAU = Math.PI * 2

export const SWASH_PERIOD = 8.0
export const SWASH_BASE = 0.022
export const SWASH_AMP = 0.40
export const SWASH_WET_EXTRA = 0.12

function fract(v: number): number {
  return v - Math.floor(v)
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

export function swashAlong(a: number): number {
  return 0.55 * Math.sin(a * 2 + 0.6) + 0.32 * Math.sin(a * 3 - 1.1) + 0.18 * Math.sin(a * 5 + 2.2)
}

export function swashSets(a: number, t: number): number {
  const raw = 0.78 + 0.22 * Math.sin((t / 41) * TAU + 0.6 + 0.9 * Math.sin(a + 0.8)) + 0.1 * Math.sin((t / 17) * TAU + 2.3 + 2 * a)
  return Math.min(1.15, Math.max(0.55, raw))
}

export function swashPulse(a: number, t: number): number {
  const phase = t / SWASH_PERIOD + swashAlong(a) * 0.045
  const u = fract(phase)
  const rise = smooth(0, 0.3, u)
  const fall = 1 - smooth(0.3, 0.99, u)
  let pulse = rise * fall
  pulse += 0.05 * Math.sin(u * 12.566 + 1.0) * rise
  return Math.max(pulse, 0)
}

/** Absolute sea surface height at the shoreline around angle a. */
export function swashLevelAtAngle(a: number, t: number): number {
  const sets = swashSets(a, t)
  const pulse = swashPulse(a, t)
  const base = SWASH_BASE + 0.012 * Math.sin(t * 0.23 + a * 3.0)
  return base + SWASH_AMP * sets * pulse
}

export function swashMaxLevelAtAngle(a: number, t: number): number {
  return SWASH_BASE + SWASH_AMP * swashSets(a, t) + SWASH_WET_EXTRA
}

export function swashLevelAt(x: number, z: number, t: number): number {
  const a = Math.atan2(z, x)
  return (
    swashLevelAtAngle(a, t) +
    0.008 * Math.sin(x * 5.1 + z * 3.7 + t * 2.5) * swashPulse(a, t)
  )
}

export function swashMaxAt(x: number, z: number, t: number): number {
  return swashMaxLevelAtAngle(Math.atan2(z, x), t)
}

/** GLSL implementation. Expects `uTime` uniform to be declared by the shader. */
export const SWASH_GLSL = /* glsl */ `
const float SI_SWASH_PERIOD = ${SWASH_PERIOD.toFixed(4)};
const float SI_SWASH_BASE = ${SWASH_BASE.toFixed(4)};
const float SI_SWASH_AMP = ${SWASH_AMP.toFixed(4)};
const float SI_SWASH_WET_EXTRA = ${SWASH_WET_EXTRA.toFixed(4)};

float siSwashAlong(float a) {
  return 0.55 * sin(a * 2.0 + 0.6) + 0.32 * sin(a * 3.0 - 1.1) + 0.18 * sin(a * 5.0 + 2.2);
}

float siSwashSets(float a, float t) {
  float raw = 0.78 + 0.22 * sin((t / 41.0) * 6.2831853 + 0.6 + 0.9 * sin(a + 0.8)) + 0.10 * sin((t / 17.0) * 6.2831853 + 2.3 + 2.0 * a);
  return clamp(raw, 0.55, 1.15);
}

float siSwashPulse(float a, float t) {
  float phase = t / SI_SWASH_PERIOD + siSwashAlong(a) * 0.045;
  float u = fract(phase);
  float rise = smoothstep(0.0, 0.30, u);
  float fall = 1.0 - smoothstep(0.30, 0.99, u);
  float pulse = rise * fall;
  pulse += 0.05 * sin(u * 12.566 + 1.0) * rise;
  return max(pulse, 0.0);
}

float siSwashLevel(vec2 p, float t) {
  float a = atan(p.y, p.x + 1e-5);
  float sets = siSwashSets(a, t);
  float pulse = siSwashPulse(a, t);
  float base = SI_SWASH_BASE + 0.012 * sin(t * 0.23 + a * 3.0);
  return base + SI_SWASH_AMP * sets * pulse + 0.008 * sin(p.x * 5.1 + p.y * 3.7 + t * 2.5) * pulse;
}

float siSwashMaxLevel(vec2 p, float t) {
  float a = atan(p.y, p.x + 1e-5);
  return SI_SWASH_BASE + SI_SWASH_AMP * siSwashSets(a, t) + SI_SWASH_WET_EXTRA;
}
`
