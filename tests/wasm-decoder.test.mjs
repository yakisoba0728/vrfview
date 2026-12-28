import assert from 'node:assert/strict'
import test from 'node:test'
import { MiB } from '../dist/file-format.js'
import { convert, decodeWorker } from '../dist/wasm-drop/decode.js'
import { exactBuffer, validLength } from '../dist/wasm-drop/protocol.js'
import { failure } from '../dist/wasm-drop/messages.js'
import { setLanguage } from '../dist/i18n.js'

const file = new Blob([new Uint8Array(256 * 1024)])
const reader = { readAsArrayBuffer: part => new ArrayBuffer(part.size) }
const finish = (progress, n = file.size) => {
  for (const phase of [1, 2]) {
    assert.equal(progress(phase, 0, n), undefined)
    assert.equal(progress(phase, n, n), undefined)
  }
  assert.equal(progress(3, 0, 0), undefined)
  return new Uint8Array([123, 125])
}
function adapter(fn, options = {}) {
  const memory = options.memory ?? { buffer: new ArrayBuffer(65536) }
  return convert(file, options.reader ?? reader, { memory, convert: fn }, options.post ?? (() => {}), options.now)
}
const rejects = (fn, code) => assert.throws(fn, reason => reason === code)

test('the ABI receives primitive true, exact synchronous fresh range views and five unthrottled boundaries', () => {
  const values = []
  let calls = 0
  const out = adapter((size, read, progress, redact) => {
    calls++
    assert.equal(size, file.size)
    assert.equal(redact, true)
    const last = read(size - 1, 1), full = read(0, 262144), first = read(0, 1)
    for (const view of [first, full, last]) {
      assert.ok(view instanceof Uint8Array)
      assert.equal(view.byteOffset, 0)
      assert.equal(view.buffer.byteLength, view.byteLength)
    }
    assert.equal(new Set([last.buffer, full.buffer, first.buffer]).size, 3)
    for (const phase of [1, 2]) {
      for (const value of [0, 0, 100, 200, size, size]) assert.equal(progress(phase, value, size), undefined)
    }
    assert.equal(progress(3, 0, 0), undefined)
    return new Uint8Array(3)
  }, { post: x => values.push(x), now: () => 1 })
  assert.equal(out.byteLength, 3)
  assert.equal(calls, 1)
  assert.deepEqual(values.map(v => [v.phase,v.done]), [[1,0],[1,file.size],[2,0],[2,file.size],[3,0]])
})

test('intermediate reports are at least 100 ms apart and successful callbacks return undefined', () => {
  const seen = []
  let ms = 0
  adapter((n, _, report) => {
    for (const tick of [0, 10, 99, 100, 101, 199, 211]) {
      ms = tick
      assert.equal(report(1, tick, n), undefined)
    }
    report(1, n, n)
    report(2, 0, n)
    report(2, n, n)
    report(3, 0, 0)
    return new Uint8Array(1)
  }, { now: () => ms, post: x => seen.push(x.done) })
  assert.deepEqual(seen, [0, 100, 211, file.size, 0, file.size, 0])
})

test('out-of-extent and short reads stick even if the converter catches the callback failure', () => {
  for (const [offset, length] of [[-1, 1], [0, 0], [0, 262145], [1, 262144], [0, 1.1], [NaN, 1],
    [1.5, 4], [file.size, 1], [Infinity, 3], [0, Number.MAX_SAFE_INTEGER + 1]]) {
    rejects(() => adapter((_, read) => { try { read(offset, length) } catch {} throw 6 }), 2)
  }
  for (const value of [new ArrayBuffer(3), new SharedArrayBuffer(4), new ArrayBuffer(4, {maxByteLength: 8}), null]) {
    rejects(() => adapter((_, read) => read(0, 4), { reader: { readAsArrayBuffer: () => value } }), 2)
  }
  rejects(() => adapter((_, read) => read(0, 4), { reader: { readAsArrayBuffer() { throw new Error() } } }), 2)
})

test('bad progress, malformed end states and send errors cannot become success or a Rust error', () => {
  for (const events of [[], [[1,1]], [[1,0],[2,0]], [[1,0],[1,4],[1,3]], [[1,0],[1,1.5]], [[1,0,0]],
    [[1,0],[1,file.size+1]], [[2,0]], [[3,0,0]], [[1,0],[1,file.size],[2,0],[2,file.size],[3,0,1]]]) {
    rejects(() => adapter((size, _, progress) => {
      try { for (const [phase, done, total = size] of events) progress(phase, done, total) }
      catch { throw 6 }
      return new Uint8Array(1)
    }), 14)
  }
  rejects(() => adapter((size, _, progress) => { finish(progress, size); progress(3,0,0) }), 14)
  rejects(() => adapter((_, __, progress) => finish(progress), { post() { throw new Error() } }), 14)
})

