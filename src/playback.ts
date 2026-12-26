import { clamp } from './geometry.js'
import { side, STRIDE } from './model.js'
import type { Bundle, Player, Point, ReplayEvent, Round, State, Team, Vec } from './model.js'

export const speeds = [0.25, 0.5, 1, 2, 4, 8]
export const timeText = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
export type Pose = { x: number, y: number, z: number, yaw: number, pitch: number }
export interface PlayerFrame extends Player, Partial<Omit<State, 't' | 'p'>> {
  pose?: Pose
  kills: number
  deaths: number
  deadAt?: number
  blind: boolean
  ultimateActive: boolean
  carrier: boolean
}
type Spike = {
  status: 'carried' | 'dropped' | 'planting' | 'planted' | 'defusing' | 'defused' | 'exploded'
  carrier?: number
  planter?: number
  defuser?: number
  at?: Vec
  seconds?: number
  fuseAt?: number
  duration?: number
  progress?: number
  progressAt?: number
  plantedAt?: number
  site?: string
  expires?: number
  attemptEnd?: number
  motion?: number[]
}
type Moment = { t: number }
type SpikeMoment = Moment & Spike
type Stats = { kills: number, deaths: number, deadAt?: number }

export function upperBound<T extends Moment>(items: T[], t: number) {
  let low = 0, high = items.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (items[mid].t <= t) low = mid + 1
    else high = mid
  }
  return low
}
const lastAt = <T extends Moment>(rows: T[], t: number): T | undefined => rows[upperBound(rows, t) - 1]

/** First sample strictly after t, returned as an offset in the interleaved buffer. */
export function sampleAfter(a: ArrayLike<number>, t: number, stride = STRIDE) {
  let low = 0, high = a.length / stride
  while (low < high) {
    const mid = (low + high) >>> 1
    if (a[mid * stride] <= t) low = mid + 1
    else high = mid
  }
  return low * stride
}

/** Placed objects hold their last observed location. Do not tween through walls. */
export function positionAt(e: { at?: Vec, motion?: number[] }, t: number): Vec | undefined {
  const a = e.motion
  const i = a ? sampleAfter(a, t, 4) : 0
  return a && i ? [a[i - 3], a[i - 2], a[i - 1]] : e.at
}

export function angleDelta(a: number, b: number) {
  return ((b - a) % 360 + 540) % 360 - 180
}
export function interpolate(a: ArrayLike<number> | undefined, t: number): Pose | undefined {
  if (!a || a.length < STRIDE || t < a[0]) return
  const j = sampleAfter(a, t), i = j - STRIDE
  // Hold across gaps and teleports instead of drawing a path through the map.
  const valid = j < a.length && a[j] - a[i] <= 1250 && Math.hypot(a[j + 1] - a[i + 1], a[j + 2] - a[i + 2]) < 1600
  const u = valid ? (t - a[i]) / (a[j] - a[i]) : 0
  const mix = (k: number) => u ? a[i + k] + (a[j + k] - a[i + k]) * u : a[i + k]
  const angle = (k: number) => u ? (a[i + k] + angleDelta(a[i + k], a[j + k]) * u + 360) % 360 : a[i + k]
  return { x: mix(1), y: mix(2), z: mix(3), yaw: angle(4), pitch: angle(5) }
}

export function roundIndex(rounds: Round[], t: number) {
  let lo = 0, hi = rounds.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1
    if (rounds[mid].start <= t) lo = mid
    else hi = mid
  }
  return lo
}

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

function spikeAt(last: SpikeMoment | undefined, t: number): Spike | undefined {
  if (!last || last.expires !== undefined && t >= last.expires) return
  if (last.attemptEnd !== undefined && t >= last.attemptEnd) {
    if (last.status === 'defusing') return { ...last, status: 'planted', attemptEnd: undefined, defuser: undefined }
    if (last.status === 'planting') return last.carrier ? { ...last, status: 'carried', attemptEnd: undefined } : undefined
  }
  return last.motion ? { ...last, at: positionAt(last, t) } : last
}

