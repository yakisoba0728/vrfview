import assert from 'node:assert/strict'
import test from 'node:test'
import { browserGlobal } from './browser-globals.mjs'
import { EventLog } from '../dist/event-log.js'
import { BoardInput } from '../dist/board-input.js'
import { Inspector } from '../dist/controls.js'
import { demo, DEMO_ROUND } from '../dist/demo.js'
import { Replay } from '../dist/playback.js'
import { markerX, timelineTarget } from '../dist/timeline.js'
import { Transport } from '../dist/transport.js'
import { setLanguage, t as tr } from '../dist/i18n.js'

const replay = new Replay(demo('Bind')), round = replay.data.rounds[DEMO_ROUND]
const first = replay.kills[DEMO_ROUND][0]

function setup(t, match = replay) {
  const nodes = new Map()
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      id, dataset: {}, attributes: {}, classList: { toggle() {} }, hidden: true,
      setAttribute(key, value) { this.attributes[key] = value },
      closest(selector) { return selector === '.panel' && this.parentPanel },
      focus() { document.activeElement = this },
      blur() { document.activeElement = null },
      setPointerCapture() {},
    })
    return nodes.get(id)
  }
  const panels = ['events', 'layers', 'map', 'heat', 'review'].map(key => get(key + '-panel'))
  const toggles = panels.map(node => {
    const key = node.id.split('-')[0], button = get(key + '-button')
    button.dataset.panel = key
    return button
  })
  browserGlobal(t, 'document', { value: { getElementById: get, querySelectorAll: selector => selector === '.panel' ? panels : toggles } })
  browserGlobal(t, 'window', { value: { setTimeout: () => 0 } })
  const board = { replay: match }, summary = { stage: 0, refresh: 0, cancel: 0 }
  const inspector = new Inspector(() => { summary.refresh++ })
  const timeline = {
    hide() {},
    target: (x, i, snap) => timelineTarget(x, 390, board.replay.data.rounds[i], [first], snap),
    preview(x, i, snap) {
      const result = this.target(x, i, snap)
      summary.preview = result.time
      return result
    },
  }
  const log = { filter: (_, i) => { summary.index = i }, resume: i => { summary.index = i } }
  const transport = new Transport(board, { timeline, log }, {
    showStage() { summary.stage++ }, refresh() { summary.refresh++ },
    cancel() { summary.cancel++ }, blocked: () => !!summary.blocked,
  }, round.start)
  return { transport, get, board, inspector, summary }
}

test('stationary hover updates after paint and expires without affecting the touch menu', t => {
  const { get } = setup(t)
  const pointer = Object.create(BoardInput.prototype)
  const hint = pointer.hint = get('board-tip')
  pointer.choices = get('player-choices')
  pointer.mouse = [20, 32]
  pointer.maps = {}
  pointer.board = { camera: { world: q => q, width: 300, height: 200 }, sketch: { tool: 'pan' }, tooltip: () => 'Plant' }
  Object.assign(hint, { hidden: false, textContent: 'Trap', style: {}, offsetWidth: 20, offsetHeight: 10 })
  pointer.refreshHover()
  assert.equal(hint.textContent, 'Plant')
  pointer.board.tooltip = () => ''
  pointer.choices.hidden = false
  pointer.refreshHover()
  assert.ok(hint.hidden && !pointer.choices.hidden)
})

test('keyboard panels protect the board and return focus to the correct trigger', t => {
  const { get, inspector } = setup(t)
  for (const key of ['events', 'layers', 'map', 'heat', 'review']) {
    const opener = get(key + '-button')
    get('workspace').scrollTop = 122
    inspector.show(key, opener)
    if (key === 'events') assert.equal(get('workspace').scrollTop, 0)
    assert.ok(inspector.open && !get('inspector').hidden && !get(key + '-panel').hidden)
    assert.equal(opener.attributes['aria-expanded'], 'true')
    assert.equal(document.activeElement, get('close'))
    inspector.close()
    assert.ok(!inspector.open && get('inspector').hidden)
    assert.equal(opener.attributes['aria-expanded'], 'false')
    assert.equal(document.activeElement, opener)
  }
})

test('review returns focus to the visible outer trigger when its opener is inside More or Heat', t => {
  const { get, inspector } = setup(t)
  for (const key of ['map', 'heat']) {
    const root = get(key + '-button'), nested = get('review-button')
    nested.parentPanel = get(key + '-panel')
    inspector.show(key, root)
    inspector.show('review', nested)
    assert.ok(nested.parentPanel.hidden)
    inspector.close()
    assert.equal(document.activeElement, root)
  }
})

