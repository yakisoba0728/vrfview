/** Column-major 4×4 matrices, column vectors. Keep CPU math in double precision. */
import type { Vec } from '../model.js'
import type { Pose } from '../motion.js'
import { radians } from '../geometry.js'

export type Mat4 = readonly number[]
export type Bounds3 = { min: Vec, max: Vec }
export const identity: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
export const ueToGltf: Mat4 = [
  0.01, 0, 0, 0,
  0, 0, -0.01, 0,
  0, 0.01, 0, 0,
  0, 0, 0, 1,
]

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (v: Vec, k: number): Vec => [v[0] * k, v[1] * k, v[2] * k]
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec, b: Vec): Vec =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export function unit(v: Vec): Vec {
  const length = Math.hypot(...v)
  return length ? scale(v, 1 / length) : [0, 0, 0]
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16)
  for (let col = 0; col < 16; col += 4) for (let row = 0; row < 4; row++) {
    out[col + row] = a[row] * b[col] + a[4 + row] * b[col + 1] + a[8 + row] * b[col + 2] + a[12 + row] * b[col + 3]
  }
  return out
}

export const axes = (x: Vec, y: Vec, z: Vec, at: Vec): Mat4 => [...x, 0, ...y, 0, ...z, 0, ...at, 1]

/** Affine point (w=1) or displacement (w=0). Translations never affect a direction. */
export function transform(m: Mat4, [x, y, z]: Vec, w = 1): Vec {
  return [m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w]
}

/** Inverse transpose of an affine transform's linear part, plus winding sign. */
export function normalAxes(m: Mat4) {
  const a: Vec = [m[0], m[1], m[2]], b: Vec = [m[4], m[5], m[6]], c: Vec = [m[8], m[9], m[10]]
  const x = cross(b, c), det = dot(a, x)
  if (!Number.isFinite(det) || Math.abs(det) <= Number.EPSILON * Math.hypot(...a) * Math.hypot(...b) * Math.hypot(...c)) return
  const matrix = axes(scale(x, 1 / det), scale(cross(c, a), 1 / det), scale(cross(a, b), 1 / det), [0, 0, 0])
  return matrix.every(Number.isFinite) ? { matrix, mirrored: det < 0 } : undefined
}

export function affine(m: Mat4) {
  return m.length === 16 && m.every(x => Number.isFinite(Math.fround(x))) &&
    m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1
}

export function uePoint(p: Vec, matrix = ueToGltf): Vec {
  return transform(matrix, p)
}

export function position(p: Pose, offsetCm = 0): Vec {
  return [p.x, p.y, p.z + offsetCm]
}

export function ueForward(yaw: number, pitch: number): Vec {
  const y = radians(yaw % 360), p = radians(pitch % 360)
  return [Math.cos(y) * Math.cos(p), Math.sin(y) * Math.cos(p), Math.sin(p)]
}

export function direction(yaw: number, pitch: number, matrix = ueToGltf) {
  return unit(transform(matrix, ueForward(yaw, pitch), 0))
}

export const emptyBounds = (): Bounds3 => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] })
export function expand({ min, max }: Bounds3, point: Vec) {
  for (let i = 0; i < 3; i++) {
    min[i] = Math.min(min[i], point[i])
    max[i] = Math.max(max[i], point[i])
  }
}
export const center = (b: Bounds3) => scale(add(b.min, b.max), 0.5)
export function corners({ min, max }: Bounds3) {
  const out: Vec[] = []
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) {
    for (const z of [min[2], max[2]]) out.push([x, y, z])
  }
  return out
}

export function transformBounds(b: Bounds3, matrix = ueToGltf): Bounds3 {
  const result = emptyBounds()
  for (const p of corners(b)) expand(result, transform(matrix, p))
  return result
}
