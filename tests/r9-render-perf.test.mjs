import test from 'node:test'
import assert from 'node:assert/strict'
import { workload } from '../scripts/coaching-workload.mjs'
import { LazyCoaching } from '../dist/coaching/lazy.js'
import { CoachingEngine } from '../dist/coaching/index.js'
import { HeatScratch } from '../dist/coaching/heat.js'
import { boundsOf } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'
import { drawingEligibility, limits, simplifiedCopy } from '../dist/drawing-limits.js'
import { palette, Sketch } from '../dist/drawing.js'
import { encodeView, parseView } from '../dist/coaching/view-code.js'

function finish(job) {
  let result
  while (!result) result = job.step(0.75)
  return result
}

test('Watch stays cold, Review borrows counts, Heat requests the latest matching pixels', () => {
  const replay = new Replay(workload(false)), board = { replay, layers: { heat: false } }
  const panel = { hidden: true }, lazy = new LazyCoaching(board, panel, CoachingEngine)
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

const rounds = [{ number: 1, start: 0, end: 1000 }]
const pen = n => ({ tool: 'pen', points: Array.from({ length: n }, (_, i) => [25 * i, 0]), color: palette[2] })
const arrow = { tool: 'arrow', color: palette[0], points: [[0, 0], [425, 0]] }

test('preflight and the wire encoder agree at every drawing boundary', () => {
  for (const [strokes, rule] of [
    [Array(6).fill(arrow)], [Array(7).fill(arrow), 'inkStrokeLimit'],
    [[pen(32)]], [[pen(33)], 'inkPenLimit'],
    [[pen(32), pen(32)]], [[pen(32), pen(31), arrow], 'inkTotalLimit'],
    [[{ ...arrow, points: [[-2, 1], [12, 12]] }], 'inkCollapsed'],
    [[{ ...arrow, points: [[0, 0], [819200, 0]] }], 'inkInvalid'],
  ]) {
    const base = encodeView(rounds, 257, {}, 'off')
    const status = drawingEligibility(strokes, base.length)
    assert.equal(status.rule, rule)
    const create = () => encodeView(rounds, 257, {}, 'off', strokes)
    if (rule) assert.throws(create)
    else {
      assert.equal(create(), base + status.wire)
      assert.equal(status.length, create().length)
      assert.deepEqual(parseView(create(), rounds).strokes, strokes)
    }
  }
  const suffix = drawingEligibility([arrow]).wire.length
  assert.equal(drawingEligibility([arrow], limits.characters - suffix).rule, undefined)
  assert.equal(drawingEligibility([arrow], limits.characters + 1 - suffix).rule, 'inkCodeLimit')
  assert.throws(() => parseView('#review=1&' + '0'.repeat(limits.characters), rounds))
})

test('simplification keeps quantized turns and endpoints and never edits or re-shares received ink', () => {
  const sketch = new Sketch()
  sketch.tool = 'pen'
  const route = Array.from({ length: 81 }, (_, i) => [i * 5, 0])
  route.push([400, 250], [400, 300], [400, 250], [0, 250], [0, 0])
  const original = structuredClone(route)
  sketch.begin(0, route[0])
  for (const p of route.slice(1)) sketch.move(p)
  sketch.finish()
  sketch.showShared(0, [arrow])
  sketch.begin(0, [25, 25])
  sketch.move([75, 75])
  assert.equal(sketch.eligibility(0, 0).rule, 'inkPenLimit')
  assert.throws(() => sketch.snapshot(0))
  const result = sketch.snapshot(0, true)
  assert.deepEqual(result[0].points, [[0,0],[400,0],[400,300],[400,250],[0,250],[0,0]])
  assert.deepEqual(route, original)
  assert.equal(sketch.eligibility(0, 0).total, original.length)
  assert.equal(sketch.count(0), 1)
  const code = encodeView(rounds, 1, { playerIds: [105] }, 'off', result)
  assert.deepEqual(parseView(code, rounds).strokes, result)
  assert.doesNotMatch(code, /105|label|bundle|player|name/)
  assert.deepEqual(simplifiedCopy([arrow]), [arrow])
  const zigzag = { ...pen(70), points: Array.from({ length: 70 }, (_, i) => [50 * i, 100 * (i % 2)]) }
  assert.equal(drawingEligibility(simplifiedCopy([zigzag])).rule, 'inkPenLimit')
  assert.equal(simplifiedCopy([zigzag])[0].points.length, 70)
  assert.equal(sketch.hasShared, true)
})