function nextSpike(previous: Spike | undefined, e: ReplayEvent, point?: Vec): Spike | undefined {
  if (previous?.status === 'exploded' || previous?.status === 'defused') return
  if (e.kind === 'carry' && previous?.plantedAt === undefined) return { status: 'carried', carrier: e.p, expires: e.end }
  if (e.kind === 'drop' && previous?.plantedAt === undefined) return {
    status: 'dropped', at: e.at ?? point, motion: e.motion, expires: e.end,
  }
  if (e.kind === 'planting' && previous?.plantedAt === undefined && e.end !== undefined) return {
    status: 'planting', carrier: e.p ?? previous?.carrier, expires: previous?.expires, attemptEnd: e.end,
  }
  if (e.kind === 'plant') return {
    status: 'planted', at: e.at ?? point, plantedAt: e.t, site: e.site, planter: e.p,
    seconds: e.seconds, duration: e.seconds, fuseAt: e.t,
  }
  if (e.kind === 'defuse' || e.kind === 'explode') {
    return { ...previous, status: e.kind === 'defuse' ? 'defused' : 'exploded', carrier: undefined,
      at: e.at ?? previous?.at, expires: undefined, attemptEnd: undefined,
      defuser: e.kind === 'defuse' ? e.p ?? previous?.defuser : undefined }
  }
  if (previous?.plantedAt === undefined) return
  if (e.kind === 'defusing') return {
    ...previous, status: e.active === false ? 'planted' : 'defusing', progressAt: e.t,
    progress: e.seconds ?? previous.progress, attemptEnd: e.end, defuser: e.active === false ? undefined : e.p,
  }
  if (e.kind === 'fuse') return { ...previous, seconds: e.seconds, duration: previous.duration ?? e.seconds, fuseAt: e.t }
  if (e.kind === 'progress') return { ...previous, progress: e.seconds, progressAt: e.t }
  return undefined
}

export class Replay {
  readonly tracks = new Map<number, Float64Array>()
  readonly events: ReplayEvent[][]
  readonly effects: ReplayEvent[][]
  readonly kills: ReplayEvent[][]
  private readonly spikes: SpikeMoment[][]
  private readonly changes = new Map<number, State[]>()
  private readonly stats = new Map<number, (Moment & Stats)[]>()
  private readonly scores: Record<Team, number>[] = []

  constructor(readonly data: Bundle) {
    const { rounds, players } = data
    for (const track of data.tracks) this.tracks.set(track.p, new Float64Array(track.samples))
    for (const p of players) {
      this.stats.set(p.id, [])
      this.changes.set(p.id, [])
    }
    for (const change of data.states) {
      const array = this.changes.get(change.p)!
      array.push({ ...array.at(-1), ...change })
    }
    this.spikes = rounds.map(() => [])
    this.events = rounds.map(() => [])
    this.kills = rounds.map(() => [])
    this.effects = rounds.map(() => [])
    const score = { Red: 0, Blue: 0 }
    for (const round of rounds) {
      this.scores.push({ ...score })
      if (round.winner) score[round.winner]++
    }
    const add = (id: number, t: number, key: 'death' | 'kill' | 'revive') => {
      const list = this.stats.get(id)!
      const stats: Moment & Stats = { ...(list.at(-1) ?? { kills: 0, deaths: 0 }), t }
      if (key === 'death') { stats.deaths++; stats.deadAt = t }
      if (key === 'kill') stats.kills++
      if (key === 'revive') stats.deadAt = undefined
      list.push(stats)
    }
    for (const e of data.events) {
      const i = roundIndex(rounds, e.t)
      this.events[i].push(e)
      if (utility.has(e.kind) || e.kind === 'ultimate' || e.kind === 'ability') this.effects[i].push(e)
      if (e.kind === 'kill') {
        this.kills[i].push(e)
        if (e.p && e.p !== e.target) add(e.p, e.t, 'kill')
        if (e.target) add(e.target, e.t, 'death')
      }
      if (e.kind === 'revive' && e.p) add(e.p, e.t, 'revive')
      if (!objective.has(e.kind) && e.kind !== 'progress' && e.kind !== 'fuse') continue
      const entries = this.spikes[i], previous = spikeAt(entries.at(-1), e.t)
      const owner = e.kind === 'plant' ? e.p : previous?.carrier
      const pos = (e.kind === 'drop' || e.kind === 'plant') && owner ? this.pose(owner, e.t) : undefined
      const spike = nextSpike(previous, e, pos && [pos.x, pos.y, pos.z])
      if (spike) entries.push({ ...spike, t: e.t })
    }
  }

