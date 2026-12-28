import type { AssetRecord } from '../catalog.js'
import { matchEconomy } from '../economy.js'
import type { TeamBuy } from '../economy.js'
import type { Round, State, Team } from '../model.js'
import type { Replay } from '../playback.js'
import { scoreOnly } from '../rounds.js'
import { inRound, upperBound } from '../time.js'
import { opponent } from './filter.js'
import type { Boundary, SelectedRound } from './filter.js'

export type Catalogs = { weapons?: AssetRecord[], gear?: AssetRecord[] }
type Observation<T> = { value: T, t: number }
type Balance = { credits?: Observation<number>, ult?: Observation<number>, ready?: Observation<boolean> }
type Streak = { outcome: 'win' | 'loss', length: number }
type TeamEconomy = {
  equipment?: TeamBuy
  equipmentStatus: 'known' | 'missingLive' | 'incompleteRoster' | 'missingCatalog' | 'incompleteLoadout' |
    'unpricedOrIncomplete' | 'award'
  gap?: number
  heldPoints?: number
  streak?: Streak
  phaseStreak?: Streak
}
export type EconomyRound = {
  round: number
  team?: Team
  reset?: 'halftime' | 'overtime' | 'confirmed'
  expired: boolean
  Red: TeamEconomy
  Blue: TeamEconomy
  members: (Balance & { p: number, ageMs?: number })[]
}

function streak(team: Team, winner: Team | undefined, length: number): Streak | undefined {
  if (winner && length) return { outcome: team === winner ? 'win' : 'loss', length }
  return undefined
}

function update(balance: Balance, s: State) {
  const { t, credits, ult, ultReady } = s
  if (credits !== undefined) balance.credits = Number.isSafeInteger(credits) && credits >= 0 ? { value: credits, t } : undefined
  if (ult !== undefined) {
    if (balance.ult?.value !== ult) balance.ready = undefined
    balance.ult = Number.isSafeInteger(ult) && ult >= 0 ? { value: ult, t } : undefined
  }
  if (ultReady !== undefined) balance.ready = { value: ultReady, t }
}

function discontinuity(r: Round, prior?: Round) {
  return !prior || prior.end !== r.start ||
    prior.sourceNumber !== undefined && r.sourceNumber !== undefined && r.sourceNumber !== prior.sourceNumber + 1
}

/** Capture the revealed prefix in order. Round filters must never splice the outcome or state history. */
export function* economySeries(replay: Replay, boundary: Boundary, catalogs: Catalogs) {
  const { players, states, provenance } = replay.data
  const rounds = replay.data.rounds.slice(0, boundary.last + 1)
  const known = players.every(p => p.team) && provenance.roster !== 'actors' &&
    !['partial', 'unavailable'].includes(provenance.layers.players)
  const balances = new Map<number, Balance>()
  const series: EconomyRound[] = []
  let cursor = 0, run = 0, phase = 0, winner: Team | undefined
  // Only a complete inventory pair or a complete legacy equipped pair may be compared.
  const inventory = provenance.layers.loadouts !== undefined || rounds.some(r => r.loadouts !== undefined)
  let overtime = false
  for (let i = 0; i < rounds.length; i++) {
    yield
    const r = rounds[i], prior = rounds[i - 1]
    const gap = discontinuity(r, prior)
    const info = replay.rounds[i]
    const divider = (info.confirmedAt ?? 0) > boundary.last ? 'switch' : info.divider
    if (gap || divider === 'switch') overtime = false
    if (divider === 'overtime') overtime = true
    const reset = divider === 'halftime' ? divider :
      overtime && prior?.attack && r.attack && r.attack !== prior.attack ? 'overtime' :
      replay.lives.economyStarts.has(r.start) ? 'confirmed' : undefined
    const expired = gap || !!reset || !!prior && r.attack !== prior.attack
    if (expired) {
      balances.clear()
      cursor = upperBound(states, r.start - 1)
    }
    const played = !scoreOnly(r)
    const live = played && r.live !== undefined && r.live <= boundary.through &&
      inRound(replay.data.rounds, i, r.live) ? r.live : undefined
    const changes = new Map<number, State>()
    while (live !== undefined && cursor < states.length && states[cursor].t <= live) {
      const s = states[cursor++]
      const balance = balances.get(s.p) ?? {}
      update(balance, s)
      balances.set(s.p, balance)
      if (!inventory && s.t >= r.start && (s.weapon !== undefined || s.armorType !== undefined || s.armor !== undefined)) {
        changes.set(s.p, { ...changes.get(s.p), ...s })
      }
      if (!(cursor % 128)) yield
    }
    const result = played && (r.result || r.hasPlayedResult) ? r.winner : undefined
    if (gap || !result || result !== winner) phase = run = 0
    if (reset) phase = 0
    winner = result
    if (winner) { run++; phase++ }
    const members = live === undefined ? [] : players.map(({ id: p }) => {
      const b = balances.get(p)
      return { p, ...b, ageMs: b?.ult && live - b.ult.t }
    })
    const team = (code: Team): TeamEconomy => {
      const points = players.filter(p => p.team === code).map(p => balances.get(p.id)?.ult?.value)
      const heldPoints = live !== undefined && known && points.length && points.every(x => x !== undefined)
        ? points.reduce((n, x) => n + x, 0) : undefined
      const equipmentStatus = !played ? 'award' : live === undefined ? 'missingLive' : !known ? 'incompleteRoster' :
        !catalogs.weapons?.length ? 'missingCatalog' :
        inventory && players.some(p => p.team === code && !r.loadouts?.some(item => item.p === p.id))
          ? 'incompleteLoadout' : 'unpricedOrIncomplete'
      return { equipmentStatus, heldPoints, streak: streak(code, winner, run), phaseStreak: streak(code, winner, phase) }
    }
    series.push({ round: r.number, reset, expired, Red: team('Red'), Blue: team('Blue'), members })
    if (live === undefined || !catalogs.weapons?.length || inventory && !r.loadouts) continue
    yield
    // Price one round per slice. Only the pistol/eco distinction depends on earlier rounds.
    const [pair] = matchEconomy({ ...replay.data, rounds: [r], states: [...changes.values()] },
      catalogs.weapons, catalogs.gear ?? [])
    for (const code of ['Red', 'Blue'] as const) {
      const own = pair[code], other = pair[opponent(code)]
      if (own?.buy === 'pistol' || own?.buy === 'eco') own.buy = info.opener && divider !== 'switch' ? 'pistol' : 'eco'
      series[i][code].equipment = own
      if (own) series[i][code].equipmentStatus = 'known'
      if (own && other && own.basis === other.basis) series[i][code].gap = own.total - other.total
    }
  }
  return series
}

export function selectEconomy(series: EconomyRound[], selected: SelectedRound[]) {
  return selected.map(s => {
    const row = series[s.index]
    return { ...row, team: s.team, members: row.members.filter(m => s.members.has(m.p)) }
  })
}
