import type { Board } from '../board.js'
import { join } from '../descriptions.js'
import { number, t } from '../i18n.js'
import type { Bundle } from '../model.js'
import type { Frame } from '../playback.js'
import { preciseTime } from '../time.js'
import type { Transport } from '../transport.js'
import { button, el, input, select, setDisabled, setText } from '../ui.js'
import { families } from './types.js'
import { Observations } from './observations.js'
import type { Group, Observation } from './observations.js'
import { EvidenceLayer } from './overlay.js'
import { framePath } from '../coaching/filter.js'
import { describe, warning } from './view.js'

const pageSize = 16
const switches = ['paths', 'points', 'annotations'] as const
const groups: Group[] = [...families, 'ultFlags', 'ultPhases']

/** Loaded with the panel only after an import has passed core and review validation. */
export function evidenceLayer(data: Bundle) {
  return data.review && new EvidenceLayer(new Observations(data, data.review))
}

export class EvidencePanel {
  private readonly events = new AbortController()
  private readonly panel = el('evidence-panel')
  private page = 0
  private key = ''
  private active?: Observation
  private subset: Observation[] = []
  private readonly layer

  constructor(private board: Board, private transport: Transport, private refresh: () => void,
              private syncLayers: () => void) {
    this.layer = board.evidence
    const issues = !!board.replay.data.reviewWarnings?.length
    for (const node of document.querySelectorAll<HTMLElement>('[data-panel="evidence"]')) node.hidden = !this.layer && !issues
    el('evidence-issues').hidden = !issues
    el('evidence-body').hidden = select('evidence-family').hidden = !this.layer
    select('evidence-family').replaceChildren()
    this.localize()
    this.clear()
    const layer = this.layer
    if (!layer) return
    const { signal } = this.events
    const on = (id: string, handler: () => void) => button(id).addEventListener('click', handler, { signal })
    for (const key of switches) {
      const box = input('evidence-' + key)
      box.addEventListener('change', () => {
        layer[key] = box.checked
        this.board.preset = 'custom'
        this.syncLayers()
      }, { signal })
    }
    select('evidence-family').addEventListener('change', () => {
      this.page = this.panel.scrollTop = 0
      this.clear()
      this.refresh()
    }, { signal })
    on('evidence-prev', () => this.turn(-1))
    on('evidence-next', () => this.turn(1))
    on('evidence-before', () => button('lead-in').click())
    on('point-previous', () => this.point(-1))
    on('point-next', () => this.point(1))
    el('evidence-records').addEventListener('click', e => {
      if (!(e.target instanceof Element)) return
      const button = e.target.closest<HTMLButtonElement>('button[data-record]')
      if (!button) return
      const item = this.subset[Number(button.dataset.record)]
      if (!item?.seekable || this.board.hideResults && item.reveal > this.transport.frame().t) return
      this.jump(item)
      el('evidence-selection').scrollIntoView({ block: 'nearest' })
      const focus = item.trace ? 'point-next' : 'evidence-before'
      const target = el<HTMLButtonElement>(focus)
      if (!target.disabled) target.focus({ preventScroll: true })
    }, { signal })
  }

  preset(show: boolean) {
    if (this.layer) for (const key of switches) input('evidence-' + key).checked = this.layer[key] = show
  }

  dispose() {
    this.events.abort()
    this.clear()
    el('evidence-issues').replaceChildren()
  }

  issues() {
    const warnings = this.board.replay.data.reviewWarnings
    setText('evidence-issues', !warnings?.length ? '' :
      this.board.hideResults ? t('evidenceHide') : warnings.map(warning).join(' · '))
  }

  localize() {
    this.issues()
    if (!this.layer) return
    const node = select('evidence-family'), before = node.value
    // A stable list prevents the appearance of a control from revealing an upcoming result.
    node.replaceChildren(new Option(t('evidenceAll'), 'all'), ...groups.map(key => new Option(t(key), key)))
    node.value = before || 'all'
    this.key = ''
    this.selection()
  }

  clear() {
    el('evidence-limited').hidden = true
    if (!this.layer && !this.key && !this.active) return
    this.layer?.clear()
    this.active = undefined
    this.key = ''
    this.subset = []
    for (const name of ['records', 'caption', 'chosen', 'position']) el('evidence-' + name).replaceChildren()
    el('evidence-selection').hidden = true
  }

  private turn(delta: number) {
    this.page = Math.max(0, this.page + delta)
    this.clear()
    this.watch(this.transport.frame())
    if (button(delta > 0 ? 'evidence-next' : 'evidence-prev').disabled) button(delta < 0 ? 'evidence-next' : 'evidence-prev').focus()
    this.refresh()
  }

