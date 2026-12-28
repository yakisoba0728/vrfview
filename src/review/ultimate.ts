import { check, integer, optional, strict } from './checks.js'
import type { Context } from './checks.js'
import type { Pickup, PointStep, Use } from './types.js'

type Balance = { held?: number, acquired?: number }

/** Same-time writes are evidence. Carried values can check a series, never populate another row. */
export function ultSteps(c: Context, value: unknown) {
  const previous = new Map<number, Balance>()
  const writes = new Map<number, number | null>()
  const { states } = c.bundle
  let cursor = 0, tick = -1
  const seen = new Set<number>()
  return c.ordered<PointStep>(value, r => {
    strict(r, 't p held acquired interrupted')
    const t = c.clock(r.t), p = c.player(r.p)
    if (tick !== t) {
      tick = t
      writes.clear()
      seen.clear()
      while (cursor < states.length && states[cursor].t <= t) {
        const state = states[cursor++]
        if (state.t !== t || state.ult === undefined) continue
        const conflict = writes.has(state.p) && writes.get(state.p) !== state.ult
        writes.set(state.p, conflict ? null : state.ult)
      }
    }
    check(!seen.has(p))
    seen.add(p)
    if (r.interrupted === true) {
      check(r.held === undefined && r.acquired === undefined)
      previous.delete(p)
      return { t, p, interrupted: true }
    }
    check(r.interrupted === undefined && (r.held !== undefined || r.acquired !== undefined))
    const held = optional(r.held, h => integer(h, 9)), acquired = optional(r.acquired, integer)
    if (held !== undefined) check(writes.get(p) === held)
    if (acquired !== undefined) check(acquired > 0)
    const prior = previous.get(p), next = { held: held ?? prior?.held, acquired: acquired ?? prior?.acquired }
    if (next.held !== undefined && next.acquired !== undefined) check(next.held <= next.acquired)
    if (prior?.acquired !== undefined && next.acquired !== undefined) {
      const grant = next.acquired - prior.acquired
      check(grant >= 0 && (prior.held === undefined || next.held === undefined || next.held - prior.held <= grant))
    }
    previous.set(p, next)
    return held === undefined ? { t, p, acquired: acquired! } : { t, p, held, acquired }
  })
}

export function ultUses(c: Context, value: unknown) {
  return c.ordered<Use>(value, (r, prior) => {
    strict(r, 't p repeatOf')
    const t = c.clock(r.t), p = optional(r.p, c.player)
    const repeatOf = c.link(prior, r.repeatOf, first => first.t === t && first.p === p && first.repeatOf === undefined)
    return { t, p, repeatOf }
  })
}

export function orbPickups(c: Context, value: unknown) {
  return c.ordered<Pickup>(value, r => {
    strict(r, 't p at')
    return { t: c.clock(r.t), p: c.player(r.p), at: optional(r.at, at => c.budget.point(at)) }
  })
}
