import type { Bounds } from '../geometry.js'
import type { Point, ReplayEvent, Team } from '../model.js'
import { STRIDE } from '../model.js'
import { sampleAfter } from '../motion.js'
import type { Replay } from '../playback.js'
import { upperBound } from '../time.js'
import type { SelectedRound } from './filter.js'
import { accepts, metric } from './filter.js'
import { reading } from './trades.js'

export const binSize = 190
export const maxSide = 480
export type HeatMode = 'positions' | 'kills' | 'deaths' | 'first' | 'firstloss' | 'plants' | 'placements' | 'coverage'
export type HeatOptions = { mode?: HeatMode, bounds?: Bounds, raster?: boolean }
const extent = binSize * maxSide / 2

export function gridBounds(bounds: Bounds = { minX: -extent, minY: -extent, maxX: extent, maxY: extent }) {
  const { minX, maxX, minY, maxY } = bounds
  if (![minX, maxX, minY, maxY].every(n => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) ||
      minX >= maxX || minY >= maxY) throw new RangeError('Invalid coaching bounds')
  const left = Math.floor(minX / binSize), top = Math.floor(minY / binSize)
  const width = Math.ceil(maxX / binSize) - left, height = Math.ceil(maxY / binSize) - top
  if (width > maxSide || height > maxSide || width < 1 || height < 1) throw new RangeError('Coaching grid exceeds 480 bins')
  return { x: left * binSize, y: top * binSize, width, height }
}

export type GridBounds = ReturnType<typeof gridBounds>
export type HeatGrid = GridBounds & {
  mode: HeatMode
  counts: Uint32Array
  firstTime: Float64Array
  observations: number
  offGrid: number
  missingPosition: number
  missingGeometry: number
  eventLocations: number
  held: number
  interpolated: number
  sampled: number
  raster?: { width: number, height: number, size: number, pixels: Uint8ClampedArray }
}

/** One engine owns one working set. Raster conversion overwrites each float after its last read. */
export class HeatScratch {
  private counts = new Uint32Array(maxSide ** 2)
  private times = new Float64Array(maxSide ** 2)
  readonly touched = new Uint8Array(maxSide ** 2)
  private pixels?: Float32Array
  get field() { return this.pixels ??= new Float32Array(maxSide ** 2) }
  get bytes() { return this.counts.byteLength + this.times.byteLength + this.touched.byteLength + (this.pixels?.byteLength ?? 0) }

  grid(mode: HeatMode, bounds: GridBounds): HeatGrid {
    const n = bounds.width * bounds.height
    return { ...bounds, mode, counts: this.counts.subarray(0, n).fill(0), firstTime: this.times.subarray(0, n).fill(0),
      observations: 0, offGrid: 0, missingPosition: 0, missingGeometry: 0, eventLocations: 0,
      sampled: 0, held: 0, interpolated: 0 }
  }
}

function bin(grid: GridBounds, x: number, y: number) {
  const i = Math.floor((x - grid.x) / binSize), j = Math.floor((y - grid.y) / binSize)
  return i < 0 || j < 0 || i >= grid.width || j >= grid.height ? -1 : j * grid.width + i
}
export function inspectCell(grid: HeatGrid, x: number, y: number) {
  const k = bin(grid, x, y)
  if (k >= 0) return { count: grid.counts[k], t: grid.counts[k] ? grid.firstTime[k] : undefined }
  return undefined
}

function increment(grid: HeatGrid, k: number, t: number) {
  if (!grid.counts[k] || t < grid.firstTime[k]) grid.firstTime[k] = t
  grid.counts[k]++
}

function add(grid: HeatGrid, t: number, x: number, y: number) {
  const k = bin(grid, x, y)
  grid.observations++
  if (k < 0) grid.offGrid++
  else increment(grid, k, t)
}

/** Same death-tick ownership as Replay.forEachPosition, with a resumable cursor. */
function* positions(replay: Replay, scope: SelectedRound, grid: HeatGrid) {
  for (const [p, a] of replay.tracks) {
    if (!accepts(scope, p)) continue
    const stats = replay.lives.stats.get(p)!
    const start = scope.round.start
    let cursor = upperBound(stats, start - 1)
    for (let i = sampleAfter(a, start - 1); i < a.length && a[i] <= scope.through; i += STRIDE) {
      if (!(i % (STRIDE * 256))) yield
      while (cursor < stats.length && stats[cursor].t <= a[i]) cursor++
      const death = stats[cursor - 1]?.death
      if (death && death.t >= start && death.t < a[i]) continue
      add(grid, a[i], a[i + 1], a[i + 2])
    }
  }
}

