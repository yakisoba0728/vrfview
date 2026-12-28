import assert from 'node:assert/strict'
import test from 'node:test'
import { matchEconomy } from '../dist/economy.js'
import { roundInfo } from '../dist/rounds.js'
import { indexLives } from '../dist/lives.js'
import { ActorHistory } from '../dist/interchange-actors.js'
import { Gear } from '../dist/interchange-gear.js'

const gun = (displayName, category, cost) =>
  ({ displayName, category: 'EEquippableCategory::' + category, shopData: { cost } })
const weapons = [gun('밴달', 'Rifle', 2900), gun('Shorty', 'Sidearm', 300),
  gun('Operator', 'Sniper', 4700), gun('Spectre', 'SMG', 1600), gun('Classic', 'Sidearm', 0),
  gun('Ghost', 'Sidearm', 500), gun('Melee', 'Melee', 0), { displayName: 'Warden' }]
const gear = [{ displayName: 'Heavy Armor', shopData: { cost: 1000 } },
  { displayName: '경형 방어구', shopData: { cost: 400 } }, { displayName: '재생 보호막', shopData: { cost: 650 } }]
const players = [1, 2, 3, 4].map(id => ({ id, team: id > 2 ? 'Blue' : 'Red' }))
const buy = (p, primary = null, sidearm = 'Classic', armorType = null) => ({ p, primary, sidearm, armorType })
const rounds = ['Red', 'Red', 'Blue', 'Blue', 'Red', 'Blue'].map((attack, i) => ({
  number: i + 1, sourceNumber: i, start: i * 10000, live: i * 10000 + 2000, end: i * 10000 + 10000, attack,
  winner: i % 2 ? 'Blue' : 'Red', loadouts: [buy(1), buy(2, null, 'Ghost'), buy(3), buy(4)],
}))
const calculate = (data = {}, w = weapons, g = gear) => matchEconomy({ players, rounds, states: [], ...data }, w, g)
const single = (loadouts, w, g) => calculate({ rounds: [{ ...rounds[0], loadouts }] }, w, g)[0].Red

test('live snapshots and simultaneous grants belong only to the segment that contains the tick', () => {
  for (const [next, expected] of [[100, [undefined, 3900]], [110, [undefined, undefined]], [null, [3900]]]) {
    const segments = [{ number: 1, start: 0, live: 100, end: 100 }]
    if (next) segments.push({ number: 2, start: next, live: 200, end: 500 })
    const price = states => calculate({ players: [players[0]], rounds: segments, states }).map(r => r.Red?.total)
    assert.deepEqual(price([{ t: 100, p: 1, weapon: 'Vandal', armorType: 'Heavy' }]), expected)
    const actors = new ActorHistory(), gear = new Gear(actors, [], {})
    actors.actor(0, 30, true, '/Equippables/Guns/Rifles/AK/Weapon')
    actors.actor(0, 31, true, '/Equippables/Armor/HeavyArmorItem')
    for (const [handle, compatible_checksum, item] of [[2, 3092365079, 30], [3, 15587442, 0], [13, 1867528214, 31]]) {
      gear.slot(100, 10, { group_path: '/Script/ShooterGame.AresInventory', field_name: 'ItemSlots',
        handle, compatible_checksum }, handle + 200)
      gear.slot(100, 10, { group_path: '/Script/ShooterGame.ItemSlot', field_name: 'Contents', handle: 0,
        compatible_checksum: 914122246, object_net_guid: handle + 200 }, item)
    }
    gear.finalize(segments, [players[0]], [], body => body === 10 ? 1 : undefined)
    assert.deepEqual(segments.map(r => r.loadouts?.[0]), expected.map(v => v && buy(1, 'Vandal', null, 'Heavy')))
    assert.deepEqual(price([]), expected)
    const rounds = [{ number: 1, sourceNumber: 0, start: 0, end: 50, attack: 'Red' },
      { ...segments[0], number: 2, sourceNumber: 1, start: 50, attack: 'Blue' }]
    if (next) rounds.push({ ...segments[1], number: 3, sourceNumber: 2, attack: 'Blue' })
    for (const t of [99, 100]) {
      const states = [1, 2].map(p => ({ t, p, credits: 5000 }))
      const lives = indexLives({ players, rounds, states, events: [{ t: 49, kind: 'switch' }] })
      assert.equal(lives.resets.get(1).find(r => r.t === 50).economy, t === 99 || !next)
    }
  }
})

