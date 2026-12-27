import assert from 'node:assert/strict'
import test from 'node:test'
import { demo, DEMO_ROUND } from '../dist/demo.js'
import { Replay, preciseTime } from '../dist/playback.js'
import { Timeline, timelineTarget, markerX, frameClock } from '../dist/timeline.js'
import { advanceTime, roundEntry } from '../dist/time.js'

test('preview resolves an exact key event in CSS pixels and ordinary scrubbing stays continuous', () => {
  const round = { start: 21000, end: 131432 }
  const marks = [{ t: 31001, kind: 'plant' }, { t: 61345, kind: 'kill' }, { t: 81950, kind: 'ultimate' }]
  for (const width of [223, 390, 461.5, 820, 1200]) {
    for (const e of marks) {
      const x = markerX(e.t, round, width)
      for (const dx of [-8, -4, 0, 4, 8]) {
        const hit = timelineTarget(x + dx, width, round, marks)
        assert.equal(hit.event, e)
        assert.equal(hit.time, e.t)
      }
      assert.equal(timelineTarget(x + 4, width, round, marks, false).event, undefined)
      assert.notEqual(timelineTarget(x + 4, width, round, marks, false).time, e.t)
    }
    assert.equal(timelineTarget(0, width, round, marks).time, round.start)
    assert.equal(timelineTarget(width, width, round, marks).time, round.end)
  }
  assert.equal(preciseTime(61230.99), '1:01.230')
})

test('a narrow track previews a late plant and the last seekable millisecond of each round', () => {
  const rounds = [{ start: 0, end: 100000 }, { start: 100000, end: 150000 }]
  const plant = { kind: 'plant', t: 99100 }
  const timeline = Object.create(Timeline.prototype)
  timeline.board = { replay: { data: { rounds } } }
  timeline.timeline = { getBoundingClientRect: () => ({ left: 40, width: 180 }) }
  timeline.markers = [[plant], []]
  assert.equal(timeline.target(219, 0).event, plant)
  assert.equal(timeline.target(230, 0, false).time, 99999)
  timeline.markers[0] = []
  assert.equal(timeline.target(220, 0).time, 99999)
  assert.equal(timeline.target(220, 1).time, 150000)
})

test('zero-duration live phases cannot advance an initial, skipped or looped round', () => {
  for (const start of [500, 700]) {
    const a = { start: 100, live: 500, end: 500 }, b = { start, live: 1000, end: 1000 }
    assert.equal(roundEntry(a), 100)
    assert.equal(roundEntry({ ...a, live: 499 }), 499)
    assert.equal(advanceTime([a, b], 499, 1, false, true), start)
    assert.equal(advanceTime([a, b], 499, 1, true, true), 100)
  }
})

test('input uses the requested round before paint and strictly preceding integer timestamps', () => {
  const rounds = [{ start: 0, end: 100 }, { start: 100, end: 300 }]
  const earlier = { t: 99, kind: 'kill' }, now = { t: 100, kind: 'plant' }, next = { t: 260, kind: 'kill' }
  const timeline = Object.create(Timeline.prototype)
  timeline.board = { replay: { data: { rounds } } }
  timeline.index = 0
  timeline.markers = [[earlier], [now, next]]
  assert.equal(timeline.adjacent(100, -1), undefined)
  assert.equal(timeline.adjacent(100.25, -1), now)
  assert.equal(timeline.adjacent(100, 1), next)
  assert.equal(timelineTarget(5, 202, rounds[1], [earlier, next]).event, undefined)
  assert.equal(timelineTarget(197, 202, rounds[0], [now], true, 99).event, undefined)
})

test('overlapping markers are deterministic and the first known opposing hit is a navigation target', () => {
  const first = { t: 1000, kind: 'plant' }, second = { t: 1000, kind: 'kill' }
  const round = { start: 0, live: 400, end: 2000 }
  assert.equal(timelineTarget(250, 500, round, [first, second]).event, first)
  const data = demo()
  const damage = (t, target, amount) => ({ t, kind: 'damage', p: 1, target, amount })
  const hit = damage(900, 6, 1)
  const replay = new Replay({ ...data, rounds: [round], events: [
    damage(50, 6, 4), damage(500, 1, 1), damage(600, 2, 4), damage(700, 6, 0),
    { ...damage(800, 6, 4), estimate: true }, hit, damage(1600, 7, 3),
  ] })
  assert.equal(replay.firstHits[0], hit)
  assert.equal(new Replay({ ...data, events: [] }).firstHits[0], undefined)
})

test('Spike countdown is consistent to tenths, avoids false zero and distinguishes elapsed time', () => {
  for (const [clock, text, remaining] of [[41150, '0:41.2', '41.2'], [1, '0:00.1', '0.1'], [0, '0:00.0', '0.0']]) {
    const sample = frameClock({ clock, phase: 'POST-PLANT', spike: { status: 'defusing', seconds: 45 } })
    assert.equal(sample.text, text)
    assert.equal(sample.remaining, remaining)
    assert.equal(sample.hint, 'spikeCountdown')
  }
  assert.deepEqual(frameClock({ clock: 3296, phase: 'POST-PLANT', spike: { status: 'planted' } }),
    { text: '+0:03', hint: 'afterPlant' })
  const drill = new Replay(demo('Bind'))
  const round = drill.data.rounds[DEMO_ROUND]
  assert.equal(frameClock(drill.frame(round.start + 53850)).text, '0:41.2')
  assert.equal(frameClock(drill.frame(round.live - 1)).text, '0:01')
})

test('observed environmental Spike damage never replaces the first player hit', () => {
  const data = demo()
  const time = data.rounds[0].live
  const hit = { t: time + 2, kind: 'damage', p: 1, target: 6, amount: 15, weapon: 'Classic' }
  const events = [{ ...hit, t: time, weapon: 'Spike' }, { ...hit, t: time + 1, weapon: '스파이크' }, hit]
  assert.equal(new Replay({ ...data, events }).firstHits[0], hit)
})

test('a post-round plant is still seekable without replacing the segment end countdown', () => {
  const data = demo()
  const round = data.rounds[0]
  const plant = { t: round.post + 1000, kind: 'plant', seconds: 45 }
  const replay = new Replay({ ...data, events: [plant] })
  const frame = replay.frame(plant.t + 801)
  assert.equal(replay.plants[0], plant)
  assert.equal(frame.phase, 'POST-ROUND')
  assert.deepEqual(frameClock(frame), { text: '0:05', hint: 'roundEndCountdown' })
})

test('first hit falls back to an attributed live enemy kill only when recorded damage is absent', () => {
  const data = demo(), t = data.rounds[0].live + 400, victim = { t, kind: 'kill', p: 1, target: 6 }
  const match = events => new Replay({ ...data, events })
  assert.equal(match([victim]).firstAction(0), victim)
  assert.equal(match([{ ...victim, target: 2 }]).firstAction(0), undefined)
  assert.equal(match([{ ...victim, estimate: true }]).firstAction(0), undefined)
  assert.equal(match([{ ...victim, t: data.rounds[0].post + 10 }]).firstAction(0), undefined)
})
