import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { parseBundle, loadFiles, bundleUrl } from '../dist/importers.js'
import { catalog, findAgent, findWeapon, findMap, mediaURL } from '../dist/assets.js'
import { demo } from '../dist/demo.js'
import { errorNotice } from '../dist/i18n.js'
import { Replay } from '../dist/playback.js'

const file = (name, rows) => new File([rows.map(r => JSON.stringify(r)).join('\r\n')], name)
test('native gzip magic detection rejects malformed input and accepts a v1 bundle', async t => {
  const b = demo()
  b.tracks = [{ p: 1, samples: [0, 1, 2, 3, 4, 5] }]
  const raw = JSON.stringify(b)
  assert.deepEqual((await parseBundle(new Blob([gzipSync(raw)]))).tracks, b.tracks)
  assert.equal((await loadFiles([new File([raw], 'game.vrfview.json')])).version, 1)
  await assert.rejects(() => parseBundle(new Blob([new Uint8Array([31, 139, 0])])), err => errorNotice(err).key === 'jsonError')
  await assert.rejects(() => parseBundle(new Blob(['{}'])), err => errorNotice(err).key === 'bundleError')
  const gone = { slice() { throw new DOMException('file changed', 'NotReadableError') } }
  await assert.rejects(() => parseBundle(gone), err => errorNotice(err).key === 'fileReadError')
  await assert.rejects(() => parseBundle(new Blob(['bad'])), err => errorNotice(err).key === 'jsonError')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream')
  t.after(() => Object.defineProperty(globalThis, 'DecompressionStream', previous))
  Object.defineProperty(globalThis, 'DecompressionStream', { configurable: true, value: undefined })
  await assert.rejects(() => parseBundle(new Blob([gzipSync(raw)])), err => errorNotice(err).key === 'gzipError')
  assert.equal((await parseBundle(new Blob([raw]))).version, 1)
})

test('Valplay actor, property, RPC, shot and server timeline rows resolve with no account metadata', async () => {
  const manifest = file('manifest.json', [{ source_file: 'discard', duration_ms: 60000,
    level_names_and_times: [{ name: '/Game/Maps/Annex/Annex' }], quality: { lost: 0, account_id: 41, matchId: 2 } }])
  const events = file('events.ndjson', [
    { type: 'actor_spawned', time_ms: 1, actor_net_guid: 30, replication_class_path: '/Game/Characters/Wushu/Wushu_PC' },
    { type: 'export_group_received', time_ms: 1, actor_net_guid: 10, payload: { SpawnedCharacter: 30, Subject: 'discard' } },
    { type: 'export_group_received', time_ms: 2, actor_net_guid: 10, export_group_path: '/Script/ShooterGame.BombTeamComponent',
      payload: { 241: { BitCount: 8, Data: 'AA==' } } },
    { type: 'server_timeline_event', time_ms: 10, event_group: 'roundStarted', word0: 0 },
    { type: 'rpc_received', time_ms: 400, function_name: 'MulticastSetPhase', payload: { NewPhase: 4 } },
    { type: 'valorant_shot_received', time_ms: 500, shot: { firing_player_state: 10, equippable: { name: 'Ghost' },
      attack_vectors: [{ x: 1, y: 0, z: 0 }, { x: 0.8, y: 0.6, z: 0 }] } },
    { type: 'server_timeline_event', time_ms: 700, event_group: 'characterDeath', word0: 30, word1: 30 },
    { type: 'rpc_received', time_ms: 1200, function_name: 'BombPlantedRPC', payload: { BombPlanter: 30, PlantLocation: '(1,2,3)' } },
    { type: 'server_timeline_event', time_ms: 1204, event_group: 'spikePlanted' },
    { type: 'export_group_received', time_ms: 1500, payload: {
      RoundResults: [{ RoundNumber: 0, WinningTeam: 'Red', WinningTeamRole: 'defender', RoundResult: 'defuse' }] } },
  ])
  const movement = file('movement.ndjson', [{ time_ms: 2, shooter_character_net_guid: 30,
    position: { x: 10, y: 20, z: 30 }, yaw: 120, pitch: 17 }])
  const b = await loadFiles([movement, manifest, events])
  assert.equal(b.map.name, 'Annex')
  assert.deepEqual(b.provenance.manifest.quality, { lost: 0 })
  assert.equal(b.players[0].team, 'Red')
  assert.equal(b.players[0].agent, 'Wushu')
  assert.equal(b.rounds[0].live, 400)
  assert.equal(b.rounds[0].attack, 'Blue')
  assert.equal(b.events[0].weapon, 'Ghost')
  assert.deepEqual(b.events[0].extraVectors, [[0.8, 0.6, 0]])
  assert.equal(b.events[1].target, 1)
  assert.deepEqual(b.events[2].at, [1, 2, 3])
  assert.equal(b.events[2].site, undefined)
  assert.equal(b.provenance.diagnostics.unknownPlantSite, 1)
  assert.ok(!JSON.stringify(b).includes('discard'))
})

