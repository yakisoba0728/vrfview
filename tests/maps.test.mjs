import test from 'node:test'
import assert from 'node:assert/strict'
import { savedMap, restoreMap } from '../dist/local-map.js'
import { neutral } from '../dist/geometry.js'
import { Sketch } from '../dist/drawing.js'

test('local map metadata must be usable before allocating a new image', () => {
  const item = { blob: new Blob(['test']), opacity: 0.7, transform: [1, 0, 0, 1, 0, 0] }
  assert.deepEqual(savedMap(item), { ...item, orientation: neutral() })
  const rotated = { ...neutral(), rotation: 270, flipX: true }
  assert.deepEqual(savedMap({ ...item, orientation: rotated, image: 'old' }), { ...item, orientation: rotated })
  for (const extra of [{ opacity: -1 }, { opacity: Infinity }, { opacity: 1.1 }, { blob: 'not a blob' },
    { orientation: 'bad' }, { orientation: { ...neutral(), rotation: 2 } }, { orientation: { ...neutral(), flipY: 1 } },
    { transform: [1, 0, 0, 0, 0, 0] }, { transform: [1e-50, 0, 0, 1e-50, 0, 0] }]) {
    assert.throws(() => savedMap({ ...item, ...extra }))
  }
})

test('a blocked or malformed local map store rejects without leaking the connection', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  t.after(() => before ? Object.defineProperty(globalThis, 'indexedDB', before) : delete globalThis.indexedDB)
  let blocked = false, closed = 0
  const open = () => {
    const request = { result: { transaction() { throw new Error('No object store') }, close() { closed++ } } }
    queueMicrotask(() => {
      if (blocked) request.onblocked()
      request.onsuccess()
    })
    return request
  }
  Object.defineProperty(globalThis, 'indexedDB', { value: { open }, configurable: true })
  await assert.rejects(restoreMap('Test'), /store/)
  blocked = true
  await assert.rejects(restoreMap('Test'), /blocked/)
  assert.equal(closed, 2)
})

test('drawing drafts and history are isolated, including cancelled drags and zero-length shapes', () => {
  const sketch = new Sketch()
  for (const tool of ['arrow', 'circle', 'ruler', 'pen']) {
    sketch.tool = tool
    sketch.begin(1, [0, 0])
    sketch.move([0, 0])
    sketch.finish()
    assert.equal(sketch.count(1), 0)
    for (const index of [1, 2]) {
      sketch.begin(index, [10, 10])
      sketch.move([80, 55])
      sketch.finish()
      assert.equal(sketch.count(index), 1)
    }
    sketch.begin(1, [20, 20])
    sketch.move([40, 80])
    sketch.cancel()
    sketch.finish()
    assert.equal(sketch.count(1), 1)
    sketch.undo(1)
    assert.equal(sketch.count(1), 0)
    assert.equal(sketch.count(2), 1)
    sketch.clear(2)
    assert.equal(sketch.count(2), 0)
  }
})

test('late calibration reads and old parse errors cannot overwrite the current selection', async () => {
  const { MapControls } = await import('../dist/map-controls.js')
  const maps = Object.create(MapControls.prototype)
  const messages = []
  Object.assign(maps, { generation: 0, layer: {}, sync() {}, callbacks: { message: key => messages.push(key) } })
  const old = Promise.withResolvers(), bad = Promise.withResolvers()
  const waits = [maps.import({ text: () => old.promise }), maps.import({ text: () => bad.promise })]
  const affine = [0, -0.0001, 0.0001, 0, 0.5, 0.5]
  await maps.import({ text: async () => JSON.stringify({ affine }) })
  old.resolve('{"affine":[1,0,0,1,1,1]}')
  bad.resolve('bad')
  await Promise.all(waits)
  assert.deepEqual(messages, ['aligned'])
  assert.deepEqual(maps.layer.transform, affine)
  assert.deepEqual(maps.layer.orientation, neutral())
})
