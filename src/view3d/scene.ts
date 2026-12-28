/** Build tactical geometry from the very same Frame as the HUD, including on reverse seeks. */
import { eventReference } from '../calibration/ability-specs.js'
import { headshot } from '../descriptions.js'
import { clamp } from '../geometry.js'
import { side } from '../model.js'
import type { Point, ReplayEvent, Vec } from '../model.js'
import { positionAt } from '../motion.js'
import { color } from '../paint.js'
import type { Frame, PlayerFrame, Replay } from '../playback.js'
import { defuseFraction } from '../spike.js'
import { lineInstances } from '../tactical3d/mesh.js'
import type { TacticalFrame } from '../tactical3d/index.js'
import type { Capsule } from './camera.js'
import { add, axes, cross, multiply, position, scale, sub, transform, ueForward, uePoint, ueToGltf, unit } from './coords3d.js'
import type { Mat4 } from './coords3d.js'
import type { Rgba } from './glb.js'
import { triangulate } from './surfaces.js'

export type Shape = 'capsule' | 'sphere' | 'disc' | 'wall' | 'triangle'
export type Instance = { shape: Shape, matrix: Mat4, tint: Rgba }
export type Badge = { player: PlayerFrame, head: Vec, foot: Vec, tint: string }
export type SceneOptions = {
  matrix?: Mat4
  originCm?: number
  floor: number
  fallback: boolean
  selected?: number
  pov?: number
  sightlines: boolean
  reducedMotion?: boolean
  spotlight?: ReplayEvent
  tactical?: TacticalFrame
}
const raise = ([x, y, z]: Vec, height: number): Vec => [x, y, z + height]
const rgb = (hex: string, alpha = 1): Rgba => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, alpha]
}
const faded = (c: Rgba, alpha: number): Rgba => [c[0], c[1], c[2], c[3] * alpha]
const tau = 2 * Math.PI
const segments = 48
const circle = Array.from({ length: segments + 1 }, (_, i) => [Math.cos(i * tau / segments), Math.sin(i * tau / segments)])
const gold = rgb('#ffce62'), smoke = rgb('#a9b1ff'), fire = rgb('#ff9952'), trap = rgb('#ff90d1')
const mint = rgb('#5df5cc'), white = rgb('#f4fbff')

export class TacticalScene {
  readonly objects: Instance[] = []
  readonly badges: Badge[] = []
  readonly players: Capsule[] = []
  readonly effects: { event: ReplayEvent, at: Vec }[] = []
  spike?: Vec
  tactical?: TacticalFrame
  // Two world points, color and width in CSS pixels per screen-space line instance.
  lines = new Float32Array(11 * 1024)
  lineCount = 0
  private matrix: Mat4 = ueToGltf

  build(replay: Replay, frame: Frame, options: SceneOptions) {
    this.matrix = options.matrix ?? ueToGltf
    this.objects.length = this.badges.length = this.players.length = this.effects.length = this.lineCount = 0
    this.spike = undefined
    this.tactical = options.tactical
    for (const player of frame.players) this.player(player, frame, options)
    if (this.tactical) {
      // Keep the capsule rings and death markers. All other geometry and HUD
      // anchors share a single tactical build of the unmodified playback frame.
      const { lines } = this.tactical
      const count = lines.indices.length / 2
      this.reserveLines(this.lineCount + count)
      lineInstances(lines, this.lines.subarray(this.lineCount * 11))
      this.lineCount += count
      return this
    }
    this.objective(frame, options)
    for (const e of frame.flashes) this.combat(replay, frame, e, options)
    for (const e of frame.effects) this.effect(e, frame, options.floor)
    return this
  }

  private mesh(shape: Shape, m: Mat4, tint: Rgba) {
    if (this.objects.length < 8192) this.objects.push({ shape, matrix: multiply(this.matrix, m), tint })
  }

  private body(shape: Shape, at: Vec, r: number, tint: Rgba, height = r) {
    this.mesh(shape, axes([r, 0, 0], [0, 0, height], [0, -r, 0], at), tint)
  }

  private triangle(a: Vec, b: Vec, c: Vec, tint: Rgba) {
    const x = sub(b, a), y = sub(c, a)
    this.mesh('triangle', axes(x, y, unit(cross(x, y)), a), tint)
  }

  private reserveLines(count: number) {
    if (count * 11 <= this.lines.length) return
    const old = this.lines
    this.lines = new Float32Array(Math.max(count * 11, old.length * 2))
    this.lines.set(old)
  }

  private line(from: Vec, to: Vec, tint: Rgba, width = 1.6) {
    if (this.lineCount >= 32768) return
    this.reserveLines(this.lineCount + 1)
    const at = this.lineCount++ * 11
    this.lines.set(uePoint(from, this.matrix), at)
    this.lines.set(uePoint(to, this.matrix), at + 3)
    this.lines.set(tint, at + 6)
    this.lines[at + 10] = width
  }

