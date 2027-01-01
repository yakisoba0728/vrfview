import test from 'node:test'
import assert from 'node:assert/strict'
import { Camera, apply, distance } from '../dist/geometry.js'
import { Orbit } from '../dist/isometric.js'
import { project, heading } from '../dist/paint.js'
import { combat } from '../dist/markers.js'
import { effect } from '../dist/effects.js'

function setup() {
  const camera = new Camera({ minX: -4000, minY: -3000, maxX: 4000, maxY: 3000 })
  camera.width = 900
  camera.height = 600
  camera.orbit = new Orbit(-300, 800)
  return camera
}

test('default isometric axes have equal lengths and the floor inverts correctly', () => {
  const camera = setup(), m = camera.matrix
  const base = project(m, [0, 0, -300])
  assert.deepEqual(base, apply(m, 0, 0))
  const axes = [[100, 0, -300], [0, 100, -300], [0, 0, -200]].map(v => project(m, v))
  const lengths = axes.map(v => distance(base, v))
  assert.ok(Math.max(...lengths) - Math.min(...lengths) < 1e-10)
  assert.equal(axes[2][0], base[0])
  assert.ok(axes[2][1] < base[1])
  assert.ok(distance(camera.world(project(m, [300, -200, -300])), [300, -200]) < 1e-8)
  assert.equal(heading(m, 0), Math.atan2(m[1], m[0]))
})

test('orbit stays invertible at both limits, zoom anchors the floor and reset restores the view', () => {
  const camera = setup(), original = [...camera.matrix]
  for (const sign of [-1, 1]) {
    camera.orbit.turn(5555 * sign, 1000 * sign)
    assert.equal(camera.orbit.tilt, sign === 1 ? 78 : 15)
    assert.ok(camera.orbit.yaw >= 0 && camera.orbit.yaw < 360)
    const anchor = [445, 310], world = camera.world(anchor)
    camera.zoomAt(anchor, 1.5)
    assert.ok(distance(camera.world(anchor), world) < 1e-8)
    assert.notDeepEqual([...camera.matrix], original)
    const before = [...camera.matrix]
    camera.orbit.turn(NaN, 10)
    assert.deepEqual([...camera.matrix], before)
    camera.reset()
    assert.deepEqual([...camera.matrix], original)
  }
  camera.orbit = undefined
  assert.deepEqual(project(camera.matrix, [20, 30, 1000]), apply(camera.matrix, 20, 30))
})

test('shot arcs include vertical direction and future shots do not paint', () => {
  const camera = setup(), arcs = [], m = camera.matrix
  const ctx = { save() {}, restore() {}, moveTo() {}, stroke() {}, beginPath() {},
    createLinearGradient: () => ({ addColorStop() {} }), quadraticCurveTo: (...v) => arcs.push(v) }
  const board = { camera, ctx, layers: { shots: true } }
  const shot = { kind: 'shot', t: 200, at: [0, 0, 0], vector: [.8, 0, .6] }
  combat(board, shot, { t: 199 }, m)
  assert.equal(arcs.length, 0)
  combat(board, shot, { t: 215 }, m)
  assert.equal(arcs.length, 1)
  assert.ok(distance(arcs[0].slice(2), project(m, [1280, 0, 960])) < 1e-8)
  assert.ok(arcs[0][1] < (project(m, shot.at)[1] + arcs[0][3]) / 2)
})

test('recorded utility uses only the elapsed 3D path, including vertical-only travel on rewind', () => {
  const camera = setup(), m = camera.matrix, segments = []
  const ctx = new Proxy({ lineTo: (...point) => segments.push(point) }, { get: (o, k) => o[k] ?? (() => {}) })
  const board = { camera, ctx, layers: { ability: true }, hotspots: [], art: { skill: () => undefined } }
  const event = { t: 50, end: 500, kind: 'ability', projectile: true, at: [0, 0, 0],
    motion: [150, 0, 0, 400, 250, 0, 0, 800] }
  for (const time of [225, 100]) {
    segments.length = 0
    effect(board, event, { t: time, players: [], round: {} }, m)
    assert.ok(segments.some(q => distance(q, project(m, [0, 0, 4 * (time - 50)])) < 1e-8))
    assert.ok(!segments.some(q => distance(q, project(m, [0, 0, 800])) < 1e-8))
  }
})
