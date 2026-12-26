import type { ReplayEvent, Vec } from './model.js'
import { positionAt } from './motion.js'
import type { Moment } from './time.js'

export type SpikeMoment = Moment & Spike
export type Spike = {
  status: 'carried' | 'dropped' | 'planting' | 'planted' | 'defusing' | 'defused' | 'exploded'
  carrier?: number
  planter?: number
  defuser?: number
  at?: Vec
  seconds?: number
  fuseAt?: number
  duration?: number
  progress?: number
  progressAt?: number
  plantedAt?: number
  site?: string
  expires?: number
  attemptStart?: number
  attemptEnd?: number
  motion?: number[]
}
export function spikeAt(last: SpikeMoment | undefined, t: number): Spike | undefined {
  if (!last || last.expires !== undefined && t >= last.expires) return
  if (last.attemptEnd !== undefined && t >= last.attemptEnd) {
    if (last.status === 'defusing') return { ...last, status: 'planted', attemptEnd: undefined, attemptStart: undefined, defuser: undefined }
    if (last.status === 'planting') return last.carrier ? { ...last, status: 'carried', attemptEnd: undefined } : undefined
  }
  return last.motion ? { ...last, at: positionAt(last, t) } : last
}

export function nextSpike(previous: Spike | undefined, e: ReplayEvent, point?: Vec): Spike | undefined {
  if (previous?.status === 'exploded' || previous?.status === 'defused') return
  if (e.kind === 'carry' && previous?.plantedAt === undefined) return { status: 'carried', carrier: e.p, expires: e.end }
  if (e.kind === 'drop' && previous?.plantedAt === undefined) return {
    status: 'dropped', at: e.at ?? point, motion: e.motion, expires: e.end,
  }
  if (e.kind === 'planting' && previous?.plantedAt === undefined && e.end !== undefined) return {
    status: 'planting', carrier: e.p ?? previous?.carrier, expires: previous?.expires, attemptEnd: e.end,
  }
  if (e.kind === 'plant') return {
    status: 'planted', at: e.at ?? point, plantedAt: e.t, site: e.site, planter: e.p,
    seconds: e.seconds, duration: e.seconds, fuseAt: e.t,
  }
  if (e.kind === 'defuse' || e.kind === 'explode') {
    return { ...previous, status: e.kind === 'defuse' ? 'defused' : 'exploded', carrier: undefined,
      at: e.at ?? previous?.at, expires: undefined, attemptEnd: undefined, attemptStart: undefined,
      defuser: e.kind === 'defuse' ? e.p ?? previous?.defuser : undefined }
  }
  if (previous?.plantedAt === undefined) return
  if (e.kind === 'defusing') return {
    ...previous, status: e.active === false ? 'planted' : 'defusing', progressAt: e.t,
    progress: e.seconds ?? previous.progress, attemptStart: e.active === false ? undefined : e.t,
    attemptEnd: e.active === false ? undefined : e.end, defuser: e.active === false ? undefined : e.p,
  }
  if (e.kind === 'fuse') return { ...previous, seconds: e.seconds, duration: previous.duration ?? e.seconds, fuseAt: e.t }
  if (e.kind === 'progress') return { ...previous, progress: e.seconds, progressAt: e.t }
  return undefined
}
