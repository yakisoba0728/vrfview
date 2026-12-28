/** Bridge the standard UE replay coordinates to the calibrated layer. Custom
 * manifest transforms continue through the original matrix-aware scene. */
import type { Point } from '../model.js'
import type { Replay } from '../playback.js'
import { Tactical3DLayer } from '../tactical3d/index.js'
import type { CameraPreset, TacticalConfig } from '../tactical3d/index.js'
import { lift, tint } from '../tactical3d/mesh.js'
import { computeLayerClipY } from '../tactical3d/volumes.js'
import type { SiteBeacon } from '../tactical3d/volumes.js'
import { uePoint } from './coords3d.js'
import type { MapEntry } from './manifest.js'

export function siteReferences(entry?: MapEntry) {
  const sites = new Map<SiteBeacon['site'], SiteBeacon>()
  for (const { name, ueCm } of entry?.referencePointsUeCm ?? []) {
    const site = /^Site ([ABC])$/i.exec(name ?? '')?.[1].toUpperCase()
    if (site === 'A' || site === 'B' || site === 'C') {
      sites.set(site, { site, at: uePoint(ueCm, entry?.transformFromUeCm), color: tint(0xffcf78) })
    }
  }
  return [...sites.values()]
}

export class TacticalView {
  readonly layer: Tactical3DLayer
  readonly presets: CameraPreset[]
  readonly references: SiteBeacon[]
  readonly floors: number[] = []

  constructor(replay: Replay, options: TacticalConfig, entry?: MapEntry) {
    this.layer = new Tactical3DLayer(replay, options)
    this.presets = this.layer.director.presets.filter(p => p.id !== 'mid')
    this.references = siteReferences(entry)
    for (const { id, target } of this.presets) {
      if ((id === 'A' || id === 'B' || id === 'C') && !this.references.some(r => r.site === id)) {
        this.references.push({ site: id, at: lift(target, 1), color: tint(0xffcf78) })
      }
    }
    const { map } = this.layer
    if (map) {
      const count = Math.max(map.floorZBoundariesCm?.length ?? 0, map.floors.length - 1)
      for (let index = 0; index < count; index++) {
        if (computeLayerClipY(map, index) !== undefined) this.floors.push(index)
      }
    }
  }
}

/** The highest band needs no extra ceiling. Clearing a slice restores the
 * original fitted cutaway, even after a context restoration or resize. */
export function sliceLevels(fitted?: Point, clipY?: number): Point | undefined {
  if (clipY === undefined) return fitted
  const lower = fitted?.[0]
  return [lower !== undefined && lower < clipY ? lower : -1e20, clipY]
}