test('Parquet JSONL envelope, row count, parked actors and partial coverage', async () => {
  const header = { type: 'schema', format: 'vrfkit.parquet-jsonl', version: 1, table: 'movement.parquet', rows: 2 }
  const row = { type: 'row', values: { time_ms: 1, character_net_guid: 72, pos_x: 2, pos_y: 3, pos_z: 4, yaw: 5, pitch: 6 } }
  const parked = { type: 'row', values: { ...row.values, pos_x: -50000, pos_z: -49900 } }
  const b = await loadFiles([file('m.jsonl', [header, row, parked]), file('e.jsonl', [
    { ...header, table: 'events.parquet', rows: 1 }, { type: 'row', values: { time1: 20, group: 'characterDeath', word1: 72 } },
  ])])
  assert.deepEqual(b.tracks[0].samples, [1, 2, 3, 4, 5, 6])
  assert.equal(b.players[0].label, 'Actor 1')
  assert.equal(b.provenance.roster, 'actors')
  const replay = new Replay(b)
  assert.equal(replay.pose(1, 1).x, 2)
  assert.equal(replay.pose(1, 2), undefined)
  assert.equal(b.events[0].target, 1)
  assert.equal(b.provenance.diagnostics.parked, 1)
  assert.equal(b.provenance.layers.teams, 'unavailable')
  assert.match(b.provenance.notes[0], /Partial/)
  await assert.rejects(() => loadFiles([file('truncated.jsonl', [header, row])]), /row count/)
  await assert.rejects(() => loadFiles([file('unsupported.jsonl', [{ ...header, version: 2 }])]), /schema/)
})

test('streaming movement preserves corrected samples and last observations before gaps and at EOF', async () => {
  const movement = [1, 4, 12, 12, 1590, 1591, 1594, 1601, 1612, 1614].map((time_ms, x) =>
    ({ time_ms, shooter_character_net_guid: 2, position: { x, y: 5, z: 0 }, yaw: 0, pitch: 0 }))
  const b = await loadFiles([file('movement.ndjson', movement)])
  const samples = b.tracks[0].samples
  assert.deepEqual(samples.filter((_, i) => i % 6 === 0), [1, 12, 1590, 1614])
  assert.deepEqual(samples.filter((_, i) => i % 6 === 1), [0, 3, 4, 9])
  assert.equal(b.provenance.diagnostics.duplicateTimes, 1)
})

