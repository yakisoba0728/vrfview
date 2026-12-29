import type { Board } from './board.js'
import { join, roundCaption } from './descriptions.js'
import { t } from './i18n.js'
import { side } from './model.js'
import type { ReplayEvent } from './model.js'
import { objective, preciseTime, timeText, upperBound, utility } from './playback.js'
import type { Frame } from './playback.js'
import { active, button, el, escapeHTML as esc, select } from './ui.js'

function matches(e: ReplayEvent, mode: string) {
  if (e.targeting) return e.targeting !== 'cursor' && mode === 'utility'
  if (mode === 'kill') return e.kind === 'kill'
  if (mode === 'combat') return e.kind === 'damage' || e.kind === 'shot'
  if (mode === 'spike') return objective.has(e.kind)
  if (mode === 'utility') return (e.kind !== 'patch' && utility.has(e.kind)) || e.kind === 'ability' || e.kind === 'ultimate'
  return !['fuse', 'progress', 'shot', 'damage', 'patch'].includes(e.kind)
}

type Entry = { t: number, event?: ReplayEvent }
// Estimate only rows outside the mounted range. Visible KO/EN labels can wrap to any height.
const rowHeight = 44, overscan = 10, denseThreshold = 100

export class EventLog {
  private log = el('log')
  private index = -1
  private mode = 'all'
  private dirty = true
  private nodes: HTMLButtonElement[] = []
  private entries: Entry[] = []
  private first = 0
  private visibleThrough = Infinity
  private cursor = -1
  private follow = true
  private reveal = true
  private anchor = 0
  private player = 0

  constructor(private board: Board) {
    this.log.onscroll = () => {
      if (!this.log.clientHeight || Math.abs(this.log.scrollTop - this.anchor) <= 1) return
      this.track(false)
      if (this.dense && !this.dirty) this.scroll()
    }
    this.log.onwheel = () => this.track(false)
    this.log.onkeydown = e => this.key(e)
    this.log.ontouchmove = () => this.track(false)
    this.track(true)
    this.log.replaceChildren()
  }

