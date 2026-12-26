import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Art, calloutName, catalog, findAbility, findAgent, findGear, findMap, findWeapon, maxAge, mediaURL, trimCatalog,
} from '../dist/assets.js'
import { calibration, apply } from '../dist/geometry.js'
import { eventSlot, labelFor, skillWeapon } from '../dist/names.js'

const url = part => 'https://media.valorant-api.com/' + part + '/displayicon.png'
const callout = { regionName: '지점', superRegionName: 'A', location: { x: 100, y: 200 } }
const map = { displayName: '바인드', mapUrl: '/Game/Maps/Duality/Duality', displayIcon: url('maps/example'),
  xMultiplier: 0.001, yMultiplier: -0.002, xScalarToAdd: 0.1, yScalarToAdd: 0.5, callouts: [callout] }
const agent = {
  displayName: '제트', developerName: 'Wushu', displayIcon: url('agents/example'),
  role: { displayName: '타격대', displayIcon: url('agents/roles/example') },
  abilities: ['Ability2', 'Grenade', 'Ultimate', 'Ability1'].map((slot, i) => ({
    slot, displayName: ['순풍', '연막 폭발', '칼날 폭풍', '상승 기류'][i],
    displayIcon: url('agents/example/abilities/' + slot.toLowerCase()),
  })),
}
const rifle = { displayName: '밴달', assetPath: 'Equippables/AK/AKPrimaryAsset', displayIcon: url('weapons/example'),
  killStreamIcon: 'https://media.valorant-api.com/weapons/example/killstreamicon.png' }
const gear = ['중형 방어구', '경형 방어구', '재생 보호막'].map((displayName, i) =>
  ({ displayName, displayIcon: url('gear/armor-' + i) }))
const mode = { displayName: '기본', displayIcon: url('gamemodes/example'), assetPath: 'GameModes/Bomb/BombGameMode_PrimaryAsset' }

test('reduced catalogues retain only playable skills, role images and valid callouts', () => {
  const reduced = trimCatalog({ data: [
    { ...agent, biography: 'unused', abilities: [...agent.abilities, { slot: 'Passive', displayName: 'unused' }, {}] },
    { ...map, callouts: [callout, null, { ...callout, location: { x: Infinity, y: 5 } }] },
    {}, 'ignored',
  ] })
  assert.equal(reduced.length, 2)
  assert.equal(reduced[0].abilities.length, 4)
  assert.deepEqual(reduced[0].role, agent.role)
  assert.deepEqual(reduced[1].callouts, [callout])
  assert.equal(calloutName(reduced[1].callouts[0]), 'A 지점')
  assert.ok(Math.abs(apply(calibration(reduced[1]), 100, 200)[0] - 0.3) < 1e-9)
  assert.doesNotMatch(JSON.stringify(reduced), /unused/)
  assert.throws(() => trimCatalog({ data: false }))
})

test('English, Korean and engine identifiers match the active catalogue without relying on order', () => {
  for (const name of ['Duality', '바인드', 'Bind']) assert.equal(findMap([map], { name }), map)
  assert.equal(findMap([map], { name: '다른맵' }), undefined)
  for (const name of ['제트', 'Jett', 'Wushu_PC_C', '/Game/Characters/Wushu/Wushu_PC']) {
    assert.equal(findAgent([agent], name), agent)
  }
  assert.equal(findAgent([agent], '소바'), undefined)
  assert.equal(findAbility(agent, 'Grenade').displayName, '연막 폭발')
  for (const name of ['Vandal', 'AK', '밴달']) assert.equal(findWeapon([rifle], name), rifle)
  assert.equal(findWeapon([{ displayName: '밴딧' }], 'Compact Pistol').displayName, '밴딧')
  assert.deepEqual(['Heavy', 'Light', 'Plasma'].map(n => findGear(gear, n)), gear)
  assert.equal(findGear(gear, 'Regen'), gear[2])
  assert.equal(labelFor('agents', 'Smonk', 'ko'), '클로브')
  assert.equal(labelFor('agents', '케이/오', 'en'), 'KAY/O')
  assert.equal(labelFor('maps', 'Jam', 'ko'), '로터스')
  assert.equal(labelFor('weapons', 'Revolver', 'ko'), '셰리프')
})

test('inventory slots override effect kind, and a victim cannot supply a flash ability', () => {
  assert.deepEqual([3, 4, 5, 9].map(slot => eventSlot({ kind: 'ability', slot }, 'Phoenix')),
    ['Grenade', 'Ability1', 'Ability2', 'Ultimate'])
  assert.equal(eventSlot({ kind: 'wall' }, 'Phoenix'), 'Grenade')
  assert.equal(eventSlot({ kind: 'smoke' }, 'Wraith'), 'Ability2')
  assert.equal(eventSlot({ kind: 'smoke' }, '제트'), 'Grenade')
  assert.equal(eventSlot({ kind: 'patch' }, 'Killjoy'), 'Grenade')
  assert.equal(eventSlot({ kind: 'ground' }, 'Deadeye'), undefined)
  assert.equal(eventSlot({ kind: 'ground', slot: 9 }, 'Deadeye'), 'Ultimate')
  assert.equal(eventSlot({ kind: 'ability', slot: 123 }, 'Deadeye'), undefined)
  assert.equal(skillWeapon('Tour De Force')[1], 'Ultimate')
  assert.equal(skillWeapon("Hunter's Fury")[3], '사냥꾼의 분노')
  const art = new Art('ko')
  art.abilities.set('Phoenix', new Map([['Ability2', { name: '커브볼', slot: 'Ability2' }]]))
  assert.equal(art.skill({ p: 1, kind: 'blind' }, 'Phoenix'), undefined)
  assert.equal(art.skill({ p: 1, kind: 'blind', target: 1 }, 'Phoenix').name, '커브볼')
})

