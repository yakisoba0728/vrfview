import type { Board, Target } from './board.js'
import { clamp, distance } from './geometry.js'
import { t } from './i18n.js'
import type { MapControls } from './map-controls.js'
import { side } from './model.js'
import type { Point } from './model.js'
import type { Transport } from './transport.js'
import { el, setText } from './ui.js'

type Drag = { id: number, start: Point, previous: Point, moved: boolean }
type CellHit = { valid(): boolean, activate(): void }
type Handlers = { refresh: () => void, follow: (id?: number) => void, inspect?: (world: Point) => CellHit | undefined }

export class BoardInput {
  private pointer?: Drag
  private mouse?: Point
  private hint = el('board-tip')
  private choices = el('player-choices')
  private cell?: CellHit
  private events = new AbortController()

  constructor(private board: Board, private maps: MapControls, private playback: Transport, private ui: Handlers) {
    const { canvas, sketch } = board
    const { signal } = this.events
    const local = (e: MouseEvent): Point => {
      const rect = canvas.getBoundingClientRect()
      return [e.clientX - rect.left, e.clientY - rect.top]
    }
    canvas.addEventListener('wheel', e => {
      e.preventDefault()
      this.hide()
      const delta = e.deltaY * (e.deltaMode ? 16 : 1)
      const q = local(e)
      board.zoom(Math.exp(-clamp(delta, -300, 300) * 0.0016), q)
      this.coordinates(q)
      ui.refresh()
    }, { passive: false, signal })
    canvas.addEventListener('dblclick', () => {
      if (!maps.calibrating && sketch.tool === 'pan' && this.choices.hidden) ui.follow()
    }, { signal })
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0 || this.pointer) return
      this.hide()
      const q = local(e)
      if (maps.calibrating) { maps.worldPoint(q); return }
      canvas.setPointerCapture(e.pointerId)
      this.pointer = { id: e.pointerId, start: q, previous: q, moved: false }
      if (sketch.tool !== 'pan') {
        playback.play(false)
        sketch.begin(playback.frame().index, board.camera.world(q))
      }
    }, { signal })
    canvas.addEventListener('pointermove', e => {
      const q = local(e), pointer = this.pointer
      if (!pointer) {
        if (e.pointerType !== 'touch' && this.choices.hidden) {
          this.mouse = q
          this.hover(q)
        }
        return
      }
      if (pointer.id !== e.pointerId) return
      pointer.moved ||= distance(q, pointer.start) > (e.pointerType === 'touch' ? 8 : 3)
      if (sketch.tool !== 'pan') sketch.move(board.camera.world(q))
      else if (pointer.moved) board.pan(q[0] - pointer.previous[0], q[1] - pointer.previous[1])
      pointer.previous = q
      ui.refresh()
    }, { signal })
    canvas.addEventListener('pointerup', e => {
      if (this.pointer?.id !== e.pointerId) return
      const q = local(e)
      const click = !this.pointer.moved && distance(q, this.pointer.start) <= (e.pointerType === 'touch' ? 8 : 3)
      this.pointer = undefined
      if (sketch.tool !== 'pan') sketch.finish()
      else if (click) this.choose(q, e.pointerType === 'touch')
      ui.refresh()
    }, { signal })
    // On short maps the new menu can cover the tap. Suppress the compatibility click
    // from that touch only, leaving the next touch on a menu button intact.
    canvas.addEventListener('touchend', e => {
      if (!this.choices.hidden) e.preventDefault()
    }, { signal, passive: false })
    const cancel = (e: PointerEvent) => {
      if (this.pointer?.id !== e.pointerId) return
      this.cancel()
      ui.refresh()
    }
    canvas.addEventListener('pointercancel', cancel, { signal })
    canvas.addEventListener('lostpointercapture', cancel, { signal })
    canvas.addEventListener('pointerleave', () => {
      this.mouse = undefined
      this.hint.hidden = true
      el('coordinates').textContent = ''
    }, { signal })
    document.addEventListener('pointerdown', e => {
      if (e.target instanceof Element && !this.choices.contains(e.target)) this.hide()
    }, { signal })
  }

  hide() {
    this.mouse = this.cell = undefined
    this.hint.hidden = this.choices.hidden = true
    if (this.choices.childElementCount) this.choices.replaceChildren()
  }

  dismiss() {
    if (this.choices.hidden) return false
    this.hide()
    this.board.canvas.focus({ preventScroll: true })
    return true
  }

  cancel() {
    const { canvas, sketch } = this.board
    const id = this.pointer?.id
    this.pointer = undefined
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
    sketch.cancel()
    this.hide()
  }

  dispose() {
    this.events.abort()
    this.cancel()
  }

  private place(el: HTMLElement, [x, y]: Point) {
    const { width, height } = this.board.camera
    const w = el.offsetWidth, h = el.offsetHeight
    el.style.left = clamp(x + 18, 6, width - w - 6) + 'px'
    el.style.top = clamp(y + h + 24 > height ? y - h - 18 : y + 18, 6, height - h - 6) + 'px'
  }

  private coordinates(q: Point) {
    const [x, y] = this.board.camera.world(q)
    setText('coordinates', 'X ' + Math.round(x) + '   Y ' + Math.round(y) + ' cm')
  }

  refreshHover() {
    if (this.cell && !this.cell.valid()) {
      if (this.choices.contains(document.activeElement)) this.dismiss()
      else this.hide()
    }
    if (this.mouse && !this.hint.hidden) this.hover(this.mouse, true)
  }

  private hover(q: Point, stationary = false) {
    const { board, hint } = this
    this.coordinates(q)
    const value = !this.maps.calibrating && board.sketch.tool === 'pan' && board.tooltip(q)
    hint.hidden = !value
    if (!value || stationary && hint.textContent === value) return
    hint.textContent = value
    this.place(hint, q)
  }

  private choose(q: Point, touch: boolean) {
    const hits = this.board.pick(q, touch)
    // A shared target pauses for a choice. Isolated cell jumps remain a paused-only action.
    const cell = hits.length || !this.playback.running ? this.ui.inspect?.(this.board.camera.world(q)) : undefined
    if (!hits.length) { cell?.activate(); return }
    if (hits.length === 1 && !cell) {
      const { p, death } = hits[0]
      if (death) this.playback.jump(death.t, death)
      else this.ui.follow(p)
      return
    }
    this.playback.play(false)
    const { art, info, replay } = this.board
    const { round } = this.playback.frame()
    const item = (hit: Target) => {
      const player = info.players.get(hit.p)!
      const option = document.createElement('button')
      option.className = side(player.team, round)
      option.title = this.board.title(hit)
      option.setAttribute('aria-label', option.title)
      if (hit.death) {
        option.dataset.time = String(hit.death.t)
        option.dataset.kill = String(replay.killIndex.get(hit.death))
      } else option.dataset.player = String(hit.p)
      const portrait = player.agent && art.portraits.get(player.agent)
      if (portrait) {
        const img = document.createElement('img')
        img.className = 'portrait-image'
        img.draggable = false
        img.alt = ''
        img.src = portrait.src
        option.append(img)
      }
      const label = document.createElement('span')
      label.textContent = info.name(hit.p) + (hit.death ? ' ×' : '')
      option.append(label)
      return option
    }
    const heading = document.createElement('strong')
    heading.textContent = t(cell ? 'chooseMapTarget' : 'selectPlayer')
    this.choices.setAttribute('aria-label', heading.textContent)
    this.choices.replaceChildren(heading, ...hits.map(item))
    if (cell) {
      this.cell = cell
      const option = document.createElement('button')
      option.dataset.cell = ''
      option.textContent = t('firstInCell')
      option.onclick = () => {
        if (this.cell !== cell) return
        this.dismiss()
        cell.activate()
      }
      this.choices.append(option)
    }
    this.choices.hidden = false
    this.place(this.choices, q)
    this.choices.querySelector('button')?.focus({ preventScroll: true })
  }
}
