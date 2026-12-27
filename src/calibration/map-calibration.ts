import type { Bundle, Vec } from '../model.js'
import { labelFor, normalize } from '../names.js'
import type { SpawnBarrier } from './barriers.js'
import { preparePlantVolume } from './plant.js'
import type { PlantSite, PlantVolume } from './plant.js'
import { check, documentRoot, list, name, numberIn, object, readCalibration } from './read.js'
import type { CalibrationSource } from './read.js'
import { within } from './spatial.js'
import type { Bounds3 } from './spatial.js'

export * from './barriers.js'
export { findSiteForPlant, findSiteNearPlantFloor, isInsidePlantVolume, plantFloor } from './plant.js'
export type { PlantSite, PlantVolume } from './plant.js'

export type LayerSample = [x: number, y: number, lowerCm: number, upperCm: number, midpointCm: number]
export type FloorBand = { zCm: number, yM: number, minCm: number, maxCm: number, samples: number }
type Spawn = { name: string, positionUeCm: Vec, verticalGapToSurfaceBelowCm: number | null }
type Minimap = { xMultiplier: number, yMultiplier: number, xScalarToAdd: number, yScalarToAdd: number }
export type MapCalibration = {
  mapCode: string
  displayName: string
  ueBoundsCm: Bounds3
  minimap: Minimap | null
  sites: PlantSite[]
  spawns: Spawn[]
  barriers: SpawnBarrier[]
  spawnRooms: SpawnBarrier[]
  floorZBoundariesCm: number[] | null
  derivedLayerSamplesCm: LayerSample[]
  floors: FloorBand[]
}
export type MapCalibrationPack = { maps: MapCalibration[] }

function vec(input: unknown, field: string, limit = 1e6): Vec {
  return list(input, 3, field, 3).map(v => numberIn(v, field, -limit, limit)) as Vec
}

function bounds(input: unknown, field: string): Bounds3 {
  const b = object(input, field)
  const min = vec(b.min, field), max = vec(b.max, field)
  check(min.every((v, i) => v < max[i]), field)
  return { min, max }
}

function checkBounds(points: Vec[], box: Bounds3) {
  for (let axis = 0; axis < 3; axis++) {
    const values = points.map(p => p[axis])
    check(Math.abs(Math.min(...values) - box.min[axis]) < 0.01 &&
      Math.abs(Math.max(...values) - box.max[axis]) < 0.01, 'plant bounds')
  }
}

function zone(input: unknown, map: Bounds3): PlantVolume {
  const z = object(input, 'plant zone')
  const cornersUeCm = list(z.cornersUeCm, 8, 'plant corners', 8).map(p => vec(p, 'plant corner'))
  check(cornersUeCm.every(p => within(p, map, 0.01)), 'plant location')
  const ueBoundsCm = bounds(z.ueBoundsCm, 'zone bounds')
  checkBounds(cornersUeCm, ueBoundsCm)
  return preparePlantVolume({ name: name(z.name, 'zone name'), cornersUeCm, ueBoundsCm })
}

function anchor(row: Record<string, unknown>, map: Bounds3) {
  const positionUeCm = vec(row.positionUeCm, 'anchor')
  check(within(positionUeCm, map, 0.01), 'anchor location')
  return positionUeCm
}

function gap(row: Record<string, unknown>) {
  return row.verticalGapToSurfaceBelowCm == null ? null : numberIn(row.verticalGapToSurfaceBelowCm, 'gap')
}

function site(input: unknown, map: Bounds3): PlantSite {
  const row = object(input, 'site')
  const { site } = row
  check(site === null || site === 'A' || site === 'B' || site === 'C', 'site label')
  const plantZones = list(row.plantZones, 64, 'plant zones', 1).map(z => zone(z, map))
  const plantBoundsCm = bounds(row.plantBoundsCm, 'site bounds')
  checkBounds(plantZones.flatMap(z => z.cornersUeCm), plantBoundsCm)
  return { site, actor: name(row.actor, 'site actor'), positionUeCm: anchor(row, map),
    plantZones, plantBoundsCm, verticalGapToSurfaceBelowCm: gap(row) }
}

function barrier(input: unknown, map: Bounds3): SpawnBarrier {
  const row = object(input, 'barrier')
  const scale = vec(row.scale, 'barrier scale', 100)
  check(scale.every(v => Math.abs(v) >= 0.001), 'barrier scale')
  const meshBoundsCm = row.meshBoundsCm === null ? null : bounds(row.meshBoundsCm, 'mesh bounds')
  // Some collision volumes extend above/below the exported level. Retain the actual bounds here.
  if (meshBoundsCm) check(meshBoundsCm.min.every((v, i) => v < map.max[i] && meshBoundsCm.max[i] > map.min[i]),
    'barrier outside map')
  return { name: name(row.name, 'barrier name'), positionUeCm: anchor(row, map),
    pitchYawRollDeg: vec(row.pitchYawRollDeg, 'rotation', 36000), scale, meshBoundsCm }
}

