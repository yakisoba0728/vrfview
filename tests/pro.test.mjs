import assert from 'node:assert/strict'
import test from 'node:test'
import { validate } from '../dist/model.js'
import { Replay } from '../dist/playback.js'
import { coverAt, Overlay, pulse, rayDistance, soundsAt } from '../dist/pro-overlay.js'
import { ScoreIndex } from '../dist/pro-stats.js'
import { offsetMs, replayMs, videoTarget } from '../dist/pro-vod.js'
import { anonymous } from './direct-fixture.mjs'

function replay(events, states = []) {
  const data = anonymous()
  data.players = [1, 2, 3].map(id => ({ id, label: String(id), agent: null, team: id === 2 ? 'Blue' : 'Red' }))
  data.tracks = data.players.map(({ id }) => ({ p: id, samples: [0, 10 * id, 0, 0, 0, 0, 1000, 50, 0, 0, 90, 0] }))
  data.rounds = [{ number: 1, start: 0, end: 5000, attack: 'Red' },
    { number: 2, start: 5000, end: 9000, attack: 'Blue' }]
  data.provenance.layers.kill = data.provenance.layers.damage = 'present'
  return new Replay(validate({ ...data, events, states }))
}

test('vision chooses closest forward intersection, including inside, tangent and reversed endpoints', () => {
  const cover = { circles: [{ x: 10, y: 0, r: 4 }], lines: [] }
  assert.equal(rayDistance(0, 0, 1, 0, cover), 6)
  assert.equal(rayDistance(0, 4, 1, 0, cover), 10)
  assert.equal(rayDistance(10, 0, 0, -1, cover), 0)
  assert.equal(rayDistance(0, 0, -1, 0, cover, 20), 20)
  assert.equal(rayDistance(0, 5, 1, 0, cover, 20), 20)
  cover.lines.push([[4, 2], [4, -2]], [[2, 1], [2, 2]], [[-1, 2], [-1, -2]])
  assert.equal(rayDistance(0, 0, 1, 0, cover), 4)
  assert.equal(rayDistance(0, 2, 1, 0, cover), 2)
  cover.lines.push([[1, 0], [2, 0]])
  assert.equal(rayDistance(0, 0, 1, 0, cover), 1)
})

test('moving smoke, timed polylines and independent barrier segments respect inclusive starts and exclusive ends', () => {
  const rows = [
    { kind: 'smoke', t: 10, end: 35, radius: 2, at: [6, 0, 0], motion: [20, 8, 0, 0] },
    { kind: 'wall', t: 0, end: 40, points: [[5, -2], [5, 2]], times: [0, 15] },
    { kind: 'wall', t: 0, segments: [{ t: 15, end: 25, points: [[3, -1], [3, 1]] }] },
  ]
  const distance = t => rayDistance(0, 0, 1, 0, coverAt(rows, t, {}), 9)
  assert.deepEqual([9, 10, 15, 24, 25, 35, 40].map(distance), [9, 4, 3, 3, 5, 5, 9])
  assert.equal(coverAt(rows, 20, {}).circles[0].x, 8)
})

test('65 rays span 103 degrees and filter by current side, selection and death', () => {
  const r = replay([{ kind: 'kill', p: 1, target: 2, t: 500 }])
  const layer = new Overlay(), points = []
  const ctx = { createRadialGradient: () => ({ addColorStop() {} }), lineTo: (...q) => points.push(q),
    save() {}, restore() {}, beginPath() {}, moveTo() {}, closePath() {}, stroke() {}, fill() {} }
  const board = { replay: r, camera: { scale: 1 }, ctx, layers: { players: true }, follow: 1 }
  const draw = t => { points.length = 0; layer.draw(board, r.frame(t), [1, 0, 0, 1, 0, 0]); return points.length }
  assert.equal(draw(0), 0)
  layer.sight = true
  assert.equal(draw(0), 195)
  layer.scope = 'selected'
  assert.equal(draw(0), 65)
  assert.deepEqual(points[32], [2510, 0])
  assert.ok(Math.abs(Math.atan2(points[64][1], points[64][0] - 10) * 180 / Math.PI - 51.5) < 1e-8)
  layer.scope = 'defend'
  assert.equal(draw(500), 0)
  layer.scope = 'attack'
  assert.equal(draw(500), 130)
})

test('cumulative score rewinds, preserves credited kills after revival, filters friendly damage and deduplicates assists', () => {
  const r = replay([
    { kind: 'damage', t: 100, p: 1, target: 2, amount: 55, taken: 40, hitRegion: 'normal' },
    { kind: 'damage', t: 110, p: 1, target: 3, amount: 20, head: true },
    { kind: 'damage', t: 130, p: 1, target: 2, amount: 100, hitRegion: 'head' },
    { kind: 'kill', t: 130, p: 1, target: 2, head: true, assists: [{ p: 3 }, { p: 3 }] },
    { kind: 'kill', t: 140, p: 1, target: 2, head: true },
    { kind: 'revive', t: 200, p: 2 },
    { kind: 'plant', t: 250, p: 1 },
    { kind: 'defuse', t: 290, p: 2 },
    { kind: 'damage', t: 5100, p: 1, target: 2, amount: 60, head: false },
    { kind: 'kill', t: 5100, p: 1, target: 2, head: false },
  ], [{ t: 150, p: 3, assists: 4 }])
  const index = new ScoreIndex(r)
  const at = (t, id = 1) => { const f = r.frame(t); return index.at(f, f.players[id - 1]) }
  assert.equal(at(99).valorant, undefined)
  assert.equal(at(129).adr, 40)
  assert.equal(at(129).cs2, undefined)
  assert.equal(at(130).valorant, 50)
  assert.equal(at(130).cs2, 100)
  assert.equal(at(140, 3).assists, 1)
  assert.equal(at(150, 3).assists, 4)
  assert.equal(at(200, 2).deaths, 1)
  assert.equal(at(250).plants, 1)
  assert.equal(at(289, 2).defuses, 0)
  assert.equal(at(290, 2).defuses, 1)
  assert.equal(at(5100).first, 2)
  assert.equal(at(5100).adr, 100)
  assert.equal(at(5100).valorant, 33.3)
  assert.equal(at(5100).cs2, 50)
  assert.equal(at(129).kills, 0)
  assert.equal(at(129).plants, 0)
})