function turn(a: Point, b: Point, c: Point) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/** The bridge supplies hulls. Reject degenerate or crossing rings before filling their interior. */
function* validHull(points: Point[]) {
  const n = points.length
  if (n < 3 || n > 256) return false
  let area = 0
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n]
    if (a[0] === b[0] && a[1] === b[1]) return false
    area += turn(points[0], a, b)
    for (let j = i + 2; j < n; j++) {
      if (!i && j === n - 1) continue
      const c = points[j], d = points[(j + 1) % n]
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
          Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue
      if (turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0) return false
    }
    if (!((i + 1) % 8)) yield
  }
  return !!area
}

function inside(points: Point[], x: number, y: number) {
  let odd = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [a, b] = points[j], [c, d] = points[i]
    const cross = (x - a) * (d - b) - (y - b) * (c - a)
    if (!cross && x >= Math.min(a, c) && x <= Math.max(a, c) && y >= Math.min(b, d) && y <= Math.max(b, d)) return true
    if ((b > y) !== (d > y) && (cross < 0) === (d > b)) odd = !odd
  }
  return odd
}

function* footprint(grid: HeatGrid, touched: Uint8Array, t: number, x: number, y: number, radius: number, points?: Point[]) {
  let left = x - radius, right = x + radius, top = y - radius, bottom = y + radius
  if (points) {
    for (let i = 0; i < points.length; i++) {
      const [a, b] = points[i]
      left = Math.min(left, a); right = Math.max(right, a)
      top = Math.min(top, b); bottom = Math.max(bottom, b)
    }
  }
  grid.observations++
  if (left < grid.x || top < grid.y || right > grid.x + grid.width * binSize ||
      bottom > grid.y + grid.height * binSize) grid.offGrid++
  const i0 = Math.max(0, Math.ceil((left - grid.x) / binSize - 0.5))
  const i1 = Math.min(grid.width - 1, Math.floor((right - grid.x) / binSize - 0.5))
  const j0 = Math.max(0, Math.ceil((top - grid.y) / binSize - 0.5))
  const j1 = Math.min(grid.height - 1, Math.floor((bottom - grid.y) / binSize - 0.5))
  let work = 0
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    work += points?.length ?? 1
    if (work >= 512) { yield; work = 0 }
    const k = j * grid.width + i
    if (touched[k] && grid.firstTime[k] <= t) continue
    const cx = grid.x + (i + 0.5) * binSize, cy = grid.y + (j + 0.5) * binSize
    if (points ? inside(points, cx, cy) : (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) {
      if (touched[k]) grid.firstTime[k] = t
      else { touched[k] = 1; increment(grid, k, t) }
    }
  }
}

function* utility(grid: HeatGrid, scratch: HeatScratch, scope: SelectedRound, e: ReplayEvent) {
  if (e.estimate || e.emptyPatch || e.active === false || e.end === e.t || !accepts(scope, e.p)) return
  if (grid.mode === 'placements') {
    if (e.kind !== 'smoke' && e.kind !== 'ground' && e.kind !== 'trap') return
    if (e.at) add(grid, e.t, e.at[0], e.at[1])
    else grid.missingPosition++
  } else if (e.kind === 'patch') {
    let points = e.points
    if (!e.active || !points || points.length < 3 || points.length > 257) { grid.missingGeometry++; return }
    const last = points.at(-1)!
    if (last[0] === points[0][0] && last[1] === points[0][1]) points = points.slice(0, -1)
    if (!(yield* validHull(points))) { grid.missingGeometry++; return }
    yield* footprint(grid, scratch.touched, e.t, points[0][0], points[0][1], 0, points)
  } else if (e.kind === 'smoke') {
    if (!e.radius) { grid.missingGeometry++; return }
    const a = e.motion
    if (e.at) yield* footprint(grid, scratch.touched, e.t, e.at[0], e.at[1], e.radius)
    let seen = !!e.at
    if (a) for (let i = 0; i < a.length && a[i] <= scope.through && a[i] < (e.end ?? Infinity); i += 4) {
      if (!(i % 128)) yield
      yield* footprint(grid, scratch.touched, a[i], a[i + 1], a[i + 2], e.radius)
      seen = true
    }
    if (!seen) grid.missingPosition++
  }
}

function locationStats() {
  return { observed: 0, missingPosition: 0, absentEvent: 0, unknown: 0, eventLocations: 0 }
}
export function heatSummary() {
  return { firstBloods: locationStats(), firstDeaths: locationStats(), plants: { ...locationStats(), viaProxy: 0 },
    openings: metric(), attackPlants: metric() }
}
type Summary = ReturnType<typeof heatSummary>

