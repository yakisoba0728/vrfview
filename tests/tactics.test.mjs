import test from 'node:test'
import { assertSeeks, player as at } from './seeks.mjs'
import assert from 'node:assert/strict'
import { heatmap, Replay } from '../dist/playback.js'
import { defuseFraction } from '../dist/spike.js'
import { validate } from '../dist/model.js'
import { boundsOf } from '../dist/geometry.js'
import { density, landmarks } from '../dist/terrain.js'

const kill = (t, p, target, extra = {}) => ({ t, kind: 'kill', p, target, ...extra })
const damage = (t, p, target, amount, lethal = true) => ({ t, kind: 'damage', p, target, amount, lethal })
const revive = (t, p) => ({ t, kind: 'revive', p })
const players = Array.from({ length: 10 }, (_, i) =>
  ({ id: i + 1, label: 'Test ' + i, team: i < 5 ? 'Red' : 'Blue', agent: null }))
const rounds = [
  { number: 1, start: 100, live: 300, post: 11000, end: 12000, attack: 'Red', winner: 'Red' },
  { number: 2, start: 15000, live: 15500, post: 25000, end: 26000, attack: 'Blue', winner: 'Blue' },
]
const contiguous = [rounds[0], { ...rounds[1], start: rounds[0].end }]
const tracks = players.map(({ id }) => ({ p: id, samples: Array.from({ length: 26 }, (_, i) =>
  [i * 1000 + 100, id * 300, id * 400, id * 1200, 0, 0]).flat() }))
function replay(events, extra) {
  return new Replay(validate({
    format: 'vrfview', version: 1, map: { name: 'Test' }, players, rounds, tracks, events, states: [],
    provenance: { source: 'fixture', build: null, vrfkitVersion: null, redacted: true, manifest: {},
      layers: { damage: 'present', kill: 'present' }, counts: {}, diagnostics: {}, notes: [] }, ...extra,
  }))
}
const tags = (m, e, i = 0) => m.analysis[i].kills.get(e) ?? {}

test('overlapping utility and combat intervals preserve source order on mixed seeks', () => {
  const rows = [{ kind: 'smoke', t: 125, end: 4000 }, { kind: 'ultimate', t: 300, end: 940, p: 2 },
    { kind: 'blind', t: 300, end: 330, p: 1, target: 2 }, { kind: 'ability', t: 300, p: 3 },
    ...Array.from({ length: 200 }, (_, i) => ({ kind: 'shot', t: 300 + 3 * i, p: 1 })),
    damage(915, 1, 6, 19, false), kill(940, 1, 6), { kind: 'trap', t: 1100, end: 1100 }]
  const game = replay(rows)
  const ms = { shot: 160, damage: 540, kill: 1900 }
  const cases = [124, 125, 300, 329, 330, 459, 460, 914, 915, 939, 940, 1049, 1050, 1100, 1455, 2840, 3999, 4000]
  for (const t of [...cases, ...cases.toReversed(), 15000, 300, 940]) {
    const frame = game.frame(t)
    assert.deepEqual(frame.effects, rows.filter(e => !ms[e.kind] && e.t <= t && t < (e.end ?? e.t + 750)))
    assert.deepEqual(frame.flashes, rows.filter(e => e.t <= t && t - e.t < ms[e.kind]))
    assert.equal(frame.players[1].blind, t >= 300 && t < 330)
    assert.equal(frame.players[1].ultimateActive, t >= 300 && t < 940)
  }
})

test('contact timestamps obey the same endpoint rule as their owning round', () => {
  const withContact = r => ({ ...r, tactics: { firstHit: { t: r.end, p: 1, target: 6 } } })
  assert.throws(() => replay([], { rounds: [withContact(rounds[0]), rounds[1]] }), /first contact/)
  assert.doesNotThrow(() => replay([], { rounds: [rounds[0], withContact(rounds[1])] }))
})

test('map landmarks and fit exclude swaps, gaps and post-death outliers outside the current interval', () => {
  const setup = [{ number: 1, start: 0, end: 500, attack: 'Red' }, { number: 2, start: 500, end: 1700, attack: 'Blue' },
    { number: 3, start: 2200, end: 3000, attack: 'Blue' }]
  const sample = (t, x) => [t, x, 0, 0, 0, 0]
  const track = { p: 1, samples: [sample(0, 10), sample(500, 1200), sample(1400, 1250), sample(1600, 50000), sample(1800, 40000)].flat() }
  const match = replay([kill(1500, 6, 1), { t: 1800, kind: 'plant', site: 'A', at: [10000, 0, 0] }], { rounds: setup, tracks: [track] })
  const results = landmarks(match)
  assert.equal(results.length, 2)
  assert.equal(results.find(r => r.kind === 'attack').point[0], 10)
  assert.ok(results.find(r => r.kind === 'defend').point[0] >= 1200)
  assert.equal(boundsOf(match).maxX, 1700)
  const empty = replay([], { rounds: setup, tracks: [{ p: 1, samples: sample(1900, 50000) }] })
  assert.equal(boundsOf(empty).maxX, 450)
  assert.equal(density(empty, boundsOf(empty)).middleZ, 0)
})