test('unknown hit regions never become body hits and estimated damage is excluded', () => {
  const r = replay([{ kind: 'damage', t: 50, p: 1, target: 2, amount: 30 },
    { kind: 'damage', t: 60, p: 1, target: 2, head: true, amount: 80, estimate: true }])
  const f = r.frame(100), s = new ScoreIndex(r).at(f, f.players[0])
  assert.equal(s.valorant, undefined)
  assert.equal(s.adr, 30)
})

test('VOD anchor maps both ways and nudges clamp outside the recording without losing the offset', () => {
  const offset = offsetMs(12.25, 100000)
  assert.equal(offset, -87750)
  assert.equal(replayMs(12.25, offset), 100000)
  assert.deepEqual(videoTarget(100000, offset + 100, 20), { seconds: 12.35, outside: false })
  assert.deepEqual(videoTarget(0, offset, 20), { seconds: 0, outside: true })
  assert.deepEqual(videoTarget(100000, offset, 12), { seconds: 12, outside: true })
  assert.deepEqual(videoTarget(100000, offset, 12.25), { seconds: 12.25, outside: true })
  assert.equal(offsetMs(3, 25), 2975)
})

test('sound fronts expand, fade, expire and hold still under reduced motion', () => {
  assert.equal(pulse(-1, 100), undefined)
  assert.ok(pulse(1, 100).radius < pulse(899, 100).radius)
  assert.ok(pulse(1, 100).alpha > pulse(899, 100).alpha)
  assert.equal(pulse(450, 100, true).radius, 100)
  assert.equal(pulse(900, 100), undefined)
})

test('sound locations use the event clock, stop at round boundaries and beep only while planted', () => {
  const r = replay([{ kind: 'shot', t: 0, p: 1 }, { kind: 'footsteps', t: 200, p: 2 },
    { kind: 'ability', t: 300, at: [1, 2, 3] }, { kind: 'plant', t: 1500, at: [4, 5, 6] },
    { kind: 'defuse', t: 3000, p: 2 }, { kind: 'shot', t: 4900, at: [4, 5, 6] }])
  const sounds = t => soundsAt(r.frame(t), r)
  assert.equal(sounds(199).length, 1)
  assert.equal(sounds(300).length, 3)
  assert.equal(sounds(300).at(-1).x, 10)
  assert.equal(sounds(900).length, 2)
  assert.equal(sounds(2499).length, 0)
  assert.equal(sounds(2500)[0].x, 4)
  assert.equal(sounds(3000).length, 1)
  assert.equal(sounds(4200).length, 0)
  assert.equal(sounds(5000).length, 0)
})

test('sound impacts follow measured flight endpoints and ignore targeting clicks and predictions', () => {
  const flight = { kind: 'ability', t: 100, p: 1, projectile: true, end: 1200, at: [5, 0, 0], motion: [1190, 50, 0, 0] }
  const r = replay([flight, { ...flight, estimate: true }, { kind: 'ability', t: 100, p: 1, slot: 5, at: [7, 1, 0], targeting: 'single' }])
  const at = t => soundsAt(r.frame(t), r).map(s => s.x)
  assert.deepEqual(at(100), [5])
  assert.deepEqual(at(1199), [])
  assert.deepEqual(at(1200), [50])
  assert.deepEqual(at(2100), [])
  assert.deepEqual(at(1200), [50])
})

test('only one plant and a uniquely completed defuse are counted per round', () => {
  const r = replay([{ kind: 'plant', p: 1, t: 100 }, { kind: 'plant', p: 1, t: 150 },
    { kind: 'defusing', t: 200, end: 500, p: 2, outcome: 'completed' }, { kind: 'defuse', t: 500 }])
  const index = new ScoreIndex(r), f = r.frame(500)
  assert.equal(index.at(f, f.players[0]).plants, 1)
  assert.equal(index.at(f, f.players[1]).defuses, 1)
  assert.equal(index.at(r.frame(499), f.players[1]).defuses, 0)
})

test('a linked headshot damage packet can confirm a kill only when it arrives', () => {
  const r = replay([{ kind: 'kill', t: 100, p: 1, target: 2 },
    { kind: 'damage', t: 120, p: 1, target: 2, amount: 100, lethal: true, hitRegion: 'head' }])
  const index = new ScoreIndex(r)
  const at = t => { const f = r.frame(t); return index.at(f, f.players[0]) }
  assert.equal(at(120).cs2, 100)
  assert.equal(at(119).cs2, 0)
  assert.equal(at(119).valorant, undefined)
})
