import classes from './classes.js'
import { actorName, agentCode, placed, vector } from './interchange.js'
import type { Row } from './interchange.js'
import { record } from './model.js'
import type { Vec } from './model.js'

type Wall = {
  t: number, path: string, at?: Vec, yaw?: number, vertices: { t: number, at: Vec }[]
  wallPath?: 'centerline' | 'planned'
}

export const wallRpc = (name: string) => Object.hasOwn(classes.wallRpcs, name)

export function exportedClass(path: string | undefined) {
  if (!path) return ''
  // valplay spawns name the package, while companion rows and RPCs name its exported class.
  const leaf = actorName(path)
  return path.endsWith('/' + leaf) ? path + '.' + leaf + '_C' : path
}

function matches(path: string | undefined, name: string): path is string {
  return !!path && classes.wallRpcs[name][0].includes(actorName(path)) &&
    (placed(path)?.kind === 'wall' || actorName(path) === 'GameObject_Pandemic_E_SmokeScreenManager' && agentCode(path) === 'Pandemic')
}

function point(value: unknown, raw?: unknown) {
  const typed = vector(value)
  const packed = record(value) && value.BitCount === 192 && typeof value.Data === 'string' &&
    /^[A-Za-z0-9+/]{32}$/.test(value.Data)
  if (raw == null && !packed) return typed
  let bytes: Uint8Array
  if (raw == null && packed) {
    bytes = Uint8Array.from(atob(value.Data as string), v => v.charCodeAt(0))
  } else if (typeof raw === 'string' && /^[a-f0-9]{48}$/i.test(raw)) {
    bytes = Uint8Array.from(raw.match(/../g)!, v => parseInt(v, 16))
  } else return
  const view = new DataView(bytes.buffer)
  const encoded = vector([0, 8, 16].map(i => view.getFloat64(i, true)))
  if (value == null || raw == null && packed || typed?.every((v, i) => v === encoded?.[i])) return encoded
  return
}

export function wallField(path: string | undefined, name: string, key: string, row: Row, value: unknown) {
  const fields = classes.wallRpcs[name][1]
  if (!matches(path, name) || row.object_net_guid ||
    (row.group_path !== path + '_ClassNetCache' && row.group_path !== exportedClass(path) + '_ClassNetCache') ||
    !Object.hasOwn(fields, key) || fields[key] !== row.compatible_checksum || row.bit_count !== 192) return
  return point(value, row.raw_bits)
}

export function wallPayload(path: string | undefined, name: string, fields: Row[], payload: Row) {
  if (!matches(path, name)) return
  const result: Row = {}
  for (const [key, checksum] of Object.entries(classes.wallRpcs[name][1])) {
    const rows = fields.filter(row => row.name === key)
    if (rows.length !== 1 || rows[0].compatible_checksum !== checksum) return
    result[key] = point(payload[key])
    if (!result[key]) return
  }
  return result
}

function tunnelStep(last: Vec, at: Vec, yaw?: number) {
  if (yaw === undefined) return false
  const rad = yaw * Math.PI / 180, dx = at[0] - last[0], dy = at[1] - last[1]
  const step = dx * Math.cos(rad) + dy * Math.sin(rad)
  const lateral = dy * Math.cos(rad) - dx * Math.sin(rad)
  return step >= 124 && step <= 4500 && Math.abs(lateral) < 1 && Math.abs(step - Math.round(step / 125) * 125) < 1
}

export function wallPoints(life: Wall | undefined, t: number, name: string, payload: Row) {
  if (!life || !matches(life.path, name)) return
  const [, fields, mode] = classes.wallRpcs[name]
  const points = Object.keys(fields).map(key => vector(payload[key]))
  if (!points.every((p): p is Vec => !!p)) return
  const distance = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1])
  if (points.length === 2) {
    const span = distance(points[0], points[1])
    if (t !== life.t || span <= 0 || span > 1250) return
  }
  if (points.length === 2 || mode === 'centerline') {
    const last = life.vertices.at(-1)
    if (last ? points.length === 2 || !tunnelStep(last.at, points[0], life.yaw) :
      !life.at || distance(life.at, points[0]) > 1) return
  }
  life.wallPath = mode
  for (const at of points) life.vertices.push({ t, at })
}