  private ring([x, y, z]: Vec, radius: number, tint: Rgba, dashed = false, fraction = 1, width = 1.6) {
    let last: Vec = [x + radius, y, z]
    const count = clamp(fraction, 0, 1) * segments
    for (let i = 1; i <= Math.ceil(count); i++) {
      const angle = count * tau / segments
      const [u, v] = i > count ? [Math.cos(angle), Math.sin(angle)] : circle[i]
      const next: Vec = [x + u * radius, y + v * radius, z]
      if (!dashed || i % 2) this.line(last, next, tint, width)
      last = next
    }
  }

  private player(p: PlayerFrame, frame: Frame, options: SceneOptions) {
    if (p.id === options.pov) return
    const pivot = options.originCm ?? 0
    const at = p.deathPosition ? raise(p.deathPosition, -pivot) : p.deadAt === undefined && p.pose && position(p.pose, -pivot)
    if (!at) return
    const tint = color(side(p.team, frame.round)), team = rgb(tint)
    const foot = uePoint(at, this.matrix), selected = p.id === options.selected
    const height = p.deadAt !== undefined ? 12 : p.temporary === 'down' ? 72 : 180
    this.badges.push({ player: p, head: uePoint(raise(at, height), this.matrix), foot, tint })
    if (p.deadAt !== undefined) {
      const mark = raise(at, 10)
      for (const d of [-1, 1]) this.line(add(mark, [-48, -48 * d, 0]), add(mark, [48, 48 * d, 0]), team, 3.8)
      this.ring(mark, 78, faded(team, 0.56))
      return
    }
    if (!p.pose) return
    const radius = Math.hypot(...transform(this.matrix, [40, 0, 0], 0))
    this.players.push({ id: p.id, radius, a: uePoint(raise(at, 40 * height / 180), this.matrix),
      b: uePoint(raise(at, 140 * height / 180), this.matrix) })
    this.body('capsule', at, 100, team, 100 * height / 180)
    this.ring(raise(at, 5), 73, team, false, 1, 2)
    if (selected || p.blind) this.ring(raise(at, 7), 99, white, p.blind, 1, 2.5)
    if (options.fallback && at[2] > options.floor + 15) {
      const below: Vec = [at[0], at[1], options.floor]
      this.line(below, at, faded(team, 0.8), 2)
      this.ring(below, 52, faded(team, 0.65))
    }
    if (p.temporary === 'down' || !options.sightlines || this.tactical) return
    const { yaw, pitch } = p.pose, eye = position(p.pose, 165 - pivot)
    const length = selected ? 1700 : 1000
    const aim = add(eye, scale(ueForward(yaw, pitch), length))
    this.line(eye, aim, faded(team, selected ? 1 : 0.72), selected ? 2.3 : 1.6)
    const lateral = scale(ueForward(yaw + 90, 0), length * 0.22)
    const up = scale(ueForward(yaw, pitch + 90), length * 0.105)
    const corners = [add(aim, add(lateral, up)), add(aim, sub(up, lateral)),
      sub(aim, add(lateral, up)), add(aim, sub(lateral, up))]
    for (let i = 0; i < 4; i++) this.triangle(eye, corners[i], corners[(i + 1) % 4], faded(team, selected ? 0.16 : 0.09))
  }