test('buy-end inventories sum known slots and classify sidearms only at observed half openings as pistol', () => {
  const values = calculate()
  assert.deepEqual(values[0].Red, { total: 500, buy: 'pistol', basis: 'inventory' })
  assert.deepEqual(values[0].Blue, { total: 0, buy: 'pistol', basis: 'inventory' })
  assert.deepEqual(values.map(row => row.Red.buy), ['pistol', 'eco', 'pistol', 'eco', 'eco', 'eco'])
  assert.equal(calculate({ rounds: [{ ...rounds[0], sourceNumber: 9 }] })[0].Red.buy, 'eco')
})

test('a manual reversal has no half label and a score-only start has no buy classification', () => {
  for (const index of [1, 2, 4, 12]) {
    const rows = Array.from({ length: index + 1 }, (_, i) => ({ ...rounds[0], number: i + 1,
      sourceNumber: i, attack: i === index ? 'Blue' : 'Red', start: i * 10, live: i * 10 + 1, end: i * 10 + 10 }))
    assert.equal(roundInfo(rows)[index].divider, 'switch')
    assert.equal(calculate({ rounds: rows })[index].Red.buy, 'eco')
    for (const award of [{ scoreAward: true }, { result: 'surrendered' }, { hasPlayedResult: false }]) {
      assert.deepEqual(calculate({ rounds: [{ ...rounds[0], ...award }] }), [{}])
      const last = [...rows.slice(0, -1), { ...rows[index], ...award }]
      assert.equal(roundInfo(last, new Set([index * 10]))[index].divider, 'switch')
      assert.equal(roundInfo(last)[index].opener, false)
      assert.deepEqual(calculate({ rounds: last })[index], {})
    }
  }
})

test('a switch at the exact boundary can reset one entry only, with independent balance evidence', () => {
  const rows = rounds.slice(0, 4).map((r, i) => i === 3 ? { ...r, attack: 'Red' } : r)
  const events = [{ t: 20000, kind: 'switch' }]
  const states = [20000, 30000].flatMap(t => [1, 2].map(p => ({ t, p, credits: 800 })))
  const { resets } = indexLives({ players, rounds: rows, states, events })
  assert.deepEqual(resets.get(1).filter(r => r.economy).map(r => r.t), [20000])
  const dividers = roundInfo(rows, new Set([20000])).map(r => r.divider)
  assert.deepEqual(dividers, [undefined, undefined, 'halftime', 'switch'])
  for (const sparse of [[], states.slice(1), [{ ...states[0],credits:0 }, ...states.slice(1)]]) {
    assert.equal(indexLives({ players, rounds: rows, states: sparse, events }).resets.get(1).some(r => r.economy), false)
  }
})

test('partial and one-based recordings need a documented origin and continuous scores for named halves', () => {
  for (const base of [undefined, 1]) {
    const shifted = rounds.map((r, i) => ({ ...r, sourceNumber: base && base + i }))
    assert.equal(calculate({ rounds: shifted })[0].Red.buy, 'eco')
    assert.deepEqual(roundInfo(shifted).filter(r => r.divider).map(r => r.divider), ['switch', 'switch', 'switch'])
    if (base) {
      shifted[0].sourceBase = 1
      assert.deepEqual(roundInfo(shifted), roundInfo(rounds))
    }
  }
  for (const change of [{ winner: undefined }, { sourceNumber: undefined }, { start: 30001 }, { scoreAward: true }]) {
    const incomplete = rounds.map((r, i) => i === 3 ? { ...r, ...change } : r)
    assert.equal(roundInfo(incomplete)[4].divider, 'switch')
  }
})