test('interpolation stops at the last living sample, including an exact death tick', () => {
  for (const exact of [false, true]) {
    const death = kill(1050, 6, 1), delayed = kill(1100, 1, 7)
    const sample = (t, x) => [t, x, 0, 0, 0, 0]
    const m = replay([death, delayed, revive(1250, 1)], { tracks: [{ p: 1,
      samples: [sample(1000, 0), exact ? sample(1050, 30) : [], sample(1100, 200), sample(1250, 300)].flat() }] })
    assert.deepEqual([1025, 1100, 1050, 1025, 1250, 1100].map(t => at(m, t).pose.x),
      exact ? [15, 30, 30, 15, 300, 30] : [0, 0, 0, 0, 300, 0])
    assert.equal(m.engagement(delayed).from, undefined)
    assert.equal(m.pose(1, 1100), undefined)
    assert.equal(m.engagement(death).to[0], exact ? 30 : 0)
    const seen = []
    m.forEachPosition((p, r, x) => seen.push(x))
    assert.deepEqual(seen, exact ? [0, 30, 300] : [0, 300])
  }
})

test('kill totals and heat use distinct credits while raw death markers stay navigable', () => {
  const m = replay([kill(300, 2, 2, { weapon: 'Spike' }), kill(400, 1, 3), kill(410, undefined, 4),
    kill(500, 1, 6), kill(600, 1, 6), revive(1000, 6), kill(1200, 1, 6), kill(1400, 1)])
  const count = mode => heatmap(m, rounds[0], { mode, all: false, who: 'all' }).reduce((n, b) => n + b.count, 0)
  assert.equal(m.killList.length, 7)
  assert.equal(m.lives.credited.size, 2)
  assert.equal(count('kills'), 2)
  assert.equal(count('deaths'), 5)
  assertSeeks(m, [[1500, 1, { kills: 2, roundKills: 2 }]])
})

test('estimated combat never ends or resets a life and does not consume a measured death', () => {
  const m = replay([{ t: 400, p: 1, kind: 'shot', estimate: true }, kill(400, 1, 6, { estimate: true }),
    kill(401, 1, 6), { ...revive(500, 6), estimate: true }], { states: [{ p: 6, t: 310, weapon: 'Vandal' }] })
  assert.deepEqual([400, 500, 401, 400].map(t => at(m, t, 6).deadAt), [undefined, 401, 401, undefined])
  assert.equal(m.frame(400).flashes[0].kind, 'shot')
  assert.equal(m.frame(400).feed.length, 0)
  assertSeeks(m, [[500, 6, { weapon: 'Vandal' }], [500, 1, { kills: 1, roundKills: 1 }]])
})

test('a tied return affects only its victim and determines next-round equipment resets', () => {
  const states = [6, 7].map(p => ({ t: 500, p, weapon: 'Ghost' }))
  const m = replay([kill(300, 1, 6), kill(500, 1, 6), revive(500, 7), kill(500, 2, 7), revive(500, 6)], {
    states, rounds: contiguous,
  })
  assertSeeks(m, [
    [15000, 6, { weapon: undefined }], [15000, 7, { weapon: 'Ghost' }], [500, 7, { deadAt: undefined }],
    [500, 6, { deadAt: 500 }], [499, 6, { deadAt: 300 }], [500, 1, { roundKills: 2 }], [500, 2, { roundKills: 1 }],
  ])
})

test('temporary life changes keep only health readings from the current life', () => {
  const m = replay([], { states: [
    { t: 200, p: 1, hp: 82, overheal: 20 },
    { t: 500, p: 1, temporary: 'down' },
    { t: 900, p: 1, temporary: null },
    { t: 1000, p: 1, hp: 45 },
    { t: 1200, p: 1, hp: 100, overheal: 0 },
    { t: 1200, p: 1, temporary: 'instant' },
  ] })
  assertSeeks(m, [
    [900, 1, { hp: undefined }], [500, 1, { overheal: undefined }], [1200, 1, { hp: 100, overheal: 0 }],
    [200, 1, { hp: 82 }],
  ])
})

test('a self-attributed Spike explosion ends the life without increasing scoreboard deaths', () => {
  const m = replay([kill(10200, 1, 1, { weapon: 'Spike' }), kill(10200, 2, 2, { weapon: 'Raze' }),
    kill(16300, 6, 1, { weapon: 'Vandal' })])
  assertSeeks(m, [
    [10200, 1, { deadAt: 10200, deaths: 0 }], [10200, 2, { deaths: 1 }], [16300, 1, { deaths: 1 }],
    [10200, 1, { kills: 0, deaths: 0 }],
  ])
})

test('first blood and trades require attributed opponents in the same live round, strictly within (0, 5s]', () => {
  for (const dt of [0, 1, 4999, 5000, 5001]) {
    const first = kill(400, 1, 6), trade = kill(400 + dt, 7, 1)
    const match = replay([first, trade])
    assert.equal(!!tags(match, first).first, dt !== 0)
    assert.equal(tags(match, trade).trade, dt > 0 && dt <= 5000 ? dt : undefined)
    assert.equal(tags(match, trade).first, undefined)
  }
  const unknown = kill(400, undefined, 6), next = kill(800, 1, 7)
  assert.equal(tags(replay([unknown, next]), next).first, undefined)
  const before = kill(600, 1, 6), after = kill(1900, 7, 1)
  for (const list of [[kill(600, 1, 2), after], [kill(600, 1, 1), revive(1200, 1), after],
    [before, kill(1000, 8, 1), revive(1300, 1), after], [kill(600, 1, 6), revive(900, 6), kill(1800, 6, 1)]]) {
    assert.equal(tags(replay(list), list.at(-1)).trade, undefined)
  }
  const late = kill(11100, 7, 1), second = kill(15500, 7, 1)
  const match = replay([kill(200, 1, 7), kill(10700, 1, 6), late, second])
  assert.deepEqual(tags(match, late), {})
  assert.equal(tags(match, second, 1).first, true)
  assert.equal(tags(match, second, 1).trade, undefined)
})

