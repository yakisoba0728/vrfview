import test from 'node:test'
import assert from 'node:assert/strict'
import { Camera, apply, calibration, compose, distance, inverse, twoPoint } from '../dist/geometry.js'
import { Replay, angleDelta, interpolate, positionAt, sampleAfter, heatmap } from '../dist/playback.js'
import { boundsOf, scaleBar } from '../dist/geometry.js'
import { boundaries, density, landmarks } from '../dist/terrain.js'
import { validate, side } from '../dist/model.js'
import { demo, DEMO_ROUND, DEMO_TIME } from '../dist/demo.js'
import { heatRaster } from '../dist/heat.js'

const close = (a, b) => assert.ok(distance(a, b) < 1e-6, `${a} != ${b}`)
const data = demo()
const replay = new Replay(data)
const initial = data.rounds[DEMO_ROUND]

test('replay reuses each movement array and transferred samples keep wire precision', () => {
  const tracks = data.tracks.map(track => ({ ...track, samples: new Float64Array(track.samples) }))
  const imported = new Replay({ ...data, tracks })
  for (const { p, samples } of tracks) {
    assert.equal(imported.tracks.get(p), samples)
    assert.equal(replay.tracks.get(p), data.tracks.find(row => row.p === p).samples)
  }
  for (const t of [initial.start, DEMO_TIME, initial.end, DEMO_TIME - 123.5]) {
    assert.deepEqual(imported.frame(t), replay.frame(t))
  }
  assert.throws(() => validate({ ...data, tracks }), /track stride/)
})

test('camera inverts all 16 orientations and preserves the world point under the cursor', () => {
  const camera = new Camera({ minX: -1100, maxX: 2400, minY: -3300, maxY: 2100 })
  camera.width = 1044; camera.height = 526
  for (const rotation of [0, 90, 180, 270]) {
    for (const flipX of [false, true]) for (const flipY of [false, true]) {
      camera.reset()
      camera.orientation = { rotation, flipX, flipY }
      const screen = apply(camera.matrix, 343, 261)
      close(camera.world(screen), [343, 261])
      camera.zoomAt(screen, 1.9)
      close(camera.world(screen), [343, 261])
      camera.pan(15, -82)
      close(apply(camera.matrix, 343, 261), [screen[0] + 15, screen[1] - 82])
    }
  }
})

test('map distance bars stay accurate and leave room for zoom even at extreme scales', () => {
  for (const width of [235, 273, 310, 311, 440, 1500]) {
    const target = width <= 310 ? 28 : 38
    for (let i = -100; i <= 100; i++) {
      const scale = 10 ** (i / 10)
      const { metres, pixels } = scaleBar(scale, width)
      assert.ok(pixels >= target - 1e-9 && pixels <= 2.5 * target + 1e-9)
      assert.ok(Math.abs(metres * 100 * scale - pixels) < 1e-9)
      assert.match(metres.toExponential(), /^[125]e/)
    }
  }
  assert.equal(scaleBar(0.1789, 235).metres, 2)
  assert.equal(scaleBar(0.1789, 311).metres, 5)
})

test('world Y is minimap U, world X is V, with signed scale and offset', () => {
  const m = calibration({ xMultiplier: 0.0001, yMultiplier: -0.0002, xScalarToAdd: 0.45, yScalarToAdd: 0.53 })
  close(apply(m, 1000, -500), [0.4, 0.33])
  close(apply(compose(inverse(m), m), 900, -500), [900, -500])
  close(apply(calibration({ bounds: { minX: 0, minY: 0, maxX: 10, maxY: 20 } }), 10, 0), [0, 0])
  assert.throws(() => calibration({ affine: [0, 0, 0, 0, 1, 1] }))
})

test('two point similarity retains anchors on a non-square image and supports mirroring', () => {
  for (const mirrored of [false, true]) {
    const m = twoPoint([-50, 220], [100, -200], [320, 200], [900, 800], 1280, 960, mirrored)
    close(apply(m, -50, 220), [0.25, 200 / 960])
    close(apply(m, 100, -200), [900 / 1280, 800 / 960])
    assert.ok((m[0] * m[3] - m[1] * m[2] < 0) === mirrored)
  }
  assert.throws(() => twoPoint([1, 1], [1, 1], [0, 0], [90, 90], 100, 100))
})

