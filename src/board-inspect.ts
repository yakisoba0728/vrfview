import type { Board } from './board.js'
import type { HeatGrid } from './coaching/heat.js'
import { heatLabels } from './coaching/strings.js'
import { apply, visible } from './geometry.js'
import type { Camera } from './geometry.js'
import { bin, cellCenter, heatGradient, heatLegend, inspectCell } from './heat.js'
import { language, number, t } from './i18n.js'
import type { MessageKey } from './i18n.js'
import { side } from './model.js'
import type { Point, ReplayEvent } from './model.js'
import { setPalette } from './paint.js'
import { preciseTime, roundIndex, upperBound, utility } from './playback.js'
import type { Frame } from './playback.js'
import type { Transport } from './transport.js'
import { button, el, input, select, setText } from './ui.js'

const pageSize = 32
type Item = { position: Point, label: string, action: MessageKey, activate(): void }

export function visibleCells(grid: HeatGrid, camera: Camera, through = Infinity) {
  const m = camera.matrix, cells: number[] = []
  for (let k = 0; k < grid.counts.length; k++) {
    if (!grid.counts[k] || grid.firstTime[k] > through) continue
    if (visible(camera, apply(m, ...cellCenter(grid, k)))) cells.push(k)
  }
  return cells
}

/** The native list borrows the visible snapshot. Only one page of options
 * exists in the DOM, even with all 480² cells populated. */
export class BoardInspect {
  private board!: Board
  private transport!: Transport
  private trigger: HTMLButtonElement
  private list: HTMLSelectElement
  private bar: HTMLElement
  private footer = document.querySelector('footer')!
  private actions = new RoundActions()
  private grid?: HeatGrid
  private entries: (Item | number)[] = []
  private offset = 0
  private key = ''
  private legendGrid?: HeatGrid
  private locale = ''

