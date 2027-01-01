import { gzip, rawCandidate } from './file-format.js'
import { ViewerError } from './i18n.js'
import { record, timestamp, validate } from './model.js'
import type { Bundle } from './model.js'
import { Projection } from './projection.js'
import type { Row } from './interchange.js'
import { str } from './interchange.js'

export { bundleUrl } from './reader.js'

type Progress = (rows: number) => void

async function stream(blob: Blob) {
  const signature = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
  if (!gzip(signature)) return blob.stream()
  if (!globalThis.DecompressionStream) throw new ViewerError('gzipError')
  return blob.stream().pipeThrough(new DecompressionStream('gzip'))
}

export async function parseBundle(blob: Blob, checking?: () => void): Promise<Bundle> {
  let data: unknown
  try { data = await new Response(await stream(blob)).json() }
  catch (error) {
    if (error instanceof ViewerError || error instanceof DOMException && error.name === 'NotReadableError') throw error
    throw new ViewerError('jsonError')
  }
  checking?.()
  const bundle = validate(data)
  if (bundle.players.some(p => p.crosshair !== undefined || p.share_code !== undefined || Object.hasOwn(p, 'crosshairUpdates')) ||
      record(bundle.review) && ('crosshairs' in bundle.review || 'crosshair' in bundle.review)) {
    const { importCrosshairs } = await import('./crosshair-import.js')
    importCrosshairs(bundle)
  }
  if (!Object.hasOwn(bundle, 'review') && !Object.hasOwn(bundle, 'reviewWarnings')) return bundle
  const { withReview } = await import('./review/index.js')
  return withReview(bundle)
}

async function readLines(file: File, receive: (row: Row, index: number) => void, progress: Progress, limit = Infinity) {
  const reader = (await stream(file)).pipeThrough(new TextDecoderStream()).getReader()
  let tail = '', n = 0
  function line(text: string) {
    if (!text.trim()) return
    let value
    try { value = JSON.parse(text) } catch { throw new ViewerError('invalidLine', n + 1) }
    if (!record(value)) throw new ViewerError('objectLine', n + 1)
    receive(value, n++)
    if (n % 100000 === 0) progress(n)
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const text = tail + value
      let start = 0, next
      while ((next = text.indexOf('\n', start)) !== -1) {
        line(text.slice(start, next))
        if (n === limit) return n
        start = next + 1
      }
      tail = text.slice(start)
    }
    line(tail)
  } finally {
    try { await reader.cancel() } finally { reader.releaseLock() }
  }
  if (!n) throw new ViewerError('emptyTable')
  return n
}

const order = ['net_guids', 'actors', 'events', 'fields', 'movement']

const integer = 'json_integer', string = 'json_string'
const registry = { net_guid: integer, path: string, outer_net_guid: integer }
const fields = {
  time_ms: integer, packet_id: integer, channel_index: integer, actor_net_guid: integer, object_net_guid: integer,
  group_path: string, handle: integer, field_name: string, compatible_checksum: integer, bit_count: integer,
  raw_bits: 'hex', value_i64: integer, value_f64: 'json_number_finite', value_bool: 'json_boolean', value_str: string,
}

function companionSchema(table: string, row: Row) {
  const error = new ViewerError(table === 'fields' ? 'fieldCompanionError' : 'registryError')
  if (!Array.isArray(row.columns) || !timestamp(row.rows)) throw error
  const types = new Map<string, unknown>()
  for (const c of row.columns) {
    if (!record(c) || typeof c.name !== 'string' || types.has(c.name)) throw error
    types.set(c.name, c.encoding)
  }
  // JSONL v1 uses the encoding, including for dictionary-encoded Arrow columns.
  for (const [key, encoding] of Object.entries(table === 'fields' ? fields : registry)) {
    if (types.get(key) !== encoding) throw error
  }
}

// Verify the last handoff in each valplay group before replaying the full field history.
class FieldCompanion {
  private handoffs = new Map<string, { expected: number, last?: unknown }>()

  replaces(row: Row) {
    if (row.type !== 'export_group_received') return false
    if (record(row.payload)) for (const key of ['PlayerState', 'NewCurrentEquippable']) {
      const value = row.payload[key]
      if (timestamp(value) && timestamp(row.time_ms) && timestamp(row.actor_net_guid)) {
        this.handoffs.set([row.time_ms, row.actor_net_guid, key].join('/'), { expected: value })
      }
    }
    return true
  }

