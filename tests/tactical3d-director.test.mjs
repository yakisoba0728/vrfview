import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../dist/model.js'
import { Replay } from '../dist/playback.js'
import { BroadcastDirector, buildCameraPresets, chooseDirectorTarget } from '../dist/tactical3d/director.js'
import { parseMapCalibration } from '../dist/calibration/map-calibration.js'
import { cross, dot, sub, unit } from '../dist/calibration/spatial.js'

function bundle(extra = []) {
  const players = [1, 2, 3, 4].map(id => ({ id, label: 'P' + id, agent: null, team: id % 2 ? 'Blue' : 'Red' }))
  const tracks = players.map(({ id }) => ({ p: id, samples: Array.from({ length: 14 }, (_, i) =>
    [i * 1000, 1200 * id, 100 * id, 300, 0, 0]).flat() }))
  const events = [{ kind: 'carry', p: 1, t: 600, end: 8000 }, ...extra].sort((a, b) => a.t - b.t)
  return validate({ format: 'vrfview', version: 1, map: { name: 'Fixture' }, players, tracks, events, states: [],
    rounds: [{ number: 1, start: 0, live: 1000, end: 10000, attack: 'Blue' },
      { number: 2, start: 10000, live: 11000, end: 13000, attack: 'Red' }], provenance: { source: 'fixture',
      redacted: true, layers: {}, build: null, vrfkitVersion: null, notes: [], counts: {}, diagnostics: {}, manifest: {} } })
}

function mapFixture() {
  const sites = ['B', 'A', 'C'].map((site, i) => {
    const offset = 1400 * i, cornersUeCm = []
    for (const x of [offset, offset + 600]) for (const y of [0, 800]) for (const z of [200, 300]) cornersUeCm.push([x, y, z])
    const box = { min: cornersUeCm[0], max: cornersUeCm.at(-1) }
    return { actor: 'Actor' + i, site, positionUeCm: [offset + 300, 400, 200], plantBoundsCm: box,
      plantZones: [{ name: 'pad', cornersUeCm, ueBoundsCm: box }] }
  })
  return parseMapCalibration({ maps: [{ mapCode: 'Fixture', displayName: 'Fixture', sites, barriers: [], spawns: [],
    spawnRooms: [], ueBoundsCm: { min: [-100, -100, 0], max: [5000, 1000, 1000] },
    minimap: null, floorZBoundariesCm: null, derivedLayerSamplesCm: [] }] }).maps[0]
}

test('presets fit the observed footprint, order site labels and omit unobserved C', () => {
  const data = bundle([{ t: 7000, kind: 'plant', site: 'A', at: [1500, 300, 200] }])
  const map = mapFixture()
  const poses = buildCameraPresets(data, { map })
  assert.deepEqual(poses.map(p => p.id), ['overview', 'A', 'B', 'C', 'mid'])
  assert.deepEqual(poses, buildCameraPresets(data, { map }))
  for (const p of poses) {
    assert.ok(p.eye[1] > p.target[1])
    assert.ok(Math.abs(Math.hypot(...p.forward) - 1) < 1e-6)
    assert.ok([...p.eye, ...p.target].every(Number.isFinite))
  }
  assert.deepEqual(poses[2].target, [3, 3, -4])
  assert.deepEqual(buildCameraPresets(data).map(p => p.id), ['overview', 'A', 'mid'])
  assert.deepEqual(buildCameraPresets(bundle()).map(p => p.id), ['overview', 'mid'])
})

