import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setLanguage } from '../dist/i18n.js'
import { failure, progress } from '../dist/wasm-drop/messages.js'
import { sameScope } from '../dist/coaching/filter.js'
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
    request: 1, applied: true, transport: { jump: time => seeks.push(time) }, cellText() {},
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