test('binary search, yaw wrap, downward pitch, teleports and sparse intervals', () => {
  const a = new Float64Array([1, 0, 0, 20, 350, 2, 101, 100, 200, 80, 10, 358, 2200, 3000, 0, 30, 1, 0])
  assert.equal(angleDelta(359, 1), 2)
  assert.equal(angleDelta(1, 359), -2)
  assert.equal(sampleAfter(a, 0), 0)
  assert.equal(sampleAfter(a, 101), 12)
  assert.equal(interpolate(a, 0), undefined)
  assert.deepEqual(interpolate(a, 51), { x: 50, y: 100, z: 50, yaw: 0, pitch: 0 })
  assert.equal(interpolate(a, 1200).x, 100)
  assert.equal(interpolate(a, 3000).x, 3000)
  assert.equal(interpolate([1, 0, 0, 20, 0, 0, 81, 0, 0, 1900, 0, 0], 40).z, 20)
})

test('schema rejects duplicate identities, clocks, malformed geometry and non-finite tracks', () => {
  assert.equal(validate(data), data)
  assert.throws(() => validate({ ...data, format: 'other' }))
  assert.throws(() => validate({ ...data, version: 0 }))
  assert.throws(() => validate({ ...data, players: [data.players[0], data.players[0]] }))
  assert.throws(() => validate({ ...data, rounds: [{ ...initial, number: 1, live: initial.end + 10 }] }))
  for (const samples of [[1], [1, 0, 0, NaN, 0, 0], [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0]]) {
    assert.throws(() => validate({ ...data, tracks: [{ p: 1, samples }] }))
  }
  for (const e of [{ t: 1, kind: 'wall', points: [[1, 2, 3]] }, { t: 1, kind: 'kill', p: 99 },
    { t: 1, kind: 'smoke', end: 0 }, { t: 4, kind: 'invalid' }]) {
    assert.throws(() => validate({ ...data, events: [e] }))
  }
})

test('range checks cover event geometry, nested diagnostics and extreme camera scales', () => {
  const minimal = { ...data, tracks: [{ p: 1, samples: [0, 0, 1, 1, 0, 0] }], events: [], states: [] }
  const metadata = manifest => ({ ...minimal, provenance: { ...data.provenance, manifest } })
  assert.throws(() => validate(metadata(JSON.parse('{"quality":{"count":1e400}}'))), /metadata/)
  assert.throws(() => validate(metadata(Array.from({ length: 64 }).reduce(child => ({ child }), {}))), /metadata/)
  assert.throws(() => validate({ ...minimal, events: [{ kind: 'smoke', t: 0, at: [0, 0, 0], radius: 1e120 }] }), /radius/)
  assert.throws(() => validate({ ...minimal, tracks: [{ p: 1, samples: [1, 0, 1e120, 1, 0, 0] }] }), /range/)
  const camera = new Camera({ minX: -1e14, minY: -1e14, maxX: 1e14, maxY: 1e14 })
  camera.width = 1000; camera.height = 500
  close(camera.world([500, 250]), [0, 0])
  assert.throws(() => calibration({ affine: [1, 0, 1e200, 1, 1, 1e200] }), /range/)
})

test('extra roster members cannot override observed state and event-derived counters', () => {
  const player = { ...data.players[0], hp: 7, armorType: 'extra', weapon: 'extra', kills: 4 }
  const replay = new Replay(validate({ ...data, players: [player], tracks: [data.tracks[0]],
    rounds: data.rounds.map(({ loadouts, ...r }) => r),
    events: [], states: [{ p: player.id, t: 0, hp: 99, armorType: 'Light' }] }))
  const p = replay.frame(1).players[0]
  assert.equal(p.hp, 99)
  assert.equal(p.armorType, 'Light')
  assert.equal(p.weapon, undefined)
  assert.equal(p.kills, 0)
})

test('round playback restores life, side, score, feed and spike on backward seeks', () => {
  const at = delta => replay.frame(initial.start + delta)
  assert.equal(at(1500).phase, 'BUY')
  assert.equal(at(22000).phase, 'LIVE')
  assert.equal(at(22000).spike.status, 'carried')
  const hero = at(DEMO_TIME)
  assert.equal(hero.phase, 'POST-PLANT')
  assert.equal(hero.clock, 41150)
  assert.equal(hero.spike.site, 'B')
  assert.equal(hero.feed.length, 2)
  assert.equal(hero.players.filter(p => p.deadAt !== undefined).length, 2)
  assert.equal(at(30000).feed.length, 0)
  assert.ok(at(30000).players.every(p => p.deadAt === undefined))
  assert.equal(at(95001).spike.status, 'exploded')
  assert.equal(at(95001).phase, 'POST-ROUND')
  assert.equal(replay.frame(initial.end).index, DEMO_ROUND + 1)
  assert.notEqual(side('Red', data.rounds[11]), side('Red', data.rounds[12]))
  assert.deepEqual(replay.frame(data.rounds.at(-1).end).score, { Red: 14, Blue: 12 })
  assert.equal(replay.advance(initial.end - 1, 8, true), initial.start + 7)
  assert.ok(replay.step(initial.start, 1) > initial.start)
  assert.ok(replay.step(initial.start, -1) < initial.start)
})

