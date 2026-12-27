import { add, gltfPoint, scale, sub, unit } from '../calibration/spatial.js'
import { clamp, radians } from '../geometry.js'
import { side } from '../model.js'
import type { Team, Vec } from '../model.js'
import type { Frame, Replay } from '../playback.js'
import { defuseFraction } from '../spike.js'
import { playerPoint, spikePoint } from './anchors.js'
import { alpha, lift, tint } from './mesh.js'
import type { Batches, Color, LineWriter } from './mesh.js'

export type CombatOptions = {
  originCm?: number
  selected?: number
  pov?: number
  sightlines?: boolean
  combat?: boolean
  spike?: boolean
  /** Visual reference only. Set to zero to suppress the estimate. */
  blastRadiusM?: number
  reducedMotion?: boolean
}

const gold = tint(0xffce63), mint = tint(0x55efcd)
const teamColors = { attack: tint(0xff786e), defend: tint(0x50dfdb), unknown: tint(0xc1cfdf) }
export function teamColor(team: Team | null | undefined, frame: Frame) {
  return teamColors[side(team, frame.round)]
}

function arc(lines: LineWriter, a: Vec, b: Vec, height: number, color: Color, width: number, steps: number) {
  let last = a
  const delta = sub(b, a)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const next = lift(add(a, scale(delta, t)), 4 * height * t * (1 - t))
    lines.segment(last, next, color, width)
    last = next
  }
}

function sightlines({ lines, translucent }: Batches, frame: Frame, options: CombatOptions) {
  for (const p of frame.players) {
    if (!p.pose || p.id === options.pov || p.deadAt !== undefined || p.temporary === 'down') continue
    const eye = playerPoint(p, 1.65, options.originCm)!
    const yaw = radians(p.pose.yaw % 360), pitch = radians(p.pose.pitch % 360)
    const forward: Vec = [Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.sin(yaw) * Math.cos(pitch)]
    const selected = p.id === options.selected, distance = selected ? 16 : 9
    const target = add(eye, scale(forward, distance))
    const color = alpha(teamColor(p.team, frame), p.blind ? 0.25 : selected ? 1 : 0.74)
    lines.segment(eye, target, color, selected ? 2.6 : 1.6)
    const wing: Vec = [Math.sin(yaw) * 0.17 * distance, 0, Math.cos(yaw) * 0.17 * distance]
    translucent.triangle(eye, add(target, wing), sub(target, wing), alpha(color, selected ? 0.18 : 0.09))
    if (lines.truncated) break
  }
}

export function writeCombat(batches: Batches, replay: Replay, frame: Frame, options: CombatOptions) {
  if (options.sightlines !== false) sightlines(batches, frame, options)
  if (options.combat === false) return
  const { lines, translucent } = batches
  const pivot = options.originCm ?? 100
  for (let i = frame.flashes.length - 1; i >= 0 && !lines.truncated; i--) {
    if (frame.flashes.length - i > 256) { lines.truncated = true; break }
    const e = frame.flashes[i], age = frame.t - e.t
    if (age < 0) continue
    if (e.kind === 'shot' && e.at && e.vector && age < 160) {
      const origin = gltfPoint(e.at), vectors = [e.vector, ...e.extraVectors ?? []]
      const color = alpha(gold, (1 - age / 160) / Math.sqrt(vectors.length))
      for (const vector of vectors) {
        if (!Math.hypot(...vector)) continue
        const aim = unit(gltfPoint(vector))
        // The short tracer is a direction cue. The shot has no recorded impact distance.
        const end = add(origin, scale(aim, 16))
        lines.segment(origin, end, alpha(color, 0.28), 5)
        arc(lines, origin, end, 0.045, color, 1.8, 4)
      }
    } else if ((e.kind === 'kill' || e.kind === 'damage') && e.p && e.target && e.p !== e.target) {
      const kill = e.kind === 'kill', life = kill ? 1900 : 540
      if (age >= life) continue
      const { from, to } = replay.engagement(e)
      if (!from || !to) continue
      const start = lift(gltfPoint(from), 1.65 - pivot / 100)
      const end = e.at ? gltfPoint(e.at) : lift(gltfPoint(to), (e.head ? 1.65 : 1.05) - pivot / 100)
      const color = alpha(e.head ? gold : tint(0xfff2e6), Math.sqrt(1 - age / life) * (kill ? 1 : 0.54))
      arc(lines, start, end, kill ? Math.min(3, Math.hypot(...sub(end, start)) * 0.095) : 0, color, kill ? 2.7 : 1.6, kill ? 12 : 1)
      if (kill) translucent.sphere(end, e.head ? 0.25 : 0.15, color, false, 12)
    }
  }
}

export function writeSpike(batches: Batches, frame: Frame, options: CombatOptions, plantedAt?: number) {
  const s = frame.spike
  if (!s || options.spike === false || s.status === 'exploded') return
  const at = spikePoint(frame, options.originCm)
  if (!at) return
  const { opaque, translucent, lines } = batches
  const color = s.status === 'defused' ? mint : gold
  const pulse = options.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.cos(frame.t / 170)
  const planted = (s.status === 'planted' || s.status === 'defusing') && frame.phase === 'POST-PLANT'
  const carried = s.status === 'carried'
  const core = lift(at, carried ? (s.carrierProxy ? 0.7 : 2.07) : s.status === 'dropped' ? 1.35 : 0.53)
  if (carried) {
    if (options.pov === undefined || s.carrier !== options.pov || s.carrierProxy) {
      lines.ring(core, 0.46, color, 1, 2.5)
      lines.ring(lift(core, 0.06), 0.35, alpha(color, 0.55))
    }
  } else {
    lines.segment(at, core, color, 3)
    lines.ring(lift(at, 0.04), 0.73, alpha(color, 0.82), 1, 2)
    opaque.cylinder(lift(at, 0.04), 0.2, 0.39, color, 12)
    opaque.sphere(core, planted ? 0.23 + 0.09 * pulse : 0.19, color, false, 12)
  }
  if (s.status === 'planting') {
    const start = s.attemptStart, end = s.attemptEnd
    // A cancelled tap has an interval but gives no evidence about progress toward completion.
    const elapsed = start !== undefined && end !== undefined && end === plantedAt && end > start ?
      (frame.t - start) / (end - start) : undefined
    lines.ring(lift(at, 0.07), 1.12, color, elapsed ?? 1, 3.3, elapsed === undefined)
  }
  if (planted) {
    translucent.sphere(core, 0.4 + pulse * 0.28, alpha(color, 0.24), false, 12)
    lines.ring(lift(at, 0.06), 1.1 + pulse * 0.56, alpha(color, 0.86 - pulse * 0.47), 1, 2.6)
    if (s.duration && s.seconds !== undefined) lines.ring(lift(at, 0.09), 2.05, color, frame.clock / (1000 * s.duration), 3)
    const progress = defuseFraction(s)
    if (progress !== undefined || s.status === 'defusing') {
      lines.ring(lift(at, 0.12), 2.4, mint, progress ?? 1, 3.6, progress === undefined)
    }
    const blast = clamp(options.blastRadiusM ?? 35, 0, 100)
    if (blast > 0) {
      translucent.sphere(at, blast, alpha(color, 0.055), true, 48)
      lines.ring(lift(at, 0.05), blast, alpha(color, 0.54), 1, 1.8, true)
    }
  }
  return { at, core, status: s.status }
}
