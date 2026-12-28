/** Stateless recommendations in replay time. A seek does not replay prior camera transitions. */
import { findSiteForPlant } from '../calibration/map-calibration.js'
import type { MapCalibration } from '../calibration/map-calibration.js'
import { add, cross, dot, gltfPoint, midpoint, scale, sub, unit } from '../calibration/spatial.js'
import { clamp, radians } from '../geometry.js'
import { STRIDE } from '../model.js'
import type { Bundle, ReplayEvent, Vec } from '../model.js'
import { Replay, upperBound } from '../playback.js'
import type { Frame } from '../playback.js'
import { playerPoint, spikePoint } from './anchors.js'
import { lift, up } from './mesh.js'

export type Shot = { eye: Vec, target: Vec, forward: Vec }
export type PresetId = 'overview' | 'A' | 'B' | 'C' | 'mid'
export type CameraPreset = Shot & { id: PresetId }
export type DirectorState = Shot & {
  timeMs: number
  roundIndex: number
  focus: 'overview' | 'carrier' | 'duel' | 'spike' | 'post-plant'
  followPlayer?: number
  opponent?: number
  site?: string
  switchedAtMs: number
}
export type DirectorOptions = { map?: MapCalibration, originCm?: number, aspect?: number }

const overviewAngle = unit([-0.39, 1, -0.21])
const actionAngle = unit([-0.73, 1, -0.35])
const halfFov = Math.tan(radians(48) / 2)

function shot(target: Vec, eye: Vec): Shot {
  return { eye, target, forward: unit(sub(target, eye)) }
}

function fit(points: Vec[], target: Vec, angle: Vec, minDistance: number, aspect: number) {
  const forward = scale(angle, -1), right = unit(cross(forward, up)), vertical = cross(right, forward)
  let distance = minDistance
  for (const p of points) {
    const d = sub(p, target)
    distance = Math.max(distance, Math.max(Math.abs(dot(d, right)) / aspect,
      Math.abs(dot(d, vertical))) / (halfFov * 0.8) - dot(d, forward))
  }
  return shot(target, add(target, scale(angle, distance)))
}

/** Fit the playable footprint, excluding sky blockers and the bottoms of pits. */
export function buildCameraPresets(bundle: Bundle, options: DirectorOptions = {}): CameraPreset[] {
  const { map, originCm = 100 } = options
  const aspect = clamp(options.aspect ?? 16 / 9, 0.2, 6)
  const points: Vec[] = []
  const sites = new Map<PresetId, Vec[]>()
  for (const site of map?.sites ?? []) {
    const corners = site.plantZones.flatMap(z => z.cornersUeCm.map(gltfPoint))
    points.push(...corners)
    if (site.site) sites.set(site.site, corners)
  }
  for (const spawn of map?.spawns ?? []) points.push(gltfPoint(spawn.positionUeCm))
  for (const barrier of map?.barriers ?? []) points.push(gltfPoint(barrier.positionUeCm))
  for (const { samples: a } of bundle.tracks) {
    // A fixed sample budget for very long recordings. Also include each track's last point.
    const step = Math.max(1, Math.ceil(a.length / (STRIDE * 512))) * STRIDE
    for (let i = 0; i < a.length; i = Math.min(i + step, a.length - STRIDE)) {
      const p = gltfPoint([a[i + 1], a[i + 2], a[i + 3] - originCm])
      if (p.every(v => Math.abs(v) <= 10000)) points.push(p)
      if (i === a.length - STRIDE) break
    }
  }
  if (!points.length && map) points.push(gltfPoint(map.ueBoundsCm.min), gltfPoint(map.ueBoundsCm.max))
  if (!points.length) points.push([0, 0, 0])
  // A recording can fill gaps in a partial catalogue. Never shift a calibrated site.
  const calibrated = new Set(sites.keys())
  for (const e of bundle.events) {
    if (e.kind !== 'plant' || !e.at || (e.site !== 'A' && e.site !== 'B' && e.site !== 'C') || calibrated.has(e.site)) continue
    const site = sites.get(e.site) ?? []
    site.push(gltfPoint(e.at))
    sites.set(e.site, site)
    points.push(site.at(-1)!)
  }
  const center = (positions: Vec[]): Vec => {
    const lo: Vec = [Infinity, Infinity, Infinity], hi: Vec = [-Infinity, -Infinity, -Infinity]
    for (const p of positions) for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i])
      hi[i] = Math.max(hi[i], p[i])
    }
    const m = midpoint(lo, hi)
    const heights = positions.map(p => p[1]).sort((a, b) => a - b)
    m[1] = heights[heights.length >> 1]
    return m
  }
  const middle = center(points)
  const overview = fit(points, middle, overviewAngle, 32, aspect)
  const result: CameraPreset[] = [{ id: 'overview', ...overview }]
  for (const id of ['A', 'B', 'C'] as const) {
    const corners = sites.get(id)
    if (corners) result.push({ id, ...fit(corners, center(corners), actionAngle, 30, aspect) })
  }
  result.push({ id: 'mid', ...fit([], middle, actionAngle, 36, aspect) })
  return result
}

