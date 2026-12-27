/** CPU-side batches. Buffers grow geometrically and remain valid until their writer is reset. */
import { add, cross, scale, sub, unit } from '../calibration/spatial.js'
import { clamp } from '../geometry.js'
import type { Vec } from '../model.js'

export type Color = [number, number, number, number]
export type Mesh = {
  positions: Float32Array
  normals: Float32Array
  colors: Float32Array
  indices: Uint32Array
}
export type Lines = Mesh & { widths: Float32Array }
export type Geometry = { opaque: Mesh, translucent: Mesh, lines: Lines, truncated: boolean }

export const up: Vec = [0, 1, 0]
export const lift = ([x, y, z]: Vec, h: number): Vec => [x, y + h, z]
export const alpha = (c: Color, a: number): Color => [c[0], c[1], c[2], c[3] * clamp(a, 0, 1)]
export const tint = (rgb: number, a = 1): Color =>
  [(rgb >> 16 & 255) / 255, (rgb >> 8 & 255) / 255, (rgb & 255) / 255, a]

const maxVertices = 131072
const tau = 2 * Math.PI
const circle = Array.from({ length: 49 }, (_, i) => [Math.cos(tau * i / 48), -Math.sin(tau * i / 48)])

function grow(a: Float32Array<ArrayBuffer>, required: number) {
  if (required <= a.length) return a
  const next = new Float32Array(Math.max(a.length * 2, required))
  next.set(a)
  return next
}

export class MeshWriter {
  private positions = new Float32Array(256 * 3)
  private normals = new Float32Array(256 * 3)
  private colors = new Float32Array(256 * 4)
  private indices = new Uint32Array(512)
  protected vertices = 0
  protected count = 0
  truncated = false

  reset() {
    this.vertices = this.count = 0
    this.truncated = false
  }

  view(): Mesh {
    return { positions: this.positions.subarray(0, this.vertices * 3), normals: this.normals.subarray(0, this.vertices * 3),
      colors: this.colors.subarray(0, this.vertices * 4), indices: this.indices.subarray(0, this.count) }
  }

  protected reserve(vertices: number, indices: number) {
    const size = this.vertices + vertices
    if (size > maxVertices) {
      this.truncated = true
      return false
    }
    if (size * 3 > this.positions.length) {
      this.positions = grow(this.positions, size * 3)
      this.normals = grow(this.normals, size * 3)
      this.colors = grow(this.colors, size * 4)
    }
    if (this.count + indices > this.indices.length) {
      const next = new Uint32Array(Math.max(this.indices.length * 2, this.count + indices))
      next.set(this.indices)
      this.indices = next
    }
    return true
  }

  protected vertex(p: Vec, n: Vec, color: Color) {
    const i = this.vertices++
    this.positions.set(p, i * 3)
    this.normals.set(n, i * 3)
    this.colors.set(color, i * 4)
    return i
  }

  protected index(i: number) { this.indices[this.count++] = i }
  private face(a: number, b: number, c: number) {
    this.index(a)
    this.index(b)
    this.index(c)
  }

  triangle(a: Vec, b: Vec, c: Vec, color: Color) {
    const normal = unit(cross(sub(b, a), sub(c, a)))
    if (!Math.hypot(...normal) || !this.reserve(3, 3)) return
    this.face(this.vertex(a, normal, color), this.vertex(b, normal, color), this.vertex(c, normal, color))
  }

  quad(a: Vec, b: Vec, c: Vec, d: Vec, color: Color, endColor = color) {
    const normal = unit(cross(sub(b, a), sub(d, a)))
    if (!Math.hypot(...normal) || !this.reserve(4, 6)) return
    const i = this.vertex(a, normal, color)
    this.vertex(b, normal, color)
    this.vertex(c, normal, endColor)
    this.vertex(d, normal, endColor)
    this.face(i, i + 1, i + 2)
    this.face(i, i + 2, i + 3)
  }

  /** Latitude strips share smooth normals. Skip the collapsed triangle at each pole. */
  sphere(center: Vec, radius: number, color: Color, dome = false, segments: 12 | 24 | 48 = 24) {
    const rows = dome ? segments / 4 : segments / 2
    if (radius <= 0 || !this.reserve((rows + 1) * segments, rows * segments * 6)) return
    for (let row = 0; row <= rows; row++) {
      const latitude = row * tau / segments - (dome ? 0 : Math.PI / 2)
      const h = Math.sin(latitude), r = Math.cos(latitude)
      for (let col = 0; col < segments; col++) {
        const [x, z] = circle[col * 48 / segments]
        const n: Vec = [r * x, h, r * z]
        const i = this.vertex(add(center, scale(n, radius)), n, color)
        if (!row) continue
        const j = col === segments - 1 ? i + 1 - segments : i + 1
        if (row > 1 || dome) this.face(i - segments, j - segments, i)
        if (row < rows) this.face(j - segments, j, i)
      }
    }
  }

