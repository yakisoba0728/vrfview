import type { Board } from '../board.js'
import { CoachingEngine } from './index.js'
import type { CoachingFilter, CoachingJob, CoachingOptions } from './index.js'

/** One installation. The panel still owns invalidation, slices and the borrowed grid.
 * A closed panel can retain a completed query until its next boundary change. */
export class LazyCoaching {
  private engine?: CoachingEngine
  private raster?: boolean

  constructor(private board: Pick<Board, 'replay' | 'layers'>, private panel: Pick<HTMLElement, 'hidden'>) {}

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
    this.engine ??= new CoachingEngine(this.board.replay)
    // The map can be hidden between scheduling and the first task.
    this.raster = this.board.layers.heat
    return this.engine.start(filter, { ...options, raster: this.raster })
  }

  clear() {
    this.engine?.clear()
    this.engine = this.raster = undefined
  }
}