  private jump(item: Observation, vertex?: number) {
    const trace = item.trace
    const time = trace && vertex !== undefined ? trace.vertex(vertex)[0] : item.t
    this.transport.jump(time)
    if (this.board.hideResults && item.reveal > time) return
    this.layer!.selected = this.active = item
    if (trace) this.layer!.vertex = vertex ?? trace.count(time) - 1
    this.selection()
    this.watch(this.transport.frame())
  }

  private point(delta: number) {
    const vertex = this.layer?.vertex, active = this.active
    if (vertex === undefined || !active?.trace) return
    const through = this.board.hideResults ? this.transport.frame().t : Infinity
    if (vertex + delta < 0 || vertex + delta >= active.trace.count(through)) return
    this.jump(active, vertex + delta)
  }

  private selection() {
    const item = this.active
    el('evidence-selection').hidden = !item
    if (!item) return
    const { t: time, round } = this.transport.frame()
    const through = this.board.hideResults ? time : Infinity
    setText('evidence-chosen', join(t(item.family), describe(this.board, item, through)))
    setDisabled('evidence-before', time <= round.start)
    const n = this.layer?.vertex, trace = item.trace
    el('evidence-vertex').hidden = !trace || n === undefined
    if (trace && n !== undefined) {
      const [stamp, ...at] = trace.vertex(n)
      setText('evidence-position', join(preciseTime(stamp), t('pathReadout', number(n + 1), at.map(number).join(' / '))))
      setDisabled('point-previous', n === 0)
      setDisabled('point-next', n + 1 >= trace.count(through))
    }
  }

  painted() {
    if (this.layer && !this.panel.hidden) el('evidence-limited').hidden = !this.layer.limited
  }

  watch(frame: Frame) {
    const layer = this.layer
    if (!layer) return
    layer.paused = !this.transport.running
    if (this.active && (!layer.paused || this.panel.hidden)) this.clear()
    if (this.panel.hidden) return
    if (this.active?.trace) {
      const allowed = !!framePath(this.board, frame, this.active)
      setDisabled('path-to-frame', !allowed)
      el('path-hint').hidden = allowed
    }
    const group = select('evidence-family').value as Group | 'all'
    const list = group === 'all' ? layer.index.all : layer.index.groups.get(group)
    const through = this.board.hideResults ? frame.t : Infinity
    const { items, count } = list?.visible(through) ?? { items: [], count: 0 }
    const total = Math.ceil(count / pageSize)
    this.page = Math.max(0, Math.min(this.page, total - 1))
    const start = this.page * pageSize, rows = items.slice(start, Math.min(count, start + pageSize))
    const key = [this.page, group, this.board.hideResults, count, ...rows.map(r =>
      (r.trace?.count(through) ?? 0) * 4 + Number((r.end ?? NaN) <= through) + 2 * Number((r.receiptAt ?? NaN) <= through))].join()
    if (this.key === key) return
    this.key = key
    this.subset = rows
    const guides = group === 'wallPaths' ? t('pathLegend') : group === 'ultSteps' ? t('balanceGuide') :
      group.startsWith('ult') ? t('markerGuide') : t('evidenceGuide')
    setText('evidence-guide', join(guides, this.board.hideResults && t('evidenceHide')))
    setText('evidence-caption', count ? join(t('evidenceCount', number(count)),
      t('reviewPageCount', number(this.page + 1), number(total))) : t('evidenceEmpty'))
    setDisabled('evidence-prev', this.page === 0)
    setDisabled('evidence-next', this.page + 1 >= total)
    const container = el('evidence-records')
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.dataset.record
    container.replaceChildren(...rows.map((row, i) => {
      const li = document.createElement('div')
      li.setAttribute('role', 'listitem')
      const option = document.createElement('button')
      option.dataset.record = String(i)
      option.disabled = !row.seekable
      option.setAttribute('aria-pressed', String(row === this.active))
      const label = document.createElement('strong')
      const round = this.board.replay.data.rounds[row.round]
      label.textContent = join(row.seekable && t('round', round.number), preciseTime(row.t), t(row.family))
      const text = describe(this.board, row, through)
      option.append(label, text)
      option.title = join(t('evidenceTime', preciseTime(row.t)), t(row.family), text,
        !row.seekable && t('evidenceNoSeek'))
      option.setAttribute('aria-label', option.title)
      if (!row.seekable) option.append(' · ' + t('evidenceNoSeek'))
      li.append(option)
      return li
    }))
    if (focused) container.querySelector<HTMLButtonElement>('[data-record="' + focused + '"]')?.focus({ preventScroll: true })
  }
}
