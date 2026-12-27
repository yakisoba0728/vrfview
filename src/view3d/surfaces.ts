import type { Point, Vec } from '../model.js'
import type { Shape } from './scene.js'

const area = (a: Point, b: Point, c: Point) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

/** Ear clipping for simple concave recorded patches. Keep only the outline if ambiguous or too large. */
export function triangulate(points: Point[]): [Point, Point, Point][] {
  if (points.length > 256) return []
  const path = points.filter(([x, y], i) => {
    const [u, v] = points[(i + 1) % points.length]
    return x !== u || y !== v
  })
  const winding = Math.sign(path.reduce((sum, b, i) => sum + area([0, 0], b, path[(i + 1) % path.length]), 0))
  const triangles: [Point, Point, Point][] = []
  while (path.length >= 3) {
    const index = path.findIndex((b, i) => {
      const a = path.at(i - 1)!, c = path[(i + 1) % path.length]
      return area(a, b, c) * winding > 0 && !path.some(p => p !== a && p !== b && p !== c &&
        area(a, b, p) * winding >= 0 && area(b, c, p) * winding >= 0 && area(c, a, p) * winding >= 0)
    })
    if (index < 0) return []
    triangles.push([path.at(index - 1)!, path[index], path[(index + 1) % path.length]])
    path.splice(index, 1)
  }
  return triangles
}

type Vertex = [point: Vec, normal: Vec]
export type Range = { first: number, count: number }

/** One immutable vertex buffer shared by the tactical instances. Y is up in the unit shapes. */
export function unitShapes() {
  const vertices: number[] = []
  const ranges = {} as Record<Shape, Range>
  const triangle = (...corners: [Vertex, Vertex, Vertex]) => {
    for (const [point, normal] of corners) vertices.push(...point, ...normal)
  }
  const build = (name: Shape, fill: () => void) => {
    const first = vertices.length / 6
    fill()
    ranges[name] = { first, count: vertices.length / 6 - first }
  }
  function round(capsule: boolean) {
    const n = capsule ? 16 : 28, half = capsule ? 4 : 8
    const radius = capsule ? 0.4 : 1
    const vertex = (i: number, j: number): Vertex => {
      const longitude = i * Math.PI * 2 / n
      const top = j > half
      const latitude = ((top && capsule ? j - 1 : j) - half) / half * Math.PI / 2
      const x = Math.cos(longitude) * Math.cos(latitude), y = Math.sin(latitude), z = Math.sin(longitude) * Math.cos(latitude)
      return [[radius * x, radius * y + (capsule ? top ? 1.4 : 0.4 : 0), radius * z], [x, y, z]]
    }
    for (let j = 0; j < half * 2 + Number(capsule); j++) for (let i = 0; i < n; i++) {
      const a = vertex(i, j), b = vertex(i, j + 1), c = vertex(i + 1, j + 1), d = vertex(i + 1, j)
      triangle(a, b, c)
      triangle(a, c, d)
    }
  }
  build('capsule', () => round(true))
  build('sphere', () => round(false))
  build('disc', () => {
    const vertex = (i: number): Vertex => [[Math.cos(i * Math.PI / 24), 0, Math.sin(i * Math.PI / 24)], [0, 1, 0]]
    for (let i = 0; i < 48; i++) triangle([[0, 0, 0], [0, 1, 0]], vertex(i + 1), vertex(i))
  })
  build('triangle', () => {
    const n: Vec = [0, 0, 1]
    triangle([[0, 0, 0], n], [[1, 0, 0], n], [[0, 1, 0], n])
  })
  build('wall', () => {
    for (let k = 0; k < 3; k++) for (const sign of [-1, 1]) {
      const normal: Vec = [0, 0, 0]
      normal[k] = sign
      const point = (u: number, v: number): Vertex => {
        const p: Vec = [0, 0, 0]
        p[k] = sign === 1 ? 1 : 0
        p[(k + 1) % 3] = u
        p[(k + 2) % 3] = v
        p[2] -= 0.5
        return [p, normal]
      }
      const a = point(0, 0), b = point(1, 0), c = point(1, 1), d = point(0, 1)
      triangle(a, sign > 0 ? b : d, c)
      triangle(a, c, sign > 0 ? d : b)
    }
  })
  return { vertices: new Float32Array(vertices), ranges }
}
