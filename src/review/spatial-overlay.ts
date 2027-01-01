import type { Board } from '../board.js'
import { join } from '../descriptions.js'
import { clamp, visible } from '../geometry.js'
import type { Camera, Matrix } from '../geometry.js'
import { number, t } from '../i18n.js'
import { side } from '../model.js'
import type { Point } from '../model.js'
import { color, disc, enqueue, heading, project, ring, text, textWidth, xyz } from '../paint.js'
import type { Ctx, Passes } from '../paint.js'
import type { Frame } from '../playback.js'
import { preciseTime } from '../time.js'
import { isSpatial, sampleCount, spatialPulseMs, visitSpatial } from './observations.js'
import type { Observation, SpatialObservation } from './observations.js'
import type { EvidenceLayer } from './overlay.js'
import type { Vertex } from './types.js'

const outline = '#091018'
type Budget = { points: number, marks: number, labels: number }
const maxDashedPixels = 32768
type Dashes = { remaining: number }

/** Only the head can use the next sample. A stopped or single-sample run never extrapolates. */
export function measuredHead(samples: Vertex[], time: number) {
  const count = sampleCount(samples, time)
  if (!count || time > samples.at(-1)![0]) return
  const [start, x, y] = samples[count - 1]
  if (time === start) return { count, x, y }
  const [end, u, v] = samples[count]
  const fraction = (time - start) / (end - start)
  return { count, x: x + (u - x) * fraction, y: y + (v - y) * fraction }
}

function stroke(ctx: Ctx, tint: string, width: number) {
  ctx.lineWidth = width + 2.5
  ctx.strokeStyle = outline
  ctx.stroke()
  ctx.lineWidth = width
  ctx.strokeStyle = tint
  ctx.stroke()
}

/** Clip before dashing. A legal but very distant endpoint must not generate billions of off-map dashes. */
function segment(ctx: Ctx, camera: Camera, a: Point, b: Point, dashes?: Dashes) {
  const clip = !visible(camera, a, 8) || !visible(camera, b, 8)
  let start = 0, end = 1
  if (clip) for (const i of [0, 1]) {
    const delta = b[i] - a[i], limit = (i ? camera.height : camera.width) + 8
    if (!delta) {
      if (a[i] < -8 || a[i] > limit) return
      continue
    }
    const enter = (-8 - a[i]) / delta, exit = (limit - a[i]) / delta
    start = Math.max(start, Math.min(enter, exit))
    end = Math.min(end, Math.max(enter, exit))
    if (start > end) return
  }
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const x = clip ? clamp(a[0] + dx * start, -8, camera.width + 8) : a[0]
  const y = clip ? clamp(a[1] + dy * start, -8, camera.height + 8) : a[1]
  const u = clip ? clamp(end === 1 ? b[0] : a[0] + dx * end, -8, camera.width + 8) : b[0]
  const v = clip ? clamp(end === 1 ? b[1] : a[1] + dy * end, -8, camera.height + 8) : b[1]
  // Even clipped points can zigzag across the viewport many thousands of times.
  if (dashes && (dashes.remaining -= Math.hypot(u - x, v - y)) < 0) return
  if (clip) ctx.moveTo(x, y)
  ctx.lineTo(u, v)
}

function trajectory(board: Board, points: Point[], scale: number, dashes?: Dashes) {
  const { ctx, camera } = board, tint = color('unknown')
  const marker = dashes ? points[0] : points.at(-1)!
  if (points.length > 1 && (!dashes || dashes.remaining >= 0)) {
    ctx.beginPath()
    if (visible(camera, points[0], 8)) ctx.moveTo(...points[0])
    for (let i = 1; i < points.length; i++) {
      segment(ctx, camera, points[i - 1], points[i], dashes)
      if (dashes && dashes.remaining < 0) break
    }
    if (dashes) ctx.setLineDash([6 * scale, 5 * scale])
    stroke(ctx, tint, 1.8 * scale)
    if (dashes) ctx.setLineDash([])
  }
  if (!visible(camera, marker, 10)) return
  const r = 4 * scale
  if (dashes) {
    ctx.beginPath()
    ctx.rect(marker[0] - r, marker[1] - r, r * 2, r * 2)
    stroke(ctx, tint, 2)
  } else disc(ctx, marker, r, tint, outline, 2)
}

function alarm(ctx: Ctx, [x, y]: Point, radius: number, tint: string) {
  ctx.beginPath()
  ctx.moveTo(x, y - radius)
  ctx.lineTo(x + radius, y)
  ctx.lineTo(x, y + radius)
  ctx.lineTo(x - radius, y)
  ctx.closePath()
  stroke(ctx, tint, 2)
  ring(ctx, [x, y], radius * .43, 1, outline, 4)
  ring(ctx, [x, y], radius * .43, 1, tint, 1.7)
}

function chevron(ctx: Ctx, q: Point, direction: number, r: number, tint: string) {
  const x = Math.cos(direction) * r, y = Math.sin(direction) * r
  ctx.beginPath()
  ctx.moveTo(q[0] + (x - y) * .45, q[1] + (y + x) * .45)
  ctx.lineTo(q[0] + x, q[1] + y)
  ctx.lineTo(q[0] + (x + y) * .45, q[1] + (y - x) * .45)
  stroke(ctx, tint, 2.5)
  disc(ctx, q, 3.5, tint, outline, 1.75)
}

/** Share the existing evidence paint caps. Reserve selected geometry first, paint it
 * last within this layer, and keep all strokes under fights, players and local ink. */
