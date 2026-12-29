/** A clean 2D projection. Never sample the viewer canvas, artwork, player labels or sketches. */
import { apply, compose, inverse, scaling, translation } from '../geometry.js'
import type { Camera, Matrix } from '../geometry.js'
import { localized, t } from '../i18n.js'
import { side } from '../model.js'
import type { Point } from '../model.js'
import { color, disc, heading, ring, sideCue } from '../paint.js'
import type { Ctx } from '../paint.js'
import type { Frame, Replay } from '../playback.js'
import type { Trace } from '../review/observations.js'
import { preciseTime } from '../time.js'
import { normalizeFilter } from './filter.js'
import type { CoachingFilter } from './filter.js'
import { reading } from './trades.js'

const width = 1440, height = 810, viewHeight = 640

function grid(ctx: Ctx, m: Matrix) {
  const back = inverse(m), dx = Math.hypot(m[0], m[1])
  const corners = [[0, 80], [width, 80], [0, 720], [width, 720]].map(([x, y]) => apply(back, x, y))
  const unit = 10 ** Math.floor(Math.log10(70 / dx))
  const step = [1, 2, 5, 10].find(n => dx * unit * n >= 69)! * unit
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1])
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs), h = Math.max(...ys)
  ctx.lineWidth = 1
  ctx.strokeStyle = '#243745'
  ctx.beginPath()
  for (let j = 0; j < 48; j++) {
    const a = (Math.ceil(x / step) + j) * step, b = (Math.ceil(y / step) + j) * step
    if (a <= w) { ctx.moveTo(...apply(m, a, y)); ctx.lineTo(...apply(m, a, h)) }
    if (b <= h) { ctx.moveTo(...apply(m, x, b)); ctx.lineTo(...apply(m, w, b)) }
  }
  ctx.stroke()
  return step
}

function caption(ctx: Ctx, value: string, x: number, y: number, size: number, tint = '#dfe9f3') {
  ctx.fillStyle = tint
  ctx.font = '600 ' + size + 'px system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(value, x, y)
}

export function paintFrame(canvas: HTMLCanvasElement, camera: Camera, replay: Replay, frame: Frame,
                           filter: CoachingFilter, hidden: boolean, selected?: Trace) {
  const scale = Math.min((width - 40) / camera.width, (viewHeight - 40) / camera.height)
  const x = (width - camera.width * scale) / 2, y = 80 + (viewHeight - camera.height * scale) / 2
  const matrix = compose(translation(x, y), compose(scaling(scale), camera.matrix))
  const scope = normalizeFilter(filter), { round } = frame
  const ids = scope.playerIds === 'all' ? null : new Set(scope.playerIds)
  // A path without an attributed player is usable only in an unrestricted view.
  let includePath = !ids && !scope.team && !scope.side
  const marks = []
  let missing = 0
  for (const p of frame.players) {
    const role = side(p.team, round)
    if (ids && !ids.has(p.id) || scope.team && scope.team !== p.team ||
        scope.side && (scope.side === 'attack' ? 'attack' : 'defend') !== role) continue
    if (selected?.path.p === p.id) includePath = true
    if (p.death) continue
    const pose = reading(replay, p.id, frame.t, hidden ? frame.t : Infinity)
    if (!pose || pose.source === 'held') { missing++; continue }
    const q = apply(matrix, pose.x, pose.y)
    if (q[0] < x || q[0] > width - x || q[1] < y || q[1] > y + camera.height * scale) { missing++; continue }
    marks.push({ q, role, pose })
  }
  if (!marks.length) return
  // Assign temporary numbers by image position only.
  marks.sort((a, b) => a.q[0] - b.q[0] || a.q[1] - b.q[1])
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })!
  ctx.fillStyle = '#101c27'
  ctx.fillRect(0, 0, width, height)
  ctx.save()
  ctx.beginPath()
  ctx.rect(x - 20, y - 20, camera.width * scale + 40, camera.height * scale + 40)
  ctx.clip()
  const step = grid(ctx, matrix)
  let path = 0
  if (selected && includePath) {
    const count = selected.count(frame.t)
    if (count <= 2048) {
      const points: Point[] = []
      ctx.beginPath()
      path = selected.visit(count, count, ([a, b], link) => {
        const q = apply(matrix, a, b)
        points.push(q)
        if (link) ctx.lineTo(...q)
        else ctx.moveTo(...q)
      })
      ctx.strokeStyle = '#ffc65c'
      ctx.lineWidth = 3
      ctx.stroke()
      for (const point of points) disc(ctx, point, 2.5, '#ffc65c')
    }
  }
  const labelled: Point[] = []
  for (const [i, { q, role, pose }] of marks.entries()) {
    const tint = color(role)
    if (pose.yaw !== undefined) {
      const a = heading(matrix, pose.yaw)
      ctx.strokeStyle = tint
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(...q)
      ctx.lineTo(q[0] + 26 * Math.cos(a), q[1] + 26 * Math.sin(a))
      ctx.stroke()
    }
    const full = !labelled.some(p => Math.hypot(p[0] - q[0], p[1] - q[1]) < 33)
    const r = full ? 13 : 4
    if (full) {
      disc(ctx, q, r, tint, '#0b1620', 2)
      sideCue(ctx, role, [q[0] + 10, q[1] - 9], 5)
    } else sideCue(ctx, role, q, r)
    if (pose.source === 'interpolated') {
      ctx.setLineDash([3, 4])
      ring(ctx, q, r + 3, 1, '#fff', 2)
      ctx.setLineDash([])
    }
    if (full) {
      labelled.push(q)
      caption(ctx, String(i + 1), q[0] - (i >= 9 ? 8 : 4), q[1], 14, '#0b1620')
    }
  }
  ctx.restore()
  caption(ctx, 'VRFVIEW     /     R' + round.number + '     ·     ' + preciseTime(frame.t - round.start), 32, 42, 26)
  sideCue(ctx, 'attack', [802, 42], 10)
  sideCue(ctx, 'defend', [997, 42], 10)
  sideCue(ctx, 'unknown', [1197, 42], 10)
  caption(ctx, t('attack'), 825, 42, 22, color('attack'))
  caption(ctx, t('defend'), 1020, 42, 22, color('defend'))
  caption(ctx, t('unknown'), 1220, 42, 22, color('unknown'))
  const legend = localized(['Dashed ring = interpolated position', '점선 원 = 보간 위치'])
  const interval = localized(['Grid spacing', '격자 간격']) + ' ' + Number((step / 100).toPrecision(3)) + ' m'
  const measured = path ? '     ·     ' + t('pathButton') : ''
  caption(ctx, legend + '     ·     ' + interval + measured, 32, 764, 20)
  return { count: marks.length, missing, path, interpolated: marks.filter(m => m.pose.source === 'interpolated').length }
}
