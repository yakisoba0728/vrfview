import { spatial } from '../model.js'
import { check, distinct, integer, maxPiece, optional, present, strict, token } from './checks.js'
import type { Context } from './checks.js'
import type { ActiveEffect, Lineage, Vertex, WallPath, Window } from './types.js'

export function wallPaths(c: Context, value: unknown) {
  const walls: WallPath[] = [], used = new Set<number>()
  let start = -1
  for (const row of c.budget.list(value)) {
    strict(row, 'route p pieces active baseEvents')
    const route = token(row.route, 'tunnel', 'anchor', 'flame', 'screen'), p = optional(row.p, c.player)
    let last = -1
    const pieces: Vertex[][] = []
    for (const list of c.budget.list(row.pieces)) {
      const piece: Vertex[] = []
      for (const v of c.budget.list(list, true, maxPiece)) {
        check(Array.isArray(v) && v.length === 4)
        const time = integer(v[0])
        check(time >= last && spatial(v[1]) && spatial(v[2]) && spatial(v[3]))
        piece.push([time, v[1], v[2], v[3]])
        last = time
      }
      check(piece.length)
      pieces.push(piece)
    }
    check(pieces.length && pieces[0][0][0] >= start)
    start = pieces[0][0][0]
    const round = c.segment(start)
    check(c.segment(last) === round)
    const active = row.active === undefined ? undefined : c.ordered<Window>(row.active, (w, prior) => {
      strict(w, 't end')
      const t = c.clock(w.t)
      check(t >= start && c.segment(t) === round && (!prior.length || (prior.at(-1)!.end ?? Infinity) <= t))
      return { t, end: c.interval(t, w.end) }
    })
    let baseEvents: number[] | undefined
    if (row.baseEvents !== undefined) {
      baseEvents = []
      for (const ref of c.budget.list(row.baseEvents)) {
        const index = distinct(used, integer(ref)), e = c.bundle.events[index]
        check(e?.kind === 'wall' && c.segment(e.t) === round && (p === undefined || e.p === undefined || e.p === p))
        baseEvents.push(index)
      }
    }
    walls.push(present({ route, p, pieces, active, baseEvents }))
  }
  return walls
}

const effects = new Set(['ability', 'smoke', 'ground', 'trap', 'wall', 'patch', 'cells', 'blind', 'ultimate'])
function effect(c: Context, t: number, ref: unknown) {
  const index = integer(ref), e = c.bundle.events[index]
  check(e && effects.has(e.kind) && e.t <= t && (e.end === undefined || t < e.end) &&
    c.segment(e.t) === c.segment(t))
  return index
}

export function skillLineage(c: Context, value: unknown) {
  const seen = new Set<number>()
  return c.ordered<Lineage>(value, r => {
    strict(r, 't event owner instigator hops')
    const t = c.clock(r.t), event = distinct(seen, effect(c, t, r.event))
    const owner = optional(r.owner, c.player), instigator = optional(r.instigator, c.player)
    check(owner !== undefined || instigator !== undefined)
    check(instigator === undefined ? r.hops === undefined : r.hops === 1 || r.hops === 2)
    return { t, event, owner, instigator, hops: r.hops as Lineage['hops'] }
  })
}

export function activeEffects(c: Context, value: unknown) {
  const ends = new Map<number, number>()
  return c.ordered<ActiveEffect>(value, r => {
    strict(r, 't end event p signal')
    const t = c.clock(r.t), event = effect(c, t, r.event), end = c.interval(t, r.end)
    const signal = optional(r.signal, v => token(v, 'screen', 'cloud', 'burrowed'))
    if (signal) {
      const e = c.bundle.events[event]
      check(e.kind === { screen: 'wall', cloud: 'smoke', burrowed: 'trap' }[signal] &&
        (end === undefined || e.end === undefined || end <= e.end))
    }
    check((ends.get(event) ?? -1) <= t)
    ends.set(event, end ?? Infinity)
    return { t, end, event, signal, p: optional(r.p, c.player) }
  })
}
