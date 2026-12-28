import { eventReference, resolveAbilitySpec } from '../calibration/ability-specs.js'
import type { AbilityKind, AbilitySpec, AbilitySpecs } from '../calibration/ability-specs.js'
import { add, cross, gltfPoint, midpoint, scale, sub, unit } from '../calibration/spatial.js'
import { clamp } from '../geometry.js'
import type { Point, ReplayEvent, Vec } from '../model.js'
import { positionAt, sampleAfter } from '../motion.js'
import { labelFor } from '../names.js'
import { objective } from '../playback.js'
import type { Frame, Replay } from '../playback.js'
import { playerPoint } from './anchors.js'
import { teamColor, writeCombat, writeSpike } from './combat.js'
import type { CombatOptions } from './combat.js'
import type { FloorSampler } from './grounding.js'
import { alpha, Batches, lift, tint, up } from './mesh.js'
import type { Color } from './mesh.js'

export type AbilityOptions = CombatOptions & {
  specs?: AbilitySpecs
  /** Optional identity from a richer importer. Plain v1 events generally have no class token. */
  classFor?: (event: ReplayEvent) => string | undefined
  effects?: boolean
  eye?: Vec
  smokeShape?: 'sphere' | 'dome'
  floorCm?: number
  /** Ground height under XY-only geometry. All three arguments and the result are UE centimetres. */
  floorAt?: FloorSampler
}
export type EffectAnchor = {
  event: ReplayEvent
  kind: AbilityKind
  at: Vec
  color: Color
  remainingMs?: number
  radiusM: number
  radiusSource: 'observed' | 'reference' | 'extracted' | 'fallback'
  spec: AbilitySpec
}

const colors: Record<AbilityKind, Color> = {
  smoke: tint(0xa7a9ff), wall: tint(0x50ecca), molly: tint(0xff9046), recon: tint(0x72daff),
  trap: tint(0xff83d8), flash: tint(0xfff5c6), ult: tint(0xffcb68), projectile: tint(0xcddcff),
}
const agentColors = new Map<string, Color>([
  ['Viper', tint(0x82ed59)], ['Harbor', tint(0x51d4eb)], ['Sage', tint(0x76f1df)], ['Phoenix', tint(0xff913d)],
  ['Neon', tint(0x5d9aff)], ['Iso', tint(0xa58bff)], ['Deadlock', tint(0xaff5ff)], ['Brimstone', tint(0xf9b575)],
  ['Omen', tint(0x908aff)], ['Clove', tint(0xeaa1ff)], ['Astra', tint(0xb390ff)], ['Jett', tint(0x95dcff)],
])

function effectColor(kind: AbilityKind, agent: string, team: Color, fade: number): Color {
  const base = agentColors.get(agent) ?? colors[kind]
  return [0.76 * base[0] + 0.24 * team[0], 0.76 * base[1] + 0.24 * team[1], 0.76 * base[2] + 0.24 * team[2], fade]
}

function extent(e: ReplayEvent, spec: AbilitySpec, keyedRadius?: number): Pick<EffectAnchor, 'radiusM' | 'radiusSource'> {
  if (e.radius !== undefined) return { radiusM: e.radius / 100, radiusSource: 'observed' }
  if (spec.extractedFields.includes('radiusCm')) return { radiusM: spec.radiusM, radiusSource: 'extracted' }
  const reference = e.referenceRadius ?? keyedRadius
  if (reference !== undefined) return { radiusM: reference / 100, radiusSource: 'reference' }
  return { radiusM: spec.radiusM, radiusSource: 'fallback' }
}

function ground(options: AbilityOptions, [x, y]: Point, z: number) {
  const elevation = options.floorAt?.(x, y, z)
  return gltfPoint([x, y, elevation !== undefined && Number.isFinite(elevation) ? elevation : z])
}