export function drawSpatial(layer: EvidenceLayer, board: Board, frame: Frame, m: Matrix, budget: Budget,
                            selected?: Observation, passes?: Passes) {
  const band = layer.index.bands[frame.index], time = frame.t
  if (!band.spatial.length || band.spatial[0].t > time) return
  const { ctx, camera, info } = board
  const zoom = clamp(Math.sqrt(camera.zoom), .9, 1.4)
  const plans = new Set<number>(), seen = new Set<number>()
  const ambientDashes = { remaining: maxDashedPixels }
  const paint: (() => void)[] = []
  let ambient = board.preset === 'watch' ? 5 : 24
  const tint = (p?: number) => color(side(p ? info.players.get(p)?.team : undefined, frame.round))

  const mark = (q: Point, item: SpatialObservation, title: string, focus: boolean, radius: number) => {
    if (!visible(camera, q)) return
    const stamp = item.family === 'projectileRuns' ? time : item.t
    board.hotspots.push({ q, title: join(title, preciseTime(stamp)) })
    if (focus) {
      layer.inspected = { q, title, time: stamp }
      ring(ctx, q, radius, 1, outline, 4)
      ring(ctx, q, radius, 1, '#fff', 1.75)
    }
    if (item !== selected || !budget.labels) return
    const position = board.labels.site(q, textWidth(ctx, title, 10), 14)
    if (position) {
      budget.labels--
      enqueue(passes?.captions, () => text(ctx, title, ...position, 10, color('unknown')))
    }
  }

  const consider = (item: SpatialObservation) => {
    if (item.reveal > time || item.t > time) return
    const chosen = item === selected, scale = zoom * (chosen ? 1.3 : 1)
    const n = chosen ? layer.vertex ?? 0 : -1
    const reserve = (points: number, marks = 1) => {
      if (marks > budget.marks || !chosen && marks > ambient) { layer.limited = true; return 0 }
      if (points > budget.points) layer.limited = true
      const count = Math.min(points, budget.points)
      if (count) {
        budget.points -= count
        budget.marks -= marks
        if (!chosen) ambient -= marks
      }
      return count
    }
    switch (item.family) {
      case 'deathSpots': {
        const { targets, caller } = item.row
        // Simultaneous alarms are independent. A selection with no targets must
        // never appear to borrow another caller's locations.
        if (!layer.points || !targets || !chosen &&
            (selected?.family === 'deathSpots' || time - item.t > (layer.paused ? 0 : spatialPulseMs))) return
        const count = reserve(targets.length, targets.length)
        for (let i = 0; i < count; i++) {
          const { at, p } = targets[i], q = project(m, at)
          if (!visible(camera, q, 24)) continue
          paint.push(() => {
            alarm(ctx, q, 10 * scale, tint(p))
            const label = chosen ? join(i === n && t('alarmCaller', info.name(caller)), t('alarmTarget', info.name(p))) :
              t('deathSpots')
            mark(q, item, label, i === n, 15 * scale)
          })
        }
        return
      }
      case 'lastSeen': {
        if (!layer.points) return
        const { p, at, yaw } = item.row
        if (p !== undefined) {
          if (seen.has(p)) return
          seen.add(p)
        } else if (!chosen && time - item.t > spatialPulseMs) return
        const q = project(m, at)
        if (!visible(camera, q, 24) || !reserve(1)) return
        paint.push(() => {
          chevron(ctx, q, heading(m, yaw), 13 * scale, tint(p))
          mark(q, item, join(t('lastSeen'), chosen && info.name(p)), chosen, 17 * scale)
        })
        return
      }
      case 'forecasts': {
        const { path, object } = item.row
        if (!layer.paths || plans.has(object) || camera.orbit) return
        // Newest receipt wins, including ties. Do not resurrect an expired replacement.
        plans.add(object)
        if (!chosen && (time - item.t) / 1000 > path.at(-1)!.elapsedSeconds) return
        const count = reserve(path.length)
        if (!count) return
        const points: Point[] = []
        for (let i = 0; i < count; i++) points.push(project(m, path[i].at))
        paint.push(() => {
          const dashes = chosen ? { remaining: maxDashedPixels } : ambientDashes
          trajectory(board, points, scale, dashes)
          if (dashes.remaining < 0) layer.limited = true
          const q = chosen && path[n] ? project(m, path[n].at) : points[0]
          mark(q, item, join(t('forecasts'), t('flightObject', number(object))), chosen, 10 * scale)
        })
        return
      }
      case 'projectileRuns': {
        if (!layer.paths) return
        const { samples, object } = item.row, head = measuredHead(samples, time)
        if (!head) return
        const between = Number(samples[head.count - 1][0] < time)
        const count = reserve(head.count + between)
        if (!count) return
        const points: Point[] = []
        for (let i = head.count + between - count; i < head.count; i++) {
          const [, x, y, z] = samples[i]
          points.push(xyz(m, x, y, z))
        }
        if (between) {
          const a = samples[head.count - 1], b = samples[head.count]
          const z = a[3] + (b[3] - a[3]) * (time - a[0]) / (b[0] - a[0])
          points.push(xyz(m, head.x, head.y, z))
        }
        paint.push(() => {
          trajectory(board, points, scale)
          mark(points.at(-1)!, item, join(t('projectileRuns'), t('flightObject', number(object))), chosen, 10 * scale)
        })
      }
    }
  }
  if (selected && isSpatial(selected)) consider(selected)
  if (visitSpatial(band, time, item => { if (item !== selected) consider(item) })) layer.limited = true
  for (let i = paint.length - 1; i >= 0; i--) paint[i]()
}
