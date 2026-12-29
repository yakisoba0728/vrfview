import type { Board } from '../board.js'
import type { Point } from '../model.js'
import type { Frame } from '../playback.js'
import { language, t } from '../i18n.js'
import type { HeatGrid } from './heat.js'
import type { BoardInspect } from '../board-inspect.js'
import type { Transport } from '../transport.js'
import { setPalette } from '../paint.js'
import { button, el, input, setText } from '../ui.js'
import type { CoachingPanel } from './panel.js'
import type { CoachingEngine, CoachingFilter, CoachingJob, CoachingOptions } from './index.js'

/** One installation. The panel still owns invalidation, slices and the borrowed grid.
 * A closed panel can retain a completed query until its next boundary change. */
export class LazyCoaching {
  private engine?: CoachingEngine
  private raster?: boolean

  constructor(private board: Pick<Board, 'replay' | 'layers'>, private panel: Pick<HTMLElement, 'hidden'>,
              private Engine: typeof CoachingEngine) {}

  /** Check even when the clock has not changed (opening Review or toggling Heat). */
  needsQuery(job?: CoachingJob) {
    if (this.board.layers.heat) return !this.raster
    return this.raster === undefined && !this.panel.hidden || !!job && !!this.raster
  }

  /** Called after the previous grid has been returned, including on invalidation. */
  request() {
    this.raster = this.board.layers.heat ? true : this.panel.hidden ? undefined : false
    return this.raster !== undefined
  }

  start(filter: CoachingFilter, options: CoachingOptions) {
    this.engine ??= new this.Engine(this.board.replay)
    // The map can be hidden between scheduling and the first task.
    this.raster = this.board.layers.heat
    return this.engine.start(filter, { ...options, raster: this.raster })
  }

  clear() {
    this.engine?.clear()
    this.engine = this.raster = undefined
  }
}

type Setup = ConstructorParameters<typeof CoachingPanel>
let loaded: { Panel: typeof CoachingPanel, legend: typeof import('../heat.js').heatLegend } | undefined

/** Download the panel, queries and views together on first demand. A second
 * installation can mount the cached module synchronously to carry a comparison.
 * Playback and validation stay independent of this optional import. */
export class DeferredReview {
  private panel?: CoachingPanel
  private setup: Setup
  private pending = false
  private disposed = false
  private trigger?: Parameters<CoachingPanel['open']>[0]
  private root = el('review-panel')

  constructor(...setup: Setup) {
    this.setup = setup
    if (loaded) this.mount(loaded.Panel)
    else button('review-export').disabled = true
  }

  private mount(Panel: typeof CoachingPanel) {
    this.panel = new Panel(...this.setup)
    this.setup[5] = undefined
    return this.panel
  }

  private async load() {
    if (this.pending) return
    this.pending = this.root.inert = true
    this.root.ariaBusy = 'true'
    setText('review-caption', t('reviewBuilding'))
    const [board, , , , ui] = this.setup
    try {
      const [panelModule, { heatLegend }] = await Promise.all([import('./panel.js'), import('../heat.js')])
      if (this.disposed || !ui.current()) return
      loaded = { Panel: panelModule.CoachingPanel, legend: heatLegend }
      const panel = this.mount(loaded.Panel)
      // Only the latest layer switch, time and open panel are relevant.
      if (board.layers.heat) panel.useQuick()
      this.idle()
      if (!this.root.hidden && this.trigger !== undefined) panel.open(this.trigger)
      ui.refresh()
    } catch {
      if (this.disposed || !ui.current()) return
      setText('review-caption', t('reviewFailed'))
      board.layers.heat = false
      ui.syncLayers()
    } finally {
      if (!this.disposed && ui.current()) this.idle()
    }
  }

  private idle() {
    this.pending = this.root.inert = false
    this.root.removeAttribute('aria-busy')
  }

  open(trigger: Parameters<CoachingPanel['open']>[0]) {
    if (this.panel) return this.panel.open(trigger)
    this.trigger = trigger
    void this.load()
  }

  useQuick(force = true) {
    if (this.panel) return this.panel.useQuick(force)
    this.setup[0].layers.heat = true
    this.setup[4].syncLayers()
    void this.load()
  }

