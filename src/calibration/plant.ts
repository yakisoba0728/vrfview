import type { Vec } from '../model.js'
import { check } from './read.js'
import { cross, dot, scale, sub, unit } from './spatial.js'
import type { Bounds3, Quad } from './spatial.js'
import type { MapCalibration } from './map-calibration.js'

export type PlantVolume = { name: string, ueBoundsCm: Bounds3, cornersUeCm: Vec[] }
export type PlantSite = {
  site: 'A' | 'B' | 'C' | null
  actor: string
  positionUeCm: Vec
  plantZones: PlantVolume[]
  plantBoundsCm: Bounds3
  verticalGapToSurfaceBelowCm: number | null
}

// Binary XYZ order, Z fastest. The local Z axis need not point up (one Pearl box is on its side).
const faces = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]
const epsilonCm = 0.001

function planes(points: Vec[]) {
  check(points.length === 8, 'plant corners')
  return faces.map(indices => {
    const [a, b, c, d] = indices.map(i => points[i])
    let normal = unit(cross(sub(b, a), sub(d, a)))
    const outside = points.filter((_, i) => !indices.includes(i))
    if (dot(normal, sub(outside[0], a)) > 0) normal = scale(normal, -1)
    // Four coplanar vertices and four strictly on the inner side of each supporting plane.
    check(Math.abs(dot(normal, sub(c, a))) <= epsilonCm &&
      outside.every(p => dot(normal, sub(p, a)) < -epsilonCm), 'convex plant volume')
    return { normal, origin: a, quad: [a, b, c, d] as Quad }
  })
}

const prepared = new WeakMap<PlantVolume, ReturnType<typeof planes>>()

export function preparePlantVolume(volume: PlantVolume) {
  prepared.set(volume, planes(volume.cornersUeCm))
  return volume
}

export function plantFloor(volume: PlantVolume): Quad {
  const sides = prepared.get(volume) ?? planes(volume.cornersUeCm)
  return sides.reduce((a, b) => a.normal[2] < b.normal[2] ? a : b).quad
}

/** Inclusive half-space test. The tolerance only covers decimal round-off in exported positions. */
export function isInsidePlantVolume(uePosCm: Vec, volume: PlantVolume) {
  if (uePosCm.length !== 3 || !uePosCm.every(Number.isFinite)) return false
  const sides = prepared.get(volume) ?? planes(volume.cornersUeCm)
  return sides.every(({ normal, origin }) => dot(normal, sub(uePosCm, origin)) <= epsilonCm)
}

export function findSiteForPlant(map: MapCalibration, uePosCm: Vec): PlantSite | undefined {
  // The authored actor name is reversed on Icebox. Preserve the calibrated site label.
  return map.sites.find(site => site.plantZones.some(zone => isInsidePlantVolume(uePosCm, zone)))
}

/** Some recorded Spike pivots sit slightly below the floor. Intersect only the upward vertical
 *  segment, preserving both the footprint and the unmodified point for exact containment checks. */
export function findSiteNearPlantFloor(map: MapCalibration, uePosCm: Vec, maxRiseCm: number) {
  if (uePosCm.length !== 3 || !uePosCm.every(Number.isFinite) || !Number.isFinite(maxRiseCm) || maxRiseCm < 0) return
  let closest: { site: PlantSite, riseCm: number } | undefined
  for (const site of map.sites) for (const zone of site.plantZones) {
    let lo = 0, hi = maxRiseCm
    for (const { normal, origin } of prepared.get(zone) ?? planes(zone.cornersUeCm)) {
      const d = dot(normal, sub(uePosCm, origin))
      const slope = normal[2]
      if (Math.abs(slope) < 1e-10) {
        if (d > epsilonCm) { hi = -Infinity; break }
      } else if (slope < 0) lo = Math.max(lo, -d / slope)
      else hi = Math.min(hi, -d / slope)
    }
    if (lo <= hi + epsilonCm && (!closest || lo < closest.riseCm)) closest = { site, riseCm: lo }
  }
  return closest
}
