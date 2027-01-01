import { finite, record, spatial } from './model.js'
import type { Point } from './model.js'
import type { Replay } from './playback.js'

export type Bounds = { minX: number, minY: number, maxX: number, maxY: number }
export type Matrix = [number, number, number, number, number, number] & { lift?: (z: number) => number }
export function transform(ctx: CanvasRenderingContext2D, [a, b, c, d, e, f]: Matrix) {
  ctx.transform(a, b, c, d, e, f)
}
export type Orientation = { rotation: number, flipX: boolean, flipY: boolean }
export const neutral = (): Orientation => ({ rotation: 0, flipX: false, flipY: false })
export const radians = (angle: number) => angle * Math.PI / 180
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
export const determinant = ([a, b, c, d]: Matrix) => a * d - b * c
export const apply = ([a, b, c, d, e, f]: Matrix, x: number, y: number): Point =>
  [a * x + c * y + e, b * x + d * y + f]
export const translation = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y]
export const scaling = (x: number, y = x): Matrix => [x, 0, 0, y, 0, 0]
export function compose([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f]
}
export function inverse(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m
  const det = determinant(m)
  // A zoomed-out camera can have a tiny, well-conditioned determinant.
  const tolerance = Number.EPSILON * (Math.abs(a * d) + Math.abs(b * c))
  if (!m.every(finite) || !finite(det) || Math.abs(det) <= tolerance) throw new Error('Singular map transform')
  const result: Matrix = [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
  if (!result.every(finite)) throw new Error('Map transform outside numeric range')
  return result
}

export function orientation(o: Orientation): Matrix {
  const cos = Math.cos(radians(o.rotation))
  const sin = Math.sin(radians(o.rotation))
  return compose([cos, sin, -sin, cos, 0, 0], scaling(o.flipX ? -1 : 1, o.flipY ? -1 : 1))
}

export function boundsOf(replay: Replay): Bounds {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  replay.forEachPosition((_p, _round, x, y) => {
    minX = Math.min(x, minX); maxX = Math.max(x, maxX)
    minY = Math.min(y, minY); maxY = Math.max(y, maxY)
  })
  if (minX === Infinity) return { minX: -450, minY: -450, maxX: 450, maxY: 450 }
  const pad = Math.max(450, Math.max(maxX - minX, maxY - minY) * 0.04)
  return { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad }
}

export function boundTransform(b: Bounds): Matrix {
  if (b.maxX <= b.minX || b.maxY <= b.minY) throw new Error('Invalid world bounds')
  const dx = b.maxX - b.minX, dy = b.maxY - b.minY
  return [0, -1 / dx, 1 / dy, 0, -b.minY / dy, b.maxX / dx]
}

/** Matrix from UE XY to the normalized minimap. The axes deliberately cross. */
export function calibration(input: unknown): Matrix {
  if (!record(input)) throw new Error('Expected a calibration object')
  let m: Matrix
  const { xMultiplier, yMultiplier, xScalarToAdd, yScalarToAdd } = input
  if (finite(xMultiplier) && finite(yMultiplier) && finite(xScalarToAdd) && finite(yScalarToAdd)) {
    m = [0, yMultiplier, xMultiplier, 0, xScalarToAdd, yScalarToAdd]
  } else if (Array.isArray(input.affine) && input.affine.length === 6 && input.affine.every(finite)) {
    m = input.affine as Matrix
  } else {
    const { minX, maxX, minY, maxY } = record(input.bounds) ? input.bounds : input
    if (!finite(minX) || !finite(minY) || !finite(maxX) || !finite(maxY)) {
      throw new Error('Expected multipliers, affine coefficients or world bounds')
    }
    m = boundTransform({ minX, minY, maxX, maxY })
  }
  const b = imageBounds(m)
  if (!Object.values(b).every(spatial) || b.maxX - b.minX < Number.EPSILON ||
    b.maxY - b.minY < Number.EPSILON) throw new Error('Map transform outside numeric range')
  return m
}

/** Solve a similarity in actual image pixels, then normalize each image axis. */
export function twoPoint(a: Point, b: Point, pixelA: Point, pixelB: Point,
                         width: number, height: number, mirrored = false): Matrix {
  if (distance(a, b) < 1 || distance(pixelA, pixelB) < 1 || width <= 0 || height <= 0) {
    throw new Error('Pick two distinct points on each surface')
  }
  const s = mirrored ? -1 : 1
  const dx = b[0] - a[0], dy = (b[1] - a[1]) * s
  const u = pixelB[0] - pixelA[0], v = pixelB[1] - pixelA[1]
  const norm = dx * dx + dy * dy
  const cos = (dx * u + dy * v) / norm, sin = (dx * v - dy * u) / norm
  const transform: Matrix = [cos, sin, -sin * s, cos * s,
    pixelA[0] - cos * a[0] + sin * a[1] * s, pixelA[1] - sin * a[0] - cos * a[1] * s]
  return calibration({ affine: compose(scaling(1 / width, 1 / height), transform) })
}

export function orientImage(m: Matrix, o: Orientation, w: number, h: number): Matrix {
  if (!o.flipX && !o.flipY && o.rotation % 360 === 0) return m
  const fromCenter = compose(translation(0.5, 0.5), scaling(1 / w, 1 / h))
  return compose(fromCenter, compose(inverse(orientation(o)), compose(inverse(fromCenter), m)))
}

/** All four normalized image corners in world space, including transparent margins. */
export function imageBounds(transform: Matrix): Bounds {
  const m = inverse(transform)
  const points = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 1, 1), apply(m, 0, 1)]
  const x = points.map(p => p[0]), y = points.map(p => p[1])
  return { minX: Math.min(...x), maxX: Math.max(...x), minY: Math.min(...y), maxY: Math.max(...y) }
}

