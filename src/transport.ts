import type { Board } from './board.js'
import { clamp } from './geometry.js'
import { svg } from './glyphs.js'
import type { Hud } from './hud.js'
import { t } from './i18n.js'
import type { MessageKey } from './i18n.js'
import type { Frame, JumpKind } from './playback.js'
import type { ReplayEvent } from './model.js'
import { speeds } from './playback.js'
import { lastSeekTime, liveStart, preciseTime, roundIndex } from './time.js'
import { active, button, el, input, select, setDisabled } from './ui.js'

type Controls = { message?: (key: MessageKey) => void, refresh: () => void, showStage: () => void, cancel: () => void, blocked: () => boolean, playing?: () => void, seek?: (time: number) => void }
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
    this.setSpeed(1)
    select('speeds').onchange = () => this.setSpeed(Number(select('speeds').value))
    button('previous').onclick = () => this.round(this.index - 1)
    button('next').onclick = () => this.round(this.index + 1)
    const loop = button('loop')
    active(loop, false)
    loop.onclick = () => { this.loop = !this.loop; active(loop, this.loop); this.ui.refresh() }
    button('live').onclick = () => {
      const live = liveStart(this.board.replay.data.rounds[this.index])
      if (live !== undefined) this.jump(live)
    }
    button('first-hit').onclick = () => this.action(this.board.replay.firstAction(this.index))
    button('plant').onclick = () => this.action(this.board.replay.plants[this.index])
    button('next-kill').onclick = () => this.action(this.nextKill())
    button('lead-in').onclick = () => this.replayLead()
    for (const [id, kind, step] of [
      ['prev-utility', 'utility', -1], ['next-utility', 'utility', 1], ['next-plant', 'plant', 1],
      ['prev-marker', 'marker', -1], ['next-marker', 'marker', 1],
    ] as const) {
      button(id).onclick = () => {
        el('event-jumps').hidePopover()
        this.navigate(kind, step)
      }
    }
    this.scrubber()
    this.play(false)
  }

  get rate() { return this.speed }
  get index() { return roundIndex(this.board.replay.data.rounds, this.time) }
  frame() { return this.board.replay.frame(this.time) }

  localize() {
    button('play').setAttribute('aria-label', t(this.running ? 'pause' : 'play'))
    const banner = el('round-banner')
    if (!banner.hidden) banner.textContent = t('roundBegin', this.board.replay.data.rounds[this.index].number)
  }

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
    this.clear()
    this.time = clamp(time, rounds[0].start, rounds.at(-1)!.end)
    this.ui.seek?.(this.time)
    el('round-banner').hidden = true
    this.ui.cancel()
    this.last = 0
    this.ui.refresh()
  }

  round(index: number) {
    const round = this.board.replay.data.rounds[index]
    if (!round || this.ui.blocked()) return
    this.play(false)
    this.seek(round.start)
    this.hud.log.filter(undefined, index)
    this.ui.showStage()
  }

  private move(time: number) {
    const index = this.index
    this.seek(time)
    if (index !== this.index) this.ui.showStage()
  }

  skip(delta: number) {
    if (!this.ui.blocked()) this.move(this.board.replay.advance(this.time, delta, false))
  }

  step(direction: number) {
    if (this.ui.blocked()) return
    this.play(false)
    this.move(this.board.replay.step(this.time, direction))
  }

  private setSpeed(value: number) {
    if (speeds.includes(value)) this.speed = value
    select('speeds').value = String(this.speed)
  }

  speedStep(direction: -1 | 1) {
    if (!this.ui.blocked()) this.setSpeed(speeds[clamp(speeds.indexOf(this.speed) + direction, 0, speeds.length - 1)])
  }

  play(value: boolean) {
    if (value && this.ui.blocked()) return
    if (value && this.time >= this.board.replay.data.rounds.at(-1)!.end) this.round(0)
    if (value) this.ui.playing?.()
    this.running = value
    this.last = 0
    const toggle = button('play')
    toggle.innerHTML = svg(value ? 'pause' : 'play')
    this.localize()
    this.ui.refresh()
  }

  private nextKill() {
    const { replay, selectedEvent } = this.board
    return replay.nextInRound(this.lead?.time ?? this.time, this.lead?.event ?? selectedEvent)
  }

  navigate(kind: JumpKind, direction: -1 | 1) {
    if (this.ui.blocked()) return
    const cue = this.lead ?? { time: this.time, event: this.board.selectedEvent }
    const event = this.board.replay.adjacent(kind, direction, cue.time, cue.event)
    if (event) this.jump(event.t, event)
    else this.ui.message?.(kind === 'plant' ? 'noLaterPlant' : kind === 'utility' ? 'noMoreUtility' : 'noMoreMarkers')
  }

  private action(event?: ReplayEvent) {
    if (event) this.jump(event.t, event)
  }

  jump(time: number, event?: ReplayEvent, lead = false) {
    if (this.ui.blocked()) return
    this.play(false)
    this.seek(time)
    this.board.selectedEvent = event
    if (event?.kind === 'kill') {
      this.board.spotlight = event
      this.fade = window.setTimeout(() => { this.board.spotlight = undefined; this.ui.refresh() }, 3200)
    }
    this.hud.log.resume(this.index)
    this.ui.showStage()
    if (lead) this.replayLead()
  }

  goToMark(mark: Bookmark, lead: boolean) {
    if (this.ui.blocked()) return
    const { replay } = this.board
    const time = replay.data.rounds[mark.round].start + mark.offset
    this.jump(time, mark.ordinal === undefined ? undefined : replay.events[mark.round][mark.ordinal], lead)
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
        this.time = replay.advance(this.time, delta, this.loop, input('skip-buy').checked)
        if (this.index !== prior) {
          this.ui.showStage()
          this.ui.cancel()
          const round = replay.data.rounds[this.index]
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
    const next = this.nextKill()
    setDisabled('next-kill', !next, t(next ? 'nextKillHint' : 'noNextKill'))
    return this.frame()
  }

  resumeClock() { this.last = 0 }

  private scrubber() {
    const slider = input('seek'), { timeline } = this.hud
    let drag: { id: number, x: number, moved: boolean, resume: boolean, time: number } | undefined
    const { rounds } = this.board.replay.data
    const bound = (time: number) => clamp(time, rounds[this.index].start, lastSeekTime(rounds, this.index))
    const restore = (time: number, resume: boolean) => {
      this.seek(time)
      this.play(resume && this.time < rounds.at(-1)!.end)
    }
    slider.oninput = () => { if (!drag && !this.ui.blocked()) this.seek(bound(Number(slider.value))) }
    slider.onkeydown = e => {
      if (drag || e.isComposing || e.altKey || e.metaKey || e.ctrlKey || this.ui.blocked()) return
      const r = this.board.replay.data.rounds[this.index], step = e.shiftKey ? 100 : 1000
      const target: Record<string, number> = {
        ArrowLeft: this.time - step, ArrowRight: this.time + step, ArrowUp: this.time + step, ArrowDown: this.time - step,
        Home: r.start, End: r.end, PageUp: this.time + 5000, PageDown: this.time - 5000,
      }
      if (!Object.hasOwn(target, e.key)) return
      e.preventDefault()
      this.jump(bound(Math.max(r.start, Math.round(target[e.key]))))
      timeline.hide()
    }
    slider.onpointerdown = e => {
      if (e.button !== 0 || drag || this.ui.blocked()) return
      e.preventDefault()
      slider.focus({ preventScroll: true })
      slider.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, moved: false, resume: this.running, time: this.time }
      this.play(false)
      timeline.preview(e.clientX, this.index)
    }
    slider.onpointermove = e => {
      if (drag && drag.id !== e.pointerId) return
      if (drag) drag.moved ||= Math.abs(e.clientX - drag.x) >= (e.pointerType === 'touch' ? 8 : 4)
      const target = timeline.preview(e.clientX, this.index, !drag?.moved)
      if (drag?.moved) this.seek(bound(target.time))
    }
    slider.onpointerup = e => {
      if (drag?.id !== e.pointerId) return
      const { moved, resume } = drag
      drag = undefined
      const target = timeline.target(e.clientX, this.index, !moved)
      if (moved) restore(bound(target.time), resume)
      else this.jump(bound(target.time), target.event)
      timeline.hide()
      slider.blur()
    }
    slider.onpointercancel = slider.onlostpointercapture = () => {
      if (drag) {
        const { time, resume } = drag
        drag = undefined
        restore(time, resume)
      }
      timeline.hide()
    }
    slider.onpointerleave = () => { if (!drag) timeline.hide() }
  }
}