test('multi-kills and ACE count different targets and respect revives and resets', () => {
  const events = [6, 7, 8, 9, 10].map((id, i) => kill(400 + i * 500, 1, id))
  const match = replay(events)
  assert.deepEqual(events.map(e => tags(match, e).multi), [undefined, 2, 3, 4, 'ace'])
  assertSeeks(match, [[2400, 1, { roundKills: 5 }], [899, 1, { roundKills: 1 }], [15000, 1, { roundKills: 0 }]])
  const repeated = [events[0], revive(410, 6), kill(430, 1, 6), ...events.slice(1)]
  const extra = replay(repeated)
  assert.equal(tags(extra, repeated.at(-2)).multi, 5)
  assert.equal(tags(extra, repeated.at(-1)).multi, 'ace')
  assertSeeks(extra, [
    [429, 6, { death: undefined }], [430, 6, { death: repeated[2] }], [400, 6, { death: repeated[0] }],
    [15000, 6, { death: undefined }],
  ])
})

test('clutches start on real last-survivor transitions, group simultaneous deaths and use the recorded result', () => {
  const events = [kill(400, 6, 2), kill(900, 7, 3), kill(2000, 6, 4), kill(3000, 6, 5),
    kill(3000, 1, 7), kill(4000, 1, 6), kill(4200, 1, 8), kill(4600, 1, 9)]
  const match = replay(events)
  assert.deepEqual(match.analysis[0].clutches.map(c => [c.p, c.t, c.against, c.won]),
    [[1, 3000, 4, true], [10, 4600, 1, false]])
  assertSeeks(match, [
    [2999, 1, { clutch: undefined }], [3000, 1, { clutch: 4 }], [4500, 1, { clutch: 4 }],
    [15000, 1, { clutch: undefined }],
  ])
  const reset = replay([...events, revive(5000, 2), kill(5800, 10, 2)])
  assertSeeks(reset, [[5000, 1, { clutch: undefined }], [5800, 1, { clutch: 1 }]])
  assert.equal(reset.analysis[0].clutches[0].won, undefined)
  const none = replay(events, { rounds: [{ ...rounds[0], winner: undefined }] })
  assert.ok(none.analysis[0].clutches.every(c => c.won === undefined))
  for (const award of [{ scoreAward: true }, { hasPlayedResult: false }, { result: 'surrendered' }]) {
    const r = { ...rounds[0], ...award }
    for (const tactics of [undefined, { clutches: [{ t: 3000, p: 1, against: 4, end: 4600, won: true }] }]) {
      const awarded = replay(events, { rounds: [{ ...r, tactics }] })
      assert.equal(awarded.rounds[0].score.Red, 1)
      assert.ok(awarded.analysis[0].clutches.length)
      assert.ok(awarded.analysis[0].clutches.every(c => c.won === undefined))
    }
  }
  assert.equal(replay([kill(330, 1), ...events]).analysis[0].clutches.length, 0)
  assert.equal(replay(events, { tracks: tracks.slice(1) }).analysis[0].clutches.length, 0)
  assert.equal(replay(events, { players: players.map(p => p.id === 1 ? { ...p, team: null } : p) })
    .analysis[0].clutches.length, 0)
})

test('engagement distances use fresh 3D centimetre positions and only unique same-actor lethal damage is attached', () => {
  const death = kill(1400, 1, 6, { weapon: 'Vandal' })
  const hit = damage(1414, 1, 6, 126.5)
  const match = replay([damage(1000, 1, 6, 44, false), death, hit, damage(1500, 1, 2, 17, false)])
  assert.equal(match.engagement(death).meters, 65)
  assert.equal(match.engagement(death).damage, 126.5)
  assertSeeks(match, [
    [1000, 1, { roundDamage: 44 }], [1400, 1, { roundDamage: 44 }], [2400, 1, { roundDamage: 170.5 }],
    [15000, 1, { roundDamage: 0 }],
  ])
  for (const list of [[death, hit, { ...hit }], [death, damage(1414, 3, 6, 10)], [death, damage(1501, 1, 6, 111)],
    [death, { ...hit, lethal: false }], [death, { ...hit, weapon: 'Operator' }]]) {
    assert.equal(replay(list).engagement(death).damage, undefined)
  }
  const stale = replay([death], { tracks: tracks.map(tr => tr.p === 1 ? { ...tr, samples: tr.samples.slice(0, 6) } : tr) })
  assert.equal(stale.engagement(death).meters, undefined)
  const noDamage = replay([death], { provenance: { ...match.data.provenance, layers: { damage: 'unavailable' } } })
  assert.equal(at(noDamage, 2000).roundDamage, undefined)
})

test('playback skips gaps and indexes only in-round events, including the last seek position', () => {
  const one = kill(450, 1, 6), two = kill(15500, 8, 4), last = kill(26000, 1, 7)
  const match = replay([kill(99, 1, 2), one, { t: 2000, kind: 'plant' },
    kill(12000, 2, 9), kill(12800, 4, 10), two, last, kill(26200, 6, 2)])
  assert.deepEqual(match.kills, [[one], [two, last]])
  assert.equal(match.nextKill(100), one)
  assert.equal(match.nextKill(450), two)
  assert.equal(match.nextKill(26000), undefined)
  assert.equal(match.plants[0].t, 2000)
  assert.equal(match.plants[1], undefined)
  assert.equal(match.advance(11990, 30, false), 15020)
  assert.equal(match.advance(15020, -30, false), 11990)
  assert.equal(match.advance(100, -5, true), 11995)
  assert.equal(match.advance(110, -11910, true), 100)
  assert.equal(match.advance(26000, 30, false), 26000)
  assert.equal(match.frame(26000).feed[0], last)
  assert.equal(at(match, 15001, 4).kills, 0)
})

