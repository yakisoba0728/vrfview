import type { ReplayEvent, Vec } from './model.js'
import { positionAt } from './motion.js'
import type { Moment } from './time.js'

export type SpikeMoment = Moment & Spike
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
  motion?: number[]
}

const defuseSeconds = 7

export function defuseFraction(s: Spike, t: number) {
  if (s.status !== 'defusing' && s.status !== 'planted') return
  if (s.section === 2) return 1
  if (s.section || s.progress !== undefined) {
    return Math.max(s.section ? 0.5 : 0, Math.min(1, (s.progress ?? 0) / defuseSeconds))
  }
  // Older bundles have only the attempt interval.
  if (s.status === 'defusing' && s.attemptStart !== undefined && s.attemptEnd !== undefined && s.attemptEnd > s.attemptStart) {
    return (t - s.attemptStart) / (s.attemptEnd - s.attemptStart)
  }
  return undefined
}

function cancel(s: Spike): Spike {
  return { ...s, status: 'planted', attemptEnd: undefined, attemptStart: undefined, defuser: undefined,
    defuserProxy: undefined, progressAt: undefined, progress: undefined }
}

export function spikeAt(last: SpikeMoment | undefined, t: number): Spike | undefined {
  if (!last || last.expires !== undefined && t >= last.expires) return
  const s = last.motion ? { ...last, at: positionAt(last, t) } : last
  if (s.attemptEnd !== undefined && t >= s.attemptEnd) {
    if (s.status === 'defusing') return cancel(s)
    if (s.status === 'planting') return s.carrier || s.carrierProxy ? { ...s, status: 'carried', attemptEnd: undefined } : undefined
  }
  return s
}

export function nextSpike(previous: Spike | undefined, e: ReplayEvent, point?: Vec): Spike | undefined {
  if (previous?.status === 'exploded' || previous?.status === 'defused') return
  if (e.kind === 'carry' && previous?.plantedAt === undefined) return {
    status: 'carried', carrier: e.p, carrierProxy: e.viaProxy, expires: e.end, at: e.at, motion: e.motion,
  }
  if (e.kind === 'drop' && previous?.plantedAt === undefined) return {
    status: 'dropped', at: e.at ?? point, motion: e.motion, expires: e.end,
  }
  if (e.kind === 'planting' && previous?.plantedAt === undefined && e.end !== undefined) {
    const holder = previous?.status === 'carried' && previous.carrierProxy === e.viaProxy &&
      (!e.p || previous.carrier === e.p) ? previous : undefined
    return { ...holder, status: 'planting', carrier: e.p ?? holder?.carrier, carrierProxy: e.viaProxy,
      attemptEnd: e.end, at: e.at ?? holder?.at, motion: e.motion ?? holder?.motion }
  }
  if (e.kind === 'plant') return {
    status: 'planted', at: e.at ?? point, plantedAt: e.t, site: e.site, planter: e.p, planterProxy: e.viaProxy,
    seconds: e.seconds, duration: e.seconds, fuseAt: e.t,
  }
  if (e.kind === 'defuse' || e.kind === 'explode') {
    const defused = e.kind === 'defuse'
    return { ...previous, status: defused ? 'defused' : 'exploded', carrier: undefined, carrierProxy: undefined,
      at: e.at ?? previous?.at, expires: undefined, attemptEnd: undefined, attemptStart: undefined, motion: undefined,
      progress: undefined, section: undefined, progressAt: undefined,
      defuser: defused ? e.p ?? previous?.defuser : undefined,
      defuserProxy: defused ? e.viaProxy ?? (!e.p ? previous?.defuserProxy : undefined) : undefined }
  }
  if (previous?.plantedAt === undefined) return
  if (e.kind === 'defusing') return e.active === false ? cancel(previous) : {
    ...previous, status: 'defusing', progressAt: e.t, progress: e.seconds, section: e.section ?? previous.section,
    attemptStart: e.t, attemptEnd: e.end, defuser: e.p, defuserProxy: e.viaProxy,
  }
  if (e.kind === 'fuse' && e.seconds !== undefined) {
    // The first replicated fuse follows the plant marker by a packet. Late reads give no total.
    const initial = previous.seconds === undefined && e.t - previous.plantedAt <= 50 && e.seconds > 0
    return { ...previous, duration: initial ? e.seconds : previous.duration, seconds: e.seconds, fuseAt: e.t }
  }
  if (e.kind === 'progress') return { ...previous, section: e.section ?? previous.section,
    progress: e.seconds ?? previous.progress, progressAt: e.t }
  return undefined
}