test('Valplay attaches only a unique lethal hit, and resolves the revived player and defuser', async () => {
  const manifest = file('manifest.json', [{ duration_ms: 8000, players: [
    { actor_net_guid: 3, character_net_guid: 30 }, { actor_net_guid: 4, character_net_guid: 40 },
  ] }])
  const movement = file('movement.ndjson', [30, 40].map(guid => ({ time_ms: 0, shooter_character_net_guid: guid,
    position: { x: 3, y: 5, z: 0 }, yaw: 0, pitch: 0 })))
  const rpc = (time_ms, function_name, payload) => ({ type: 'rpc_received', time_ms, actor_net_guid: 40, function_name, payload })
  const hit = t => rpc(t, 'MulticastNotifyDamage_Point', { DamagerPlayerState: 3, DamageDealt: 100,
    DamageKilledTarget: true, DamagedBone: 'Head', IsWallPenetration: false,
    EquippableUsed: { NetGuid: 50 }, DamageImpactLocation: { x: 3, y: 1, z: 2 } })
  const kill = time_ms => ({ type: 'server_timeline_event', event_group: 'characterDeath', time_ms, word0: 30, word1: 40 })
  const events = file('events.ndjson', [
    { type: 'actor_spawned', actor_net_guid: 50, time_ms: 0, replication_class_path: '/Equippables/AK/AK' },
    hit(490), kill(510), rpc(2200, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 4, ResurrectorPlayer: 3 }),
    hit(3100), hit(3120), kill(3125), rpc(7500, 'BombDefusedRPC', { DefusingCharacter: 30 }),
    { type: 'server_timeline_event', time_ms: 7510, event_group: 'spikeDefused' },
  ])
  const b = await loadFiles([events, movement, manifest])
  const [first, second] = b.events.filter(e => e.kind === 'kill')
  assert.equal(first.weapon, 'Vandal')
  assert.deepEqual(first.at, [3, 1, 2])
  assert.equal(first.head, true)
  assert.equal(first.wallbang, false)
  assert.equal(second.weapon, undefined)
  assert.equal(b.provenance.diagnostics.unmatchedKillDamage, 1)
  assert.equal(b.events.find(e => e.kind === 'revive').p, 2)
  assert.equal(b.events.find(e => e.kind === 'revive').caster, 1)
  assert.equal(b.events.find(e => e.kind === 'defuse').p, 1)
})

test('contradictory team or pawn claims are counted and never attributed to the last writer', async () => {
  const manifest = file('manifest.json', [{ players: [
    { actor_net_guid: 3, character_net_guids: [30, 31] }, { actor_net_guid: 4, character_net_guid: 31 },
  ] }])
  const movement = file('movement.ndjson', [30, 31].map(guid => ({ time_ms: 0, shooter_character_net_guid: guid,
    position: { x: 3, y: 5, z: 0 }, yaw: 0, pitch: 0 })))
  const events = file('events.ndjson', [0, 1, 0].map((code, time_ms) => ({ type: 'export_group_received',
    actor_net_guid: 3, time_ms, export_group_path: '/Script/ShooterGame.BombTeamComponent', payload: { 241: code } })))
  const b = await loadFiles([events, movement, manifest])
  assert.equal(b.players.length, 2)
  assert.equal(b.tracks.length, 1)
  assert.equal(b.provenance.layers.players, 'partial')
  assert.equal(b.players[0].team, null)
  assert.equal(b.provenance.diagnostics.conflictingTeam, 1)
  assert.equal(b.provenance.diagnostics.ambiguousPawns, 1)
})

test('browser projections suppress contradictory site evidence and duplicate ultimate markers', async () => {
  const prop = (time_ms, payload) => ({ time_ms, type: 'export_group_received', actor_net_guid: 8, payload })
  const events = file('events.ndjson', [
    prop(1, { SpawnedCharacter: 2, UltimateActive: false }),
    prop(3, { UltimateActive: true }),
    { type: 'server_timeline_event', time_ms: 4, event_group: 'characterUltimateUsed', word0: 2 },
    prop(5, { UltimateActive: true }),
    prop(6, { UltimateActive: false }),
    { type: 'server_timeline_event', time_ms: 7, event_group: 'characterUltimateUsed', word0: 2 },
    { type: 'rpc_received', time_ms: 500, function_name: 'BombPlantedRPC', payload: { PlantLocation: '(1,2,3)', PlantSite: 1 } },
    prop(500, { PlantedAtSite: 2 }),
    { type: 'server_timeline_event', time_ms: 501, event_group: 'spikePlanted' },
    prop(700, { DefuseProgress: 0.1 }),
  ])
  const movement = file('movement.ndjson', [{ time_ms: 1, shooter_character_net_guid: 2,
    position: { x: 3, y: 5, z: 0 }, yaw: 0, pitch: 0 }])
  const b = await loadFiles([movement, events])
  assert.deepEqual(b.events.map(e => e.kind), ['ultimate', 'plant', 'progress'])
  assert.equal(b.events[0].p, 1)
  assert.equal(b.events[0].end, 6)
  assert.equal(b.events[1].site, undefined)
  assert.equal(b.provenance.diagnostics.conflictingPlantSite, 1)
  assert.equal(b.provenance.diagnostics.ultimateMarkers, 2)
})