  pose(id: number, t: number) {
    const samples = this.tracks.get(id)
    if (this.data.provenance.roster === 'actors' && samples && t > samples[samples.length - STRIDE]) return
    return interpolate(samples, t)
  }

  frame(t: number): Frame {
    const index = roundIndex(this.data.rounds, t)
    const round = this.data.rounds[index], score = { ...this.scores[index] }
    const spike = spikeAt(lastAt(this.spikes[index], t), t)
    const effects = this.effects[index].filter(e => e.t <= t && t < (e.end ?? e.t + 750))
    const events = this.events[index], kills = this.kills[index]
    const n = upperBound(kills, t)
    const feed = kills.slice(Math.max(0, n - 5), n).reverse()
    const flashes = events.slice(upperBound(events, t - 1900), upperBound(events, t))
      .filter(e => e.kind === 'kill' || (e.kind === 'shot' && t - e.t < 160) || (e.kind === 'damage' && t - e.t < 540))
    const players = this.data.players.map(p => {
      const stats = lastAt(this.stats.get(p.id)!, t)
      const deadAt = stats?.deadAt !== undefined && stats.deadAt >= round.start ? stats.deadAt : undefined
      const change = lastAt(this.changes.get(p.id)!, t)
      // Identity metadata cannot supply or override time-indexed state.
      const { id, team, agent, label, role } = p
      return {
        ...change, id, team, agent, label, role, pose: this.pose(id, deadAt ?? t), deadAt,
        kills: stats?.kills ?? 0, deaths: stats?.deaths ?? 0,
        blind: effects.some(e => e.kind === 'blind' && (e.target ?? e.p) === p.id),
        ultimateActive: effects.some(e => e.kind === 'ultimate' && e.p === p.id && e.end !== undefined),
        carrier: spike?.carrier === p.id,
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
    if (round.post !== undefined && t >= round.post) {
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
      if (offset >= 0 && offset < a.length) times.push(a[offset])
    }
    return !times.length ? t : direction > 0 ? Math.min(...times) : Math.max(...times)
  }

  advance(t: number, deltaMs: number, loop: boolean) {
    const rounds = this.data.rounds, r = rounds[roundIndex(rounds, t)]
    if (loop) return r.start + ((t - r.start + deltaMs) % (r.end - r.start))
    return clamp(t + deltaMs, rounds[0].start, rounds.at(-1)!.end)
  }
}

export type Heat = { mode: 'positions' | 'kills' | 'deaths', who: 'all' | 'attack' | 'defend' | number, all: boolean }
export type Bin = { point: Point, count: number }
export function heatmap(replay: Replay, round: Round, options: Heat, size = 190): Bin[] {
  const bins = new Map<string, Bin>()
  const data = replay.data
  const teams = new Map(data.players.map(p => [p.id, p.team]))
  function add(p: number, t: number, x: number, y: number) {
    if (!options.all && (t < round.start || t >= round.end)) return
    if (options.who !== 'all' && options.who !== p && options.who !== side(teams.get(p), data.rounds[roundIndex(data.rounds, t)])) return
    const i = Math.floor(x / size), j = Math.floor(y / size)
    const key = i + ',' + j
    const bin = bins.get(key) ?? { point: [(i + 0.5) * size, (j + 0.5) * size] as Point, count: 0 }
    bin.count++
    bins.set(key, bin)
  }
  if (options.mode === 'positions') {
    for (const [p, samples] of replay.tracks) {
      for (let i = 0; i < samples.length; i += STRIDE) add(p, samples[i], samples[i + 1], samples[i + 2])
    }
  } else {
    for (const e of replay.kills.flat()) {
      const p = options.mode === 'kills' ? e.p : e.target
      if (!p) continue
      const pose = replay.pose(p, e.t)
      if (pose) add(p, e.t, pose.x, pose.y)
    }
  }
  return Array.from(bins.values())
}
