import { apply, clamp, distance, inverse, transform } from './geometry.js'
import { t } from './i18n.js'
import type { Labels } from './labels.js'
import { foundryFloor } from './foundry.js'
import type { Bounds, Camera, Matrix } from './geometry.js'
import { side } from './model.js'
import type { Point } from './model.js'
import type { Replay } from './playback.js'
import { lastSeekTime } from './time.js'
import type { ImageLayer } from './assets.js'

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]
type Landmark = { point: Point, label: string, kind: 'attack' | 'defend' | 'site', estimated: boolean }

/** Median spawns resist players leaving early. Group only unlabelled plants by proximity. */
export function landmarks(replay: Replay) {
  if (replay.data.provenance.diagnostics.multipleMaps) return []
  const groups = new Map<string, Point[]>()
  const add = (label: string, point: Point) => {
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(point)
  }
  for (const [index, r] of replay.data.rounds.entries()) {
    const sample = Math.min(r.start + 850, lastSeekTime(replay.data.rounds, index))
    for (const player of replay.data.players) {
      const team = side(player.team, r)
      if (team === 'unknown') continue
      const pose = replay.pose(player.id, sample, true)
      if (pose) add(team, [pose.x, pose.y])
    }
  }
  const plants = replay.events.flatMap(rows => rows.filter(e => e.kind === 'plant' && e.at && !e.estimate))
  for (const e of plants) if (e.site) add(e.site, [e.at![0], e.at![1]])
  let unknown = 0
  for (const e of plants) {
    if (e.site) continue
    const point: Point = [e.at![0], e.at![1]]
    const found = Array.from(groups).find(([key, points]) => key !== 'attack' && key !== 'defend' &&
      points.some(other => distance(point, other) < 1350))
    add(found?.[0] ?? 'P' + (++unknown), point)
  }
  const result: Landmark[] = []
  for (const [label, points] of groups) {
    const point: Point = [median(points.map(q => q[0])), median(points.map(q => q[1]))]
    result.push({ label, point, kind: label === 'attack' || label === 'defend' ? label : 'site',
      estimated: !['A', 'B', 'C'].includes(label) })
  }
  return result
}

type Cell = { x: number, y: number, z: number, count: number }
export function density(replay: Replay, bounds: Bounds) {
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)
  const size = Math.max(85, span / 162)
  const width = Math.ceil((bounds.maxX - bounds.minX) / size) + 1
  const height = Math.ceil((bounds.maxY - bounds.minY) / size) + 1
  const counts = new Uint32Array(width * height), z = new Float64Array(counts.length)
  const point = (i: number, j: number): Point => [bounds.minX + size * i, bounds.minY + size * j]
  replay.forEachPosition((_p, _round, x, y, altitude) => {
    const col = Math.floor((x - bounds.minX) / size), row = Math.floor((y - bounds.minY) / size)
    const index = row * width + col
    counts[index]++
    z[index] += altitude
  })
  const occupied = new Uint8Array(counts.length)
  const cells: Cell[] = []
  const radius = clamp(Math.round(230 / size), 2, 4)
  const elevations: number[] = []
  // Broad kernel joins lanes. The fine, density-weighted kernel widens frequently held areas.
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const index = j * width + i
      if (!counts[index]) continue
      const level = z[index] / counts[index]
      elevations.push(level)
      const range = radius + (counts[index] > 50 ? 1 : 0)
      for (let dy = -range; dy <= range; dy++) {
        for (let dx = -range; dx <= range; dx++) {
          if (i + dx < 0 || i + dx >= width || j + dy < 0 || j + dy >= height) continue
          if (Math.hypot(dx, dy) > range + 0.15) continue
          const k = index + width * dy + dx
          if (!occupied[k] || counts[index] > counts[k]) {
            occupied[k] = 1
            if (!counts[k]) z[k] = level
          }
        }
      }
    }
  }
  const middleZ = median(elevations) ?? 0
  for (let k = 0; k < occupied.length; k++) {
    if (!occupied[k]) continue
    const [x, y] = point(k % width, Math.floor(k / width))
    cells.push({ x, y, z: counts[k] ? z[k] / counts[k] : z[k], count: counts[k] })
  }
  return { size, cells, middleZ, occupied, width, height, point }
}

function simplify(line: Point[], epsilon: number): Point[] {
  const keep = new Uint8Array(line.length)
  const last = line.length - 1
  keep[0] = keep[last] = 1
  const pending = [[0, last]]
  while (pending.length) {
    const [a, b] = pending.pop()!
    const [x, y] = line[a], dx = line[b][0] - x, dy = line[b][1] - y
    const den = dx * dx + dy * dy
    let max = epsilon, split = -1
    for (let i = a + 1; i < b; i++) {
      const px = line[i][0] - x, py = line[i][1] - y
      const u = den ? clamp((px * dx + py * dy) / den, 0, 1) : 0
      const dist = Math.hypot(px - dx * u, py - dy * u)
      if (dist > max) { max = dist; split = i }
    }
    if (split >= 0) {
      keep[split] = 1
      pending.push([a, split], [split, b])
    }
  }
  return line.filter((_, i) => keep[i])
}

