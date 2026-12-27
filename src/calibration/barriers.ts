import { clamp, radians } from '../geometry.js'
import type { Vec } from '../model.js'
import type { MapCalibration } from './map-calibration.js'
import { add, dot, midpoint, scale, sub } from './spatial.js'
import type { Bounds3, Quad } from './spatial.js'

export type SpawnBarrier = {
  name: string
  positionUeCm: Vec
  pitchYawRollDeg: Vec
  scale: Vec
  meshBoundsCm: Bounds3 | null
}
export type BarrierGeometry = {
  barrier: SpawnBarrier
  estimated: boolean
  /** Bottom edge, then the corresponding top edge in reverse order. */
  quadUeCm: Quad
  /** Binary XYZ order. Only present when the pack supplies a collision box. */
  boxUeCm?: Vec[]
}

function intersect(a: Bounds3, b: Bounds3): Bounds3 {
  return { min: a.min.map((v, i) => Math.max(v, b.min[i])) as Vec,
    max: a.max.map((v, i) => Math.min(v, b.max[i])) as Vec }
}

/** Actor-local X spans mesh-backed walls. The bounds often include several metres behind the face.
 *  Transform-only spawn gates use local Y as their span. Their size is a visual estimate. */
export function barrierGeometry(barrier: SpawnBarrier, clip?: Bounds3): BarrierGeometry | undefined {
  const { positionUeCm: origin, meshBoundsCm: box, scale: size } = barrier
  const angle = radians(barrier.pitchYawRollDeg[1] % 360) + (box ? 0 : Math.PI / 2)
  const axis: Vec = [Math.cos(angle), Math.sin(angle), 0]
  let lo = -250 * Math.abs(size[1]), hi = -lo, bottom = origin[2], top = bottom + 400 * Math.abs(size[2])
  let center = origin
  let boxUeCm: Vec[] | undefined
  const bounds = box && clip ? intersect(box, clip) : box ?? clip
  if (bounds) {
    const { min, max } = bounds
    if (min.some((v, i) => v >= max[i])) return
    if (box) {
      boxUeCm = []
      for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) {
        for (const z of [min[2], max[2]]) boxUeCm.push([x, y, z])
      }
      lo = -Infinity
      hi = Infinity
      bottom = min[2]
      top = max[2]
      // Small actor/mesh placement differences must not put an entire face outside the AABB.
      center = origin.map((v, i) => clamp(v, min[i], max[i])) as Vec
    } else {
      bottom = Math.max(bottom, min[2])
      top = Math.min(top, max[2])
    }
    // Slab intersection along the wall's tangent also works for oblique gates.
    for (let i = 0; i < 2; i++) {
      if (Math.abs(axis[i]) < 1e-5) {
        axis[i] = 0
        if (center[i] < min[i] || center[i] > max[i]) return
      } else {
        const a = (min[i] - center[i]) / axis[i], b = (max[i] - center[i]) / axis[i]
        lo = Math.max(lo, Math.min(a, b))
        hi = Math.min(hi, Math.max(a, b))
      }
    }
  }
  if (hi <= lo || top <= bottom) return
  const at = (t: number, z: number): Vec => [center[0] + t * axis[0], center[1] + t * axis[1], z]
  return { barrier, estimated: !box, boxUeCm, quadUeCm: [at(lo, bottom), at(hi, bottom), at(hi, top), at(lo, top)] }
}

const cache = new WeakMap<MapCalibration, readonly BarrierGeometry[]>()

export function spawnBarriers(map: MapCalibration): readonly BarrierGeometry[] {
  let result = cache.get(map)
  if (!result) {
    result = map.barriers.map(b => barrierGeometry(b, map.ueBoundsCm)).filter(b => b !== undefined)
    cache.set(map, result)
  }
  return result
}

/** Distance to the finite vertical quad, in centimetres. This is a static placement check only. */
export function barrierDistanceCm(point: Vec, { quadUeCm: [a, b, c] }: BarrierGeometry) {
  const span = sub(b, a)
  const at = add(a, scale(span, clamp(dot(sub(point, a), span) / dot(span, span), 0, 1)))
  at[2] = clamp(point[2], a[2], c[2])
  return Math.hypot(...sub(point, at))
}

export function findSpawnBarrier(map: MapCalibration, point: Vec, toleranceCm = 5) {
  return spawnBarriers(map).find(gate => barrierDistanceCm(point, gate) <= toleranceCm)
}

/** A crossing requires a point on each side, inside the gate span and height at the time of crossing. */
export function crossesBarrier(a: Vec, b: Vec, { quadUeCm: [p, q, r] }: BarrierGeometry) {
  const dx = q[0] - p[0], dy = q[1] - p[1]
  const side = (v: Vec) => dx * (v[1] - p[1]) - dy * (v[0] - p[0])
  const from = side(a), to = side(b)
  if (from * to >= 0) return false
  const at = add(a, scale(sub(b, a), from / (from - to)))
  const horizontal = dot(sub(at, midpoint(p, q)), sub(q, p))
  return at[2] >= p[2] && at[2] <= r[2] && Math.abs(horizontal) <= (dx * dx + dy * dy) / 2
}
