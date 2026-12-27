import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Art, calloutName, catalog, findAbility, findAgent, findGear, findMap, findWeapon, maxAge, mediaURL, trimCatalog,
} from '../dist/assets.js'
import { calibration, apply } from '../dist/geometry.js'
import { damageTable } from '../dist/reference.js'
import { eventSlot, labelFor, skillWeapon } from '../dist/names.js'
import { Descriptions } from '../dist/descriptions.js'
import { setLanguage, t } from '../dist/i18n.js'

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

test('ambiguous families use a localized label until an explicit slot identifies the skill', () => {
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    for (const [code, kind, a, b] of [['Gumshoe', 'trap', 3, 4], ['Mage', 'wall', 4, 9],
      ['Nox', 'trap', 4, 5], ['Sarge', 'ground', 4, 9], ['Pandemic', 'ground', 3, 9]]) {
      const art = new Art(lang), event = { kind, effectAgent: code, t: 0 }
      const info = new Descriptions({ art, replay: { data: { players: [] } } })
      const label = info.describe(event)
      assert.ok(label.includes(t(kind)) && label.includes(art.agent(code)))
      const skills = new Map()
      for (const slot of [a, b]) {
        const key = eventSlot({ ...event, slot }, code)
        skills.set(key, { slot: key, name: 'skill' + slot, image: {} })
      }
      art.abilities.set(code, skills)
      assert.equal(info.describe(event), label)
      assert.equal(art.skill(event), undefined)
      for (const slot of [a, b]) assert.equal(art.skill({ ...event, slot }).name, 'skill' + slot)
      if (kind === 'ground') assert.equal(art.skill({ ...event, kind: 'cells' }), undefined)
    }
  }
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
  for (const path of ['gear/light', 'gamemodes/basic', 'agents/roles/init', 'agents/a/abilities/ability1', 'agents/a/abilities/passive']) {
    assert.equal(mediaURL(url(path)), url(path))
  }
  for (const path of ['agents/a/abilities/test', 'images/x', 'gear/x/y', 'agents/a/abilities/ability3']) {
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
  const records = { maps: [map], agents: [agent], gear, weapons: [rifle], gamemodes: [mode],
    'gamemodes/equippables': [{ displayName: 'Golden Gun' }], currencies: [{ displayName: 'Kingdom Credits' }] }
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

test('only actual Spike and Creds match the public equippable and currency catalogues', async () => {
  const { findSpike, findCreds } = await import('../dist/assets.js')
  const spike = { displayName: '스파이크', displayIcon: url('gamemodeequippables/item') }
  const creds = { displayName: 'Creds', displayIcon: url('currencies/creds') }
  const decoys = [{ displayName: 'Golden Gun', assetPath: 'GameModes/SpikeRush_GoldenGun_PrimaryAsset' },
    { displayName: 'Kingdom Credits' }, { displayName: '킹덤 크레딧' }, { displayName: 'VALORANT POINTS' }]
  assert.equal(findSpike(decoys), undefined)
  assert.equal(findCreds(decoys), undefined)
  assert.equal(findSpike([...decoys, spike]), spike)
  assert.equal(findCreds([creds, ...decoys]), creds)
  assert.equal(mediaURL(spike.displayIcon), spike.displayIcon)
  assert.equal(mediaURL(creds.displayIcon), creds.displayIcon)
  assert.equal(mediaURL('https://media.valorant-api.com/currencies/x/largeicon.png'), undefined)
})

test('catalogues retain localized shop, weapon, agent accent and concise ability metadata across cache reads', () => {
  const preview = 'https://media.valorant-api.com/maps/example/listviewicon.png'
  const abilities = [{ ...agent.abilities[2], description: '칼날을 장착합니다.\n적중하면 피해를 줍니다. ' + '후속 정보 '.repeat(100) }]
  const data = [{ ...map, listViewIcon: preview }, { ...agent, abilities, backgroundGradientColors: ['25607aff', 'unused'] },
    { ...rifle, category: 'EEquippableCategory::Rifle', shopData: { cost: 2900, categoryText: '돌격소총', extra: 'unused' },
      weaponStats: { fireRate: 9.75, magazineSize: 25, damageRanges: ['unused'] } },
    { ...gear[1], shopData: { cost: -1 } }, { displayName: 'Classic', shopData: { cost: 0 } }]
  const records = trimCatalog({ data })
  assert.deepEqual(trimCatalog({ data: JSON.parse(JSON.stringify(records)) }), records)
  assert.equal(records[0].listViewIcon, preview)
  assert.equal(records[1].accent, '#25607a')
  assert.match(records[1].abilities[0].description, /칼날/)
  assert.ok(records[1].abilities[0].description.length < 160)
  assert.equal(records[2].shopData.cost, 2900)
  assert.equal(records[2].shopData.categoryText, '돌격소총')
  assert.equal(records[2].weaponStats.fireRate, 9.75)
  assert.equal(records[2].weaponStats.magazineSize, 25)
  assert.equal(records[3].shopData?.cost, undefined)
  assert.equal(records[4].shopData.cost, 0)
  assert.doesNotMatch(JSON.stringify(records), /unused/)
})

test('range profiles keep finite damage in distance order and omit invalid pellet counts', () => {
  const near = { rangeStartMeters: 0, rangeEndMeters: 8, headDamage: 28, bodyDamage: 14, legDamage: 11.899999 }
  const far = { ...near, rangeStartMeters: 8, rangeEndMeters: 15, bodyDamage: 9 }
  const records = trimCatalog({ data: [{ ...rifle, weaponStats: { shotgunPelletCount: 15,
    damageRanges: [far, { ...near, headDamage: -1 }, near, { ...far, legDamage: null }, { ...far, rangeEndMeters: 1 }] } },
  { ...rifle, weaponStats: { shotgunPelletCount: -1, damageRanges: ['unused'] } }] })
  assert.deepEqual(records[0].weaponStats.damageRanges, [near, far])
  assert.deepEqual(trimCatalog({ data: JSON.parse(JSON.stringify(records)) }), records)
  assert.match(damageTable(records[0]), /15 pellets per shot.*0–8 m.*11\.9.*8–15 m/s)
  assert.equal(records[1].weaponStats.shotgunPelletCount, undefined)
  assert.equal(damageTable(records[1]), '')
})

test('game formatting is removed while descriptions, passive artwork and weapon stats survive cache reads', () => {
  const passive = url('agents/example/abilities/passive')
  const records = trimCatalog({ data: [
    { ...agent, description: '요원 <teal>설명</>.', role: { ...agent.role, description: '타격대 설명.' },
      abilities: [{ ...agent.abilities[0], description: '<whitebold>장착</> 후 <debuffred>사용</>합니다.' },
        { slot: 'Passive', displayName: '표류', displayIcon: passive, description: '<teal>공중</>에서 사용합니다.' }] },
    { ...gear[0], description: '피해를 일부 흡수합니다.' },
    { ...rifle, weaponStats: { reloadTimeSeconds: 2.5, wallPenetration: 'EWallPenetrationDisplayType::High' } },
    { ...rifle, weaponStats: { reloadTimeSeconds: -1, wallPenetration: 'Unknown' } },
  ] })
  assert.deepEqual(trimCatalog({ data: JSON.parse(JSON.stringify(records)) }), records)
  assert.equal(records[0].abilities.length, 1)
  assert.equal(records[0].abilities[0].instructions, '장착 후 사용합니다.')
  assert.equal(records[0].passive.displayIcon, passive)
  assert.equal(records[0].passive.description, '공중에서 사용합니다.')
  assert.equal(records[0].description, '요원 설명.')
  assert.equal(records[1].description, '피해를 일부 흡수합니다.')
  assert.equal(records[2].weaponStats.reloadTimeSeconds, 2.5)
  assert.equal(records[2].weaponStats.wallPenetration, 'High')
  assert.equal(records[3].weaponStats.reloadTimeSeconds, undefined)
  assert.equal(records[3].weaponStats.wallPenetration, undefined)
  assert.doesNotMatch(JSON.stringify(records), /[<>]/)
})

test('ability damage sources map to verified slots across Korean and English', () => {
  for (const [en, ko, agent, slot] of [
    ['Paint Shells', '페인트탄', 'Raze', 'Ability2'], ['Showstopper', '대미 장식', 'Raze', 'Ultimate'],
    ['Nanoswarm', '나노스웜', 'Killjoy', 'Grenade'], ['Incendiary', '소이탄', 'Brimstone', 'Ability1'],
    ['Orbital Strike', '궤도 일격', 'Brimstone', 'Ultimate'], ['Shock Bolt', '충격 화살', 'Sova', 'Ability1'],
    ['FRAG/ment', '파편/탄', 'KAY/O', 'Grenade'], ['Guided Salvo', '유도 일제 사격', 'Tejo', 'Ability2'],
    ['Overdrive', '오버드라이브', 'Neon', 'Ultimate'], ['Blade Storm', '칼날 폭풍', 'Jett', 'Ultimate'],
    ['Snake Bite', '뱀 이빨', 'Viper', 'Grenade'], ['Tour de Force', '역작', 'Chamber', 'Ultimate'],
  ]) {
    for (const value of [en, ko]) assert.deepEqual(skillWeapon(value).slice(0, 2), [agent, slot])
  }
  assert.equal(skillWeapon('Unknown grenade'), undefined)
})

test('malformed reduced records are evicted before a clean fetch', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => previous ? Object.defineProperty(globalThis, 'caches', previous) : delete globalThis.caches)
  let removed = false
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => ({
    match: async () => Response.json({ data: [null, {}] }, { headers: {
      'x-vrfview-cached-at': String(Date.now()), 'x-vrfview-catalog': '2' } }),
    delete: async () => { removed = true },
    put: async () => {},
  }) } })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [rifle] }))
  assert.equal((await catalog('weapons', new AbortController().signal))[0].displayName, '밴달')
  assert.equal(removed, true)
})

