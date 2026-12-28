import { clamp, radians } from '../geometry.js'
import type { Point, Vec } from '../model.js'
import type { PlayerFrame } from '../playback.js'
import type { Shot } from '../tactical3d/director.js'
import { add, center, corners, cross, direction, dot, multiply, position, scale, sub, uePoint, ueToGltf, unit } from './coords3d.js'
import type { Bounds3, Mat4 } from './coords3d.js'

export type Mode = 'orbit' | 'free' | 'pov'
export type View = {
  eye: Vec, forward: Vec, right: Vec, up: Vec, matrix: Mat4, width: number, height: number, focal: number
}
export type Ray = { origin: Vec, direction: Vec }
export type Capsule = { id: number, a: Vec, b: Vec, radius: number }
const vertical: Vec = [0, 1, 0]
const halfFov = Math.tan(radians(48) / 2)

function basis(forward: Vec, reference: Vec) {
  const lateral = cross(forward, reference)
  const right = unit(Math.hypot(...lateral) > 1e-8 ? lateral : cross(forward, Math.abs(forward[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]))
  return { forward, right, up: unit(cross(right, forward)) }
}

function look(yaw: number, pitch: number): Vec {
  return [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]
}

export function viewFor(eye: Vec, forward: Vec, width: number, height: number,
                        upHint = vertical, fov = halfFov, near = 0.035, far = 3000): View {
  const { right, up } = basis(forward, upHint)
  const view = [
    right[0], up[0], -forward[0], 0, right[1], up[1], -forward[1], 0, right[2], up[2], -forward[2], 0,
    -dot(right, eye), -dot(up, eye), dot(forward, eye), 1,
  ]
  const projection = [height / width / fov, 0, 0, 0, 0, 1 / fov, 0, 0, 0, 0,
    (near + far) / (near - far), -1, 0, 0, 2 * near * far / (near - far), 0]
  return { eye, forward, right, up, matrix: multiply(projection, view), width, height, focal: height / (2 * fov) }
}

/** Project to CSS coordinates using the same clipping planes as WebGL. */
export function project(view: View, [x, y, z]: Vec): Point | undefined {
  const { matrix: m, width, height } = view
  const w = m[3] * x + m[7] * y + m[11] * z + m[15]
  if (w <= 0) return
  const depth = m[2] * x + m[6] * y + m[10] * z + m[14]
  const u = m[0] * x + m[4] * y + m[8] * z + m[12], v = m[1] * x + m[5] * y + m[9] * z + m[13]
  if (Math.max(Math.abs(depth), Math.abs(u), Math.abs(v)) > w) return
  return [(1 + u / w) * width / 2, (1 - v / w) * height / 2]
}

export function screenRay({ eye, right, up, forward, width, height, focal }: View, [x, y]: Point): Ray {
  const dx = scale(right, (x - width / 2) / focal), dy = scale(up, (height / 2 - y) / focal)
  return { origin: eye, direction: unit(add(forward, add(dx, dy))) }
}

/** Intersect the open cylinder and both end spheres. Return the nearest live player. */
export function pick(ray: Ray, capsules: Capsule[]) {
  const { origin, direction: d } = ray
  let result: number | undefined, nearest = Infinity
  for (const { id, a, b, radius } of capsules) {
    const record = (t: number) => {
      if (t >= 0 && t < nearest) { nearest = t; result = id }
    }
    const axis = sub(b, a), length = Math.hypot(...axis), n = unit(axis), offset = sub(origin, a)
    const h = dot(offset, n), k = dot(d, n)
    const radial = sub(offset, scale(n, h)), delta = sub(d, scale(n, k))
    const x = dot(delta, delta), y = dot(delta, radial), z = dot(radial, radial) - radius * radius
    const disc = y * y - x * z
    if (x > 1e-10 && disc >= 0) {
      const t = (-y - Math.sqrt(disc)) / x
      if (h + t * k >= 0 && h + t * k <= length) record(t)
    }
    if (z <= 0 && h >= 0 && h <= length) record(0)
    for (const c of [a, b]) {
      const oc = sub(origin, c), u = dot(oc, d), v = dot(oc, oc) - radius * radius
      if (v <= 0) record(0)
      else if (u * u >= v) record(-u - Math.sqrt(u * u - v))
    }
  }
  return result
}

export function canFollow(p?: PlayerFrame) {
  return !!p?.pose && p.deadAt === undefined && p.temporary !== 'down'
}

export class Camera3D {
  mode: Mode = 'orbit'
  shoulder = false
  private yaw = radians(113)
  private pitch = radians(-54)
  private target: Vec
  private distance = 1
  private width = 1
  private height = 1
  private pristine = true
  private flight?: { eye: Vec, yaw: number, pitch: number }
  private focus?: { id: number, start: number, from: Vec, distance: number }
  private transition?: { start: number, from: Vec, distance: number, yaw: number, pitch: number, shot: Shot }
  private span: number

  constructor(private bounds: Bounds3, readonly matrix = ueToGltf, readonly originCm = 0) {
    this.target = center(bounds)
    this.span = Math.max(5, Math.hypot(...sub(bounds.max, bounds.min)))
    this.fit()
  }

  resize(width: number, height: number) {
    if (this.width === width && this.height === height) return
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    if (this.pristine) this.fit()
  }

  private fit() {
    const { forward, up, right } = basis(look(this.yaw, this.pitch), vertical)
    // Solve both sides of each perspective frustum at once. Near corners need
    // more clearance, so the projected centre differs from the bounds centre.
    const origin = center(this.bounds)
    const points = corners(this.bounds).map(corner => sub(corner, origin))
    const fitAxis = (axis: Vec, slope: number) => {
      const lo = Math.min(...points.map(p => dot(p, axis) + slope * dot(p, forward)))
      const hi = Math.max(...points.map(p => dot(p, axis) - slope * dot(p, forward)))
      return { distance: (hi - lo) / (2 * slope), offset: scale(axis, (lo + hi) / 2) }
    }
    const x = fitAxis(right, halfFov * this.width / this.height * 0.94)
    const y = fitAxis(up, halfFov * clamp(1 - 110 / this.height, 0.62, 0.88))
    const offset = add(x.offset, y.offset)
    // Orbit around the centre elevation even after fitting a wide, shallow floor.
    const shift = -offset[1] / forward[1]
    this.target = add(origin, add(offset, scale(forward, shift)))
    this.distance = Math.max(5, x.distance, y.distance) + shift
  }

  reset() {
    this.mode = 'orbit'
    this.shoulder = false
    this.flight = this.focus = this.transition = undefined
    this.yaw = radians(113)
    this.pitch = radians(-54)
    this.target = center(this.bounds)
    this.pristine = true
    this.fit()
  }

  private orbit() {
    const forward = look(this.yaw, this.pitch)
    const eye = sub(this.target, scale(forward, this.distance))
    return viewFor(eye, forward, this.width, this.height, vertical, halfFov,
      Math.max(0.035, this.distance / 50), Math.max(1000, this.distance + this.span * 3))
  }

  switch(mode: Mode, view?: View) {
    if (mode === 'free' && this.mode !== 'free') {
      const { eye, forward } = view ?? this.orbit()
      this.flight = { eye, yaw: Math.atan2(forward[0], -forward[2]), pitch: Math.asin(clamp(forward[1], -1, 1)) }
    }
    this.mode = mode
    this.focus = this.transition = undefined
    this.flight = mode === 'free' ? this.flight : undefined
  }

  /** Store a director shot as a real orbit, so manual control can take over
   * without a jump. Only an explicit preset change needs a wall-clock tween. */
  frameShot(shot: Shot, start?: number) {
    const animate = start !== undefined && this.mode === 'orbit'
    this.switch('orbit')
    this.pristine = this.shoulder = false
    if (animate) {
      this.transition = { start, shot, from: this.target, distance: this.distance, yaw: this.yaw, pitch: this.pitch }
    } else this.place(shot)
  }

  private place({ target, eye, forward }: Shot) {
    this.target = target
    this.distance = Math.hypot(...sub(eye, target))
    this.yaw = Math.atan2(forward[0], -forward[2])
    this.pitch = Math.asin(clamp(forward[1], -1, 1))
  }

  rotate(dx: number, dy: number) {
    this.transition = undefined
    const limit = radians(88)
    if (this.flight) {
      this.flight.yaw += dx * 0.005
      this.flight.pitch = clamp(this.flight.pitch - dy * 0.005, -limit, limit)
    } else if (this.mode === 'orbit') {
      this.pristine = false
      this.yaw -= dx * 0.006
      this.pitch = clamp(this.pitch - dy * 0.006, -limit, radians(-4))
    }
  }

  pan(dx: number, dy: number) {
    if (this.mode !== 'orbit') return
    this.pristine = false
    this.focus = this.transition = undefined
    const { up, right, focal } = this.orbit()
    this.target = add(this.target, scale(sub(scale(up, dy), scale(right, dx)), this.distance / focal))
  }

  zoom(delta: number) {
    if (this.mode !== 'orbit') return
    this.pristine = false
    this.focus = this.transition = undefined
    this.distance = clamp(this.distance * Math.exp(delta * 0.0012), 1.4, this.span * 6 * Math.max(1, this.height / this.width))
  }

  focusOn(id: number, now: number, instant = false) {
    if (this.mode === 'pov') return
    if (this.mode === 'free') this.switch('orbit')
    this.pristine = false
    this.transition = undefined
    this.focus = { id, start: instant ? -Infinity : now, from: this.target, distance: this.distance }
  }

  get animating() { return !!this.focus || !!this.transition }

  move(keys: ReadonlySet<string>, seconds: number) {
    const flight = this.flight
    if (!flight) return
    const pressed = (...codes: string[]) => Number(codes.some(code => keys.has(code)))
    const { forward, right } = basis(look(flight.yaw, flight.pitch), vertical)
    const v = add(scale(forward, pressed('w') - pressed('s')), scale(right, pressed('d') - pressed('a')))
    v[1] += pressed('e', ' ') - pressed('q', 'c')
    flight.eye = add(flight.eye, scale(unit(v), (keys.has('shift') ? 27 : 8) * clamp(seconds, 0, 0.1)))
  }

  /** Poses already use the replay's shortest-arc interpolation and discontinuity rules. */
  view(now: number, player?: PlayerFrame): View {
    if (this.mode === 'free' && this.flight) {
      const { eye, yaw, pitch } = this.flight
      // Keep close surfaces visible at street level and preserve depth precision at altitude.
      const near = clamp((eye[1] - this.bounds.max[1]) / 40, 0.035, 1)
      return viewFor(eye, look(yaw, pitch), this.width, this.height, vertical, halfFov, near, Math.max(3000, this.span * 6))
    }
    if (this.mode === 'pov') {
      if (canFollow(player)) {
        const p = player!.pose!
        const forward = direction(p.yaw, p.pitch, this.matrix)
        const up = direction(p.yaw, p.pitch + 90, this.matrix)
        const eye = uePoint(position(p, 165 - this.originCm), this.matrix)
        const offset = add(scale(forward, -2.6), add(scale(unit(cross(forward, up)), 0.62), scale(up, 0.36)))
        return viewFor(this.shoulder ? add(eye, offset) : eye, forward, this.width, this.height, up, 0.65)
      }
      this.switch('orbit')
    }
    const move = this.transition
    if (move) {
      const u = 1 - (1 - clamp((now - move.start) / 320, 0, 1)) ** 3
      this.place(move.shot)
      if (u === 1) this.transition = undefined
      else {
        this.target = add(move.from, scale(sub(this.target, move.from), u))
        this.distance = move.distance + (this.distance - move.distance) * u
        this.pitch = move.pitch + (this.pitch - move.pitch) * u
        const angle = this.yaw - move.yaw
        this.yaw = move.yaw + Math.atan2(Math.sin(angle), Math.cos(angle)) * u
      }
    }
    const at = player?.deathPosition ?? (player?.pose && position(player.pose, 85 - this.originCm))
    if (at) {
      const goal = uePoint(at, this.matrix), a = this.focus
      this.pristine = false
      if (a && player?.id === a.id) {
        const u = 1 - (1 - clamp((now - a.start) / 340, 0, 1)) ** 3
        this.target = add(a.from, scale(sub(goal, a.from), u))
        this.distance = a.distance + (Math.min(a.distance, 21) - a.distance) * u
        if (u === 1) this.focus = undefined
      } else this.target = goal
    } else this.focus = undefined
    return this.orbit()
  }
}
