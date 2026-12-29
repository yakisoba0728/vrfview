import assert from 'node:assert/strict'
import test from 'node:test'
import { validate } from '../dist/model.js'
import { matchEconomy } from '../dist/economy.js'
import { Replay } from '../dist/playback.js'
import { heatRaster } from '../dist/heat.js'
import { messages } from '../dist/i18n.js'
import {
  CoachingEngine, coachingAria, coachingCaption, coachingMessages, coachingText, computeCoachingSnapshot,
  difference, facing, gridBounds, inspectCell, makeCoachingCacheKey, pinComparison, rate, reading, relativeBearing,
} from '../dist/coaching/index.js'

const sample = (t, x = 95, y = 95, yaw = 0, pitch = 0) => [t, x, y, 0, yaw, pitch]
const kill = (t, p = 1, target = 3) => ({ kind: 'kill', t, p, target })
const track = (p, ...samples) => ({ p, samples: samples.flat() })
const bounds = { minX: -190, minY: -190, maxX: 760, maxY: 760 }
function bundle(events = [], sides = ['Red']) {
  const players = [1, 2, 3, 4].map(id => ({ id, label: 'private', team: id <= 2 ? 'Red' : 'Blue', agent: null }))
  const rounds = sides.map((attack, i) => ({
    number: i + 1, sourceNumber: i, attack, start: 10000 * i, live: 10000 * i + 100,
    post: 10000 * i + 9000, end: 10000 * (i + 1), result: 'elimination', winner: i % 2 ? 'Blue' : 'Red',
  }))
  return { format: 'vrfview', version: 1, map: { name: 'private' }, players, rounds, events, states: [],
    tracks: players.map(({ id }) => track(id, sample(1000, 95 + (id - 1) * 190))),
    provenance: { source: 'private', build: null, vrfkitVersion: null, redacted: true, notes: ['private'],
      layers: { players: 'present', kill: 'present', plant: 'present' }, diagnostics: {}, counts: {}, manifest: {} } }
}
const query = (data, filter = {}, options = {}) => computeCoachingSnapshot(validate(data), filter, { bounds, ...options })
const total = grid => grid.counts.reduce((a, b) => a + b, 0)

test('scope resolves display numbers and player identities at each half and overtime switch', () => {
  const data = bundle([], ['Red', 'Red', 'Blue', 'Blue', 'Red', 'Blue', undefined])
  const engine = new CoachingEngine(validate(data))
  const filter = { rounds: [5, 1, 1, 3, 6, 7], side: 'attack', team: 'red', playerIds: [1] }
  const s = engine.compute(filter)
  assert.deepEqual(s.rounds, [1, 5])
  assert.equal(s.scope.unknown, 1)
  assert.deepEqual(s.economy.map(r => r.members.map(m => m.p)), [[1], [1]])
  assert.deepEqual(engine.compute({ side: 'defense', playerIds: [1] }).rounds, [3, 4, 6])
  assert.deepEqual(engine.compute({ side: 'defend', team: 'Blue' }).rounds, [1, 2, 5])
  for (const f of [{ team: 'blue', playerIds: [1] }, { rounds: [] }, { playerIds: [] }, { playerIds: [99] }]) {
    assert.deepEqual(engine.compute(f).rounds, [])
  }
  assert.deepEqual(engine.compute({ rounds: 'current' }, { playhead: 30000 }).rounds, [4])
  data.players[0].team = null
  assert.equal(query(data, { side: 'attack', playerIds: [1] }).scope.unknown, 7)
})

test('halftime waits for independent grants or two revealed halves, including long overtime and partial clips', () => {
  for (const half of [4, 12]) {
    const data = bundle([], Array.from({ length: 40 }, (_, i) =>
      i < half || i >= 2 * half && i % 2 === 0 ? 'Red' : 'Blue'))
    const hidden = i => query(data, {}, { hideWinners:true, playhead: data.rounds[i].post })
    assert.equal(hidden(half).economy[half].reset, undefined)
    assert.equal(hidden(2 * half - 1).economy[half].reset, undefined)
    const full = query(data)
    assert.equal(full.economy[half].reset, 'halftime')
    assert.ok(full.economy.slice(2 * half).every(entry => entry.reset === 'overtime'))
    assert.equal(new Replay(data).rounds.filter(r => r.divider === 'overtime').length, 1)
    data.events = [{ t: data.rounds[half].start, kind: 'switch' }]
    data.states = [1,2].map(p => ({ t: data.rounds[half].live, p, credits: 800 }))
    assert.equal(hidden(half).economy[half].reset, 'halftime')
    data.rounds.forEach(r => r.sourceNumber += 6)
    assert.equal(hidden(half).economy[half].reset, 'confirmed')
    assert.ok(new Replay(data).rounds.every(r => !r.opener && (!r.divider || r.divider === 'switch')))
  }
})