/** Pick a 1, 2 or 5 unit distance. Its rendered length stays below 2.5 times the target. */
export function scaleBar(pixelsPerCm: number, width: number) {
  const pixelsPerMetre = 100 * pixelsPerCm
  const minimum = (width <= 310 ? 28 : 38) / pixelsPerMetre
  const unit = 10 ** Math.floor(Math.log10(minimum))
  const step = minimum <= unit ? 1 : minimum <= 2 * unit ? 2 : minimum <= 5 * unit ? 5 : 10
  const metres = Number((unit * step).toPrecision(1))
  return { metres, pixels: metres * pixelsPerMetre }
}

type Viewport = { width: number, height: number }
export function visible({ width, height }: Viewport, [x, y]: Point, pad = 0) {
  return x >= -pad && y >= -pad && x <= width + pad && y <= height + pad
}

/** Reject fully offscreen segments without moving the gradient or either endpoint. */
export function crosses({ width, height }: Viewport, [x, y]: Point, u: number, v: number, pad: number) {
  if (Math.max(x, u) < -pad || Math.min(x, u) > width + pad ||
      Math.max(y, v) < -pad || Math.min(y, v) > height + pad) return false
  if (x === u || y === v) return true
  const a = (-pad - x) / (u - x), b = (width + pad - x) / (u - x)
  const c = (-pad - y) / (v - y), d = (height + pad - y) / (v - y)
  return Math.max(Math.min(a, b), Math.min(c, d), 0) <= Math.min(Math.max(a, b), Math.max(c, d), 1)
}

export class Camera {
  center: Point = [0, 0]
  width = 1
  height = 1
  zoom = 1
  orientation: Orientation = neutral()
  orbit?: import('./isometric.js').Orbit
  private fitBounds?: Bounds
  constructor(public bounds: Bounds) { this.reset() }

  fit(bounds?: Bounds) {
    const prior = this.fitBounds ?? this.bounds
    const centered = this.zoom === 1 && this.center[0] === (prior.minX + prior.maxX) / 2 &&
      this.center[1] === (prior.minY + prior.maxY) / 2
    this.fitBounds = bounds
    if (centered) this.reset()
  }

  reset() {
    const b = this.fitBounds ?? this.bounds
    this.orbit?.reset()
    this.zoom = 1
    this.center = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]
  }

  get scale() {
    const b = this.fitBounds ?? this.bounds
    if (this.orbit) return this.orbit.scale(this, b)
    const dx = b.maxX - b.minX
    const dy = b.maxY - b.minY
    const rotated = this.orientation.rotation % 180 !== 0
    return this.zoom * Math.min(Math.max(1, this.width - (this.fitBounds ? 16 : 74)) / (rotated ? dx : dy),
      Math.max(1, this.height - (this.fitBounds ? 16 : 42)) / (rotated ? dy : dx))
  }

  get matrix() {
    const s = this.scale
    const linear = compose(orientation(this.orientation), [0, -s, s, 0, 0, 0])
    if (this.orbit) return this.orbit.matrix(this, linear)
    const [x, y] = apply(linear, ...this.center)
    return compose(translation(this.width / 2 - x, this.height / 2 - y), linear)
  }

  /** Expand the view in CSS pixels without refitting or moving the world. */
  padded(x: number, y: number) {
    const view = new Camera(this.bounds)
    view.width = this.width + x * 2
    view.height = this.height + y * 2
    view.center = this.center
    view.orientation = this.orientation
    view.zoom = this.scale / view.scale
    return view
  }

  world(point: Point) { return apply(inverse(this.matrix), ...point) }
  // A followed player may move beyond the minimap bounds.
  private move([x, y]: Point) {
    const b = this.fitBounds ?? this.bounds
    this.center = [clamp(x, b.minX, b.maxX), clamp(y, b.minY, b.maxY)]
  }
  pan(dx: number, dy: number) {
    if (!finite(dx) || !finite(dy)) return
    this.move(this.world([this.width / 2 - dx, this.height / 2 - dy]))
  }

  zoomAt(point: Point, ratio: number) {
    if (!point.every(finite) || !finite(ratio) || ratio <= 0) return
    const anchor = this.world(point)
    this.zoom = clamp(this.zoom * ratio, 0.5, 9)
    const after = this.world(point)
    this.move([this.center[0] + anchor[0] - after[0], this.center[1] + anchor[1] - after[1]])
  }
}