test('backwards seeking restores sparse state and bounds Spike, utility, ultimate and pose evidence', () => {
  const states = [{ t: 100, p: 1, weapon: 'Vandal', hp: 63, armor: 23, armorType: 'Light', ultReady: true },
    { t: 800, p: 1, weapon: null, hp: 0, armor: null, armorType: null, ultReady: false },
    { t: 1000, p: 1, hp: 100, weapon: 'Ghost' }]
  const match = replay([{ t: 120, kind: 'carry', p: 1 }, { t: 500, kind: 'ultimate', p: 1, end: 18000 },
    { t: 600, kind: 'smoke', p: 2, end: 16000, at: [1, 2, 3] }, kill(800, 8, 1),
    { t: 800, kind: 'drop', at: [0, 0, 0] }, revive(1000, 1)], { states })
  assert.equal(at(match, 15010).ultimateActive, false)
  assert.equal(match.frame(15010).spike, undefined)
  assert.equal(match.frame(15010).effects.length, 0)
  assertSeeks(match, [[1100, 1, { weapon: 'Ghost' }], [900, 1, { deadAt: 800, armor: null, weapon: null }]])
  const restored = at(match, 700)
  assert.equal(restored.hp, 63)
  assert.equal(restored.armorType, 'Light')
  assert.ok(restored.ultimateActive && restored.ultReady && restored.carrier)
  assert.equal(match.frame(700).effects.length, 2)
  assert.equal(at(match, 15010).pose, undefined)
})

test('life resets expire old HP and equipment before new writes and bound motion on both sides of a revive', () => {
  const states = [
    { t: 100, p: 1, weapon: 'Ghost', armorType: 'Plasma', hp: 43, overheal: 22, armor: 9, regenPool: 31, ult: 7, ultReady: true },
    { t: 100, p: 2, weapon: 'Vandal', armorType: 'Light', hp: 70, armor: 23, credits: 700 },
    { t: 100, p: 3, weapon: 'Vandal', armorType: 'Light', hp: 70, armor: 23, credits: 700 },
    { t: 200, p: 1, armorType: 'Heavy', ult: 1 },
    { t: 800, p: 1, hp: 0 },
    { t: 1000, p: 1, hp: 100, weapon: 'Classic' },
  ]
  const match = replay([kill(800, 8, 1), revive(1000, 1), kill(1200, 9, 2)], {
    states, rounds: contiguous,
  })
  const restored = at(match, 1000)
  assert.equal(restored.pose, undefined)
  assert.ok(at(match, 1100).pose)
  assert.equal(restored.overheal, undefined)
  assert.equal(restored.armorType, undefined)
  assert.equal(restored.hp, 100)
  assert.equal(restored.weapon, 'Classic')
  for (const value of ['armor', 'regenPool', 'ultReady']) assert.equal(at(match, 200)[value], undefined)
  assert.equal(at(match, 199).regenPool, 31)
  const returned = at(match, 15000, 2)
  for (const value of ['deadAt', 'armorType', 'armor', 'hp', 'weapon']) assert.equal(returned[value], undefined)
  assert.equal(returned.credits, 700)
  assertSeeks(match, [[15000, 3, { armor: 23, hp: undefined }], [199, 1, { overheal: 22 }]])
})

test('a live Plasma reserve expires on revive before new same-tick measurements', () => {
  for (const replace of [true, false]) {
    const fresh = { p: 1, t: 1000, armorType: 'Plasma', armor: 11, regenPool: 0 }
    const states = [{ ...fresh, t: 150, armor: 9, regenPool: 31 }, ...replace ? [fresh] : []]
    const m = replay([kill(800, 6, 1), revive(1000, 1)], { states })
    for (const t of [1001, 999, 1000, 799, 1001, 999]) {
      const { armorType, armor, regenPool, deadAt } = at(m, t)
      assert.deepEqual([armorType, armor, regenPool, deadAt], t < 1000 ?
        ['Plasma', 9, 31, t >= 800 ? 800 : undefined] : replace ? ['Plasma', 11, 0, undefined] : Array(4).fill(undefined))
    }
  }
})

test('only account counters seed play from pre-roll and unrecorded gaps in either seek direction', () => {
  const states = [
    { t: 50, p: 1, hp: 90, armor: 25, weapon: 'Ghost', credits: 800, ult: 3, ultReady: false },
    { t: 150, p: 1, hp: 42, armor: 0, weapon: 'Vandal', assists: 2 },
    { t: 13000, p: 1, hp: 20, armor: 10, weapon: 'Ghost', credits: 0, temporary: 'down' },
  ]
  const match = replay([kill(12800, 6, 1)], { states })
  for (const t of [15000, 100, 150, 15000, 100]) {
    const { hp, armor, weapon, credits, ult, ultReady, assists, temporary, deaths } = at(match, t)
    const equipped = t === 150
    assert.deepEqual([hp, armor, weapon, credits, ult, ultReady, assists, temporary, deaths], [
      equipped ? 42 : undefined, equipped ? 0 : undefined, equipped ? 'Vandal' : undefined,
      t === 15000 ? 0 : 800, 3, false, t === 100 ? undefined : 2, undefined, 0,
    ])
  }
  assert.equal(match.pose(1, 13100), undefined)
})

