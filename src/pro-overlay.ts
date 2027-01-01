import type { Board } from './board.js'
import { apply, radians } from './geometry.js'
import type { Matrix } from './geometry.js'
import { side } from './model.js'
import type { Bundle, Point, ReplayEvent } from './model.js'
import { positionAt } from './motion.js'
import { color, TAU, xyz } from './paint.js'
import type { Frame, Replay } from './playback.js'
import { resolveSpecRadius } from './spec-radius.js'
import { upperBound } from './time.js'

export type Scope = 'all' | 'selected' | 'attack' | 'defend'
type Cover = { circles: { x: number, y: number, r: number }[], lines: [Point, Point][] }

/** Use the same elapsed geometry, including independent segment lifetimes, as the effects pass. */
export function coverAt(events: ReplayEvent[], t: number, data: Bundle): Cover {
  const cover: Cover = { circles: [], lines: [] }
  for (const e of events) {
    if (t < e.t || t >= (e.end ?? e.t + 750) || e.active === false) continue
    if (e.kind === 'smoke') {
      const at = positionAt(e, t), r = resolveSpecRadius(e, data)?.radius
      if (at && r) cover.circles.push({ x: at[0], y: at[1], r })
    } else if (e.kind === 'wall') {
      if (e.segments) {
        for (const s of e.segments) if (s.t <= t && t < (s.end ?? Infinity)) cover.lines.push(s.points)
      } else if (e.points && e.wallPath !== 'planned') {
        let previous: Point | undefined
        for (let i = 0; i < e.points.length; i++) {
          if (e.times && e.times[i] > t) continue
          if (previous) cover.lines.push([previous, e.points[i]])
          previous = e.points[i]
        }
      }
    }
  }
  return cover
}

/** Unit direction in world XY. A smoke containing the observer blocks the entire fan. */
export function rayDistance(x: number, y: number, dx: number, dy: number, cover: Cover, limit = 2500) {
  for (const c of cover.circles) {
    const u = c.x - x, v = c.y - y, b = u * dx + v * dy
    const d = u * u + v * v - c.r * c.r
    if (d < 0) return 0
    if (b <= 0 || b * b < d) continue
    limit = Math.min(limit, b - Math.sqrt(b * b - d))
  }
  for (const [a, b] of cover.lines) {
    const sx = b[0] - a[0], sy = b[1] - a[1], det = dx * sy - dy * sx
    const u = a[0] - x, v = a[1] - y
    if (Math.abs(det) < 1e-8) {
      if (Math.abs(u * dy - v * dx) < 1e-8) {
        const first = u * dx + v * dy, last = first + sx * dx + sy * dy
        if (Math.max(first, last) >= 0) limit = Math.min(limit, Math.max(0, Math.min(first, last)))
      }
      continue
    }
    const along = (u * dy - v * dx) / det
    if (along < 0 || along > 1) continue
    const distance = (u * sy - v * sx) / det
    if (distance >= 0) limit = Math.min(limit, distance)
  }
  return limit
}

const soundRange = {
  shot: 3000, footsteps: 1450, planting: 1400, plant: 2200, defusing: 1400, defuse: 2200,
  explode: 3500, ability: 1500, ultimate: 2500, ground: 1500, smoke: 1250, wall: 1400, trap: 1000,
}
export function pulse(age: number, range: number, still = false) {
  if (age < 0 || age >= 900) return
  const f = age / 900
  return { radius: range * (still ? 1 : 0.06 + 0.94 * f), alpha: 0.7 * (1 - f) }
}

// Index on first use per round. A measured projectile's last position gives an
// approximate impact cue. Target selections and predicted flights are silent.
const soundCache = new WeakMap<ReplayEvent[], ReplayEvent[]>()
function soundEvents(rows: ReplayEvent[]) {
  const cached = soundCache.get(rows)
  if (cached) return cached
  const events: ReplayEvent[] = []
  for (const e of rows) {
    if (!Object.hasOwn(soundRange, e.kind) || e.active === false || e.targeting || e.emptyPatch) continue
    if (e.projectile && e.estimate) continue
    events.push(e)
    if (e.projectile && e.end && e.motion?.length) {
      events.push({ kind: 'ability', p: e.p, t: e.end, at: positionAt(e, e.end) })
    }
  }
  events.sort((a, b) => a.t - b.t)
  soundCache.set(rows, events)
  return events
}

