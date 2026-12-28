import type { Bundle } from '../model.js'
import { Replay } from '../playback.js'
import { scoreOnly } from '../rounds.js'
import { economySeries, selectEconomy } from './economy.js'
import type { Catalogs, EconomyRound } from './economy.js'
import { metric, normalizeFilter, rate, revealBoundary, selectRounds } from './filter.js'
import type { Boundary, CoachingFilter, Filter, Metric, RevealOptions } from './filter.js'
import { addHeat, gridBounds, heatSummary, HeatScratch } from './heat.js'
import type { GridBounds, HeatOptions } from './heat.js'
import { rasterize } from './raster.js'
import { TradeCache, tradeSummary } from './trades.js'

export * from './filter.js'
export type { Catalogs, EconomyRound } from './economy.js'
export { binSize, gridBounds, inspectCell, maxSide } from './heat.js'
export type { HeatGrid, HeatMode, HeatOptions } from './heat.js'
export { fight, facing, reading, relativeBearing, tradeWindowMs } from './trades.js'
export type { Trade } from './trades.js'
export * from './strings.js'

export type CoachingOptions = RevealOptions & HeatOptions & Catalogs & {
  signal?: AbortSignal
  /** Last inclusive tick with trade observations when the kill stream is censored. */
  killObservedThrough?: number
}

function copyMetric({ observed, eligible, unknown }: Metric) { return { observed, eligible, unknown } }
function copyLocations({ observed, missingPosition, absentEvent, unknown, eventLocations }:
                       ReturnType<typeof heatSummary>['firstBloods']) {
  return { observed, missingPosition, absentEvent, unknown, eventLocations }
}

function* analyze(replay: Replay, filter: Filter, options: CoachingOptions, boundary: Boundary, bounds: GridBounds,
                  scratch: HeatScratch, tradeCache: TradeCache, cached?: EconomyRound[]) {
  const { selected, unknown, partial } = selectRounds(replay, filter, boundary)
  const grid = scratch.grid(options.mode ?? 'first', bounds)
  const summary = heatSummary(), trades = tradeSummary(), wins = metric()
  const series = cached ?? (yield* economySeries(replay, boundary, options))
  const economy = selectEconomy(series, selected)
  for (const scope of selected) {
    yield
    const { round, team } = scope
    if (scoreOnly(round)) continue
    if (team) {
      if (!round.winner) wins.unknown++
      else {
        wins.eligible++
        if (round.winner === team) wins.observed++
      }
    }
    yield* addHeat(replay, scope, grid, scratch, summary)
    yield* tradeCache.add(replay, scope, trades, options.killObservedThrough)
  }
  if (options.raster) yield* rasterize(grid, scratch)
  const scope = { team: filter.team, side: filter.side, individual: filter.playerIds !== 'all',
    selected: selected.length, unknown, partial }
  const metrics = { wins: copyMetric(wins), openings: copyMetric(summary.openings),
    attackPlants: copyMetric(summary.attackPlants), tradeReplies: copyMetric(trades.rate) }
  // Keep this allowlist independent of viewer state, event objects, map data and catalogues.
  const exportObject = {
    format: 'vrfview-coaching' as const, version: 1 as const,
    scope: { team: scope.team, side: scope.side, individual: scope.individual, selected: scope.selected, unknown, partial },
    metrics, firstBloods: copyLocations(summary.firstBloods), firstDeaths: copyLocations(summary.firstDeaths),
    plants: copyLocations(summary.plants), viaProxy: summary.plants.viaProxy,
    replies: trades.replies, noReply: trades.noReply, missingObservationWindow: trades.missingObservationWindow,
    comparableEquipmentRounds: economy.filter(row => row.Red.gap !== undefined).length,
    completePointRounds: economy.filter(row => row.Red.heldPoints !== undefined && row.Blue.heldPoints !== undefined).length,
  }
  return { series, snapshot: { scope, rounds: selected.map(s => s.round.number), wins, ...summary, trades,
    economy, grid, exportObject } }
}
export type CoachingSnapshot = ReturnType<typeof analyze> extends Generator<unknown, infer R> ?
  R extends { snapshot: infer S } ? S : never : never
export type CoachingDigest = Pick<CoachingSnapshot['exportObject'], 'scope' | 'metrics'>

/** Copy a fixed-size baseline for the next comparison only. */
export function pinComparison(snapshot: CoachingSnapshot): CoachingDigest {
  const { scope, metrics } = snapshot.exportObject
  return { scope: { ...scope }, metrics: { wins: copyMetric(metrics.wins), openings: copyMetric(metrics.openings),
    attackPlants: copyMetric(metrics.attackPlants), tradeReplies: copyMetric(metrics.tradeReplies) } }
}