  constructor(private refresh: () => void, private follow: (id: number) => void) {
    const canvas = el('board')
    canvas.dataset.label = 'tactical'
    canvas.setAttribute('aria-describedby', 'inspect-help')
    el('zoom').insertAdjacentHTML('beforeend', `
      <button id="inspect" data-label="inspectMap" data-title="inspectMap" aria-controls="map-inspection" aria-expanded="false">
        <i data-icon="inspect"></i><span data-i18n="inspectMap"></span>
      </button><span hidden id="inspect-help" data-i18n="inspectHelp"></span>`)
    this.footer.insertAdjacentHTML('beforebegin', `
      <section hidden id="map-inspection" data-label="inspectMap">
        <div class="inspect-options">
          <button id="inspect-prev" data-title="inspectEarlier" data-label="inspectEarlier"><i data-icon="left"></i></button>
          <select id="inspect-list" size="3" aria-describedby="inspect-keys"></select>
          <button id="inspect-next" data-title="inspectLater" data-label="inspectLater"><i data-icon="right"></i></button>
        </div>
        <div class="inspect-move" role="group" data-label="camera">
          <button id="inspect-go" class="primary" data-title="inspectGo"></button>
          <button data-pan="left" data-title="inspectLeft" data-label="inspectLeft">←</button>
          <button data-pan="up" data-title="inspectUp" data-label="inspectUp">↑</button>
          <button data-pan="down" data-title="inspectDown" data-label="inspectDown">↓</button>
          <button data-pan="right" data-title="inspectRight" data-label="inspectRight">→</button>
          <button id="inspect-close" data-title="close" data-label="close"><i data-icon="close"></i></button>
        </div>
        <span id="inspect-keys" hidden data-i18n="inspectKeys"></span>
        <p id="inspect-status" role="status" aria-live="polite" aria-atomic="true"></p>
      </section>`)
    this.trigger = button('inspect')
    this.list = select('inspect-list')
    this.bar = el('map-inspection')
    this.trigger.onclick = () => this.bar.hidden ? this.open() : this.close()
    this.list.onchange = () => this.highlight()
    button('inspect-prev').onclick = () => this.page(-1)
    button('inspect-next').onclick = () => this.page(1)
    button('inspect-go').onclick = () => this.activate()
    button('inspect-close').onclick = () => this.close()
    for (const b of this.bar.querySelectorAll<HTMLButtonElement>('[data-pan]')) b.onclick = () => this.pan(b.dataset.pan!)
    this.bar.onkeydown = e => {
      if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return
      const first = button('inspect-prev').disabled ? this.list : button('inspect-prev')
      if (e.key === 'Escape' || e.key === 'Tab' && e.target === (e.shiftKey ? first : button('inspect-close'))) this.close()
      else if (e.key === 'Enter' && e.target === this.list) this.activate()
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.target !== this.list && ['ArrowUp','ArrowDown'].includes(e.key))
        this.pan(e.key.slice(5).toLowerCase())
      else if (e.key === 'PageDown' || e.key === 'PageUp') this.page(e.key === 'PageUp' ? -1 : 1)
      else return
      e.preventDefault()
    }
    this.bar.addEventListener('focusout', e => {
      if (e.relatedTarget instanceof Node && !this.bar.contains(e.relatedTarget) && e.relatedTarget !== this.trigger) this.close(false)
    })
    el('layer-options').insertAdjacentHTML('beforebegin', `
      <label class="line"><span><span data-i18n="highContrast"></span><small data-i18n="sideShapes"></small></span>
        <input type="checkbox" id="side-contrast" data-label="highContrast"></label>`)
    const contrast = input('side-contrast')
    const palette = () => setPalette(contrast.checked, document.documentElement.style)
    palette()
    contrast.onchange = () => { palette(); this.refresh() }
    el('heat-legend').style.setProperty('--heat-ramp', heatGradient)
    el('heat-count').insertAdjacentHTML('afterend', '<span id="heat-unit"></span>')
  }

  install(board: Board, transport: Transport) {
    this.close(false)
    this.actions.close(false)
    this.board = board
    this.transport = transport
    this.legendGrid = undefined
  }

  watch(frame: Frame) {
    const { board } = this, grid = board.reviewGrid
    if (this.legendGrid !== grid || this.locale !== language) {
      this.legendGrid = grid
      this.locale = language
      setText('heat-unit', '')
      if (grid) heatLegend(grid)
    }
    const blocked = !el('calibration').hidden
    if (this.trigger.disabled !== blocked) this.trigger.disabled = blocked
    this.actions.watch(board, this.transport, frame)
    if (this.bar.hidden) return
    if (blocked || this.transport.running) { this.close(false); return }
    const key = [frame.t, language, board.layers.heat, board.camera.matrix.join()].join()
    if (key !== this.key || grid !== this.grid) this.populate(frame)
  }

  private open() {
    this.actions.close(false)
    this.transport.play(false)
    this.footer.inert = true
    this.bar.hidden = false
    this.trigger.setAttribute('aria-expanded', 'true')
    this.populate(this.transport.frame())
    this.list.focus({ preventScroll: true })
  }

  private close(focus = true) {
    if (this.bar.hidden) return
    this.bar.hidden = true
    this.footer.inert = false
    this.trigger.setAttribute('aria-expanded', 'false')
    this.list.replaceChildren()
    this.board.reticle = this.grid = undefined
    this.entries = []
    if (focus) this.trigger.focus({ preventScroll: true })
    this.refresh()
  }

  private time(stamp: number) {
    const rounds = this.board.replay.data.rounds, r = rounds[roundIndex(rounds, stamp)]
    return t('round', r.number) + ' +' + preciseTime(stamp - r.start)
  }

  private populate(frame: Frame) {
    const { board, transport } = this, { camera } = board
    this.key = [frame.t, language, board.layers.heat, camera.matrix.join()].join()
    this.grid = board.reviewGrid
    const cells = board.layers.heat && this.grid?.raster ? this.grid : undefined
    const entries = this.entries = [] as (Item | number)[]
    const selected = board.evidence?.inspected
    if (selected) entries.push({ label: selected.title + ' · ' + this.time(selected.time), action: 'inspectGo',
      position: camera.world(selected.q), activate: () => transport.jump(selected.time) })
    const overlapping = new Set<number>(), through = board.hideResults ? frame.t : Infinity
    for (const { p, q, death } of board.targets) {
      if (!visible(camera, q)) continue
      const role = side(board.info.players.get(p)?.team, frame.round)
      const position = camera.world(q), name = board.info.name(p) + ' · ' + t(role)
      entries.push(death ? { position, label: t('inspectLoss', name) + ' · ' + this.time(death.t),
        action: 'inspectGo', activate: () => transport.jump(death.t, death) } :
        { position, label: name, action: board.follow === p ? 'unfollow' : 'inspectFollow', activate: () => this.follow(p) })
      if (!cells) continue
      const k = bin(cells, ...position)
      if (k >= 0 && cells.counts[k] && cells.firstTime[k] <= through && !overlapping.has(k) &&
          visible(camera, apply(camera.matrix, ...cellCenter(cells, k)))) {
        overlapping.add(k)
        entries.push(k)
      }
    }
    const spike = frame.spike
    if (board.layers.spike && spike?.at && (spike.status !== 'carried' || spike.carrierProxy)) {
      const position: Point = [spike.at[0], spike.at[1]]
      const kind = { dropped: 'drop', carried: 'carry', planting: 'planting', planted: 'plant',
        defusing: 'defusing', defused: 'defuse', exploded: 'explode' }[spike.status]
      const events = board.replay.events[frame.index]
      if (visible(camera, apply(camera.matrix, ...position))) {
        for (let i = upperBound(events, frame.t) - 1; i >= 0; i--) {
          const event = events[i]
          if (event.kind !== kind) continue
          entries.push({ position, label: t(spike.status) + ' · ' + this.time(event.t), action: 'inspectGo',
            activate: () => transport.jump(event.t, event) })
          break
        }
      }
    }
    // A moving projectile contributes many hover samples but only one action.
    // Prefer the visible moving head over older trail positions.
    const seen = new Set<ReplayEvent>()
    for (const { event, q } of board.hotspots) {
      if (!event || seen.has(event) || event.t > frame.t || event.targeting === 'cursor' || !visible(camera, q)) continue
      seen.add(event)
      entries.push({ position: camera.world(q), label: board.info.describe(event) + ' · ' + this.time(event.t),
        action: 'inspectGo', activate: () => transport.jump(event.t, event) })
    }
    if (cells) for (const k of visibleCells(cells, camera, through)) if (!overlapping.has(k)) entries.push(k)
    this.offset = 0
    this.page(0)
  }

  private item(index: number): Item | undefined {
    const entry = this.entries[index]
    if (typeof entry !== 'number') return entry
    const grid = this.grid!
    const position = cellCenter(grid, entry)
    const count = t(grid.mode === 'coverage' ? 'coveredCell' : 'reviewCell', number(grid.counts[entry]))
    const first = grid.firstTime[entry]
    const cell = t('inspectGrid', entry % grid.width + 1, Math.floor(entry / grid.width) + 1)
    return { position, action: 'inspectFirst', label: [cell, count, t('inspectFirstAt', this.time(first))].join(' · '),
      activate: () => {
        if (this.board.reviewGrid === grid && this.board.layers.heat && inspectCell(grid, ...position)?.t === first)
          this.transport.jump(first)
      } }
  }

  private page(delta: number) {
    const { list, entries } = this
    const start = this.offset + delta * pageSize
    if (delta && (start < 0 || start >= entries.length)) return
    this.offset = start
    const pages = Math.max(1, Math.ceil(entries.length / pageSize))
    list.setAttribute('aria-label', t('inspectList', 1 + start / pageSize, pages))
    list.replaceChildren()
    for (let i = start; i < Math.min(start + pageSize, entries.length); i++) list.add(new Option(this.item(i)!.label))
    if (!entries.length) list.add(new Option(t('inspectNone')))
    list.selectedIndex = 0
    button('inspect-prev').disabled = !start
    button('inspect-next').disabled = start + pageSize >= entries.length
    this.highlight()
    if (delta) list.focus({ preventScroll: true })
  }

  private highlight() {
    const item = this.item(this.offset + this.list.selectedIndex)
    this.board.reticle = item?.position
    setText('inspect-status', item?.label ?? t('inspectNone'))
    const action = t(item?.action ?? 'inspectGo')
    setText('inspect-go', action)
    button('inspect-go').title = action
    button('inspect-go').disabled = !item
    this.refresh()
  }

  private activate() {
    const item = this.item(this.offset + this.list.selectedIndex)
    if (!item || this.transport.running) return
    this.close()
    item.activate()
  }

  private pan(direction: string) {
    const { width, height } = this.board.camera
    const dx = direction === 'left' ? 1 : direction === 'right' ? -1 : 0
    const dy = direction === 'up' ? 1 : direction === 'down' ? -1 : 0
    this.board.pan(dx * width / 5, dy * height / 5)
    this.refresh()
  }
}