type Candidate = Shot & Pick<DirectorState, 'focus' | 'followPlayer' | 'opponent' | 'site'>
const key = (s: Candidate) => s.focus === 'duel' ? s.focus + '/' + [s.followPlayer, s.opponent].sort().join('/') :
  s.focus + '/' + (s.site ?? s.followPlayer ?? '')
const usable = (p: Frame['players'][number]) => p.pose && p.deadAt === undefined && p.temporary !== 'down'

export class BroadcastDirector {
  readonly presets: CameraPreset[]
  private readonly contacts: ReplayEvent[][]
  private readonly aspect: number

  constructor(private readonly replay: Replay, private readonly options: DirectorOptions = {}) {
    this.presets = buildCameraPresets(replay.data, options)
    this.aspect = clamp(options.aspect ?? 16 / 9, 0.2, 6)
    const teams = new Map(replay.data.players.map(p => [p.id, p.team]))
    this.contacts = replay.events.map((events, i) => {
      const round = replay.data.rounds[i]
      return events.filter(e => (e.kind === 'kill' || e.kind === 'damage' && (e.taken ?? e.amount ?? 0) > 0) &&
        !e.estimate && e.p && e.target && e.p !== e.target && e.t >= (round.live ?? round.start) &&
        e.t <= (round.post ?? round.end) && (!teams.get(e.p) || teams.get(e.p) !== teams.get(e.target)))
    })
  }

  private duel(frame: Frame, previous?: DirectorState): Candidate | undefined {
    const events = this.contacts[frame.index]
    let chosen: Candidate | undefined, best = -Infinity
    const start = upperBound(events, frame.t - 1550)
    for (let i = start; i < events.length && events[i].t <= frame.t + 1200 && i - start < 256; i++) {
      const e = events[i], delta = e.t - frame.t, kill = e.kind === 'kill'
      if (!kill && (delta > 550 || delta < -800)) continue
      const shooter = frame.players.find(p => p.id === e.p), victim = frame.players.find(p => p.id === e.target)
      if (!shooter || !victim) continue
      const held = previous?.focus === 'duel' &&
        (previous.followPlayer === e.p && previous.opponent === e.target ||
         previous.followPlayer === e.target && previous.opponent === e.p)
      const lock = held && frame.t - previous.switchedAtMs < 1450
      const score = (kill ? 6 : 3) + (lock ? 10 : held ? 1.25 : 0) - Math.abs(delta) / 450
      if (score <= best) continue
      const { originCm = 100 } = this.options
      let a = playerPoint(shooter, 1, originCm), b = playerPoint(victim, 1, originCm)
      if (!a || !b) {
        const { from, to } = this.replay.engagement(e)
        if (!a && from) a = lift(gltfPoint(from), 1 - originCm / 100)
        if (!b && to) b = lift(gltfPoint(to), 1 - originCm / 100)
      }
      if (!a || !b) continue
      const preferTarget = held && previous.followPlayer === e.target && usable(victim)
      const follow = preferTarget || !usable(shooter) && usable(victim) ? victim : shooter
      const target = midpoint(a, b)
      // Include ground rings and the top of each badge. Fitting only the two capsule pivots
      // can put the near player's feet behind the HUD in a shallow, wide-angle shot.
      const pose = fit([lift(a, -1.35), lift(a, 1.6), lift(b, -1.35), lift(b, 1.6)],
        target, actionAngle, 19, this.aspect)
      chosen = { ...pose, focus: 'duel', followPlayer: usable(follow) ? follow.id : undefined,
        opponent: follow.id === e.p ? e.target : e.p }
      best = score
    }
    return chosen
  }

