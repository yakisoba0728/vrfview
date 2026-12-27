import { results as resultNames } from './i18n.js'
import { num, opposite, str, team, vector } from './interchange.js'
import type { Resolve, Row } from './interchange.js'
import { finite, record, timestamp } from './model.js'
import type { ReplayEvent, Round, Vec } from './model.js'

type Cast = { state: number, body: number, seen: number, number: number, slot: number, clock: number, phase?: number, at?: Vec }

function castTime(cast: Cast, round: Round, buy: number, final: boolean) {
  const { phase, clock, seen } = cast
  const { live, post, start, end } = round
  const offset = Math.round(clock * 1000)
  let origin = phase === 2 ? start : phase === 3 ? buy : live
  if (phase === 5 && post !== undefined && (live === undefined || live + offset < post - 50)) origin = post
  if (origin === undefined || phase !== undefined && ![2, 3, 4, 5].includes(phase)) return
  const t = origin + offset
  if (phase === 3 && live !== undefined && t >= live) return
  if (t >= start && t < end + Number(final) && t <= seen + 50) return t
  return
}

export class RoundObservations {
  readonly timeline: { t: number, number?: number }[] = []
  readonly phases: [number, number][] = []
  private results = new Map<number, Row>()
  private resultFields = new Map<string, Row>()
  private subjects = new Map<string, number | undefined>()
  private casts = new Map<string, Cast>()
  private arrays = new Map<string, Map<number, Row>>()
  private pending?: { key: string, t: number, body: number }

  subject(state: number, subject: unknown) {
    if (!state || typeof subject !== 'string' || !subject || subject.length > 256) return
    const ambiguous = this.subjects.has(subject) && this.subjects.get(subject) !== state
    this.subjects.set(subject, ambiguous ? undefined : state)
  }

  property(t: number, body: number, component: number, key: string, value: unknown) {
    const member = /^RoundResults\[(\d+)\]\.(RoundNumber|WinningTeam|WinningTeamRole|RoundResult)$/.exec(key)
    if (member) {
      const row = this.resultFields.get(member[1]) ?? {}
      row[member[2]] = value
      this.resultFields.set(member[1], row)
    }
    if (!Array.isArray(value)) return
    if (key === 'RoundResults') {
      for (const row of value) if (record(row) && timestamp(row.RoundNumber)) this.results.set(row.RoundNumber, row)
    }
    if (key === 'AbilityCastsThisRound') {
      if (!value.length) return this.clear(body, component)
      for (const row of value) if (record(row)) {
        const normalized: Row = Object.create(null)
        for (const [k, v] of Object.entries(row)) normalized[k.split('_', 1)[0]] = v
        if (timestamp(row.Index)) this.patch(t, body, component, row.Index, normalized)
      }
      this.commit()
    }
  }

  patch(t: number, body: number, component: number, index: number, fields: Row) {
    const key = body + '/' + component
    if (this.pending && (this.pending.t !== t || this.pending.key !== key)) this.commit()
    let entries = this.arrays.get(key)
    if (!entries) this.arrays.set(key, entries = new Map())
    const prior = entries.get(index) ?? {}
    for (const field of ['Player', 'Round', 'Slot', 'RoundPhase', 'CastTime', 'CastLocation']) {
      if (Object.hasOwn(fields, field)) prior[field] = fields[field]
    }
    entries.set(index, prior)
    this.pending = { key, t, body }
  }

  commit() {
    if (!this.pending) return
    const { key, t: seen, body } = this.pending
    this.pending = undefined
    // Slots move as the replicated array grows. Preserve the number of equal casts in each complete update.
    const counts = new Map<string, number>()
    for (const payload of this.arrays.get(key)!.values()) {
      const state = this.subjects.get(str(payload.Player) ?? '')
      const { Slot: slot, Round: number, CastTime: clock } = payload
      if (!state || !timestamp(slot) || !timestamp(number) || !finite(clock) || clock < 0) continue
      const phase = num(payload.RoundPhase), at = vector(payload.CastLocation)
      const identity = [body, state, number, slot, clock, at].join()
      const rank = counts.get(identity) ?? 0
      counts.set(identity, rank + 1)
      const id = identity + '/' + rank
      if (!this.casts.has(id)) this.casts.set(id, { state, body, number, slot, clock, phase, seen, at })
    }
  }

  clear(body: number, component: number) {
    this.commit()
    this.arrays.delete(body + '/' + component)
  }

  build(duration: number, events: ReplayEvent[], resolve: Resolve, owner: (id: number, t: number) => number | undefined,
        diag: Record<string, number>, notes: string[]): Round[] {
    this.commit()
    for (const row of this.resultFields.values()) if (timestamp(row.RoundNumber)) this.results.set(row.RoundNumber, row)
    const starts = this.timeline.sort((a, b) => a.t - b.t).filter((entry, i, list) => {
      if (!i || entry.t !== list[i - 1].t) return true
      diag.duplicateBoundaries++
      return false
    })
    this.phases.sort((a, b) => a[0] - b[0])
    if (!starts.length) {
      let started = false
      for (const [t, code] of this.phases) {
        if (code === 3 && !started && starts.at(-1)?.t !== t) { starts.push({ t }); started = true }
        else if (code === 2 || code === 4 || code === 5) started = false
      }
      if (!starts.length) {
        starts.push({ t: 0 })
        diag.unsegmented++
        notes.push('No played rounds supplied. Showing one recording interval.')
      }
    }
    const resets = [...new Set(this.phases.filter(([, code]) => code === 2).map(([t]) => t))]
    const native = starts.map(start => start.t)
    let previous = -1, cursor = 0
    for (const start of starts) {
      const original = start.t, first = cursor
      while (cursor < resets.length && resets[cursor] <= original) cursor++
      if (cursor === first + 1 && resets[first] > previous) start.t = resets[first]
      previous = original
    }
    duration = Math.max(duration, starts.at(-1)!.t + 1)
    const segments = new Map<number, { round: Round, buy: number }>()
    const rounds = starts.map(({ t, number }, i) => {
      const end = starts[i + 1]?.t ?? duration
      const phase = (v: number) => this.phases.find(([at, code]) => code === v && at >= t && at < end + Number(i === starts.length - 1))?.[0]
      const result = number === undefined ? undefined : this.results.get(number)
      const winner = team(result?.WinningTeam)
      const attack = !winner ? undefined : result?.WinningTeamRole === 'attacker' ? winner :
        result?.WinningTeamRole === 'defender' ? opposite(winner) : undefined
      const live = phase(4), post = phase(5), method = str(result?.RoundResult)
      if (post !== undefined && post < (live ?? t)) diag.invalidPhaseOrder++
      const round: Round = { number: i + 1, sourceNumber: number, start: t, end, live,
        post: post !== undefined && post >= (live ?? t) ? post : undefined,
        winner, attack, result: method && Object.hasOwn(resultNames, method) ? method : undefined }
      if (number !== undefined) segments.set(number, { round, buy: phase(3) ?? native[i] })
      return round
    })
    for (const cast of this.casts.values()) {
      const epoch = segments.get(cast.number), p = resolve(undefined, cast.state)
      const t = epoch && castTime(cast, epoch.round, epoch.buy, epoch.round === rounds.at(-1))
      if (p && t !== undefined && owner(cast.body, cast.seen) === p) events.push({ t, p, kind: 'ability', slot: cast.slot, at: cast.at })
      else diag.unplacedCast++
    }
    return rounds
  }
}