test('only a current-round filter needs a fresh unrestricted grid on a forward round change', () => {
  const engine = new CoachingEngine(validate(bundle([kill(1000), kill(11000)], ['Red', 'Blue'])))
  for (const rounds of ['all', [1, 2]]) {
    const first = engine.compute({ rounds }, { playhead: 1000 })
    assert.equal(engine.compute({ rounds }, { playhead: 19000 }), first)
    assert.notEqual(engine.compute({ rounds }, { playhead: 18000 }), first)
  }
  const current = playhead => engine.compute({ rounds: 'current' }, { playhead })
  const first = current(1000)
  assert.deepEqual(first.rounds, [1])
  const second = current(11000)
  assert.notEqual(first, second)
  assert.deepEqual(second.rounds, [2])
  assert.equal(second, current(19000))
})

test('gate precedes filters, captions, grids, comparisons and exports through forward and reverse seeks', () => {
  const data = bundle([kill(1000), kill(11000), kill(21000)], ['Red', 'Blue', 'Red'])
  data.tracks[0].samples.push(...sample(11000), ...sample(21000))
  const replay = new Replay(validate(data)), engine = new CoachingEngine(replay)
  const hidden = playhead => ({ hideWinners: true, playhead })
  const get = t => engine.compute({ team: 'red' }, hidden(t))
  for (const [t, n] of [[8999, 0], [9000, 1], [10000, 1], [18999, 1], [19000, 2], [29000, 3], [8999, 0]]) {
    const s = get(t)
    assert.equal(s.scope.selected, n)
    assert.equal(total(s.grid), n)
    assert.equal(s.economy.length, n)
    assert.equal(s.exportObject.metrics.wins.eligible, n)
    assert.equal(pinComparison(s).metrics.openings.observed, n)
    assert.equal(s.exportObject.firstBloods.observed, n)
    if (!n) {
      assert.match(coachingAria('en', s), /No rounds/)
      assert.equal(coachingCaption('ko', s).includes('없습니다'), true)
      assert.ok(!s.grid.firstTime.some(Boolean))
    }
  }
  assert.equal(engine.compute({ rounds: 'current' }, hidden(18000)).scope.selected, 0)
  assert.deepEqual(engine.compute({}, { hideWinners: true }).rounds, [])
  const key = (f, t = 11000, generation = 1) => makeCoachingCacheKey(replay, f, { ...hidden(t), generation })
  assert.equal(key({ rounds: [2, 1, 1], team: 'blue' }), key({ team: 'Blue', rounds: [1, 2] }))
  assert.notEqual(key({}), key({}, 10999))
  assert.notEqual(key({}), key({}, 11000, 2))
  assert.notEqual(key({}), key({ rounds: 'current' }))
  assert.notEqual(key({}), key({}, 20000))
  assert.equal(get(12000), get(13000))
  assert.notEqual(get(13500), get(13000))
})

test('post-round from spike terminal clips later observations, final tick belongs to last segment', () => {
  const data = bundle([{ kind: 'explode', t: 500 }, kill(1000)])
  delete data.rounds[0].post
  const get = playhead => query(data, {}, { playhead, hideWinners: true })
  assert.equal(get(499).scope.selected, 0)
  assert.equal(get(500).scope.selected, 1)
  assert.equal(get(500).firstBloods.observed, 0)
  assert.equal(get(1000).firstBloods.observed, 1)
  data.events = [kill(10000)]
  assert.equal(get(9999).scope.selected, 0)
  assert.equal(get(10000).firstBloods.observed, 1)
})

