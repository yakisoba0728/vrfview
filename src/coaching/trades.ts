import { angleDelta, continuous, sampleAfter } from '../motion.js'
import { STRIDE } from '../model.js'
import type { ReplayEvent } from '../model.js'
import type { Replay } from '../playback.js'
import { lastAt, lastSeekTime, roundIndex, upperBound } from '../time.js'
import { accepts, metric } from './filter.js'
import type { SelectedRound } from './filter.js'

export const tradeWindowMs = 5000

/** A held reading can locate a mark, but cannot establish tactical facing. */
export function reading(replay: Replay, p: number, t: number, through = Infinity) {
  if (t > through || !Number.isFinite(t)) return
  if (lastAt(replay.lives.losses.get(p) ?? [], t)?.t === t &&
      lastAt(replay.lives.returns.get(p) ?? [], t)?.t === t) return
  const pose = replay.pose(p, t, true), a = replay.tracks.get(p)
  if (!pose || !a) return
  const round = replay.data.rounds[roundIndex(replay.data.rounds, t)]
  const j = sampleAfter(a, t), i = j - STRIDE
  const [, end] = replay.motionBounds(p, t, round)
  const exact = a[i] === t
  const between = !exact && j < a.length && a[j] < end && continuous(a, i, j)
  if (between && a[j] > through) return
  const source = exact ? 'sample' as const : between ? 'interpolated' as const : 'held' as const
  // A reset transform may carry zero as a placeholder. v1 cannot certify that pitch.
  const pitch = a[i + 5] === 0 || between && a[j + 5] === 0 ? undefined : pose.pitch
  return { x: pose.x, y: pose.y, z: pose.z, source, ageMs: t - a[i],
    yaw: source === 'held' ? undefined : pose.yaw, pitch: source === 'held' ? undefined : pitch }
}

export function facing(replay: Replay, p: number, t: number, through = Infinity) {
  const pose = reading(replay, p, t, through)
  if (!pose || pose.yaw === undefined) return
  return { ...pose, yaw: pose.yaw }
}

/** World-space horizontal offset only. Neither occlusion nor visibility is measured. */
export function relativeBearing(replay: Replay, p: number, target: number, t: number, through = Infinity) {
  return offset(reading(replay, p, t, through), reading(replay, target, t, through))
}

type Reading = ReturnType<typeof reading>
function offset(from: Reading, to: Reading) {
  if (from?.yaw === undefined || to?.yaw === undefined || from.x === to.x && from.y === to.y) return
  const bearing = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI
  return angleDelta(from.yaw, bearing)
}

/** Event coordinates may measure separation, but have no heading. */
export function fight(replay: Replay, e: ReplayEvent, through: number) {
  const from = reading(replay, e.p!, e.t, through), to = reading(replay, e.target!, e.t, through)
  const eventLocation = !to && e.at ? { x: e.at[0], y: e.at[1], z: e.at[2] } : undefined
  const end = to ?? eventLocation
  const meters = from && end ? Math.hypot(from.x - end.x, from.y - end.y, from.z - end.z) / 100 : undefined
  return { from, to, eventLocation, meters, killerOffset: offset(from, to), victimOffset: offset(to, from) }
}

export type Trade = {
  fight: ReturnType<typeof fight>
  round: number
  lossAt: number
  lossIndex: number
  replyIndex?: number
  killer: number
  victim: number
  status: 'reply' | 'missingObservationWindow' | 'noReply'
  eligible: boolean
  replyAt?: number
  responder?: number
  delayMs?: number
  source?: 'reported' | 'derived'
}
type Report = { round: number, t: number, delayMs: number, responder: number }
type TradeIndex = { losses: Trade[], reportedWithoutLink: Report[] }
export function tradeSummary() {
  return { losses: [] as Trade[], replies: 0, noReply: 0, missingObservationWindow: 0,
    reportedWithoutLink: [] as Report[], rate: metric() }
}

export type TradeFilter = 'all' | 'untraded' | 'incomplete'

/** A display filter never changes the denominator of the applied coaching query. */
export function tradeRows(data: ReturnType<typeof tradeSummary>, mode: TradeFilter, round?: number) {
  const losses = mode === 'all' && round === undefined ? data.losses : data.losses.filter(row =>
    (round === undefined || row.round === round) && (mode === 'all' ||
      (mode === 'untraded' ? row.eligible && row.status === 'noReply' : !row.eligible)))
  const reports = mode === 'untraded' ? [] : round === undefined ? data.reportedWithoutLink :
    data.reportedWithoutLink.filter(row => row.round === round)
  return { losses, reports, count: losses.length + reports.length }
}

export class TradeCache {
  private rounds = new Map<number, TradeIndex>();

  *add(replay: Replay, scope: SelectedRound, result: ReturnType<typeof tradeSummary>, killObservedThrough?: number) {
    let index = this.rounds.get(scope.index)
    if (!index) {
      index = yield* tradeIndex(replay, scope, killObservedThrough)
      // A partially revealed round can gain observations, including interpolation endpoints.
      if (scope.through === lastSeekTime(replay.data.rounds, scope.index)) this.rounds.set(scope.index, index)
    }
    for (const report of index.reportedWithoutLink) {
      if (accepts(scope, report.responder)) result.reportedWithoutLink.push(report)
    }
    for (const row of index.losses) {
      if (!accepts(scope, row.victim)) continue
      if (row.status === 'reply') result.replies++
      else if (row.eligible) result.noReply++
      else result.missingObservationWindow++
      if (row.eligible) {
        result.rate.eligible++
        if (row.status === 'reply') result.rate.observed++
      } else result.rate.unknown++
      result.losses.push(row)
    }
  }
}
type Loss = { row: Trade, blocked: boolean }