test('a full buy uses the live rifle and light shield benchmark without counting backups toward it', () => {
  const costly = [buy(1, 'Vandal', 'Ghost', 'Light'), buy(2, 'AK', null, 'Light')]
  assert.deepEqual(single(costly), { total: 7100, buy: 'full', basis: 'inventory' })
  const mixed = [buy(1, 'Operator', 'Shorty', 'Heavy'), buy(2, 'Spectre', 'Ghost', 'Plasma')]
  assert.deepEqual(single(mixed), { total: 8750, buy: 'full', basis: 'inventory' })
  assert.equal(single([buy(1, 'Spectre', 'Ghost', 'Light'), buy(2, 'Spectre', null, 'Heavy')]).buy, 'half')
  assert.equal(single([buy(1, 'Operator', null, 'Heavy'), buy(2, null, 'Ghost', 'Light')]).buy, 'half')
  assert.equal(single([buy(1, 'Operator'), buy(2, 'Vandal', null, 'Heavy')]).buy, 'half')
  const adjusted = weapons.map(w => w.displayName === '밴달' ? gun('Vandal', 'Rifle', 4000) : w)
  assert.equal(single(mixed, adjusted).buy, 'half')
  assert.deepEqual(single(mixed, weapons.slice(1)), { total: 8750, buy: undefined, basis: 'inventory' })
  assert.equal(single([buy(1, 'Spectre', 'Ghost', 'Heavy'), buy(2, 'Vandal', 'Ghost', 'Heavy')]).buy, 'half')
})

test('unknown slots, absent players, missing prices and mismatched weapon classes never become free equipment', () => {
  for (const rows of [[buy(1)], [], [buy(1, 'Warden'), buy(2)], [buy(1, 'Melee'), buy(2)],
    [buy(1, 'Classic'), buy(2)], [buy(1, null, 'Operator'), buy(2)], [buy(1, 'Blade Storm'), buy(2)],
    [buy(1, null, null), buy(2, null, null)]]) assert.equal(single(rows), undefined)
  assert.equal(single([buy(1, 'Vandal', null, 'Plasma'), buy(2)], weapons, gear.slice(0, 2)), undefined)
  assert.equal(calculate({ players: [...players, { id: 5, team: null }] })[0].Red, undefined)
  assert.equal(calculate({ provenance: { roster: 'actors' } })[0].Red, undefined)
  assert.equal(calculate({ provenance: { layers: { players: 'partial' } } })[0].Red, undefined)
  assert.equal(single([buy(1), buy(2)], []), undefined)
  assert.equal(calculate({ rounds: [{ ...rounds[0], live: undefined }] })[0].Red, undefined)
})

test('legacy v1 equipped estimates require explicit, current-round firearm and shield evidence from every player', () => {
  const legacy = rounds.map(({ loadouts, ...rest }) => rest)
  const states = [{ p: 1, t: 500, weapon: 'Vandal', armorType: 'Heavy' },
    { p: 2, t: 1000, weapon: 'Ghost', armor: 0, armorType: null },
    { p: 1, t: 2000, weapon: 'Classic' }, { p: 2, t: 2001, weapon: 'Melee' }]
  const values = calculate({ rounds: legacy, states })
  assert.deepEqual(values[0].Red, { total: 1500, buy: 'pistol', basis: 'equipped' })
  assert.equal(values[1].Red, undefined)
  assert.equal(values[0].Blue, undefined)
  const incomplete = state => calculate({ rounds: legacy, states: [states[0], { ...states[1], ...state }] })[0].Red
  for (const fields of [{ armor: null }, { armorType: undefined }, { weapon: 'Melee' }, { weapon: null },
    { weapon: 'Headhunter' }, { weapon: 'Unknown' }]) assert.equal(incomplete(fields), undefined)
  assert.equal(calculate({ rounds: [legacy[0], rounds[1]], states })[0].Red, undefined)
  assert.equal(calculate({ rounds: [{ ...legacy[0], loadouts: [buy(1)] }], states })[0].Red, undefined)
})

test('round summaries account for observed halves, overtime, gaps in evidence and cumulative winners', () => {
  const sequence = roundInfo(rounds)
  assert.deepEqual(sequence.map(r => r.divider), [undefined, undefined, 'halftime', undefined, 'overtime', undefined])
  assert.deepEqual(sequence.map(r => r.score.Red), [1, 1, 2, 2, 3, 3])
  assert.equal(roundInfo(rounds.map(r => ({ ...r, winner: 'Red' })))[4].divider, 'switch')
  assert.equal(roundInfo(rounds.map((r, i) => i === 1 ? { ...r, attack: undefined } : r))[2].divider, undefined)
  assert.ok(roundInfo(Array.from({ length: 29 }, (_, i) => ({ number: i + 1 }))).every(r => !r.divider))
})
