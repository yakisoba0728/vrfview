import classes from '../classes.js'
import { record, spatial, timestamp } from '../model.js'
import type { Bundle, Vec } from '../model.js'
import { inRound, roundIndex } from '../time.js'
import type { Review } from './types.js'

export type Row = Record<string, unknown>
export const maxRows = 65536, maxSamples = 262144, maxPiece = 8192
const guns = new Set([...Object.values(classes.weapons).filter(name => name !== 'Melee' && name !== 'Spike'), 'Bandit'])

export function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid review evidence')
}
function limit(ok: boolean) {
  if (!ok) throw new RangeError('Review limit')
}
export function strict(value: unknown, keys: string): asserts value is Row {
  check(record(value))
  const allowed = keys.split(' ')
  for (const k of Object.keys(value)) check(allowed.includes(k) && value[k] !== undefined && value[k] !== null)
}
export function integer(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  check(timestamp(value) && value <= max)
  return value
}
export function token<const T extends string>(value: unknown, ...choices: T[]): T {
  check(typeof value === 'string' && choices.some(s => s === value))
  return value as T
}
export function gun(value: unknown): string {
  check(typeof value === 'string' && guns.has(value))
  return value
}
export function optional<T>(value: unknown, read: (value: unknown) => T) {
  return value === undefined ? undefined : read(value)
}
export function distinct(used: Set<number>, n: number) {
  check(!used.has(n))
  used.add(n)
  return n
}

export function present<T extends object>(row: T) {
  for (const key of Object.keys(row) as (keyof T)[]) if (row[key] === undefined) delete row[key]
  return row
}

export class Budget {
  constructor(public rows = maxRows, public samples = maxSamples) {}

  list(value: unknown, spatial = false, max?: number): unknown[] {
    check(Array.isArray(value))
    if (max !== undefined) limit(value.length <= max)
    const key = spatial ? 'samples' : 'rows'
    limit(value.length <= this[key])
    this[key] -= value.length
    return value
  }

  point(value: unknown): Vec {
    limit(this.samples > 0)
    this.samples--
    check(Array.isArray(value) && value.length === 3 && spatial(value[0]) && spatial(value[1]) && spatial(value[2]))
    return [value[0], value[1], value[2]]
  }
}

export class Context {
  readonly players: Map<number, Bundle['players'][number]['team']>
  lostLink = false
  budget = new Budget()

  constructor(readonly bundle: Bundle, readonly review: Review) {
    this.players = new Map(bundle.players.map(p => [p.id, p.team]))
  }

  player = (value: unknown) => {
    const id = integer(value)
    check(this.players.has(id))
    return id
  }

  segment(t: number) {
    const rounds = this.bundle.rounds, i = roundIndex(rounds, t)
    check(inRound(rounds, i, t))
    return rounds[i]
  }

  clock(value: unknown) {
    const t = integer(value)
    this.segment(t)
    return t
  }

  interval(start: number, end: unknown) {
    const round = this.segment(start)
    if (end !== undefined) check(timestamp(end) && end > start && end <= round.end)
    return end
  }

  /** Count every child, including link lists, before creating indexes or allocating copies. */
  ordered<T extends { t: number }>(value: unknown, read: (row: Row, prior: T[]) => T): T[] {
    const out: T[] = []
    for (const row of this.budget.list(value)) {
      check(record(row))
      const next = read(row, out)
      check(!out.length || next.t >= out.at(-1)!.t)
      out.push(present(next))
    }
    return out
  }

  link<T>(rows: T[] | undefined, ref: unknown, accepts: (row: T, index: number) => boolean) {
    if (ref === undefined) return
    const index = integer(ref)
    if (!rows) { this.lostLink = true; return }
    check(index < rows.length && accepts(rows[index], index))
    return index
  }
}
