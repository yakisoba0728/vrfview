/** Small Canvas primitives in CSS pixels. Only public images supply game art. */
import { apply, clamp, radians } from './geometry.js'
import type { Matrix } from './geometry.js'
import type { Point, Side, Vec } from './model.js'

export const palette = { attack: '#ff786e', defend: '#50dfdb', unknown: '#c1cfdf' }
export const TAU = Math.PI * 2
const top = -Math.PI / 2
export const color = (who: Side) => palette[who]
export type Ctx = CanvasRenderingContext2D
export function disc(ctx: Ctx, point: Point, radius: number, fill: string | CanvasGradient, stroke?: string, line = 1) {
  ctx.beginPath()
  ctx.arc(...point, radius, 0, TAU)
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = line; ctx.stroke() }
}
export function ring(ctx: Ctx, point: Point, radius: number, progress: number, stroke: string, line: number) {
  ctx.beginPath()
  ctx.arc(...point, radius, top, top + TAU * clamp(progress, 0, 1))
  ctx.lineWidth = line
  ctx.strokeStyle = stroke
  ctx.stroke()
}
export function text(ctx: Ctx, value: string, x: number, y: number, size = 11, tint = '#fff') {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `700 ${size}px system-ui, "Noto Sans CJK KR", sans-serif`
  ctx.lineJoin = 'round'
  ctx.lineWidth = 3
  ctx.strokeStyle = '#091018ef'
  ctx.strokeText(value, x, y)
  ctx.fillStyle = tint
  ctx.fillText(value, x, y)
}
export function project(m: Matrix, p: Vec): Point { return apply(m, p[0], p[1]) }
export function heading(m: Matrix, yaw: number) {
  const x = Math.cos(radians(yaw)), y = Math.sin(radians(yaw))
  return Math.atan2(m[1] * x + m[3] * y, m[0] * x + m[2] * y)
}
export function cone(ctx: Ctx, [x, y]: Point, direction: number, radius: number, tint: string) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
  gradient.addColorStop(0, tint + '96')
  gradient.addColorStop(0.6, tint + '3e')
  gradient.addColorStop(1, tint + '00')
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.arc(x, y, radius, direction - 0.65, direction + 0.65)
  ctx.closePath()
  ctx.fillStyle = gradient
  ctx.fill()
  ctx.strokeStyle = gradient
  ctx.lineWidth = 1
  ctx.stroke()
}
