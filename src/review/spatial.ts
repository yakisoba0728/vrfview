import { finite, spatial } from '../model.js'
import { check, distinct, integer, maxPiece, optional, present, strict } from './checks.js'
import type { Context } from './checks.js'
import type { DeathSpot, Forecast, LastSeen, ProjectileRun, Vertex } from './types.js'

function ordinal(value: unknown) {
  const id = integer(value)
  check(id > 0)
  return id
}

export function deathSpots(c: Context, value: unknown) {
  return c.ordered<DeathSpot>(value, row => {
    strict(row, 't caller targets')
    const t = c.clock(row.t), caller = optional(row.caller, c.player)
    if (row.targets === undefined) return { t, caller }
    check(Array.isArray(row.targets) && row.targets.length >= 1 && row.targets.length <= 5)
    const targets: NonNullable<DeathSpot['targets']> = []
    const players = new Set<number>()
    // The bridge alone sees body identities. Reject repeated public IDs or identical
    // anonymous entries, but allow different players at the same coordinates.
    for (const target of c.budget.list(row.targets)) {
      strict(target, 'at p')
      const at = c.budget.point(target.at), p = optional(target.p, c.player)
      if (p !== undefined) distinct(players, p)
      else check(!targets.some(other => other.p === undefined && at.every((v, i) => v === other.at[i])))
      targets.push(present({ at, p }))
    }
    return { t, caller, targets }
  })
}

export function lastSeen(c: Context, value: unknown) {
  return c.ordered<LastSeen>(value, row => {
    strict(row, 't at p yaw')
    const { yaw } = row
    check(finite(yaw) && yaw >= 0 && yaw < 360)
    return { t: c.clock(row.t), at: c.budget.point(row.at), p: optional(row.p, c.player), yaw }
  })
}

export function forecasts(c: Context, value: unknown) {
  return c.ordered<Forecast>(value, row => {
    strict(row, 't object path')
    const t = c.clock(row.t), object = ordinal(row.object), path: Forecast['path'] = []
    // A forecast point is a nested record AND a spatial sample. Keep the original
    // relative seconds, including sub-millisecond differences and replacement ties.
    for (const point of c.budget.list(row.path, false, maxPiece)) {
      strict(point, 'elapsedSeconds at')
      const { elapsedSeconds } = point
      check(spatial(elapsedSeconds) && (path.length ? elapsedSeconds > path.at(-1)!.elapsedSeconds : elapsedSeconds === 0))
      path.push({ elapsedSeconds, at: c.budget.point(point.at) })
    }
    check(path.length)
    return { t, object, path }
  })
}

export function projectileRuns(c: Context, value: unknown) {
  // Only accepted forecasts reserve ordinals. Keep the two ranges disjoint,
  // including holes left by replacement plans and non-consecutive IDs.
  let minPlan = Infinity, maxPlan = 0, minRun = Infinity, maxRun = 0
  for (const { object } of c.review.forecasts ?? []) {
    minPlan = Math.min(minPlan, object)
    maxPlan = Math.max(maxPlan, object)
  }
  return c.ordered<ProjectileRun>(value, row => {
    strict(row, 't object samples')
    const t = c.clock(row.t), object = ordinal(row.object), samples: Vertex[] = []
    minRun = Math.min(minRun, object)
    maxRun = Math.max(maxRun, object)
    check(maxRun < minPlan || minRun > maxPlan)
    for (const v of c.budget.list(row.samples, true, maxPiece)) {
      check(Array.isArray(v) && v.length === 4)
      const time = integer(v[0])
      check((samples.length ? time > samples.at(-1)![0] : time === t) && spatial(v[1]) && spatial(v[2]) && spatial(v[3]))
      samples.push([time, v[1], v[2], v[3]])
    }
    check(samples.length && c.segment(samples.at(-1)![0]) === c.segment(t))
    return { t, object, samples }
  })
}
