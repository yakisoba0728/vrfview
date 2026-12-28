import { findMapCalibration } from '../calibration/map-calibration.js'
import type { MapCalibration, MapCalibrationPack } from '../calibration/map-calibration.js'
import type { ReplayEvent } from '../model.js'
import { utility } from '../playback.js'
import type { Frame, Replay } from '../playback.js'
import { writeAbilityGeometry } from './abilities3d.js'
import type { AbilityOptions } from './abilities3d.js'
import { BroadcastDirector } from './director.js'
import type { DirectorState } from './director.js'
import { layoutLabels } from './labels3d.js'
import type { LabelOptions, View } from './labels3d.js'
import { Batches } from './mesh.js'
import { writeMapVolumes } from './volumes.js'
import type { VolumeOptions } from './volumes.js'

export { lineInstances } from './mesh.js'
export { createFloorSampler } from './grounding.js'
export type { FloorSampler } from './grounding.js'
export type { Color, Geometry, Mesh, Lines } from './mesh.js'
export type { CameraPreset, DirectorState } from './director.js'
export type { LabelAnchor, View } from './labels3d.js'

export type TacticalConfig = Pick<AbilityOptions, 'specs' | 'classFor' | 'originCm' | 'floorCm' | 'floorAt'> & {
  calibration?: MapCalibrationPack
  map?: MapCalibration
  aspect?: number
}
export type FrameOptions = Omit<AbilityOptions, keyof TacticalConfig> & Omit<LabelOptions, 'originCm'> &
  Omit<VolumeOptions, 'round' | 'timeMs'> & {
    view?: View | ((recommendation: DirectorState) => View)
    previous?: DirectorState
    labels?: boolean
  }

/** One layer per Replay. Upload its typed array views before the next call reuses the backing stores. */
export class Tactical3DLayer {
  private readonly batches = new Batches()
  private readonly originCm: number
  private readonly otherMotion: ReplayEvent[][]
  readonly map?: MapCalibration
  readonly director: BroadcastDirector

  constructor(private readonly replay: Replay, private readonly config: TacticalConfig = {}) {
    this.map = config.map ?? findMapCalibration(config.calibration, replay.data.map)
    this.originCm = config.originCm ?? (replay.data.provenance.source === 'synthetic' ? 0 : 100)
    // The playback frame already indexes utility. A dropped Spike or a
    // proxy carrier can have motion too, outside that list of effects.
    this.otherMotion = replay.events.map(events => events.filter(e => e.motion && !e.targeting &&
      !e.emptyPatch && !utility.has(e.kind) && e.kind !== 'ability' && e.kind !== 'ultimate'))
    this.director = new BroadcastDirector(replay, { map: this.map, originCm: this.originCm, aspect: config.aspect })
  }

  buildTacticalFrame(input: Frame | number, options: FrameOptions = {}) {
    const frame = typeof input === 'number' ? this.replay.frame(input) : input
    const director = this.director.at(frame, options.previous)
    const view = typeof options.view === 'function' ? options.view(director) : options.view
    const opts = { ...this.config, ...options, originCm: this.originCm, eye: options.eye ?? view?.eye }
    const batches = this.batches
    batches.reset()
    const volumes = this.map ? writeMapVolumes(batches, this.map, { ...options, timeMs: frame.t, round: frame.round }) :
      { beacons: [], barrierOpacity: 0, clipY: undefined }
    const { anchors, spike, insideSmoke } = writeAbilityGeometry(batches, this.replay, frame, opts, this.otherMotion[frame.index])
    const labels = view && options.labels !== false ?
      layoutLabels(view, frame, { anchors, spike, beacons: volumes.beacons }, opts) : []
    return { ...batches.view(), ...volumes, labels, effects: anchors, spike, insideSmoke,
      director, presets: this.director.presets, view }
  }
}

export type TacticalFrame = ReturnType<Tactical3DLayer['buildTacticalFrame']>

/** One-shot form for exports, screenshots and tests. Its buffers are owned by the returned frame. */
export function buildTacticalFrame(replay: Replay, frame: Frame | number, options: TacticalConfig & FrameOptions = {}) {
  return new Tactical3DLayer(replay, options).buildTacticalFrame(frame, options)
}