function wallMesh(b: Batches, e: ReplayEvent, time: number, z: number, spec: AbilitySpec, color: Color, opts: AbilityOptions) {
  const height = spec.heightM, centerline = e.wallPath === 'centerline'
  const strength = e.wallPath === 'planned' ? 0.16 : centerline ? 0.26 : e.segments ? 0.68 : 0.4
  let anchor: Vec | undefined, count = 0
  function segment(from: Point, to: Point) {
    const a = ground(opts, from, z), end = ground(opts, to, z)
    const horizontal = cross(sub(end, a), up)
    if (Math.hypot(...horizontal) < 1e-5) return
    const normal = unit(horizontal)
    for (const offset of centerline ? [-spec.widthM / 2, spec.widthM / 2] : [0]) {
      const d = scale(normal, offset), p = add(a, d), q = add(end, d)
      b.translucent.wall(p, q, height, spec.thicknessM, alpha(color, strength))
      b.lines.segment(lift(p, height), lift(q, height), color, 2)
      b.lines.segment(p, q, alpha(color, 0.67))
      if (e.segments || !count) b.lines.segment(p, lift(p, height), alpha(color, 0.76))
      if (e.segments) b.lines.segment(q, lift(q, height), alpha(color, 0.76))
    }
    const mid = lift(midpoint(a, end), height)
    anchor = anchor ? add(anchor, scale(sub(mid, anchor), 1 / (count + 1))) : mid
    count++
  }
  if (e.segments) {
    for (let i = 0; i < e.segments.length; i++) {
      if (i >= 512) { b.translucent.truncated = true; break }
      const s = e.segments[i]
      if (s.t <= time && time < (s.end ?? Infinity)) segment(...s.points)
    }
  } else if (e.points) {
    let last: Point | undefined
    for (let i = 0; i < e.points.length; i++) {
      if (i >= 512) { b.translucent.truncated = true; break }
      if (e.times && e.times[i] > time) continue
      if (last) segment(last, e.points[i])
      last = e.points[i]
    }
  }
  return anchor
}

function tether(b: Batches, a: Vec, end: Vec, color: Color) {
  b.lines.segment(a, end, color, 2.6)
  b.translucent.sphere(a, 0.12, color, false, 12)
  b.translucent.sphere(end, 0.12, color, false, 12)
  const perpendicular = scale(unit(cross(sub(end, a), up)), 0.035)
  b.translucent.quad(sub(a, perpendicular), add(a, perpendicular), add(end, perpendicular), sub(end, perpendicular), color)
  b.translucent.quad(lift(a, -0.035), lift(a, 0.035), lift(end, 0.035), lift(end, -0.035), color)
  return midpoint(a, end)
}

/** Each quad connects two past observations. Break ribbons at gaps and teleports. */
function ribbon(b: Batches, e: ReplayEvent, time: number, color: Color, eye?: Vec) {
  const motion = e.motion
  if (!motion) return
  const end = sampleAfter(motion, time, 4)
  const first = Math.max(0, sampleAfter(motion, time - 720, 4) - 4, end - 64 * 4)
  let last = first === 0 && e.at ? gltfPoint(e.at) : undefined, previous = e.t
  for (let i = first; i < end; i += 4) {
    const t = motion[i], point = gltfPoint([motion[i + 1], motion[i + 2], motion[i + 3]])
    if (last && t > time - 720 && t > previous && t - previous < 500) {
      const delta = sub(point, last)
      const distance = Math.hypot(...delta)
      if (distance > 0.001 && distance <= 0.14 * (t - previous)) {
        let normal = cross(delta, eye ? sub(eye, last) : up)
        if (Math.hypot(...normal) < 1e-6) normal = cross(delta, Math.abs(delta[0]) < 0.9 * distance ? [1, 0, 0] : up)
        const width = scale(unit(normal), 0.065)
        const fade = (t: number) => alpha(color, 1 - (time - t) / 720)
        b.translucent.quad(sub(last, width), add(last, width), add(point, width), sub(point, width), fade(previous), fade(t))
        b.lines.segment(last, point, fade(t), 1.8)
      }
    }
    last = point
    previous = t
  }
}

