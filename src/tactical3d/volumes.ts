import { plantFloor, spawnBarriers } from '../calibration/map-calibration.js'
import type { MapCalibration, PlantSite } from '../calibration/map-calibration.js'
import { add, cross, gltfPoint, sub } from '../calibration/spatial.js'
import { clamp } from '../geometry.js'
import type { Point, Round, Vec } from '../model.js'
import { alpha, Batches, lift, tint } from './mesh.js'
import type { Color } from './mesh.js'

export type SiteBeacon = { site: NonNullable<PlantSite['site']>, at: Vec, color: Color }
export type VolumeOptions = {
  timeMs: number
  round?: Pick<Round, 'start' | 'live' | 'end'>
  sites?: boolean
  barriers?: boolean
  layerSamples?: boolean
  layer?: number
}

const siteColors = { A: tint(0xffbd61), B: tint(0x67ceff), C: tint(0x77f5be) }
const gate = tint(0x72e2ff)

/** Select a ceiling above the zero-based floor. Undefined leaves the map uncut. */
export function computeLayerClipY(map: MapCalibration, index: number, nearUeCm?: Point): number | undefined {
  if (!Number.isInteger(index) || index < 0) return
  const authored = map.floorZBoundariesCm?.[index]
  if (authored !== undefined) return authored / 100
  const lower = map.floors[index], upper = map.floors[index + 1]
  if (!lower || !upper) return
  let boundary = (lower.maxCm + upper.minCm) / 2
  if (nearUeCm) {
    let nearest = 300
    for (const [x, y, lo, hi, mid] of map.derivedLayerSamplesCm) {
      if (lo < lower.minCm || lo > lower.maxCm || hi < upper.minCm || hi > upper.maxCm) continue
      const distance = Math.hypot(nearUeCm[0] - x, nearUeCm[1] - y)
      if (distance < nearest) { nearest = distance; boundary = mid }
    }
  }
  return boundary / 100
}

export function barrierOpacity(timeMs: number, round?: VolumeOptions['round']) {
  if (round?.live === undefined || timeMs < round.start || timeMs >= round.end) return 0
  const u = clamp((timeMs - round.live) / 500, 0, 1)
  return 1 - u * u * (3 - 2 * u)
}

function beacon(batches: Batches, base: Vec, color: Color) {
  const at = lift(base, 3.1)
  const vertices: Vec[] = [[0.32, 0, 0], [0, 0, -0.32], [-0.32, 0, 0], [0, 0, 0.32]]
  for (let i = 0; i < 4; i++) {
    const a = add(at, vertices[i]), b = add(at, vertices[(i + 1) % 4])
    batches.opaque.triangle(a, b, lift(at, 0.45), color)
    batches.opaque.triangle(b, a, lift(at, -0.45), color)
  }
  batches.lines.segment(lift(base, 0.05), lift(at, -0.45), alpha(color, 0.62))
  batches.lines.ring(lift(base, 0.06), 0.6, alpha(color, 0.85))
  return at
}

export function writeMapVolumes(batches: Batches, map: MapCalibration, options: VolumeOptions) {
  const { lines, translucent } = batches
  const beacons: SiteBeacon[] = []
  if (options.sites !== false) for (const site of map.sites) {
    const color = site.site ? siteColors[site.site] : tint(0xd7dcec)
    for (const volume of site.plantZones) {
      const [a, b, c, d] = plantFloor(volume).map(p => lift(gltfPoint(p), 0.035))
      if (cross(sub(b, a), sub(d, a))[1] > 0) translucent.quad(a, b, c, d, alpha(color, 0.17))
      else translucent.quad(d, c, b, a, alpha(color, 0.17))
      const corners = [a, b, c, d]
      for (let i = 0; i < 4; i++) lines.segment(corners[i], corners[(i + 1) % 4], alpha(color, 0.86), 1.8)
    }
    if (site.site) beacons.push({ site: site.site, at: beacon(batches, gltfPoint(site.positionUeCm), color), color })
  }
  const opacity = options.barriers === false ? 0 : barrierOpacity(options.timeMs, options.round)
  if (opacity > 0) for (const { quadUeCm, estimated } of spawnBarriers(map)) {
    const [a, b, c, d] = quadUeCm.map(gltfPoint)
    const color = alpha(gate, opacity * (estimated ? 0.58 : 1))
    translucent.quad(a, b, c, d, alpha(color, 0.31), alpha(color, 0.08))
    lines.segment(a, b, color, 2.5)
    lines.segment(b, c, alpha(color, 0.52))
    lines.segment(c, d, alpha(color, 0.7))
    lines.segment(d, a, alpha(color, 0.52))
  }
  if (options.layerSamples) for (const [x, y, lo, hi, mid] of map.derivedLayerSamplesCm) {
    const at = gltfPoint([x, y, mid])
    lines.segment(gltfPoint([x, y, lo]), at, tint(0x5de1d7, 0.52))
    lines.segment(at, gltfPoint([x, y, hi]), tint(0x998cfb, 0.52))
  }
  return { beacons, barrierOpacity: opacity,
    clipY: options.layer === undefined ? undefined : computeLayerClipY(map, options.layer) }
}

export function buildMapVolumes(map: MapCalibration, options: VolumeOptions) {
  const batches = new Batches()
  const annotations = writeMapVolumes(batches, map, options)
  return { ...batches.view(), ...annotations }
}