type Bookmark = { round: number, offset: number, ordinal?: number }
const order = (a: Bookmark, b: Bookmark) =>
  a.round - b.round || a.offset - b.offset || (a.ordinal ?? -1) - (b.ordinal ?? -1)

/** One installation owns these numeric cues. They never become part of the replay or coaching data. */
export class Bookmarks {
  readonly entries: Bookmark[] = []

  position(mark: Bookmark) {
    let lo = 0, hi = this.entries.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (order(this.entries[mid], mark) < 0) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  visible(mark: Bookmark, hidden: boolean) {
    return hidden ? this.position({ ...mark, ordinal: Infinity }) : this.entries.length
  }

  toggle(mark: Bookmark) {
    const i = this.position(mark)
    if (this.entries[i] && !order(this.entries[i], mark)) {
      this.entries.splice(i, 1)
      return 'bookmarkRemoved'
    }
    if (this.entries.length >= 64) return 'bookmarkFull'
    this.entries.splice(i, 0, mark)
    return 'bookmarkAdded'
  }
}

export class BookmarkControls {
  private readonly marks = new Bookmarks()
  private readonly list = el('bookmark-list')
  private readonly ticks = el('bookmark-ticks')
  private visible = -1
  private round = -1
  private selected = -1

  constructor(private board: Board, private transport: Transport, private notify: (key: MessageKey) => void) {
    button('bookmark-toggle').onclick = () => this.toggle(this.here(transport.frame()))
    button('bookmark-prev').onclick = () => this.move(-1)
    button('bookmark-next').onclick = () => this.move(1)
    this.list.onclick = e => {
      const target = e.target instanceof Element && e.target.closest('button')
      if (!target) return
      const i = Number(target.dataset.mark), mark = this.marks.entries[i]
      if (!mark || i >= this.marks.visible(this.here(transport.frame()), board.hideResults)) return
      if (target.dataset.action === 'remove') {
        this.toggle(mark)
        const next = this.list.querySelectorAll<HTMLButtonElement>('[data-action=remove]')
        const focus = next[Math.min(i, next.length - 1)] ?? button('bookmark-toggle')
        focus.focus()
      } else transport.goToMark(mark, target.dataset.action === 'lead')
    }
    this.localize()
  }

