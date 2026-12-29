import type { HeatOptions } from './heat.js'
import type { Round, Team } from '../model.js'
import type { Frame, Replay } from '../playback.js'
import type { Board } from '../board.js'
import type { Observation } from '../review/observations.js'
import { lastSeekTime, roundIndex } from '../time.js'

/** A frame may only use the revealed prefix at this paused instant, never the full future trace. */
export function framePath(board: Board, frame: Frame, item?: Observation) {
  if (!item?.trace || item.round !== frame.index || item.reveal > frame.t ||
      !board.layers.wall || !board.evidence?.paths) return
  const count = item.trace.count(frame.t)
  return count > 0 && count <= 2048 ? item.trace : undefined
}

export type CoachingFilter = {
  rounds?: 'current' | 'all' | readonly number[]
  team?: 'all' | Team | 'red' | 'blue'
  side?: 'all' | 'attack' | 'defense' | 'defend'
  /** Bundle-local Player.id values. Empty arrays deliberately match nothing. */
  playerIds?: 'all' | readonly number[]
}
export type RevealOptions = {
  generation?: number
  playhead?: number
  hideWinners?: boolean
}
export type Metric = { observed: number, eligible: number, unknown: number }
export const metric = (): Metric => ({ observed: 0, eligible: 0, unknown: 0 })
export const rate = (m: Metric) => m.eligible > 0 ? m.observed / m.eligible : undefined
export const opponent = (team: Team): Team => team === 'Red' ? 'Blue' : 'Red'

function numbers(values: readonly number[]) {
  return [...new Set(values.filter(v => Number.isSafeInteger(v) && v > 0))].sort((a, b) => a - b)
}

export function normalizeFilter(filter: CoachingFilter) {
  const { rounds = 'all', playerIds = 'all', team, side } = filter
  return {
    rounds: rounds === 'all' || rounds === 'current' ? rounds : numbers(rounds),
    playerIds: playerIds === 'all' ? 'all' as const : numbers(playerIds),
    team: team === 'red' || team === 'Red' ? 'Red' as const :
      team === 'blue' || team === 'Blue' ? 'Blue' as const : undefined,
    side: side === 'defense' || side === 'defend' ? 'defense' as const :
      side === 'attack' ? 'attack' as const : undefined,
  }
}
export type Filter = ReturnType<typeof normalizeFilter>

/** Scope comparison keeps "current" dynamic and treats reversed or duplicate selections alike. */
export function sameScope(a: CoachingFilter, modeA: HeatOptions['mode'], b: CoachingFilter, modeB: HeatOptions['mode']) {
  return modeA === modeB && JSON.stringify(normalizeFilter(a)) === JSON.stringify(normalizeFilter(b))
}

export function revealBoundary(replay: Replay, options: RevealOptions) {
  const { rounds } = replay.data
  const t = Math.floor(options.playhead ?? rounds[0].start)
  if (!Number.isSafeInteger(t)) throw new RangeError('Invalid coaching playhead')
  const current = roundIndex(rounds, t)
  const hidden = !!options.hideWinners
  // Replay also recognizes a spike terminal before the phase marker.
  const revealed = !hidden || t >= rounds[current].start && replay.frame(t).phase === 'POST-ROUND'
  return {
    current, last: hidden ? current - Number(!revealed) : rounds.length - 1,
    through: hidden ? t : Infinity,
  }
}
export type Boundary = ReturnType<typeof revealBoundary>

export type SelectedRound = {
  index: number
  round: Round
  team?: Team
  through: number
  members: Set<number>
  unrestricted: boolean
  individual: boolean
}
export function selectRounds(replay: Replay, filter: Filter, boundary: Boundary) {
  const selected: SelectedRound[] = []
  const wanted = filter.rounds === 'all' ? undefined :
    new Set(filter.rounds === 'current' ? [boundary.current + 1] : filter.rounds)
  const ids = filter.playerIds === 'all' ? undefined : new Set(filter.playerIds)
  const { players, rounds } = replay.data
  const candidates = players.filter(p => !ids || ids.has(p.id))
  const unresolved = candidates.some(p => !p.team)
  let unknown = 0, partial = 0
  for (let index = 0; index <= boundary.last; index++) {
    const round = rounds[index]
    if (wanted && !wanted.has(round.number) || !candidates.length) continue
    if (filter.side && !round.attack) { unknown++; continue }
    const team = filter.side ? filter.side === 'attack' ? round.attack : opponent(round.attack!) : filter.team
    if (filter.team && team !== filter.team) continue
    const members = new Set(candidates.filter(p => !team || p.team === team).map(p => p.id))
    if (!members.size) {
      // A player can legitimately be on the opposite side. A whole missing
      // squad must be counted as omitted when comparing all players by role.
      if (!ids || unresolved) unknown++
      continue
    }
    if (team && unresolved) partial++
    selected.push({ round, index, team, members, unrestricted: !team && !ids, individual: !!ids,
      through: Math.min(lastSeekTime(rounds, index), boundary.through) })
  }
  return { selected, unknown, partial }
}

export function accepts(scope: SelectedRound, id?: number) {
  return scope.unrestricted || id !== undefined && scope.members.has(id)
}

/** Stateless keys distinguish seeks. The engine uses a rewind epoch for forward cache reuse. */
export function makeCoachingCacheKey(replay: Replay, filter: CoachingFilter = {},
                                     options: RevealOptions & HeatOptions & { killObservedThrough?: number } = {}) {
  const boundary = revealBoundary(replay, options), b = options.bounds
  return JSON.stringify([options.generation ?? 0, normalizeFilter(filter), boundary, options.playhead,
    options.mode ?? 'first', !!options.raster, options.killObservedThrough, b && [b.minX, b.minY, b.maxX, b.maxY]])
}
