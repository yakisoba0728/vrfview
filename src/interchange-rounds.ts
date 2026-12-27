import { results as resultNames } from './i18n.js'
import { num, opposite, str, team, vector } from './interchange.js'
import type { Resolve, Row } from './interchange.js'
import { finite, record, timestamp } from './model.js'
import type { ReplayEvent, Round, Vec } from './model.js'

type Cast = { state: number, body: number, seen: number, number: number, slot: number, clock: number, phase?: number, at?: Vec }
type ResultWrite = { t: number, packet?: unknown, actor: number, component: number, index: number, row: Row }
const resultKeys = ['RoundNumber', 'WinningTeam', 'WinningTeamRole', 'RoundResult'] as const

function checkedResults(writes: ResultWrite[], diag: Record<string, number>) {
  const seen = new Map<number, ResultWrite>(), results = new Map<number, Row>(), conflicts = new Set<number>()
  for (const write of writes) {
    const { index, row, actor, component } = write
    const prior = seen.get(index) ?? { ...write, row: {} as Row }
    if (actor !== prior.actor || component !== prior.component) conflicts.add(index)
    if ('RoundNumber' in row && row.RoundNumber !== index) {
      conflicts.add(index)
      if (timestamp(row.RoundNumber)) conflicts.add(row.RoundNumber)
    }
    if ('WinningTeam' in row && !team(row.WinningTeam) ||
        'WinningTeamRole' in row && row.WinningTeamRole !== 'attacker' && row.WinningTeamRole !== 'defender' ||
        'RoundResult' in row && (typeof row.RoundResult !== 'string' || !Object.hasOwn(resultNames, row.RoundResult))) {
      conflicts.add(index)
    }
    for (const k of resultKeys) if (Object.hasOwn(row, k)) {
      if (Object.hasOwn(prior.row, k) && prior.row[k] !== row[k]) conflicts.add(index)
      prior.row[k] = row[k]
    }
    seen.set(index, prior)
    // Compare resends member by member, but display only members seen together.
    const accepted = results.get(index)
    if (index === row.RoundNumber && team(row.WinningTeam) && (!accepted ||
        resultKeys.every(k => !Object.hasOwn(accepted, k) || Object.hasOwn(row, k)))) results.set(index, row)
  }
  for (const n of conflicts) results.delete(n)
  diag.conflictingResults += conflicts.size
  return results
}

function even(ms: number) {
  const lo = Math.floor(ms)
  return ms - lo === 0.5 && lo % 2 === 0 ? lo : Math.round(ms)
}

function castTime(cast: Cast, round: Round, buy: number, final: boolean, diag: Record<string, number>) {
  const { phase = 4, clock, seen } = cast
  const { live, post, start, end } = round
  const begin = phase === 2 ? start : phase === 3 ? buy : phase === 4 ? live : phase === 5 ? post : undefined
  if (begin === undefined) return
  const limit = phase === 2 ? buy : phase === 3 ? live : phase === 4 ? post : undefined
  const candidates = new Set<number>()
  for (const origin of phase === 5 ? [begin, live] : [begin]) {
    if (origin === undefined) continue
    const t = even(origin + clock * 1000)
    if (t >= Math.max(start, begin) && t < end + Number(final) && t < (limit ?? Infinity) &&
        (post === undefined || phase === 5 || t < post) && t <= seen + 50) candidates.add(t)
  }
  if (candidates.size > 1) diag.ambiguousCastClock++
  return candidates.size === 1 ? candidates.values().next().value : undefined
}

export class RoundObservations {
  readonly timeline: { t: number, number?: number }[] = []
  readonly phases: [number, number][] = []
  private resultWrites: ResultWrite[] = []
  private subjects = new Map<string, number | undefined>()
  private casts: Cast[] = []
  private arrays = new Map<string, Map<number, Row>>()
  private previous = new Map<string, Map<string, number>>()
  private pending?: { key: string, t: number, body: number, packet?: unknown, last: number }

  constructor(private diag: Record<string, number>, private bodyAt: (id: number, t: number) => number | undefined) {}

  subject(state: number, subject: unknown) {
    if (!state || typeof subject !== 'string' || !subject || subject.length > 256) return
    const ambiguous = this.subjects.has(subject) && this.subjects.get(subject) !== state
    this.subjects.set(subject, ambiguous ? undefined : state)
  }

  property(t: number, body: number, component: number, key: string, value: unknown, packet?: unknown) {
    const member = /^RoundResults\[(\d+)\]\.(RoundNumber|WinningTeam|WinningTeamRole|RoundResult)$/.exec(key)
    if (member) {
      const index = Number(member[1]), field = member[2], prior = this.resultWrites.at(-1)
      if (!timestamp(index)) return
      if (prior && prior.t === t && prior.actor === body && prior.component === component && prior.packet === packet &&
          prior.index === index && !Object.hasOwn(prior.row, field)) prior.row[field] = value
      else this.resultWrites.push({ t, actor: body, component, packet, index, row: { [field]: value } })
      return
    }
    if (!Array.isArray(value)) {
      if (key === 'AbilityCastsThisRound') { this.begin(t, body, component); this.commit(-1) }
      return
    }
    if (key === 'RoundResults') {
      // Valplay sends a compact array of changed rows, without original indexes.
      for (const row of value) if (record(row) && timestamp(row.RoundNumber)) {
        this.resultWrites.push({ t, actor: body, component, packet, index: row.RoundNumber, row })
      }
    }
    if (key === 'AbilityCastsThisRound') {
      this.begin(t, body, component)
      if (!value.length) return this.commit(0)
      for (const row of value) if (record(row)) {
        const normalized: Row = Object.create(null)
        for (const [k, v] of Object.entries(row)) normalized[k.split('_', 1)[0]] = v
        if (timestamp(row.Index)) this.patch(t, body, component, row.Index, normalized)
      }
      this.commit()
    }
  }