test('an empty main catalogue is recoverable and cannot replace valid stale data', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => before ? Object.defineProperty(globalThis, 'caches', before) : delete globalThis.caches)
  let rows = [], deleted = 0, writes = 0, stale = false
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => ({
    match: async () => Response.json({ data: rows }, {
      headers: { 'x-vrfview-cached-at': String(Date.now() - (stale ? maxAge + 10 : 0)), 'x-vrfview-catalog': '2' },
    }),
    delete: async () => { deleted++ },
    put: async () => { writes++ },
  }) } })
  const online = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [rifle] }))
  const load = () => catalog('weapons', new AbortController().signal)
  assert.equal((await load())[0].displayName, rifle.displayName)
  assert.equal(online.mock.callCount(), 1)
  assert.equal(deleted, 1)
  assert.equal(writes, 1)
  rows = [rifle]
  stale = true
  online.mock.mockImplementation(async () => Response.json({ data: [] }))
  assert.equal((await load())[0].displayName, rifle.displayName)
  assert.equal(online.mock.callCount(), 2)
  assert.equal(deleted, 1)
  assert.equal(writes, 1)
  rows = [null]
  await assert.rejects(load)
  assert.equal(online.mock.callCount(), 3)
  assert.equal(deleted, 2)
})

test('a dedicated item takes precedence and a disposed art generation releases pending decodes', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  t.after(() => before ? Object.defineProperty(globalThis, 'Image', before) : delete globalThis.Image)
  const spike = url('gamemodeequippables/spike'), credits = url('currencies/credits')
  const records = { maps: [map], agents: [agent], gear, weapons: [rifle], gamemodes: [mode],
    'gamemodes/equippables': [{ displayName: 'Spike', displayIcon: spike }],
    currencies: [{ displayName: 'Creds', displayIcon: credits }] }
  const requested = [], created = [], released = []
  t.mock.method(globalThis, 'fetch', async address => {
    if (address.endsWith('.png')) {
      requested.push(address)
      return new Response(new Blob(['swatch'], { type: 'image/png' }))
    }
    return Response.json({ data: records[new URL(address).pathname.slice(4)] })
  })
  t.mock.method(URL, 'createObjectURL', () => {
    const key = 'blob:swatch-' + created.length
    created.push(key)
    return key
  })
  t.mock.method(URL, 'revokeObjectURL', address => released.push(address))
  let pending
  const began = Promise.withResolvers()
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: class {
    async decode() { if (pending) { began.resolve(); await pending.promise } }
  } })
  const data = { map: { name: 'Bind' }, players: [], states: [], events: [{ weapon: 'Spike' }] }
  const art = new Art('en')
  await art.load(data, () => {})
  assert.equal(art.spikeItem, true)
  assert.equal(art.creditsName, 'Creds')
  assert.ok(art.credits && art.spike && art.credits !== art.spike)
  assert.ok(requested.includes(credits) && requested.includes(spike) && !requested.includes(mode.displayIcon))
  art.dispose()
  pending = Promise.withResolvers()
  const next = new Art('ko')
  const count = created.length
  let changes = 0
  const ready = next.load(data, () => changes++)
  await began.promise
  assert.ok(created.length > count)
  next.dispose()
  const atDisposal = changes
  pending.resolve()
  await ready
  assert.equal(changes, atDisposal)
  assert.deepEqual(released.sort(), created.sort())
})