  localize() {
    const { data } = this.board.replay
    const filters = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-filter]'))
    select('event-filter').replaceChildren(...filters.map(node => new Option(
      node.dataset.filter === 'all' ? t('keyShort') : node.textContent ?? '', node.dataset.filter)))
    select('event-filter').value = this.mode
    select('event-round').replaceChildren(...data.rounds.map((r, i) => new Option('R' + r.number, String(i))))
    select('event-round').value = String(Math.max(0, this.index))
    select('event-player').replaceChildren(new Option(t('allOption'), '0'),
      ...data.players.map(p => new Option(this.board.info.name(p.id), String(p.id))))
    select('event-player').value = String(this.player)
    select('event-player').options[0].title = t('allPlayers')
    this.invalidate()
  }

  invalidate() {
    this.dirty = true
    if (el('events-panel').hidden && this.nodes.length) {
      this.log.replaceChildren()
      this.nodes = []
      this.first = 0
      this.cursor = -1
    }
  }

  resize() { this.reveal = this.follow; if (this.dense) this.dirty = true }

  resume(index: number) {
    if (this.index !== index) this.filter(this.mode, index)
    else this.track(true)
  }

  track(value: boolean) {
    this.follow = value
    this.reveal = value
    active(button('current-event'), value)
  }

  filter(mode = this.mode, index = this.index) {
    this.index = index
    this.mode = mode
    this.player = Number(select('event-player').value)
    this.dirty = true
    this.track(true)
    this.log.scrollTop = this.anchor = this.first = 0
  }

  event(i: number) { return this.entries[i]?.event }

  private get dense() { return this.entries.length > denseThreshold }
  private get last() { return this.first + this.nodes.length }
  private node(i: number) { return this.nodes[i - this.first] }
  private focused() {
    const i = this.nodes.findIndex(node => node === document.activeElement)
    return i === -1 ? -1 : i + this.first
  }

  private row(i: number) {
    const { replay, info } = this.board, { t: time, event } = this.entries[i]
    const round = replay.data.rounds[event ? this.index : i]
    const hidden = i > this.visibleThrough
    const who = event ? side(info.players.get(event.p ?? 0)?.team, round) : hidden ? 'unknown' : side(round.winner, round)
    const text = event ? info.describe(event) : hidden ? t('round', round.number) : roundCaption(round)
    const exact = event ? preciseTime(time - round.start) : timeText(time - replay.data.rounds[0].start)
    const title = event ? join(t('jumpEvent'), info.detail(event)) : join(t('jumpRound'), t('matchElapsed'))
    const badges = event?.kind === 'kill' ? info.badges(event) : ''
    return `<button class="log-row ${who}" data-time="${time}" data-entry="${i}" title="${esc(title)}">
      <time>${exact}</time><span class="event-icon">${event ? info.icon(event) : ''}</span>
      <span>${esc(text)}${badges ? '<span class="badges">' + badges + '</span>' : ''}</span></button>`
  }

  private mark(prior?: number) {
    const start = prior === undefined ? this.first : Math.max(this.first, Math.min(prior, this.cursor))
    const end = prior === undefined ? this.last : Math.min(this.last, Math.max(prior, this.cursor) + 1)
    for (let i = start; i < end; i++) {
      const node = this.node(i)
      node.classList.toggle('past', i <= this.cursor)
      node.classList.toggle('now', i === this.cursor)
      node.setAttribute('aria-current', String(i === this.cursor))
    }
  }

  private mount(center: number, focus = this.focused(), force = false) {
    const count = this.entries.length
    const limit = this.dense ? Math.ceil(this.log.clientHeight / rowHeight) + 2 * overscan : count
    const first = Math.max(0, Math.min(count - limit, center - Math.floor(limit / 2)))
    if (!force && first === this.first) return
    const end = Math.min(count, first + limit)
    const space = (rows: number) => rows ? '<div aria-hidden="true" style="height:' + rows * rowHeight + 'px"></div>' : ''
    const rows = []
    for (let i = first; i < end; i++) rows.push(this.row(i))
    this.first = first
    this.log.innerHTML = count ? space(first) + rows.join('') + space(count - end) : '<div class="empty">' + t('noEvents') + '</div>'
    this.nodes = Array.from(this.log.querySelectorAll<HTMLButtonElement>('[data-time]'))
    this.mark()
    if (focus >= 0) (this.node(focus) ?? this.log).focus({ preventScroll: true })
  }

  /** Preserve an actual row's top while changing the estimated heights on either side. */
  private scroll() {
    const box = this.log.getBoundingClientRect(), n = this.entries.length
    if (!this.nodes.length) return
    const top = this.nodes[0].getBoundingClientRect().top, bottom = this.nodes.at(-1)!.getBoundingClientRect().bottom
    if ((!this.first || top < box.top - 2 * rowHeight) && (this.last === n || bottom > box.bottom + 2 * rowHeight)) return
    const end = this.log.scrollHeight - this.log.scrollTop - box.height <= 1
    let anchor: number, offset: number
    if (top > box.top) {
      anchor = Math.max(0, this.first - Math.ceil((top - box.top) / rowHeight))
      offset = top - box.top + (anchor - this.first) * rowHeight
    } else if (bottom <= box.top) {
      anchor = Math.min(n - 1, this.last + Math.floor((box.top - bottom) / rowHeight))
      offset = bottom - box.top + (anchor - this.last) * rowHeight
    } else {
      const index = this.nodes.findIndex(node => node.getBoundingClientRect().bottom > box.top)
      anchor = this.first + index
      offset = this.nodes[index].getBoundingClientRect().top - box.top
    }
    this.mount(anchor + Math.floor(box.height / (rowHeight * 2)))
    const y = this.node(anchor)?.getBoundingClientRect().top
    if (end) this.log.scrollTop = this.log.scrollHeight
    else if (y !== undefined) this.log.scrollTop += y - box.top - offset
    this.anchor = this.log.scrollTop
  }

  private key(e: KeyboardEvent) {
    if (!['PageUp', 'PageDown', 'Home', 'End', 'Tab'].includes(e.key)) return
    this.track(false)
    if (!this.dense || this.dirty || e.altKey || e.ctrlKey || e.metaKey) return
    const current = this.focused(), n = this.entries.length
    const page = Math.max(1, Math.floor(this.log.clientHeight / rowHeight))
    let next: number
    if (e.key === 'Tab') {
      next = current + (e.shiftKey ? -1 : 1)
      if (current < 0 || next < 0 || next >= n || this.node(next)) return
    } else if (e.key === 'Home' || e.key === 'End') next = e.key === 'Home' ? 0 : n - 1
    else next = Math.max(0, Math.min(n - 1, Math.max(0, current) + (e.key === 'PageDown' ? page : -page)))
    e.preventDefault()
    if (!this.node(next)) this.mount(next, -1)
    this.node(next).focus()
  }

  private position(frame: Frame) {
    if (this.index !== frame.index && this.mode !== 'rounds') return -1
    const i = upperBound(this.entries, frame.t) - 1
    const selected = this.board.selectedEvent
    if (selected?.t === frame.t) {
      for (let j = i; j >= 0 && this.entries[j].t === frame.t; j--) if (this.entries[j].event === selected) return j
    }
    return i
  }

  private build(frame: Frame) {
    this.dirty = false
    const { mode, index } = this, { replay } = this.board
    const scroll = this.log.scrollTop, focused = this.entries[this.focused()]
    document.querySelectorAll<HTMLElement>('[data-filter]').forEach(b => active(b, b.dataset.filter === mode))
    select('event-round').value = String(index)
    select('event-filter').value = mode
    const browsing = el('browsing')
    browsing.hidden = index === frame.index || mode === 'rounds'
    if (!browsing.hidden) {
      browsing.textContent = t('browsing', replay.data.rounds[index].number, frame.round.number)
      this.track(false)
    }
    select('event-player').disabled = mode === 'rounds'
    this.visibleThrough = this.board.hideResults ? frame.index - Number(frame.phase !== 'POST-ROUND') : Infinity
    this.entries = mode === 'rounds' ? replay.data.rounds.map(r => ({ t: r.start })) :
      replay.events[index].filter(e => matches(e, mode) &&
        (!this.player || this.player === e.p || this.player === e.target || this.player === e.caster ||
          this.player === e.credit || e.assists?.some(a => a.p === this.player)))
        .map(event => ({ t: event.t, event }))
    const focus = focused ? this.entries.findIndex(row => row.event === focused.event && row.t === focused.t) : -1
    this.cursor = this.position(frame)
    this.mount(this.follow ? this.cursor : focus >= 0 ? focus : this.first + Math.floor(this.nodes.length / 2), focus, true)
    this.log.scrollTop = scroll
    this.anchor = this.log.scrollTop
    this.reveal = this.follow
  }

  update(frame: Frame, changed: boolean) {
    if (changed) this.filter(this.mode, frame.index)
    if (el('events-panel').hidden || el('inspector').hidden) { this.reveal = true; return }
    if (this.dirty) this.build(frame)
    const index = this.position(frame), prior = this.cursor
    this.cursor = index
    if (this.dense && this.follow && (Math.max(0, index) < this.first || index >= this.last)) {
      this.mount(index)
      this.reveal = true
    } else if (prior !== index) {
      this.mark(prior)
      if (this.follow) {
        const row = this.node(index)?.getBoundingClientRect(), box = this.log.getBoundingClientRect()
        const edge = Math.max(0, Math.min((box.height - (row?.height ?? 0)) / 2, box.height * 0.2))
        this.reveal ||= !row || row.top < box.top + edge || row.bottom > box.bottom - edge
      }
    }
    if (this.reveal && this.follow && this.log.clientHeight) {
      const row = this.node(this.cursor)
      const offset = row ? row.getBoundingClientRect().top - this.log.getBoundingClientRect().top : 0
      this.log.scrollTop = row ? this.log.scrollTop + offset - (this.log.clientHeight - row.offsetHeight) / 2 : 0
      this.anchor = this.log.scrollTop
      this.reveal = false
    }
  }
}
