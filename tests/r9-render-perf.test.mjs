import test from 'node:test'
import assert from 'node:assert/strict'
import { workload } from '../scripts/coaching-workload.mjs'
import { LazyCoaching } from '../dist/coaching/lazy.js'
import { CoachingEngine } from '../dist/coaching/index.js'
import { HeatScratch, bin, cellCenter, inspectCell } from '../dist/coaching/heat.js'
import { apply, boundsOf, Camera, crosses } from '../dist/geometry.js'
import { drawEffects, effect, latestTargets } from '../dist/effects.js'
import { Labels } from '../dist/labels.js'
import { combat, drawSpike } from '../dist/markers.js'
import { Passes, color, setPalette, sideCue } from '../dist/paint.js'
import { tickPixels } from '../dist/timeline.js'
import { heatGradient, ramp } from '../dist/heat.js'
import { nextUtility, visibleCells } from '../dist/board-inspect.js'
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
  const retraced = { ...pen(4), points: [[0,0],[100,0],[25,0],[200,0]] }
  assert.deepEqual(simplifiedCopy([retraced]), [retraced])
  const crossing = simplifiedCopy([{ ...pen(2), points: [[-11, -1], [24, -2]] }])
  assert.deepEqual(crossing, [pen(2)])
  assert.deepEqual(parseView(encodeView(rounds, 1, {}, 'off', crossing), rounds).strokes, crossing)
  assert.equal(drawingEligibility(simplifiedCopy([{ ...pen(0), points: [] }])).rule, 'inkCollapsed')
  const zigzag = { ...pen(70), points: Array.from({ length: 70 }, (_, i) => [50 * i, 100 * (i % 2)]) }
  assert.equal(drawingEligibility(simplifiedCopy([zigzag])).rule, 'inkPenLimit')
  assert.equal(simplifiedCopy([zigzag])[0].points.length, 70)
  assert.equal(sketch.hasShared, true)
})

const identity = [1, 0, 0, 1, 0, 0]
const frame = { t: 1000, players: [], index: 0, round: { attack: 'Red' } }
function scene() {
  const log = []
  const gradient = type => (...args) => { log.push([type, ...args]); return { addColorStop() {} } }
  const ctx = new Proxy({ globalAlpha: 1, createLinearGradient: gradient('ray'), createRadialGradient: gradient('area'),
    measureText: value => ({ width: value.length * 8 }) }, {
    get: (ctx, key) => ctx[key] ?? ((...args) => { log.push([key, ...args]) }),
  })
  return { ctx, log, hotspots: [], replay: { events: [[]] }, art: { skill() {} }, reduceMotion: true,
    labels: new Labels(640, 480), camera: { width: 640, height: 480, scale: 1, matrix: identity },
    layers: { targeting: true, shots: true, smoke: true, trap: true, ground: true, cells: true } }
}

test('caster and slot lookup stays linear with tied multi-target confirmations and later single targets', () => {
  const board = scene()
  let reads = 0
  const events = []
  function add(t, p, slot, mode) {
    const at = [40 + events.length, 55, 0]
    events.push({ t, p, slot, at, get targeting() { reads++; return mode }, kind: 'ability' })
  }
  for (let p = 1; p <= 80; p++) {
    add(700, p, 3, 'single')
    add(730, p, 3, 'multi')
    add(730, p, 4, 'single')
    add(800, p, 3, 'single')
    add(800, p, 3, 'multi')
    add(800, p, 3, 'multi')
    add(810, p, 3, 'single')
  }
  assert.equal(latestTargets(events).size, 80)
  reads = 0
  drawEffects(board, { ...frame, effects: events }, identity, new Passes())
  assert.ok(reads <= 5 * events.length)
  assert.deepEqual(board.hotspots.map(h => h.event), events.filter((_, i) => [2,4,5,6].includes(i % 7)))
})

test('offscreen gradients are culled without clipping visible crossing strokes or moving their color stops', () => {
  const board = scene()
  assert.ok(!crosses(board.camera, [-100, 40], 40, -100, 2))
  assert.ok(crosses(board.camera, [-20, -1], 820, -1, 2))
  combat(board, { t: 980, kind: 'shot', at: [-500, 51, 0], vector: [1, 0, 0],
    extraVectors: [[0,1,0],[-1,0,0],[.6,-.8,0]] }, frame, identity)
  effect(board, { t: 900, end: 2000, kind: 'smoke', radius: 120, at: [-250, 40, 0] }, frame, identity)
  assert.deepEqual(board.log.filter(([k]) => k === 'ray' || k === 'area'), [['ray', -500, 51, 1100, 51]])
  assert.deepEqual(board.log.find(([k]) => k === 'lineTo'), ['lineTo', 1100, 51])
})

test('disjoint cells batch, overlap flushes, and measured ground and traps use distinct silhouettes', () => {
  const paint = event => {
    const board = scene()
    effect(board, { t: 990, at: [300, 240, 0], ...event }, frame, identity)
    return key => board.log.filter(([k]) => k === key)
  }
  const cells = paint({ kind: 'cells', points: [[0,0], [240,0], [333,0], [565,0], [1800,0]] })
  assert.equal(cells('arc').length, 4)
  assert.equal(cells('fill').length, 2)
  assert.equal(cells('stroke').length, 2)
  const ground = paint({ kind: 'ground', radius: 55 })
  assert.equal(ground('clip').length, 1)
  assert.ok(ground('rect').length > 100)
  assert.ok(ground('setLineDash').every(([, dashes]) => !dashes.length))
  const huge = paint({ kind: 'ground', radius: 50000 })
  assert.ok(huge('rect').length > 3500 && huge('rect').length < 4300)
  const trap = paint({ kind: 'trap', radius: 55 })
  assert.equal(trap('moveTo').length, 4)
  assert.equal(trap('lineTo').length, 8)
  assert.equal(trap('clip').length, 0)
  const estimated = paint({ kind: 'ground', referenceRadius: 55 })
  assert.deepEqual(estimated('setLineDash')[0], ['setLineDash', [5, 3]])
  assert.equal(estimated('clip').length, 0)
})