/** Resolve the complete chain before selecting losses by victim. */
function* tradeIndex(replay: Replay, scope: SelectedRound, killObservedThrough = Infinity) {
  const result: TradeIndex = { losses: [], reportedWithoutLink: [] }
  const { round, index } = scope
  const live = round.live ?? round.start
  const end = Math.min(round.post ?? round.end, scope.through, killObservedThrough)
  const { players, provenance, states } = replay.data
  const teams = new Map(players.map(p => [p.id, p.team]))
  const complete = provenance.layers.kill === 'present' && provenance.roster !== 'actors'
  const losses: Loss[] = [], recent = new Map<number, Loss[]>()
  const temporary = new Map<number, number>()
  const breaks = new Map<number, number>()
  const events = replay.events[index]
  const uncertain = replay.lives.uncertainAt[index]
  let state = upperBound(states, round.start - 1)
  function interrupt(id: number | undefined, t: number, death = false) {
    if (id === undefined) {
      for (const chain of recent.values()) for (const prior of chain) {
        if (t - prior.row.lossAt <= tradeWindowMs) prior.blocked = true
      }
      recent.clear()
      return
    }
    breaks.set(id, t)
    for (const [killer, chain] of recent) {
      for (const prior of chain) {
        if ((killer === id || !death && prior.row.victim === id) &&
            prior.row.status !== 'reply' && t - prior.row.lossAt <= tradeWindowMs) prior.blocked = true
      }
      if (killer === id) recent.delete(killer)
    }
  }
  function advanceState() {
    const s = states[state++]
    if (s.temporary !== undefined) {
      interrupt(s.p, s.t)
      if (s.temporary) temporary.set(s.p, s.temporary === 'instant' ? s.t + 1200 : Infinity)
      else temporary.delete(s.p)
    } else if (s.hp && s.hp > 0 && temporary.get(s.p) === Infinity && breaks.get(s.p)! < s.t) {
      temporary.delete(s.p)
      interrupt(s.p, s.t)
    }
  }
  for (let i = 0; i < events.length && events[i].t <= end;) {
    if (events[i].kind !== 'kill' && events[i].kind !== 'revive') {
      if (!(++i % 256)) yield
      continue
    }
    const t = events[i].t
    while (state < states.length && states[state].t <= t) {
      advanceState()
      if (!(state % 256)) yield
    }
    const group: ReplayEvent[] = []
    const count = new Map<number, number>(), dying = new Set<number>(), conflicts = new Set<number>()
    const killers = new Map<number, number | undefined>()
    while (i < events.length && events[i].t === t) {
      const e = events[i++]
      if (!(i % 128)) yield
      if (e.kind === 'revive') {
        if (e.p) temporary.delete(e.p)
        interrupt(e.p, t)
      }
      if (e.kind !== 'kill') continue
      if (e.target && killers.has(e.target) && killers.get(e.target) !== e.p) conflicts.add(e.target)
      if (e.target) killers.set(e.target, e.p)
      if (!e.target || !e.p || !teams.get(e.p) || !teams.get(e.target)) interrupt(undefined, t)
      if (!replay.lives.deaths.has(e) || !e.target) continue
      dying.add(e.target)
      if (t < live || !e.p || !teams.get(e.p) || !teams.get(e.target) || !replay.lives.credited.has(e)) continue
      group.push(e)
      count.set(e.p, (count.get(e.p) ?? 0) + 1)
    }
    for (const e of group) {
      yield
      const p = e.p!, target = e.target!
      const death = lastAt(replay.lives.stats.get(p)!, t)?.death
      const ambiguous = t >= uncertain || dying.has(p) || death && death.t >= round.start ||
        conflicts.has(target) || breaks.get(p) === t || breaks.get(target) === t
      const chain = recent.get(target)
      // A verified interval can identify an earlier loss even if a later one exists.
      const prior = round.tactics ? chain?.find(loss => loss.row.lossAt === t - (e.tradeMs ?? 0)) : chain?.at(-1)
      const delay = prior && t - prior.row.lossAt
      const interrupted = (temporary.get(p) ?? 0) > t || (temporary.get(target) ?? 0) > t
      if (!ambiguous && !interrupted && prior && !prior.blocked && delay && delay > 0 && delay <= tradeWindowMs &&
          prior.row.victim !== p && teams.get(prior.row.victim) === teams.get(p) &&
          (breaks.get(p) ?? -1) < prior.row.lossAt) {
        Object.assign(prior.row, { status: 'reply', replyIndex: replay.killIndex.get(e), replyAt: t, responder: p, delayMs: delay,
          source: round.tactics ? 'reported' : 'derived' })
      } else if (round.tactics && e.tradeMs) {
        result.reportedWithoutLink.push({ round: round.number, t, responder: p, delayMs: e.tradeMs })
      }
      const eligible = complete && end - t >= tradeWindowMs && t + tradeWindowMs < uncertain
      const loss: Loss = { row: { round: round.number, lossAt: t, lossIndex: replay.killIndex.get(e)!, killer: p, victim: target,
        fight: fight(replay, e, scope.through), status: 'missingObservationWindow', eligible },
        blocked: !!ambiguous || interrupted || count.get(p)! > 1 }
      losses.push(loss)
      const own = recent.get(p) ?? []
      own.push(loss)
      recent.set(p, own)
    }
    for (const id of dying) interrupt(id, t, true)
  }
  while (state < states.length && states[state].t <= end) {
    advanceState()
    if (!(state % 256)) yield
  }
  for (const { row, blocked } of losses) {
    row.eligible &&= !blocked
    if (row.status !== 'reply' && row.eligible) row.status = 'noReply'
    result.losses.push(row)
  }
  return result
}