test('opening is resolved before the player, team and side intersection, independent of position coverage', () => {
  const data = bundle([kill(1000), kill(1000), kill(1200, 4, 1)], ['Blue', 'Red'])
  const attack = query(data, { side: 'attack' }, { mode: 'firstloss' })
  assert.deepEqual(attack.openings, { observed: 0, eligible: 1, unknown: 0 })
  assert.equal(attack.firstDeaths.observed, 1)
  assert.equal(attack.firstDeaths.absentEvent, 1)
  assert.deepEqual(inspectCell(attack.grid, 475, 95), { count: 1, t: 1000 })
  assert.equal(inspectCell(attack.grid, 95, 95).count, 0)
  assert.equal(query(data, { playerIds: [4] }).firstBloods.observed, 0)
  assert.equal(query(data, { team: 'Red' }).grid.observations, 1)
  data.tracks = [track(2, sample(1000))]
  const sparse = query(data)
  assert.equal(sparse.firstBloods.observed, 1)
  assert.equal(sparse.firstBloods.missingPosition, 1)
  assert.equal(sparse.firstDeaths.missingPosition, 1)
  assert.equal(sparse.grid.missingPosition, 1)
  assert.equal(total(sparse.grid), 0)
  data.events[0].at = [285, 285, 0]
  const fallback = query(data, {}, { mode: 'firstloss' })
  assert.equal(fallback.firstDeaths.eventLocations, 1)
  assert.equal(fallback.grid.eventLocations, 1)
  assert.equal(inspectCell(fallback.grid, 285, 285).count, 1)
  assert.equal(fallback.firstBloods.missingPosition, 1)
})

test('estimates, simultaneous enemies, unreported verified findings and absent evidence never promote later kills', () => {
  const data = bundle([{ ...kill(800), estimate: true }, kill(1000), kill(1000, 2, 4), kill(1100, 3, 1)])
  assert.equal(query(data).firstBloods.observed, 0)
  assert.equal(query(data).firstBloods.unknown, 1)
  data.events = [kill(1000)]
  data.rounds[0].tactics = {}
  assert.equal(query(data).firstBloods.observed, 0)
  data.rounds[0].tactics.firstKill = { t: 1000, p: 1, target: 3 }
  assert.equal(query(data).firstBloods.observed, 1)
  data.events = []
  data.provenance.layers.kill = 'partial'
  assert.equal(query(data).firstBloods.absentEvent, 0)
  assert.equal(query(data).firstBloods.unknown, 1)
})

test('plant evidence uses explicit points, owner membership, unique observations and team context', () => {
  const plant = { kind: 'plant', t: 300, p: 1, at: [95, 95, 0], viaProxy: 'Wingman' }
  const data = bundle([plant, { ...plant, t: 10300, at: undefined }], ['Red', 'Red', 'Red'])
  const s = query(data, { side: 'attack' }, { mode: 'plants' })
  assert.equal(s.grid.observations, 1)
  assert.equal(s.plants.viaProxy, 2)
  assert.equal(s.plants.missingPosition, 1)
  assert.deepEqual(s.attackPlants, { observed: 2, eligible: 3, unknown: 0 })
  assert.equal(query(data, { playerIds: [2] }).plants.observed, 0)
  data.events = [{ ...plant, p: undefined }]
  assert.equal(query(data, { team: 'red' }).plants.observed, 1)
  assert.equal(query(data, { team: 'red', playerIds: [1] }).plants.unknown, 1)
  data.events = [plant, plant]
  assert.equal(query(data).plants.observed, 0)
  data.events = [{ ...plant, p: 3 }]
  assert.equal(query(data, { side: 'attack' }).attackPlants.unknown, 1)
  data.provenance.layers.plant = 'partial'
  assert.equal(query(data, { side: 'attack' }).attackPlants.eligible, 0)
})

test('utility union counts each round once per measured cell, with no nominal or empty radius', () => {
  const smoke = { kind: 'smoke', t: 100, p: 1, radius: 100, at: [95, 95, 0] }
  const patch = { kind: 'patch', t: 200, p: 2, active: true, points: [[0, 0], [380, 0], [380, 190], [0, 190]] }
  const data = bundle([smoke, smoke, { ...smoke, radius: undefined, referenceRadius: 900 },
    { kind: 'ground', emptyPatch: true, at: [0, 0, 0], t: 130 },
    { kind: 'ground', radius: 999, at: [95, 95, 0], t: 135 },
    patch, patch, ...[{}, { active: false }, { active: true, estimate: true }, { active: true, end: 200 }]
      .map(flags => ({ ...patch, active: undefined, points: [[400, 0], [590, 0], [590, 190], [400, 190]], ...flags })),
    { ...smoke, t: 10100, end: 10400, motion: [10300, 665, 95, 0, 10400, 475, 95, 0] }], ['Red', 'Blue'])
  const { grid } = query(data, {}, { mode: 'coverage', raster: true })
  assert.deepEqual([95, 285, 475, 665].map(x => inspectCell(grid, x, 95).count), [2, 1, 0, 1])
  assert.equal(total(grid), 4)
  assert.equal(grid.raster.size, 190)
  assert.equal(grid.raster.pixels.filter((a, i) => i % 4 === 3 && a).length, 3)
  assert.equal(total(query(data, { playerIds: [2] }, { mode: 'coverage' }).grid), 2)
  assert.equal(total(query(data, {}, { mode: 'placements' }).grid), 5)
  const empty = bundle([{ kind: 'ground', t: 250, at: [0, 0, 0], emptyPatch: true }])
  for (const mode of ['placements', 'coverage']) assert.equal(total(query(empty, {}, { mode }).grid), 0)
})

