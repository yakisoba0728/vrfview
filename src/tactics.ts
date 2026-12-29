import { scoreOnly } from './rounds.js'
import { knownRoster } from './lives.js'
import type { Bundle, Clutch, ReplayEvent, Round, Team } from './model.js'
import { lastAt, upperBound } from './time.js'

export type KillTags = { first?: boolean, trade?: number, multi?: number | 'ace' }
export type { Clutch } from './model.js'
type Tally = { t: number, kills: number, damage?: number }
type Attributed = ReplayEvent & { p: number, target: number }
type Present = (id: number, t: number) => boolean

/** Verified reports use the asymmetric vrfkit clock window. */
export function lethalContacts(events: ReplayEvent[], round: Round, verified?: (death: ReplayEvent, hit: ReplayEvent) => boolean) {
  const [low, high] = round.tactics ? [0, 50] : [-100, 100]
  const hits = new Map<number, ReplayEvent[]>(), matched = new Map<ReplayEvent, ReplayEvent>()
  for (const e of events) {
    if (e.kind !== 'damage' || !e.lethal || !e.target || e.estimate) continue
    const list = hits.get(e.target) ?? []
    list.push(e)
    hits.set(e.target, list)
  }
  const claimed = new Map<ReplayEvent, ReplayEvent>()
  for (const e of events) {
    if (e.kind !== 'kill' || !e.target || e.estimate || !verified && !e.p) continue
    const list = hits.get(e.target)
    if (!list) continue
    const i = upperBound(list, e.t + low - 1)
    const hit = list[i]
    if (!hit || hit.t > e.t + high || list[i + 1]?.t <= e.t + high) continue
    const credit = hit.credit ?? hit.p
    if (credit !== e.p && (!verified || credit && e.p && !verified(e, hit))) continue
    if (hit.amount === undefined || hit.amount < 0 || hit.weapon && e.weapon && hit.weapon !== e.weapon) continue
    const previous = claimed.get(hit)
    if (previous) matched.delete(previous)
    else { claimed.set(hit, e); matched.set(e, hit) }
  }
  return matched
}

export class RoundAnalysis {
  readonly kills = new Map<ReplayEvent, KillTags>()
  readonly clutches: Clutch[] = []
  readonly damage: Map<ReplayEvent, number>
  private readonly tally = new Map<number, Tally[]>()
  private readonly empty: Tally