  field(row: Row) {
    const { value_i64: integer, value_f64: decimal, value_bool: flag, value_str: text } = row
    if (!timestamp(row.time_ms) || !timestamp(row.packet_id) || !timestamp(row.channel_index) ||
        !timestamp(row.actor_net_guid) || row.object_net_guid !== null && !timestamp(row.object_net_guid) ||
        !timestamp(row.bit_count) || !timestamp(row.handle) ||
        row.compatible_checksum !== null && !timestamp(row.compatible_checksum) ||
        row.group_path !== null && typeof row.group_path !== 'string' ||
        row.field_name !== null && typeof row.field_name !== 'string' ||
        row.raw_bits !== null && (typeof row.raw_bits !== 'string' || row.raw_bits.length % 2 || /[^a-f0-9]/i.test(row.raw_bits)) ||
        integer !== null && !Number.isSafeInteger(integer) || decimal !== null && !Number.isFinite(decimal) ||
        flag !== null && typeof flag !== 'boolean' || text !== null && typeof text !== 'string' ||
        Number(integer !== null) + Number(decimal !== null) + Number(flag !== null) + Number(text !== null) > 1) {
      throw new ViewerError('fieldCompanionError')
    }
    const key = row.field_name
    if (key !== 'PlayerState' && key !== 'NewCurrentEquippable') return
    const expected = this.handoffs.get([row.time_ms, row.actor_net_guid, key].join('/'))
    if (expected) expected.last = integer
  }

  verify(manifest: Row, count: number) {
    let matched = false
    for (const { expected, last } of this.handoffs.values()) {
      if (expected !== last) throw new ViewerError('fieldCompanionError')
      if (expected) matched = true
    }
    if (!record(manifest.adapter) || manifest.adapter.field_rows_read !== count || !matched) {
      throw new ViewerError('fieldCompanionError')
    }
  }
}

function header(row: Row) {
  const table = str(row.table)?.replace(/\.parquet$/, '')
  if (row.format !== 'vrfkit.parquet-jsonl' || row.type !== 'schema' || row.version !== 1 ||
      !table || !order.includes(table) || row.rows !== undefined && !timestamp(row.rows)) {
    throw new ViewerError('schemaError')
  }
  return table
}

export async function loadFiles(files: File[], progress: Progress = () => {}, checking?: () => void): Promise<Bundle> {
  if (!files.length || files.some(f => rawCandidate(f.name))) throw new ViewerError('filesError')
  const name = (f: File) => f.name.toLowerCase().replace(/\.gz$/, '')
  if (files.length === 1 && !/\.(ndjson|jsonl)$/.test(name(files[0]))) return parseBundle(files[0], checking)
  const manifest = files.find(f => name(f) === 'manifest.json')
  const metadata: unknown = manifest ? await new Response(await stream(manifest)).json() : {}
  if (!record(metadata)) throw new ViewerError('manifestError')
  const valplay = files.some(f => name(f).endsWith('.ndjson'))
  // Read the registry and actor lifetimes before fields, then sample motion last.
  const tables = new Map<string, File>()
  for (const file of files) {
    if (file === manifest) continue
    let table = name(file).split('.')[0]
    if (name(file).endsWith('.ndjson')) {
      if (!['events.ndjson', 'movement.ndjson'].includes(name(file))) throw new ViewerError('ndjsonError')
    } else {
      if (!name(file).endsWith('.jsonl')) throw new ViewerError('filesError')
      await readLines(file, row => {
        table = header(row)
        if (valplay && (table === 'fields' || table === 'net_guids')) companionSchema(table, row)
      }, progress, 1)
      if (valplay && table !== 'net_guids' && table !== 'fields') throw new ViewerError('filesError')
    }
    if (tables.has(table)) throw new ViewerError('filesError')
    tables.set(table, file)
  }
  const companion = valplay && tables.has('fields') ? new FieldCompanion() : undefined
  if (companion && (!tables.has('net_guids') || !tables.has('events'))) throw new ViewerError('fieldCompanionError')
  const projection = new Projection(metadata, valplay ? 'valplay' : 'jsonl', !!companion)
  let total = 0
  for (const table of order) {
    const file = tables.get(table)
    if (!file) continue
    const jsonl = name(file).endsWith('.jsonl')
    let expected: unknown
    const count = await readLines(file, (r, i) => {
      if (!jsonl) {
        if (table !== 'events' || !companion?.replaces(r)) projection.receive(r, table)
        return
      }
      if (!i) {
        if (header(r) !== table) throw new ViewerError('schemaError')
        if (table === 'events') projection.timelineSchema(r)
        expected = r.rows
        return
      }
      if (r.type !== 'row' || !record(r.values)) throw new ViewerError('rowError')
      if (companion && table === 'fields') companion.field(r.values)
      projection.receive(r.values, table)
    }, n => progress(total + n - Number(jsonl)))
    const observations = count - Number(jsonl)
    if (expected !== undefined && expected !== observations) throw new ViewerError('countError')
    if (table === 'fields') companion?.verify(metadata, observations)
    if (valplay && table === 'net_guids' &&
        (!record(metadata.adapter) || metadata.adapter.net_guid_rows_read !== observations)) throw new ViewerError('registryError')
    projection.tables[table] = observations
    total += observations
  }
  checking?.()
  return projection.finish()
}