/** Limit axial snapping to two cells of displacement. */
export function alignEdges(loop: Point[], size: number) {
  const lines = loop.slice(1).map(([x, y], i) => {
    const [x0, y0] = loop[i]
    const theta = Math.atan2(y - y0, x - x0)
    const aligned = Math.round(theta * 4 / Math.PI) * Math.PI / 4
    const angle = Math.abs(aligned - theta) < 0.25 ? aligned : theta
    return { x: (x0 + x) / 2, y: (y0 + y) / 2, u: Math.cos(angle), v: Math.sin(angle) }
  })
  const points = lines.map((a, i) => {
    const b = lines[(i + lines.length - 1) % lines.length]
    const det = a.u * b.v - a.v * b.u
    if (Math.abs(det) < 0.1) return loop[i]
    const t = ((b.x - a.x) * b.v - (b.y - a.y) * b.u) / det
    const point: Point = [a.x + a.u * t, a.y + a.v * t]
    return distance(point, loop[i]) <= size * 2 ? point : loop[i]
  })
  return [...points, points[0]]
}

/** Trace directed edges so holes remain holes even at diagonal contacts. */
export function boundaries(field: ReturnType<typeof density>) {
  const { width: w, height: h, point, occupied, size } = field
  const stride = w + 1, edges = new Map<number, number[]>()
  const edge = (from: number, to: number) => {
    if (!edges.has(from)) edges.set(from, [])
    edges.get(from)!.push(to)
  }
  for (let k = 0; k < occupied.length; k++) {
    if (!occupied[k]) continue
    const i = k % w, j = Math.floor(k / w), a = i + j * stride
    if (!j || !occupied[k - w]) edge(a, a + 1)
    if (i === w - 1 || !occupied[k + 1]) edge(a + 1, a + stride + 1)
    if (j === h - 1 || !occupied[k + w]) edge(a + stride + 1, a + stride)
    if (!i || !occupied[k - 1]) edge(a + stride, a)
  }
  const result: Point[][] = []
  for (const [start, choices] of edges) {
    while (choices.length) {
      let vertex = start
      const points: Point[] = []
      do {
        points.push(point(vertex % stride, Math.floor(vertex / stride)))
        vertex = edges.get(vertex)!.pop()!
      } while (vertex !== start)
      if (points.length > 6) {
        points.push(points[0])
        const simple = simplify(points, size * 1.32)
        if (simple.length >= 4) result.push(alignEdges(simple, size))
      }
    }
  }
  return result
}

export function polyline(ctx: CanvasRenderingContext2D | Path2D, points: Point[], close = false) {
  if (!points.length) return
  ctx.moveTo(...points[0])
  for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i])
  if (close) ctx.closePath()
}

function drawGrid(ctx: CanvasRenderingContext2D, camera: Camera) {
  const { width, height, matrix, scale } = camera
  ctx.fillStyle = '#0b1118'
  ctx.fillRect(0, 0, width, height)
  const origin = apply(matrix, 0, 0)
  const step = scale < 0.04 ? 1000 : scale > 0.12 ? 200 : 500
  const size = Math.max(12, scale * step)
  ctx.beginPath()
  for (let x = origin[0] % size; x < width; x += size) {
    ctx.moveTo(Math.floor(x) + 0.5, 0); ctx.lineTo(Math.floor(x) + 0.5, height)
  }
  for (let y = origin[1] % size; y < height; y += size) {
    ctx.moveTo(0, Math.floor(y) + 0.5); ctx.lineTo(width, Math.floor(y) + 0.5)
  }
  ctx.lineWidth = 1
  ctx.strokeStyle = '#18232d'
  ctx.stroke()
  ctx.fillStyle = '#32434e'
  for (let x = origin[0] % (size * 4); x < width; x += size * 4) {
    for (let y = origin[1] % (size * 4); y < height; y += size * 4) {
      ctx.fillRect(x - 2, y, 5, 1); ctx.fillRect(x, y - 2, 1, 5)
    }
  }
}

export class Terrain {
  private footprint = new Path2D()
  private high = new Path2D()
  private low = new Path2D()
  readonly middleZ: number
  readonly markers: Landmark[]
  readonly bounds: Bounds
  private readonly foundry: boolean
  constructor(replay: Replay, bounds: Bounds) {
    this.bounds = bounds
    this.foundry = replay.data.provenance.source === 'synthetic' && replay.data.map.name === 'Foundry'
    const field = density(replay, bounds)
    this.middleZ = field.middleZ
    this.markers = landmarks(replay)
    for (const border of boundaries(field)) polyline(this.footprint, border, true)
    const high = field.occupied.slice(), low = field.occupied.slice()
    let i = 0
    for (let k = 0; k < field.occupied.length; k++) {
      if (!field.occupied[k]) continue
      const z = field.cells[i++].z
      high[k] = z > this.middleZ + 120 ? 1 : 0
      low[k] = z < this.middleZ - 120 ? 1 : 0
    }
    for (const border of boundaries({ ...field, occupied: high })) polyline(this.high, border, true)
    for (const border of boundaries({ ...field, occupied: low })) polyline(this.low, border, true)
  }