test('repeated switches only reset gear and economy with independent simultaneous grants', () => {
  const rounds = Array.from({ length: 6 }, (_, i) => ({ number: i + 1, sourceNumber: i + 24,
    start: i * 1000, live: i * 1000 + 200, end: i * 1000 + 1000, attack: i % 2 ? 'Blue' : 'Red' }))
  const states = [0, 3, 4].flatMap(i => [{ t: i * 1000 + 50, p: 1, credits: 20, ult: 7,
    ultReady: true, armor: 22, weapon: 'Vandal', assists: 4 }])
  for (const t of [1000, 2000, 3000, 4000]) states.push({ p: 2, t, credits: 5000 }, { p: t === 2000 ? 2 : 3, t, credits: 5000 })
  const match = replay([1900, 2900, 3900].map(t => ({ kind: 'switch', t })), {
    states: states.sort((a, b) => a.t - b.t), rounds,
  })
  for (const t of [5000, 4000, 3000, 2000, 1000, 3050, 4000]) {
    const { weapon, armor, credits, ult, ultReady, assists } = at(match, t)
    const reset = t === 3000 || t === 4000
    assert.deepEqual([weapon, armor, credits, ult, ultReady, assists], reset ?
      [undefined, undefined, undefined, undefined, undefined, 4] : ['Vandal', 22, 20, 7, true, 4])
    assert.equal(at(match, t, 2).credits, 5000)
  }
})

test('a confirmed ability selection replaces the previous gun and expires on a clear', () => {
  const states = [{ t: 100, p: 1, weapon: 'Vandal' }, { t: 200, p: 1, equippedSlot: 4 }, { t: 300, p: 1, weapon: null }]
  const match = replay([], { states })
  assertSeeks(match, [
    [300, 1, { equippedSlot: undefined }], [200, 1, { equippedSlot: 4, weapon: undefined }],
    [199, 1, { weapon: 'Vandal' }],
  ])
  assert.throws(() => replay([], { states: [{ p: 1, t: 0, equippedSlot: 7 }] }), /equipped ability/)
})

test('contacts distinguish loss from raw damage and a verified gap suppresses inferred tags', () => {
  const first = { ...damage(400, 1, 6, 50, false), taken: 0 }
  const contact = { ...damage(600, 1, 6, 160), taken: 35 }
  const loss = kill(590, 1, 6), trade = kill(1300, 7, 1)
  const verified = {
    firstHit: { t: 600, p: 1, target: 6 }, firstKill: { t: 590, p: 1, target: 6 },
    clutches: [{ t: 2000, p: 9, against: 3, end: 2500, won: false }],
  }
  const match = replay([first, loss, contact, trade], { rounds: [{ ...rounds[0], tactics: verified }] })
  assert.equal(match.firstHits[0], contact)
  assert.equal(at(match, 600).roundDamage, 35)
  assert.equal(match.engagement(loss).damage, 160)
  assert.equal(tags(match, loss).first, true)
  assert.equal(tags(match, trade).trade, undefined)
  assertSeeks(match, [[2200, 9, { clutch: 3 }], [2500, 9, { clutch: undefined }]])
  const reply = { ...trade, tradeMs: 710, assists: [{ p: 8, kind: 'Blind' }] }
  const tied = replay([loss, contact, reply], { rounds: [{ ...rounds[0], tactics: {} }] })
  assert.equal(tags(tied, reply).trade, 710)
  assert.equal(tags(tied, loss).first, undefined)
  assert.equal(tied.firstHits[0], undefined)
  assert.throws(() => replay([{ ...reply, tradeMs: 5001 }]), /trade timing/)
  assert.throws(() => replay([{ ...reply, assists: [{ p: 8, kind: 'arbitrary' }] }]), /assist/)
  assert.throws(() => replay([{ ...reply, assists: [{ p: 99 }] }]), /assist/)
})

test('an ambiguous same-time pair cannot earn a later trade in a legacy bundle', () => {
  const reply = kill(900, 7, 1)
  const match = replay([kill(500, 1, 6), kill(500, 1, 8), reply])
  assert.equal(tags(match, reply).trade, undefined)
})

test('post-round damage remains in the round inspector but cannot create a live trade or clutch', () => {
  const first = kill(10950, 1, 6), post = kill(11050, 7, 1)
  const match = replay([first, damage(11010, 1, 6, 23), post])
  assert.equal(match.engagement(first).damage, 23)
  assertSeeks(match, [[11020, 1, { roundDamage: 23 }], [11100, 7, { roundKills: 1 }]])
  assert.equal(tags(match, post).trade, undefined)
  assert.equal(match.analysis[0].clutches.length, 0)
})

test('one lethal hit cannot belong to two deaths, and neither self nor friendly kills inflate K/D', () => {
  const first = kill(400, 1, 6), next = kill(500, 1, 6)
  const match = replay([first, damage(450, 1, 6, 112), revive(475, 6), next, kill(900, 1, 1),
    kill(950, 7, 8), kill(960, 7, 8), kill(1200, 7)])
  assert.equal(match.engagement(first).damage, undefined)
  assert.equal(match.engagement(next).damage, undefined)
  assertSeeks(match, [[1300, 1, { kills: 2 }], [1300, 7, { kills: 0 }], [1300, 8, { deaths: 1 }]])
})

test('sampling never tweens across round boundaries and the clock counts the last recorded outcome', () => {
  const [first, second] = rounds
  const close = [{ ...first, end: second.start }, { ...second, post: undefined }]
  const match = replay([], { rounds: close, tracks: [{ p: 1, samples: [14800, 30, 40, 0, 0, 0, 15000, 300, 400, 0, 0, 0] }] })
  assert.equal(at(match, 14999).pose.x, 30)
  assert.equal(at(match, 15000).pose.x, 300)
  assert.deepEqual(match.frame(26000).score, { Red: 1, Blue: 1 })
})

test('quick kill jumps distinguish entries at the same tick and do not include unknown gap samples', () => {
  const a = kill(700, 1, 6), b = kill(700, 2, 7), c = kill(701, 3, 8)
  const match = replay([a, b, c])
  assert.equal(match.killList[match.killIndex.get(b)], b)
  assert.equal(match.nextKill(700), c)
  assert.equal(match.step(11100, 1), 15100)
  assert.equal(match.step(15100, -1), 11100)
})

