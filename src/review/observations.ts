import type { Bundle, Point, ReplayEvent, Round, Vec } from '../model.js'
import { inRound, lastAt, roundIndex, upperBound } from '../time.js'
import type { Family, PointStep, Review, Vertex, WallPath, Window } from './types.js'

type RecordOf<K extends Family> = NonNullable<Review[K]> extends Array<infer R> ? R : NonNullable<Review[K]>
type Item = { [K in Family]: { family: K, row: RecordOf<K> } }[Family] |
  { family: 'ultFlags' | 'ultPhases', row: ReplayEvent }
export type Group = Item['family']
export type Change = { held?: number, acquired?: number, gain?: number, removed?: number }
export type Observation = Item & {
  t: number, reveal: number, round: number, seekable: boolean
  i: number, child?: number, trace?: Trace, change?: Change, end?: number, at?: Vec
  decision?: boolean, summary?: boolean, receiptAt?: number
}

export type SpatialObservation = Extract<Observation, { family: 'deathSpots' | 'lastSeen' | 'forecasts' | 'projectileRuns' }>
export function isSpatial(item: Observation): item is SpatialObservation {
  return item.family === 'deathSpots' || item.family === 'lastSeen' ||
    item.family === 'forecasts' || item.family === 'projectileRuns'
}

/** The inclusive, observed prefix. Stateless so reverse seeks never expose stale vertices. */
export function sampleCount(points: Vertex[], t: number) {
  let lo = 0, hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid][0] <= t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Derive movements only between two complete balances. Never initialize a missing counter to zero. */
export function balances(steps: PointStep[]) {
  const byPlayer = new Map<number, Change>()
  return steps.map(row => {
    if (row.interrupted) { byPlayer.delete(row.p); return }
    const before = byPlayer.get(row.p)
    const held = row.held ?? before?.held, acquired = row.acquired ?? before?.acquired
    const next: Change = { held, acquired }
    if (before?.held !== undefined && before.acquired !== undefined && acquired !== undefined && held !== undefined) {
      next.gain = acquired - before.acquired
      next.removed = next.gain + before.held - held
    }
    byPlayer.set(row.p, next)
    return next
  })
}

export class Trace {
  readonly starts: { t: number, offset: number }[] = []
  readonly size: number
  readonly t: number
  readonly last: number

  constructor(readonly path: WallPath) {
    this.t = path.pieces[0][0][0]
    this.last = path.pieces.at(-1)!.at(-1)![0]
    let offset = 0
    for (const piece of path.pieces) {
      this.starts.push({ t: piece[0][0], offset })
      offset += piece.length
    }
    this.size = offset
  }

  count(t: number) {
    if (t >= this.last) return this.size
    const i = upperBound(this.starts, t) - 1
    if (i < 0) return 0
    return this.starts[i].offset + sampleCount(this.path.pieces[i], t)
  }

  piece(n: number) {
    let lo = 0, hi = this.starts.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (this.starts[mid].offset <= n) lo = mid
      else hi = mid
    }
    return lo
  }

  vertex(n: number): Vertex {
    const i = this.piece(n)
    return this.path.pieces[i][n - this.starts[i].offset]
  }

  active(t: number) {
    const w = this.path.active && lastAt(this.path.active, t)
    return w !== undefined && w.end !== undefined && t < w.end
  }

  /** Preserve the newest prefix tail when capped. A discarded point always breaks the stroke. */
  visit(count: number, budget: number, emit: (point: Point, connect: boolean, z: number) => void) {
    const start = Math.max(0, count - budget)
    let cursor = start
    for (let i = this.piece(start); cursor < count; i++) {
      const piece = this.path.pieces[i]
      for (let j = cursor - this.starts[i].offset; j < piece.length && cursor < count; j++, cursor++) {
        const [, x, y, z] = piece[j]
        emit([x, y], cursor > start && j > 0 && (piece[j - 1][1] !== x || piece[j - 1][2] !== y), z)
      }
    }
    return count - start
  }
}

function resultAt(rounds: Round[], index: number) {
  return rounds[index].post ?? rounds[index + 1]?.start ?? Infinity
}

const byTime = (a: Observation, b: Observation) => a.t - b.t
const byReveal = (a: Observation, b: Observation) => a.reveal - b.reveal || byTime(a, b)

