import test from 'node:test'
import assert from 'node:assert/strict'
import { workload } from '../scripts/coaching-workload.mjs'
import { LazyCoaching } from '../dist/coaching/lazy.js'
import { CoachingEngine } from '../dist/coaching/index.js'
import { HeatScratch } from '../dist/coaching/heat.js'
import { boundsOf } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'

function finish(job) {
  let result
  while (!result) result = job.step(0.75)
  return result
}

test('Watch stays cold, Review borrows counts, Heat requests the latest matching pixels', () => {
  const replay = new Replay(workload(false)), board = { replay, layers: { heat: false } }
  const panel = { hidden: true }, lazy = new LazyCoaching(board, panel)
  const eager = new CoachingEngine(replay)
  for (let i = 0; i < 100; i++) {
    assert.equal(lazy.needsQuery(), false)
    assert.equal(lazy.request(), false)
  }
  assert.equal(lazy.engine, undefined)
  panel.hidden = false
  assert.equal(lazy.needsQuery(), true)
  const options = { generation: 2, bounds: boundsOf(replay), playhead: 83500, mode: 'positions' }
  const filter = { rounds: 'current' }
  assert.equal(lazy.request(), true)
  const first = finish(lazy.start(filter, options))
  assert.equal(first.grid.raster, undefined)
  assert.deepEqual(first.grid, eager.compute(filter, options).grid)
  assert.deepEqual(first.rounds, [2])
  panel.hidden = true
  assert.equal(lazy.needsQuery(), false)
  board.layers.heat = true
  assert.equal(lazy.needsQuery(), true)
  for (const mode of ['positions','coverage','firstloss']) {
    const query = { ...options, mode }
    assert.ok(lazy.request())
    const actual = finish(lazy.start(filter, query))
    const expected = eager.compute(filter, { ...query, raster: true })
    assert.deepEqual(actual.exportObject, expected.exportObject)
    assert.deepEqual(actual.grid, expected.grid)
    assert.equal(actual.grid.counts.buffer, first.grid.counts.buffer)
    assert.equal(lazy.needsQuery(), false)
  }
  const stale = lazy.start({}, { ...options, playhead: 180000 })
  stale.step(0)
  board.layers.heat = false
  assert.equal(lazy.needsQuery(stale), true)
  stale.cancel()
  assert.equal(lazy.request(), false)
  assert.throws(() => stale.step(), { name: 'AbortError' })
  panel.hidden = false
  assert.ok(lazy.request())
  const rewind = { ...options, hideWinners: true, playhead: 0 }
  assert.deepEqual(finish(lazy.start({}, rewind)).grid, eager.compute({}, rewind).grid)
  const disposed = lazy.start({}, options)
  lazy.clear()
  assert.throws(() => disposed.step(), { name: 'AbortError' })
  assert.equal(lazy.engine, undefined)
})

test('heat scratch allocates a single float field only on first raster demand', () => {
  const scratch = new HeatScratch(), initial = scratch.bytes
  scratch.grid('positions', { width: 3, height: 3, x: 0, y: 0 })
  assert.equal(scratch.bytes, initial)
  const field = scratch.field
  assert.equal(scratch.bytes - initial, 480 ** 2 * Float32Array.BYTES_PER_ELEMENT)
  assert.equal(scratch.field, field)
})