test('reviving a victim clears that loss before another teammate could trade it', () => {
  const trade = kill(1100, 7, 1)
  const match = replay([kill(600, 1, 6), revive(900, 6), trade])
  assert.equal(tags(match, trade).trade, undefined)
})

test('death markers fall back to recorded event coordinates, and only for that life', () => {
  const event = kill(9900, 1, 6, { at: [1000, 1500, -80] })
  const match = replay([event, revive(10000, 6)], { tracks: tracks.filter(t => t.p !== 6) })
  assert.equal(at(match, 9899, 6).pose, undefined)
  assert.deepEqual(at(match, 9900, 6).deathPosition, event.at)
  assertSeeks(match, [[9910, 6, { pose: undefined }], [10000, 6, { deathPosition: undefined }]])
})

test('magazine and reload observations stop at replacement, even for the same model', () => {
  const states = [
    { t: 100, p: 1, weapon: 'Ghost', magazineAmmo: 0, reserveAmmo: 25 },
    { t: 250, p: 1, reloading: true },
    { t: 600, p: 1, reserveAmmo: 10, magazineAmmo: 15, reloading: false },
    { t: 800, p: 1, weapon: 'Ghost' },
    { t: 900, p: 1, magazineAmmo: 8 },
    { t: 950, p: 1, equippedSlot: 5 },
  ]
  const match = replay([], { states })
  assertSeeks(match, [
    [845, 1, { magazineAmmo: undefined }], [610, 1, { reserveAmmo: 10 }], [255, 1, { magazineAmmo: 0 }],
    [300, 1, { reloading: true }], [955, 1, { magazineAmmo: undefined }],
  ])
  for (const patch of [{ magazineAmmo: -1 }, { reserveAmmo: 0.5 }, { reloading: 1 }]) {
    assert.throws(() => replay([], { states: [{ t: 100, p: 1, ...patch }] }))
  }
})

test('legacy v1 ammunition without an equipped hand cannot restore a previous life', () => {
  const m = replay([kill(500, 6, 1), revive(600, 1)], { states: [
    { t: 100, p: 1, weapon: 'Ghost', magazineAmmo: 10, reserveAmmo: 30, reloading: true },
    { t: 610, p: 1, magazineAmmo: 9, reserveAmmo: 30, reloading: true },
  ] })
  for (const key of ['weapon', 'magazineAmmo', 'reserveAmmo', 'reloading']) assert.equal(at(m, 610)[key], undefined)
  assert.equal(at(m, 499).magazineAmmo, 10)
})

test('a pawn change cuts interpolation and the visible trail even without a recorded death', () => {
  const samples = [300, 10, 20, 30, 80, 5, 360, 120, 20, 0, 20, 5, 420, 240, 20, 0, 15, 10]
  const track = { p: 1, samples, cuts: [360] }
  const match = replay([], { tracks: [track] })
  assert.equal(match.pose(1, 359).x, 10)
  assert.deepEqual(match.motionBounds(1, 360, rounds[0]), [360, rounds[0].end])
  assert.equal(match.pose(1, 390).x, 180)
  for (const cuts of [[310], [360, 360], [420, 360], [300], [1020]]) {
    assert.throws(() => replay([], { tracks: [{ ...track, cuts }] }))
  }
})

test('defuse arcs follow only the recorded attempt and ignore interrupted or open-ended attempts', () => {
  const match = replay([{ t: 800, kind: 'plant', seconds: 45, p: 1 },
    { t: 1000, kind: 'defusing', p: 7, end: 1800 }, { t: 1300, kind: 'progress', seconds: 0.3 },
    { t: 1900, kind: 'defusing', p: 8 }, { t: 2000, kind: 'defusing', active: false },
    { t: 2100, kind: 'defusing', p: 7, end: 2700 }, { t: 2500, kind: 'defuse', p: 7 }])
  assert.equal(match.frame(1000).spike.attemptStart, 1000)
  assert.equal(match.frame(1400).spike.attemptStart, 1000)
  assert.equal(match.frame(1800).spike.attemptStart, undefined)
  assert.equal(match.frame(1900).spike.attemptEnd, undefined)
  assert.equal(match.frame(2000).spike.attemptStart, undefined)
  assert.equal(match.frame(2200).spike.attemptStart, 2100)
  assert.equal(match.frame(2500).spike.attemptStart, undefined)
  assert.equal(match.frame(1400).spike.attemptEnd, 1800)
})

test('defuse checkpoints survive an interrupted attempt and seeking, but not a detonation or round reset', () => {
  const match = replay([{ t: 800, kind: 'plant', p: 1 }, { t: 808, kind: 'fuse', seconds: 45 },
    { t: 1000, kind: 'defusing', p: 7, end: 5000 }, { t: 1200, kind: 'progress', seconds: 0.2 },
    { t: 4500, kind: 'progress', section: 1 }, { t: 4510, kind: 'progress', seconds: 3.51 },
    { t: 5050, kind: 'fuse', seconds: 40.75 }, { t: 5300, kind: 'defusing', p: 8, end: 9000, section: 1 },
    { t: 5600, kind: 'progress', seconds: 3.8 }, { t: 6000, kind: 'defusing', active: false },
    { t: 9000, kind: 'explode' }, { t: 9009, kind: 'progress', section: 2 }])
  const s = t => match.frame(t).spike
  assert.equal(s(807).duration, undefined)
  assert.equal(s(808).duration, 45)
  assert.equal(s(5350).duration, 45)
  assert.equal(defuseFraction(s(5600), 5600), 3.8 / 7)
  assert.equal(defuseFraction(s(4500), 4500), 0.5)
  assert.equal(defuseFraction(s(1400), 1400), 0.2 / 7)
  assert.equal(s(5000).defuser, undefined)
  assert.equal(defuseFraction(s(5200), 5200), 0.5)
  assert.equal(defuseFraction(s(6100), 6100), 0.5)
  assert.equal(s(9010).section, undefined)
  assert.equal(s(15000), undefined)
  assert.equal(s(4800).section, 1)
  assert.throws(() => replay([{ t: 1050, kind: 'progress', section: 3 }]))
})