// Use the same utility membership as Events. Keep tied casts in recording
// order and exclude cursor observations and patch updates.
const utilities = new WeakMap<ReplayEvent[], ReplayEvent[]>()
export function nextUtility(events: ReplayEvent[], time: number, selected?: ReplayEvent) {
  let rows = utilities.get(events)
  if (!rows) {
    rows = events.filter(e => e.targeting ? e.targeting !== 'cursor' :
      e.kind !== 'patch' && (utility.has(e.kind) || e.kind === 'ability' || e.kind === 'ultimate'))
    utilities.set(events, rows)
  }
  const i = selected && selected.t === time ? rows.indexOf(selected) : -1
  return rows[i >= 0 ? i + 1 : upperBound(rows, time)] as ReplayEvent | undefined
}

const shortcuts = ['previous', 'next', 'next-kill', 'plant', 'utility', 'lead-in'] as const
const words = ['roundBefore', 'roundAfter', 'nextKill', 'jumpPlant', 'roundUtility', 'leadIn'] as const

class RoundActions {
  private root = el('inspector')
  private trigger: HTMLButtonElement
  private sheet: HTMLElement
  private panel?: HTMLElement
  private narrow = matchMedia('(max-width: 1279px), (max-height: 600px)')
  private board!: Board
  private transport!: Transport

