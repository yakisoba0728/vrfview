import { gzip, MiB, validSize } from '../file-format.js'
import { exactBuffer, isMessage, Passes, rustCode, validId, validLength } from './protocol.js'
import type { Counter } from './protocol.js'
import type { Decoder, Failure, Host, Reader } from './types.js'

function readRange(file: Blob, reader: Reader, offset: number, length: number) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 ||
    length < 1 || length > 262144 || offset > file.size - length) throw 2
  const bytes = reader.readAsArrayBuffer(file.slice(offset, offset + length))
  if (!exactBuffer(bytes, length)) throw 2
  return new Uint8Array(bytes)
}

function checkOutput(bytes: Uint8Array, memory: WebAssembly.Memory) {
  if (memory.buffer.byteLength >= 240 * MiB) throw 10
  if (!(bytes instanceof Uint8Array) || bytes.byteOffset || !exactBuffer(bytes.buffer, bytes.byteLength) ||
    bytes.buffer === memory.buffer) throw 'invalid'
  if (!validLength(bytes.byteLength)) throw bytes.byteLength ? 12 : 'invalid'
}

export function convert(file: Blob, reader: Reader, decoder: Decoder, post: (v: Counter) => void,
  now = () => performance.now()) {
  const { memory } = decoder, passes = new Passes(file.size)
  let refusal: 2 | 10 | 14 | undefined
  function stop(code: 2 | 10 | 14): never {
    refusal ??= code
    throw refusal
  }
  function check() {
    if (refusal) throw refusal
    if (memory.buffer.byteLength >= 240 * MiB) stop(10)
  }
  const readAt = (offset: number, length: number) => {
    check()
    try { return readRange(file, reader, offset, length) } catch { return stop(2) }
  }
  let last = -Infinity, sent: Counter | undefined
  const progress: Parameters<Decoder['convert']>[2] = (phase, done, total) => {
    check()
    const value = passes.accept(phase, done, total)
    if (!value) return stop(14)
    const time = now()
    if (sent?.phase === phase && (sent.done === done || done !== total && time - last < 100)) return
    try { post(value) } catch { return stop(14) }
    sent = value
    last = time
  }
  check()
  let bytes: Uint8Array
  try { bytes = decoder.convert(file.size, readAt, progress, true) }
  catch (reason) { throw refusal ?? (rustCode(reason) ? reason : 'trap') }
  check()
  if (!passes.complete) throw 14
  checkOutput(bytes, memory)
  return bytes
}

export function decodeWorker(host: Host, load: () => Promise<Decoder>) {
  let id = 0, done = false, prepared: { bytes: Uint8Array, memory: WebAssembly.Memory } | undefined
  const fail = (code: Failure) => {
    if (done) return
    done = true
    prepared = undefined
    try { host.postMessage({ id, type: 'fail', code }) } catch { /* Page watchdog. */ }
  }
  async function start(file: Blob) {
    if (!validSize(file.size)) return fail(1)
    if (file.size < 2) return fail(3)
    if (!host.FileReaderSync) return fail('unsupported')
    let reader: Reader
    try {
      reader = new host.FileReaderSync()
      if (gzip(readRange(file, reader, 0, 2))) return fail('gzip')
    } catch { return fail(2) }
    let decoder: Decoder
    try { decoder = await load() } catch { return fail('module') }
    if (done) return
    if (decoder.memory.buffer.byteLength >= 240 * MiB) return fail(10)
    host.postMessage({ id, type: 'loaded' })
    try {
      const bytes = convert(file, reader, decoder, value => host.postMessage({ id, type: 'progress', ...value }))
      prepared = { bytes, memory: decoder.memory }
      host.postMessage({ id, type: 'prepared', length: bytes.byteLength })
    } catch (reason) { fail(rustCode(reason) || reason === 'trap' || reason === 'invalid' ? reason : 'worker') }
  }
  host.onmessageerror = () => fail('worker')
  host.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (done) return
    if (!id && data && typeof data === 'object' && 'id' in data && validId(data.id)) {
      id = data.id
      if (isMessage(data, id, 'start', 'blob') && data.blob instanceof Blob && !(data.blob instanceof File)) {
        void start(data.blob).catch(() => fail('worker'))
        return
      }
    }
    if (!prepared || !isMessage(data, id, 'send', 'port') || !(data.port instanceof MessagePort)) return fail('worker')
    const { bytes, memory } = prepared
    prepared = undefined
    try {
      checkOutput(bytes, memory)
      data.port.postMessage({ id, type: 'json', bytes: bytes.buffer }, [bytes.buffer])
      done = true
    } catch (reason) { fail(reason === 10 ? 10 : 'worker') }
    finally { data.port.close() }
  }
}
