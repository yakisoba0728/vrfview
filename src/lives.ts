import type { Bundle, Provenance, ReplayEvent } from './model.js'
import { inRound, lastAt, roundIndex } from './time.js'
import { labelFor } from './names.js'

type Stats = { t: number, kills: number, deaths: number, death?: ReplayEvent }
export type Lives = ReturnType<typeof indexLives>

export function knownRoster(p: Provenance) {
  const { layers, counts } = p
  const markers = layers.kill === 'present' || layers.kill === 'empty' ||
    layers.kill === 'partial' && counts.identifiedDeaths < counts.kill
  return p.roster !== 'actors' && markers && !['partial', 'unavailable'].includes(layers.players)
}

export function indexLives({ players, rounds, events }: Pick<Bundle, 'players' | 'rounds' | 'events'>) {
  const byRound: ReplayEvent[][] = rounds.map(() => [])
  const uncertainAt = rounds.map(() => Infinity)
  for (const e of events) {
    if (e.estimate && (e.kind === 'kill' || e.kind === 'revive')) continue
    const i = roundIndex(rounds, e.t)
    if (!inRound(rounds, i, e.t)) continue
    byRound[i].push(e)
    if (e.kind === 'kill' && !e.target || e.kind === 'revive' && !e.p) uncertainAt[i] = Math.min(uncertainAt[i], e.t)
  }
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
  const resets = new Map(players.map(({ id }) => {
    const points = rounds.slice(1).map((r, i) => {
      const prior = rounds[i], death = lastAt(stats.get(id)!, r.start - 1)?.death
      const swap = prior.sourceNumber !== undefined && r.sourceNumber === prior.sourceNumber + 1 &&
        prior.attack && r.attack && prior.attack !== r.attack
      return { t: r.start, respawn: !!swap || !!death && death.t >= prior.start }
    })
    points.push(...returns.get(id)!.map(({ t }) => ({ t, respawn: true })))
    return [id, points.sort((a, b) => a.t - b.t)]
  }))
  return { byRound, changes, credited, deaths, returns, losses, stats, resets, simultaneous, uncertainAt }
}