export function soundsAt(frame: Frame, replay: Replay) {
  const rings: { x: number, y: number, age: number, range: number, tint: string }[] = []
  const { spike, t, round } = frame
  const events = soundEvents(replay.events[frame.index])
  for (let i = upperBound(events, t) - 1; i >= 0 && events[i].t > t - 900 && rings.length < 48; i--) {
    const e = events[i]
    const objective = ['planting', 'plant', 'defusing', 'defuse', 'explode'].includes(e.kind)
    const at = positionAt(e, e.t) ?? (objective && e.kind !== 'planting' ? spike?.at : undefined)
    const pose = !at && e.p ? replay.pose(e.p, e.t, true) : undefined
    if (!at && !pose) continue
    const team = frame.players.find(p => p.id === e.p)?.team
    rings.push({ x: at?.[0] ?? pose!.x, y: at?.[1] ?? pose!.y, age: t - e.t,
      range: soundRange[e.kind as keyof typeof soundRange], tint: objective ? '#ffd375' : color(side(team, round)) })
  }
  // A visual beat anchored to planting, independent of frame rate and sparse timer packets.
  if (spike?.at && spike.plantedAt !== undefined && ['planted', 'defusing'].includes(spike.status)) {
    const elapsed = t - spike.plantedAt
    if (elapsed >= 1000 && elapsed % 1000 < 900) rings.push({ x: spike.at[0], y: spike.at[1],
      age: elapsed % 1000, range: 1100, tint: '#ffd375' })
  }
  return rings
}

export class Overlay {
  sight = false
  sound = false
  scope: Scope = 'all'

  draw(board: Board, frame: Frame, m: Matrix) {
    const { ctx, camera, replay } = board
    if (this.sight && board.layers.players) {
      ctx.save()
      const cover = coverAt(frame.effects, frame.t, replay.data)
      for (const p of frame.players) {
        if (!p.pose || p.death || p.temporary === 'down' || p.hp === 0) continue
        const role = side(p.team, frame.round)
        if (this.scope === 'selected' ? p.id !== board.follow : this.scope !== 'all' && role !== this.scope) continue
        const { x, y, z, yaw } = p.pose
        const q = xyz(m, x, y, z), tint = color(role)
        const gradient = ctx.createRadialGradient(...q, 0, ...q, camera.scale * 2500)
        gradient.addColorStop(0, tint + '70')
        gradient.addColorStop(1, tint + '12')
        ctx.beginPath()
        ctx.moveTo(...q)
        for (let i = 0; i <= 64; i++) {
          const a = radians(yaw + 103 * (i / 64 - 0.5)), dx = Math.cos(a), dy = Math.sin(a)
          const d = rayDistance(x, y, dx, dy, cover)
          ctx.lineTo(...xyz(m, x + dx * d, y + dy * d, z))
        }
        ctx.closePath()
        ctx.fillStyle = gradient
        ctx.fill()
        ctx.strokeStyle = tint + '78'
        ctx.lineWidth = 1
        ctx.stroke()
      }
      ctx.restore()
    }
    if (!this.sound) return
    ctx.save()
    for (const s of soundsAt(frame, replay)) {
      const q = apply(m, s.x, s.y)
      for (const delay of [0, 160]) {
        const wave = pulse(s.age - delay, s.range - (board.reduceMotion ? delay : 0), board.reduceMotion)
        if (!wave) continue
        ctx.beginPath()
        const r = camera.scale * wave.radius
        if (camera.orbit) ctx.ellipse(...q, r, r * camera.orbit.depth, 0, 0, TAU)
        else ctx.arc(...q, r, 0, TAU)
        ctx.strokeStyle = s.tint
        ctx.lineWidth = 1.5
        ctx.globalAlpha = wave.alpha
        ctx.stroke()
      }
    }
    ctx.restore()
  }
}
