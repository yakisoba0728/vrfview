import { ViewerError } from '../i18n.js'
import { finite, record } from '../model.js'
import type { Bundle, Vec } from '../model.js'
import { labelFor, normalize } from '../names.js'
import { affine, normalAxes, sub, uePoint, ueToGltf } from './coords3d.js'
import type { Bounds3, Mat4 } from './coords3d.js'

export const manifestLimit = 1024 * 1024
type Reference = { name?: string, ueCm: Vec, gltfM?: Vec }
export type MapEntry = {
  mapCode: string
  displayName: string
  file: string
  bytes?: number
  sha256?: string
  triangles?: number
  ueBoundsCm?: Bounds3
  gltfBoundsM?: Bounds3
  transformFromUeCm: Mat4
  referencePointsUeCm: Reference[]
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new ViewerError('map3dManifest')
}

function triple(value: unknown): Vec {
  const v = record(value) ? [value.x, value.y, value.z] : value
  check(Array.isArray(v) && v.length === 3 && v.every(finite))
  return v as Vec
}

function bounds(value: unknown): Bounds3 | undefined {
  if (value === undefined) return
  const pair = record(value) ? [value.min, value.max] : value
  check(Array.isArray(pair) && pair.length === 2)
  const min = triple(pair[0]), max = triple(pair[1])
  check(min.every((v, i) => v <= max[i]))
  return { min, max }
}

function matrix(value: unknown): Mat4 {
  if (value === undefined) return ueToGltf
  if (record(value)) value = value.matrix
  if (!Array.isArray(value)) throw new ViewerError('map3dTransform')
  // JSON rows are human-readable. Flat arrays follow glTF column order.
  const rows = value.length === 4 && value.every(v => Array.isArray(v) && v.length === 4)
  const m = rows ? value.flat() : value
  if (m.length !== 16 || !m.every(finite)) throw new ViewerError('map3dTransform')
  const transpose = m.map((_, i) => m[(i % 4) * 4 + (i >> 2)])
  const result = rows ? transpose : m
  if (!affine(result) || !normalAxes(result)) throw new ViewerError('map3dTransform')
  return result
}

function references(value: unknown): Reference[] {
  if (value === undefined) return []
  const points = record(value) ? Object.values(value) : value
  check(Array.isArray(points))
  return points.map(point => {
    if (!record(point)) return { ueCm: triple(point) }
    const ueCm = triple(point.positionUeCm ?? point.ueCm ?? point.position ?? point)
    const name = typeof point.name === 'string' ? point.name : undefined
    return { name, ueCm, gltfM: point.gltfM === undefined ? undefined : triple(point.gltfM) }
  })
}

export function referenceAlignment(entry: MapEntry, extent = entry.gltfBoundsM) {
  return entry.referencePointsUeCm.map(({ ueCm, gltfM }) => {
    const world = uePoint(ueCm, entry.transformFromUeCm)
    const errorM = gltfM && Math.hypot(...sub(world, gltfM))
    const inside = extent && world.every((n, i) => n >= extent.min[i] - 0.02 && n <= extent.max[i] + 0.02)
    return { world, errorM, inside }
  })
}

/** Paths are relative to maps-3d. Never let a manifest choose an origin, query or parent directory. */
export function mapPath(raw: unknown) {
  check(typeof raw === 'string' && raw.length <= 512)
  const file = raw.replace(/^\.\//, '').replace(/^maps-3d\//, '')
  check(/\.glb$/i.test(file) && file.split('/').every(part =>
    /^[\p{L}\p{N}_-][\p{L}\p{N} ._()-]*$/u.test(part) && !/[. ]$/.test(part)))
  return file
}

export function parseManifest(value: unknown): MapEntry[] {
  check(record(value) && Array.isArray(value.maps))
  const standard = matrix(value.transformFromUeCm)
  return value.maps.map(row => {
    check(record(row))
    const { mapCode, displayName, bytes, triangles, sha256 } = row
    check(typeof mapCode === 'string' && mapCode.length <= 256 && normalize(mapCode))
    check(typeof displayName === 'string' && displayName.length <= 256 && displayName.trim())
    check(bytes === undefined || finite(bytes) && Number.isSafeInteger(bytes) && bytes > 0)
    check(triangles === undefined || finite(triangles) && Number.isSafeInteger(triangles) && triangles >= 0)
    check(sha256 === undefined || typeof sha256 === 'string' && /^[a-f0-9]{64}$/i.test(sha256))
    const entry: MapEntry = {
      mapCode, displayName, bytes, triangles, sha256: sha256?.toLowerCase(), file: mapPath(row.file),
      ueBoundsCm: bounds(row.ueBoundsCm), gltfBoundsM: bounds(row.gltfBoundsM),
      transformFromUeCm: row.transformFromUeCm === undefined ? standard : matrix(row.transformFromUeCm),
      referencePointsUeCm: references(row.referencePointsUeCm),
    }
    if (referenceAlignment(entry).some(p => !p.world.every(finite) || (p.errorM ?? 0) > 0.02)) {
      throw new ViewerError('map3dTransform')
    }
    return entry
  })
}

export function mapEntry(entries: MapEntry[], map: Bundle['map'], filename?: string) {
  const name = (value: string) => normalize(labelFor('maps', value))
  const matches = entries.filter(e => !filename || e.file.split('/').at(-1)!.toLowerCase() === filename.toLowerCase())
  const code = normalize(map.url?.split('/').at(-1) ?? map.name)
  const exact = matches.filter(e => normalize(e.mapCode) === code)
  const options = exact.length ? exact : matches.filter(e =>
    name(e.mapCode) === name(map.name) || name(e.displayName) === name(map.name))
  return options.length === 1 ? options[0] : undefined
}