test('Foundry interactions hold at the objective and each scripted death and revival is seekable', () => {
  for (const events of replay.events) {
    const plant = events.find(e => e.kind === 'plant')
    for (const e of events) {
      const actor = t => replay.frame(t).players.find(p => p.id === e.p)
      if (e.kind === 'revive') {
        assert.ok(actor(e.t - 1).deadAt)
        assert.equal(actor(e.t).deadAt, undefined)
        assert.equal(actor(e.t).hp, 100)
      }
      if (e.kind === 'kill') {
        const victim = replay.frame(e.t).players.find(p => p.id === e.target)
        assert.equal(victim.deadAt, e.t)
        assert.equal(victim.hp, 0)
        assert.equal(actor(e.t).deadAt, undefined)
      }
      if (e.kind === 'planting' || e.kind === 'defusing') {
        assert.ok(plant.at)
        const p = actor(e.t).pose
        assert.ok(distance(plant.at, [p.x, p.y]) < 200)
        for (let t = e.t; t < e.end; t += 50) {
          assert.equal(replay.frame(t).spike.status, e.kind)
          const q = actor(t).pose
          assert.ok(distance([p.x, p.y], [q.x, q.y]) < 2)
        }
      }
    }
  }
})

test('heat bins count observed positions and distinguish kill from death coordinates', () => {
  const sum = bins => bins.reduce((n, b) => n + b.count, 0)
  const heat = (mode, who = 'all', all = false) => heatmap(replay, initial, { mode, who, all })
  assert.equal(sum(heat('positions', 'all', true)), data.provenance.counts.movement)
  assert.equal(sum(heat('kills')), replay.kills[DEMO_ROUND].length)
  assert.equal(sum(heat('kills', 'attack')) + sum(heat('kills', 'defend')), sum(heat('deaths')))
  assert.equal(sum(heat('kills', 4)), 0)
  assert.notDeepEqual(heat('kills'), heat('deaths'))
})

test('position counts stop at death, resume at revival and include the final replay tick', () => {
  const rounds = [{ number: 1, start: 100, end: 500, attack: 'Red' },
    { number: 2, start: 600, end: 800, attack: 'Blue' }]
  const match = new Replay(validate({ ...data, rounds, players: [
    { id: 1, label: 'One', team: 'Red', agent: null }, { id: 2, label: 'Two', team: 'Blue', agent: null },
  ], tracks: [{ p: 1, samples: [0, 100, 200, 300, 400, 500, 600, 800].flatMap(t => [t, t, 50, 0, 0, 0]) }],
  states: [], events: [{ kind: 'kill', t: 200, p: 2, target: 1 }, { kind: 'revive', t: 400, p: 1 }] }))
  const x = (all, who) => heatmap(match, rounds[1], { mode: 'positions', who, all }, 100).map(b => b.point[0])
  assert.deepEqual(x(true, 'all'), [150, 250, 450, 650, 850])
  assert.deepEqual(x(true, 'attack'), [150, 250, 450])
  assert.deepEqual(x(false, 'all'), [650, 850])
})

test('fight heatmaps omit stale shooters and use a recorded death when a fresh pose is absent', () => {
  const round = { number: 1, start: 0, end: 3000 }
  const match = new Replay(validate({ ...data, rounds: [round], tracks: [
    { p: 1, samples: [0, 50, 20, 0, 0, 0] }, { p: 2, samples: [0, 20, 10, 0, 0, 0] },
  ], states: [], events: [{ kind: 'kill', p: 1, target: 2, t: 3000, at: [520, 650, 0] }] }))
  const bins = mode => heatmap(match, round, { mode, who: 'all', all: false }, 100)
  assert.deepEqual(bins('kills'), [])
  assert.deepEqual(bins('deaths'), [{ point: [550, 650], count: 1 }])
})