// Hulls are measured XY outlines. Do not fill across concave or blocked parts of a patch.
function footprint(b: Batches, e: ReplayEvent, z: number, color: Color, opts: AbilityOptions) {
  if (!e.points?.length) return
  const cells = e.kind === 'cells'
  if (e.points.length > 512) b.translucent.truncated = true
  const points = e.points.slice(0, 512).map(p => lift(ground(opts, p, z), 0.045))
  let center: Vec = [0, 0, 0]
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    center = add(center, scale(p, 1 / points.length))
    if (cells) b.translucent.cylinder(p, 0.92, 0.08, alpha(color, 0.2), 12)
    else if (i || points.length === e.points.length) b.lines.segment(points.at(i - 1)!, p, alpha(color, 0.78))
  }
  return center
}

function placedEffects(b: Batches, frame: Frame, opts: AbilityOptions) {
  const anchors: EffectAnchor[] = []
  let insideSmoke: Color | undefined
  const players = new Map(frame.players.map(p => [p.id, p]))
  const { lines, translucent } = b
  if (opts.effects === false) return { anchors, insideSmoke }
  for (let i = frame.effects.length - 1; i >= 0; i--) {
    if (frame.effects.length - i > 512 || translucent.truncated) { translucent.truncated = true; break }
    const e = frame.effects[i], t = frame.t
    if (e.emptyPatch || e.targeting || e.t > t || t >= (e.end ?? e.t + 750)) continue
    const caster = e.p ? players.get(e.p) : undefined
    const source = e.effectAgent ?? caster?.agent ?? ''
    const reference = eventReference(e, source)
    const agent = reference?.agent ?? labelFor('agents', source)
    const className = opts.classFor?.(e) ?? reference?.className
    // In v1 the placed sonar bolt and reveal source use the generic summon flag. Their cast
    // markers lack that flag, and mobile scout actors occupy a different inventory slot.
    const actorKind = e.summon && e.slot === 5 && (agent === 'Sova' || agent === 'Fade') ? 'recon' : undefined
    const spec = resolveAbilitySpec(opts.specs, { kind: e.kind, actorKind, className, agent, slot: e.slot })
    const kind = spec.kind
    const remainingMs = e.end === undefined ? undefined : e.end - t
    const remaining = remainingMs ?? e.t + 750 - t
    const fraction = remaining / Math.max(1, (e.end ?? e.t + 750) - e.t)
    const fade = e.fadeAt === undefined ? 300 : Math.max(1, (e.end ?? e.t + 750) - e.fadeAt)
    const color = effectColor(kind, agent, teamColor(caster?.team, frame), clamp(remaining / fade, 0, 1))
    const at = positionAt(e, t), z = at?.[2] ?? opts.floorCm ?? 0
    let point = at && gltfPoint(at)
    const radius = extent(e, spec, reference?.radiusCm), r = radius.radiusM, dashed = radius.radiusSource !== 'observed'
    // Travel is independent of shape. Moving smokes and deployed scouts also
    // carry observed trajectories. Targeting cursors were excluded above.
    if (e.motion) ribbon(b, e, t, color, opts.eye)
    if (e.kind === 'patch' || e.kind === 'cells') {
      footprint(b, e, z, color, opts)
      continue // Fragment lifetimes are not individual ability timers.
    }
    if (kind === 'wall') {
      const wall = wallMesh(b, e, t, z, spec, color, opts)
      if (wall) point = wall
      else if (e.segments || e.points?.length || !point) continue
      else translucent.sphere(point, 0.22, color, false, 12)
    } else if (kind === 'trap' && e.points?.length === 2) {
      const [a, end] = e.points.map(p => at ? gltfPoint([p[0], p[1], z]) : ground(opts, p, z))
      point = tether(b, a, end, color)
    } else if (kind === 'flash') {
      const target = players.get(e.target ?? e.p ?? -1)
      point = target && target.deadAt === undefined ? playerPoint(target, 1.65, opts.originCm) ?? point : point
      if (!point) continue
      // Blind records identify victims. Their halo never implies an area of effect.
      lines.ring(point, 0.37, color, fraction, 2.2)
      translucent.sphere(point, 0.27, alpha(color, 0.38), false, 12)
    } else {
      if (!point && (kind === 'ult' || e.kind === 'ability') && caster && caster.deadAt === undefined) {
        point = playerPoint(caster, 1.85, opts.originCm)
      }
      if (!point) continue
      if (kind === 'smoke') {
        const dome = opts.smokeShape === 'dome'
        const inside = opts.eye && (!dome || opts.eye[1] >= point[1]) && Math.hypot(...sub(opts.eye, point)) <= r
        if (inside) insideSmoke = alpha(color, 0.22)
        translucent.sphere(point, r, alpha(color, inside ? 0.13 : 0.45), dome)
        const base = at && opts.floorAt ? lift(ground(opts, [at[0], at[1]], z), 0.05) : point
        lines.ring(base, r, alpha(color, 0.78), 1, 1.7, dashed)
        if (remainingMs !== undefined) lines.ring(lift(base, 0.04), r + 0.09, color, fraction, 2.7)
        point = lift(point, r)
      } else if (kind === 'molly' || (kind === 'ult' && e.kind === 'ground')) {
        const base = lift(point, 0.035)
        translucent.cylinder(base, r, spec.heightM, alpha(color, e.active === false ? 0.08 : 0.24))
        lines.ring(lift(base, spec.heightM), r, color, 1, 1.8, dashed)
        if (spec.innerRadiusM > 0 && spec.innerRadiusM < r) lines.ring(base, spec.innerRadiusM, alpha(color, 0.58), 1, 1, true)
        point = lift(base, spec.heightM)
      } else if (kind === 'recon') {
        const phase = opts.reducedMotion ? 0.7 : ((t - e.t) % 1600) / 1600
        lines.ring(point, r, alpha(color, 0.55), 1, 1.6, true)
        lines.ring(point, r * phase, alpha(color, 1 - phase), 1, 2.5)
        translucent.sphere(point, 0.2, color, false, 12)
      } else {
        const marker = kind === 'trap' ? 0.19 : kind === 'ult' ? 0.36 : 0.14
        translucent.sphere(point, marker, color, false, 12)
        if (e.radius || e.referenceRadius || kind === 'trap' && spec.extractedFields.includes('radiusCm')) {
          lines.ring(point, r, alpha(color, 0.8), 1, 1.5, dashed)
        }
      }
    }
    anchors.push({ event: e, at: point, color, kind, spec, ...radius, remainingMs })
  }
  return { anchors, insideSmoke }
}

export function writeAbilityGeometry(batches: Batches, replay: Replay, frame: Frame, options: AbilityOptions,
                                     otherMotion: readonly ReplayEvent[] = []) {
  const spike = writeSpike(batches, frame, options, replay.plants[frame.index]?.t)
  writeCombat(batches, replay, frame, options)
  for (const e of otherMotion) {
    if (e.t > frame.t || batches.lines.truncated || batches.translucent.truncated) break
    if (e.end !== undefined && frame.t >= e.end) continue
    const isSpike = objective.has(e.kind)
    if (isSpike ? options.spike === false : options.effects === false) continue
    ribbon(batches, e, frame.t, isSpike ? colors.ult : colors.projectile, options.eye)
  }
  return { spike, ...placedEffects(batches, frame, options) }
}

export function buildAbilityGeometry(replay: Replay, frame: Frame, options: AbilityOptions = {}) {
  const batches = new Batches()
  const annotations = writeAbilityGeometry(batches, replay, frame, options)
  return { ...batches.view(), ...annotations }
}
