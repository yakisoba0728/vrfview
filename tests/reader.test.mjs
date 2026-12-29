import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayReader } from '../dist/reader.js'

function setup(factory) {
  const workers = [], progress = [], ready = [], errors = [], loading = []
  const spawn = () => {
    const worker = { terminated: 0, terminate() { this.terminated++ }, postMessage(files) { this.files = files } }
    workers.push(worker)
    return worker
  }
  const reader = new ReplayReader({
    loading: key => loading.push(key), progress: n => progress.push(n), ready: data => ready.push(data), fail: error => errors.push(error.key),
  }, factory ?? spawn)
  return { reader, workers, progress, ready, errors, loading }
}

test('new reads discard callbacks from terminated or superseded workers', () => {
  const { reader, workers, progress, ready, errors } = setup()
  reader.read(['first'])
  const obsolete = workers[0].onmessage
  reader.read(['second'])
  obsolete({ data: { bundle: 'wrong match' } })
  assert.equal(workers[0].terminated, 1)
  workers[1].onmessage({ data: { progress: 3000 } })
  assert.deepEqual(progress, [3000])
  workers[1].onmessage({ data: { bundle: 'matching result' } })
  assert.deepEqual(ready, ['matching result'])
  assert.equal(workers[1].terminated, 1)
  assert.deepEqual(errors, [])
})

test('startup, postMessage, uncloneable data and worker exceptions restore a usable viewer', () => {
  for (const factory of [() => { throw Error('failed startup') },
    () => ({ terminate() {}, postMessage() { throw Error('failed post') } })]) {
    const { reader, errors } = setup(factory)
    reader.read([])
    assert.deepEqual(errors, ['workerError'])
  }
  const { reader, workers, errors } = setup()
  for (const action of ['onmessageerror', 'onerror']) {
    reader.read([])
    const worker = workers.at(-1)
    worker[action]({ preventDefault() {} })
    assert.equal(worker.terminated, 1)
  }
  reader.read([])
  workers.at(-1).onmessage({ data: { error: { key: 'bundleError' } } })
  assert.deepEqual(errors, ['workerError', 'workerError', 'bundleError'])
  reader.read([])
  reader.cancel()
  assert.equal(workers.at(-1).terminated, 1)
})

test('superseding an initial fetch discards a late response body and a late network error', async t => {
  const { reader, workers, errors } = setup()
  const downloads = []
  t.mock.method(globalThis, 'fetch', (url, { signal, redirect, referrerPolicy }) => {
    assert.equal(url.pathname, '/viewer/sample.vrfview.json')
    assert.equal(redirect, 'error')
    assert.equal(referrerPolicy, 'no-referrer')
    const { promise, resolve, reject } = Promise.withResolvers()
    downloads.push({ signal, resolve, reject })
    return promise
  })
  const start = () => reader.open('sample.vrfview.json', 'http://localhost/viewer/')
  const lateError = start()
  const lateBody = start()
  downloads[0].reject(new DOMException('cancelled', 'AbortError'))
  downloads[1].resolve(new Response('obsolete'))
  await Promise.resolve()
  const local = new File(['new'], 'local.vrfview.json')
  reader.read([local])
  await Promise.all([lateBody, lateError])
  assert.ok(downloads.every(d => d.signal.aborted))
  assert.deepEqual(errors, [])
  assert.equal(workers.length, 1)
  assert.deepEqual(workers[0].files, [local])
})

test('only successful same-origin downloads reach the worker and a failed request can be retried', async t => {
  const { reader, workers, errors, loading } = setup()
  const base = 'http://localhost/viewer/'
  const responses = [new Response(null, { status: 404 }), new Response('packed bytes')]
  const request = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  await reader.open('https://example.invalid/file', base)
  assert.equal(request.mock.callCount(), 0)
  await reader.open('missing', base)
  assert.deepEqual(errors, ['urlError', 'serverError'])
  assert.equal(workers.length, 0)
  await reader.open('match.gz', base)
  assert.deepEqual(loading, ['opening', 'opening', 'reading'])
  assert.equal(workers.length, 1)
  assert.equal(await workers[0].files[0].text(), 'packed bytes')
})
