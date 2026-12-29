import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { tradeRows } from '../dist/coaching/trades.js'
import { UtilityLayers } from '../dist/controls.js'
import { ReplayReader } from '../dist/reader.js'
import { recordingLine, recordingStatus } from '../dist/details.js'
import { resumeTime } from '../dist/file-controls.js'
import { browserGlobal } from '../tests/browser-globals.mjs'
import { synthetic } from '../tests/fixtures/review.mjs'
import { Replay } from '../dist/playback.js'
import { Bookmarks, Transport } from '../dist/transport.js'
import { shortcutKey } from '../dist/controls.js'
import { setLanguage } from '../dist/i18n.js'
import { failure, progress } from '../dist/wasm-drop/messages.js'
import { CoachingEngine, inspectCell } from '../dist/coaching/index.js'
import { framePath, sameScope } from '../dist/coaching/filter.js'
import { applyPreset } from '../dist/controls.js'

test('coaching pages construct nodes for imported values, including names and labels', () => {
  for (const name of ['panel', 'view']) {
    const source = readFileSync(new URL('../src/coaching/' + name + '.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|document\.write)\b/)
  }
})

import { CoachingPanel } from '../dist/coaching/panel.js'

test('grid hit testing is side-effect-free, revalidates ownership and ignores empty fringe bins', () => {
  const grid = { x: 0, y: 0, width: 2, height: 1, counts: [2, 0], firstTime: [100, 0] }
  const seeks = []
  const panel = Object.assign(Object.create(CoachingPanel.prototype), {
    ui: { current: () => true }, board: { layers: { heat: true }, reviewGrid: grid }, snapshot: { grid },
    runtime: { api: { inspectCell } }, request: 1, applied: true, transport: { jump: time => seeks.push(time) }, cellText() {},
  })
  assert.equal(panel.inspect([200, 1]), undefined)
  const cell = panel.inspect([1, 1])
  assert.deepEqual(seeks, [])
  assert.ok(cell.valid())
  panel.request++
  cell.activate()
  assert.deepEqual(seeks, [])
  assert.ok(!cell.valid())
  const current = panel.inspect([1, 1])
  panel.board.layers.heat = false
  current.activate()
  assert.deepEqual(seeks, [])
  panel.board.layers.heat = true
  current.activate()
  assert.deepEqual(seeks, [100])
})

test('Watch is idempotent and leaves heat choices untouched through Analyze', () => {
  const board = { layers: { heat: true }, heat: { mode: 'deaths', who: 2, all: true } }
  assert.equal(applyPreset(board, 'watch'), true)
  const original = structuredClone(board)
  applyPreset(board, 'analyze')
  assert.deepEqual([board.trail, board.layers.cells, board.layers.heat], [3, true, true])
  applyPreset(board, 'watch')
  assert.deepEqual(board, original)
})

test('draft equivalence normalizes scope while keeping mode, current rounds and empty players distinct', () => {
  const range = { rounds: [1, 2, 3], side: 'defend', team: 'Red', playerIds: [2] }
  const same = { rounds: [3, 2, 1, 1], side: 'defense', team: 'red', playerIds: [2, 2] }
  assert.ok(sameScope(range, 'first', same, 'first'))
  for (const difference of [{ rounds: [4, 5, 6] }, { playerIds: [] }, { rounds: 'current' }, { side: 'attack' }]) {
    assert.ok(!sameScope(range, 'first', { ...same, ...difference }, 'first'))
  }
  assert.ok(!sameScope(range, 'first', same, 'deaths'))
  assert.ok(sameScope({}, 'first', { rounds: 'all', team: 'all', side: 'all', playerIds: 'all' }, 'first'))
})

test('pass labels, indeterminate assembly and recovery allowlist use only localized fixed messages', () => {
  for (const lang of ['en', 'ko']) {
    setLanguage(lang)
    const first = progress(1, 1, 1), second = progress(2, 1, 1), assembly = progress(3, 0, 0)
    assert.equal(first.percent, 100)
    assert.equal(second.percent, 100)
    assert.notEqual(first.text(), second.text())
    assert.equal(assembly.percent, undefined)
    assert.doesNotMatch(assembly.text(), /%/)
    for (const code of [1, 10, 11, 12, 14, 'module', 'unsupported', 'trap', 'worker']) assert.ok(failure(code).cli)
    for (const code of [2, 3, 4, 5, 6, 7, 8, 9, 13, 15, 'invalid', 'gzip']) assert.ok(!failure(code).cli)
  }
  setLanguage('en')
})

test('speed stepping and selector share the playback clock and clamp at both ends', ctx => {
  const nodes = { speeds: {}, 'next-kill': {}, 'skip-buy': {} }
  browserGlobal(ctx, 'document', { value: { getElementById: id => nodes[id] } })
  const transport = Object.assign(Object.create(Transport.prototype), {
    running: true, time: 100, last: 1, speed: 1, board: { replay: new Replay(synthetic()) }, ui: { blocked: () => false },
  })
  for (const [i, speed] of [2, 4, 8, 8, 4, 2, 1, .5, .25, .25].entries()) {
    const before = transport.time
    transport.speedStep(i < 4 ? 1 : -1)
    assert.equal(nodes.speeds.value, String(speed))
    assert.equal(transport.tick(1 + (i + 1) * 20).t, before + 20 * speed)
  }
  transport.ui.blocked = () => true
  transport.speedStep(1)
  assert.equal(nodes.speeds.value, '0.25')
})

test('only noncomposing Hangul falls back to a physical letter key', () => {
  for (const [key, code, isComposing, expected] of [
    ['ㅏ', 'KeyK', false, 'k'], ['한', 'KeyK', false, 'k'], ['ㅏ', 'KeyK', true, ''],
    ['v', 'KeyK', false, 'v'], ['ф', 'KeyK', false, 'ф'], ['ㅏ', 'Digit1', false, 'ㅏ'],
  ]) assert.equal(shortcutKey({ key, code, isComposing }), expected)
})

test('the path handoff rechecks the installation, playhead, revealed prefix, layer switches and point budget', () => {
  const board = { layers: { wall: true }, evidence: { paths: true } }
  const item = { round: 0, reveal: 5, trace: { count: t => t } }, frame = { index: 0, t: 2048 }
  assert.equal(framePath(board, frame, item), item.trace)
  assert.equal(framePath(board, { ...frame, t: 2049 }, item), undefined)
  assert.equal(framePath(board, { ...frame, t: 4 }, item), undefined)
  assert.equal(framePath(board, { ...frame, index: 1 }, item), undefined)
  for (const key of ['paths', 'wall']) {
    const layer = key === 'wall' ? board.layers : board.evidence
    layer[key] = false
    assert.equal(framePath(board, frame, item), undefined)
    layer[key] = true
  }
  const panel = Object.assign(Object.create(CoachingPanel.prototype), { board, generation: 2,
    transport: { frame: () => frame }, ui: { current: () => true } })
  for (const [generation, time, running, valid] of [[1, 2048, false, false], [2, 2047, false, false],
    [2, 2048, true, false], [2, 2048, false, true]]) {
    panel.transport.running = running
    panel.path = { generation, time, item }
    assert.equal(panel.takePath(), valid ? item.trace : undefined)
    assert.equal(panel.takePath(), undefined, 'each offer can be consumed once')
  }
})

test('coverage distinguishes missing capability, a measured zero, gaps and observations', () => {
  const layers = { smoke: 'present', patch: 'empty', kill: 'partial', wall: 'unavailable' }
  assert.equal(recordingStatus(layers, ['movement']), 'unavailable')
  assert.equal(recordingStatus(layers, ['wall'], 0), 'unavailable')
  assert.equal(recordingStatus(layers, ['kill'], 0), 'partial')
  assert.equal(recordingStatus(layers, ['smoke', 'ground']), 'partial')
  assert.equal(recordingStatus(layers, ['smoke', 'patch'], 0), 'empty')
  assert.equal(recordingStatus(layers, ['smoke', 'patch'], 1), 'present')
  assert.equal(recordingStatus(layers, ['smoke', 'patch'], 1, true), 'partial')
  const data = synthetic()
  setLanguage('en')
  assert.match(recordingLine(data), /Recorded evidence · Observed/)
  data.reviewWarnings = [{ family: 'gunRequests', reason: 'invalid' }]
  assert.match(recordingLine(data), /Recorded evidence · Partial/)
  assert.doesNotMatch(recordingLine(data, undefined, undefined, true), /Observed|evidence/)
})

test('manual resume requires a valid offset within that ordinal round, including the final endpoint only', () => {
  const rounds = [{ number: 1, start: 40, end: 100 }, { number: 2, start: 100, end: 150 }]
  for (const offset of [-1, 60, 61, 0.25, NaN, Infinity]) assert.equal(resumeTime(rounds, { round: 1, offset }), undefined)
  assert.equal(resumeTime(rounds, { round: 1, offset: 59 }), 99)
  assert.equal(resumeTime(rounds, { round: 2, offset: 50 }), 150)
  assert.equal(resumeTime(rounds, { round: 3, offset: 0 }), undefined)
})

test('bundle validation has no fake row progress and stale completion cannot reopen a cancelled preview', async () => {
  const stages = [], errors = [], installed = [], workers = []
  const reader = new ReplayReader({
    loading: step => stages.push(step), progress: rows => stages.push(rows), ready: data => installed.push(data),
    fail: (notice, retry) => errors.push([notice.key, retry]),
  }, () => {
    const worker = { postMessage() {}, terminate() { worker.closed = true } }
    workers.push(worker)
    return worker
  })
  const retry = () => {}, file = new File(['{}'], 'generated.json.gz'), show = () => assert.fail('stale preview')
  reader.read([file], { show, retry })
  workers[0].onmessage({ data: { progress: null } })
  assert.deepEqual(stages, ['reading', 'checking'])
  reader.cancel()
  reader.read([file], { show, retry })
  workers[1].onmessage({ data: { error: { key: 'jsonError', values: [] } } })
  assert.deepEqual(errors, [['jsonError', retry]])
  reader.read([file])
  workers[2].onmessage({ data: { bundle: 1 } })
  workers[0].onmessage({ data: { bundle: 2 } })
  workers[1].onmessage({ data: { progress: 99 } })
  assert.deepEqual(installed, [1])
  assert.deepEqual(stages, ['reading', 'checking', 'reading', 'reading'])
  assert.ok(workers.every(worker => worker.closed))
})

test('utility, marker and plant navigation have stable identities, bounded rounds and no wrap', () => {
  const data = synthetic()
  data.rounds.push({ number: 2, start: 5000, end: 8000 }, { number: 3, start: 8000, end: 10000 })
  const cast = { kind: 'ultimate', t: 120, p: 1 }
  const events = data.events = [
    { kind: 'ability', t: 110, p: 1, slot: 5, targeting: 'cursor' },
    cast, { kind: 'patch', t: 120 }, { ...cast }, { kind: 'kill', t: 120, p: 1, target: 3 },
    { kind: 'ability', t: 150, p: 2, slot: 5, targeting: 'single' },
    { kind: 'plant', t: 250 }, { kind: 'plant', t: 260 }, { kind: 'plant', t: 6000, estimate: true },
    { kind: 'plant', t: 8100 },
  ]
  const replay = new Replay(data)
  const check = (type, step, from, to) =>
    assert.equal(replay.adjacent(type, step, events[from].t, events[from]), events[to])
  assert.equal(replay.adjacent('utility', 1, 100), cast)
  assert.equal(replay.ordinal(0, events[3]), 3)
  check('utility', 1, 1, 3)
  check('utility', -1, 4, 3)
  check('utility', -1, 3, 1)
  check('utility', 1, 3, 5)
  check('utility', 1, 5, -1)
  check('utility', -1, 1, -1)
  check('marker', 1, 1, 3)
  check('marker', 1, 3, 4)
  check('marker', -1, 4, 3)
  check('marker', 1, 7, -1)
  check('plant', 1, 6, 7)
  check('plant', 1, 7, 9)
  check('plant', 1, 9, -1)
})

test('utility restoration is exact for every mixed pair and leaves manual non-area edits intact', () => {
  for (const ground of [true, false]) for (const cells of [true, false]) {
    const layers = { ground, cells, smoke: true, wall: false, trap: false, heat: true, ability: false }
    const before = { ...layers }
    const board = { layers, replay: { data: { provenance: { layers: {} } } }, preset: 'watch' }
    let updates = 0
    const utility = new UtilityLayers(board, () => updates++, () => assert.fail('available'))
    utility.toggle('g')
    assert.ok(utility.canRestore)
    assert.deepEqual([layers.ground, layers.cells], [!(ground || cells), !(ground || cells)])
    utility.toggle('g')
    assert.deepEqual(layers, before)
    assert.equal(board.preset, 'watch')
    assert.equal(updates, 2)
    assert.ok(!utility.canRestore)
    for (const key of ['s', 'w', 'g', 't']) utility.toggle(key)
    utility.edit('labels', true)
    utility.restore()
    assert.deepEqual(layers, { ...before, labels: true })
    assert.equal(board.preset, 'custom')
    const n = updates
    utility.restore()
    assert.equal(updates, n)
  }
})

test('unavailable area gates permit measured paths and recorded patches independently', () => {
  const provenance = { layers: { smoke: 'unavailable', wall: 'unavailable', ground: 'unavailable', cells: 'unavailable', patch: 'present' } }
  const data = { provenance, review: { wallPaths: [{}] } }
  let warnings = 0
  const board = { layers: { smoke: true, wall: true, ground: true, cells: false }, replay: { data } }
  const utility = new UtilityLayers(board, () => {}, () => warnings++)
  utility.toggle('s')
  assert.equal(warnings, 1)
  assert.ok(!utility.canRestore && board.layers.smoke)
  utility.toggle('w')
  utility.toggle('g')
  assert.ok(!board.layers.wall && board.layers.ground && board.layers.cells)
  utility.restore()
  assert.ok(board.layers.wall && board.layers.ground && !board.layers.cells)
})

test('superseding a bundle during optional UI loading discards the pending installation', async () => {
  const installed = [], workers = []
  const gate = Promise.withResolvers()
  const reader = new ReplayReader({
    loading() {}, progress() {}, fail: () => assert.fail('stale failure'),
    prepareReview: () => gate.promise, ready: data => installed.push(data),
  }, () => {
    const worker = { postMessage() {}, terminate() {} }
    workers.push(worker)
    return worker
  })
  reader.read([])
  const pending = workers[0].onmessage({ data: { bundle: synthetic() } })
  reader.read([])
  workers[1].onmessage({ data: { bundle: 2 } })
  gate.resolve()
  await pending
  assert.deepEqual(installed, [2])
})

test('bookmarks sort by round, millisecond and event identity, hide the future and cap the session', () => {
  const marks = new Bookmarks()
  const tied = [undefined, 0, 1].map(ordinal => ({ round: 1, offset: 250, ordinal }))
  const later = { round: 2, offset: 1 }
  for (const mark of [later, ...[...tied].reverse()]) assert.equal(marks.toggle(mark), 'bookmarkAdded')
  assert.deepEqual(marks.entries, [...tied, later])
  assert.equal(marks.visible(tied[0], true), 3)
  assert.equal(marks.visible({ round: 1, offset: 249 }, true), 0)
  assert.equal(marks.visible(tied[0], false), 4)
  assert.equal(marks.toggle({ ...tied[1] }), 'bookmarkRemoved')
  for (let i = 0; i < 61; i++) assert.equal(marks.toggle({ round: 0, offset: i }), 'bookmarkAdded')
  assert.equal(marks.toggle(tied[1]), 'bookmarkFull')
  assert.equal(marks.entries.length, 64)
  assert.equal(marks.toggle(later), 'bookmarkRemoved')
  assert.equal(marks.toggle(tied[1]), 'bookmarkAdded')
  assert.equal(new Bookmarks().entries.length, 0)
})

test('trade views keep eligible no-replies, incomplete windows and orphaned reports distinct by kill identity', () => {
  const data = synthetic()
  delete data.review
  data.rounds[0].post = 11000
  data.rounds[0].end = 12000
  data.provenance.layers.kill = 'present'
  const kill = (t, p, target) => ({ t, kind: 'kill', p, target })
  const get = (delay, reported) => {
    data.events = [kill(1000, 1, 3), kill(1000 + delay, 4, 1)]
    if (reported) {
      data.rounds[0].tactics = {}
      data.events[1].tradeMs = reported
    }
    const replay = new Replay(data)
    return new CoachingEngine(replay).compute().trades
  }
  const exact = get(5000)
  assert.equal(exact.losses[0].lossIndex, 0)
  assert.equal(exact.losses[0].replyIndex, 1)
  assert.equal(exact.losses[0].source, 'derived')
  assert.equal(exact.losses[0].delayMs, 5000)
  assert.equal(tradeRows(exact, 'incomplete').count, 0)
  assert.deepEqual(tradeRows(exact, 'untraded').losses.map(l => l.lossIndex), [1])
  const late = get(5001)
  assert.deepEqual(tradeRows(late, 'untraded').losses.map(l => l.lossIndex), [0])
  assert.deepEqual(tradeRows(late, 'incomplete').losses.map(l => l.lossIndex), [1])
  assert.equal(tradeRows(late, 'all', 2).count, 0)
  assert.equal(get(5000, 5000).losses[0].source, 'reported')
  const unknown = get(5000, 4000)
  assert.equal(tradeRows(unknown, 'incomplete').reports.length, 1)
  assert.equal(tradeRows(unknown, 'untraded').reports.length, 0)
  assert.equal(unknown.replies, 0)
})

test('buy context shows recorded zero separately from missing prices and only compares complete pairs', () => {
  const data = synthetic()
  delete data.review
  const weapons = [{ displayName: 'Classic', category: 'EEquippableCategory::Sidearm', shopData: { cost: 0 } }]
  data.rounds[0].loadouts = data.players.map(({ id: p }) => ({ p, primary: null, sidearm: 'Classic', armorType: null }))
  const buy = () => new CoachingEngine(new Replay(data)).compute({}, { weapons }).economy[0]
  const zero = buy()
  assert.equal(zero.Red.equipment.total, 0)
  assert.equal(zero.Blue.equipment.basis, 'inventory')
  assert.equal(zero.Red.gap, 0)
  data.rounds[0].loadouts[0].sidearm = 'Ghost'
  const missing = buy()
  assert.equal(missing.Red.equipment, undefined)
  assert.equal(missing.Blue.equipment.total, 0)
  assert.equal(missing.Red.gap, undefined)
  assert.equal(missing.Blue.gap, undefined)
})