export function difference(a: CoachingDigest, b: CoachingDigest, key: keyof CoachingDigest['metrics']) {
  if (a.scope.team !== b.scope.team || a.scope.side !== b.scope.side || a.scope.individual !== b.scope.individual ||
      a.scope.unknown || b.scope.unknown || a.scope.partial || b.scope.partial) return
  const left = rate(a.metrics[key]), right = rate(b.metrics[key])
  if (left === undefined || right === undefined) return
  return (right - left) * 100
}

export type CoachingJob = {
  /** Returns undefined while unfinished. Schedule the next slice outside the animation callback. */
  step(budgetMs?: number): CoachingSnapshot | undefined
  cancel(): void
}

/** One replay installation, one active job, one borrowed grid. Never keep a grid after a new query starts. */
export class CoachingEngine {
  readonly replay: Replay
  private scratch = new HeatScratch()
  private trades = new TradeCache()
  private tradeKey = ''
  private epoch = 0
  private time = -Infinity
  private cached?: { key: string, snapshot: CoachingSnapshot }
  private prices?: { key: string, weapons: Catalogs['weapons'], gear: Catalogs['gear'], series: EconomyRound[] }

  constructor(source: Bundle | Replay) {
    this.replay = source instanceof Replay ? source : new Replay(source)
  }

  get scratchBytes() { return this.scratch.bytes }

  clear() {
    this.epoch++
    this.trades = new TradeCache()
    this.cached = this.prices = undefined
  }

  start(filter: CoachingFilter = {}, options: CoachingOptions = {}): CoachingJob {
    options.signal?.throwIfAborted()
    options = { ...options }
    if (options.killObservedThrough !== undefined && !Number.isSafeInteger(options.killObservedThrough)) {
      throw new RangeError('Invalid kill observation boundary')
    }
    const t = options.playhead ?? this.replay.data.rounds[0].start
    if (t < this.time) this.clear()
    this.time = t
    const boundary = revealBoundary(this.replay, options)
    const normalized = normalizeFilter(filter), bounds = gridBounds(options.bounds)
    const tradeKey = JSON.stringify([options.generation ?? 0, !!options.hideWinners, options.killObservedThrough])
    if (this.tradeKey !== tradeKey) {
      this.trades = new TradeCache()
      this.tradeKey = tradeKey
    }
    const priceKey = JSON.stringify([options.generation ?? 0, boundary.last,
      boundary.through < (this.replay.data.rounds[boundary.last]?.live ?? 0)])
    const prices = this.prices
    const series = prices?.key === priceKey && prices.weapons === options.weapons && prices.gear === options.gear
      ? prices.series : undefined
    const key = JSON.stringify([priceKey, normalized, normalized.rounds === 'current' ? boundary.current : null, !!options.hideWinners,
      boundary.last === boundary.current ? boundary.through : null, options.mode ?? 'first', bounds,
      !!options.raster, options.killObservedThrough])
    const epoch = ++this.epoch
    let snapshot = series && this.cached?.key === key ? this.cached.snapshot : undefined
    if (!snapshot) this.cached = undefined
    const generator = analyze(this.replay, normalized, options, boundary, bounds, this.scratch, this.trades, series)
    const check = () => {
      options.signal?.throwIfAborted()
      if (epoch !== this.epoch) throw new DOMException('Superseded coaching query', 'AbortError')
    }
    return {
      cancel: () => { if (epoch === this.epoch) this.epoch++ },
      step: (budgetMs = 0.75) => {
        check()
        if (snapshot) return snapshot
        const deadline = performance.now() + Math.min(2, budgetMs)
        do {
          const next = generator.next()
          if (next.done) {
            check()
            snapshot = next.value.snapshot
            this.prices = { key: priceKey, weapons: options.weapons, gear: options.gear, series: next.value.series }
            this.cached = { key, snapshot }
            return snapshot
          }
        } while (performance.now() < deadline)
        return undefined
      },
    }
  }

  compute(filter: CoachingFilter = {}, options: CoachingOptions = {}) {
    const job = this.start(filter, options)
    let snapshot
    do { snapshot = job.step() } while (!snapshot)
    return snapshot
  }
}

/** Synchronous convenience for batch use. Interactive callers should reuse CoachingEngine.start. */
export function computeCoachingSnapshot(bundle: Bundle | Replay, filter: CoachingFilter = {}, options: CoachingOptions = {}) {
  options.signal?.throwIfAborted()
  return new CoachingEngine(bundle).compute(filter, options)
}
