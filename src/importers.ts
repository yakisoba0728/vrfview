/** Stream the upstream interchange formats. Keep only the observations used by the viewer. */
import { ViewerError } from './i18n.js'
import { record, timestamp, validate } from './model.js'
import type { Bundle } from './model.js'

import { Projection } from './projection.js'
import type { Row } from './interchange.js'
import { str } from './interchange.js'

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

async function readLines(file: File, receive: (row: Row, index: number) => void, progress: Progress) {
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

export async function loadFiles(files: File[], progress: Progress = () => {}): Promise<Bundle> {
  if (!files.length) throw new ViewerError('filesError')
  const name = (f: File) => f.name.toLowerCase().replace(/\.gz$/, '')
  if (files.length === 1 && !/\.(ndjson|jsonl)$/.test(name(files[0]))) return parseBundle(files[0])
  const manifest = files.find(f => name(f) === 'manifest.json')
  const metadata: unknown = manifest ? await new Response(await stream(manifest)).json() : {}
  if (!record(metadata)) throw new ViewerError('manifestError')
  const valplay = files.some(f => name(f).endsWith('.ndjson'))
  const tables = files.filter(f => f !== manifest)
  if (tables.some(f => !name(f).endsWith(valplay ? '.ndjson' : '.jsonl'))) throw new ViewerError('filesError')
  const projection = new Projection(metadata, valplay ? 'valplay' : 'jsonl')
  for (const file of files) {
    if (file === manifest) continue
    const ndjson = name(file).endsWith('.ndjson')
    if (ndjson && !['events.ndjson', 'movement.ndjson'].includes(name(file))) throw new ViewerError('ndjsonError')
    let table = name(file).split('.')[0], expected: number | undefined
    const count = await readLines(file, (r, i) => {
      if (ndjson) return projection.receive(r, table)
      if (!i) {
        if (r.format !== 'vrfkit.parquet-jsonl' || r.type !== 'schema' || r.version !== 1 || !str(r.table)) {
          throw new ViewerError('schemaError')
        }
        table = String(r.table).replace(/\.parquet$/, '')
        if (!['movement', 'events', 'actors', 'fields'].includes(table) ||
            r.rows !== undefined && !timestamp(r.rows)) throw new ViewerError('schemaError')
        expected = r.rows
        return
      }
      if (r.type !== 'row' || !record(r.values)) throw new ViewerError('rowError')
      projection.receive(r.values, table)
    }, progress)
    const observations = count - (ndjson ? 0 : 1)
    if (expected !== undefined && expected !== observations) throw new ViewerError('countError')
    if (Object.hasOwn(projection.tables, table)) throw new ViewerError('filesError')
    projection.tables[table] = observations
  }
  return projection.finish()
}

/** The only request derived from the query string is an explicit same-origin replay URL. */
export function bundleUrl(raw: string, base: string) {
  let url: URL
  try { url = new URL(raw, base) } catch { throw new ViewerError('urlError') }
  if (url.origin !== new URL(base).origin || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new ViewerError('urlError')
  }
  return url
}