  cylinder(center: Vec, radius: number, height: number, color: Color, segments: 12 | 24 | 48 = 24) {
    if (radius <= 0 || height <= 0 || !this.reserve(4 * segments + 2, 12 * segments)) return
    const down: Vec = [0, -1, 0]
    const bottom = this.vertex(center, down, color), top = this.vertex(lift(center, height), up, color)
    for (let col = 0; col < segments; col++) {
      const [x, z] = circle[col * 48 / segments]
      const n: Vec = [x, 0, z], a = add(center, scale(n, radius)), b = lift(a, height)
      const i = this.vertex(a, n, color)
      this.vertex(b, n, color)
      this.vertex(a, down, color)
      this.vertex(b, up, color)
      const j = col === segments - 1 ? bottom + 2 : i + 4
      this.face(i, j, i + 1)
      this.face(j, j + 1, i + 1)
      this.face(bottom, j + 2, i + 2)
      this.face(top, i + 3, j + 3)
    }
  }

  /** Extrude a vertical screen between two ground points, preserving any endpoint elevation change. */
  wall(a: Vec, b: Vec, height: number, thickness: number, color: Color) {
    const normal = cross(sub(b, a), up)
    if (Math.hypot(...normal) < 1e-5 || height <= 0 || thickness <= 0) return
    const offset = scale(unit(normal), thickness / 2)
    const p = add(a, offset), q = add(b, offset), r = sub(b, offset), s = sub(a, offset)
    const u = lift(p, height), v = lift(q, height), w = lift(r, height), x = lift(s, height)
    this.quad(p, q, v, u, color)
    this.quad(q, r, w, v, color)
    this.quad(r, s, x, w, color)
    this.quad(s, p, u, x, color)
    this.quad(u, v, w, x, color)
    this.quad(s, r, q, p, color)
  }
}

export class LineWriter extends MeshWriter {
  private widths = new Float32Array(128)

  override view(): Lines { return { ...super.view(), widths: this.widths.subarray(0, this.count / 2) } }

  segment(a: Vec, b: Vec, color: Color, width = 1.5) {
    if (color[3] <= 0 || !this.reserve(2, 2)) return
    this.widths = grow(this.widths, this.count / 2 + 1)
    this.widths[this.count / 2] = width
    this.index(this.vertex(a, up, color))
    this.index(this.vertex(b, up, color))
  }

  ring(center: Vec, radius: number, color: Color, fraction = 1, width = 1.5, dashed = false) {
    if (radius <= 0) return
    const count = 48 * clamp(fraction, 0, 1)
    let previous = add(center, [radius, 0, 0])
    for (let i = 1; i <= Math.ceil(count); i++) {
      const [x, z] = i <= count ? circle[i] : [Math.cos(count * tau / 48), -Math.sin(count * tau / 48)]
      const next = add(center, [radius * x, 0, radius * z])
      if (!dashed || i % 2) this.segment(previous, next, color, width)
      previous = next
    }
  }
}

/** Pack the core renderer's instanced CSS-width line format into an optional reusable target. */
export function lineInstances(lines: Lines, target?: Float32Array) {
  const count = lines.indices.length / 2
  const buffer = target && target.length >= count * 11 ? target : new Float32Array(count * 11)
  for (let i = 0; i < count; i++) {
    const a = lines.indices[i * 2], b = lines.indices[i * 2 + 1], j = i * 11
    for (let k = 0; k < 3; k++) {
      buffer[j + k] = lines.positions[a * 3 + k]
      buffer[j + 3 + k] = lines.positions[b * 3 + k]
    }
    for (let k = 0; k < 4; k++) buffer[j + 6 + k] = lines.colors[4 * a + k]
    buffer[j + 10] = lines.widths[i]
  }
  return buffer.subarray(0, count * 11)
}

export class Batches {
  readonly opaque = new MeshWriter()
  readonly translucent = new MeshWriter()
  readonly lines = new LineWriter()
  reset() {
    this.opaque.reset()
    this.translucent.reset()
    this.lines.reset()
  }
  view(): Geometry {
    return { opaque: this.opaque.view(), translucent: this.translucent.view(), lines: this.lines.view(),
      truncated: this.opaque.truncated || this.translucent.truncated || this.lines.truncated }
  }
}
