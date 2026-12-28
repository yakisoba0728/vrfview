import { distance } from '../geometry.js'
import type { Point } from '../model.js'
import type { Camera3D, Mode } from './camera.js'

type Actions = {
  camera: () => Camera3D
  refresh: () => void
  pan: (dx: number, dy: number) => void
  click: (point: Point, double: boolean) => boolean
  mode: (mode: Mode) => void
  shoulder: () => void
  director: () => void
  manual: () => void
}

export class CameraInput {
  private keys = new Set<string>()
  private pointers = new Map<number, Point>()
  private drag?: { start: Point, pan: boolean, moved: boolean }
  private lastClick?: { point: Point, time: number }
  private last = 0

  constructor(canvas: HTMLCanvasElement, private actions: Actions, signal: AbortSignal) {
    const point = (e: PointerEvent): Point => {
      const r = canvas.getBoundingClientRect()
      return [e.clientX - r.left, e.clientY - r.top]
    }
    const { pointers } = this
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.button !== 2 || pointers.size >= 2) return
      e.preventDefault()
      canvas.focus({ preventScroll: true })
      canvas.setPointerCapture(e.pointerId)
      const start = point(e)
      if (!pointers.size) this.drag = { start, pan: e.button === 2 || e.shiftKey, moved: false }
      else if (this.drag) this.drag.moved = true
      pointers.set(e.pointerId, start)
    }, { signal })
    canvas.addEventListener('pointermove', e => {
      const previous = pointers.get(e.pointerId)
      if (!previous || !this.drag) return
      const next = point(e), camera = actions.camera()
      if (!this.drag.moved && distance(next, this.drag.start) < 4) return
      this.drag.moved = true
      this.lastClick = undefined
      actions.manual()
      const dx = next[0] - previous[0], dy = next[1] - previous[1]
      if (pointers.size === 2) {
        const other = [...pointers.values()].find(p => p !== previous)!
        const ratio = Math.max(1, distance(other, previous)) / Math.max(1, distance(other, next))
        camera.zoom(Math.log(ratio) / 0.0012)
        if (camera.mode === 'orbit') actions.pan(dx / 2, dy / 2)
      } else if (camera.mode === 'orbit' && this.drag.pan) actions.pan(dx, dy)
      else camera.rotate(dx, dy)
      pointers.set(e.pointerId, next)
      actions.refresh()
    }, { signal })
    const release = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return
      const drag = this.drag
      if (!pointers.size) this.drag = undefined
      if (e.type !== 'pointerup' || !drag || drag.moved || drag.pan) return
      const q = point(e), last = this.lastClick
      if (distance(q, drag.start) > 8) return
      const double = !!last && e.timeStamp - last.time < 380 && distance(q, last.point) < 12
      const picked = actions.click(q, double)
      this.lastClick = picked && !double ? { point: q, time: e.timeStamp } : undefined
    }
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      canvas.addEventListener(event, release, { signal })
    }
    canvas.addEventListener('contextmenu', e => e.preventDefault(), { signal })
    canvas.addEventListener('wheel', e => {
      if (actions.camera().mode !== 'orbit') return
      e.preventDefault()
      actions.manual()
      actions.camera().zoom(e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 400 : 1))
      actions.refresh()
    }, { passive: false, signal })
    window.addEventListener('keyup', e => {
      this.keys.delete(keyOf(e))
      if (!e.shiftKey) this.keys.delete('shift')
    }, { signal })
    window.addEventListener('blur', () => this.clear(), { signal })
    document.addEventListener('visibilitychange', () => this.clear(), { signal })
  }

  clear() {
    this.keys.clear()
    this.pointers.clear()
    this.drag = this.lastClick = undefined
    this.last = 0
  }

  keydown(e: KeyboardEvent) {
    const key = keyOf(e)
    const mode = key === 'o' ? 'orbit' : key === 'g' ? 'free' : key === 'i' ? 'pov' : undefined
    if (mode) {
      if (!e.repeat) this.actions.mode(mode)
    } else if (key === 't' && this.actions.camera().mode === 'pov') {
      if (!e.repeat) this.actions.shoulder()
    } else if (key === 'd' && this.actions.camera().mode !== 'free') {
      if (!e.repeat) this.actions.director()
    } else if (this.actions.camera().mode === 'free' && ['w', 'a', 's', 'd', 'q', 'c', 'e', ' ', 'shift'].includes(key)) {
      if (!this.moving) this.last = performance.now()
      this.keys.add(key)
      if (e.shiftKey) this.keys.add('shift')
      this.actions.refresh()
    } else return false
    e.preventDefault()
    return true
  }

  get moving() { return this.keys.size > Number(this.keys.has('shift')) }

  update(now: number) {
    if (this.moving) this.actions.camera().move(this.keys, (now - this.last) / 1000)
    this.last = now
  }
}

// Physical letter keys remain usable with a Korean input layout.
function keyOf(e: KeyboardEvent) {
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(-1).toLowerCase() : e.key.toLowerCase()
}
