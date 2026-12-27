import { interpolate, positionAt, sampleAfter } from './motion.js'
import type { Pose } from './motion.js'
import { labelFor } from './names.js'
import { roundInfo } from './rounds.js'
import type { RoundInfo } from './rounds.js'
import { nextSpike, spikeAt } from './spike.js'
import type { Spike, SpikeMoment } from './spike.js'
import { RoundAnalysis } from './tactics.js'
import { indexVitals } from './vitals.js'
import { advanceTime, inRound, lastAt, lastSeekTime, roundIndex, upperBound } from './time.js'
import type { Moment } from './time.js'
import { side, STRIDE } from './model.js'
import type { Bundle, Player, Point, ReplayEvent, Round, State, Team, Vec } from './model.js'

export * from './motion.js'
export * from './time.js'

export const speeds = [0.25, 0.5, 1, 2, 4, 8]
export interface PlayerFrame extends Player, Partial<Omit<State, 't' | 'p'>> {
  pose?: Pose
  kills: number
  deaths: number
  deadAt?: number
  death?: ReplayEvent
  deathPosition?: Vec
  roundKills: number
  roundDamage?: number
  clutch?: number
  blind: boolean
  ultimateActive: boolean
  carrier: boolean
}
const location = (pose?: Pose): Vec | undefined => pose && [pose.x, pose.y, pose.z]
type Stats = { kills: number, deaths: number, death?: ReplayEvent }

export const utility = new Set(['smoke', 'wall', 'ground', 'trap', 'patch', 'cells', 'blind'])
export const objective = new Set(['plant', 'defuse', 'explode', 'planting', 'defusing', 'drop', 'carry'])
export const significant = new Set(['kill', 'revive', 'plant', 'defuse', 'explode', 'ultimate', 'switch'])
export type Frame = {
  t: number
  index: number
  round: Round
  phase: 'BUY' | 'LIVE' | 'POST-PLANT' | 'POST-ROUND' | 'REPLAY'
  clock: number
  score: Record<Team, number>
  players: PlayerFrame[]
  spike?: Spike
  effects: ReplayEvent[]
  flashes: ReplayEvent[]
  feed: ReplayEvent[]
}

export class Replay {
  readonly tracks = new Map<number, Float64Array>()
  readonly events: ReplayEvent[][]
  readonly effects: ReplayEvent[][]
  readonly kills: ReplayEvent[][]
  readonly killList: ReplayEvent[] = []
  readonly killIndex = new Map<ReplayEvent, number>()
  readonly plants: (ReplayEvent | undefined)[]
  readonly firstHits: (ReplayEvent | undefined)[]
  readonly analysis: RoundAnalysis[]
  readonly rounds: RoundInfo[]
  private readonly spikes: SpikeMoment[][]
  private readonly vitals: ReturnType<typeof indexVitals>
  private readonly stats = new Map<number, (Moment & Stats)[]>()