test('a proxy carries, cancels, drops, plants and defuses separately from its controller', () => {
  const viaProxy = 'Wingman'
  const match = replay([
    { t: 100, kind: 'carry', p: 1, end: 250 },
    { t: 250, kind: 'carry', p: 1, viaProxy, end: 900, at: [0, 1, 2], motion: [510, 4, 5, 6, 720, 7, 8, 9] },
    { t: 400, kind: 'planting', p: 1, viaProxy, end: 600 },
    { t: 900, kind: 'drop', end: 1500 },
    { t: 1500, kind: 'carry', viaProxy, end: 2200 },
    { t: 1550, kind: 'planting', viaProxy, end: 2200 },
    { t: 2190, kind: 'plant', viaProxy, p: 1, seconds: 45 },
    { t: 2200, kind: 'drop' },
    { t: 2500, kind: 'defusing', p: 6, viaProxy, end: 9500 },
    { t: 9491, kind: 'defuse', p: 6, viaProxy },
  ])
  const s = t => match.frame(t).spike
  assert.equal(match.frame(249).players[0].carrier, true)
  assert.equal(match.frame(250).players[0].carrier, false)
  assert.deepEqual(s(590).at, [4, 5, 6])
  assert.equal(s(600).status, 'carried')
  assert.deepEqual(s(780).at, [7, 8, 9])
  assert.deepEqual(s(900).at, [7, 8, 9])
  assert.equal(s(2250).at, undefined)
  assert.equal(s(2250).planterProxy, viaProxy)
  assert.equal(s(2800).defuserProxy, viaProxy)
  assert.equal(s(9700).status, 'defused')
  assert.equal(s(9700).defuser, 6)
  assert.equal(s(540).status, 'planting')
  assert.throws(() => replay([{ t: 240, kind: 'kill', viaProxy }]))
})

test('auto-advance skips only known buys and carries elapsed time across several recorded segments', () => {
  const third = { ...rounds[0], number: 3, start: 31000, live: undefined, post: 34000, end: 36000 }
  const match = replay([], { rounds: [...rounds, third] })
  assert.equal(match.advance(11950, 125, false, true), 15575)
  assert.equal(match.advance(11950, 10625, false, true), 31075)
  assert.equal(match.advance(11950, 125, true, true), 375)
  assert.equal(match.advance(110, 40, true, true), 150)
  assert.equal(match.advance(11950, 125, false), 15075)
  assert.equal(match.advance(35000, 2000, false, true), 36000)
})

test('plant attempts and custody expire independently in both seek directions', () => {
  for (const viaProxy of [undefined, 'Wingman']) {
    const attempt = { t: 500, p: 1, kind: 'planting', end: 900, outcome: 'cancelled', viaProxy }
    const held = { t: 500, p: 1, kind: 'carry', end: 1000, viaProxy }
    for (const list of [[attempt, held], [held, attempt], [held, attempt, { ...held, t: 750 }]]) {
      const m = replay(list)
      for (const t of [499, 500, 899, 900, 1000, 900, 899, 500, 499]) {
        assert.equal(m.frame(t).spike?.status, t < 500 || t >= 1000 ? undefined : t < 900 ? 'planting' : 'carried')
        assert.deepEqual(m.frame(t).spike, replay(list).frame(t).spike)
      }
    }
    for (const list of [[attempt], [attempt, { ...held, end: 600 }]]) {
      const m = replay(list)
      assert.equal(m.frame(899).spike.status, 'planting')
      assert.equal(m.frame(899).spike.carrier, undefined)
      assert.equal(m.frame(900).spike, undefined)
      assert.equal(m.frame(500).spike.planterProxy, viaProxy)
    }
    const open = { ...attempt, outcome: 'open_at_end', end: undefined }
    const m = replay([open, held])
    assert.equal(m.frame(500).spike.status, 'planting')
    assert.equal(m.frame(1000).spike, undefined)
    assert.equal(replay([open]).frame(500).spike.attemptEnd, undefined)
    assert.equal(replay([open]).frame(15000).spike, undefined)
    assert.equal(replay([held, { kind: 'plant', t: 500 }, attempt]).frame(500).spike.status, 'planted')
    for (const end of [500, 600]) {
      const rows = [{ ...held, t: 100, end }, open, { ...held, t: 700, end: 800 }]
      const game = replay(rows)
      for (const t of [499, 500, 599, 600, 699, 700, 799, 800, 700, 600, 599, 500, 499]) {
        const expected = t < 500 ? 'carried' : t >= 800 ? undefined :
          end === 500 || t < 600 ? 'planting' : t >= 700 ? 'carried' : undefined
        const s = game.frame(t).spike
        assert.equal(s?.status, expected, 'custody end ' + end + ', seek ' + t)
        assert.equal(s?.attemptEnd, undefined)
        assert.deepEqual(s, replay(rows).frame(t).spike)
      }
    }
    const overlap = replay([{ ...held, t: 100, end: 600 }, open, { ...held, t: 550, end: 800 }])
    assert.equal(overlap.frame(600).spike.status, 'carried')
    assert.equal(overlap.frame(599).spike.status, 'planting')
  }
})