test('class mappings suppress lookalikes and distinguish deployed cage traps from smoke zones', async () => {
  const { placed, damageLabel } = await import('../dist/interchange.js')
  const path = (agent, leaf) => '/Game/Characters/' + agent + '/S0/Ability_Q/' + leaf + '.' + leaf + '_C'
  assert.equal(placed(path('Sarge', 'GameObject_Sarge_4_SmokeManager_Production')), undefined)
  assert.equal(placed(path('Cable', 'GameObject_FishingHook_CageSphere')), undefined)
  assert.equal(placed(path('Gumshoe', 'GameObject_Gumshoe_4_TripWire_SecondWire')), undefined)
  assert.equal(placed(path('Nox', 'GameObject_Nox_WallTrap')).kind, 'trap')
  assert.equal(placed(path('Gumshoe', 'GameObject_Gumshoe_Q_CageTrap')).kind, 'trap')
  assert.deepEqual(placed(path('Gumshoe', 'Zone_Gumshoe_4_Cage')), {
    effectAgent: 'Gumshoe', kind: 'smoke', slot: 4, referenceRadius: 372,
  })
  assert.equal(placed(path('Wushu', 'Zone_Gumshoe_4_Cage')), undefined)
  assert.equal(damageLabel(path('Breach', 'Ability_Breach_4_FusionBlast')), 'Aftershock')
  assert.equal(damageLabel(undefined, 'DmgType_ObjectiveBombPlantExplosion_C'), 'Spike')
})

test('projected effects keep only a public agent name and observed ability differences', async () => {
  const effect = (guid, leaf) => ({
    type: 'actor_spawned', time_ms: 5, actor_net_guid: guid,
    replication_class_path: '/Game/Characters/Gumshoe/PrivateLocation/' + leaf, location: [40, 60, 100],
  })
  const events = file('events.ndjson', [
    effect(10, 'Zone_CyberCage'), effect(11, 'GameObject_Tripwire'),
    { type: 'actor_closed', time_ms: 50, actor_net_guid: 10 },
  ])
  const movement = file('movement.ndjson', [{ time_ms: 1, shooter_character_net_guid: 2,
    position: { x: 3, y: 5, z: 0 }, yaw: 0, pitch: 0 }])
  const b = await loadFiles([movement, events])
  const traps = b.events.filter(e => e.kind === 'trap')
  assert.equal(traps.length, 2)
  assert.equal(traps[0].effectAgent, 'Gumshoe')
  assert.equal(traps[0].slot, 4)
  assert.equal(traps[0].end, 50)
  assert.equal(traps[1].slot, undefined)
  assert.doesNotMatch(JSON.stringify(b), /PrivateLocation/)
})

test('local bundle URL stays on the static origin', () => {
  const base = 'http://127.0.0.1:4173/viewer/'
  assert.equal(bundleUrl('data/demo.json', base).pathname, '/viewer/data/demo.json')
  assert.throws(() => bundleUrl('https://example.invalid/data', base))
})