  constructor(readonly data: Bundle) {
    const { rounds, players } = data
    for (const track of data.tracks) this.tracks.set(track.p, new Float64Array(track.samples))
    for (const p of players) this.stats.set(p.id, [])
    this.vitals = indexVitals(data)
    this.spikes = rounds.map(() => [])
    this.events = rounds.map(() => [])
    this.kills = rounds.map(() => [])
    this.effects = rounds.map(() => [])
    this.plants = rounds.map(() => undefined)
    this.firstHits = rounds.map(() => undefined)
    this.rounds = roundInfo(rounds)
    const teams = new Map(players.map(p => [p.id, p.team]))
    const add = (id: number, event: ReplayEvent, key: 'death' | 'kill' | 'revive') => {
      const t = event.t
      const list = this.stats.get(id)!
      const stats: Moment & Stats = { ...(list.at(-1) ?? { kills: 0, deaths: 0 }), t }
      if (key === 'death') {
        // A self-attributed Spike detonation ends the life without advancing AggregateDeaths.
        if (event.p !== id || !event.weapon || labelFor('weapons', event.weapon) !== 'Spike') stats.deaths++
        stats.death = event
      }
      if (key === 'kill') stats.kills++
      if (key === 'revive') stats.death = undefined
      list.push(stats)
    }
    for (const e of data.events) {
      const i = roundIndex(rounds, e.t)
      if (!inRound(rounds, i, e.t)) continue
      this.events[i].push(e)
      if (e.kind === 'plant') this.plants[i] ??= e
      const first = rounds[i].tactics?.firstHit
      if (!this.firstHits[i] && e.kind === 'damage' && !e.estimate && e.p && e.target && teams.get(e.p) && teams.get(e.target) &&
          (!rounds[i].tactics || first && e.t === first.t && e.p === first.p && e.target === first.target) &&
          (!e.weapon || labelFor('weapons', e.weapon) !== 'Spike') &&
          teams.get(e.p) !== teams.get(e.target) && (e.taken ?? e.amount ?? 0) > 0 &&
          e.t >= (rounds[i].live ?? rounds[i].start) && e.t <= (rounds[i].post ?? rounds[i].end)) this.firstHits[i] ??= e
      if (utility.has(e.kind) || e.kind === 'ultimate' || e.kind === 'ability') this.effects[i].push(e)
      if (e.kind === 'kill') {
        this.kills[i].push(e)
        this.killIndex.set(e, this.killList.length)
        this.killList.push(e)
        const previous = e.target && this.stats.get(e.target)?.at(-1)?.death
        if (e.target && (!previous || previous.t < rounds[i].start)) {
          if (e.p && e.p !== e.target && (!teams.get(e.p) || teams.get(e.p) !== teams.get(e.target))) add(e.p, e, 'kill')
          add(e.target, e, 'death')
        }
      }
      if (e.kind === 'revive' && e.p) add(e.p, e, 'revive')
      if (!objective.has(e.kind) && e.kind !== 'progress' && e.kind !== 'fuse') continue
      const entries = this.spikes[i], last = entries.at(-1), previous = spikeAt(last, e.t)
      const prior = previous ?? (last?.expires === e.t ? last : undefined)
      const owner = e.kind === 'plant' ? e.p : prior?.carrier
      let point
      if (!e.at && (e.kind === 'drop' || e.kind === 'plant')) {
        if (prior?.carrierProxy) point = positionAt(prior, e.t)
        else if (owner && !e.viaProxy) point = location(this.pose(owner, e.t, true))
      }
      const spike = nextSpike(previous, e, point)
      if (spike) entries.push({ ...spike, t: e.t })
    }
    this.analysis = rounds.map((round, i) =>
      new RoundAnalysis(data, round, this.events[i], (id, time) => !!this.pose(id, time, true)))
  }

  pose(id: number, t: number, fresh = false) {
    const samples = this.tracks.get(id)
    if (this.data.provenance.roster === 'actors' && samples && t > samples[samples.length - STRIDE]) return
    const round = this.data.rounds[roundIndex(this.data.rounds, t)]
    const [start, end] = this.motionBounds(id, t, round)
    return interpolate(samples, t, start, end, fresh)
  }

  motionBounds(id: number, t: number, round: Round) {
    return this.vitals.get(id)?.motionBounds(t, round.start, round.end) ?? [round.start, round.end]
  }

  forEachPosition(visit: (p: number, round: Round, x: number, y: number, z: number) => void, only?: Round) {
    const { rounds } = this.data
    for (const r of only ? [only] : rounds) {
      const end = lastSeekTime(rounds, r.number - 1)
      for (const [p, a] of this.tracks) {
        const stats = this.stats.get(p)!
        let cursor = upperBound(stats, r.start - 1)
        for (let i = sampleAfter(a, r.start - 1); i < a.length && a[i] <= end; i += STRIDE) {
          while (cursor < stats.length && stats[cursor].t <= a[i]) cursor++
          // Some pawns continue replicating after a kill. Retain the death tick itself.
          const death = stats[cursor - 1]?.death
          if (death && death.t >= r.start && death.t < a[i]) continue
          visit(p, r, a[i + 1], a[i + 2], a[i + 3])
        }
      }
    }
  }

  nextKill(t: number) { return this.killList[upperBound(this.killList, t)] as ReplayEvent | undefined }

  firstAction(index: number) {
    return this.firstHits[index] ?? this.analysis[index].kills.keys().next().value
  }

  nextInRound(t: number, selected?: ReplayEvent) {
    const index = selected && this.killIndex.get(selected)
    const next = index !== undefined ? this.killList[index + 1] : this.nextKill(t)
    const rounds = this.data.rounds
    if (next && roundIndex(rounds, next.t) === roundIndex(rounds, t)) return next
    return undefined
  }