test('fixed requests accept only provider paths for the requested game assets', async t => {
  for (const path of ['gear/light', 'gamemodes/basic', 'agents/roles/init', 'agents/a/abilities/ability1']) {
    assert.equal(mediaURL(url(path)), url(path))
  }
  for (const path of ['agents/a/abilities/passive', 'images/x', 'gear/x/y', 'agents/a/abilities/ability3']) {
    assert.equal(mediaURL(url(path)), undefined)
  }
  assert.equal(mediaURL('https://user@media.valorant-api.com/maps/id/displayicon.png'), undefined)
  assert.equal(mediaURL('http://media.valorant-api.com/maps/id/displayicon.png'), undefined)
  assert.equal(mediaURL(url('maps/mock') + '#id'), undefined)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    requests.push(address)
    return Response.json({ data: [agent] })
  })
  const get = lang => catalog('agents', new AbortController().signal, lang)
  await get('ko')
  await get('en')
  assert.deepEqual(requests, ['ko-KR', 'en-US'].map(lang =>
    'https://valorant-api.com/v1/agents?isPlayableCharacter=true&language=' + lang))
})

test('art decodes once per URL, updates a paused board, and refreshes expired media and catalogues', async t => {
  const entries = new Map(), requests = []
  const replace = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  replace('caches', { open: async () => ({
    match: async key => entries.get(key)?.clone(),
    put: async (key, value) => entries.set(key, value),
    delete: async key => entries.delete(key),
  }) })
  let rejectNextDecode = false
  replace('Image', class {
    async decode() {
      if (!rejectNextDecode) return
      rejectNextDecode = false
      throw new Error('Unreadable image')
    }
  })
  const records = { maps: [map], agents: [agent], gear, weapons: [rifle], gamemodes: [mode] }
  t.mock.method(globalThis, 'fetch', async address => {
    requests.push(address)
    if (address.endsWith('.png')) return new Response(new Blob(['swatch'], { type: 'image/png' }))
    return Response.json({ data: records[new URL(address).pathname.slice(4)] })
  })
  const bundle = { map: { name: 'Bind' }, events: [{ weapon: 'Vandal' }, { weapon: 'Blade Storm' }],
    states: [{ weapon: 'Spike' }], players: [{ agent: 'Jett' }, { agent: 'Wushu' }] }
  const run = async () => {
    const art = new Art('ko')
    let changes = 0
    await art.load(bundle, () => changes++)
    assert.ok(changes > 12)
    assert.equal(art.status, 'ready')
    assert.equal(art.mapName, '바인드')
    assert.equal(art.agent('Jett'), '제트')
    assert.equal(art.weapon('Vandal'), '밴달')
    assert.equal(art.armor('Plasma'), '재생 보호막')
    assert.equal(art.portraits.get('Wushu'), art.portraits.get('Jett'))
    assert.equal(art.abilities.get('Wushu').size, 4)
    assert.equal(art.roleIcons.size, 2)
    assert.equal(art.gear.size, 3)
    assert.equal(art.weapons.get('Spike'), art.spike)
    assert.equal(art.weapons.get('Blade Storm'), art.abilities.get('Jett').get('Ultimate').image)
    art.dispose()
  }
  await run()
  assert.equal(requests.length, new Set(requests).size)
  assert.ok(requests.includes(rifle.killStreamIcon))
  assert.ok(!requests.includes(rifle.displayIcon))
  requests.length = 0
  await run()
  assert.equal(requests.length, 0)
  // A bad cache entry is evicted and fetched again. Only that PNG needs a request.
  rejectNextDecode = true
  await run()
  assert.equal(requests.length, 1)
  assert.ok(requests[0].endsWith('.png'))
  requests.length = 0
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + maxAge + 1)
  await run()
  assert.ok(requests.includes(rifle.killStreamIcon))
  assert.ok(requests.some(u => u.endsWith('/maps?language=ko-KR')))
  const prior = new Map(entries)
  Date.now.mock.mockImplementation(() => now + maxAge * 2 + 2)
  rejectNextDecode = true
  await run()
  const retained = [...entries.keys()].filter(key => entries.get(key) === prior.get(key))
  assert.equal(retained.length, 1)
  assert.ok(retained[0].endsWith('.png'))
})

test('manual map alignment works in memory when storage is unavailable and leaves calibrated maps alone', () => {
  const art = new Art('ko')
  const transform = calibration(map)
  const image = {}
  art.map = { transform, image, opacity: 0.88 }
  assert.equal(art.align(), false)
  assert.equal(art.map.transform, transform)

  // An inaccessible local storage provider must not prevent a session-only fit.
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('Unavailable') } })
  try {
    art.map = undefined
    art.adjustable = { image, key: 'test-key' }
    assert.equal(art.align(transform), false)
    assert.equal(art.map.image, image)
    assert.equal(art.map.transform, transform)
    assert.equal(art.align(), false)
    assert.equal(art.map, undefined)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior)
    else delete globalThis.localStorage
  }
})