test('runtime catalog fetch is mocked, omits credentials and matches developer names', async t => {
  const request = t.mock.method(globalThis, 'fetch', async (url, config) => {
    assert.equal(config.credentials, 'omit')
    assert.equal(config.referrerPolicy, 'no-referrer')
    assert.ok(url.endsWith('/agents?isPlayableCharacter=true&language=en-US'))
    return Response.json({ data: [{ displayName: 'Jett', developerName: 'Wushu', role: { displayName: 'Duelist' } },
      { displayName: 'Sova', developerName: 'Hunter' }, { displayName: 'Clove', developerName: 'Smonk' }] })
  })
  const rows = await catalog('agents', new AbortController().signal)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(findAgent(rows, 'Wushu_PC_C').displayName, 'Jett')
  assert.equal(findAgent(rows, 'Sova').developerName, 'Hunter')
  assert.equal(findAgent(rows, 'Smonk').displayName, 'Clove')
  assert.equal(findMap([{ mapUrl: '/Game/Maps/Echo/Echo', displayName: 'Harbor' }], { name: 'Echo', url: '/Game/Maps/Echo/Echo' }).displayName, 'Harbor')
  assert.equal(findWeapon([{ displayName: 'Bandit' }], 'Compact Pistol').displayName, 'Bandit')
  const path = 'https://media.valorant-api.com/agents/test/displayicon.png'
  assert.equal(mediaURL(path), path)
  assert.equal(mediaURL(path + '?q=1'), undefined)
  assert.equal(mediaURL('https://example.invalid/agents/test/displayicon.png'), undefined)
})

test('warm caches retain only the required catalog fields and still work offline', async t => {
  const entries = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original)
    else delete globalThis.caches
  })
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: {
    open: async () => ({
      match: async url => entries.get(url)?.clone(),
      put: async (url, value) => entries.set(url, value),
    }),
  } })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { displayName: 'Example', skins: ['unused'], displayIcon: 'https://example.invalid/test.png' },
  ] }))
  const controller = new AbortController()
  const get = () => catalog('weapons', controller.signal)
  const first = await get()
  assert.equal(first[0].displayIcon, undefined)
  assert.equal(entries.size, 1)
  const [[url, stored]] = entries
  assert.doesNotMatch(await stored.clone().text(), /unused|invalid/)
  fetch.mock.mockImplementation(async () => { throw new Error('Offline') })
  assert.deepEqual(await get(), first)
  assert.equal(fetch.mock.callCount(), 1)
  entries.set(url, new Response(await stored.text(), { headers: { 'x-vrfview-cached-at': '0' } }))
  assert.deepEqual(await get(), first)
  assert.equal(fetch.mock.callCount(), 2)
})

test('JSONL selection order never changes weapon or round evidence', async () => {
  const table = (name, rows) => file(name + '.jsonl', [
    { type: 'schema', format: 'vrfkit.parquet-jsonl', version: 1, table: name, rows: rows.length },
    ...rows.map(values => ({ type: 'row', values })),
  ])
  const actors = table('actors', [
    { actor_net_guid: 8, event: 'open', time_ms: 0, class_path: '/Game/Equippables/Guns/Rifles/AK/Mesh' },
  ])
  const movement = table('movement', [{ character_net_guid: 4, time_ms: 12, pos_x: 1, pos_y: 2, pos_z: 3, yaw: 0, pitch: 0 }])
  const events = table('events', [{ time1: 0, group: 'roundStarted', word0: 0 }])
  const fields = table('fields', [
    { actor_net_guid: 1, time_ms: 0, field_name: 'SpawnedCharacter', value_i64: 4 },
    { actor_net_guid: 4, time_ms: 1, field_name: 'NewCurrentEquippable', value_i64: 8 },
    { actor_net_guid: 2, time_ms: 90, field_name: 'RoundResults[0].RoundNumber', value_i64: 0 },
    { actor_net_guid: 2, time_ms: 90, field_name: 'RoundResults[0].WinningTeam', value_str: 'Red' },
    { actor_net_guid: 2, time_ms: 90, field_name: 'RoundResults[0].WinningTeamRole', value_str: 'defender' },
    { actor_net_guid: 2, time_ms: 90, field_name: 'RoundResults[0].RoundResult', value_str: 'elimination' },
  ])
  for (const files of [[actors, movement, events, fields], [fields, events, movement, actors]]) {
    const b = await loadFiles(files)
    assert.equal(b.states[0].weapon, 'Vandal')
    assert.equal(b.rounds[0].winner, 'Red')
    assert.equal(b.rounds[0].attack, 'Blue')
  }
})