test('point bins respect negative coordinates, death, revival, discontinuities and match the existing raster', () => {
  const data = bundle([kill(1000), { kind: 'revive', p: 3, t: 1300 }])
  data.tracks = [track(3, ...[900, 1000, 1100, 1200, 1300, 1400].map(t => sample(t, -1)), sample(1500, 760))]
  data.tracks[0].gaps = [1250]
  const { grid } = query(data, {}, { mode: 'positions', raster: true })
  assert.equal(grid.offGrid, 1)
  assert.equal(total(grid), 4)
  assert.equal(inspectCell(grid, 760, 95), undefined)
  assert.equal(inspectCell(grid, -1, 95).count, 4)
  assert.deepEqual(grid.raster.pixels, heatRaster([{ point: [-95, 95], count: 4 }], bounds, 185).pixels)
  assert.throws(() => gridBounds({ ...bounds, maxX: 1e12 }), RangeError)
  assert.throws(() => gridBounds({ ...bounds, minX: NaN }), RangeError)
})

test('cooperative scans abort on cancellation, replacement and an aborted signal, with one bounded buffer', () => {
  const data = bundle()
  data.tracks = [track(1, ...Array.from({ length: 10000 }, (_, t) => sample(t)))]
  const engine = new CoachingEngine(validate(data))
  const job = engine.start({}, { mode: 'positions' })
  assert.equal(job.step(0), undefined)
  const next = engine.start({ side: 'attack' })
  assert.throws(() => job.step(), { name: 'AbortError' })
  next.cancel()
  assert.throws(() => next.step(), { name: 'AbortError' })
  const controller = new AbortController()
  const pending = engine.start({}, { signal: controller.signal })
  controller.abort()
  assert.throws(() => pending.step(), { name: 'AbortError' })
  const s = engine.compute({}, { mode: 'positions', raster: true })
  assert.equal(total(s.grid), 10000)
  assert.ok(engine.scratchBytes <= 4 * 1024 ** 2)
  assert.equal(s.grid.raster.width, 480)
  assert.equal(engine.compute({}, { mode: 'positions', raster: true }), s)
  assert.notEqual(engine.compute({}, { mode: 'positions', raster: true, generation: 2 }), s)
})

for (const dt of [0, 1, 5000, 5001]) {
  test('trade delay ' + dt + ' ms uses an open start and inclusive five-second end', () => {
    const data = bundle([kill(1000), kill(1000 + dt, 4, 1)])
    const { trades } = query(data, { playerIds: [3] })
    const accepted = dt > 0 && dt <= 5000
    assert.equal(trades.replies, Number(accepted))
    assert.equal(trades.losses[0].delayMs, accepted ? dt : undefined)
    if (accepted) {
      assert.equal(trades.losses[0].source, 'derived')
      assert.equal(trades.losses[0].responder, 4)
      assert.equal(rate(trades.rate), 1)
    }
    if (dt === 5001) assert.equal(trades.noReply, 1)
  })
}

test('unknown coverage, censored streams and round ends never turn into failed replies', () => {
  const data = bundle([kill(1000)])
  const trades = opts => query(data, {}, opts).trades
  assert.equal(trades().noReply, 1)
  assert.equal(trades({ killObservedThrough: 5999 }).missingObservationWindow, 1)
  assert.equal(trades({ killObservedThrough: 6000 }).noReply, 1)
  data.rounds[0].post = 5999
  assert.equal(trades().missingObservationWindow, 1)
  assert.equal(trades().noReply, 0)
  assert.equal(rate(trades().rate), undefined)
  data.rounds[0].post = 9000
  data.provenance.layers.kill = 'partial'
  assert.equal(trades().noReply, 0)
  data.events.push(kill(2000, 4, 1))
  assert.equal(trades().replies, 1)
  assert.equal(trades().rate.eligible, 0)
  assert.equal(trades({ killObservedThrough: 1999 }).replies, 0)
})