  constructor() {
    button('close').insertAdjacentHTML('beforebegin', `
      <button id="round-actions" data-title="roundMenu" data-label="roundMenu" aria-expanded="false" aria-controls="round-menu">
        <i data-icon="list"></i><span data-i18n="roundMenu"></span></button>`)
    this.root.insertAdjacentHTML('beforeend', `
      <section id="round-menu" data-label="roundMenu" hidden>
        <p id="round-context" tabindex="0"><span id="round-scope"></span><span id="round-follow"></span></p>
        <p id="round-roster"><span id="round-current"></span><span id="round-sides"></span></p>
        <div>${shortcuts.map((id, i) => '<button id="action-' + id + '" data-i18n="' + words[i] + '"></button>').join('')}</div>
      </section>`)
    this.trigger = button('round-actions')
    this.sheet = el('round-menu')
    this.trigger.onclick = () => {
      if (!this.sheet.hidden) { this.close(); return }
      this.panel = this.root.querySelector<HTMLElement>('.panel:not([hidden])')!
      this.sheet.hidden = false
      this.trigger.setAttribute('aria-expanded', 'true')
      this.sync(this.transport.frame())
      this.sheet.scrollTop = 0
      el('round-context').focus({ preventScroll: true })
    }
    // A jump can disable the focused action, moving focus back to the page.
    document.addEventListener('keydown', e => {
      if (this.sheet.hidden || this.root.hidden || e.key !== 'Escape' || e.isComposing || e.defaultPrevented ||
          document.querySelector('dialog[open]')) return
      e.preventDefault()
      this.close()
    })
    for (const id of shortcuts) button('action-' + id).onclick = () => {
      if (id !== 'utility') { button(id).click(); return }
      const event = this.next(this.transport.frame())
      if (event) this.transport.jump(event.t, event)
    }
    this.narrow.addEventListener('change', () => { if (!this.narrow.matches) this.close(false) })
  }

  close(focus = true) {
    if (this.sheet.hidden) return
    this.sheet.hidden = true
    this.trigger.setAttribute('aria-expanded', 'false')
    if (focus) this.trigger.focus({ preventScroll: true })
    this.panel = undefined
  }

  watch(board: Board, transport: Transport, frame: Frame) {
    this.board = board
    this.transport = transport
    if (this.sheet.hidden) return
    if (this.root.hidden || this.panel?.hidden) this.close(false)
    else this.sync(frame)
  }

  private next(frame: Frame) {
    return nextUtility(this.board.replay.events[frame.index], frame.t, this.board.selectedEvent)
  }

  private sync(frame: Frame) {
    const { board } = this
    for (const id of shortcuts) {
      const target = button('action-' + id)
      if (id === 'utility') {
        target.disabled = !this.next(frame)
        target.title = t(target.disabled ? 'roundNoUtility' : 'roundUtility')
      } else {
        const source = button(id)
        target.disabled = source.disabled
        target.title = source.title
      }
      if (target.ariaDescription !== target.title) target.ariaDescription = target.title
    }
    const scope = board.reviewGrid && el('review-caption').textContent
    const heat = board.layers.heat && board.reviewGrid && t(heatLabels[board.reviewGrid.mode])
    const following = board.follow !== undefined ? t('roundFollow', board.info.name(board.follow)) : t('roundWide')
    const current = t('round', frame.round.number)
    const summary = [scope, heat].filter(Boolean).join(' · ')
    setText('round-current', current)
    setText('round-scope', summary)
    setText('round-follow', following)
    el('round-context').title = [current, summary, following].filter(Boolean).join(' · ')
    const assigned = frame.round.attack
    const sides = assigned ? ['attack', 'defend', 'unknown'] as const : ['Red', 'Blue', 'unknown'] as const
    const roles = sides.map(role => {
      const group = frame.players.filter(p => (assigned ? side(p.team, frame.round) : p.team ?? 'unknown') === role)
      if (!group.length) return ''
      const alive = frame.aliveKnown ? group.filter(p => !p.death).length : '–'
      return t(role) + ' ' + alive + '/' + group.length
    })
    setText('round-sides', roles.filter(Boolean).join(' · '))
  }
}
