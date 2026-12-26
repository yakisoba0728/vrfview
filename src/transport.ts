import type { Board } from './board.js'
import { clamp } from './geometry.js'
import { svg } from './glyphs.js'
import type { Hud } from './hud.js'
import { t } from './i18n.js'
import type { ReplayEvent } from './model.js'
import { roundIndex } from './time.js'
import { active, button, el, input, select } from './ui.js'

type Controls = { refresh: () => void, showStage: () => void, blocked: () => boolean }
type Selection = { time: number, event?: ReplayEvent }

export class Transport {
  private time: number
  running = false
  private speed = 1
  private loop = false
  private last = 0
  private lead?: Selection
  private fade = 0
  private banner = 0

  constructor(private board: Board, private hud: Hud, private ui: Controls, start: number) {
    this.time = start
    button('play').onclick = () => this.play(!this.running)
    button('back').onclick = () => this.skip(-5000)
    button('forward').onclick = () => this.skip(5000)
    const speeds = select('speeds')
    speeds.value = '1'
    speeds.onchange = () => { this.speed = Number(speeds.value); speeds.blur() }
    button('previous').onclick = () => this.round(this.index - 1)
    button('next').onclick = () => this.round(this.index + 1)
    const loop = button('loop')
    active(loop, false)
    loop.onclick = () => { this.loop = !this.loop; active(loop, this.loop); this.ui.refresh() }
    button('first-hit').onclick = () => this.action(this.board.replay.firstHits[this.index])
    button('plant').onclick = () => this.action(this.board.replay.plants[this.index])
    button('next-kill').onclick = () => this.action(this.nextKill())
    button('lead-in').onclick = () => this.replayLead()
    this.scrubber()
    this.play(false)
  }

  private get index() { return roundIndex(this.board.replay.data.rounds, this.time) }
  frame() { return this.board.replay.frame(this.time) }

  dispose() {
    this.clear()
    clearTimeout(this.banner)
    el('round-banner').hidden = true
  }

  private clear() {
    this.lead = undefined
    this.board.selectedEvent = this.board.spotlight = undefined
    clearTimeout(this.fade)
  }

  private seek(time: number) {
    const { rounds } = this.board.replay.data
    const old = this.index
    this.clear()
    this.time = clamp(time, rounds[0].start, rounds.at(-1)!.end)
    if (old !== this.index) this.board.sketch.cancel()
    this.last = 0
    this.ui.refresh()
  }

  round(index: number) {
    const round = this.board.replay.data.rounds[index]
    if (!round || this.ui.blocked()) return
    this.seek(round.start)
    this.hud.log.filter(undefined, index)
    this.ui.showStage()
  }

  skip(delta: number) { this.seek(this.board.replay.advance(this.time, delta, false)) }

  step(direction: number) {
    this.play(false)
    this.seek(this.board.replay.step(this.time, direction))
  }

  play(value: boolean) {
    if (value && this.ui.blocked()) return
    if (value && this.time >= this.board.replay.data.rounds.at(-1)!.end) this.round(0)
    this.running = value
    this.last = 0
    const toggle = button('play')
    toggle.innerHTML = svg(value ? 'pause' : 'play')
    toggle.setAttribute('aria-label', t(value ? 'pause' : 'play'))
    this.ui.refresh()
  }

  private nextKill() {
    const { replay, selectedEvent } = this.board
    const selected = this.lead?.event ?? selectedEvent
    const index = selected && replay.killIndex.get(selected)
    const next = index !== undefined ? replay.killList[index + 1] : replay.nextKill(this.lead?.time ?? this.time)
    if (this.loop && next && roundIndex(replay.data.rounds, next.t) !== this.index) return
    return next
  }

  marker(direction: number) {
    this.action(this.hud.timeline.adjacent(this.lead?.time ?? this.time, direction))
  }

  private action(event?: ReplayEvent) {
    if (event) this.jump(event.t, event)
  }

  jump(time: number, event?: ReplayEvent) {
    if (this.ui.blocked()) return
    this.play(false)
    this.seek(time)
    this.board.selectedEvent = event
    if (event?.kind === 'kill') {
      this.board.spotlight = event
      this.fade = window.setTimeout(() => { this.board.spotlight = undefined; this.ui.refresh() }, 3200)
    }
    this.hud.log.track(true)
    this.ui.showStage()
  }

  private replayLead() {
    const cue = this.lead ?? { time: this.time, event: this.board.selectedEvent }
    const start = this.board.replay.data.rounds[this.index].start
    if (cue.time <= start || this.ui.blocked()) return
    this.seek(Math.max(start, cue.time - 3000))
    this.lead = cue
    this.ui.showStage()
    this.play(true)
  }

  tick(now: number) {
    if (this.running && this.last) {
      const { replay } = this.board, prior = this.index
      const delta = Math.max(0, now - this.last) * this.speed
      if (this.lead && this.time + delta >= this.lead.time) this.jump(this.lead.time, this.lead.event)
      else {
        if (this.board.selectedEvent) this.clear()
        this.time = replay.advance(this.time, delta, this.loop)
        if (this.index !== prior) {
          this.board.sketch.cancel()
          const round = replay.data.rounds[this.index]
          if (input('skip-buy').checked && round.live !== undefined) {
            this.time = Math.min(round.end - 1, round.live + (this.time - round.start))
          }
          const banner = el('round-banner')
          banner.textContent = t('roundBegin', round.number)
          banner.hidden = false
          clearTimeout(this.banner)
          this.banner = window.setTimeout(() => { banner.hidden = true }, 950)
        }
        if (this.time >= replay.data.rounds.at(-1)!.end) this.play(false)
      }
    }
    this.last = this.running ? now : 0
    button('next-kill').disabled = !this.nextKill()
    return this.frame()
  }

  resumeClock() { this.last = 0 }

  private scrubber() {
    const slider = input('seek'), { timeline } = this.hud
    let drag: { id: number, x: number, moved: boolean, resume: boolean } | undefined
    const bound = (time: number) => {
      const rounds = this.board.replay.data.rounds
      return Math.min(time, rounds[this.index].end - Number(this.index < rounds.length - 1))
    }
    slider.oninput = () => { if (!drag) this.seek(bound(Number(slider.value))) }
    slider.onpointerdown = e => {
      if (e.button !== 0 || drag || this.ui.blocked()) return
      e.preventDefault()
      slider.focus({ preventScroll: true })
      slider.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, moved: false, resume: this.running }
      this.play(false)
      timeline.preview(e.clientX, this.frame())
    }
    slider.onpointermove = e => {
      if (drag && drag.id !== e.pointerId) return
      if (drag && (drag.moved ||= Math.abs(e.clientX - drag.x) > 3)) {
        this.seek(bound(timeline.target(e.clientX, this.frame(), false).time))
      }
      timeline.preview(e.clientX, this.frame(), !drag?.moved)
    }
    slider.onpointerup = e => {
      if (drag?.id !== e.pointerId) return
      const { moved, resume } = drag
      drag = undefined
      const target = timeline.target(e.clientX, this.frame(), !moved)
      if (moved) { this.seek(bound(target.time)); this.play(resume) }
      else this.jump(bound(target.time), target.event)
      timeline.hide()
    }
    slider.onpointercancel = slider.onlostpointercapture = () => {
      if (drag) { this.play(drag.resume); drag = undefined }
      timeline.hide()
    }
    slider.onpointerleave = () => { if (!drag) timeline.hide() }
  }
}