test('a partial life stream blocks derived replies from the first unresolved return', () => {
  const data = bundle([kill(1000),kill(1200,4,1)])
  data.provenance.diagnostics.unknownRevive = 1
  const missing = query(data).trades
  assert.equal(missing.replies,0)
  assert.equal(missing.rate.eligible,0)
  data.events.push({ t:1600, kind:'revive' })
  assert.equal(query(data).trades.replies,1)
  data.events = [{ t:900, kind:'revive' },...data.events.slice(0,-1)]
  assert.equal(query(data).trades.replies,0)
  data.events[0].p=2
  data.provenance.diagnostics = { unknownReviver:1 }
  assert.equal(query(data).trades.replies,1)
})

test('life breaks, self, friendly, estimated, ambiguous and cross-round chains fail closed', () => {
  const a = kill(1000), b = kill(1400, 4, 1)
  for (const events of [
    [kill(1000, 1, 1), b], [kill(1000, 1, 2), b], [a, kill(1200, 2, 1)], [a, kill(1200, 1, 1)],
    [a, kill(1200, 3, 1)], [a, { ...b, estimate: true }], [{ ...a, estimate: true }, b],
    [a, { kind: 'revive', p: 3, t: 1100 }, b], [a, { kind: 'revive', p: 1, t: 1100 }, b],
    [a, kill(1000, 1, 4), b], [a, kill(1000, 2, 3), b],
    [a, kill(1100, 2, 4), { kind: 'revive', p: 4, t: 1250 }, b],
    [kill(8900), kill(10100, 4, 1)],
  ]) assert.equal(query(bundle(events, ['Red', 'Red'])).trades.replies, 0)
  const data = bundle([a, b])
  data.states = [{ p: 1, t: 1200, temporary: 'down' }]
  assert.equal(query(data).trades.replies, 0)
  data.states = []
  data.players[2].team = null
  assert.equal(query(data).trades.replies, 0)
})

test('unique latest prior loss, duplicate rows, verified omissions and unresolved reported intervals', () => {
  const data = bundle([kill(1000), kill(1000), kill(1500, 1, 4), kill(1700, 5, 1), kill(1700, 5, 1)])
  data.players.push({ id: 5, team: 'Blue', agent: null, label: 'private' })
  const trades = () => query(data).trades
  assert.equal(trades().replies, 1)
  assert.equal(trades().losses.find(l => l.status === 'reply').victim, 4)
  data.rounds[0].tactics = {}
  assert.equal(trades().replies, 0)
  data.events[3].tradeMs = 200
  assert.equal(trades().losses.find(l => l.status === 'reply').source, 'reported')
  data.events[3].tradeMs = 700
  assert.equal(trades().losses.find(l => l.status === 'reply').victim, 3)
  data.events[3].tradeMs = 300
  assert.equal(trades().replies, 0)
  assert.deepEqual(trades().reportedWithoutLink, [{ round: 1, t: 1700, responder: 5, delayMs: 300 }])
})

test('facing follows the shortest arc, ignores held yaw and stops at cuts, gaps, teleports and death', () => {
  const data = bundle()
  const pair = [sample(100, 0, 0, 350, 4), sample(500, 50, 0, 10, 8)]
  const target = track(3, sample(100, -100, -1), sample(500, -100, -1))
  data.tracks = [track(1, ...pair), target]
  const replay = () => new Replay(validate(data))
  assert.equal(facing(replay(), 1, 300).yaw, 0)
  assert.equal(facing(replay(), 1, 300).pitch, 6)
  assert.equal(facing(replay(), 1, 300).ageMs, 200)
  assert.equal(facing(replay(), 1, 300, 499), undefined)
  assert.equal(facing(replay(), 1, 600), undefined)
  assert.equal(reading(replay(), 1, 600).source, 'held')
  assert.equal(reading(replay(), 1, 1751), undefined)
  data.tracks[0].samples[4] = 179
  const angle = relativeBearing(replay(), 1, 3, 100)
  assert.ok(angle > 1 && angle < 2)
  data.tracks[0].cuts = [500]
  assert.equal(facing(replay(), 1, 300), undefined)
  data.tracks[0].gaps = [200]
  for (const t of [200, 499]) assert.equal(reading(replay(), 1, t), undefined)
  assert.equal(facing(replay(), 1, 500).yaw, 10)
  for (const [dt, dx] of [[50, 500], [500, 1600], [1251, 10]]) {
    data.tracks[0] = track(1, sample(100), sample(100 + dt, 95 + dx))
    assert.equal(facing(replay(), 1, 110), undefined)
  }
  data.tracks[0] = track(1, sample(100), sample(300), sample(400), sample(500))
  data.events = [kill(300, 3, 1), { kind: 'revive', p: 1, t: 500 }]
  const r = replay()
  assert.equal(facing(r, 1, 500).pitch, undefined)
  assert.equal(facing(r, 1, 400), undefined)
  assert.equal(facing(r, 1, 300).source, 'sample')
  assert.equal(facing(r, 1, 100).source, 'sample')
  data.tracks[1] = track(3, sample(100))
  assert.equal(relativeBearing(replay(), 1, 3, 100), undefined)
})