test('only a uniquely completed defuse supplies an otherwise missing terminal operator', () => {
  const plant = { t: 200, kind: 'plant' }, end = { t: 800, kind: 'defuse' }
  const attempt = { t: 500, kind: 'defusing', p: 8, viaProxy: 'Wingman', end: 800, outcome: 'completed' }
  for (const outcome of ['completed', 'cancelled', 'bomb_closed', undefined]) {
    const m = replay([plant, { ...attempt, outcome }, end])
    for (const t of [800, 799, 801, 800]) {
      const s = m.frame(t).spike, known = t === 799 || outcome === 'completed'
      assert.equal(s.defuser, known ? 8 : undefined)
      assert.equal(s.defuserProxy, known ? 'Wingman' : undefined)
    }
  }
  const conflict = replay([plant, attempt, { ...end, p: 6 }]).frame(800).spike
  assert.deepEqual([conflict.defuser, conflict.defuserProxy], [6, undefined])
  assert.equal(replay([plant, attempt, { ...attempt, p: 6 }, end]).frame(800).spike.defuser, undefined)
})

test('a short tap without measured progress never implies near-completion', () => {
  for (const end of [700, 8700, undefined]) for (const outcome of ['completed', 'cancelled', 'open_at_end']) {
    const m = replay([{ t: 100, kind: 'plant' }, { t: 500, kind: 'defusing', end, outcome }])
    const t = end ? end - 1 : 5800
    assert.equal(defuseFraction(m.frame(t).spike, t), undefined)
  }
})

test('an explicit checkpoint reset and an invalid reading differ from a missing update', () => {
  const m = replay([{ t: 200, kind: 'plant', seconds: 45 }, { t: 300, kind: 'defusing', end: 400 },
    { t: 350, kind: 'progress', section: 1 }, { t: 500, kind: 'progress', section: 0 },
    { t: 520, kind: 'defusing', end: 800 }, { t: 540, kind: 'progress', seconds: 0.1 },
    { t: 550, kind: 'fuse', seconds: null }, { t: 560, kind: 'progress', seconds: null },
    { t: 570, kind: 'progress', section: 1 }, { t: 580, kind: 'progress', section: null }])
  for (const t of [499, 500, 549, 550, 560, 570, 580, 499, 500]) {
    const s = m.frame(t).spike
    assert.equal(s.section, t < 500 || t === 570 ? 1 : undefined)
    assert.equal(s.seconds, t < 550 ? 45 : undefined)
    assert.equal(s.progress, t >= 540 && t < 560 ? 0.1 : undefined)
  }
})

test('unknown victims and returns suspend exact alive counts only until the next confirmed setup', () => {
  for (const marker of [kill(1600), revive(1600)]) {
    const match = replay([kill(1200, 1, 6), marker])
    assert.deepEqual([1599, 1600, 5000, 15000, 15100, 1600, 1200].map(t => match.frame(t).aliveKnown),
      [true, false, false, false, true, false, true])
    assertSeeks(match, [[5000, 6, { deadAt: 1200 }], [5000, 1, { kills: 1 }]])
  }
  const { provenance } = replay([]).data
  for (const layers of [{}, { kill: 'unavailable' }, { kill: 'present', players: 'partial' }]) {
    assert.equal(replay([], { provenance: { ...provenance, layers } }).frame(900).aliveKnown, false)
  }
})

test('an extra roster slot cannot stand in for a participant and an observed 5v4 stays measurable', () => {
  const present = tracks.slice(0, 9)
  assert.equal(replay([], { tracks:present }).frame(900).aliveKnown, false)
  assert.equal(replay([], { players:players.slice(0, 9), tracks:present }).frame(900).aliveKnown, true)
  const late = replay([], { tracks:[...present, {p:10, samples:tracks[9].samples.slice(6)}] })
  assert.deepEqual([900,1100,1099].map(t => late.frame(t).aliveKnown), [false,true,false])
  const down = replay([], { states:[{ t:1000,p:1,temporary:'down' },{ t:2000,p:1,temporary:null }] })
  assert.deepEqual([999,1000,2000].map(t => down.frame(t).aliveKnown), [true,false,true])
})

test('unknown revival targets suspend counts, carried gear and clutches but a missing caster alone does not', () => {
  const base = replay([]).data.provenance
  const events = [kill(400,6,2),kill(800,6,3),kill(1200,6,4),kill(1600,6,5)]
  const states = [{t:300,p:1,weapon:'Vandal'}]
  for (const build of ['13.09','13.10','13.11','china-13.11']) {
    const provenance = { ...base, build, diagnostics:{ unknownRevive:1 } }
    const missing = replay(events, { rounds:contiguous, provenance, states })
    assert.equal(missing.frame(1700).aliveKnown,false)
    assert.equal(missing.analysis[0].clutches.length,0)
    assert.equal(at(missing,12500).weapon,undefined)
    const timed = replay([...events,revive(1800)], { rounds:contiguous, provenance, states })
    assert.deepEqual([1700,1800,12100].map(t => timed.frame(t).aliveKnown),[true,false,true])
    assert.equal(at(timed,1700).clutch,5)
    assert.equal(at(timed,1800).clutch,undefined)
    assert.equal(at(timed,12500).weapon,undefined)
    const caster = replay([...events,revive(1800,5)], { rounds:contiguous,
      provenance:{ ...base, build, diagnostics:{ unknownReviver:1 } }, states })
    assert.equal(caster.frame(1800).aliveKnown,false)
    assert.equal(caster.frame(2100).aliveKnown,true)
    assert.equal(at(caster,12500).weapon,'Vandal')
  }
})