  draw(ctx: CanvasRenderingContext2D, camera: Camera, image: ImageLayer | undefined,
       grid: boolean, corridors: boolean) {
    const { matrix, scale, width, height } = camera
    if (grid && !camera.orbit) drawGrid(ctx, camera)
    else { ctx.fillStyle = '#0b1118'; ctx.fillRect(0, 0, width, height) }
    ctx.save()
    transform(ctx, matrix)
    camera.orbit?.plane(ctx, camera.bounds, scale, grid)
    if (corridors && !image) this.floor(ctx, scale)
    if (image) {
      ctx.save()
      transform(ctx, inverse(image.transform))
      ctx.globalAlpha = image.opacity
      ctx.drawImage(image.image, 0, 0, 1, 1)
      ctx.restore()
    }
    ctx.restore()
  }

  private floor(ctx: CanvasRenderingContext2D, scale: number) {
    const b = this.bounds
    const pixel = 1 / scale
    const rim = this.footprint
    ctx.lineJoin = 'miter'
    ctx.miterLimit = 2.5
    ctx.lineWidth = 16 * pixel
    ctx.strokeStyle = '#14232d'
    ctx.stroke(rim)
    ctx.lineWidth = 10 * pixel
    ctx.strokeStyle = '#334656'
    ctx.stroke(rim)
    ctx.lineWidth = 7 * pixel
    ctx.strokeStyle = '#111b23'
    ctx.stroke(rim)
    const gradient = ctx.createLinearGradient(b.maxX, b.minY, b.minX, b.maxY)
    gradient.addColorStop(0, '#405461')
    gradient.addColorStop(1, '#293c49')
    ctx.fillStyle = gradient
    ctx.fill(rim, 'evenodd')
    ctx.save()
    ctx.clip(rim, 'evenodd')
    ctx.fillStyle = '#abcddd21'; ctx.fill(this.high)
    ctx.fillStyle = '#101b2655'; ctx.fill(this.low)
    ctx.lineWidth = pixel
    ctx.strokeStyle = '#d4eeff0d'
    ctx.beginPath()
    const spacing = Math.max(400, (b.maxX - b.minX) / 400, (b.maxY - b.minY) / 400)
    for (let x = Math.floor(b.minX / spacing) * spacing; x < b.maxX; x += spacing) {
      ctx.moveTo(x, b.minY); ctx.lineTo(x, b.maxY)
    }
    for (let y = Math.floor(b.minY / spacing) * spacing; y < b.maxY; y += spacing) {
      ctx.moveTo(b.minX, y); ctx.lineTo(b.maxX, y)
    }
    ctx.stroke()
    if (this.foundry) foundryFloor(ctx, scale)
    ctx.strokeStyle = '#080f1938'
    ctx.lineWidth = 10 * pixel
    ctx.stroke(rim)
    ctx.restore()
    ctx.strokeStyle = '#879da9'
    ctx.lineWidth = 1.3 * pixel
    ctx.stroke(rim)
  }

  annotations(ctx: CanvasRenderingContext2D, matrix: Matrix, scale: number, labels: Labels) {
    ctx.save()
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const marker of this.markers) {
      const [x, y] = apply(matrix, ...marker.point)
      if (marker.kind === 'site') {
        const r = clamp(scale * 730, 22, 125)
        const h = r * 0.76, v = r * 0.46
        ctx.beginPath()
        polyline(ctx, [[x - h, y - v], [x - v, y - h], [x + h, y - h], [x + h, y + v],
          [x + v, y + h], [x - h, y + h]], true)
        ctx.fillStyle = '#ffda6420'
        ctx.fill()
        ctx.setLineDash([5, 4])
        ctx.lineWidth = 1.25
        ctx.strokeStyle = '#f5c962ba'
        ctx.stroke()
        ctx.setLineDash([])
        const size = Math.floor(clamp(r * 0.86, 18, 36))
        ctx.font = `800 ${size}px system-ui`
        ctx.fillStyle = '#ffe19cc7'
        if (labels.reserve([x, y], ctx.measureText(marker.label).width, size)) {
          ctx.fillText(marker.label, x, y + 1)
        }
      } else {
        const attacking = marker.kind === 'attack'
        ctx.font = '700 10px system-ui'
        ctx.letterSpacing = '1.1px'
        ctx.fillStyle = attacking ? '#ff9a8c' : '#77efe0'
        const label = t(attacking ? 'attackSpawn' : 'defendSpawn')
        if (labels.reserve([x, y], ctx.measureText(label).width, 15)) ctx.fillText(label, x, y)
        ctx.letterSpacing = '0px'
      }
    }
    ctx.restore()
  }
}