const gun = (displayName, type, cost) => ({ displayName, category: 'EEquippableCategory::' + type, shopData: { cost } })
const weapons = [gun('Vandal', 'Rifle', 2900), gun('Classic', 'Sidearm', 0), gun('Ghost', 'Sidearm', 500)]
const gear = [{ displayName: 'Light Armor', shopData: { cost: 400 } }]
const catalogs = { weapons, gear }
test('equipment uses common complete prices, preserves zero, withholds missing slots and invalidates by catalogue', () => {
  const data = bundle()
  data.rounds[0].loadouts = data.players.map(({ id: p }) => ({ p, primary: p < 3 ? 'Vandal' : null,
    sidearm: 'Classic', armorType: p < 3 ? 'Light' : null }))
  const engine = new CoachingEngine(validate(data))
  const get = options => engine.compute({}, options).economy[0]
  assert.equal(get().Red.gap, undefined)
  assert.equal(get().Red.equipmentStatus, 'missingCatalog')
  assert.equal(get(catalogs).Red.equipmentStatus, 'known')
  assert.equal(get(catalogs).Red.gap, 6600)
  assert.equal(get(catalogs).Blue.gap, -6600)
  assert.equal(get(catalogs).Red.equipment.buy, 'full')
  assert.equal(get(catalogs).Blue.equipment.total, 0)
  assert.equal(get({ weapons }).Blue.gap, undefined)
  assert.equal(get({ weapons }).Red.equipment, undefined)
  assert.equal(get({ weapons }).Red.equipmentStatus, 'unpricedOrIncomplete')
  assert.equal(get({ gear, weapons: weapons.slice(1) }).Red.gap, undefined)
  data.rounds[0].loadouts.pop()
  assert.equal(query(data, {}, catalogs).economy[0].Blue.equipmentStatus, 'incompleteLoadout')
  assert.equal(query(data, {}, catalogs).economy[0].Red.gap, undefined)
  assert.doesNotMatch(JSON.stringify(query(data, {}, catalogs)), /payer|spend|casts|purchase/i)
})

test('stable-team streaks include filtered losses, expire at gaps and awards, and track separate phase runs', () => {
  const data = bundle([], ['Red', 'Red', 'Blue', 'Blue', 'Red', 'Blue'])
  const selected = () => query(data, { rounds: [1, 3, 5, 6], team: 'Red' })
  assert.equal(selected().economy[1].Red.streak.length, 1)
  data.rounds[1].winner = 'Red'
  data.rounds[0].winner = 'Blue'
  data.rounds[2].winner = 'Red'
  const [, half, overtime] = selected().economy
  assert.equal(half.reset, 'halftime')
  assert.equal(half.Red.streak.length, 2)
  assert.equal(half.Red.phaseStreak.length, 1)
  assert.equal(overtime.reset, 'overtime')
  assert.equal(selected().economy.at(-1).reset, 'overtime')
  data.rounds[2].scoreAward = true
  data.rounds[4].winner = undefined
  assert.equal(selected().wins.eligible, 2)
  assert.equal(selected().economy[1].Red.streak, undefined)
  assert.equal(selected().economy[2].Red.streak, undefined)
  data.rounds[4].winner = 'Blue'
  data.rounds[5].sourceNumber = 9
  assert.equal(selected().economy.at(-1).Blue.streak.length, 1)
})

