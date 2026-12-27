import assert from 'node:assert/strict'
import test from 'node:test'
import { demo, DEMO_ROUND, DEMO_TIME } from '../dist/demo.js'
import { Replay } from '../dist/playback.js'
import { Camera3D } from '../dist/view3d/camera.js'
import { transform, uePoint } from '../dist/view3d/coords3d.js'
import { pawnOrigin } from '../dist/view3d/ground.js'
import { TacticalScene } from '../dist/view3d/scene.js'
import { unitShapes, triangulate } from '../dist/view3d/surfaces.js'

const replay = new Replay(demo('Bind'))
const t = replay.data.rounds[DEMO_ROUND].start + DEMO_TIME
const frame = replay.frame(t)
const scene = new TacticalScene()
const options = { fallback: true, floor: 0, sightlines: false }
const draw = (change, overrides = {}) => scene.build(replay, { ...frame, players: [], effects: [], flashes: [],
  spike: undefined, ...change }, { ...options, ...overrides })
const close = (actual, expected) => {
  assert.equal(actual.length, expected.length)
  for (const [i, v] of actual.entries()) assert.ok(Math.abs(v - expected[i]) < 1e-5, actual + ' vs ' + expected)
}
const line = i => [...scene.lines.slice(i * 11, i * 11 + 6)]
const geometry = () => ({ objects: structuredClone(scene.objects), lines: scene.lines.slice(0, 11 * scene.lineCount),
  players: structuredClone(scene.players), spike: scene.spike })

test('shared frame replay is deterministic on rewind and scene geometry uses no wall clock', () => {
  const a = scene.build(replay, frame, options)
  assert.equal(a.players.length, frame.players.filter(p => p.pose && !p.death).length)
  assert.ok(a.spike)
  const before = geometry()
  scene.build(replay, replay.frame(t + 22600), options)
  assert.notDeepEqual(geometry(), before)
  scene.build(replay, replay.frame(t), options)
  assert.deepEqual(geometry(), before)
})

test('capsule extent, elevated drop line, exact aim direction, first-person exclusion and death position', () => {
  const pose = { x: 100, y: 200, z: 300, yaw: 90, pitch: 30 }
  const player = { id: 1, pose, team: 'Blue' }
  draw({ players: [player] }, { sightlines: true })
  assert.equal(scene.players[0].radius, 0.4)
  close(scene.players[0].a, [1, 3.4, -2])
  close(scene.players[0].b, [1, 4.4, -2])
  close(scene.badges[0].head, [1, 4.8, -2])
  close(line(48), [1, 0, -2, 1, 3, -2])
  close(line(scene.lineCount - 1), [1, 4.65, -2, 1, 9.65, -2 - Math.sqrt(75)])
  assert.equal(scene.objects.filter(o => o.shape === 'triangle').length, 4)
  draw({ players: [player] }, { pov: 1 })
  assert.equal(scene.badges.length + scene.objects.length, 0)
  draw({ players: [{ ...player, deadAt: 1, deathPosition: [0, 0, 10] }] })
  assert.equal(scene.players.length, 0)
  close(scene.badges[0].foot, [0, 0.1, 0])
  assert.ok(scene.lineCount > 2)
})

test('observed firing height distinguishes a capsule origin from feet without snapping tracks to geometry', () => {
  const source = delta => ({ data: { provenance: { source: 'vrfkit' }, events: Array(30).fill({ kind: 'shot', at: [0, 0, 100 + delta], p: 1 }) },
    pose: () => ({ z: 100 }) })
  assert.equal(pawnOrigin(source(165)), 0)
  assert.equal(pawnOrigin(source(76)), 100)
  assert.equal(pawnOrigin(source(58)), 100)
  assert.equal(pawnOrigin(replay), 0)
  const player = { id: 1, pose: { x: 0, y: 0, z: 300, yaw: 0, pitch: 0 } }
  draw({ players: [player] }, { originCm: 100, sightlines: true })
  close(scene.badges[0].foot, [0, 2, 0])
  const c = new Camera3D({ min: [-4, -4, -4], max: [4, 4, 4] }, undefined, 100)
  c.switch('pov')
  close(c.view(0, player).eye, [0, 3.65, 0])
  close(line(scene.lineCount - 1).slice(0, 3), c.view(0, player).eye)
})