test('director leads an engagement, keeps the first duel through competing damage and releases to a live carrier', () => {
  const data = bundle([
    { t: 2000, kind: 'damage', p: 1, target: 3, amount: 50 }, // same team
    { t: 2500, kind: 'damage', p: 2, target: 3, amount: 50, estimate: true },
    { t: 4400, kind: 'damage', p: 3, target: 4, amount: 50 },
    { t: 4600, kind: 'damage', p: 2, target: 1, amount: 50 },
    { t: 4700, kind: 'damage', p: 4, target: 3, amount: 50 },
  ])
  const director = new BroadcastDirector(new Replay(data))
  const initial = chooseDirectorTarget(data, 2000)
  assert.deepEqual(initial.target, [12, 2.85, -1])
  assert.equal(initial.focus, 'carrier')
  assert.equal(chooseDirectorTarget(data, 800).focus, 'overview')
  assert.equal(chooseDirectorTarget(data, 3800).focus, 'carrier')
  const duel = chooseDirectorTarget(data, 4000)
  assert.equal(duel.followPlayer, 3)
  assert.equal(duel.opponent, 4)
  const exchange = chooseDirectorTarget(data, 4690, duel)
  assert.equal(exchange.followPlayer, 3)
  assert.equal(exchange.switchedAtMs, 4000)
  assert.equal(chooseDirectorTarget(data, 5600, exchange).focus, 'carrier')
  assert.deepEqual(director.at(new Replay(data).frame(4000)), duel)
})

test('duel framing keeps both ground rings and head anchors clear of the HUD across aspect ratios', () => {
  const data = bundle([{ kind: 'kill', p: 1, target: 4, t: 4500 }])
  for (const aspect of [9 / 16, 1, 16 / 9, 21 / 9]) {
    const { eye, forward, focus } = chooseDirectorTarget(data, 4000, undefined, { aspect })
    assert.equal(focus, 'duel')
    const right = unit(cross(forward, [0, 1, 0])), up = cross(right, forward)
    for (const id of [1, 4]) for (const height of [2, 4.02]) {
      const d = sub([12 * id, height, -id], eye)
      const span = dot(d, forward) * Math.tan(24 * Math.PI / 180)
      assert.ok(span > 0)
      assert.ok(Math.abs(dot(d, up)) <= 0.8 * span)
      assert.ok(Math.abs(dot(d, right)) <= 0.8 * span * aspect)
    }
  }
})

test('live combat look-ahead, frame-rate-independent tracking, stationary playback and seek resets', () => {
  const data = bundle([{ kind: 'kill', p: 3, target: 4, t: 4500 }])
  const from = chooseDirectorTarget(data, 3290)
  assert.equal(from.focus, 'carrier')
  const near = chooseDirectorTarget(data, 3310, from)
  assert.equal(near.focus, 'duel')
  assert.equal(near.followPlayer, 3)
  assert.ok(near.target[0] > from.target[0] && near.target[0] < chooseDirectorTarget(data, 3310).target[0])
  assert.equal(chooseDirectorTarget(data, 3310, near), near)
  const direct = chooseDirectorTarget(data, 3500, near)
  const split = chooseDirectorTarget(data, 3500, chooseDirectorTarget(data, 3400, near))
  for (const field of ['target', 'eye']) {
    assert.ok(split[field].every((x, i) => Math.abs(x - direct[field][i]) < 1e-8))
  }
  assert.deepEqual(chooseDirectorTarget(data, 2000, near), chooseDirectorTarget(data, 2000))
  assert.deepEqual(chooseDirectorTarget(data, 7100, near), chooseDirectorTarget(data, 7100))
  const end = chooseDirectorTarget(data, 9950)
  assert.deepEqual(chooseDirectorTarget(data, 10000, end), chooseDirectorTarget(data, 10000))
})

test('post-plant geometry outranks duels, uses corrected site labels and never follows a proxy owner', () => {
  const data = bundle([{ t: 7000, kind: 'planting', p: 1, end: 8000 },
    { t: 8000, kind: 'plant', p: 1, site: 'A', at: [300, 400, 200] },
    { t: 8050, kind: 'kill', p: 2, target: 3 }])
  const map = mapFixture()
  assert.equal(chooseDirectorTarget(data, 7060, undefined, { map }).focus, 'spike')
  const post = chooseDirectorTarget(data, 8000, undefined, { map })
  assert.equal(post.focus, 'post-plant')
  assert.equal(post.site, 'B')
  assert.deepEqual(post.target, [3, 2.65, -4])
  const proxy = bundle()
  proxy.events[0].viaProxy = 'Wingman'
  proxy.events[0].at = [1000, 900, 110]
  const held = chooseDirectorTarget(proxy, 4000)
  assert.equal(held.focus, 'spike')
  assert.equal(held.followPlayer, undefined)
})