test('held points and credits survive explicit zero, expire across sides, and never imply ability activation', () => {
  const data = bundle([], ['Red', 'Red', 'Blue', 'Blue', 'Red'])
  data.states = [{ p: 1, t: 0, credits: 0, ult: 4, ultReady: true }, { p: 2, t: 80, ult: 2 },
    { p: 1, t: 100, ult: 0 }, { p: 1, t: 101, ult: 1 }, { p: 1, t: 10100, ult: 2 },
    { p: 1, t: 10100, ultReady: false }, { p: 1, t: 20000, ult: 3 }]
  const [r, s, h, , ot] = query(data, { team: 'Red' }).economy
  assert.equal(r.members[0].credits.value, 0)
  assert.equal(r.members[0].ult.value, 0)
  assert.equal(r.members[0].ready, undefined)
  assert.equal(r.Red.heldPoints, 2)
  assert.equal(r.Blue.heldPoints, undefined)
  assert.equal(s.Red.heldPoints, 4)
  assert.equal(s.members[0].ready.value, false)
  assert.equal(s.members[1].ageMs, 10020)
  assert.equal(h.members[0].ult.value, 3)
  assert.equal(h.members[0].credits, undefined)
  assert.equal(h.Red.heldPoints, undefined)
  assert.equal(ot.members[0].ult, undefined)
  assert.doesNotMatch(JSON.stringify(s), /active|activation|casts|spend/i)
  delete data.rounds[1].live
  assert.equal(query(data).economy[1].members.length, 0)
})

test('bilingual labels, bounded anonymous JSON, compatible comparisons and unsupported denominators', () => {
  const data = bundle([kill(1000)])
  const s = query(data, { side: 'attack', playerIds: [1] })
  assert.match(coachingAria('ko', s), /선취킬 위치/)
  assert.match(coachingAria('en', s), /Opening kill locations/)
  assert.equal(coachingText('ko', 'eligibleRounds', 2, 5), '집계 가능한 라운드 5개 중 2개')
  assert.equal(coachingText('en', 'replyAfter', 5000), 'Reply after 5000 ms')
  for (const [key, pair] of Object.entries(coachingMessages)) {
    assert.ok(pair.every(Boolean))
    if (messages[key]) assert.deepEqual(messages[key], pair)
  }
  for (const value of [s.exportObject, pinComparison(s)]) {
    const json = JSON.stringify(value)
    assert.doesNotMatch(json, /private|player|manifest|label|map|eventId|source|agent|weapon|victim|killer|playerIds/i)
    assert.ok(json.length < 32768)
  }
  assert.equal(s.exportObject.scope.individual, true)
  const a = pinComparison(s), b = pinComparison(s)
  a.metrics.wins = { observed: 3, eligible: 6, unknown: 0 }
  b.metrics.wins = { observed: 4, eligible: 5, unknown: 0 }
  assert.equal(Math.round(difference(a, b, 'wins')), 30)
  assert.equal(difference(a, b, 'tradeReplies'), undefined)
  b.scope.side = 'defense'
  assert.equal(difference(a, b, 'wins'), undefined)
})

test('per-round pricing matches the full viewer classifier with inventory or legacy held equipment', () => {
  for (const legacy of [true, false]) {
    const data = bundle([], ['Red', 'Red', 'Blue', 'Blue', 'Red', 'Blue'])
    for (const r of data.rounds) {
      if (legacy) {
        for (const { id: p } of data.players) {
          data.states.push({ t: r.start, p, armorType: null, armor: 0, weapon: 'Classic' })
        }
      } else {
        r.loadouts = data.players.map(({ id: p }) => ({ p, primary: null, sidearm: 'Classic', armorType: null }))
      }
    }
    const prices = matchEconomy(data, weapons, gear)
    for (const [i, row] of query(data, {}, catalogs).economy.entries()) {
      assert.deepEqual(row.Red.equipment, prices[i].Red)
      assert.deepEqual(row.Blue.equipment, prices[i].Blue)
    }
  }
})

test('a conflicting shooter cannot claim an opener or link a trade and an incapacitated responder cannot reply', () => {
  const data = bundle([kill(1000), kill(1000, 2, 3), kill(1300, 4, 1)])
  assert.equal(query(data).firstBloods.observed, 0)
  assert.equal(query(data).trades.replies, 0)
  data.events.splice(1, 1)
  data.states = [{ t: 600, p: 4, temporary: 'down' }]
  assert.equal(query(data).trades.replies, 0)
  data.states.push({ t: 900, p: 4, hp: 100 })
  assert.equal(query(data).trades.replies, 1)
})

