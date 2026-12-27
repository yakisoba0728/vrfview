/** Stream the upstream interchange formats. Keep only the observations used by the viewer. */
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
  if (signature[0] !== 31 || signature[1] !== 139) return blob.stream()
  if (!globalThis.DecompressionStream) throw new ViewerError('gzipError')
  return blob.stream().pipeThrough(new DecompressionStream('gzip'))
}

export async function parseBundle(blob: Blob): Promise<Bundle> {
  let data: unknown
  try { data = await new Response(await stream(blob)).json() }
  catch (error) {
    if (error instanceof ViewerError || error instanceof DOMException && error.name === 'NotReadableError') throw error
    throw new ViewerError('jsonError')
  }
  return validate(data)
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

function header(row: Row) {
  const table = str(row.table)?.replace(/\.parquet$/, '')
  if (row.format !== 'vrfkit.parquet-jsonl' || row.type !== 'schema' || row.version !== 1 ||
      !table || !order.includes(table) || row.rows !== undefined && !timestamp(row.rows)) {
    throw new ViewerError('schemaError')
  }
  return table
}

export async function loadFiles(files: File[], progress: Progress = () => {}): Promise<Bundle> {
  if (!files.length) throw new ViewerError('filesError')
  const name = (f: File) => f.name.toLowerCase().replace(/\.gz$/, '')
  if (files.length === 1 && !/\.(ndjson|jsonl)$/.test(name(files[0]))) return parseBundle(files[0])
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
      await readLines(file, row => { table = header(row) }, progress, 1)
      if (valplay && table !== 'net_guids') throw new ViewerError('filesError')
    }
    if (tables.has(table)) throw new ViewerError('filesError')
    tables.set(table, file)
  }
  const projection = new Projection(metadata, valplay ? 'valplay' : 'jsonl')
  let total = 0
  for (const table of order) {
    const file = tables.get(table)
    if (!file) continue
    const jsonl = name(file).endsWith('.jsonl')
    let expected: unknown
    const count = await readLines(file, (r, i) => {
      if (!jsonl) return projection.receive(r, table)
      if (!i) {
        if (header(r) !== table) throw new ViewerError('schemaError')
        expected = r.rows
        return
      }
      if (r.type !== 'row' || !record(r.values)) throw new ViewerError('rowError')
      projection.receive(r.values, table)
    }, n => progress(total + n - Number(jsonl)))
    const observations = count - Number(jsonl)
    if (expected !== undefined && expected !== observations) throw new ViewerError('countError')
    if (valplay && table === 'net_guids' &&
        (!record(metadata.adapter) || metadata.adapter.net_guid_rows_read !== observations)) throw new ViewerError('registryError')
    projection.tables[table] = observations
    total += observations
  }
  return projection.finish()
}
