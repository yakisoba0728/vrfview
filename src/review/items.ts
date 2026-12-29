import { check, distinct, gun, optional, strict, token } from './checks.js'
import type { Context, Row } from './checks.js'
import type { RequestCall, Transfer, WeaponDrop, WeaponPickup } from './types.js'

export function gunRequests(c: Context, value: unknown) {
  const open = new Map<number, number>(), paired = new Set<number>()
  return c.ordered<RequestCall>(value, (r, prior) => {
    const t = c.clock(r.t), p = c.player(r.p), op = token(r.op, 'make', 'cancel', 'fulfill')
    if (op === 'make') {
      strict(r, 't p op gun')
      open.set(p, prior.length)
      return { t, p, op, gun: optional(r.gun, gun) }
    }
    const make = c.link(prior, r.make, row =>
      row.op === 'make' && row.p === p && c.segment(row.t) === c.segment(t))
    if (op === 'cancel') {
      strict(r, 't p op make')
      if (make !== undefined) check(open.get(p) === make)
      open.delete(p)
      return { t, p, op, make }
    }
    strict(r, 't p op gun by make cancel purchase registry')
    const purchase = token(r.purchase, 'exact', 'none', 'ambiguous', 'reused', 'unresolved')
    const registry = optional(r.registry, v => token(v, 'verified', 'partial', 'unregistered'))
    const by = optional(r.by, c.player), weapon = optional(r.gun, gun)
    const cancel = c.link(prior, r.cancel, (row, i) =>
      row.op === 'cancel' && row.make === make && row.p === p && row.t === t && distinct(paired, i) === i)
    check((make === undefined) === (cancel === undefined))
    if (make !== undefined) {
      const row = prior[make]
      check(row.op === 'make' && weapon && weapon === row.gun && !open.has(p))
    }
    if (purchase === 'exact') {
      check(weapon && make !== undefined && by && by !== p && c.players.get(p) && c.players.get(p) === c.players.get(by))
    } else check(registry === undefined)
    open.delete(p)
    return { t, p, op, gun: weapon, by, purchase, registry, make, cancel }
  })
}

function possession(c: Context, row: Row) {
  return { t: c.clock(row.t), p: c.player(row.p), gun: gun(row.gun), at: optional(row.at, at => c.budget.point(at)) }
}

export function weaponDrops(c: Context, value: unknown) {
  return c.ordered<WeaponDrop>(value, r => {
    strict(r, 't p gun at')
    return possession(c, r)
  })
}

export function weaponPickups(c: Context, value: unknown) {
  const used = new Set<number>()
  return c.ordered<WeaponPickup>(value, r => {
    strict(r, 't p gun at drop')
    const next = possession(c, r)
    const drop = c.link(c.review.weaponDrops, r.drop, (d, i) => {
      distinct(used, i)
      return d.gun === next.gun && d.t <= next.t && c.segment(d.t) === c.segment(next.t)
    })
    return { ...next, drop }
  })
}

export function transfers(c: Context, value: unknown) {
  const receipts = new Set<number>(), requests = new Set<number>()
  return c.ordered<Transfer>(value, r => {
    strict(r, 't from to gun request pickup')
    const t = c.clock(r.t), from = c.player(r.from), to = c.player(r.to), weapon = gun(r.gun)
    check(from !== to)
    // Check available receipts even if the drop family was lost. Never renumber pickups.
    let pickup = c.link(c.review.weaponPickups, r.pickup, (row, i) => {
      distinct(receipts, i)
      const prior = row.drop === undefined ? undefined : c.review.weaponDrops?.[row.drop]
      return row.t === t && row.p === to && row.gun === weapon && (!c.review.weaponDrops || prior?.p === from)
    })
    if (pickup !== undefined && !c.review.weaponDrops) { c.lostLink = true; pickup = undefined }
    const request = c.link(c.review.gunRequests, r.request, (row, i) => {
      distinct(requests, i)
      return row.op === 'fulfill' && row.purchase === 'exact' && row.p === to && row.by === from &&
        row.gun === weapon && row.t <= t && c.segment(row.t) === c.segment(t)
    })
    return { t, from, to, gun: weapon, request, pickup }
  })
}