  watch(frame: Frame) { this.panel?.watch(frame) }
  seek(time: number) { this.panel?.seek(time) }
  localize() { this.panel?.localize() }
  catalogs() { this.panel?.catalogs() }
  changed() { this.panel?.changed() }
  defaults() { this.trigger = undefined; this.panel?.defaults() }
  inspect(point: Point) { return this.panel?.inspect(point) ?? false }

  dispose(carry: boolean) {
    this.disposed = true
    if (this.pending) this.idle()
    return this.panel?.dispose(carry)
  }
}

/** Install the small localized controls with the shell. The list, map hit
 * traversal and round commands are only needed on the first explicit action. */
export class DeferredInspect {
  private panel?: BoardInspect
  private board!: Board
  private transport!: Transport
  private trigger: HTMLButtonElement
  private sequence = 0
  private legend?: HeatGrid
  private locale = ''

  constructor(private refresh: () => void, private follow: (id: number) => void, private failed: () => void) {
    const canvas = el('board')
    canvas.dataset.label = 'tactical'
    canvas.setAttribute('aria-describedby', 'inspect-help')
    el('zoom').insertAdjacentHTML('beforeend', `
      <button id="inspect" data-label="inspectMap" data-title="inspectMap" aria-controls="map-inspection" aria-expanded="false">
        <i data-icon="inspect"></i><span data-i18n="inspectMap"></span>
      </button><span hidden id="inspect-help" data-i18n="inspectHelp"></span>`)
    document.querySelector('footer')!.insertAdjacentHTML('beforebegin', `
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
    button('close').insertAdjacentHTML('beforebegin', `
      <button id="round-actions" data-title="roundMenu" data-label="roundMenu" aria-expanded="false" aria-controls="round-menu">
        <i data-icon="list"></i><span data-i18n="roundMenu"></span></button>`)
    el('inspector').insertAdjacentHTML('beforeend', `
      <section id="round-menu" data-label="roundMenu" hidden>
        <p id="round-context" tabindex="0"><span id="round-scope"></span><span id="round-follow"></span></p>
        <p id="round-roster"><span id="round-current"></span><span id="round-sides"></span></p>
        <div id="round-steps"></div>
      </section>`)
    el('layer-options').insertAdjacentHTML('beforebegin', `
      <label class="line"><span><span data-i18n="highContrast"></span><small data-i18n="sideShapes"></small></span>
        <input type="checkbox" id="side-contrast" data-label="highContrast"></label>`)
    const contrast = input('side-contrast')
    const palette = () => setPalette(contrast.checked, document.documentElement.style)
    palette()
    contrast.onchange = () => { palette(); this.refresh() }
    el('heat-count').insertAdjacentHTML('afterend', '<span id="heat-unit"></span>')
    this.trigger = button('inspect')
    this.trigger.onclick = () => void this.open(false)
    button('round-actions').onclick = () => void this.open(true)
  }

  install(board: Board, transport: Transport) {
    this.sequence++
    this.board = board
    this.transport = transport
    this.panel?.install(board, transport)
  }

  private async open(round: boolean) {
    if (!round) this.transport.play(false)
    if (!this.panel) {
      const serial = ++this.sequence, focus = document.activeElement
      let Controller: typeof BoardInspect
      try { ({ BoardInspect: Controller } = await import('../board-inspect.js')) }
      catch { if (serial === this.sequence) this.failed(); return }
      if (serial !== this.sequence || focus !== document.activeElement ||
          (round ? el('inspector').hidden : this.trigger.disabled || this.transport.running)) return
      this.panel = new Controller(this.refresh, this.follow)
      this.panel.install(this.board, this.transport)
    }
    this.panel.toggle(round)
  }

  watch(frame: Frame) {
    const grid = this.board.reviewGrid
    if (grid !== this.legend || this.locale !== language) {
      this.legend = grid
      this.locale = language
      // Update units synchronously with the HUD that committed this grid.
      if (grid) loaded?.legend(grid)
      else setText('heat-unit', '')
    }
    const blocked = !el('calibration').hidden
    if (this.trigger.disabled !== blocked) this.trigger.disabled = blocked
    this.panel?.watch(frame)
  }
}