/** Observation and reveal clocks may differ. Binary-search the latter when spoiler protection is on. */
export class List {
  readonly revealed: Observation[]
  constructor(readonly items: Observation[]) {
    items.sort(byTime)
    this.revealed = items.some(row => row.reveal !== row.t) ? items.slice().sort(byReveal) : items
  }

  visible(through: number) {
    if (through === Infinity) return { items: this.items, count: this.items.length }
    const items = this.revealed
    let lo = 0, hi = items.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (items[mid].reveal <= through) lo = mid + 1
      else hi = mid
    }
    return { items, count: lo }
  }
}

const annotated = new Set<Group>(['transitions', 'votes', 'timeouts', 'timerPauses', 'ultUses', 'ultFlags', 'ultPhases'])
export const isAnnotated = (item: Observation) => annotated.has(item.family)

export type Band = {
  marks: Observation[], dots: Observation[], traces: Trace[], intervals: Observation[], spatial: SpatialObservation[]
  expiry?: ReturnType<typeof spatialExpiry>
}

const probeLimit = 256, blockSize = 32
export const spatialPulseMs = 350

/** Dense rounds can have thousands of single-sample flights between two sightings.
 * Index conservative display deadlines in blocks so expired rows cost no paint probes.
 * A later receipt only shortens a deadline at or after its own observation time. */
function spatialExpiry(rows: SpatialObservation[]) {
  const times = new Float64Array(rows.length), blocks = new Float64Array(Math.ceil(rows.length / blockSize))
  const plans = new Map<number, number>(), seen = new Map<number, number>()
  const until = (next: Map<number, number>, id: number, t: number) => {
    const replacement = next.get(id)
    next.set(id, t)
    return replacement === t ? -1 : replacement ?? Infinity
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const item = rows[i], { t } = item
    switch (item.family) {
      case 'deathSpots': times[i] = item.row.targets ? t + spatialPulseMs : -1; break
      case 'lastSeen': times[i] = item.row.p ? until(seen, item.row.p, t) : t + spatialPulseMs; break
      case 'forecasts':
        times[i] = Math.min(until(plans, item.row.object, t), t + Math.ceil(item.row.path.at(-1)!.elapsedSeconds * 1000))
        break
      case 'projectileRuns': times[i] = item.row.samples.at(-1)![0]; break
    }
    const block = Math.floor(i / blockSize)
    blocks[block] = Math.max(blocks[block], times[i])
  }
  return { times, blocks }
}

/** Newest receipts first, independently of the previous playhead. Return true on truncation. */
export function visitSpatial({ spatial, expiry }: Band, t: number, visit: (item: SpatialObservation) => void) {
  let remaining = probeLimit
  for (let i = upperBound(spatial, t) - 1; i >= 0; i--) {
    if (expiry) {
      const block = Math.floor(i / blockSize)
      if (expiry.blocks[block] < t) { i = block * blockSize; continue }
      if (expiry.times[i] < t) continue
    }
    if (remaining-- === 0) return true
    visit(spatial[i])
  }
  return false
}

export class Observations {
  readonly all: List
  readonly groups = new Map<Group, List>()
  readonly bands: Band[]
  readonly duplicates = new Map<ReplayEvent, Trace>()

