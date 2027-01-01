import type { Board } from '../board.js'
import { visible } from '../geometry.js'
import type { Matrix } from '../geometry.js'
import { t } from '../i18n.js'
import type { Point, ReplayEvent } from '../model.js'
import { disc, enqueue, project, ring, text, textWidth, xyz } from '../paint.js'
import type { Ctx, Passes } from '../paint.js'
import type { Frame } from '../playback.js'
import { preciseTime, upperBound } from '../time.js'
import { isAnnotated } from './observations.js'
import type { Observation, Observations, Trace } from './observations.js'
import { drawSpatial } from './spatial-overlay.js'

const maxPoints = 2048, maxMarks = 64, maxLabels = 8
const pointTint = '#ffdd82', traceTint = '#a7e7ff', activeTint = '#8cffaa'

export class EvidenceLayer {
  paths = true
  points = true
  annotations = true
  paused = true
  selected?: Observation
  inspected?: { q: Point, title: string, time: number }
  vertex?: number
  limited = false
  private painted = new Set<Trace>()

  constructor(readonly index: Observations) {}

  replaces(event: ReplayEvent) {
    const trace = this.index.duplicates.get(event)
    return !!trace && this.painted.has(trace)
  }

  clear() { this.selected = this.vertex = this.inspected = undefined }

  draw(board: Board, frame: Frame, m: Matrix, passes?: Passes) {
    this.inspected = undefined
    this.painted.clear()
    this.limited = false
    if (!this.points && !this.paths) return
    const { ctx } = board, band = this.index.bands[frame.index], time = frame.t
    const item = this.selected
    const selected = this.paused && item?.round === frame.index && item.t <= time &&
      (!board.hideResults || item.reveal <= time) ? item : undefined
    const budget = { points: maxPoints, marks: maxMarks, labels: maxLabels }
    let scanned = 0
    ctx.save()
    const highlight = (q: Point, time: number, title: string, radius: number) => {
      if (passes && !visible(board.camera, q)) return
      this.inspected = { q, title, time }
      enqueue(passes?.foreground, () => {
        ring(ctx, q, radius, 1, '#091018', 4)
        ring(ctx, q, radius, 1, '#fff', 1.75)
      })
    }
    const label = (q: Point, title: string, stamp: number, tint: string) => {
      if (budget.marks <= 0 || passes && !visible(board.camera, q)) return
      const caption = title + ' · ' + preciseTime(stamp)
      board.hotspots.push({ q, title: caption })
      if (!budget.labels || !this.paused) return
      const target: Point = [q[0], q[1] - 18]
      if (board.labels.reserve(target, textWidth(ctx, caption, 10), 14)) {
        budget.labels--
        enqueue(passes?.captions, () => text(ctx, caption, ...target, 10, tint))
      }
    }
    const dot = (r: Observation) => {
      if (!r.at || r.t > time || board.hideResults && r.reveal > time || r.end !== undefined && time >= r.end) return
      if (r !== selected && r.end === undefined && time > r.t + (this.paused || r.family === 'activeEffects' ? 0 : 350)) return
      const q = project(m, r.at)
      if (r.end !== undefined) ring(ctx, q, 7, 1, activeTint, 2)
      else disc(ctx, q, 4, pointTint, '#13202b')
      if (r === selected) highlight(q, r.t, t(r.family), 10)
      label(q, t(r.family), r.t, pointTint)
      budget.marks--
    }
    const draw = (trace: Trace) => {
      const on = trace.active(time)
      if (!this.paused && !on && time > trace.last) return
      const count = trace.count(time)
      if (!count) return
      if (count > budget.points) this.limited = true
      const tint = on ? activeTint : traceTint
      const positions: Point[] = []
      const sections: Point[][] = []
      ctx.beginPath()
      budget.points -= trace.visit(count, budget.points, ([x, y], connect, z) => {
        const q = xyz(m, x, y, z)
        positions.push(q)
        if (on && m.lift) {
          if (!connect) sections.push([])
          sections.at(-1)!.push(q)
        }
        if (connect) ctx.lineTo(...q)
        else ctx.moveTo(...q)
      })
      ctx.lineWidth = 1.5
      ctx.strokeStyle = tint
      ctx.stroke()
      for (const section of sections) board.camera.orbit?.wall(ctx, section, board.camera.scale)
      ctx.beginPath()
      for (const q of positions) {
        ctx.moveTo(q[0] + 2, q[1])
        ctx.arc(...q, 2, 0, Math.PI * 2)
      }
      ctx.fillStyle = tint
      ctx.fill()
      this.painted.add(trace)
      const last = trace.vertex(count - 1)
      if (selected?.trace === trace && this.vertex !== undefined && this.vertex >= 0 && this.vertex < count) {
        const [stamp, x, y, z] = trace.vertex(this.vertex)
        highlight(xyz(m, x, y, z), stamp, t('pathButton'), 7)
      }
      label(positions.at(-1)!, t(on ? 'activeFlag' : 'pathButton'), last[0], tint)
      budget.marks--
    }
    if (selected && this.points) dot(selected)
    if (selected?.trace && this.paths && board.layers.wall) draw(selected.trace)
    if (band.spatial.length) drawSpatial(this, board, frame, m, budget, selected, passes)
    if (this.paths && board.layers.wall) {
      for (let i = upperBound(band.traces, time) - 1; i >= 0; i--) {
        if (!budget.points || !budget.marks || ++scanned > 256) { this.limited = true; break }
        if (band.traces[i] !== selected?.trace) draw(band.traces[i])
      }
    }
    if (this.points) {
      for (const entries of [band.dots, band.intervals]) {
        for (let i = upperBound(entries, time) - 1; i >= 0; i--) {
          const entry = entries[i]
          if (entries === band.dots && time - entry.t > 350) break
          if (!budget.marks || ++scanned > 512) { this.limited = true; break }
          if (entry !== selected) dot(entry)
        }
      }
    }
    ctx.restore()
  }

  /** Extra rows never participate in core marker hit testing. Bound both paint and same-pixel probes. */
  timeline(ctx: Ctx, frame: Frame, h: number, x: (t: number) => number, hidden: boolean) {
    if (!this.annotations) return
    const { marks } = this.index.bands[frame.index]
    const through = hidden ? frame.t : Infinity
    if (!marks.length) return
    let remaining = maxMarks, probes = 256
    const seen = new Set<number>()
    const draw = (item: Observation) => {
      if (item.reveal > through) return
      const { family, end } = item
      const y = family === 'ultUses' ? 1 : family === 'ultFlags' ? 5 : family === 'ultPhases' ? 9 : h - 5
      const px = Math.round(x(item.t)), key = y + px * 64
      if (seen.has(key)) return
      seen.add(key)
      remaining--
      const selected = item === this.selected
      const color = selected ? '#fff' : item.decision ? '#ffca75' : y === h - 5 ? '#97e0ff' : '#d9baff'
      if (family === 'ultPhases') {
        ctx.strokeStyle = color
        ctx.lineWidth = 1
        ctx.strokeRect(px - 1.5, y + .5, 3, 3)
      } else {
        const width = end === undefined ? 0 : x(Math.min(end, through)) - px
        ctx.fillStyle = color
        ctx.fillRect(px, y, Math.max(selected || item.decision ? 3 : 1.5, width), 3)
      }
    }
    ctx.save()
    if (this.selected && this.selected.round === frame.index && isAnnotated(this.selected)) draw(this.selected)
    for (let i = 0; i < marks.length && marks[i].t <= through && probes-- > 0 && remaining > 0; i++) draw(marks[i])
    ctx.restore()
  }
}