test('all four action buttons jump exactly and pre-roll stops once at the selected kill', t => {
  const { transport, get, board, summary } = setup(t)
  const current = () => transport.frame().t
  for (const [id, time] of [['live', round.live], ['first-hit', replay.firstHits[DEMO_ROUND].t],
    ['plant', replay.plants[DEMO_ROUND].t], ['next-kill', first.t]]) {
    transport.round(DEMO_ROUND)
    transport.play(true)
    get(id).onclick()
    assert.equal(current(), time)
    assert.equal(summary.index, DEMO_ROUND)
    assert.equal(transport.running, false)
  }
  assert.equal(board.spotlight, first)
  get('speeds').value = '8'
  get('speeds').onchange()
  get('lead-in').onclick()
  assert.equal(current(), first.t - 3000)
  assert.ok(transport.running)
  transport.tick(5)
  transport.tick(379)
  assert.equal(current(), first.t - 8)
  transport.tick(450)
  assert.equal(current(), first.t)
  assert.equal(transport.running, false)
  assert.equal(board.selectedEvent, first)
  assert.equal(board.spotlight, first)
  transport.jump(round.start + 12)
  get('lead-in').onclick()
  assert.equal(current(), round.start)
  transport.tick(100)
  transport.tick(225)
  assert.equal(current(), round.start + 12)
  summary.blocked = true
  transport.play(true)
  get('plant').onclick()
  assert.ok(!transport.running && current() === round.start + 12)
})

test('calibration protects transport jumps and skipping across a round restores the board', t => {
  const { transport, get, summary } = setup(t)
  transport.jump(round.end - 80)
  const stage = summary.stage
  summary.blocked = true
  get('back').onclick()
  assert.equal(transport.frame().t, round.end - 80)
  transport.step(1)
  assert.equal(transport.frame().t, round.end - 80)
  assert.equal(summary.stage, stage)
  summary.blocked = false
  get('forward').onclick()
  assert.equal(transport.frame().index, DEMO_ROUND + 1)
  assert.equal(summary.stage, stage + 1)
  get('back').onclick()
  assert.equal(transport.frame().index, DEMO_ROUND)
  assert.equal(summary.stage, stage + 2)
})

test('a click seeks the previewed ms, a drag scrubs freely and lost capture restores playing time once', t => {
  const { transport, get, board, summary } = setup(t)
  const x = markerX(first.t, round, 390), slider = get('seek')
  const mouse = clientX => ({ clientX, pointerId: 1, button: 0, pointerType: 'mouse', preventDefault() {} })
  for (const offset of [-8, 0, 8]) {
    const event = mouse(x + offset)
    slider.onpointermove(event)
    slider.onpointerdown(event)
    slider.onpointerup(event)
    assert.equal(summary.preview, first.t)
    assert.equal(transport.frame().t, summary.preview)
    assert.equal(board.selectedEvent, first)
    assert.ok(!transport.running)
  }
  transport.play(true)
  slider.onpointerdown(mouse(x - 30))
  slider.onpointermove(mouse(x + 6))
  assert.equal(transport.frame().t, summary.preview)
  assert.notEqual(transport.frame().t, first.t)
  assert.ok(!transport.running)
  slider.onpointercancel()
  const calls = summary.cancel
  slider.onlostpointercapture()
  assert.equal(summary.cancel, calls)
  assert.equal(transport.frame().t, first.t)
  assert.ok(transport.running)
  slider.onpointerdown(mouse(x - 24))
  slider.onpointermove(mouse(x + 1))
  slider.onpointerup(mouse(x + 1))
  assert.ok(transport.running)
  assert.equal(transport.frame().t, timelineTarget(x + 1, 390, round, [], false).time)
})

test('focused range commands cannot leak into another round or consume native edit modifiers', t => {
  const { transport, get } = setup(t)
  const keys = (key, options = {}) => {
    let handled = false
    get('seek').onkeydown({ key, ...options, preventDefault() { handled = true } })
    return handled
  }
  assert.ok(keys('ArrowRight'))
  assert.ok(keys('ArrowLeft', { shiftKey: true }))
  assert.equal(transport.frame().t, round.start + 900)
  assert.ok(!keys('ArrowRight', { ctrlKey: true }))
  assert.ok(!keys('ArrowRight', { isComposing: true }))
  assert.ok(keys('PageUp'))
  assert.equal(transport.frame().t, round.start + 5900)
  assert.ok(keys('End') && keys('ArrowRight'))
  assert.equal(transport.frame().t, round.end - 1)
  assert.ok(keys('Home') && keys('PageDown'))
  assert.equal(transport.frame().t, round.start)
})