  engagement(e: ReplayEvent) {
    const position = (id?: number) => id ? location(this.pose(id, e.t, true)) : undefined
    const from = position(e.p), to = position(e.target) ?? e.at
    const meters = from && to && e.p !== e.target ?
      Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]) / 100 : undefined
    const analysis = this.analysis[roundIndex(this.data.rounds, e.t)]
    return { from, to, meters, damage: analysis.damage.get(e), tags: analysis.kills.get(e) }
  }

  frame(t: number): Frame {
    const index = roundIndex(this.data.rounds, t)
    const round = this.data.rounds[index], analysis = this.analysis[index]
    const score = { ...(this.rounds[index - 1]?.score ?? { Red: 0, Blue: 0 }) }
    const spike = spikeAt(lastAt(this.spikes[index], t), t)
    const effects = this.effects[index].filter(e => e.t <= t && t < (e.end ?? e.t + 750))
    const events = this.events[index], kills = this.kills[index]
    const n = upperBound(kills, t)
    const feed = kills.slice(Math.max(0, n - 5), n).reverse()
    const flashes = events.slice(upperBound(events, t - 1900), upperBound(events, t))
      .filter(e => e.kind === 'kill' || (e.kind === 'shot' && t - e.t < 160) || (e.kind === 'damage' && t - e.t < 540))
    const players = this.data.players.map(p => {
      const stats = lastAt(this.stats.get(p.id)!, t)
      const death = stats?.death && stats.death.t >= round.start ? stats.death : undefined
      const tally = analysis.at(p.id, t)
      const clutch = analysis.clutches.find(c => c.p === p.id && c.t <= t && t < (c.end ?? round.post ?? round.end))
      const change = this.vitals.get(p.id)!.at(t)
      // Identity metadata cannot supply or override time-indexed state.
      const { id, team, agent, label, role } = p
      const pose = this.pose(id, death?.t ?? t, !!death)
      return {
        ...change, id, team, agent, label, role, pose, deadAt: death?.t, death, temporary: death ? undefined : change?.temporary,
        deathPosition: death && (location(pose) ?? death.at),
        roundKills: tally.kills, roundDamage: tally.damage, clutch: clutch?.against,
        kills: stats?.kills ?? 0, deaths: stats?.deaths ?? 0,
        blind: effects.some(e => e.kind === 'blind' && (e.target ?? e.p) === p.id),
        ultimateActive: effects.some(e => e.kind === 'ultimate' && e.p === p.id && e.end !== undefined),
        carrier: !spike?.carrierProxy && spike?.carrier === p.id,
      }
    })
    let clock = t - (round.live ?? round.start)
    let phase: Frame['phase'] = round.live === undefined ? 'REPLAY' : 'LIVE'
    if (round.live !== undefined && t < round.live) { phase = 'BUY'; clock = round.live - t }
    if (spike?.plantedAt !== undefined) {
      phase = 'POST-PLANT'
      clock = spike.seconds === undefined ? t - spike.plantedAt :
        Math.max(0, spike.seconds * 1000 - (t - (spike.fuseAt ?? t)))
    }
    if (spike?.status === 'defused' || spike?.status === 'exploded' ||
      round.post !== undefined && t >= round.post || round.winner && t >= round.end) {
      phase = 'POST-ROUND'
      clock = round.end - t
      if (round.winner) score[round.winner]++
    }
    return { index, t, round, players, score, spike, effects, flashes, feed, clock, phase }
  }

  step(t: number, direction: number) {
    const times: number[] = []
    for (const a of this.tracks.values()) {
      let offset = sampleAfter(a, t)
      if (direction < 0) {
        offset -= STRIDE
        if (a[offset] === t) offset -= STRIDE
      }
      while (offset >= 0 && offset < a.length) {
        const { rounds } = this.data
        if (inRound(rounds, roundIndex(rounds, a[offset]), a[offset])) { times.push(a[offset]); break }
        offset += direction < 0 ? -STRIDE : STRIDE
      }
    }
    return !times.length ? t : direction > 0 ? Math.min(...times) : Math.max(...times)
  }

  advance(t: number, deltaMs: number, loop: boolean, skipBuy = false) {
    return advanceTime(this.data.rounds, t, deltaMs, loop, skipBuy)
  }
}

export type Heat = { mode: 'positions' | 'kills' | 'deaths', who: 'all' | 'attack' | 'defend' | number, all: boolean }
export type Bin = { point: Point, count: number }
export function heatmap(replay: Replay, round: Round, options: Heat, size = 190): Bin[] {
  const bins = new Map<string, Bin>()
  const data = replay.data
  const teams = new Map(data.players.map(p => [p.id, p.team]))
  function add(p: number, r: Round, x: number, y: number) {
    if (options.who !== 'all' && options.who !== p && options.who !== side(teams.get(p), r)) return
    const i = Math.floor(x / size), j = Math.floor(y / size)
    const key = i + ',' + j
    const bin = bins.get(key) ?? { point: [(i + 0.5) * size, (j + 0.5) * size] as Point, count: 0 }
    bin.count++
    bins.set(key, bin)
  }
  if (options.mode === 'positions') {
    replay.forEachPosition(add, options.all ? undefined : round)
  } else {
    const source = options.mode === 'kills'
    for (const e of options.all ? replay.killList : replay.kills[round.number - 1]) {
      const p = source ? e.p : e.target
      if (!p) continue
      const pair = replay.engagement(e), at = source ? pair.from : pair.to
      if (at) add(p, data.rounds[roundIndex(data.rounds, e.t)], at[0], at[1])
    }
  }
  return Array.from(bins.values())
}
