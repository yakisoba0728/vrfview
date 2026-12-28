import { inRound, roundIndex } from '../time.js'
import { scoreOnly } from '../rounds.js'
import { check, distinct, integer, optional, present, strict, token } from './checks.js'
import type { Context } from './checks.js'
import type { MatchEnd, PauseWrite, PlantClock, Timeout, Transition, Vote } from './types.js'

const team = (v: unknown) => token(v, 'Red', 'Blue')
const tally = (v: unknown) => integer(v, 10)

export function transitions(c: Context, value: unknown) {
  const seen = new Map<string, number>()
  return c.ordered<Transition>(value, row => {
    strict(row, 't r phase')
    const t = integer(row.t), r = integer(row.r), phase = token(row.phase, 'reset', 'buy', 'live', 'post', 'switch', 'result')
    const round = c.bundle.rounds[r - 1], key = r + '/' + phase
    check(round)
    const prior = seen.get(key)
    // Overtime can write the previous switch after reset and the next one before
    // the following reset. Require two distinct, observed phase boundaries.
    if (prior !== undefined) check(phase === 'switch' && r > 1 && round.live !== undefined &&
      round.post !== undefined && prior <= round.live && round.live < round.post && round.post <= t)
    seen.set(key, t)
    if (phase === 'result') check(t >= round.start && (round.winner || round.result || round.hasPlayedResult))
    else check(c.segment(t) === round)
    if (phase === 'live' || phase === 'post') check(t === round[phase])
    if (phase === 'buy') check(t <= (round.live ?? round.end))
    return { t, r, phase }
  })
}

export function votes(c: Context, value: unknown) {
  return c.ordered<Vote>(value, row => {
    strict(row, 't kind stage states team yes no needed thresholdMet')
    const t = integer(row.t), kind = token(row.kind, 'timeout', 'draw', 'surrender')
    const { stage, thresholdMet } = row
    check(stage === undefined || kind === 'draw' && (stage === 1 || stage === 2 || stage === 3))
    const states = c.ordered<Vote['states'][number]>(row.states, (state, prior) => {
      strict(state, 't code')
      const { code } = state
      check((code === 1 || code === 2 || code === 3 || code === 4) && code > (prior.at(-1)?.code ?? 0))
      return { t: integer(state.t), code }
    })
    check(states[0]?.t === t)
    const yes = optional(row.yes, tally), no = optional(row.no, tally), needed = optional(row.needed, tally)
    check((yes ?? 0) + (no ?? 0) <= 10)
    check(thresholdMet === undefined || yes !== undefined && needed && thresholdMet === (yes >= needed))
    return { t, kind, stage, states, team: optional(row.team, team), yes, no, needed, thresholdMet }
  })
}

export function timeouts(c: Context, value: unknown) {
  const used = new Set<number>()
  return c.ordered<Timeout>(value, (r, prior) => {
    strict(r, 't end vote')
    const t = integer(r.t), end = integer(r.end)
    check(t >= (prior.at(-1)?.end ?? 0) && end > t)
    const vote = c.link(c.review.votes, r.vote, (v, i) => {
      distinct(used, i)
      return v.kind === 'timeout' && v.thresholdMet === true && v.states.some(s => s.code === 3 && s.t === t)
    })
    return { t, end, vote }
  })
}

export function timerPauses(c: Context, value: unknown) {
  return c.ordered<PauseWrite>(value, row => {
    strict(row, 't paused')
    check(typeof row.paused === 'boolean')
    return { t: integer(row.t), paused: row.paused }
  })
}

export function matchEnd(c: Context, value: unknown): MatchEnd {
  c.budget.list([value])
  strict(value, 't basis played winner awards vote')
  strict(value.played, 'Red Blue')
  const basis = token(value.basis, 'playedLeader', 'surrenderAwards', 'tiedWithoutWinner')
  const t = integer(value.t), winner = optional(value.winner, team)
  const played = { Red: integer(value.played.Red), Blue: integer(value.played.Blue) }
  const observed = { Red: 0, Blue: 0 }
  let unknown = 0, awardsInCore = 0
  for (const round of c.bundle.rounds) {
    if (scoreOnly(round)) {
      if (round.scoreAward) { check(!round.winner || round.winner === winner); awardsInCore++ }
      continue
    }
    if (round.winner) { check(round.start <= t); observed[round.winner]++ }
    else unknown++
  }
  check(played.Red >= observed.Red && played.Blue >= observed.Blue &&
    played.Red - observed.Red + played.Blue - observed.Blue <= unknown)
  const awards = c.ordered<MatchEnd['awards'][number]>(value.awards, (row, prior) => {
    strict(row, 't index team')
    const index = integer(row.index)
    check(row.t === t && row.team === winner && index === played.Red + played.Blue + prior.length)
    return { t, index, team: team(row.team) }
  })
  check(awards.length >= awardsInCore && (basis === 'surrenderAwards') === !!awards.length)
  if (basis === 'tiedWithoutWinner') check(winner === undefined && played.Red === played.Blue)
  else {
    check(winner !== undefined)
    check(played[winner] + awards.length > played[winner === 'Blue' ? 'Red' : 'Blue'])
  }
  const vote = c.link(c.review.votes, value.vote, v =>
    v.kind === (basis === 'surrenderAwards' ? 'surrender' : 'draw') && basis !== 'playedLeader' &&
      v.thresholdMet === true && v.states.some(s => s.code === 3 && s.t <= t))
  return present({ t, basis, played, winner, awards, vote })
}

export function spikeClocks(c: Context, value: unknown) {
  const used = new Set<number>(), terminals = new Map<number, { t: number, kind: string }[]>()
  const plants = new Map<number, number>()
  for (const e of c.bundle.events) if (e.kind === 'plant' || e.kind === 'defuse' || e.kind === 'explode') {
    const rounds = c.bundle.rounds, i = roundIndex(rounds, e.t)
    if (!inRound(rounds, i, e.t)) continue
    const n = rounds[i].number
    if (e.kind === 'plant') {
      plants.set(n, (plants.get(n) ?? 0) + 1)
      continue
    }
    const list = terminals.get(n) ?? []
    list.push(e)
    terminals.set(n, list)
  }
  return c.ordered<PlantClock>(value, row => {
    strict(row, 't event samples unreadable increases terminal terminalAt')
    const t = c.clock(row.t), event = distinct(used, integer(row.event)), e = c.bundle.events[event]
    check(e?.kind === 'plant' && e.t === t && !e.estimate && plants.get(c.segment(t).number) === 1)
    const samples = integer(row.samples), unreadable = integer(row.unreadable, samples)
    const increases = integer(row.increases, Math.max(0, samples - unreadable - 1))
    const { terminal, terminalAt } = row
    if (terminal === undefined) {
      check(terminalAt === undefined)
      return { t, event, samples, unreadable, increases }
    }
    check(terminal === 'defused' || terminal === 'exploded')
    const at = c.clock(terminalAt), round = c.segment(t)
    check(at >= t && round === c.segment(at))
    const base = terminals.get(round.number)
    check(!base || base.length === 1 && base[0].t === at && base[0].kind === (terminal === 'defused' ? 'defuse' : 'explode'))
    return { t, event, samples, unreadable, increases, terminal, terminalAt: at }
  })
}