  begin(t: number, body: number, component: number, packet?: unknown) {
    const key = body + '/' + component
    if (this.pending && (this.pending.t !== t || this.pending.key !== key || this.pending.packet !== packet)) this.commit()
    this.pending ??= { key, t, body: this.bodyAt(body, t) ?? 0, packet, last: -1 }
    let entries = this.arrays.get(key)
    if (!entries) this.arrays.set(key, entries = new Map())
    return entries
  }

  patch(t: number, body: number, component: number, index: number, fields: Row, packet?: unknown) {
    const entries = this.begin(t, body, component, packet)
    this.pending!.last = Math.max(this.pending!.last, index)
    const prior = entries.get(index) ?? {}
    for (const field of ['Player', 'Round', 'Slot', 'RoundPhase', 'CastTime', 'CastLocation']) {
      if (Object.hasOwn(fields, field)) prior[field] = fields[field]
    }
    entries.set(index, prior)
  }

  commit(size?: number) {
    if (!this.pending) return
    const { key, t: seen, body, last } = this.pending
    this.pending = undefined
    const entries = this.arrays.get(key)!
    if (size === undefined) this.diag.sparseCastArrays++
    else for (const i of entries.keys()) if (i >= size) entries.delete(i)
    if (size !== undefined && entries.size !== size || last >= (size ?? 4096)) {
      this.diag.invalidCastArrays++
      entries.clear()
    }
    const prior = this.previous.get(key), added: Cast[] = []
    const counts = new Map<string, number>()
    for (const index of [...entries.keys()].sort((a, b) => b - a)) {
      const payload = entries.get(index)!
      const state = this.subjects.get(str(payload.Player) ?? '')
      const { Slot: slot, Round: number, CastTime: clock } = payload
      if (!state || !timestamp(slot) || !timestamp(number) || !finite(clock) || clock < 0) continue
      const phase = num(payload.RoundPhase), at = vector(payload.CastLocation)
      const identity = [state, number, slot, clock, at].join()
      const rank = counts.get(identity) ?? 0
      counts.set(identity, rank + 1)
      if (rank >= (prior?.get(identity) ?? 0)) added.push({ state, body, number, slot, clock, phase, seen, at })
    }
    this.casts.push(...added.reverse())
    this.previous.set(key, counts)
  }

  build(duration: number, events: ReplayEvent[], resolve: Resolve, diag: Record<string, number>, notes: string[]): Round[] {
    this.commit()
    const results = checkedResults(this.resultWrites, diag)
    const byStart = new Map<number, Set<number | undefined>>(), occurrences = new Map<number, number>()
    for (const { t, number } of this.timeline.sort((a, b) => a.t - b.t)) {
      const ids = byStart.get(t) ?? new Set()
      if (ids.has(number)) { diag.duplicateBoundaries++; continue }
      ids.add(number)
      byStart.set(t, ids)
      if (number !== undefined) occurrences.set(number, (occurrences.get(number) ?? 0) + 1)
    }
    const starts: typeof this.timeline = Array.from(byStart, ([t, ids]) => {
      const [number] = ids
      if (ids.size !== 1 || number !== undefined && occurrences.get(number)! > 1) {
        diag.ambiguousRounds++
        return { t }
      }
      return { t, number }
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
      const result = number === undefined ? undefined : results.get(number)
      const winner = team(result?.WinningTeam)
      const attack = !winner ? undefined : result?.WinningTeamRole === 'attacker' ? winner :
        result?.WinningTeamRole === 'defender' ? opposite(winner) : undefined
      const live = phase(4), post = phase(5), method = str(result?.RoundResult)
      if (post !== undefined && post < (live ?? t)) diag.invalidPhaseOrder++
      const round: Round = { number: i + 1, sourceNumber: number, start: t, end, live,
        post: post !== undefined && post >= (live ?? t) ? post : undefined,
        winner, attack, result: method && Object.hasOwn(resultNames, method) ? method : undefined }
      if (method === 'surrendered') { round.scoreAward = true; round.hasPlayedResult = false }
      if (number !== undefined) segments.set(number, { round, buy: phase(3) ?? native[i] })
      return round
    })
    for (const cast of this.casts) {
      const epoch = segments.get(cast.number), p = resolve(undefined, cast.state)
      const t = epoch && castTime(cast, epoch.round, epoch.buy, epoch.round === rounds.at(-1), diag)
      if (p && t !== undefined && resolve(cast.body) === p) events.push({ t, p, kind: 'ability', slot: cast.slot, at: cast.at })
      else diag.unplacedCast++
    }
    return rounds
  }
}