test('fight review reports world-space separation, withholding victim yaw and bearing for event-only positions', () => {
  const data = bundle([{ ...kill(1000), at: [95, 395, 400] }])
  const fight = () => query(data).trades.losses[0].fight
  assert.equal(fight().meters, 3.8)
  assert.equal(fight().killerOffset, 0)
  assert.equal(fight().victimOffset, -180)
  data.tracks = [track(1, sample(1000))]
  assert.equal(fight().meters, 5)
  assert.equal(fight().to, undefined)
  assert.equal(fight().killerOffset, undefined)
  assert.equal(fight().victimOffset, undefined)
  assert.equal(fight().eventLocation.z, 400)
})

test('off-grid geometry and motion-only vertices remain measurable without sweeping between observations', () => {
  const data = bundle([{ kind: 'smoke', t: 100, end: 400, radius: 30,
    motion: [200, 95, 95, 0, 300, 665, 95, 0, 400, 285, 95, 0] },
  { kind: 'smoke', radius: 20, at: [665, 95, 0], t: 250 },
  { kind: 'smoke', radius: 300, at: [2000, 2000, 0], t: 500 }])
  const grid = query(data, {}, { mode: 'coverage' }).grid
  assert.equal(grid.offGrid, 1)
  assert.equal(total(grid), 2)
  assert.equal(inspectCell(grid, 665, 95).t, 250)
  assert.equal(inspectCell(grid, 285, 95).count, 0)
  assert.equal(inspectCell(grid, 475, 95).count, 0)
})

test('closed hulls include cell centers on the edge and degenerate or self-crossing rings are omitted', () => {
  const patch = points => ({ kind: 'patch', t: 100, active: true, points })
  const data = bundle([patch([[95, 95], [285, 95], [285, 285], [95, 95]]),
    patch([[0, 0], [190, 190], [380, 380]]),
    patch([[0, 0], [380, 380], [380, 0], [0, 570]])])
  const { grid } = query(data, {}, { mode: 'coverage' })
  assert.equal(total(grid), 3)
  assert.equal(grid.missingGeometry, 2)
})

test('friendly and self losses leave a checked round without an enemy opener', () => {
  const data = bundle([kill(1000, 1, 2), kill(1100, 3, 3)])
  const s = query(data)
  assert.equal(s.firstBloods.absentEvent, 1)
  assert.equal(s.firstDeaths.unknown, 0)
  assert.equal(s.openings.eligible, 0)
})

test('the exact-seek key covers mode, bounds and observation limits while keeping property order stable', () => {
  const replay = new Replay(validate(bundle()))
  const key = options => makeCoachingCacheKey(replay, {}, options)
  assert.notEqual(key({ bounds }), key({ bounds, mode: 'coverage' }))
  assert.notEqual(key({ bounds }), key({ bounds: { ...bounds, minX: -380 } }))
  assert.notEqual(key({}), key({ killObservedThrough: 50 }))
  assert.equal(key({ bounds }), key({ bounds: { maxY: 760, maxX: 760, minY: -190, minX: -190 } }))
})

test('trade cache changes scope without changing the proven chain and drops censored or hidden observations', () => {
  const data = bundle([kill(1000), kill(2000, 4, 1)])
  const engine = new CoachingEngine(validate(data))
  const a = engine.compute().trades.losses[0]
  assert.equal(a.delayMs, 1000)
  assert.equal(engine.compute({ playerIds: [3] }).trades.losses[0], a)
  assert.equal(engine.compute({ playerIds: [4] }).trades.losses.length, 0)
  assert.equal(engine.compute({}, { killObservedThrough: 1999 }).trades.replies, 0)
  assert.equal(engine.compute({}, { hideWinners: true, playhead: 9000 }).trades.replies, 1)
  assert.equal(engine.compute({}, { hideWinners: true, playhead: 8999 }).trades.losses.length, 0)
})

test('same-tick loss and return avoid assigning a heading to an ambiguous life', () => {
  const data = bundle([kill(1000), { kind: 'revive', p: 3, t: 1000 }])
  assert.equal(facing(new Replay(validate(data)), 3, 1000), undefined)
  assert.equal(query(data).firstDeaths.missingPosition, 1)
})
