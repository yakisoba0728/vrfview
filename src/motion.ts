import { STRIDE } from './model.js'
import type { Vec } from './model.js'

export type Pose = { x: number, y: number, z: number, yaw: number, pitch: number }
/** First sample strictly after t, returned as an offset in the interleaved buffer. */
export function sampleAfter(a: ArrayLike<number>, t: number, stride = STRIDE) {
  let low = 0, high = a.length / stride
  while (low < high) {
    const mid = (low + high) >>> 1
    if (a[mid * stride] <= t) low = mid + 1
    else high = mid
  }
  return low * stride
}

/** Placed objects hold their last observed location. Do not tween through walls. */
export function positionAt(e: { at?: Vec, motion?: number[] }, t: number): Vec | undefined {
  const a = e.motion
  const i = a ? sampleAfter(a, t, 4) : 0
  return a && i ? [a[i - 3], a[i - 2], a[i - 1]] : e.at
}

export function angleDelta(a: number, b: number) {
  return ((b - a) % 360 + 540) % 360 - 180
}
export const movementGap = 1250
export function continuous(a: ArrayLike<number>, i: number, j: number) {
  const elapsed = a[j] - a[i]
  const distance = Math.hypot(a[j + 1] - a[i + 1], a[j + 2] - a[i + 2], a[j + 3] - a[i + 3])
  return elapsed <= movementGap && distance < 1600 && (elapsed > 50 || distance < 500)
}
export function interpolate(a: ArrayLike<number> | undefined, t: number,
                            start = -Infinity, end = Infinity, fresh = false): Pose | undefined {
  if (!a || a.length < STRIDE || t < a[0]) return
  const j = sampleAfter(a, t), i = j - STRIDE
  if (a[i] < start || fresh && t - a[i] > movementGap) return
  // Hold across gaps and teleports instead of drawing a path through the map.
  const valid = j < a.length && a[j] < end && continuous(a, i, j)
  const u = valid ? (t - a[i]) / (a[j] - a[i]) : 0
  const mix = (k: number) => u ? a[i + k] + (a[j + k] - a[i + k]) * u : a[i + k]
  const angle = (k: number) => u ? (a[i + k] + angleDelta(a[i + k], a[j + k]) * u + 360) % 360 : a[i + k]
  return { x: mix(1), y: mix(2), z: mix(3), yaw: angle(4), pitch: angle(5) }
}