function minimap(input: unknown): Minimap | null {
  if (input === null) return null
  const m = object(input, 'minimap')
  const xMultiplier = numberIn(m.xMultiplier, 'x multiplier', -1, 1)
  const yMultiplier = numberIn(m.yMultiplier, 'y multiplier', -1, 1)
  check(Math.min(Math.abs(xMultiplier), Math.abs(yMultiplier)) >= 1e-9, 'minimap scale')
  return { xMultiplier, yMultiplier, xScalarToAdd: numberIn(m.xScalarToAdd, 'x offset', -100, 100),
    yScalarToAdd: numberIn(m.yScalarToAdd, 'y offset', -100, 100) }
}

function layer(input: unknown, map: Bounds3): LayerSample {
  const row = list(input, 5, 'layer sample', 5).map(v => numberIn(v, 'layer value')) as LayerSample
  const [x, y, lo, hi, mid] = row
  check(within([x, y, lo], map, 0.01) && within([x, y, hi], map, 0.01) &&
    lo < mid && mid < hi && Math.abs((lo + hi) / 2 - mid) <= 0.01, 'layer interval')
  return row
}

/** Complete-link clustering avoids chaining stair steps into a single floor. Samples are heuristic. */
export function clusterFloorBands(samples: readonly LayerSample[], spreadCm = 125): FloorBand[] {
  numberIn(spreadCm, 'floor spread', 0, 200)
  const sorted = samples.flatMap(([, , lo, hi]) => [lo, hi]).sort((a, b) => a - b)
  const bands: FloorBand[] = []
  for (let i = 0; i < sorted.length;) {
    let end = i + 1
    while (end < sorted.length && sorted[end] - sorted[i] <= spreadCm) end++
    const zCm = (sorted[(end + i - 1) >> 1] + sorted[(end + i) >> 1]) / 2
    bands.push({ zCm, yM: zCm / 100, minCm: sorted[i], maxCm: sorted[end - 1], samples: end - i })
    i = end
  }
  return bands
}

function parseMap(input: unknown): MapCalibration {
  const row = object(input, 'map')
  const mapCode = name(row.mapCode, 'map code'), displayName = name(row.displayName, 'display name')
  check(normalize(mapCode) && normalize(displayName), 'map name')
  const map = bounds(row.ueBoundsCm, 'map bounds')
  const sites = list(row.sites, 16, 'sites').map(s => site(s, map))
  const labels = sites.map(s => s.site).filter(s => s !== null)
  check(labels.length === new Set(labels).size, 'duplicate site')
  const spawns = list(row.spawns, 256, 'spawns').map(item => {
    const spawn = object(item, 'spawn')
    return { name: name(spawn.name, 'spawn name'), positionUeCm: anchor(spawn, map),
      verticalGapToSurfaceBelowCm: gap(spawn) }
  })
  const barriers = list(row.barriers, 256, 'barriers').map(b => barrier(b, map))
  const spawnRooms = list(row.spawnRooms, 64, 'spawn rooms').map(b => barrier(b, map))
  const derivedLayerSamplesCm = list(row.derivedLayerSamplesCm, 8192, 'layer samples').map(s => layer(s, map))
  const floorZBoundariesCm = row.floorZBoundariesCm === null ? null :
    list(row.floorZBoundariesCm, 64, 'floor boundaries').map(v => numberIn(v, 'boundary', map.min[2], map.max[2]))
  check(!floorZBoundariesCm || floorZBoundariesCm.every((v, i, a) => !i || v > a[i - 1]), 'floor order')
  return { mapCode, displayName, minimap: minimap(row.minimap), ueBoundsCm: map, sites, spawns, barriers, spawnRooms,
    floorZBoundariesCm, derivedLayerSamplesCm, floors: clusterFloorBands(derivedLayerSamplesCm) }
}

export function parseMapCalibration(input: unknown): MapCalibrationPack {
  const root = documentRoot(input)
  if (root.units !== undefined) check(/^cm\b/.test(name(root.units, 'units', 256)), 'distance unit')
  const maps = list(root.maps, 128, 'maps', 1).map(parseMap)
  check(new Set(maps.map(m => normalize(m.mapCode))).size === maps.length, 'duplicate map')
  return { maps }
}

export function loadMapCalibration(source?: CalibrationSource) {
  return readCalibration(source, parseMapCalibration)
}

export function findMapCalibration(pack: MapCalibrationPack | undefined, reference: Bundle['map'] | string) {
  if (!pack) return
  const { name, url } = typeof reference === 'string' ? { name: reference, url: undefined } : reference
  for (const value of [url, name]) {
    if (!value) continue
    const leaf = value.split(/[?#]/, 1)[0].split('/').filter(Boolean).at(-1)?.split('.')[0]
    const key = normalize(leaf)
    const code = pack.maps.find(map => normalize(map.mapCode) === key)
    if (code) return code
  }
  const alias = normalize(labelFor('maps', name))
  const candidates = pack.maps.filter(m => normalize(m.displayName) === alias)
  return candidates.length === 1 ? candidates[0] : undefined
}
