import type { Board } from './board.js'
import { join, roundCaption } from './descriptions.js'
import { t } from './i18n.js'
import { side } from './model.js'
import type { ReplayEvent, Side } from './model.js'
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

export class EventLog {
  private log = el('log')
  private index = -1
  private mode = 'all'
  private dirty = true
  private nodes: HTMLButtonElement[] = []
  private entries: Entry[] = []
  private cursor = -1
  private follow = true
  private reveal = true
  private anchor = 0
  private player = 0

  constructor(private board: Board) {
    this.log.onscroll = () => {
      if (this.log.clientHeight && Math.abs(this.log.scrollTop - this.anchor) > 1) this.track(false)
    }
    this.log.onwheel = () => this.track(false)
    this.log.onkeydown = e => { if (['PageUp', 'PageDown', 'Home', 'End', 'Tab'].includes(e.key)) this.track(false) }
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
      this.cursor = -1
    }
  }

  resize() { this.reveal = this.follow }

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
    this.log.scrollTop = this.anchor = 0
  }

  event(i: number) { return this.entries[i]?.event }

  private build(frame: Frame) {
    this.dirty = false
    const { mode, index } = this
    const { replay, info, hideResults } = this.board, round = replay.data.rounds[index]
    const scroll = this.log.scrollTop
    const focus = this.log.contains(document.activeElement) ? this.nodes.findIndex(node => node === document.activeElement) : -1
    const focused = this.entries[focus]
    document.querySelectorAll<HTMLElement>('[data-filter]').forEach(b => active(b, b.dataset.filter === mode))
    this.entries = []
    const option = (time: number, text: string, who: Side, event?: ReplayEvent) => {
      const i = this.entries.push({ t: time, event }) - 1
      const exact = event ? preciseTime(time - round.start) : timeText(time - replay.data.rounds[0].start)
      const title = event ? join(t('jumpEvent'), info.detail(event)) : join(t('jumpRound'), t('matchElapsed'))
      const badges = event && event.kind === 'kill' ? info.badges(event) : ''
      return `<button class="log-row ${who}" data-time="${time}" data-entry="${i}" title="${esc(title)}">
        <time>${exact}</time><span class="event-icon">${event ? info.icon(event) : ''}</span>
        <span>${esc(text)}${badges ? '<span class="badges">' + badges + '</span>' : ''}</span></button>`
    }
    select('event-round').value = String(index)
    select('event-filter').value = mode
    const browsing = el('browsing')
    browsing.hidden = index === frame.index || mode === 'rounds'
    if (!browsing.hidden) {
      browsing.textContent = t('browsing', round.number, frame.round.number)
      this.track(false)
    }
    select('event-player').disabled = mode === 'rounds'
    const rows = mode === 'rounds' ? replay.data.rounds.map((r, i) => {
      const hidden = hideResults && (i > frame.index || i === frame.index && frame.phase !== 'POST-ROUND')
      return option(r.start, hidden ? t('round', r.number) : roundCaption(r), hidden ? 'unknown' : side(r.winner, r))
    }) : replay.events[index].filter(e => matches(e, mode) &&
      (!this.player || this.player === e.p || this.player === e.target || this.player === e.caster ||
        this.player === e.credit || e.assists?.some(a => a.p === this.player)))
      .map(e => option(e.t, info.describe(e), side(info.players.get(e.p ?? 0)?.team, round), e))
    this.log.innerHTML = rows.join('') || '<div class="empty">' + t('noEvents') + '</div>'
    this.nodes = Array.from(this.log.querySelectorAll<HTMLButtonElement>('[data-time]'))
    this.cursor = -1
    if (focused) {
      const i = this.entries.findIndex(row => row.event === focused.event && row.t === focused.t)
      this.nodes[i]?.focus({ preventScroll: true })
    }
    this.log.scrollTop = scroll
    this.anchor = this.log.scrollTop
    this.reveal = this.follow
  }

  update(frame: Frame, changed: boolean) {
    if (changed) this.filter(this.mode, frame.index)
    if (el('events-panel').hidden || el('inspector').hidden) { this.reveal = true; return }
    if (this.dirty) this.build(frame)
    const selected = this.board.selectedEvent
    let index = this.index === frame.index || this.mode === 'rounds' ? upperBound(this.entries, frame.t) - 1 : -1
    if (selected?.t === frame.t) {
      const exact = this.entries.findIndex(entry => entry.event === selected)
      if (exact !== -1) index = exact
    }
    if (this.cursor !== index) {
      for (let i = Math.max(0, Math.min(this.cursor, index)); i <= Math.max(this.cursor, index); i++) {
        const node = this.nodes[i]
        node.classList.toggle('past', i <= index)
        node.classList.toggle('now', i === index)
        node.setAttribute('aria-current', String(i === index))
      }
      this.cursor = index
      const row = this.nodes[index]?.getBoundingClientRect(), box = this.log.getBoundingClientRect()
      const edge = Math.max(0, Math.min((box.height - (row?.height ?? 0)) / 2, box.height * 0.2))
      this.reveal ||= this.follow && (!row || row.top < box.top + edge || row.bottom > box.bottom - edge)
    }
    if (this.reveal && this.follow && this.log.clientHeight) {
      const row = this.nodes[this.cursor]
      const offset = row ? row.getBoundingClientRect().top - this.log.getBoundingClientRect().top : 0
      this.log.scrollTop = row ? this.log.scrollTop + offset - (this.log.clientHeight - row.offsetHeight) / 2 : 0
      this.anchor = this.log.scrollTop
      this.reveal = false
    }
  }
}