test('ambiguous range names need a unique map path, and only A/B/C site names receive priority', async () => {
  const { isSite } = await import('../dist/catalog.js')
  const originals = ['Range', 'RangeV2'].map(name => ({ displayName: '사격장', mapUrl: '/Game/Maps/' + name + '/' + name }))
  assert.equal(findMap(originals, { name: 'The Range' }), undefined)
  assert.equal(findMap(originals, { name: 'RangeV2' }), originals[1])
  assert.equal(findMap(originals, { name: 'RangeV2', url: originals[0].mapUrl }), originals[0])
  assert.ok(isSite({ superRegionName: 'A', regionName: '스파이크 지점' }))
  assert.ok(isSite({ superRegionName: 'C', regionName: 'Site' }))
  assert.equal(isSite({ superRegionName: 'Mid', regionName: 'Site' }), false)
})

test('minimap portraits are prepared before secondary skills and sharp portraits load only on selection', async t => {
  const mini = 'https://media.valorant-api.com/agents/example/minimapportrait.png'
  const person = { ...agent, minimapPortrait: mini }
  const reduced = trimCatalog({ data: [person] })
  assert.equal(reduced[0].minimapPortrait, mini)
  assert.deepEqual(trimCatalog({ data: JSON.parse(JSON.stringify(reduced)) }), reduced)
  for (const path of [mini + '?query', mini + '#anchor', mini.replace('agents/', 'gear/'), mini.replace('mini', 'xx')]) {
    assert.equal(mediaURL(path), undefined)
  }
  const records = { maps: [map], agents: [person], gear, weapons: [rifle], gamemodes: [mode],
    'gamemodes/equippables': [], currencies: [] }
  const requested = []
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  t.after(() => before ? Object.defineProperty(globalThis, 'Image', before) : delete globalThis.Image)
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: class { async decode() {} } })
  const began = Promise.withResolvers(), finish = Promise.withResolvers()
  let broken
  t.mock.method(globalThis, 'fetch', async address => {
    if (!address.endsWith('.png')) return Response.json({ data: records[new URL(address).pathname.slice(4)] })
    requested.push(address)
    if (address === broken) return new Response(null, { status: 404 })
    if (address === mini) { began.resolve(); await finish.promise }
    return new Response(new Blob(['swatch'], { type: 'image/png' }))
  })
  const data = { map: { name: 'Bind' }, players: [{ agent: 'Jett' }, { agent: 'Wushu' }], states: [], events: [] }
  const art = new Art()
  let updates = 0
  const upgraded = Promise.withResolvers()
  let selected = false
  const loading = art.load(data, () => {
    updates++
    if (selected) upgraded.resolve()
  })
  await began.promise
  assert.ok(!requested.includes(person.abilities[0].displayIcon))
  finish.resolve()
  await loading
  assert.ok(requested.includes(person.abilities[0].displayIcon))
  assert.equal(requested.filter(a => a === mini).length, 1)
  const marker = art.portraits.get('Jett')
  assert.ok(marker)
  assert.equal(art.cardPortrait('Jett', false), marker)
  assert.ok(!requested.includes(agent.displayIcon))
  const settled = updates
  selected = true
  for (let i = 0; i < 10; i++) assert.equal(art.cardPortrait('Jett', true), marker)
  await upgraded.promise
  assert.equal(updates, settled + 1)
  assert.notEqual(art.cardPortrait('Jett', true), marker)
  assert.equal(art.portraits.get('Jett'), marker)
  assert.equal(requested.filter(a => a === agent.displayIcon).length, 1)
  art.dispose()
  const missing = new Art()
  await missing.load({ ...data, map: { name: 'Unknown map' }, players: [{ agent: 'Unlisted' }] }, () => {})
  assert.equal(missing.status, 'partial')
  missing.dispose()
  for (broken of [mini, agent.displayIcon]) {
    requested.length = 0
    const fallback = new Art()
    await fallback.load(data, () => {})
    const usable = fallback.portraits.get('Jett')
    assert.ok(usable)
    assert.equal(fallback.cardPortrait('Jett', true), usable)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fallback.cardPortrait('Jett', true), usable)
    assert.equal(requested.filter(a => a === agent.displayIcon).length, 1)
    assert.equal(fallback.status, 'ready')
    fallback.dispose()
  }
})