test('effect motion respects observed timestamps and rejects malformed coordinates', () => {
  const event = { t: 100, kind: 'smoke', at: [1, 2, 3], motion: [200, 4, 5, 6, 500, 7, 8, 9] }
  assert.deepEqual(positionAt(event, 150), [1, 2, 3])
  assert.deepEqual(positionAt(event, 200), [4, 5, 6])
  assert.deepEqual(positionAt(event, 499), [4, 5, 6])
  assert.deepEqual(positionAt(event, 500), [7, 8, 9])
  for (const motion of [[1, 1, 2], [200, 0, NaN, 2], [200, 0, 1, 2, 150, 0, 1, 2]]) {
    assert.throws(() => validate({ ...data, events: [{ ...event, motion }] }))
  }
})

test('map targeting requires a caster, a stationary click or an observed cursor window', () => {
  const event = { t: 150, p: 1, kind: 'ability', slot: 5, at: [2, 3, 4], targeting: 'single' }
  const cursor = { ...event, targeting: 'cursor', end: 200, motion: [165, 4, 5, 6] }
  validate({ ...data, events: [event, cursor] })
  for (const e of [{ ...cursor, end: 165 }, { ...cursor, end: undefined }, { ...event, p: undefined },
    { ...event, slot: 3 }, { ...event, points: [[2, 3], [4, 5]] }, { ...cursor, targeting: 'single' }]) {
    assert.throws(() => validate({ ...data, events: [e] }))
  }
})

test('spike attempts expire at observed ends and remain seekable after restarts', () => {
  const events = [
    { t: 100, kind: 'carry', p: 1, end: 400 },
    { t: 200, kind: 'planting', p: 1, end: 260, outcome: 'cancelled' },
    { t: 500, kind: 'drop', at: [20, 20, 0], motion: [520, 30, 30, 0] },
    { t: 1000, kind: 'plant', at: [100, 10, 0], seconds: 45 },
    { t: 1100, kind: 'defusing', p: 9, end: 1500, outcome: 'cancelled' },
    { t: 1200, kind: 'progress', seconds: 0.1 },
    { t: 1400, kind: 'fuse', seconds: 44.6 },
    { t: 2000, kind: 'defusing', p: 9, end: 9000, outcome: 'completed' },
    { t: 9000, kind: 'defuse', p: 9 },
  ]
  const match = new Replay(validate({ ...data, events }))
  const spike = t => match.frame(t).spike
  assert.equal(spike(202).status, 'planting')
  assert.equal(spike(260).status, 'carried')
  assert.equal(spike(400), undefined)
  assert.deepEqual(spike(530).at, [30, 30, 0])
  assert.equal(spike(1400).status, 'defusing')
  assert.equal(spike(1500).status, 'planted')
  assert.equal(spike(8500).status, 'defusing')
  assert.equal(spike(9000).status, 'defused')
  assert.equal(spike(1200).progress, 0.1)
})

test('movement footprint yields closed corridors and robust spawns and plant sites', () => {
  const field = density(replay, boundsOf(replay))
  assert.ok(field.cells.length > 100)
  const outlines = boundaries(field)
  assert.ok(outlines.length > 2)
  for (const outline of outlines) assert.deepEqual(outline.at(-1), outline[0])
  assert.deepEqual(landmarks(replay).map(m => m.label).sort(), ['A', 'B', 'C', 'attack', 'defend'])
})

test('heat uses a bounded, camera-independent raster with transparent empty bins', () => {
  const bounds = { minX: 0, maxX: 9000, minY: 0, maxY: 1200 }
  const blank = heatRaster([], bounds, 150)
  assert.ok(blank.pixels.every(n => n === 0))
  const grid = heatRaster([{ point: [1500, 600], count: 1 }, { point: [4500, 600], count: 100 }], bounds, 150)
  const pixel = x => grid.pixels.slice(4 * (20 * grid.width + x), 4 * (20 * grid.width + x + 1))
  assert.ok(pixel(50)[2] > pixel(50)[0])
  assert.ok(pixel(150)[0] > pixel(150)[2])
  assert.ok(pixel(150)[3] > pixel(50)[3])
  assert.equal(pixel(230)[3], 0)
})

