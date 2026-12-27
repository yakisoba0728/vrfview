import type { Vec } from '../model.js'

export type Bounds3 = { min: Vec, max: Vec }
export type Quad = [Vec, Vec, Vec, Vec]

/** UE centimetres to the extraction pack's Y-up glTF metres. No map-specific offset. */
export const gltfPoint = ([x, y, z]: Vec): Vec => [x / 100, z / 100, -y / 100]
export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const unit = (a: Vec): Vec => scale(a, 1 / (Math.hypot(...a) || 1))
export const midpoint = (a: Vec, b: Vec): Vec => scale(add(a, b), 0.5)
export const within = (p: Vec, box: Bounds3, eps = 0) =>
  p.every((x, i) => x >= box.min[i] - eps && x <= box.max[i] + eps)
