import { apply, clamp, radians } from './geometry.js'
import type { Matrix } from './geometry.js'
import type { Point, Side, Vec } from './model.js'

const standard = { attack: '#ff786e', defend: '#50dfdb', unknown: '#c1cfdf' }
const contrast = { attack: '#ffd45a', defend: '#71b8ff', unknown: '#ecf1f6' }
export const palette = { ...standard }

/** CSS and the canvases use the same role colors. No user data is persisted. */
export function setPalette(alternate: boolean, style: Pick<CSSStyleDeclaration, 'setProperty'>) {
  Object.assign(palette, alternate ? contrast : standard)
  for (const [name, tint] of Object.entries(palette)) style.setProperty('--side-' + name, tint)
}
export const TAU = Math.PI * 2
const top = -Math.PI / 2
export const color = (who: Side) => palette[who]
export type Ctx = CanvasRenderingContext2D

type Paint = () => void
/** Callers plan scarce label space first. Ink is emitted in fixed visual order. */
export class Passes {
  readonly quiet: Paint[] = []
  readonly connection: Paint[] = []
  readonly badges: Paint[] = []
  readonly foreground: Paint[] = []
  readonly captions: Paint[] = []
}
export function enqueue(pass: Paint[] | undefined, draw: Paint) {
  if (pass) pass.push(draw)
  else draw()
}

/** Fixed map-relative role cue, independent of the heading arrow. */
export function sideCue(ctx: Ctx, role: Side, [x, y]: Point, r: number, outline = 1.5) {
  ctx.beginPath()
  if (role === 'attack') {
    ctx.moveTo(x, y - r * 1.25)
    ctx.lineTo(x + r * 1.15, y + r)
    ctx.lineTo(x - r * 1.15, y + r)
    ctx.closePath()
  } else if (role === 'defend') ctx.arc(x, y, r, 0, TAU)
  else ctx.rect(x - r, y - r, 2 * r, 2 * r)
  ctx.fillStyle = palette[role]
  ctx.fill()
  if (outline) {
    ctx.strokeStyle = '#0a111a'
    ctx.lineWidth = outline
    ctx.stroke()
  }
}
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
const font = (size: number) => `700 ${size}px system-ui, "Noto Sans CJK KR", sans-serif`

export function textWidth(ctx: Ctx, value: string, size: number) {
  ctx.font = font(size)
  return Math.ceil(ctx.measureText(value).width ?? value.length * size) + 4
}
export function text(ctx: Ctx, value: string, x: number, y: number, size = 11, tint = '#fff') {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = font(size)
  ctx.lineJoin = 'round'
  ctx.lineWidth = 3
  ctx.strokeStyle = '#091018ef'
  ctx.strokeText(value, x, y)
  ctx.fillStyle = tint
  ctx.fillText(value, x, y)
}
export function xyz(m: Matrix, x: number, y: number, z: number): Point {
  const q = apply(m, x, y)
  if (m.lift) q[1] -= m.lift(z)
  return q
}
export function project(m: Matrix, p: Vec): Point { return xyz(m, ...p) }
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
