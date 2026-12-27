import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../dist/model.js'
import { Replay } from '../dist/playback.js'
import { buildTacticalFrame, Tactical3DLayer } from '../dist/tactical3d/index.js'
import { layoutLabels, project } from '../dist/tactical3d/labels3d.js'
import { parseMapCalibration } from '../dist/calibration/map-calibration.js'

const view = { width: 960, height: 540, focal: 480, eye: [0, 0, 20],
  right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1],
  matrix: [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.05, 0, 0, -0.2, 0, 1] }

function replay() {
  const players = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, label: 'hidden roster text',
    team: i < 3 ? 'Blue' : 'Red', agent: i === 0 ? 'Wushu' : i === 1 ? 'hidden agent text' : 'Sage' }))
  const tracks = players.map(p => ({ p: p.id, samples: [0, 0, 0, 100, 0, 0, 2000, 0, 0, 100, 0, 0] }))
  const events = [{ kind: 'carry', p: 1, t: 100 }, { kind: 'blind', target: 1, p: 5, t: 200, end: 900 },
    { kind: 'smoke', p: 4, t: 300, end: 1900, at: [550, 0, 100], radius: 400 },
    { kind: 'kill', p: 4, target: 3, t: 550, at: [0, 0, 100] }]
  return new Replay(validate({ format: 'vrfview', version: 1, map: { name: 'Fixture' }, players, tracks, events,
    states: [{ t: 100, p: 1, hp: 88, weapon: 'AK' }, { t: 100, p: 2, weapon: 'hidden equipment text' }],
    rounds: [{ number: 1, start: 0, live: 500, end: 2000, attack: 'Blue' }], provenance: { source: 'fixture',
      redacted: true, layers: {}, build: null, vrfkitVersion: null, notes: [], counts: {}, diagnostics: {}, manifest: {} } }))
}

function calibration() {
  const cornersUeCm = []
  for (const x of [-700, -500]) for (const y of [0, 200]) for (const z of [0, 80]) cornersUeCm.push([x, y, z])
  const box = { min: cornersUeCm[0], max: cornersUeCm.at(-1) }
  return parseMapCalibration({ maps: [{ mapCode: 'Test', displayName: 'Fixture', minimap: null,
    ueBoundsCm: { min: [-900, -900, -100], max: [1000, 1000, 1000] }, spawns: [], spawnRooms: [],
    barriers: [{ name: 'gate', positionUeCm: [0, 600, 0], scale: [1, 1, 1], pitchYawRollDeg: [0, 0, 0], meshBoundsCm: null }],
    sites: [{ actor: 'pad', site: 'A', positionUeCm: [-600, 100, 0], plantBoundsCm: box,
      plantZones: [{ name: 'zone', cornersUeCm, ueBoundsCm: box }] }], floorZBoundariesCm: [300], derivedLayerSamplesCm: [] }] })
}

test('homogeneous projection clips near/far, width, height, behind-camera and non-finite inputs', () => {
  assert.deepEqual(project(view, [0, 2, 0]), [480, 270])
  assert.deepEqual(project(view, [10, -8, 20]), [960, 540])
  for (const point of [[0, 0, 21], [0, 0, -21], [-11, 0, 0], [0, 13, 0], [NaN, 0, 0]]) {
    assert.equal(project(view, point), undefined)
  }
  const perspective = { ...view, matrix: [...view.matrix.slice(0, 11), -1, 0, 0, 0, 0] }
  assert.equal(project(perspective, [0, 0, 1]), undefined)
  assert.deepEqual(project(perspective, [0, 0, -1]), [480, 270])
})

test('player badges stay in the CSS viewport and separate overlapping labels without private text', () => {
  const frame = replay().frame(650)
  const reserved = [{ x: 480, y: 242, w: 140, h: 40 }]
  const options = { selected: 2, reserved }
  const labels = layoutLabels(view, frame, {}, options)
  assert.equal(labels.length, 5)
  assert.equal(labels[0].data.id, 2)
  assert.equal(labels[0].data.agent, undefined)
  assert.equal(labels[0].data.weapon, undefined)
  assert.doesNotMatch(JSON.stringify(labels), /hidden/)
  const badge = labels.find(l => l.data.id === 1)
  assert.deepEqual(badge.data, { type: 'player', agent: 'Jett', id: 1, hp: 88, dead: false, carrier: true,
    down: false, flashed: true, team: 'Blue', weapon: 'Vandal' })
  assert.equal(badge.at[1], 2.02)
  assert.ok(labels.some(l => l.data.dead))
  const overlap = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2
  for (const [i, a] of labels.entries()) {
    assert.ok(a.x - a.w / 2 > 0 && a.x + a.w / 2 < view.width)
    assert.ok(a.y - a.h / 2 > 0 && a.y + a.h / 2 < view.height)
    for (const b of [...reserved, ...labels.slice(0, i)]) assert.equal(overlap(a, b), false)
  }
  assert.deepEqual(layoutLabels(view, frame, {}, options), labels)
  assert.equal(layoutLabels(view, frame, {}, { pov: 1, showDead: false }).length, 3)
  const far = layoutLabels({ ...view, eye: [0, 0, 200] }, frame, {}, options)
  assert.ok(far[0].scale < labels[0].scale)
  assert.deepEqual(layoutLabels({ ...view, width: 40 }, frame), [])
})

test('facade ties volume, effect, camera and screen-space data to one replay frame, including reverse seeks', () => {
  const r = replay()
  const config = { calibration: calibration() }
  const layer = new Tactical3DLayer(r, config)
  const frame = r.frame(360)
  const first = layer.buildTacticalFrame(frame, { view: director => {
    assert.equal(director.timeMs, frame.t)
    return view
  }, layer: 0 })
  assert.equal(first.clipY, 3)
  assert.equal(first.barrierOpacity, 1)
  assert.equal(first.view, view)
  assert.deepEqual(first.presets.map(p => p.id), ['overview', 'A', 'mid'])
  assert.deepEqual(first.beacons.map(b => b.site), ['A'])
  assert.ok(first.labels.some(l => l.data.type === 'site'))
  assert.ok(first.labels.some(l => l.data.type === 'ability' && l.data.kind === 'smoke' && l.data.remainingMs === 1540))
  for (const batch of [first.opaque, first.translucent, first.lines]) {
    assert.ok(batch.positions.length && batch.positions.every(Number.isFinite))
    assert.ok(batch.indices.length && batch.indices.every(n => n < batch.positions.length / 3))
  }
  const shot = buildTacticalFrame(r, 360, { ...config, view })
  const live = layer.buildTacticalFrame(1600, { previous: first.director, view, labels: false })
  assert.equal(live.barrierOpacity, 0)
  assert.deepEqual(live.labels, [])
  assert.equal(live.opaque.positions.buffer, first.opaque.positions.buffer)
  assert.notEqual(live.opaque.positions.buffer, shot.opaque.positions.buffer)
  const again = layer.buildTacticalFrame(360, { view, previous: live.director })
  assert.deepEqual(again.labels, shot.labels)
  assert.deepEqual(again.translucent, shot.translucent)
  assert.deepEqual(again.director, shot.director)
  const bare = buildTacticalFrame(r, 360)
  assert.deepEqual(bare.beacons, [])
  assert.deepEqual(bare.labels, [])
  assert.ok(bare.effects.length)
})