test('redacted projections filter unknown paths, identifiers, malformed locations and clocks', async () => {
  const manifest = file('manifest.json', [{ duration_ms: 42.5, replay_build: 'private-directory',
    level_names_and_times: [{ name: 'private-location' }, { name: '/Game/Maps/Triad/Triad' }],
    quality: { match_uuid: 1, user_puuid: 2, skipped: 5 } }])
  const movement = file('movement.ndjson', [{ time_ms: 1, shooter_character_net_guid: 2,
    position: { x: 3, y: 5, z: 0 }, yaw: 0, pitch: 0 }])
  const events = file('events.ndjson', [
    { type: 'rpc_received', time_ms: 7, function_name: 'BombPlantedRPC', payload: { PlantLocation: '(1,,3)' } },
    { type: 'server_timeline_event', time_ms: 8, event_group: 'spikePlanted' },
    { type: 'valorant_shot_received', time_ms: 9, shot: { firing_player_state: 3, equippable: { name: 'private-name' } } },
  ])
  const doc = await loadFiles([manifest, events, movement])
  assert.equal(doc.map.name, 'Triad')
  assert.equal(doc.events[0].at, undefined)
  assert.equal(doc.events[0].site, undefined)
  assert.doesNotMatch(JSON.stringify(doc), /private-|uuid/)
  assert.deepEqual(doc.provenance.manifest.quality, { skipped: 5 })
})

test('interleaved pawn lifetimes retain distinct observed timestamps', async () => {
  const manifest = file('manifest.json', [{ players: [{ actor_net_guid: 7, character_net_guids: [1, 2] }] }])
  const movement = file('movement.ndjson', [1, 2, 1, 2].map((guid, i) => ({ time_ms: 100 * i, shooter_character_net_guid: guid,
    position: { x: i, y: 0, z: 1 }, yaw: 0, pitch: 0 })))
  const doc = await loadFiles([movement, manifest])
  assert.deepEqual(doc.tracks[0].samples.filter((_, i) => i % 6 === 0), [0, 100, 200, 300])
})

test('an unconfirmed server marker from another player remains a diagnostic', async () => {
  const manifest = file('manifest.json', [{ players: [
    { actor_net_guid: 7, character_net_guid: 1 }, { actor_net_guid: 8, character_net_guid: 2 },
  ] }])
  const movement = file('movement.ndjson', [1, 2].map(guid => ({ time_ms: 0, shooter_character_net_guid: guid,
    position: { x: 1, y: 0, z: 1 }, yaw: 0, pitch: 0 })))
  const events = file('events.ndjson', [
    { type: 'export_group_received', time_ms: 0, actor_net_guid: 7, payload: { UltimateActive: true } },
    { type: 'server_timeline_event', time_ms: 50, event_group: 'characterUltimateUsed', word0: 2 },
  ])
  const doc = await loadFiles([events, movement, manifest])
  assert.deepEqual(doc.events.map(e => e.p), [1])
  assert.equal(doc.provenance.diagnostics.ultimateMarkers, 1)
})

test('partial projections keep lethal hit and plant evidence within played segments', async () => {
  const events = file('events.ndjson', [
    { type: 'server_timeline_event', time_ms: 0, event_group: 'roundStarted', word0: 0 },
    { type: 'rpc_received', time_ms: 50, function_name: 'BombPlantedRPC', payload: { PlantLocation: '(1,2,3)' } },
    { type: 'rpc_received', actor_net_guid: 2, time_ms: 75, function_name: 'MulticastNotifyDamage_Point',
      payload: { DamageDealt: 90, DamagedBone: 'Head', DamageKilledTarget: true } },
    { type: 'server_timeline_event', time_ms: 80, event_group: 'roundStarted', word0: 1 },
    { type: 'server_timeline_event', time_ms: 90, event_group: 'characterDeath', word1: 2 },
    { type: 'server_timeline_event', time_ms: 95, event_group: 'spikePlanted' },
  ])
  const movement = file('movement.ndjson', [{ time_ms: 1, shooter_character_net_guid: 2,
    position: { x: 3, y: 5, z: 0 }, yaw: 0, pitch: 0 }])
  const doc = await loadFiles([movement, events])
  assert.equal(doc.events.find(e => e.kind === 'plant').site, undefined)
  assert.equal(doc.events.find(e => e.kind === 'kill').head, undefined)
})