test('caster, blind target and ultimate interval remain distinct on seeks', () => {
  const events = [
    { t: 100, p: 1, kind: 'ultimate', end: 800 },
    { t: 110, p: 2, target: 3, slot: 5, kind: 'blind', end: 500 },
    { t: 510, p: 1, kind: 'blind', end: 600 },
  ]
  const match = new Replay(validate({ ...data, events, states: [{ t: 0, p: 1, ultReady: true }] }))
  assert.equal(match.frame(101).players[0].ultReady, true)
  assert.equal(match.frame(800).players[0].ultimateActive, false)
  assert.equal(match.frame(200).players[0].ultimateActive, true)
  assert.deepEqual(match.frame(200).players.filter(p => p.blind).map(p => p.id), [3])
  assert.deepEqual(match.frame(520).players.filter(p => p.blind).map(p => p.id), [1])
  assert.throws(() => validate({ ...data, events: [{ ...events[1], effectAgent: '/not/a/name' }] }))
  assert.throws(() => validate({ ...data, states: [{ t: 0, p: 1, ultReady: 'yes' }] }))
})

test('Bind drill has ten distinct agents, three armor types and site-aligned interactions', () => {
  const data = demo('Bind'), drill = new Replay(data)
  assert.equal(data.map.url, '/Game/Maps/Duality/Duality')
  assert.equal(data.provenance.source, 'synthetic')
  assert.equal(new Set(data.players.map(p => p.agent)).size, 10)
  const frame = drill.frame(data.rounds[DEMO_ROUND].start + DEMO_TIME)
  assert.equal(frame.spike.site, 'B')
  assert.deepEqual(new Set(frame.players.map(p => p.armorType)), new Set(['Light', 'Heavy', 'Plasma']))
  assert.ok(frame.players.some(p => p.ultimateActive))
  assert.ok(frame.effects.some(e => e.kind === 'smoke' && e.slot === 5))
  assert.ok(frame.effects.some(e => e.kind === 'wall' && e.slot === 3))
  for (const events of drill.events) {
    const plant = events.find(e => e.kind === 'plant')
    for (const e of events) if (e.kind === 'planting' || e.kind === 'defusing') {
      for (const t of [e.t, e.end - 1]) {
        const { x, y } = drill.pose(e.p, t)
        assert.ok(distance([x, y], plant.at) < 200)
      }
    }
  }
})

test('extreme drags keep a point in the fitted world visible in every orientation', () => {
  const area = { minX: -50, maxX: 150, minY: 100, maxY: 520 }
  for (const rotation of [0, 90, 180, 270]) {
    const camera = new Camera({ ...area, minX: -50000, maxY: 70000 })
    camera.width = 800
    camera.height = 640
    camera.orientation = { rotation, flipX: true, flipY: false }
    camera.fit(area)
    for (const zoom of [1e6, 1e-6]) {
      camera.zoomAt([32, 25], zoom)
      camera.pan(1e12, -1e12)
      const [x, y] = camera.center
      assert.ok(x >= area.minX && x <= area.maxX && y >= area.minY && y <= area.maxY)
      assert.ok(camera.zoom <= 9 && camera.zoom >= 0.5)
      close(camera.world([400, 320]), [x, y])
    }
    const saved = camera.matrix
    camera.pan(NaN, 1)
    camera.zoomAt([400, 300], NaN)
    camera.zoomAt([Infinity, 300], 1.25)
    camera.zoomAt([400, 300], 0)
    assert.deepEqual(camera.matrix, saved)
  }
})

test('calibration rejects unrepresentable world corners and degenerate extents before drawing', () => {
  for (const affine of [[1e-100, 0, 0, 1e-100, 0, 0], [1, 0, 0, 1, 1e18, 1e18], [1e80, 0, 0, 1e80, 0, 0]]) {
    assert.throws(() => calibration({ affine }), /range/)
  }
})

test('a late fuse sample supplies remaining time only and a terminal observation ends the countdown', () => {
  const events = [
    { t: 21000, kind: 'plant', at: [30, 25, 0] },
    { t: 24100, kind: 'fuse', seconds: 35.2 },
    { t: 25100, kind: 'defusing', p: 8, end: 29500 },
    { t: 29500, kind: 'defuse', p: 8 },
  ]
  const match = new Replay(validate({ ...data, events }))
  assert.equal(match.frame(23500).clock, 2500)
  assert.equal(match.frame(26000).clock, 33300)
  assert.equal(match.frame(26000).spike.duration, undefined)
  assert.equal(match.frame(29500).phase, 'POST-ROUND')
  assert.equal(match.frame(29500).clock, data.rounds[0].end - 29500)
  assert.equal(match.frame(29500).spike.status, 'defused')
  assert.equal(match.frame(24000).spike.seconds, undefined)
  assert.equal(match.frame(25100).spike.status, 'defusing')
})
