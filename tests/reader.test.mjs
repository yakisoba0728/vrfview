import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayReader } from '../dist/reader.js'

function setup(factory) {
  const workers = [], progress = [], ready = [], errors = []
  const spawn = () => {
    const worker = { terminated: 0, terminate() { this.terminated++ }, postMessage() {} }
    workers.push(worker)
    return worker
  }
  const reader = new ReplayReader({
    progress: n => progress.push(n), ready: data => ready.push(data), fail: error => errors.push(error.key),
  }, factory ?? spawn)
  return { reader, workers, progress, ready, errors }
}

test('new reads abort URL downloads and discard callbacks from terminated or superseded workers', () => {
  const { reader, workers, progress, ready, errors } = setup()
  const download = reader.begin()
  reader.read(['first'])
  assert.ok(download.aborted)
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