  private effect(e: ReplayEvent, frame: Frame, floor: number) {
    if (e.emptyPatch || e.targeting || e.kind === 'blind' || e.kind === 'ultimate' || e.kind === 'ability' && !e.summon) return
    const at = positionAt(e, frame.t)
    const z = at?.[2] ?? floor
    const point = ([x, y]: Point): Vec => [x, y, z]
    const radius = e.radius ?? e.referenceRadius ??
      eventReference(e, e.effectAgent ?? frame.players.find(p => p.id === e.p)?.agent ?? undefined)?.radiusCm
    const fade = e.fadeAt !== undefined && e.end !== undefined ?
      clamp((e.end - frame.t) / Math.max(1, e.end - e.fadeAt), 0, 1) : 1
    if (e.kind === 'wall') {
      const segments = e.segments?.filter(s => s.t <= frame.t && frame.t < (s.end ?? Infinity))
      const points = e.points?.filter((_, i) => !e.times || e.times[i] <= frame.t) ?? []
      const lines = segments?.map(s => s.points) ?? [points]
      for (const line of lines) for (let i = 1; i < line.length && this.objects.length < 8192; i++) {
        const a = point(line[i - 1]), b = point(line[i])
        const d = sub(b, a), depth = scale(unit([d[1], -d[0], 0]), segments ? 115 : 12)
        const height = segments ? 210 : 330
        this.mesh('wall', axes(d, [0, 0, height], depth, a), faded(mint, e.wallPath ? 0.13 : segments ? 0.66 : 0.38))
        this.line(a, b, mint, 2)
        this.line(raise(a, height), raise(b, height), faded(white, e.estimate ? 0.45 : 0.9), 2)
        this.line(a, raise(a, height), mint)
        this.line(b, raise(b, height), mint)
      }
      if (!segments && !points.length && at && !e.times) this.beacon(at, mint)
      return
    }
    if (e.kind === 'trap' && e.points?.length === 2) {
      const [a, b] = e.points.map(point)
      this.line(a, b, faded(trap, 0.35), 6)
      this.line(a, b, trap, 2.5)
      for (const p of [a, b]) this.body('sphere', p, 24, trap)
      this.effects.push({ event: e, at: uePoint(scale(add(a, b), 0.5), this.matrix) })
      return
    }
    if (e.kind === 'cells') {
      for (const p of e.points ?? []) {
        if (this.objects.length >= 8192) break
        this.body('disc', point(p), 92, faded(mint, 0.37))
      }
      return
    }
    if ((e.kind === 'patch' || e.kind === 'ground') && e.points && e.points.length >= 3) {
      const points = e.points
      for (const [a, b, c] of triangulate(points)) this.triangle(point(a), point(b), point(c), faded(fire, 0.48 * fade))
      for (let i = 0; i < points.length && this.lineCount < 32768; i++) {
        this.line(point(points[i]), point(points[(i + 1) % points.length]), fire)
      }
      return
    }
    if (!at) return
    const tint = faded(e.kind === 'smoke' ? smoke : e.kind === 'ground' ? fire : trap, fade)
    if (radius) {
      if (e.kind === 'smoke') this.body('sphere', at, radius, faded(tint, 0.32))
      else this.body('disc', at, radius, faded(tint, e.kind === 'ground' ? 0.27 : 0.14))
      this.ring(at, radius, tint, !e.radius, 1, 2.1)
    }
    if (!radius || e.kind === 'trap' || e.summon) this.beacon(at, tint)
    this.effects.push({ event: e, at: uePoint(raise(at, e.kind === 'smoke' && radius ? radius : 80), this.matrix) })
  }

  private beacon(at: Vec, tint: Rgba) {
    this.line(at, raise(at, 64), tint, 2.4)
    this.body('sphere', raise(at, 64), 19, tint)
  }

  private objective(frame: Frame, options: SceneOptions) {
    const s = frame.spike
    if (!s) return
    const carrier = !s.carrierProxy && frame.players.find(p => p.carrier && p.deadAt === undefined)
    if (carrier && carrier.id === options.pov) return
    const at = s.at ?? (carrier && carrier.pose && position(carrier.pose, -(options.originCm ?? 0)))
    if (!at) return
    const tint = s.status === 'defused' ? mint : gold
    const planted = frame.phase === 'POST-PLANT' && (s.status === 'planted' || s.status === 'defusing')
    const pulse = options.reducedMotion ? 0 : frame.t % 1200 / 1200
    const top = raise(at, carrier ? 205 : 155)
    this.spike = uePoint(top, this.matrix)
    this.line(at, top, faded(tint, 0.26), 8)
    this.line(at, top, tint, 3)
    this.body('sphere', top, 22 + 8 * pulse, tint)
    this.ring(at, 76, tint, false, 1, 2.5)
    if (planted) {
      this.ring(at, 100 + pulse * 250, faded(tint, 1 - pulse), false, 1, 2.4)
      if (s.duration && s.seconds !== undefined) this.ring(at, 210, tint, false, frame.clock / 1000 / s.duration, 3)
      const fraction = defuseFraction(s)
      if (fraction || s.status === 'defusing') this.ring(at, 265, mint, fraction === undefined, fraction ?? 1, 3.4)
    }
  }

  private combat(replay: Replay, frame: Frame, e: ReplayEvent, options: SceneOptions) {
    const age = frame.t - e.t
    if (e.kind === 'shot' && e.at && e.vector) {
      // No fabricated rays for missing origins. Real firing reports carry the muzzle/eye point.
      const vectors = [e.vector, ...e.extraVectors ?? []]
      const tint = faded(gold, (1 - age / 160) / Math.sqrt(vectors.length))
      for (const vector of vectors) {
        const end = add(e.at, scale(unit(vector), 1600))
        this.line(e.at, end, faded(tint, 0.22), 5)
        this.line(e.at, end, tint, 2)
      }
    } else if (e.kind === 'kill' && e.p && e.p !== e.target) {
      const { from, to } = replay.engagement(e)
      if (!from || !to) return
      const selected = e === options.spotlight, pivot = options.originCm ?? 0
      const hit = headshot(e)
      const tint = faded(hit ? gold : white, selected ? 1 : Math.sqrt(clamp(1 - age / 1900, 0, 1)))
      const eye = raise(from, 165 - pivot)
      const impact = e.at ?? raise(to, (hit ? 165 : e.hitRegion === 'legs' ? 50 : 110) - pivot)
      this.line(eye, impact, faded(tint, 0.26), 6)
      this.line(eye, impact, tint, hit || selected ? 2.8 : 1.9)
      this.body('sphere', impact, hit ? 32 : 20, tint)
    }
  }
}