  constructor(bundle: Bundle, review: Review) {
    const { rounds, events } = bundle
    const groups = new Map<Group, Observation[]>(), entries: Observation[] = []
    this.bands = rounds.map(() => ({ marks: [], dots: [], traces: [], intervals: [], spatial: [] }))
    const add = (entry: Item, i: number, t: number, extra: Partial<Omit<Observation, 'family' | 'row'>> = {}) => {
      const index = roundIndex(rounds, t), seekable = inRound(rounds, index, t)
      const item: Observation = { ...entry, i, t, reveal: t, round: index, seekable, ...extra }
      entries.push(item)
      const group = groups.get(item.family) ?? []
      group.push(item)
      groups.set(item.family, group)
      if (!seekable) return
      const band = this.bands[index]
      if (isSpatial(item)) band.spatial.push(item)
      if (item.at) (item.end === undefined ? band.dots : band.intervals).push(item)
      if (isAnnotated(item)) {
        band.marks.push(item)
      }
    }
    const window = (entry: Item, i: number, w: Window, at?: Vec, child?: number, trace?: Trace) =>
      add(entry, i, w.t, { end: w.end, at, child, trace })
    review.wallPaths?.forEach((row, i) => {
      const trace = new Trace(row)
      this.bands[roundIndex(rounds, trace.t)].traces.push(trace)
      for (const ref of row.baseEvents ?? []) this.duplicates.set(events[ref], trace)
      add({ family: 'wallPaths', row }, i, trace.t, { trace })
      row.active?.forEach((w, j) => window({ family: 'wallPaths', row }, i, w, undefined, j, trace))
    })
    const deliveries = new Map(review.transfers?.map(row => [row.request, row.t]))
    review.gunRequests?.forEach((row, i) =>
      add({ family: 'gunRequests', row }, i, row.t, { receiptAt: deliveries.get(i) }))
    review.weaponDrops?.forEach((row, i) => add({ family: 'weaponDrops', row }, i, row.t, { at: row.at }))
    review.weaponPickups?.forEach((row, i) => add({ family: 'weaponPickups', row }, i, row.t, { at: row.at }))
    review.transfers?.forEach((row, i) => add({ family: 'transfers', row }, i, row.t,
      { at: row.pickup === undefined ? undefined : review.weaponPickups?.[row.pickup]?.at }))
    const changes = balances(review.ultSteps ?? [])
    review.ultSteps?.forEach((row, i) => add({ family: 'ultSteps', row }, i, row.t, { change: changes[i] }))
    review.ultUses?.forEach((row, i) => add({ family: 'ultUses', row }, i, row.t))
    review.orbPickups?.forEach((row, i) => add({ family: 'orbPickups', row }, i, row.t, { at: row.at }))
    const at = (ref: number, t: number) => {
      const e = events[ref]
      return e.t <= t && !e.estimate && !e.motion && !e.targeting ? e.at : undefined
    }
    review.skillLineage?.forEach((row, i) =>
      add({ family: 'skillLineage', row }, i, row.t, { at: at(row.event, row.t) }))
    review.activeEffects?.forEach((row, i) => window({ family: 'activeEffects', row }, i, row, at(row.event, row.t)))
    review.transitions?.forEach((row, i) => add({ family: 'transitions', row }, i, row.t, { round: row.r - 1,
      reveal: row.phase === 'result' ? Math.max(row.t, resultAt(rounds, row.r - 1)) : row.t }))
    const completion = review.matchEnd
    const finish = completion ? Math.max(completion.t, resultAt(rounds, rounds.length - 1)) : Infinity
    review.votes?.forEach((row, i) => {
      const summary = row.states.find(s => s.code === 3) ?? row.states.at(-1)!
      row.states.forEach((s, j) => add({ family: 'votes', row }, i, s.t, {
        child: j, decision: s.code === 3, summary: s === summary,
        reveal: completion?.vote === i && s.t >= summary.t ? Math.max(s.t, finish) : s.t,
      }))
    })
    review.timeouts?.forEach((row, i) => window({ family: 'timeouts', row }, i, row))
    review.timerPauses?.forEach((row, i) => add({ family: 'timerPauses', row }, i, row.t))
    if (completion) add({ family: 'matchEnd', row: completion }, 0, completion.t, { reveal: finish })
    review.spikeClocks?.forEach((row, i) => {
      const terminal = row.terminalAt ?? row.t
      const reveal = Math.max(terminal, resultAt(rounds, roundIndex(rounds, row.t)))
      add({ family: 'spikeClocks', row }, i, row.t, { reveal, at: at(row.event, row.t) })
    })
    review.deathSpots?.forEach((row, i) => add({ family: 'deathSpots', row }, i, row.t))
    review.lastSeen?.forEach((row, i) => add({ family: 'lastSeen', row }, i, row.t))
    review.forecasts?.forEach((row, i) => add({ family: 'forecasts', row }, i, row.t))
    review.projectileRuns?.forEach((row, i) => add({ family: 'projectileRuns', row }, i, row.t))
    // These are two distinct core signals. Neither is counted as another exact server mark.
    if (review.ultUses) events.forEach((row, i) => {
      if (row.kind === 'ultimate') window({ family: 'ultFlags', row }, i, row)
      if (row.kind === 'ability' && row.slot === 9 && !row.summon && !row.targeting && !row.projectile) {
        add({ family: 'ultPhases', row }, i, row.t)
      }
    })
    this.all = new List(entries)
    for (const [key, items] of groups) this.groups.set(key, new List(items))
    for (const band of this.bands) {
      const { dots, intervals, marks, spatial } = band
      spatial.sort(byTime)
      if (spatial.length > probeLimit) band.expiry = spatialExpiry(spatial)
      dots.sort(byTime)
      intervals.sort(byTime)
      marks.sort(byTime)
    }
  }
}