  constructor(data: Bundle, round: Round, events: ReplayEvent[], credited: Set<ReplayEvent>, present: Present, uncertainAt = Infinity) {
    this.damage = new Map([...lethalContacts(events, round)].map(([event, hit]) => [event, hit.amount!]))
    const verified = round.tactics
    const played = !scoreOnly(round)
    for (const c of verified?.clutches ?? []) {
      if (c.t >= uncertainAt) continue
      this.clutches.push(uncertainAt < (c.end ?? round.end) ? { ...c, end: uncertainAt, won: undefined } :
        played ? c : { ...c, won: undefined })
    }
    const { players, provenance } = data
    const teams = new Map(players.map(p => [p.id, p.team]))
    const known = (e: ReplayEvent): e is Attributed => Boolean(e.p && e.target && teams.get(e.p) && teams.get(e.target))
    const enemy = (e: ReplayEvent): e is Attributed => known(e) && teams.get(e.p) !== teams.get(e.target)
    const recorded = provenance.layers.damage === 'present' || events.some(e => e.kind === 'damage' && e.amount !== undefined)
    this.empty = { t: round.start, kills: 0, damage: recorded ? 0 : undefined }
    const update = (e: Attributed) => {
      const list = this.tally.get(e.p) ?? []
      const row = { ...(list.at(-1) ?? this.empty), t: e.t }
      if (e.kind === 'kill') row.kills++
      else {
        const loss = e.taken ?? e.amount
        if (row.damage !== undefined && loss !== undefined && loss >= 0) row.damage += loss
      }
      list.push(row)
      this.tally.set(e.p, list)
      return row.kills
    }
    const dead = new Set<number>(), recent = new Map<number, Attributed>()
    const victims = new Map<number, Set<number>>()
    const sides: Team[] = ['Red', 'Blue']
    const roster = sides.map(team => players.filter(p => p.team === team).map(p => p.id))
    const active = new Map<Team, Clutch>()
    let confident = knownRoster(provenance) && players.every(p => p.team)
    let opening = confident
    for (let i = 0; i < events.length;) {
      const t = events[i].t
      let j = i + 1
      while (j < events.length && events[j].t === t) j++
      const group = events.slice(i, j)
      i = j
      const losses = group.filter(e => e.kind === 'kill')
      if (t >= uncertainAt) confident = false
      const started = t >= (round.live ?? round.start), live = started && t <= (round.post ?? round.end)
      const ambiguous = losses.some(e => !known(e))
      const candidates = losses.filter(e => credited.has(e) && enemy(e))
      const first = opening && !ambiguous && candidates.length === 1 ? candidates[0] : undefined
      if (started && (ambiguous || candidates.length)) opening = false
      const lifeChanged = !verified && live && (losses.length || group.some(e => e.kind === 'revive'))
      const before = lifeChanged ? roster.map(ids => ids.filter(id => !dead.has(id)).length) : []
      for (const e of group) {
        if (e.kind === 'damage') {
          if (started && enemy(e) && !e.estimate) update(e)
          continue
        }
        const id = e.kind === 'kill' ? e.target : e.p
        if (!id) { confident = false; continue }
        if (e.kind === 'revive') {
          if (!dead.delete(id)) confident = false
          recent.delete(id)
          for (const [killer, loss] of recent) if (loss.target === id) recent.delete(killer)
          continue
        }
        const count = credited.has(e) ? update(e as Attributed) : undefined
        if (live && count && enemy(e)) {
          const tags: KillTags = {}
          const openingKill = verified?.firstKill
          if (verified ? openingKill && e.t === openingKill.t && e.p === openingKill.p && e.target === openingKill.target : e === first) tags.first = true
          const prior = recent.get(id)
          if (verified && e.tradeMs) tags.trade = e.tradeMs
          if (!verified && t < uncertainAt && prior && prior.target !== e.p && teams.get(prior.target) === teams.get(e.p) && t > prior.t && t - prior.t <= 5000) {
            tags.trade = t - prior.t
          }
          const set = victims.get(e.p) ?? new Set<number>()
          const distinct = set.size
          set.add(id)
          victims.set(e.p, set)
          if (count >= 2) tags.multi = distinct === 4 && set.size === 5 && roster.some(ids =>
            ids.length === 5 && ids.every(p => set.has(p))) ? 'ace' : count
          this.kills.set(e, tags)
          if (losses.filter(loss => loss.p === e.p).length > 1) recent.delete(e.p)
          else if (!dead.has(e.p)) recent.set(e.p, e)
        }
        dead.add(id)
        recent.delete(id)
      }
      if (!lifeChanged) continue
      // Apply every death in a tick before declaring a last survivor.
      const alive = roster.map(ids => ids.filter(id => !dead.has(id)))
      const confirmed = (id: number) => present(id, t) || group.some(e => e.kind === 'revive' && e.p === id && !e.estimate)
      if (confident && !alive.every(ids => ids.every(confirmed))) confident = false
      for (const [index, team] of sides.entries()) {
        const own = alive[index], other = alive[1 - index]
        const current = active.get(team)
        if (current && (!confident || own.length !== 1 || own[0] !== current.p || !other.length)) {
          current.end = t
          if (!confident || own.length > 1 || own.length === 1 && own[0] !== current.p) current.won = undefined
          active.delete(team)
        }
        if (confident && before[index] > 1 && own.length === 1 && other.length > 0) {
          const entry = { p: own[0], against: other.length, t, won: played && round.winner ? round.winner === team : undefined }
          this.clutches.push(entry)
          active.set(team, entry)
        }
      }
    }
  }

  at(id: number, t: number) {
    return lastAt(this.tally.get(id) ?? [], t) ?? this.empty
  }
}