test('selected labels and Spike use remaining HUD space first and never reserve a smoke diameter', () => {
  const run = () => {
    const board = scene(), passes = new Passes(), { labels } = board
    labels.block(320, 240, 480, 360)
    const label = labels.priority([320,240], 112, 26)
    assert.ok(label)
    drawSpike(board, { ...frame, phase: 'POST-PLANT', spike: { status: 'defusing', at: [320,240,0] } }, identity, passes)
    effect(board, { kind: 'smoke', t: 850, end: 1800, radius: 180, at: [270,26,0] }, frame, identity, null, passes)
    assert.equal(board.log.some(([method]) => method === 'fillText'), false)
    for (const draw of [...passes.connection, ...passes.badges, ...passes.captions]) draw()
    assert.ok(board.log.some(([method, value]) => method === 'fillText' && value === 'S'))
    for (const [i, a] of labels.used.entries()) {
      if (i > 0) assert.ok(a.w <= 112 && a.h <= 46)
      for (const b of labels.used.slice(i + 1)) assert.ok(
        Math.abs(a.x - b.x) * 2 >= a.w + b.w + 4 || Math.abs(a.y - b.y) * 2 >= a.h + b.h + 4)
    }
    return labels.used
  }
  assert.deepEqual(run(), run())
  assert.equal(new Labels(60, 20).priority([25,8], 84, 25), undefined)
})

test('fixed team shapes, palette tokens and raster legend remain consistent at fractional display scales', () => {
  const values = new Map(), style = { setProperty: (key, value) => values.set(key, value) }
  for (const alternate of [true, false]) {
    setPalette(alternate, style)
    for (const [side, signature] of [['attack','lineTo'],['defend','arc'],['unknown','rect']]) {
      const board = scene()
      sideCue(board.ctx, side, [90, 90], 4)
      assert.ok(board.log.some(([k]) => k === signature))
      assert.equal(values.get('--side-' + side), color(side))
    }
  }
  assert.equal(ramp.length, 6)
  assert.deepEqual(heatGradient.match(/rgb\([^)]+\)/g), ramp.map(rgb => 'rgb(' + rgb.join(' ') + ')'))
  for (const ratio of [1,1.5,2,3,1001/704]) {
    const [left, width] = tickPixels(341.77, ratio)
    assert.ok(Number.isInteger(left) && Math.abs(left - 341.77 * ratio) <= .5)
    assert.equal(width, Math.round(ratio))
  }
})

test('Inspect reads populated visible bins including time zero, with a spoiler boundary and no raster', () => {
  const grid = new HeatScratch().grid('coverage', { width: 5, height: 3, x: -190, y: 0 })
  const board = scene()
  grid.counts.fill(3)
  grid.counts[2] = 0
  grid.firstTime[3] = 101
  assert.deepEqual(visibleCells(grid, board.camera, 100), [1,6,7,8,11,12,13])
  for (const k of visibleCells(grid, board.camera)) {
    const at = cellCenter(grid, k)
    assert.equal(bin(grid, ...at), k)
    assert.deepEqual(inspectCell(grid, ...at), { count: 3, t: k === 3 ? 101 : 0 })
  }
})

test('short round actions skip non-utility, cursor and patch rows and step across ties without wrapping', () => {
  const rows = [{ t: 1, kind: 'kill' }, { t: 2, kind: 'ability', targeting: 'cursor' }, { t: 3, kind: 'patch' },
    { t: 5, kind: 'trap' }, { t: 5, kind: 'ability', targeting: 'multi' }, { t: 8, kind: 'ultimate' }]
  assert.equal(nextUtility(rows, 0), rows[3])
  assert.equal(nextUtility(rows, 5, rows[3]), rows[4])
  assert.equal(nextUtility(rows, 5, rows[4]), rows[5])
  assert.equal(nextUtility(rows, 8), undefined)
})

test('padded terrain adds only a translation for every orientation, fit and fractional backing ratio', () => {
  const camera = new Camera({ minX: -2900, minY: -970, maxX: 1800, maxY: 3100 })
  camera.width = 768.375
  camera.height = 535.125
  for (const fitted of [undefined, { minX: -1450, minY: 240, maxX: 4110, maxY: 5300 }]) {
    camera.fit(fitted)
    camera.zoom = 2.15
    for (const rotation of [0,90,180,270]) for (const flipX of [true,false]) for (const flipY of [true,false]) {
      camera.orientation = { rotation, flipX, flipY }
      const x = 192 * camera.width / 1153, y = 192 * camera.height / 803
      const view = camera.padded(x,y)
      assert.ok(Math.abs(view.scale - camera.scale) < 1e-12)
      for (const point of [[0,0],[234.25,402.74],[-3300.8,1140.5]]) {
        const [u,v] = apply(camera.matrix,...point), [a,b] = apply(view.matrix,...point)
        assert.ok(Math.abs(u + x - a) < 1e-9 && Math.abs(v + y - b) < 1e-9)
      }
    }
  }
})
