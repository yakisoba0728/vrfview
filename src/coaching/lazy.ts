import type { Board } from '../board.js'
import type { Point } from '../model.js'
import type { Frame } from '../playback.js'
import { t } from '../i18n.js'
import { button, el, setText } from '../ui.js'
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
let loaded: typeof CoachingPanel | undefined

/** Download the panel, queries and views together on first demand. A second
 * installation can mount the cached module synchronously to carry a comparison.
 * Playback and validation stay independent of this optional import. */
export class DeferredReview {
  private panel?: CoachingPanel
  private setup: Setup
  private pending = false
  private disposed = false
  private fromHeat = false
  private root = el('review-panel')

  constructor(...setup: Setup) {
    this.setup = setup
    if (loaded) this.mount(loaded)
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
      const { CoachingPanel } = await import('./panel.js')
      if (this.disposed || !ui.current()) return
      loaded = CoachingPanel
      const panel = this.mount(loaded)
      // Only the latest layer switch, time and open panel are relevant.
      if (board.layers.heat) panel.useQuick()
      if (!this.root.hidden) panel.open(this.fromHeat)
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

  open(fromHeat: boolean) {
    if (this.panel) return this.panel.open(fromHeat)
    this.fromHeat = fromHeat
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
  defaults() { this.fromHeat = false; this.panel?.defaults() }
  inspect(point: Point) { return this.panel?.inspect(point) ?? false }

  dispose(carry: boolean) {
    this.disposed = true
    if (this.pending) this.idle()
    return this.panel?.dispose(carry)
  }
}
