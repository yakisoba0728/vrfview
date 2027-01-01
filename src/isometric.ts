import { apply, clamp, compose, orientation, radians, scaling, translation } from './geometry.js'
import type { Bounds, Camera, Matrix } from './geometry.js'
import type { Point } from './model.js'
import { TAU } from './paint.js'
import type { Ctx } from './paint.js'

const initialTilt = Math.atan(Math.SQRT1_2) * 180 / Math.PI

/** Orthographic view. Yaw rotates the map, then tilt foreshortens depth.
 * The inverse of the XY matrix still picks the point on the reference plane. */
export class Orbit {
  yaw = 45
  tilt = initialTilt

  constructor(readonly floor: number, readonly top: number) {}

  turn(dx: number, dy: number) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
    this.yaw = ((this.yaw + dx * .4) % 360 + 360) % 360
    this.tilt = clamp(this.tilt + dy * .28, 15, 78)
  }

  reset() {
    this.yaw = 45
    this.tilt = initialTilt
  }

  scale(camera: Camera, b: Bounds) {
    const a = radians(this.yaw + camera.orientation.rotation)
    const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a))
    const dx = b.maxX - b.minX, dy = b.maxY - b.minY
    const height = (dx * c + dy * s) * this.depth + (this.top - this.floor) * this.vertical
    return camera.zoom * Math.min(Math.max(1, camera.width - 52) / (dx * s + dy * c),
      Math.max(1, camera.height - 60) / height)
  }

  get depth() { return Math.sin(radians(this.tilt)) }
  get vertical() { return Math.cos(radians(this.tilt)) }

  matrix(camera: Camera, linear: Matrix): Matrix {
    const rotate = orientation({ rotation: this.yaw, flipX: false, flipY: false })
    const plane = compose(scaling(1, this.depth), compose(rotate, linear))
    const [x, y] = apply(plane, ...camera.center)
    const zScale = this.vertical * camera.scale
    const offset = (this.top - this.floor) * zScale / 2
    const m = compose(translation(camera.width / 2 - x, camera.height / 2 - y + offset), plane)
    m.lift = z => (z - this.floor) * zScale
    return m
  }

  /** Fixed work even for unusually large world bounds. Draw in map coordinates
   * before the floor so the projected grid never obscures a player or image. */
  plane(ctx: Ctx, b: Bounds, scale: number, grid: boolean) {
    const width = b.maxX - b.minX, height = b.maxY - b.minY
    const span = Math.max(width, height)
    const step = Math.max(500, Math.ceil(span / 16000) * 500)
    ctx.save()
    ctx.lineWidth = 1 / scale
    ctx.fillStyle = '#111d27'
    ctx.fillRect(b.minX, b.minY, width, height)
    ctx.beginPath()
    for (let i = 1; i * step < width; i++) {
      ctx.moveTo(b.minX + i * step, b.minY)
      ctx.lineTo(b.minX + i * step, b.maxY)
    }
    for (let i = 1; i * step < height; i++) {
      ctx.moveTo(b.minX, b.minY + i * step)
      ctx.lineTo(b.maxX, b.minY + i * step)
    }
    ctx.strokeStyle = grid ? '#365367' : '#20313f'
    ctx.stroke()
    ctx.strokeStyle = '#3a5566'
    ctx.strokeRect(b.minX, b.minY, width, height)
    ctx.restore()
  }

  pillar(ctx: Ctx, [x, y]: Point, base: number, tint: string) {
    ctx.save()
    ctx.beginPath()
    ctx.ellipse(x, base, 6, 6 * this.depth, 0, 0, TAU)
    ctx.fillStyle = '#0a1016'
    ctx.fill()
    ctx.strokeStyle = tint
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(x, base)
    ctx.lineTo(x, y)
    ctx.strokeStyle = tint + '44'
    ctx.lineWidth = 6
    ctx.stroke()
    ctx.strokeStyle = tint
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.restore()
  }

  sphere(ctx: Ctx, [x, y]: Point, r: number) {
    ctx.save()
    const light = ctx.createRadialGradient(x - .35 * r, y - .4 * r, 0, x, y, r)
    light.addColorStop(0, '#e8ecffa0')
    light.addColorStop(.65, '#949aef55')
    light.addColorStop(1, '#5556b199')
    ctx.beginPath()
    ctx.arc(x, y, r, 0, TAU)
    ctx.fillStyle = light
    ctx.fill()
    ctx.beginPath()
    ctx.ellipse(x, y, r, r * this.depth, 0, 0, TAU)
    ctx.strokeStyle = '#e0e6ffb0'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.restore()
  }

  wall(ctx: Ctx, line: Point[], scale: number) {
    if (line.length < 2) return
    // Display height is schematic. No collision surface is inferred.
    const height = 300 * scale * this.vertical
    ctx.save()
    ctx.beginPath()
    for (const [x, y] of line) ctx.lineTo(x, y)
    for (let i = line.length - 1; i >= 0; i--) ctx.lineTo(line[i][0], line[i][1] - height)
    ctx.closePath()
    ctx.fillStyle = '#57eac458'
    ctx.fill()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#afffeb'
    ctx.stroke()
    ctx.restore()
  }

  /** Curvature distinguishes illustrative connections from measured trajectories. */
  arc(ctx: Ctx, a: Point, b: Point) {
    const rise = Math.min(64, Math.hypot(b[0] - a[0], b[1] - a[1]) * .23) * this.vertical
    ctx.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 2 * rise, ...b)
  }
}
