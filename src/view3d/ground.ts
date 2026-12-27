import type { Board } from '../board.js'
import { apply, boundTransform, inverse } from '../geometry.js'
import type { Matrix } from '../geometry.js'
import { STRIDE } from '../model.js'
import type { Point } from '../model.js'
import type { Replay } from '../playback.js'
import { boundaries, density, polyline } from '../terrain.js'
import { transform, transformBounds, uePoint } from './coords3d.js'
import type { Bounds3, Mat4 } from './coords3d.js'
import type { LoadedMap } from './map-loader.js'

/** Real pawn tracks can use the capsule origin. Confirm it against observed shot origins.
 * Never snap samples to a mesh, which would erase jumps and move players between levels. */
export function pawnOrigin(replay: Replay) {
  if (replay.data.provenance.source === 'synthetic') return 0
  let total = 0, supported = 0
  for (const e of replay.data.events) {
    if (e.kind !== 'shot' || !e.at || !e.p) continue
    const pose = replay.pose(e.p, e.t, true)
    if (!pose) continue
    const dz = e.at[2] - pose.z
    if (Math.abs(dz - 76) <= 3 || Math.abs(dz - 58) <= 3) supported++
    if (++total === 80) break
  }
  return total >= 12 && supported / total >= 0.6 ? 100 : 0
}

export type Surface = { image: HTMLImageElement | HTMLCanvasElement, vertices: Float32Array, opacity: number }

/** The reference floor is below the lowest observed feet. Its contours are evidence of paths, not collision geometry. */
export class Ground {
  readonly bounds: Bounds3
  readonly floor: number
  readonly originCm: number
  readonly playable: Bounds3
  private top: number
  private inferred?: Surface
  private game?: Surface

  constructor(private board: Board) {
    const { minX, minY, maxX, maxY } = board.camera.bounds
    this.originCm = pawnOrigin(board.replay)
    const stride = Math.max(1, Math.ceil(board.replay.data.tracks.reduce((n, a) => n + a.samples.length / STRIDE, 0) / 4096))
    const heights: number[] = []
    let i = 0
    let min = Infinity, max = -Infinity
    board.replay.forEachPosition((_p, _round, _x, _y, z) => {
      z -= this.originCm
      if (i++ % stride === 0) heights.push(z)
      min = Math.min(min, z)
      max = Math.max(max, z)
    })
    this.floor = min === Infinity ? 0 : min
    this.top = max === -Infinity ? 0 : max
    this.bounds = transformBounds({ min: [minX, minY, this.floor], max: [maxX, maxY, this.top + 180] })
    heights.sort((a, b) => a - b)
    const low = heights[Math.floor(heights.length * 0.01)] ?? this.floor
    const high = heights[Math.floor(heights.length * 0.99)] ?? this.top
    this.playable = { min: [minX, minY, low], max: [maxX, maxY, high + 180] }
  }

  /** Large sky blockers and deep fall volumes can dwarf the playable levels in orbit. */
  fit(map: LoadedMap, matrix: Mat4) {
    const full = map.scene.bounds, observed = transformBounds(this.playable, matrix)
    const lower = observed.min[1] - 4, upper = observed.max[1] + 1.2
    const vertical = transform(matrix, [0, 0, 100], 0)
    const enabled = Math.abs(vertical[1] - 1) < 0.01 && upper > full.min[1] && lower < full.max[1] &&
      (full.max[1] > upper + 3 || full.min[1] < lower - 3) &&
      [0, 2].every(i => observed.max[i] > full.min[i] && observed.min[i] < full.max[i])
    const levels: Point = enabled ? [lower, upper] : [-1e20, 1e20]
    return { bounds: enabled ? observed : full, levels, enabled }
  }

  get surface() {
    const map = this.board.art.map
    if (!map) {
      this.game = undefined
      return this.inferred ??= this.contours()
    }
    if (this.game?.image !== map.image) this.game = this.plane(map.image, map.transform, map.opacity)
    return this.game
  }

  private plane(image: Surface['image'], matrix: Matrix, opacity: number): Surface {
    // The origin of an unflipped DOM texture is the top-left of the source image.
    const m = inverse(matrix)
    const vertex = (u: number, v: number) => [...uePoint([...apply(m, u, v), this.floor - 6]), u, v]
    return { image, opacity, vertices: new Float32Array([
      ...vertex(-0.4, -0.4), ...vertex(-0.4, 1.4), ...vertex(1.4, 1.4),
      ...vertex(1.4, 1.4), ...vertex(1.4, -0.4), ...vertex(-0.4, -0.4),
    ]) }
  }

  private contours() {
    const size = 1536, { bounds } = this.board.camera
    const matrix = boundTransform(bounds), field = density(this.board.replay, bounds)
    const image = document.createElement('canvas')
    image.width = image.height = size
    const ctx = image.getContext('2d')!
    ctx.scale(size, size)
    ctx.transform(...matrix)
    const pixel = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) / size
    const paint = (occupied: typeof field.occupied, fill: string, stroke: string, width: number) => {
      ctx.beginPath()
      for (const loop of boundaries({ ...field, occupied })) polyline(ctx, loop, true)
      ctx.fillStyle = fill
      ctx.fill('evenodd')
      ctx.strokeStyle = stroke
      ctx.lineWidth = width * pixel
      ctx.stroke()
    }
    paint(field.occupied, '#273c4b', '#657f91', 2.4)
    // Empty areas stay transparent so the grid can extend beyond the observation footprint.
    if (this.top - this.floor > 10) for (let band = 1; band <= 5; band++) {
      const high = field.occupied.slice()
      const level = this.floor + (this.top - this.floor) * band / 6
      let i = 0
      for (let k = 0; k < high.length; k++) if (high[k]) high[k] = Number(field.cells[i++].z - this.originCm >= level)
      paint(high, '#95cadd20', '#a0d0e359', 1.8)
    }
    return this.plane(image, matrix, 1)
  }
}