function mark(replay: Replay, scope: SelectedRound, grid: HeatGrid | undefined, e: ReplayEvent,
              shooter: boolean, stats?: ReturnType<typeof locationStats>) {
  const p = shooter ? e.p : e.target
  if (!p || !accepts(scope, p)) return
  if (stats) stats.observed++
  const pose = reading(replay, p, e.t, scope.through)
  if (pose) {
    if (grid) { add(grid, e.t, pose.x, pose.y); grid[pose.source === 'sample' ? 'sampled' : pose.source]++ }
  } else if (!shooter && e.at) {
    if (stats) stats.eventLocations++
    if (grid) { add(grid, e.t, e.at[0], e.at[1]); grid.eventLocations++ }
  } else {
    if (stats) stats.missingPosition++
    if (grid) grid.missingPosition++
  }
}

function plant(scope: SelectedRound, grid: HeatGrid, summary: Summary, e: ReplayEvent | undefined,
               owner: Team | null | undefined, conflict: boolean, known: boolean) {
  const { plants, attackPlants } = summary
  const side = scope.round.attack
  const team = side ?? owner
  const unknown = conflict || !!(side && owner && owner !== side) || !e && !known
  if (scope.team && (!team || scope.team === team)) {
    if (unknown || !team) attackPlants.unknown++
    else { attackPlants.eligible++; if (e) attackPlants.observed++ }
  }
  if (unknown) { plants.unknown++; return }
  if (!e) { plants.absentEvent++; return }
  if (scope.team && !team) { plants.unknown++; return }
  if (scope.team && scope.team !== team) return
  if (scope.individual && !accepts(scope, e.p)) {
    if (!e.p || !owner && scope.team) plants.unknown++
    return
  }
  plants.observed++
  if (e.viaProxy) plants.viaProxy++
  if (!e.at) {
    plants.missingPosition++
    if (grid.mode === 'plants') grid.missingPosition++
  } else if (grid.mode === 'plants') add(grid, e.t, e.at[0], e.at[1])
}

export function* addHeat(replay: Replay, scope: SelectedRound, grid: HeatGrid, scratch: HeatScratch, summary: Summary) {
  const { round, index } = scope
  const { mode } = grid
  if (mode === 'positions') yield* positions(replay, scope, grid)
  if (mode === 'coverage') scratch.touched.fill(0, 0, grid.counts.length)
  const events = replay.events[index], tags = replay.analysis[index].kills
  const { layers } = replay.data.provenance
  let opener: ReplayEvent | undefined, planted: ReplayEvent | undefined
  let possibleOpener = false, plants = 0
  const roster = new Map(replay.data.players.map(p => [p.id, p.team]))
  for (let i = 0; i < events.length && events[i].t <= scope.through; i++) {
    if (!(i % 64)) yield
    const e = events[i]
    if (e.kind === 'kill') {
      if (e.t >= (round.live ?? round.start) && e.t <= (round.post ?? round.end)) {
        const killer = e.p && roster.get(e.p), victim = e.target && roster.get(e.target)
        if (!killer || !victim || killer !== victim) possibleOpener = true
      }
      if (tags.get(e)?.first) opener = e
      if (mode === 'kills' && replay.lives.credited.has(e)) mark(replay, scope, grid, e, true)
      if (mode === 'deaths' && replay.lives.deaths.has(e)) mark(replay, scope, grid, e, false)
    } else if (e.kind === 'plant' && !e.estimate && e.t >= (round.live ?? round.start) && e.t <= (round.post ?? round.end)) {
      plants++
      planted = e
    } else if ((mode === 'coverage' || mode === 'placements') &&
               (e.kind === 'smoke' || e.kind === 'patch' || e.kind === 'trap' || e.kind === 'ground')) {
      yield* utility(grid, scratch, scope, e)
    }
  }
  const { firstBloods, firstDeaths, openings } = summary
  // Duplicate reports of one death cannot resolve conflicting attributions.
  if (opener && replay.kills[index].some(e => e.t === opener!.t && e.target === opener!.target && e.p !== opener!.p)) {
    opener = undefined
  }
  if (opener) {
    openings.eligible++
    if (accepts(scope, opener.p)) openings.observed++
    mark(replay, scope, mode === 'first' ? grid : undefined, opener, true, firstBloods)
    mark(replay, scope, mode === 'firstloss' ? grid : undefined, opener, false, firstDeaths)
  } else if (!possibleOpener && (layers.kill === 'present' || layers.kill === 'empty')) {
    firstBloods.absentEvent++; firstDeaths.absentEvent++
  } else {
    firstBloods.unknown++; firstDeaths.unknown++; openings.unknown++
  }
  const owner = planted?.p ? roster.get(planted.p) : undefined
  plant(scope, grid, summary, planted, owner, plants > 1, layers.plant === 'present' || layers.plant === 'empty')
}