test('the high-water mark is checked before conversion, on callbacks and before success without retaining a heap view', () => {
  const memory = new WebAssembly.Memory({ initial: 3839, maximum: 4096 })
  const accept = adapter((_, __, progress) => finish(progress), { memory })
  assert.equal(accept.length, 2)
  rejects(() => adapter((_, __, progress) => {
    const result = finish(progress)
    memory.grow(1)
    return result
  }, { memory }), 10)
  rejects(() => adapter(() => { throw 5 }, { memory }), 10)
  for (const at of ['read', 'progress']) {
    const memory = { buffer: { byteLength: 1 } }
    rejects(() => adapter((size, read, progress) => {
      memory.buffer = { byteLength: 240 * MiB }
      try { if (at === 'read') read(0, 1); else progress(1, 0, size) } catch { throw 2 }
    }, { memory }), 10)
  }
})

test('result bytes must own a whole fixed buffer within the 32 MiB cap and separate from linear memory', () => {
  const memory = new WebAssembly.Memory({ initial: 1 })
  const detached = new Uint8Array(4)
  structuredClone(detached.buffer, { transfer: [detached.buffer] })
  for (const result of [new Uint8Array(memory.buffer), new Uint8Array(4).subarray(1),
    new Uint8Array(4).subarray(0, 3), new Uint8Array(new SharedArrayBuffer(2)), new Uint8Array(0),
    new Uint8Array(new ArrayBuffer(1, {maxByteLength: 5})), detached, new ArrayBuffer(2), Promise.resolve()]) {
    rejects(() => adapter((_, __, progress) => { finish(progress); return result }, { memory }), 'invalid')
  }
  assert.equal(validLength(32 * MiB), true)
  assert.equal(validLength(32 * MiB + 1), false)
  assert.equal(exactBuffer(new SharedArrayBuffer(2), 2), false)
  rejects(() => adapter((_, __, progress) => { finish(progress); return new Uint8Array(32 * MiB + 1) }), 12)
})

test('only exact Rust integers map to closed, translatable notices with appropriate CLI guidance', () => {
  for (let code = 1; code <= 15; code++) {
    rejects(() => adapter(() => { throw code }), code)
    const status = failure(code)
    setLanguage('en')
    assert.doesNotMatch(status.text(), /[가-힣]/)
    setLanguage('ko')
    assert.match(status.text(), /[가-힣]/)
    assert.equal(status.cli, [1,10,11,12,14].includes(code))
  }
  for (const value of ['1', 'invalid', 0, 16, 1.1, NaN, Infinity, 1n, new Error('ignored'), { code: 6 }]) {
    rejects(() => adapter(() => { throw value }), 'trap')
  }
})

test('worker A refuses metadata, bad prefixes and unavailable APIs before loading the module', async () => {
  for (const scenario of ['filename', 'short', 'gzip', 'unreadable', 'no reader', 'module', 'raw']) {
    const replies = [], id = 3
    let loads = 0
    const host = { postMessage: value => replies.push(value) }
    if (scenario !== 'no reader') host.FileReaderSync = class {
      readAsArrayBuffer() {
        return Uint8Array.from(scenario === 'gzip' ? [31,139] : scenario === 'unreadable' ? [] : [1,2]).buffer
      }
    }
    decodeWorker(host, async () => {
      loads++
      if (scenario === 'module') throw new Error('ignored')
      return { memory: new WebAssembly.Memory({ initial: 1 }), convert(n, _, report) { return finish(report, n) } }
    })
    const blob = scenario === 'filename' ? new File(['ab'], 'input') : new Blob([scenario === 'short' ? 'a' : 'ab'])
    host.onmessage({ data: { type: 'start', id, blob } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(loads, +['module', 'raw'].includes(scenario))
    if (scenario === 'raw') {
      assert.deepEqual(replies.map(v => v.type), ['loaded',...Array(5).fill('progress'),'prepared'])
      const { port1, port2 } = new MessageChannel()
      const transfer = new Promise(resolve => { port2.onmessage = ({data}) => resolve(data) })
      host.onmessage({ data: { type: 'send', id, port: port1 } })
      assert.deepEqual(await transfer, { type: 'json', id, bytes: new Uint8Array([123,125]).buffer })
      port2.close()
    } else assert.deepEqual(replies, [{ id, type: 'fail',
      code: { filename:'worker', short:3, gzip:'gzip', unreadable:2, 'no reader':'unsupported', module:'module' }[scenario] }])
  }
})
