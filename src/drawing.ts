import { drawingEligibility, limits, palette, simplifiedCopy } from './drawing-limits.js'
import { t } from './i18n.js'
import { apply, distance } from './geometry.js'
import type { Matrix } from './geometry.js'
import type { Point } from './model.js'
import { polyline } from './terrain.js'

export const tools = { pan: 'panHint', pen: 'penHint', arrow: 'arrowHint', circle: 'circleHint', ruler: 'rulerHint' } as const
export type Tool = keyof typeof tools
export { palette }
export type Stroke = { tool: Exclude<Tool, 'pan'>, color: string, points: Point[] }

export class Sketch {
  revision = 0
  tool: Tool = 'pan'
  color = palette[0]
  private shared?: { round: number, strokes: Stroke[] }
  private rounds = new Map<number, Stroke[]>()
  private draft?: Stroke
  private round = 0

  begin(round: number, point: Point) {
    if (this.tool === 'pan') return
    this.round = round
    this.draft = { tool: this.tool, color: this.color, points: [point] }
  }
  move(point: Point) {
    if (!this.draft) return
    const { tool, points } = this.draft
    if (tool !== 'pen') points[1] = point
    else if (distance(points.at(-1)!, point) >= 5) points.push(point)
  }
  finish() {
    const stroke = this.draft
    if (stroke && stroke.points.length > 1 && (stroke.tool === 'pen' || distance(stroke.points[0], stroke.points[1]) > 0)) {
      if (!this.rounds.has(this.round)) this.rounds.set(this.round, [])
      this.rounds.get(this.round)!.push(stroke)
      this.revision++
    }
    this.cancel()
  }
  cancel() { this.draft = undefined }
  get penActive() { return this.draft?.tool === 'pen' }
  undo(round: number) { this.cancel(); if (this.rounds.get(round)?.pop()) this.revision++ }
  clear(round: number) { this.cancel(); if (this.rounds.delete(round)) this.revision++ }
  count(round: number) { return this.rounds.get(round)?.length ?? 0 }

  /** Only committed, locally authored ink is eligible for a view code. */
  private local(round: number, simplify: boolean) {
    const strokes = this.rounds.get(round) ?? []
    return simplify && strokes.length <= limits.strokes ? simplifiedCopy(strokes) : strokes
  }
  eligibility(round: number, header: number, simplify = false) {
    return drawingEligibility(this.local(round, simplify), header)
  }
  snapshot(round: number, simplify = false) {
    const strokes = this.local(round, simplify)
    if (drawingEligibility(strokes).rule) throw new RangeError()
    return structuredClone(strokes)
  }

  get hasShared() { return !!this.shared }
  showShared(round: number, strokes: Stroke[]) { this.shared = { round, strokes: structuredClone(strokes) } }
  removeShared() { this.shared = undefined }

  draw(ctx: CanvasRenderingContext2D, matrix: Matrix, round: number) {
    ctx.save()
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.lineWidth = 2.6
    if (this.shared?.round === round) for (const s of this.shared.strokes) drawStroke(ctx, matrix, s)
    for (const item of this.rounds.get(round) ?? []) drawStroke(ctx, matrix, item)
    if (this.round === round && this.draft) drawStroke(ctx, matrix, this.draft)
    ctx.restore()
  }
}

export function drawStroke(ctx: CanvasRenderingContext2D, matrix: Matrix, stroke: Stroke) {
  const { points, tool, color } = stroke
  if (points.length < 2) return
  const path = points.map(([x, y]) => apply(matrix, x, y))
  const a = path[0], b = path.at(-1)!
  ctx.save()
  ctx.strokeStyle = ctx.fillStyle = color
  ctx.beginPath()
  if (tool === 'circle') {
    ctx.arc(...a, distance(a, b), 0, 2 * Math.PI)
    ctx.fillStyle = color + '19'
    ctx.fill()
    ctx.stroke()
    ctx.setLineDash([5, 5])
    ctx.lineWidth = 1.3
    ctx.beginPath()
  }
  polyline(ctx, path)
  ctx.stroke()
  if (tool === 'arrow') {
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
    ctx.beginPath()
    for (const side of [-0.52, 0.52]) {
      ctx.moveTo(...b)
      ctx.lineTo(b[0] - 14 * Math.cos(angle + side), b[1] - 14 * Math.sin(angle + side))
    }
    ctx.stroke()
  }
  if (tool === 'circle' || tool === 'ruler') {
    const dx = points[1][0] - points[0][0], dy = points[1][1] - points[0][1]
    const angle = Math.round((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360) % 360
    const length = (Math.hypot(dx, dy) / 100).toFixed(1) + ' m'
    const text = tool === 'circle' ? t('radius', length) : length + ' · ' + angle + '°'
    ctx.font = 'bold 11px monospace'
    const w = ctx.measureText(text).width
    ctx.fillStyle = '#0c1119'
    ctx.fillRect(b[0] - w / 2 - 6, b[1] - 30, w + 12, 21)
    ctx.fillStyle = color
    ctx.textAlign = 'center'
    ctx.fillText(text, b[0], b[1] - 15)
  }
  ctx.restore()
}
