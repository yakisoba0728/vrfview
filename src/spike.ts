import type { ReplayEvent, Vec } from './model.js'
import { positionAt } from './motion.js'

export type SpikeMoment = { t: number, custody?: ReplayEvent, planting?: ReplayEvent, plantUntil?: number, bomb?: Spike }
type Proxy = ReplayEvent['viaProxy']
export type Spike = {
  status: 'carried' | 'dropped' | 'planting' | 'planted' | 'defusing' | 'defused' | 'exploded'
  carrier?: number
  carrierProxy?: Proxy
  planter?: number
  planterProxy?: Proxy
  defuser?: number
  defuserProxy?: Proxy
  at?: Vec
  seconds?: number
  fuseAt?: number
  duration?: number
  progress?: number
  progressAt?: number
  section?: 1 | 2
  plantedAt?: number
  site?: string
  expires?: number
  attemptStart?: number
  attemptEnd?: number
}

const defuseSeconds = 7

export function defuseFraction(s: Spike) {
  if (s.status !== 'defusing' && s.status !== 'planted') return
  if (s.section === 2) return 1
  if (s.section || s.progress !== undefined) {
    return Math.max(s.section ? 0.5 : 0, Math.min(1, (s.progress ?? 0) / defuseSeconds))
  }
  return undefined
}

function cancel(s: Spike): Spike {
  return { ...s, status: 'planted', attemptEnd: undefined, attemptStart: undefined, defuser: undefined,
    defuserProxy: undefined, progressAt: undefined, progress: undefined }
}

const priority: Record<string, number> = { carry: 0, drop: 0, planting: 1, plant: 2, defusing: 3, progress: 4, fuse: 4, defuse: 5, explode: 5 }

function compatible(held: ReplayEvent, attempt: ReplayEvent) {
  return held.kind === 'carry' && held.viaProxy === attempt.viaProxy && (!attempt.p || !held.p || held.p === attempt.p)
}

export function spikeAt(last: SpikeMoment | undefined, t: number): Spike | undefined {
  if (!last) return
  const { custody, planting, bomb } = last
  if (bomb) return bomb.status === 'defusing' && t >= (bomb.attemptEnd ?? Infinity) ? cancel(bomb) : bomb
  const held = custody && t < (custody.end ?? Infinity) ? custody : undefined
  if (planting && t < (planting.end ?? last.plantUntil ?? Infinity)) {
    const holder = held && compatible(held, planting) ? held : undefined
    return { status: 'planting', attemptStart: planting.t, attemptEnd: planting.end,
      carrier: holder?.p, carrierProxy: holder?.viaProxy, planter: planting.p, planterProxy: planting.viaProxy,
      at: positionAt(planting, t) ?? (holder && positionAt(holder, t)) }
  }
  if (held) return { status: held.kind === 'carry' ? 'carried' : 'dropped', at: positionAt(held, t),
    expires: held.end, carrier: held.kind === 'carry' ? held.p : undefined, carrierProxy: held.viaProxy }
  return undefined
}

function plantedUpdate(previous: Spike, e: ReplayEvent): Spike {
  if (e.kind === 'defusing') return e.active === false ? cancel(previous) : {
    ...previous, status: 'defusing', progressAt: e.t, progress: e.seconds ?? undefined,
    section: e.section === 1 ? 1 : previous.section,
    attemptStart: e.t, attemptEnd: e.end, defuser: e.p, defuserProxy: e.viaProxy,
  }
  if (e.kind === 'fuse') {
    if (e.seconds === undefined) return previous
    const seconds = e.seconds ?? undefined
    const initial = previous.duration === undefined && e.t - previous.plantedAt! <= 50 && seconds !== undefined && seconds > 0
    return { ...previous, duration: initial ? seconds : previous.duration, seconds, fuseAt: e.t }
  }
  const section = e.section === undefined ? previous.section : e.section || undefined
  const reset = e.section === 0 && previous.progressAt !== e.t
  const progress = e.seconds === undefined ? reset ? undefined : previous.progress : e.seconds ?? undefined
  return { ...previous, section, progress, progressAt: e.t }
}

export function indexSpike(events: ReplayEvent[], locate: (id: number, t: number) => Vec | undefined) {
  const entries: SpikeMoment[] = []
  const rows = events.filter(e => Object.hasOwn(priority, e.kind)).sort((a, b) => a.t - b.t || priority[a.kind] - priority[b.kind])
  let custody: ReplayEvent | undefined, planting: ReplayEvent | undefined, bomb: Spike | undefined
  let plantUntil: number | undefined
  for (const e of rows) {
    const { t, kind } = e
    if (bomb?.status === 'defused' || bomb?.status === 'exploded') break
    if (bomb?.status === 'defusing' && t >= (bomb.attemptEnd ?? Infinity)) bomb = cancel(bomb)
    if (planting && t >= (planting.end ?? plantUntil ?? Infinity)) planting = undefined
    if (custody?.end !== undefined && custody.end < t) custody = undefined
    const point = (p?: number) => {
      if (custody?.viaProxy && (!p || p === custody.p)) return positionAt(custody, t)
      return p && !e.viaProxy ? locate(p, t) : undefined
    }
    if (kind === 'carry' || kind === 'drop') {
      if (bomb) continue
      if (planting && !compatible(e, planting)) planting = undefined
      custody = kind === 'drop' && !e.at ? { ...e, at: point(custody?.p) } : e
    } else if (kind === 'planting' && !bomb) {
      planting = e
      plantUntil = undefined
    } else if (kind === 'plant') {
      bomb = { status: 'planted', at: e.at ?? point(e.p), plantedAt: t, site: e.site, planter: e.p, planterProxy: e.viaProxy,
        seconds: e.seconds ?? undefined, duration: e.seconds ?? undefined, fuseAt: t }
    } else if (kind === 'defuse' || kind === 'explode') {
      const completed = rows.filter(row => row.kind === 'defusing' && row.outcome === 'completed' && row.end === t)
      const op = e.p || e.viaProxy || completed.length !== 1 ? e : completed[0]
      bomb = { ...bomb, status: kind === 'defuse' ? 'defused' : 'exploded', at: e.at ?? bomb?.at,
        defuser: kind === 'defuse' ? op.p : undefined, defuserProxy: kind === 'defuse' ? op.viaProxy : undefined,
        attemptStart: undefined, attemptEnd: undefined, progress: undefined, section: undefined, progressAt: undefined }
    } else if (bomb && (kind === 'defusing' || kind === 'progress' || kind === 'fuse')) bomb = plantedUpdate(bomb, e)
    else continue
    if (planting && planting.end === undefined && custody && compatible(custody, planting) &&
        custody.end !== undefined && custody.end > t) plantUntil = Math.min(plantUntil ?? Infinity, custody.end)
    entries.push({ t, custody, planting, plantUntil, bomb })
  }
  return entries
}