  private choose(frame: Frame, previous?: DirectorState): Candidate {
    const { spike, phase } = frame, { map, originCm } = this.options
    const overview: Candidate = { ...this.presets[0], focus: 'overview' }
    if (phase === 'BUY') return overview
    if (spike && (spike.plantedAt !== undefined || spike.status === 'planting')) {
      const site = (map && spike.at && findSiteForPlant(map, spike.at)?.site) ?? spike.site
      const point = spikePoint(frame, originCm) ?? this.presets.find(p => p.id === site)?.target
      if (point) {
        const target = lift(point, 0.65)
        return { ...fit([], target, actionAngle, 24, this.aspect), site,
          focus: spike.status === 'planting' ? 'spike' : 'post-plant' }
      }
    }
    if (phase === 'POST-ROUND') return overview
    const combat = this.duel(frame, previous)
    if (combat) return combat
    const carrier = frame.players.find(p => p.carrier && usable(p))
    if (carrier) {
      const target = playerPoint(carrier, 0.85, originCm)!
      return { ...fit([], target, actionAngle, 18, this.aspect), focus: 'carrier', followPlayer: carrier.id }
    }
    const dropped = spikePoint(frame, originCm)
    if (dropped) return { ...fit([], lift(dropped, 0.4), actionAngle, 21, this.aspect), focus: 'spike' }
    return overview
  }

  at(frame: Frame, previous?: DirectorState): DirectorState {
    const dt = previous ? frame.t - previous.timeMs : 0
    if (previous && (frame.index !== previous.roundIndex || dt < 0 || dt > 1200)) previous = undefined
    if (previous && dt === 0) return previous
    const goal = this.choose(frame, previous)
    const switchedAtMs = previous && key(previous) === key(goal) ? previous.switchedAtMs : frame.t
    let view: Shot = goal
    if (previous) {
      // Replay-time exponential tracking has the same response at 30 and 144 fps.
      const factor = 1 - Math.exp(-dt / (goal.focus === 'carrier' ? 185 : 295))
      const blend = (from: Vec, to: Vec) => add(from, scale(sub(to, from), factor))
      view = shot(blend(previous.target, goal.target), blend(previous.eye, goal.eye))
    }
    return { eye: view.eye, target: view.target, forward: view.forward, focus: goal.focus,
      followPlayer: goal.followPlayer, opponent: goal.opponent, site: goal.site,
      timeMs: frame.t, roundIndex: frame.index, switchedAtMs }
  }
}

const cache = new WeakMap<Bundle, { replay: Replay, options: DirectorOptions, director: BroadcastDirector }>()

/** Convenience for consumers that don't already own a Replay. Reuse the indexed director during playback. */
export function chooseDirectorTarget(bundle: Bundle, timeMs: number, prevState?: DirectorState,
                                     options: DirectorOptions = {}): DirectorState {
  let entry = cache.get(bundle)
  if (!entry || entry.options.map !== options.map || entry.options.originCm !== options.originCm ||
      entry.options.aspect !== options.aspect) {
    const replay = entry?.replay ?? new Replay(bundle)
    entry = { replay, options: { ...options }, director: new BroadcastDirector(replay, options) }
    cache.set(bundle, entry)
  }
  return entry.director.at(entry.replay.frame(timeMs), prevState)
}