  private here(frame: Frame): Bookmark {
    return { round: frame.index, offset: Math.floor(frame.t - frame.round.start),
      ordinal: this.board.replay.ordinal(frame.index, this.board.selectedEvent) }
  }

  private toggle(mark: Bookmark) {
    this.notify(this.marks.toggle(mark))
    this.localize()
  }

  private move(step: -1 | 1) {
    const current = this.here(this.transport.frame()), position = this.marks.position(current)
    const here = this.marks.entries[position]
    const index = step < 0 ? position - 1 : position + Number(!!here && !order(here, current))
    const mark = this.marks.entries[index]
    if (mark && index < this.marks.visible(current, this.board.hideResults)) {
      this.transport.goToMark(mark, false)
      this.list.querySelector<HTMLButtonElement>('[data-mark="' + index + '"]')?.focus()
    }
  }

  localize() {
    this.visible = -1
    this.watch(this.transport.frame())
  }

  watch(frame: Frame) {
    const { entries } = this.marks
    if (!entries.length && !this.visible) return
    const current = this.here(frame), count = this.marks.visible(current, this.board.hideResults)
    const i = this.marks.position(current), same = i < count && !order(entries[i], current)
    const selected = same ? i : -1
    if (this.visible !== count || this.round !== frame.index) {
      this.round = frame.index
      // Match the scrubber’s 5px inset. Ticks stay outside its event lanes and hit testing.
      this.ticks.replaceChildren(...entries.slice(0, count).filter(e => e.round === frame.index).map(mark => {
        const tick = document.createElement('i')
        tick.style.left = 100 * mark.offset / (frame.round.end - frame.round.start) + '%'
        return tick
      }))
    }
    if (this.visible !== count) {
      this.visible = count
      const focused = this.list.contains(document.activeElement)
      this.list.replaceChildren(...entries.slice(0, count).map((entry, index) => this.row(entry, index)))
      el('bookmark-empty').hidden = count !== 0
      if (focused) button('bookmark-toggle').focus({ preventScroll: true })
      this.selected = -2
    }
    if (selected !== this.selected) {
      this.list.children[this.selected]?.removeAttribute('aria-current')
      this.list.children[selected]?.setAttribute('aria-current', 'true')
      this.selected = selected
      active(button('bookmark-toggle'), same)
    }
    setDisabled('bookmark-prev', i === 0 || !count)
    setDisabled('bookmark-next', i + Number(same) >= count)
  }

  private row(mark: Bookmark, index: number) {
    const row = document.createElement('li')
    const label = [t('round', mark.round + 1), preciseTime(mark.offset)]
    if (mark.ordinal !== undefined) label.push(t('bookmarkEvent', mark.ordinal + 1))
    const title = label.join(' · ')
    for (const [action, text] of [['jump', title], ['lead', t('leadIn')], ['remove', t('deleteMark')]]) {
      const node = document.createElement('button')
      node.dataset.mark = String(index)
      node.dataset.action = action
      node.textContent = text
      if (action !== 'jump') node.setAttribute('aria-label', text + ' · ' + title)
      row.append(node)
    }
    return row
  }
}