test('the event log reveals a full active row, yields to manual scrolling and resumes on Now', t => {
  const { get } = setup(t)
  const log = get('log'), rowHeight = 44, viewport = 154
  log.scrollTop = 0
  log.clientHeight = viewport
  log.getBoundingClientRect = () => ({ top: 0, height: viewport, bottom: viewport })
  log.replaceChildren = () => {}
  log.contains = () => false
  get('event-player').value = '0'
  get('events-panel').hidden = get('inspector').hidden = false
  const name = () => ''
  const view = new EventLog({ replay, info: { players: new Map(), detail: name, icon: name, describe: name, badges: name } })
  let rows
  log.querySelectorAll = () => {
    rows = Array.from(log.innerHTML.matchAll(/data-time="(\d+)"/g), ([, time], i) => {
      const node = get('row' + i)
      node.attributes = {}
      node.offsetHeight = rowHeight
      node.time = Number(time)
      node.getBoundingClientRect = () => {
        const top = rowHeight * i - log.scrollTop
        return { top, height: rowHeight, bottom: top + rowHeight }
      }
      return node
    })
    return rows
  }
  const update = (ms, change = false) => view.update(replay.frame(round.start + ms), change)
  const visible = () => {
    const row = rows.find(r => r.attributes['aria-current'] === 'true')
    const { top, bottom } = row.getBoundingClientRect()
    return top >= 0 && bottom <= viewport
  }
  update(53850, true)
  assert.ok(visible() && log.scrollTop > 0)
  log.onscroll()
  assert.equal(get('current-event').attributes['aria-pressed'], 'true')
  log.scrollTop = 0
  log.onscroll()
  update(85600)
  assert.ok(!visible() && log.scrollTop === 0)
  assert.equal(get('current-event').attributes['aria-pressed'], 'false')
  view.resume(DEMO_ROUND)
  update(85600)
  assert.ok(visible())
  view.filter('kill', DEMO_ROUND - 1)
  update(85600)
  assert.equal(get('browsing').hidden, false)
  view.resume(DEMO_ROUND)
  update(85600)
  assert.ok(get('browsing').hidden && visible())
  view.filter('kill', DEMO_ROUND)
  update(500)
  assert.equal(log.scrollTop, 0)
  assert.ok(rows.every(r => r.attributes['aria-current'] !== 'true'))
})

for (const rounds of [replay.data.rounds, [{ ...round, number: 1 }]]) {
  test('dragging to the endpoint pauses until explicit play for ' + rounds.length + ' rounds', t => {
    const { transport, get, board } = setup(t, new Replay({ ...replay.data, rounds }))
    const pointer = clientX => ({ clientX, button: 0, pointerId: 1, preventDefault() {} })
    const slider = get('seek')
    const last = rounds.at(-1)
    for (const running of [true, false]) {
      transport.jump(last.start + 1)
      transport.play(running)
      let builds = 0
      const frame = board.replay.frame.bind(board.replay)
      board.replay.frame = t => { builds++; return frame(t) }
      slider.onpointerdown(pointer(100))
      slider.onpointermove(pointer(389))
      slider.onpointerup(pointer(390))
      slider.onlostpointercapture()
      assert.equal(builds, 0)
      assert.equal(transport.frame().t, last.end)
      assert.equal(transport.running, false)
      transport.play(true)
      assert.equal(transport.frame().t, rounds[0].start)
      assert.equal(transport.running, true)
    }
  })
}

test('speed changes retain focus and a visible transition follows the active language', t => {
  const { transport, get } = setup(t)
  const speeds = get('speeds')
  speeds.focus()
  for (const speed of ['2', '1']) {
    speeds.value = speed
    speeds.onchange()
    assert.equal(document.activeElement, speeds)
    assert.equal(transport.frame().t, round.start)
  }
  let timeout
  window.setTimeout = fn => { timeout = fn; return 0 }
  transport.jump(round.end - 1)
  transport.play(true)
  transport.tick(1)
  transport.tick(2)
  const banner = get('round-banner')
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    transport.localize()
    assert.equal(banner.hidden, false)
    assert.equal(banner.textContent, tr('roundBegin', transport.frame().round.number))
  }
  timeout()
  transport.localize()
  assert.equal(banner.hidden, true)
})
