import type { Bundle, Provenance, ReplayEvent, Round, State } from './model.js'
import { inRound, lastAt, roundIndex, upperBound } from './time.js'
import { labelFor } from './names.js'

type Stats = { t: number, kills: number, deaths: number, death?: ReplayEvent }
export type Lives = ReturnType<typeof indexLives>

export function knownRoster(p: Provenance) {
  const { layers, counts } = p
  const markers = layers.kill === 'present' || layers.kill === 'empty' ||
    layers.kill === 'partial' && counts.identifiedDeaths < counts.kill
  return p.roster !== 'actors' && markers && !['partial', 'unavailable'].includes(layers.players)
}

function resetAt(rounds: Round[], i: number, events: ReplayEvent[][], credits: State[]) {
  const prior = rounds[i - 1], next = rounds[i]
  if (prior.sourceNumber === undefined || next.sourceNumber !== prior.sourceNumber + 1 ||
    !prior.attack || !next.attack || prior.attack === next.attack || next.live === undefined ||
    !events[i - 1].some(e => e.kind === 'switch' && !e.estimate && e.t > prior.start) &&
    !events[i].some(e => e.kind === 'switch' && !e.estimate && e.t === next.start)) return false
  const seen = new Set<number>(), grants = new Set<string>()
  for (let j = upperBound(credits, next.start - 1); j < credits.length; j++) {
    const { p, t, credits: value } = credits[j]
    if (t > next.live || !inRound(rounds, i, t)) break
    if (seen.has(p)) continue
    seen.add(p)
    if (value && value > 0) {
      const grant = t + '/' + value
      if (grants.has(grant)) return true
      grants.add(grant)
    }
  }
  return false
}

type Source = Pick<Bundle, 'players' | 'rounds' | 'events' | 'states'> & Partial<Pick<Bundle, 'provenance'>>

export function indexLives({ players, rounds, events, states, provenance }: Source) {
  const byRound: ReplayEvent[][] = rounds.map(() => [])
  const uncertainAt = rounds.map(() => Infinity)
  let unplaced = provenance?.diagnostics.unknownRevive ?? 0
  for (const e of events) {
    if (e.estimate && (e.kind === 'kill' || e.kind === 'revive')) continue
    const i = roundIndex(rounds, e.t)
    if (!inRound(rounds, i, e.t)) continue
    byRound[i].push(e)
    if (e.kind === 'revive' && !e.p) unplaced--
    if (e.kind === 'kill' && !e.target || e.kind === 'revive' && !e.p) uncertainAt[i] = Math.min(uncertainAt[i], e.t)
  }
  // Older producers can report an unresolved target without a timed marker.
  // A missing caster (unknownReviver) does not invalidate the target.
  if (unplaced > 0) uncertainAt.fill(0)
  const teams = new Map(players.map(p => [p.id, p.team]))
  const stats = new Map(players.map(p => [p.id, [] as Stats[]]))
  const returns = new Map(players.map(p => [p.id, [] as ReplayEvent[]]))
  const losses = new Map(players.map(p => [p.id, [] as ReplayEvent[]]))
  const credited = new Set<ReplayEvent>(), deaths = new Set<ReplayEvent>()
  let simultaneous = 0
  const change = (id: number, t: number) => {
    const rows = stats.get(id)!
    const next: Stats = { ...(rows.at(-1) ?? { kills: 0, deaths: 0 }), t }
    rows.push(next)
    return next
  }

  const changes = byRound.map(rows => {
    const dead = new Set<number>()
    const actions = rows.filter(e => e.kind === 'kill' || e.kind === 'revive' || e.kind === 'damage')
    const accepted = []
    for (let i = 0; i < actions.length;) {
      const t = actions[i].t
      let j = i + 1
      while (j < actions.length && actions[j].t === t) j++
      const group = actions.slice(i, j)
      i = j
      // The death and revival streams share a clock but no packet order.
      if (group.length > 1 && group.some(e => e.kind === 'revive')) {
        const rank = (e: ReplayEvent) => e.kind !== 'revive' || !e.p ? 1 : dead.has(e.p) ? 0 : 2
        group.sort((a, b) => rank(a) - rank(b))
      }
      for (const e of group) {
        if (e.kind === 'revive' && e.p) {
          const list = returns.get(e.p)!
          if (list.at(-1)?.t === t) continue
          if (group.some(loss => loss.kind === 'kill' && loss.target === e.p)) simultaneous++
          list.push(e)
          dead.delete(e.p)
          change(e.p, t).death = undefined
        }
        if (e.kind === 'kill' && e.target) {
          if (dead.has(e.target) || losses.get(e.target)!.at(-1)?.t === t) continue
          dead.add(e.target)
          deaths.add(e)
          losses.get(e.target)!.push(e)
          const victim = change(e.target, t)
          victim.death = e
          // Self-attributed Spike deaths do not advance AggregateDeaths.
          if (e.p !== e.target || !e.weapon || labelFor('weapons', e.weapon) !== 'Spike') victim.deaths++
          if (e.p && e.p !== e.target && (!teams.get(e.p) || teams.get(e.p) !== teams.get(e.target))) {
            credited.add(e)
            change(e.p, t).kills++
          }
        }
        accepted.push(e)
      }
    }
    return accepted
  })
  const credits = states.filter(s => s.credits !== undefined)
  const boundaries = rounds.map((r, i) => {
    const prior = rounds[i - 1]
    const economy = !!prior && resetAt(rounds, i, byRound, credits)
    const gap = !prior || prior.end !== r.start || uncertainAt[i - 1] < Infinity ||
      prior.sourceNumber !== undefined && r.sourceNumber !== undefined && r.sourceNumber !== prior.sourceNumber + 1
    return { t: r.start, economy, respawn: economy || gap, revival: false }
  })
  const resets = new Map(players.map(({ id }) => {
    const points = boundaries.map((boundary, i) => {
      const death = lastAt(stats.get(id)!, boundary.t - 1)?.death
      return boundary.respawn || !death || death.t < rounds[i - 1].start ? boundary : { ...boundary, respawn: true }
    })
    points.push(...returns.get(id)!.map(({ t }) => ({ t, respawn: true, economy: false, revival: true })))
    return [id, points.sort((a, b) => a.t - b.t)]
  }))
  const economyStarts = new Set(boundaries.filter(r => r.economy).map(r => r.t))
  return { byRound, changes, credited, deaths, returns, losses, stats, resets, simultaneous, uncertainAt, economyStarts }
}