test('measured and reference radii, hold-last motion, locator-only smoke and zero ground geometry', () => {
  const e = { kind: 'smoke', t, at: [0, 0, 50], motion: [t + 20, 100, 200, 300], radius: 500 }
  draw({ effects: [e], t: t + 19 })
  assert.equal(scene.objects[0].shape, 'sphere')
  close(transform(scene.objects[0].matrix, [0, 0, 0]), [0, 0.5, 0])
  assert.equal(scene.lineCount, 48)
  draw({ effects: [{ ...e, radius: undefined, referenceRadius: 500 }], t: t + 20 })
  close(transform(scene.objects[0].matrix, [1, 0, 0]), [6, 3, -2])
  assert.equal(scene.lineCount, 24)
  draw({ effects: [{ ...e, radius: undefined }] })
  assert.equal(scene.lineCount, 1)
  draw({ effects: [{ ...e, kind: 'ground', emptyPatch: true }] })
  assert.equal(scene.lineCount + scene.objects.length, 0)
})

test('time-filter walls, remove broken segments, preserve paired trap endpoint heights and patch coverage', () => {
  const e = { kind: 'wall', at: [0, 0, 350], points: [[1, 2], [100, 200], [300, 400]], times: [t, t + 1, t + 2] }
  draw({ effects: [e] })
  assert.equal(scene.objects.length, 0)
  draw({ effects: [e], t: t + 1 })
  assert.equal(scene.objects.length, 1)
  close(transform(scene.objects[0].matrix, [1, 0, 0]), [1, 3.5, -2])
  draw({ effects: [{ ...e, segments: [{ t, end: t + 1, points: e.points.slice(0, 2) }] }], t: t + 1 })
  assert.equal(scene.objects.length, 0)
  draw({ effects: [{ ...e, kind: 'trap', points: e.points.slice(1) }] })
  close(line(0), [1, 3.5, -2, 3, 3.5, -4])
  const points = [[0, 0], [300, 0], [300, 300], [150, 100], [0, 300], [0, 0]]
  for (const polygon of [points, points.toReversed()]) {
    assert.equal(triangulate(polygon).length, 3)
    draw({ effects: [{ kind: 'patch', points: polygon, at: [10, 20, 510] }] })
    assert.equal(scene.objects.length, 3)
    assert.equal(scene.lineCount, polygon.length)
  }
})

test('shots retain each measured direction, suppress missing origins and follow carrier and proxy evidence', () => {
  const shot = { kind: 'shot', t, at: [110, 200, 160], vector: [1, 0, 0], extraVectors: [[0, 0, 1]] }
  draw({ flashes: [shot, { ...shot, at: undefined }] })
  assert.equal(scene.lineCount, 4)
  close(line(0), [1.1, 1.6, -2, 17.1, 1.6, -2])
  close(line(2), [1.1, 1.6, -2, 1.1, 17.6, -2])
  const players = [{ id: 3, pose: { x: 1, y: 2, z: 3 }, carrier: true }]
  draw({ players, spike: { status: 'carried', carrier: 3 } })
  close(scene.spike, uePoint([1, 2, 208]))
  draw({ players, spike: { status: 'carried', carrier: 3, carrierProxy: 'Wingman', at: [210, 0, 200] } })
  close(scene.spike, [2.1, 3.55, 0])
  draw({ spike: { status: 'defusing', at: [0, 0, 0], duration: 45, seconds: 21, section: 1 }, phase: 'POST-PLANT', clock: 21000 })
  assert.ok(scene.lineCount > 120)
})

test('instanced static geometry is finite with exact capsule height and valid ranges', () => {
  const { vertices, ranges } = unitShapes()
  assert.ok(vertices.every(Number.isFinite))
  const { first, count } = ranges.capsule
  const ys = vertices.slice(first * 6, (first + count) * 6).filter((_, i) => i % 6 === 1)
  close([Math.min(...ys), Math.max(...ys)], [0, 1.8])
  assert.equal(Object.values(ranges).reduce((n, r) => n + r.count, 0), vertices.length / 6)
})
