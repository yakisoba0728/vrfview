import assert from 'node:assert/strict'
import test from 'node:test'
import { assertSeeks, player } from './seeks.mjs'
import { readFileSync } from 'node:fs'
import classes from '../dist/classes.js'
import { loadFiles } from '../dist/importers.js'
import { labelFor } from '../dist/names.js'
import { Replay } from '../dist/playback.js'
import { CoachingEngine } from '../dist/coaching/index.js'
import {
  actor, call, close, field, fieldSchema, fullRow, manifest, move, ndjson, property, registrySchema, rpc, spawn, table, valMove,
} from './inputs.mjs'

const screenPath = '/Characters/Pandemic/GameObject_Pandemic_E_SmokeScreenManager'
const screenPoint = (t, value, extra = {}) => field(t, 30, 'MulticastAddSmokeScreenPoint.Translation', value,
  { packet_id: t, group_path: screenPath + '_ClassNetCache', compatible_checksum: 2794273677, bit_count: 192, ...extra })

test('redacted projections admit only catalog names and typed counters under the correct parent', async () => {
  const source = manifest({
    level_names_and_times: [{ name: '/game/maps/duality/duality' }],
    quality: { checkpoints_enabled: false, timestamp_ticks: 12, private_label: 1,
      net: { partial_errors: 0, fields: true, packets: 1.5, skipped_bits: -1, unknown: 1 }, fields: 3 },
    adapter: { source_key: 123, losses: { unknown: 2, fabricated_shot_locations: 0 } },
  })
  const data = await loadFiles([source, table('actors', [actor(10, '/Characters/PrivateName/PC'),
    actor(20, '/Characters/wUsHu/Wushu_PC')]), table('movement', [move(10), move(20)])])
  assert.deepEqual(data.map, { name: 'Duality', url: '/Game/Maps/Duality/Duality' })
  assert.deepEqual(data.players.map(p => p.agent), [null, 'Wushu'])
  assert.deepEqual(data.provenance.manifest.quality, { checkpoints_enabled: false, net: { partial_errors: 0 } })
  assert.deepEqual(data.provenance.manifest.adapter, { losses: { fabricated_shot_locations: 0 } })
  assert.doesNotMatch(JSON.stringify(data), /PrivateName|private_label|timestamp_ticks/)
})

test('physical gaps, channels, groups and repeated members separate sparse damage calls', async () => {
  const fn = 'MulticastNotifyDamage_Point', rows = []
  for (const t of [300, 301, 302, 303, 304]) {
    const param = (k, value, channel_index = 1, group_path = '/Script/ShooterGame.DamageableComponent_ClassNetCache') =>
      rows.push(field(t, 20, fn + '.' + k, value, { packet_id: t, channel_index, group_path }))
    param('DamagerPlayerState', 1)
    param('DamageDealt', 20)
    if (t === 300) param('UnusedParameter', 5)
    if (t === 301) rows.push(field(t, 20, 'Unrelated', 9))
    if (t === 304) param('DamageDealt', 10)
    param('bDamageKilledTarget', true, t === 302 ? 2 : 1, t === 303 ? 'Wrong' : undefined)
  }
  const data = await loadFiles([manifest(), table('movement', [move(10), move(20)]), table('fields', rows)])
  const summary = doc => doc.events.filter(e => e.kind === 'damage').map(e => [e.amount, e.p, e.lethal])
  assert.deepEqual(summary(data), [[20, 1, true], ...Array(4).fill([20, 1, undefined]), [10, undefined, true]])
  const calls = [{ DamagerPlayerState: 1, DamageDealt: 20 }, { DamageKilledTarget: true, DamagedBone: 'Head' }]
  const valplay = await loadFiles([manifest(), ndjson('movement', [valMove(10), valMove(20)]),
  ndjson('events', calls.map(payload => ({ time_ms: 300, type: 'rpc_received', actor_net_guid: 20, function_name: fn, payload })))])
  assert.deepEqual(summary(valplay), [[20, 1, undefined]])
})

test('projectile labels resolve at the damage packet across a same-tick close and reopen', async () => {
  const fn = 'MulticastNotifyDamage_Point', payload = { DamageCauser: 31, DamageDealt: 10 }
  const actors = [
    { ...actor(31, '/Characters/Clay/Ability_4/Projectile_Clay_4_Projectile_Secondary', 50), packet_id: 50 },
    { ...close(31, 100), packet_id: 101 },
    { ...actor(31, '/Characters/Clay/Ability_E/Pawn_Clay_E_Boomba', 100), packet_id: 103 },
  ]
  const packets = [100, 101, 102, 103], moves = [move(10), move(20)]
  const events = [...actors.map(r => ({ ...r, type: r.event === 'open' ? 'actor_spawned' : 'actor_closed',
    replication_class_path: r.class_path })), ...packets.map(packet_id => ({ type: 'rpc_received', time_ms: 100,
    packet_id, actor_net_guid: 20, function_name: fn, payload }))].sort((a, b) => a.packet_id - b.packet_id)
  for (const files of [
    [table('actors', actors), table('fields', packets.flatMap(packet => rpc(100, 20, fn, payload, packet))), table('movement', moves)],
    [ndjson('events', events), ndjson('movement', moves)],
    [ndjson('events', events.map(({ packet_id, ...row }) => row)), ndjson('movement', moves)],
  ]) {
    const doc = await loadFiles([manifest(), ...files])
    assert.deepEqual(doc.events.filter(e => e.kind === 'damage').map(e => e.weapon), ['Paint Shells', undefined, undefined, 'Boom Bot'])
  }

  const registry = table('net_guids', [{ net_guid: 71, path: 'HealthDamageSection', outer_net_guid: 20 }])
  const handshake = property(10, 10, { PlayerState: 1 })
  for (const count of [1, 4]) {
    const rows = [field(10, 10, 'PlayerState', 1), ...packets.slice(0, count).flatMap(p => rpc(100, 20, fn, payload, p))]
    const ordered = events.filter(r => r.type !== 'rpc_received' || r.packet_id < 100 + count).map(({ packet_id, ...row }) => row)
    const data = await loadFiles([manifest({ adapter: { field_rows_read: rows.length, net_guid_rows_read: 1 } }),
      registry, table('fields', rows.map(fullRow), false, fieldSchema), ndjson('events', [handshake, ...ordered]), ndjson('movement', moves)])
    assert.deepEqual(data.events.filter(e => e.kind === 'damage').map(e => e.weapon),
      count === 1 ? ['Paint Shells'] : Array(4).fill(undefined))
  }
})

test('regional damage overrules ambiguous neck and head bones across numeric and named payloads', async () => {
  const rows = [[1, 'Neck'], [0, 'Head'], [2, 'L_Knee'], [5, 'Head'], [undefined, 'Neck'], [undefined, 'Head']]
  const names = ['normal', 'headshot', 'legshot', '', '', 'invalid']
  const sources = [table('fields', rows.flatMap(([region, DamagedBone], i) =>
    rpc(100 + i, 20, 'MulticastNotifyDamage_Point', { DamageDealt: 5, DamagedBone, RegionalDamage: region,
      bEquippableUsedZoomed: !i, bDamageKilledTarget: !i, DamagerPlayerState: 1 }))),
  ndjson('events', rows.map(([region, DamagedBone], i) => ({ time_ms: 100 + i, actor_net_guid: 20, type: 'rpc_received',
    function_name: 'MulticastNotifyDamage_Point', payload: { DamageDealt: 5, DamagedBone, EquippableUsedZoomed: !i,
      RegionalDamage: region === undefined ? undefined : 'regional_damage__' + names[region],
      DamageKilledTarget: !i, DamagerPlayerState: 1 } })))]
  for (const source of sources) {
    const movement = source.name.endsWith('.ndjson') ?
      ndjson('movement', [valMove(10), valMove(20)]) : table('movement', [move(10), move(20)])
    const doc = await loadFiles([manifest(), source, movement])
    assert.deepEqual(doc.events.filter(e => e.kind === 'damage').map(e => [e.hitRegion, e.head, e.zoomed]), [
      ['head', true, true], ['normal', false, false], ['legs', false, false],
      [undefined, undefined, false], [undefined, undefined, false], [undefined, true, false],
    ])
  }
})

test('sparse shot directions keep numeric order, one firing record and a separate measured count', async () => {
  const names = ['FiringPlayerState', 'NumProjectiles', ...Array.from({ length: 15 }, (_, i) => 'AttackVector.' + (i + 1))]
  const metadata = manifest({ net_field_export_groups: [{ path: 'NetworkGameplayTagNodeIndex',
    fields: names.map((key, handle) => ({ name: 'FiringState.' + key, handle })) }] })
  const a = [1, 0, 0], b = [0, 1, 0], origin = [4, 5, 6]
  const cases = [
    [[[3, b], [2, a]], 5, [a, b]], [[[15, b]], undefined, [b]],
    [[[1, a], [2, 'bad'], [3, b]], 3, [a, b]], [[], 0, []], [[], undefined, []],
  ]
  const fields = cases.flatMap(([pairs, count], i) => rpc(10 + i, 30, 'ReplayPlayContinuousEffectAtLocation', {
    248: '(4,5,6)', ObjectValues: JSON.stringify([{ tag: 0, value: 1 }]),
    FloatValues: JSON.stringify([{ tag: 1, value: count }]),
    VectorValues: JSON.stringify(pairs.map(([n, value]) => ({ tag: n + 1, value }))),
  }))
  const rows = cases.map(([, num_projectiles, attack_vectors], i) => ({ type: 'valorant_shot_received', time_ms: 10 + i,
    shot: { location: origin, firing_player_state: 1, num_projectiles, attack_vectors } }))
  const typed = await loadFiles([metadata, table('fields', fields), table('movement', [move(10)])])
  const valplay = await loadFiles([manifest(), ndjson('events', rows), ndjson('movement', [move(10)])])
  const packed = await loadFiles([new File([JSON.stringify(typed)], 'sample.json')])
  for (const doc of [typed, valplay, packed]) {
    const shots = doc.events.filter(e => e.kind === 'shot')
    assert.deepEqual(shots.map(e => [e.at, e.projectileCount, e.vector, e.extraVectors]),
      cases.map(([, count, rays]) => [origin, count, rays[0], rays[1] && [rays[1]]]))
  }
  assert.equal(typed.provenance.diagnostics.incompleteShots, 3)
  assert.equal(valplay.provenance.diagnostics.incompleteShots, 2)
})

test('compressed arbitrary JSONL names resolve typed components, repeated calls, firing tags and slots in either order', async () => {
  const tags = ['FiringPlayerState', 'FiringState', 'AttackVector.1', 'AmmoRemaining', 'AttackVector.2', 'AttackVector.3']
  const metadata = manifest({ net_field_export_groups: [{ path: 'NetworkGameplayTagNodeIndex',
    fields: tags.map((key, handle) => ({ name: 'FiringState.' + key, handle })) }] })
  const actors = table('actors', [actor(10, '/Characters/Wushu/Wushu_PC'), actor(20, '/Characters/Hunter/Hunter_PC'),
    actor(30, '/Equippables/Guns/Rifles/AK/Weapon'), actor(31, '/Characters/Wushu/Ability_Q/Ability_Wushu_Q'),
    actor(32, '/Equippables/Armor/HeavyArmorItem')])
  const registry = table('net_guids', [[101, 'HealthDamageSection', 20], [102, 'AttachedDamageSection', 32],
    [103, 'MagazineAmmo', 30], [104, 'ReserveAmmo', 30], [105, 'EquippableStateMachine', 30],
    [106, 'ReloadState', 30], [110, 'FiringState', 30]].map(([net_guid, path, outer_net_guid]) => ({ net_guid, path, outer_net_guid })))
  const movement = table('movement', [move(10), move(20), move(10, 790), move(20, 790)])
  const events = table('events', [{ time1: 0, group: 'roundStarted', word0: 1 },
    { time1: 600, group: 'characterDeath', word0: 10, word1: 20 }])
  const slot = (handle, compatible_checksum, content) => [
    field(1, 10, 'ItemSlots', handle + 200, { group_path: '/Script/ShooterGame.AresInventory', handle, compatible_checksum }),
    field(2, 10, 'Contents', content, { group_path: '/Script/ShooterGame.ItemSlot', object_net_guid: handle + 200,
      handle: 0, compatible_checksum: 914122246 }),
  ]
  const hit = (health, lethal) => rpc(600, 20, 'MulticastNotifyDamage_Point', {
    DamagerPlayerState: 1, EquippableUsed: 30, DamageDealt: 50, DamageTaken: 40, bDamageKilledTarget: lethal,
    bIsWallPenetration: false, DamagedBone: 'Neck', RegionalDamage: 1, bEquippableUsedZoomed: true,
    'LifeChangeEvents[0].ChangedComponent': 101, 'LifeChangeEvents[0].LifeResult': health,
  })
  const fields = table('fields', [
    ...slot(2, 3092365079, 30), ...slot(3, 15587442, 0), ...slot(13, 1867528214, 32), ...slot(6, 926099520, 31),
    field(4, 30, 'Owner', 10), field(10, 10, 'NewCurrentEquippable', 30),
    field(11, 30, 'AuthResourceAmount', 17, { object_net_guid: 103, compatible_checksum: 4065072363 }),
    field(12, 30, 'AuthResourceAmount', 75, { object_net_guid: 104, compatible_checksum: 4065072363 }),
    field(14, 30, 'CurrentState', 106, { object_net_guid: 105, compatible_checksum: 4056670932 }),
    ...rpc(20, 10, 'MulticastSectionLifeChange', { 'LifeChangeEvents[0].ChangedComponent': 102, 'LifeChangeEvents[0].LifeResult': 42 }),
    field(50, 1, 'Money', 300), field(51, 1, 'Money', 5000, { compatible_checksum: 1 }),
    field(60, 2, 'SpawnedCharacter', 10, { compatible_checksum: 1 }), field(60, 3, 'SpawnedCharacter', 10),
    ...rpc(100, 50, 'MulticastSetPhase', { NewPhase: 4 }),
    field(200, 10, 'CurrentEquippable', 31),
    ...rpc(500, 30, 'ReplayPlayContinuousEffectAtLocation', { 248: '(1,2,3)',
      ObjectValues: JSON.stringify([{ tag: 0, value: 1 }, { tag: 1, value: 110 }]),
      VectorValues: JSON.stringify([{ tag: 5, value: [0, 0, 1] }, { tag: 2, value: [1, 0, 0] }, { tag: 4, value: [0, 1, 0] }]),
      FloatValues: JSON.stringify([{ tag: 3, value: 16 }]) }),
    ...hit(40, false), ...hit(0, true),
    field(660, 10, 'NewCurrentEquippable', 31),
    ...rpc(680, 10, 'AbilityCastsThisRound[0]', { Player_1: 'local-test', Slot: 4, Round: 1, RoundPhase: 4, CastTime: 0.55 }),
  ], true)
  const files = [fields, registry, movement, events, metadata, actors]
  const doc = await loadFiles(files)
  assert.deepEqual(doc, await loadFiles(files.reverse()))
  assert.doesNotMatch(JSON.stringify(doc), /local-test|FiringState|Equippables/)
  assert.equal(doc.provenance.diagnostics.unverifiedFieldLayout, 2)
  assert.deepEqual(doc.rounds[0].loadouts, [{ p: 1, primary: 'Vandal', sidearm: null, armorType: 'Heavy' }])
  const replay = new Replay(doc), live = player(replay, 200)
  assert.deepEqual([live.credits, live.weapon, live.armor, live.magazineAmmo, live.reserveAmmo, live.reloading],
    [300, 'Vandal', 42, 17, 75, true])
  assert.equal(player(replay, 660).equippedSlot, 4)
  assert.equal(player(replay, 660).magazineAmmo, undefined)
  assert.equal(player(replay, 600, 2).hp, 0)
  assert.equal(player(replay, 599, 2).hp, undefined)
  assert.deepEqual(doc.events.filter(e => e.kind === 'damage').map(e => e.taken), [40, 40])
  assert.deepEqual(doc.events.find(e => e.kind === 'shot').vector, [1, 0, 0])
  assert.deepEqual(doc.events.find(e => e.kind === 'shot').extraVectors, [[0, 1, 0], [0, 0, 1]])
  assert.equal(doc.events.find(e => e.kind === 'ability').t, 650)
  const kill = replay.killList[0]
  assert.deepEqual([kill.hitRegion, kill.zoomed], ['head', true])
  assert.deepEqual([kill.p, kill.target, kill.weapon, kill.head, kill.wallbang], [1, 2, 'Vandal', true, false])
  const partial = await loadFiles([actors, fields, movement, events, metadata])
  assert.equal(partial.provenance.layers.hp, 'unavailable')
  assert.equal(partial.provenance.layers.magazineAmmo, 'unavailable')
})

test('carrier lifetimes, Wingman, interruptions, section progress and the observed site survive fields-first input', async () => {
  const actors = table('actors', [actor(10, '/Characters/AggroBot/AggroBot_PC'), actor(20, '/Characters/Wushu/Wushu_PC'),
    actor(5, '/Equippables/Bomb/BombEquippable'), actor(6, '/GroundPickup', 10),
    actor(7, '/Characters/AggroBot/Pawn_Aggrobot_SeekerNade', 100), close(5, 500), close(7, 510), actor(8, '/TimedBomb', 500)])
  const movement = table('movement', [move(10), move(20), move(7, 100, 40), move(7, 230, 80), move(7, 430, 100)])
  const events = table('events', [{ time1: 500, group: 'spikePlanted' }, { time1: 5000, group: 'spikeDefused' }])
  const fields = table('fields', [field(1, 5, 'Owner', 10), field(10, 5, 'Owner', 6), field(100, 7, 'Instigator', 10),
    field(200, 5, 'Owner', 7), ...rpc(270, 5, 'BombPlantStartRPC', { Planter: 7 }), field(280, 5, 'BombPlantCancelRPC', 0),
    ...rpc(290, 5, 'BombPlantStartRPC', { Planter: 7 }), ...rpc(500, 5, 'BombPlantedRPC', { BombPlanter: 7, PlantLocation: '(10,20,40)' }),
    field(510, 8, 'PlantedAtSite', 1), field(520, 8, 'TimeRemainingToExplode', 45),
    field(600, 8, 'CurrentDefuser', 20), field(4100, 8, 'CurrentDefuseSection', 1), field(4150, 8, 'CurrentDefuser', 0),
    field(4250, 8, 'CurrentDefuser', 20), ...rpc(5000, 8, 'BombDefusedRPC', { DefusingCharacter: 20 })])
  const doc = await loadFiles([fields, actors, movement, events, manifest()])
  const replay = new Replay(doc)
  assert.equal(doc.players.length, 2)
  assert.equal(doc.events.find(e => e.summon).end, 510)
  assert.equal(doc.events.find(e => e.kind === 'planting').outcome, 'cancelled')
  assert.equal(replay.frame(5000).spike.defuser, 2)
  assert.equal(replay.frame(4150).spike.status, 'planted')
  assert.equal(replay.frame(4150).spike.section, 1)
  assert.equal(replay.frame(500).spike.site, 'B')
  assert.equal(replay.frame(500).spike.planterProxy, 'Wingman')
  assert.equal(replay.frame(240).spike.carrier, 1)
  assert.equal(player(replay, 240).carrier, false)
  assert.equal(replay.frame(240).spike.at[0], 80)
  assert.equal(replay.frame(15).spike.status, 'dropped')
  assert.equal(player(replay, 2).carrier, true)
})

test('valplay tracks shifting cast entries, equal casts, a controlled form and a later weapon class', async () => {
  const cast = { Player_6: 'local-test', Round_4: 9, RoundPhase_3: 4, Slot_2: 5, CastTime_0: 0.3, CastLocation_12: [22, 54, -1] }
  const events = ndjson('events', [
    spawn(10, '/Characters/Rift/Rift_PC'), spawn(20, '/Characters/Wushu/Wushu_PC'),
    spawn(30, '/Characters/Rift/Rift_TargetingForm_PC'),
    { type: 'server_timeline_event', event_group: 'roundStarted', word0: 9, time_ms: 0 },
    spawn(1, '/Game/GameModes/Bomb/BombPlayerState'),
    property(0, 1, { Owner: 90, SpawnedCharacter: 10 }), property(0, 10, { Owner: 90, PlayerState: 1 }),
    property(0, 30, { Instigator: 10, Owner: 90, PlayerState: 1 }), call(100, 60, 'MulticastSetPhase', { NewPhase: 4 }),
    property(400, 30, { AbilityCastsThisRound: [{ Index: 0, ...cast }] }),
    property(410, 30, { AbilityCastsThisRound: [{ Index: 1, ...cast }] }),
    property(420, 30, { AbilityCastsThisRound: [{ Index: 0, ...cast }, { Index: 1, ...cast }] }),
    property(510, 30, { AbilityCastsThisRound: [{ Index: 1, CastTime_0: 0.4, Slot_2: 3 }] }),
    property(520, 30, { AbilityCastsThisRound: [] }),
    property(530, 30, { AbilityCastsThisRound: [{ Index: 1, CastTime_0: 0.42 }] }),
    property(540, 20, { AbilityCastsThisRound: [{ Index: 0, ...cast }] }),
    property(550, 10, { NewCurrentEquippable: 42 }),
    call(551, 20, 'MulticastNotifyDamage_Point', { EquippableUsed: { NetGuid: 42 }, DamageDealt: 26, DamagerPlayerState: 1 }),
    spawn(42, '/Equippables/Guns/Rifles/AK/Weapon', 552),
    spawn(43, '/Characters/Deadeye/Ability_X/Gun_Deadeye_X_Giantslayer_Prototype_FIreRatePrototype', 610),
    property(630, 10, { NewCurrentEquippable: 43 }),
  ])
  const movement = ndjson('movement', [move(10), move(20), move(30), move(10, 800)])
  const doc = await loadFiles([movement, manifest(), events])
  assert.equal(doc.players.length, 2)
  assert.deepEqual(doc.events.filter(e => e.kind === 'ability').map(e => [e.p, e.t, e.slot]),
    [[1, 400, 5], [1, 400, 5], [1, 500, 3]])
  assert.equal(doc.provenance.diagnostics.unplacedCast, 1)
  assert.equal(doc.events.at(-1).weapon, 'Vandal')
  assert.equal(player(new Replay(doc), 550).weapon, 'Vandal')
  assert.equal(player(new Replay(doc), 630).weapon, 'Tour de Force')
  await assert.rejects(loadFiles([events, movement, movement]), error => error.notice.key === 'filesError')
})

test('matching typed fields restore grouped life writes without duplicating valplay events', async () => {
  const registry = table('net_guids', [{ net_guid: 101, path: 'HealthDamageSection', outer_net_guid: 20 }])
  const events = ndjson('events', [
    { type: 'server_timeline_event', event_group: 'roundStarted', word0: 0, time_ms: 0 },
    property(10, 10, { PlayerState: 1 }),
    { type: 'rpc_received', time_ms: 100, actor_net_guid: 20, function_name: 'MulticastNotifyDamage_Base',
      payload: { DamageDealt: 28.5, DamagerPlayerState: 1 } },
    { type: 'valorant_shot_received', time_ms: 95, shot: { firing_player_state: 1, ammo_remaining: 22 } },
  ])
  const rows = [
    field(10, 10, 'PlayerState', 1),
    field(10, 1, 'Subject', 'local-actor', { compatible_checksum: 739601100 }),
    ...rpc(30, 60, 'MulticastSetPhase', { NewPhase: 4 }),
    ...rpc(80, 10, 'AbilityCastsThisRound[0]', { Player: 'local-actor', Round: 0, Slot: 5, CastTime: 0.05, RoundPhase: 4 }),
    field(100, 20, 'MulticastNotifyDamage_Base.DamageDealt', 28.5),
    ...rpc(100, 20, 'MulticastNotifyDamage_Base', { DamagerPlayerState: 1,
      'LifeChangeEvents[0].ChangedComponent': 101, 'LifeChangeEvents[0].LifeResult': 72 }),
  ]
  const source = (count = rows.length) => manifest({ adapter: { net_guid_rows_read: 1, field_rows_read: count },
    players: [{ actor_net_guid: 1, character_net_guid: 10 }, { actor_net_guid: 2, character_net_guid: 20 }] })
  const movement = ndjson('movement', [move(10), move(20), move(20, 150)])
  const fields = table('fields', rows.map(fullRow), true, fieldSchema)
  const doc = await loadFiles([movement, fields, events, registry, source()])
  assert.deepEqual(doc.events.map(e => e.kind), ['ability', 'shot', 'damage'])
  assert.deepEqual([doc.events[0].t, doc.events[0].slot], [80, 5])
  for (const data of [doc, await loadFiles([movement, events, source()])]) {
    assert.deepEqual(data.events.filter(e => e.kind === 'damage').map(e => [e.p, e.target, e.amount]), [[1, 2, 28.5]])
  }
  assert.equal(JSON.stringify(doc).includes('local-actor'), false)
  assert.equal(player(new Replay(doc), 100, 2).hp, 72)
  const mismatch = table('fields', [field(10, 10, 'PlayerState', 2), ...rows.slice(1)].map(fullRow), false, fieldSchema)
  for (const group of [[source(), fields], [source(9), fields, registry], [source(), mismatch, registry]]) {
    await assert.rejects(loadFiles([movement, events, ...group]), e => e.notice.key === 'fieldCompanionError')
  }
  for (const schema of [undefined, fieldSchema.filter(c => c.name !== 'value_f64'),
    fieldSchema.map(c => c.name === 'value_bool' ? { ...c, encoding: 'json_string' } : c), [...fieldSchema, fieldSchema[1]]]) {
    const partial = table('fields', rows.map(fullRow), false, schema)
    await assert.rejects(loadFiles([movement, events, source(), registry, partial]), e => e.notice.key === 'fieldCompanionError')
  }
  for (const invalid of [{ value_f64: undefined }, { value_f64: null, value_i64: 72.5 }, { value_i64: 1 }]) {
    const broken = rows.map(fullRow)
    Object.assign(broken.at(-1), invalid)
    await assert.rejects(loadFiles([movement, events, source(), registry, table('fields', broken, false, fieldSchema)]),
      e => e.notice.key === 'fieldCompanionError')
  }
  const pair = data => loadFiles([movement, events, source(data.length), registry, table('fields', data.map(fullRow), false, fieldSchema)])
  const amount = rows.findIndex(r => r.field_name.endsWith('.DamageDealt'))
  for (const change of [{ actor_net_guid: '20' }, { actor_net_guid: 10 }, { field_name: 9 }, { field_name: null },
    { field_name: 'MulticastNotifyDamage_Point.DamageDealt' }, { object_net_guid: 4 }, { packet_id: 77 },
    { value_f64: null }, { value_f64: 30 }, { group_path: 5 }, { handle: -1 }, { compatible_checksum: '13' },
    { raw_bits: '01x2' }, { raw_bits: '0' }, { time_ms: 101 }]) {
    await assert.rejects(pair(rows.with(amount, { ...rows[amount], ...change })), e => e.notice.key === 'fieldCompanionError')
  }
  await assert.rejects(pair([...rows, field(10, 10, 'PlayerState', 2)]), e => e.notice.key === 'fieldCompanionError')
  const valid = await pair([field(10, 10, 'PlayerState', 2), ...rows,
    { time_ms: 200, actor_net_guid: 20, field_name: null, raw_bits: '00' }])
  assert.equal(valid.events.at(-1).amount, 28.5)
})

test('valplay accepts a matching registry and verifies ammo layouts and explicit weapon evidence', async () => {
  const update = (actor_net_guid, object_net_guid, payload, export_group_path) =>
    ({ type: 'export_group_received', time_ms: 10, actor_net_guid, object_net_guid, export_group_path, payload })
  const path = '/Script/ShooterGame.AmmoComponent'
  const source = (rows = 3, checksum = 4065072363) => manifest({ adapter: { net_guid_rows_read: rows },
    net_field_export_groups: [{ path, fields: [{ name: 'AuthResourceAmount', compatible_checksum: checksum }] }] })
  const registry = table('net_guids', [
    { net_guid: 100, path: 'MagazineAmmo', outer_net_guid: 30 },
    { net_guid: 101, path: 'FiringState', outer_net_guid: 30 },
    { net_guid: 102, path: 'DmgType_FallDamage_C' },
  ], true)
  const movement = ndjson('movement', [move(10), move(20)])
  const events = name => ndjson('events', [
    spawn(10, '/Characters/Sprinter/Sprinter_PC'), spawn(20, '/Characters/Wushu/Wushu_PC'),
    spawn(30, '/Equippables/Guns/Rifles/AK/Weapon'),
    update(30, 30, { Owner: 10 }), update(10, 10, { NewCurrentEquippable: 30 }),
    update(30, 100, { AuthResourceAmount: 17 }, path),
    { type: 'valorant_shot_received', time_ms: 30, shot: { firing_state: 101, firing_player_state: 1,
      equippable: name ? { name } : null } },
    { type: 'rpc_received', time_ms: 50, actor_net_guid: 20, function_name: 'MulticastNotifyDamage_Base',
      payload: { DamageDealt: 12, DamageType: 102, DamagerPlayerState: 2 } },
  ])
  const full = await loadFiles([movement, source(), events(), registry])
  assert.deepEqual(full.events.map(e => e.weapon), ['Vandal', 'Fall damage'])
  assert.equal(player(new Replay(full), 30).magazineAmmo, 17)
  const sparse = await loadFiles([movement, source(), events()])
  assert.deepEqual(sparse.events.map(e => e.weapon), [undefined, undefined])
  assert.equal(player(new Replay(sparse), 30).magazineAmmo, undefined)
  const incompatible = await loadFiles([movement, source(3, 1), events(), registry])
  assert.equal(player(new Replay(incompatible), 30).magazineAmmo, undefined)
  for (const pair of [[source(8), events()], [source(), events('Phantom')], [manifest(), events()]]) {
    await assert.rejects(loadFiles([movement, registry, ...pair]), e => e.notice.key === 'registryError')
  }
  const valid = { net_guid: 100, path: 'MagazineAmmo', outer_net_guid: 30 }
  for (const other of [
    table('net_guids', [valid], false, registrySchema.slice(0, 2)),
    table('net_guids', [{ ...valid, outer_net_guid: 31 }]),
  ]) await assert.rejects(loadFiles([movement, source(1), events(), other]), e => e.notice.key === 'registryError')
  await assert.rejects(loadFiles([movement, source(2), events(), table('net_guids', [valid, valid])]),
    e => e.notice.key === 'registryError')
  await assert.rejects(loadFiles([events(), movement, table('movement', [move(10)])]), e => e.notice.key === 'filesError')
})

test('radius components belong to a single deployed anchor or cage at its opening', async () => {
  const path = '/Script/ShooterGame.AbilityRadiusComponent'
  const group = { group_path: path, compatible_checksum: 3152283665, object_net_guid: 60 }
  const cage = '/Characters/Gumshoe/Zone_Gumshoe_Q_Cage'
  const anchor = '/Characters/Deadeye/GameObject_Deadeye_E_Teleporter_Tether'
  const registry = table('net_guids', [
    { net_guid: 60, path: 'AbilityRadius', outer_net_guid: 30 },
    { net_guid: 61, path: 'AbilityRadius', outer_net_guid: 40 },
  ])
  const actors = table('actors', [actor(10, '/Characters/Deadeye/Deadeye_PC'), actor(30, cage, 10),
    actor(40, anchor, 10), close(40, 600), close(30, 800), actor(30, cage, 900)])
  const fields = table('fields', [
    field(10, 30, 'RuntimeRadius', 343, group), field(10, 40, 'Instigator', 10),
    field(10, 40, 'RuntimeRadius', 1800, { ...group, object_net_guid: 61 }),
    ...[{ compatible_checksum: 1 }, { compatible_checksum: undefined }, { group_path: 'other' },
      { object_net_guid: 61 }].map(extra => field(10, 30, 'RuntimeRadius', 900, { ...group, ...extra })),
    field(20, 30, 'RuntimeRadius', 400, group),
  ])
  const movement = table('movement', [move(10)])
  const doc = await loadFiles([fields, actors, movement, registry, manifest()])
  const [smoke, later] = doc.events.filter(e => e.kind === 'smoke')
  const tether = doc.events.find(e => e.summon)
  assert.deepEqual([smoke.radius, smoke.referenceRadius, later.radius, later.referenceRadius], [343, undefined, undefined, 345])
  assert.deepEqual([tether.radius, tether.slot, tether.p, tether.end], [1800, 5, 1, 600])

  const events = ndjson('events', [
    { type: 'actor_spawned', time_ms: 10, actor_net_guid: 30, replication_class_path: cage, location: [20, 40, 2] },
    { type: 'export_group_received', time_ms: 10, actor_net_guid: 30, object_net_guid: 60,
      export_group_path: path, payload: { RuntimeRadius: 344 } },
  ])
  const source = checksum => manifest({ adapter: { net_guid_rows_read: 2 },
    net_field_export_groups: [{ path, fields: [{ name: 'RuntimeRadius', compatible_checksum: checksum }] }] })
  for (const [checksum, radius] of [[3152283665, 344], [1, undefined]]) {
    const data = await loadFiles([ndjson('movement', [move(10)]), registry, events, source(checksum)])
    assert.equal(data.events.find(e => e.kind === 'smoke').radius, radius)
  }
})

test('screen translations require a verified actor layout and agreeing representations in the current lifetime', async () => {
  const flame = '/Characters/Phoenix/GameObject_Phoenix_Q_FlameWallManager_Production'
  const other = '/Characters/Phoenix/Phoenix_PC', actors = table('actors', [
    actor(30, screenPath), actor(40, other), { ...close(30, 100), packet_id: 100 },
    { ...actor(30, flame, 100), packet_id: 102 }, close(30, 300),
  ])
  const bytes = Buffer.alloc(24)
  bytes.writeDoubleLE(50)
  const raw_bits = bytes.toString('hex'), group_path = flame + '_ClassNetCache'
  const rows = [screenPoint(10, '(1,2,3)'), screenPoint(20, '(50,0,0)', { raw_bits }),
    screenPoint(30, 'malformed', { raw_bits }), screenPoint(31, '(48,0,0)', { raw_bits }),
    screenPoint(32, '(50,0,0)', { object_net_guid: 75 }), screenPoint(33, '(50,0,0)', { compatible_checksum: null }),
    screenPoint(34, '(50,0,0)', { raw_bits: '00' }),
    ...[35, 36].map(t => screenPoint(t, '(50,0,0)', { actor_net_guid: 40, group_path: other + '_ClassNetCache' })),
    field(40, 30, 'WallActivated', true), screenPoint(100, '(55,0,0)', { group_path, packet_id: 101 }),
    screenPoint(100, '(60,0,0)', { group_path, packet_id: 102 }), screenPoint(120, undefined, { group_path, raw_bits }),
    screenPoint(301, '(50,0,0)', { group_path })]
  const doc = await loadFiles([manifest(), actors, table('fields', rows), table('movement', [move(10)])])
  assert.equal(doc.provenance.diagnostics.rejectedWallPoint, 9)
  assert.deepEqual(doc.events.filter(e => e.kind === 'wall').map(e => [e.t, e.end, e.points]),
    [[40, 100, [[1, 2], [50, 0]]], [100, 300, [[60, 0], [50, 0]]]])
  const name = 'MulticastAddSmokeScreenPoint'
  const events = ndjson('events', [
    spawn(30, screenPath),
    ...[10, 20, 30].map(t => ({ type: 'rpc_received', function_name: name, time_ms: t, actor_net_guid: 30,
      object_net_guid: t === 30 ? 70 : undefined, payload: { Translation: [t, 2, 3] } })),
    property(40, 30, { WallActivated: true }),
  ])
  for (const compatible_checksum of [undefined, 2794273677]) {
    const path = screenPath + '.GameObject_Pandemic_E_SmokeScreenManager_C:' + name
    const meta = manifest({ net_field_export_groups: [{ path, fields: [{ name: 'Translation', compatible_checksum }] }] })
    const data = await loadFiles([meta, events, ndjson('movement', [move(10)])])
    assert.deepEqual(data.events.find(e => e.kind === 'wall')?.times, compatible_checksum ? [10, 20] : undefined)
  }
})

test('screen activation windows, independently broken sections and paired tripwires respect observed lifetimes', async () => {
  const actors = table('actors', [actor(10, '/Characters/Pandemic/Pandemic_PC'), actor(20, '/Characters/Gumshoe/Gumshoe_PC'),
    actor(30, '/Characters/Pandemic/GameObject_Pandemic_E_SmokeScreenManager'),
    actor(40, '/Characters/Gumshoe/GameObject_Gumshoe_E_TripWire', 10),
    actor(41, '/Characters/Gumshoe/GameObject_Gumshoe_E_TripWire_SecondWire', 10, 300),
    actor(50, '/Characters/Thorne/GameObject_Thorne_E_Wall_Fortifying', 10),
    { ...actor(51, '/Characters/Thorne/GameObject_Thorne_E_Wall_Segment_Fortifying', 11), spawn_yaw: 0 },
    actor(60, '/Characters/Pandemic/GameObject_Pandemic_4_SmokeZone', 12),
    close(41, 90), close(40, 100), close(51, 120), close(50, 200), close(30, 270), close(60, 300)])
  const fields = table('fields', [
    field(0, 30, 'Instigator', 10),
    screenPoint(1, '(25,55,0)'),
    screenPoint(4, '(50,100,0)'),
    ...[40, 41].flatMap(id => [field(10, id, 'Owner', 90), field(10, id, 'Instigator', 20)]),
    field(11, 51, 'Owner', 50), field(12, 60, 'Instigator', 10),
    field(20, 30, 'WallActivated', true), field(50, 30, 'WallActivated', false),
    field(80, 60, 'ReplicatedMovement', JSON.stringify({ location: { x: 150, y: 200, z: 5 } })),
    field(85, 60, 'ReplicatedMovement', 'unavailable'), field(90, 51, 'IsAlive_0', false, { compatible_checksum: 42 }),
    field(95, 51, 'IsAlive_0', false, { compatible_checksum: 445799890 }),
    field(120, 30, 'WallActivated', true), field(145, 30, 'MulticastBeginDissipate', 0),
    field(200, 30, 'WallActivated', false), field(220, 60, 'MulticastBeginDissipate', 0),
  ])
  const doc = await loadFiles([fields, actors, table('movement', [move(10), move(20)]), manifest()])
  const screens = doc.events.filter(e => e.kind === 'wall' && e.slot === 5)
  assert.deepEqual(screens.map(e => [e.t, e.end, e.fadeAt, e.p]), [[20, 50, undefined, 1], [120, 200, 145, 1]])
  assert.deepEqual(screens[0].times, [1, 4])
  const wire = doc.events.find(e => e.kind === 'trap')
  assert.deepEqual([wire.p, wire.end, wire.points], [2, 90, [[100, 200], [300, 200]]])
  assert.deepEqual(doc.events.find(e => e.segments).segments, [{ t: 11, end: 95, points: [[100, 330], [100, 70]] }])
  const smoke = doc.events.find(e => e.kind === 'smoke')
  assert.deepEqual([smoke.p, smoke.motion, smoke.fadeAt, smoke.end, smoke.referenceRadius], [1, [80, 150, 200, 5], 220, 300, 450])
})

test('wall points require exact layouts and matching actors in both interchange formats', async () => {
  const path = '/Characters/Sprinter/GameObject_Sprinter_4_Tunnel'
  const name = 'MulticastAddTunnelPoint'
  const checksum = 1558103964
  const bytes = x => {
    const data = Buffer.alloc(24)
    data.writeDoubleLE(x)
    data.writeDoubleLE(200, 8)
    data.writeDoubleLE(10, 16)
    return data
  }
  const point = (t, x, extra = {}) => ({ time_ms: t, actor_net_guid: 30, field_name: name + '.Translation',
    group_path: path + '_ClassNetCache', compatible_checksum: checksum, bit_count: 192, raw_bits: bytes(x).toString('hex'), ...extra })
  const fields = table('fields', [
    point(10, 225), point(12, 100), point(14, 225, { compatible_checksum: 10 }), point(15, 225, { bit_count: 191 }),
    point(16, 225, { raw_bits: '00' }), point(18, 225, { group_path: 'mismatch' }), point(20, 225, { object_net_guid: 35 }),
    point(22, 225), point(23, 100), point(24, 355), point(25, NaN), point(26, 475),
  ])
  const actors = table('actors', [{ ...actor(30, path, 10), spawn_yaw: 0 }, close(30, 400)])
  const jsonl = await loadFiles([fields, actors, table('movement', [move(10)]), manifest()])
  const wall = jsonl.events.find(e => e.kind === 'wall')
  assert.equal(wall.wallPath, 'centerline')
  assert.deepEqual(wall.times, [12, 22, 26])
  assert.deepEqual(wall.points, [[100, 200], [225, 200], [475, 200]])

  const events = ndjson('events', [
    { type: 'actor_spawned', time_ms: 10, actor_net_guid: 30, replication_class_path: path, location: [100, 200, 5], rotation: { yaw: 0 } },
    ...[100, 225, 475].map((x, i) => ({ type: 'rpc_received', function_name: name, time_ms: 20 + i, actor_net_guid: 30,
      payload: { Translation: { BitCount: 192, Data: bytes(x).toString('base64') } } })),
  ])
  for (const compatible_checksum of [checksum, 50]) {
    const declaration = path + '.GameObject_Sprinter_4_Tunnel_C:' + name
    const meta = manifest({ net_field_export_groups: [{ path: declaration, fields: [{ name: 'Translation', compatible_checksum }] }] })
    const valplay = await loadFiles([events, ndjson('movement', [move(10)]), meta])
    const span = valplay.events.find(e => e.kind === 'wall')
    assert.deepEqual(span.points, compatible_checksum === checksum ? wall.points : undefined)
  }

  const metadata = manifest({ adapter: { field_rows_read: 3, net_guid_rows_read: 1 } })
  const registry = table('net_guids', [{ net_guid: 70, path: 'MagazineAmmo', outer_net_guid: 75 }])
  const eventsWithOwner = ndjson('events', [
    { type: 'actor_spawned', time_ms: 10, actor_net_guid: 30, replication_class_path: path, location: [100, 200, 5], rotation: { yaw: 0 } },
    property(10, 10, { PlayerState: 1 }),
  ])
  const group_path = path + '.GameObject_Sprinter_4_Tunnel_C_ClassNetCache'
  const companion = table('fields', [field(10, 10, 'PlayerState', 1), point(12, 100, { group_path }),
    point(22, 225, { group_path })].map(fullRow), false, fieldSchema)
  const paired = await loadFiles([metadata, registry, eventsWithOwner, ndjson('movement', [move(10)]), companion])
  assert.deepEqual(paired.events.find(e => e.kind === 'wall').times, [12, 22])
})

test('mesh and barrier endpoints come from one complete call and a scan pulse is not a new deployable', async () => {
  const vyse = '/Characters/Nox/GameObject_Nox_Wall'
  const mesh = '/Characters/Cable/GameObject_CableJam_CableDeployer_Precomputed'
  const actors = table('actors', [actor(30, vyse), actor(40, mesh),
    actor(50, '/Characters/Hunter/GameObject_Hunter_Q_SonarBolt'), actor(51, '/Characters/Hunter/GameObject_Hunter_Q_SonarPing'),
    close(50, 110), close(51, 130)])
  const row = (id, name, value, compatible_checksum, packet_id) => field(0, id, name, value, {
    group_path: (id === 30 ? vyse : mesh) + '_ClassNetCache', bit_count: 192, compatible_checksum, packet_id,
  })
  const end = 'MulticastInitializeWall.WallEndLocation', start = 'MulticastInitializeWall.WallStartLocation'
  const fields = table('fields', [
    row(30, start, '(100,200,5)', 3658850132, 1), row(30, end, '(130,300,5)', 2667605947, 2),
    row(30, start, '(100,200,5)', 3658850132, 3), row(30, end, '(100,820,5)', 2667605947, 3),
    row(40, 'MulticastInitialize.Destination', '(500,200,5)', 609036911, 4),
    row(40, 'MulticastInitialize.RootLocation', '(100,200,5)', 2734685560, 4),
  ])
  const doc = await loadFiles([fields, actors, table('movement', [move(10)]), manifest()])
  const [wall, net] = doc.events.filter(e => e.kind === 'wall')
  assert.deepEqual(wall.points, [[100, 200], [100, 820]])
  assert.deepEqual(net.points, [[100, 200], [500, 200]])
  assert.equal(net.wallPath, 'planned')
  assert.deepEqual(doc.events.filter(e => e.summon).map(e => [e.t, e.end, e.slot]), [[0, 110, 5]])
})

test('slot transfer follows same-tick shield state, regeneration and the observed defuse state', async () => {
  const actors = table('actors', [actor(10, '/Characters/Wushu/Wushu_PC'), actor(20, '/Characters/Gumshoe/Gumshoe_PC'),
    actor(30, '/Equippables/Armor/PlasmaArmorItem'), actor(40, '/TimedBomb', 50)])
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  const life = (t, data) => rpc(t, 30, 'MulticastNotifySetLife', data).map(r => ({ ...r, object_net_guid: 300 }))
  const fields = table('fields', [
    field(0, 10, 'ItemSlots', 130, { handle: 13, group_path: '/Script/ShooterGame.AresInventory', compatible_checksum: 1867528214 }),
    field(1, 30, 'CurrentRegenPool', 45),
    ...life(2, { NewLife: 23, bNewAlive: true }),
    field(2, 10, 'Contents', 30, { handle: 0, group_path: '/Script/ShooterGame.ItemSlot', object_net_guid: 130, compatible_checksum: 914122246 }),
    field(5, 30, 'CurrentRegenPool', 42), ...life(5, { NewLife: 25, bNewAlive: true }),
    ...life(8, { NewLife: 0, bNewAlive: true }), ...life(8, { bNewAlive: true }),
    field(130, 40, 'CurrentDefuser', 10), field(150, 40, 'BombDefuseState', 1), field(150, 40, 'CurrentDefuser', 20),
    field(200, 40, 'CurrentDefuser', 0), field(220, 40, 'BombDefuseState', 0),
    field(350, 40, 'CurrentDefuser', 10, { packet_id: 42 }), field(350, 40, 'BombDefuseState', 1, { packet_id: 42 }),
    field(410, 40, 'BombDefuseState', 2),
  ])
  const replay = new Replay(await loadFiles([fields, actors, registry, table('movement', [move(10), move(20)]), manifest()]))
  assert.deepEqual([2, 5, 8, 4].map(t => [player(replay, t).armor, player(replay, t).regenPool]), [[23, 45], [25, 42], [0, 42], [23, 45]])
  assert.deepEqual(replay.data.events.filter(e => e.kind === 'defusing').map(e => [e.p, e.t, e.end, e.outcome]),
    [[2, 150, 220, 'cancelled'], [1, 350, 410, 'completed']])
})

test('interleaved bodies use explicit cuts and preserve both sides of a teleport', async () => {
  const meta = manifest({ players: [{ actor_net_guid: 1, character_net_guids: [10, 11] }] })
  const tracks = table('movement', [move(10), move(10, 25, 10), move(10, 40, 2010), move(10, 65, 2011),
    move(11, 120, 2400), move(11, 260, 2410), move(10, 340, 1800)])
  const replay = new Replay(await loadFiles([tracks, meta]))
  assert.deepEqual(replay.data.tracks[0].cuts, [120, 340])
  assert.deepEqual([25, 39, 40, 119, 120, 300, 340].map(t => replay.pose(1, t)?.x), [10, 10, 2010, 2011, 2400, 2410, 1800])
})

test('a downed player can return in a partial recording with no health update', async () => {
  const movement = ndjson('movement', [move(10), move(20), ...[610, 630, 650, 660, 900].map(t => move(20, t))])
  const events = ndjson('events', [
    spawn(20, '/Characters/Grenadier/Grenadier_PC'),
    call(300, 50, 'MulticastReceivePlayerTemporaryDeathEvent_Point', { DownedPlayer: 2 }),
    call(450, 1, 'MulticastEndDownedTimer'),
    call(450, 20, 'MulticastRecoverWhileDowned', { RecoveredByPlayer: 1 }),
    call(500, 2, 'MulticastEndDownedTimer'),
    call(600, 20, 'MulticastRecoverWhileDowned', { RecoveredByPlayer: 1 }),
    call(650, 20, 'MulticastRecoverWhileDowned', { RecoveredByPlayer: 1 }),
    call(650, 2, 'MulticastEndDownedTimer'),
  ])
  const match = new Replay(await loadFiles([movement, manifest(), events]))
  const returned = player(match, 650, 2)
  assert.equal(returned.temporary, undefined)
  assert.equal(returned.hp, undefined)
  assert.equal(returned.deaths, 0)
  const times = match.data.tracks.find(track => track.p === 2).samples.filter((_, i) => i % 6 === 0)
  assert.ok(times.includes(630) && times.includes(650))
  assert.equal(player(match, 649, 2).temporary, 'down')
})

test('reset gaps stop old motion, require same-life corroboration, and count only inserted poses', async () => {
  const payload = { ShooterCharacter: 10, 249: '(0,0,0.5)', Translation: '(315,42,7)', Scale3D: '(1,1,1)' }
  const name = 'MulticastResetForRespawn', path = '/Characters/Phoenix/Phoenix_PC'
  const players = [{ actor_net_guid: 1, character_net_guid: 10, character_net_guids: [11] }]
  for (const [later, x, reopen] of [
    [[], undefined], [[{ ...move(10, 100, 45), packet_id: 101 }], 45],
    [[move(10, 100, 45)], undefined], [[move(10, 100, 45), move(10, 125, 320)], 315],
    [[move(10, 580, 60)], 315], [[move(10, 581, 60)], undefined],
    [[move(11, 150, 50), move(10, 200, 55)], undefined], [[move(10, 150, 60)], undefined, true],
    [[{ ...move(10, 100, 35), packet_id: 99 }, move(10, 150, 60)], 315],
    [[{ ...move(10, 130, -50000), pos_z: -49900 }, move(10, 150, 60)], undefined],
  ]) {
    const actors = [actor(10, path), actor(11, path), ...reopen ? [close(10, 110), actor(10, path, 120)] : []]
    const moves = [move(10, 0, 5), ...later]
    const cases = [
      [table('actors', actors), table('movement', moves), table('fields', rpc(100, 30, name, payload))],
      [ndjson('events', [...actors.map(r => ({ ...r, type: r.event === 'open' ? 'actor_spawned' : 'actor_closed',
        replication_class_path: path })), { type: 'rpc_received', time_ms: 100, packet_id: 100,
        actor_net_guid: 30, function_name: name, payload }].sort((a, b) => a.time_ms - b.time_ms)), ndjson('movement', moves)],
    ]
    for (const files of cases) {
      const data = await loadFiles([manifest({ players }), ...files])
      assert.equal(data.provenance.counts.respawnPoses, Number(x === 315))
      const replay = new Replay(data)
      for (const t of [99, 100, 700, 100, 99]) {
        if (t === 700) replay.frame(t)
        else assert.equal(replay.pose(1, t)?.x, t === 99 ? 5 : x)
      }
      const packed = await loadFiles([new File([JSON.stringify(data)], 'sample.json')])
      assert.equal(new Replay(packed).pose(1, 100)?.x, x)
    }
  }
})

test('yaw-only reset poses cut interpolation and temporary deaths preserve KDA across seeks', async () => {
  const actors = table('actors', [actor(10, '/Characters/Phoenix/Phoenix_PC'), actor(20, '/Characters/Grenadier/Grenadier_PC')])
  const reset = (t, rotation = '(0,0,0.5)') => rpc(t, 50, 'MulticastResetForRespawn',
    { ShooterCharacter: 10, 249: rotation, Translation: '(315,42,7)', Scale3D: '(1,1,1)' })
  const temporary = (t, player, instant) => rpc(t, 50, 'MulticastReceivePlayerTemporaryDeathEvent_Point',
    { DownedPlayer: player, bRecoversInstantly: instant })
  const hp = (t, n, component = 90) => rpc(t, 20, 'MulticastSectionLifeChange',
    { 'LifeChangeEvents[0].ChangedComponent': component, 'LifeChangeEvents[0].LifeResult': n })
  const registry = table('net_guids', [20, 10].map((outer_net_guid, i) =>
    ({ net_guid: 90 + i, path: 'HealthDamageSection', outer_net_guid })))
  const fields = table('fields', [
    ...reset(100), ...reset(120, '(0.5,0,0)'), ...temporary(300, 1, true), ...temporary(320, 2, false),
    ...hp(320, 10), ...hp(320, 0), ...hp(330, 75, 91), ...hp(650, 73),
  ])
  const events = table('events', [{ time1: 0, group: 'roundStarted', word0: 1 }, { time1: 2500, group: 'roundStarted', word0: 2 }])
  const movement = table('movement', [move(10), move(20), move(10, 200, 350), move(20, 300)])
  const replay = new Replay(await loadFiles([manifest(), actors, events, fields, movement, registry]))
  assert.deepEqual(replay.data.tracks[0].cuts, [100])
  assert.equal(replay.data.provenance.counts.respawnPoses, 1)
  assert.equal(replay.pose(1, 99).x, 0)
  assert.equal(replay.pose(1, 100).x, 315)
  assert.ok(Math.abs(replay.pose(1, 100).yaw - 60) < 1e-6)
  assert.equal(player(replay, 300).temporary, 'instant')
  assert.equal(player(replay, 1500).temporary, undefined)
  assert.equal(player(replay, 650, 2).temporary, undefined)
  assert.equal(player(replay, 649, 2).temporary, 'down')
  assert.equal(player(replay, 649, 2).hp, 0)
  assert.equal(player(replay, 2500, 2).temporary, undefined)
  for (const p of replay.frame(330).players) assert.deepEqual([p.deaths, p.deadAt], [0, undefined])
})

test('a self-attributed fall needs a unique hit and an aligned kill counter before reassignment', async () => {
  const events = table('events', [{ time1: 0, group: 'roundStarted', word0: 1 },
    { time1: 600, group: 'characterDeath', word0: 20, word1: 20 }])
  const movement = table('movement', [move(10), move(20)])
  const registry = table('net_guids', [{ net_guid: 40, path: 'DmgType_FallDamage_C' }])
  const hit = rpc(608, 20, 'MulticastNotifyDamage_Base', { DamageType: 40, DamageDealt: 40, DamagerPlayerState: 1, bDamageKilledTarget: true })
  const score = (n, t = 608) => field(t, 1, 'AggregateKills', n, { compatible_checksum: 1809942570 })
  async function run(rows) {
    const replay = new Replay(await loadFiles([manifest(), events, movement, registry, table('fields', rows)]))
    const kill = replay.killList[0]
    return [kill.p, kill.weapon, player(replay, 650).kills]
  }
  assert.deepEqual(await run([score(0, 100), ...hit, score(1)]), [1, 'Fall damage', 1])
  assert.deepEqual(await run([...hit, score(1)]), [2, undefined, 0])
  assert.deepEqual(await run([score(0, 100), ...hit, score(1, 609)]), [2, undefined, 0])
  assert.deepEqual(await run([score(1, 100), ...hit, score(1)]), [2, undefined, 0])
  assert.deepEqual(await run([score(0, 100), ...hit, ...hit, score(1)]), [2, undefined, 0])
})

test('a measured kill increase funds only an unambiguous set of remaining credits', async () => {
  async function run(delta, first = 20, second = 30, hasHit = true) {
    const ids = [1, 2, 3]
    const metadata = manifest({ players: ids.map(id => ({ actor_net_guid: id, character_net_guid: id * 10 })) })
    const events = table('events', [[first, 20], [second, second]].map(([word0, word1]) =>
      ({ time1: 500, group: 'characterDeath', word0, word1 })))
    const movement = table('movement', ids.map(id => move(id * 10)))
    const hit = id => rpc(510, id, 'MulticastNotifyDamage_Base', { DamageDealt: 60, DamagerPlayerState: 1, bDamageKilledTarget: true })
    const fields = table('fields', [field(10, 1, 'AggregateKills', 4), ...hasHit ? hit(20) : [], ...hit(30), field(510, 1, 'AggregateKills', 4 + delta)])
    return new Replay(await loadFiles([metadata, movement, events, fields])).killList.map(e => e.p)
  }
  assert.deepEqual(await run(1), [2, 3])
  assert.deepEqual(await run(2), [1, 1])
  assert.deepEqual(await run(1, 10), [1, 3])
  assert.deepEqual(await run(1, 10, 30, false), [1, 3])
  assert.deepEqual(await run(2, 10), [1, 1])
  assert.deepEqual(await run(2, 20, 20), [2, 2])
})

test('diagonal jumps retain both samples and respect the 50 ms playback threshold on seeks', async () => {
  for (const tick of [40, 49, 50, 51]) for (const [x, y, z] of [[400, 400, 0], [300, 0, 400]]) {
    const after = t => ({ ...move(10, t, x), pos_y: 200 + y, pos_z: 5 + z })
    const replay = new Replay(await loadFiles([manifest(), table('movement', [move(10), after(tick), after(100)])]))
    const mid = tick <= 50 ? 0 : x * 0.5
    assert.deepEqual([tick / 2, tick, tick / 2].map(t => replay.pose(1, t).x), [mid, x, mid])
  }
})

test('same-tick corrections are resolved before deciding whether a jump needs two samples', async () => {
  const movement = table('movement', [move(10, 0, 10), move(10, 20, 12), move(10, 43, 14),
    move(10, 43, 890), move(10, 55, 895), move(10, 92, 900)])
  const replay = new Replay(await loadFiles([movement, manifest(), table('actors', [actor(10, '/Characters/Deadeye/Deadeye_PC'), close(10, 9001)])]))
  assert.equal(replay.data.rounds[0].end, 9000)
  assert.deepEqual(replay.data.tracks[0].samples.filter((_, i) => i % 6 === 0), [0, 20, 43, 92])
  assert.equal(replay.pose(1, 42).x, 12)
  assert.equal(replay.pose(1, 43).x, 890)
})

test('a final observed fuse tick can extend the last round by one millisecond', async () => {
  const replay = await loadFiles([manifest(), table('movement', [move(10)]),
    table('actors', [actor(8, '/Game/TimedBomb_C')]), table('fields', [field(9001, 8, 'TimeRemainingToExplode', 7)])])
  assert.equal(replay.events.at(-1).kind, 'fuse')
  assert.equal(replay.rounds.at(-1).end, 9001)
})

test('life ordering at a shared tick is independent of stream order on fresh and reverse seeks', async () => {
  for (const dead of [false, true]) {
    const death = time1 => ({ group: 'characterDeath', time1, word0: 10, word1: 20 })
    const kills = [...dead ? [death(100)] : [], death(500), death(501)]
    const fn = 'MulticastReceivePlayerResurrectEvent', payload = { ResurrectedPlayer: 2, ResurrectorPlayer: 1 }
    const jsonl = await loadFiles([manifest(), table('events', kills), table('fields', rpc(500, 20, fn, payload)),
      table('movement', [move(10), move(20)])])
    const valplay = await loadFiles([manifest(), ndjson('events', [
      ...kills.map(({ time1, group, word0, word1 }) => ({ type: 'server_timeline_event', time_ms: time1, event_group: group, word0, word1 })),
      call(500, 20, fn, payload),
    ]), ndjson('movement', [valMove(10), valMove(20)])])
    const packed = { ...jsonl, events: jsonl.events.slice().sort((a, b) => a.t - b.t || Number(b.kind === 'revive') - Number(a.kind === 'revive')) }
    for (const doc of [jsonl, valplay, await loadFiles([new File([JSON.stringify(packed)], 'bundle.json')])]) {
      const game = new Replay(doc)
      const snapshot = (m, t) => [player(m, t, 2).deadAt, player(m, t, 2).deaths, player(m, t).kills, player(m, t).roundKills]
      assert.equal(game.lives.simultaneous, 1)
      for (const t of [499, 500, 501, 499, 501, 500]) {
        const total = Math.min(2, Number(dead) + Number(t >= 500) + Number(t > 500))
        const last = dead ? (t < 500 ? 100 : 500) : (t === 501 ? 501 : undefined)
        assert.deepEqual(snapshot(game, t), [last, total, total, total])
        assert.deepEqual(snapshot(game, t), snapshot(new Replay(doc), t))
      }
    }
  }
})

const bind = (t, body, slot, handle = 13, compatible_checksum = 1867528214) =>
  field(t, body, 'ItemSlots', slot, { handle, group_path: '/Script/ShooterGame.AresInventory', compatible_checksum })
const put = (t, body, slot, item, compatible_checksum = 914122246) => field(t, body, 'Contents', item,
  { handle: 0, group_path: '/Script/ShooterGame.ItemSlot', object_net_guid: slot, compatible_checksum })

const emptyShield = { armorType: null, armor: null, regenPool: undefined }
const plasma = (armor, regenPool) => ({ armorType: 'Plasma', armor, regenPool })

test('pre-binding life is scoped to a pawn, shield opening, section and tick', async () => {
  const path = '/Equippables/Armor/PlasmaArmorItem'
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  const cases = JSON.parse(readFileSync(new URL('./fixtures/shield-attachment.json', import.meta.url), 'utf8'))
  for (const [sequence, recipient, expected] of cases) {
    const rows = [field(0, 10, 'PlayerState', 1)]
    for (const op of sequence.split(' ')) {
      if (op === 'bind') rows.push(bind(2, recipient * 10, 130))
      else if (op === 'attach' || op === 'empty') rows.push(put(2, recipient * 10, 130, op === 'attach' ? 30 : 0))
      else if (op.startsWith('pawn') || op === 'prior') rows.push(...rpc(op === 'prior' ? 1 : 2, 10, 'MulticastSectionLifeChange', {
        'LifeChangeEvents[0].ChangedComponent': 300, 'LifeChangeEvents[0].LifeResult': op === 'pawn0' ? 0 : 7,
      }))
      else rows.push(...rpc(2, 30, 'MulticastNotifySetLife',
        op === 'omit' ? { bNewAlive: true } : { NewLife: op === 'item0' ? 0 : 9, bNewAlive: true })
        .map(r => ({ ...r, object_net_guid: 300 })))
    }
    const fields = table('fields', rows.map(fullRow), false, fieldSchema)
    const meta = manifest({ adapter: { net_guid_rows_read: 1, field_rows_read: rows.length } })
    for (const files of [
      [table('actors', [actor(30, path)]), table('movement', [move(10), move(20)])],
      [ndjson('events', [spawn(30, path), property(0, 10, { PlayerState: 1 })]), ndjson('movement', [move(10), move(20)])],
    ]) {
      const replay = new Replay(await loadFiles([meta, registry, fields, ...files]))
      assertSeeks(replay, [[2, recipient, plasma(expected)], [0, recipient, { armor: undefined }], [2, recipient, plasma(expected)]])
    }
  }
})

test('a balance before a same-tick close cannot attach to a later opening', async () => {
  const path = '/Equippables/Armor/PlasmaArmorItem'
  const actors = [actor(30, path), { ...close(30, 5), packet_id: 60 }, { ...actor(30, path, 5), packet_id: 61 }]
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  for (const packet of [59, 61]) {
    const fields = [...rpc(5, 10, 'MulticastSectionLifeChange',
      { 'LifeChangeEvents[0].ChangedComponent': 300, 'LifeChangeEvents[0].LifeResult': 0 }, packet),
      bind(5, 10, 130), put(5, 10, 130, 30)]
    const replay = new Replay(await loadFiles([manifest(), registry, table('actors', actors),
      table('movement', [move(10)]), table('fields', fields)]))
    assertSeeks(replay, [[5, 1, plasma(packet === 61 ? 0 : null)], [4, 1, { armor: undefined }]])
  }
})

test('an explicit post-revival section identifies the pawn even with another registered section', async () => {
  const path = '/Equippables/Armor/PlasmaArmorItem'
  for (const count of [1, 2]) for (const conflict of [false, true]) {
    const registry = table('net_guids', [300, 301].slice(0, count).map(net_guid =>
      ({ net_guid, path: 'AttachedDamageSection', outer_net_guid: 30 })))
    const rows = [bind(1, 10, 130), put(2, 10, 130, 30), field(3, 30, 'Owner', conflict ? 20 : 10),
      ...rpc(20, 10, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 1 }),
      ...rpc(21, 10, 'MulticastSectionLifeChange', {
        'LifeChangeEvents[0].ChangedComponent': 300, 'LifeChangeEvents[0].LifeResult': 17,
      })]
    const replay = new Replay(await loadFiles([manifest(), registry, table('actors', [actor(30, path)]),
      table('movement', [move(10), move(20)]), table('fields', rows)]))
    const restored = conflict ? { armor: undefined, armorType: undefined } : plasma(17)
    assertSeeks(replay, [[21, 1, restored], [20, 1, { armor: undefined }], [21, 1, restored]])
  }
})

test('packed, JSONL and paired Valplay preserve unknown shield life, measured zeros and coverage', async () => {
  const path = '/Equippables/Armor/PlasmaArmorItem'
  const rows = [field(0, 10, 'PlayerState', 1), bind(1, 10, 130), put(2, 10, 130, 30),
    ...rpc(3, 30, 'MulticastNotifySetLife', { NewLife: 0, bNewAlive: true }).map(r => ({ ...r, object_net_guid: 300 })),
    field(4, 30, 'CurrentRegenPool', 0), bind(5, 10, 131)].map(fullRow)
  const fields = table('fields', rows, false, fieldSchema)
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  const source = manifest({ adapter: { net_guid_rows_read: 1, field_rows_read: rows.length } })
  const jsonl = await loadFiles([source, registry, fields, table('actors', [actor(30, path)]),
    table('movement', [move(10), move(20)])])
  const grouped = [source, registry, ndjson('events', [
    spawn(30, path),
    property(0, 10, { PlayerState: 1 }),
  ]), ndjson('movement', [move(10), move(20)])]
  const valplay = await loadFiles([...grouped, fields])
  const status = ({ counts, layers }) => [counts.armor, layers.armor, counts.regenPool, layers.regenPool]
  assert.deepEqual(status((await loadFiles(grouped)).provenance), [0, 'unavailable', 0, 'unavailable'])
  const packed = await loadFiles([new File([JSON.stringify(jsonl)], 'bundle.json')])
  for (const data of [packed, jsonl, valplay]) {
    const { counts, layers } = data.provenance
    assert.deepEqual(status(data.provenance), [1, 'partial', 1, 'partial'])
    assert.deepEqual([counts.ultReady, layers.ultReady], [0, 'unavailable'])
    assert.deepEqual(new Set(Object.keys(layers)), new Set(Object.keys(counts)))
    assertSeeks(new Replay(data), [
      [5, 1, emptyShield], [2, 1, plasma(null)], [4, 1, plasma(0, 0)], [3, 1, plasma(0)],
      [4, 1, plasma(0, 0)], [2, 1, plasma(null)],
    ], data.provenance.source)
  }
})

test('shield ownership is reciprocal through repeat, reassignment, transfer and return', async () => {
  const actors = table('actors', [actor(30, '/Equippables/Armor/PlasmaArmorItem')])
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  const life = (t, n) => rpc(t, 30, 'MulticastNotifySetLife', { NewLife: n, bNewAlive: true }).map(r => ({ ...r, object_net_guid: 300 }))
  const fields = table('fields', [bind(0, 10, 130), bind(0, 20, 230), put(1, 10, 130, 30),
    ...life(2, 22), field(3, 30, 'CurrentRegenPool', 34), put(4, 10, 130, 30), bind(5, 10, 130),
    bind(6, 10, 131), field(7, 30, 'CurrentRegenPool', 28), ...life(8, 13), put(8, 10, 131, 30),
    put(9, 20, 230, 30), ...life(10, 17), put(11, 10, 131, 30), ...life(12, 0)])
  const m = new Replay(await loadFiles([fields, actors, registry, table('movement', [move(10), move(20)]), manifest()]))
  assertSeeks(m, [
    [12, 1, plasma(0, 28)], [10, 1, emptyShield], [10, 2, plasma(17, 28)], [11, 2, emptyShield],
    [8, 1, plasma(13, 28)], [7, 1, emptyShield], [5, 1, plasma(22, 34)], [9, 2, plasma(null, 28)],
  ])
})

test('a clear, rejected binding or empty contents blocks a former shield section', async () => {
  const actors = table('actors', [actor(30, '/Equippables/Armor/HeavyArmorItem')])
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  const loss = t => rpc(t, 10, 'MulticastSectionLifeChange', { 'LifeChangeEvents[0].ChangedComponent': 300, 'LifeChangeEvents[0].LifeResult': 17 })
  for (const [clear, expected] of [[bind(4, 10, 0), null], [bind(4, 10, 132, 13, 1), null], [put(4, 10, 130, 0), 0]]) {
    const fields = table('fields', [...loss(1), bind(2, 10, 130), put(3, 10, 130, 30), clear, ...loss(5)])
    const m = new Replay(await loadFiles([fields, actors, registry, table('movement', [move(10)]), manifest()]))
    assert.deepEqual([5, 1, 4, 5].map(t => player(m, t).armor), [expected, 17, expected, expected])
  }
})

test('a handoff sees only hotkeys already written at that millisecond', async () => {
  const actors = table('actors', [actor(10, '/Characters/Hunter/Hunter_PC'),
    actor(30, '/Characters/Hunter/Ability_Q/Ability_Hunter_Q'), actor(31, '/Characters/Hunter/Ability_C/Ability_Hunter_C')])
  const equip = (t, item) => field(t, 10, 'NewCurrentEquippable', item)
  const fields = table('fields', [bind(0, 10, 130, 5, 2867073273), put(1, 10, 130, 30),
    equip(2, 30), put(2, 10, 130, 0), equip(3, 31), put(3, 10, 130, 31), put(4, 10, 130, 30), equip(4, 30)])
  const m = new Replay(await loadFiles([fields, actors, table('movement', [move(10)]), manifest()]))
  assert.deepEqual([2, 3, 4].map(t => player(m, t).equippedSlot), [3, undefined, 3])
})

test('ammo needs a matching component and outer plus a verified modern or class-backed legacy layout', async () => {
  const actors = table('actors', [actor(30, '/Equippables/Guns/Rifles/AK/Weapon')])
  const registry = table('net_guids', [[103, 'MagazineAmmo', 30], [104, 'MagazineAmmo', 31],
    [105, 'EquippableStateMachine', 30], [106, 'ReloadState', 30]].map(([net_guid, path, outer_net_guid]) =>
    ({ net_guid, path, outer_net_guid })))
  const magazine = (t, extra) => field(t, 30, 'AuthResourceAmount', t, { object_net_guid: 103, ...extra })
  const group_path = '/Script/ShooterGame.AmmoComponent'
  const fields = table('fields', [field(0, 30, 'Owner', 10), field(1, 10, 'NewCurrentEquippable', 30),
    magazine(2), field(3, 30, 'CurrentState', 106, { object_net_guid: 105 }), magazine(4, { group_path }),
    magazine(5, { compatible_checksum: 0 }), magazine(6, { object_net_guid: 104 }),
    magazine(7, { group_path, compatible_checksum: 4065072363 })])
  const m = new Replay(await loadFiles([actors, registry, fields, manifest(), table('movement', [move(10)])]))
  assert.deepEqual([2, 4, 5, 6, 7].map(t => player(m, t).magazineAmmo), [2, 2, 2, 2, 7])
  assert.equal(player(m, 3).reloading, true)
  assert.equal(m.data.provenance.diagnostics.unverifiedFieldLayout, 3)
})

test('only compatible round resends can affect the score or attacking side', async () => {
  const first = { RoundNumber: 0, WinningTeam: 'Red', WinningTeamRole: 'attacker', RoundResult: 'elimination' }
  const second = { ...first, RoundNumber: 1, WinningTeam: 'Blue' }
  for (const [actor, index, delta, accepted] of [
    [88, 0, first, true], [88, 0, { WinningTeam: 'Red' }, true],
    [88, 0, { ...first, WinningTeam: 'Blue', WinningTeamRole: 'defender' }, false],
    [88, 0, { WinningTeam: 'Blue' }, false], [88, 0, { WinningTeamRole: 'defender' }, false],
    [88, 0, { RoundResult: 'defuse' }, false], [88, 0, { RoundResult: 'unknown' }, false],
    [89, 0, first, false], [88, 3, first, false], [88, 0, { RoundNumber: 3 }, false],
  ]) {
    const timeline = [0, 500].map((time1, word0) => ({ time1, group: 'roundStarted', word0 }))
    const fields = [...rpc(450, 88, 'RoundResults[0]', first), ...rpc(450, actor, 'RoundResults[' + index + ']', delta, 451),
      ...rpc(900, 88, 'RoundResults[1]', second)]
    const inputs = [[table('events', timeline), table('fields', fields), table('movement', [move(10), move(10, 700)])]]
    if (index === 0 && (delta.RoundNumber ?? 0) === 0) inputs.push([ndjson('events', [
      ...timeline.map(row => ({ ...row, type: 'server_timeline_event' })),
      property(450, 88, { RoundResults: [first] }), property(451, actor, { RoundResults: [{ RoundNumber: 0, ...delta }] }),
      property(900, 88, { RoundResults: [second] }),
    ]), ndjson('movement', [valMove(10), valMove(10, 700)])])
    for (const files of inputs) {
      const doc = await loadFiles([manifest(), ...files]), replay = new Replay(doc)
      assert.deepEqual(doc.rounds.map(r => [r.winner, r.attack, r.result]), [
        accepted ? ['Red', 'Red', 'elimination'] : [undefined, undefined, undefined], ['Blue', 'Blue', 'elimination'],
      ])
      assert.equal(!!doc.provenance.diagnostics.conflictingResults, !accepted)
      assert.equal(doc.provenance.layers.rounds, 'partial')
      assert.deepEqual(replay.rounds[1].score, { Red: Number(accepted), Blue: 1 })
      assert.deepEqual([700, 0, 700].map(t => [replay.frame(t).round.start, !!replay.pose(1, t)]), [[500, true], [0, true], [500, true]])
    }
  }
})

test('a role in a different packet cannot complete a legacy winner-only record', async () => {
  const rows = [...rpc(100, 88, 'RoundResults[0]', { RoundNumber: 0, WinningTeam: 'Red' }),
    ...rpc(100, 88, 'RoundResults[0]', { WinningTeamRole: 'attacker' }, 101)]
  const data = await loadFiles([manifest(), table('events', [{ group: 'roundStarted', time1: 0, word0: 0 }]),
    table('fields', rows), table('movement', [move(10)])])
  assert.deepEqual([data.rounds[0].winner, data.rounds[0].attack, data.provenance.layers.rounds], ['Red', undefined, 'partial'])
})

test('a started surrender is scored separately and unstarted award rows do not create rounds', async () => {
  const result = [0, 1].map(RoundNumber => ({ RoundNumber, WinningTeam: 'Blue', RoundResult: 'surrendered' }))
  const entry = { group: 'roundStarted', time1: 0, word0: 0 }
  const docs = [
    await loadFiles([manifest(), table('movement', [move(10)]), table('events', [entry]),
      table('fields', result.flatMap((row, i) => rpc(40, 88, 'RoundResults[' + i + ']', row)))]),
    await loadFiles([manifest(), ndjson('movement', [move(10)]), ndjson('events', [
      { type: 'server_timeline_event', time_ms: 0, event_group: 'roundStarted', word0: 0 },
      property(40, 88, { RoundResults: result }),
    ])]),
  ]
  for (const data of docs) {
    assert.equal(data.rounds.length, 1)
    const [r] = data.rounds
    assert.deepEqual([r.winner, r.scoreAward, r.hasPlayedResult], ['Blue', true, false])
    assert.equal(new Replay(data).rounds[0].score.Blue, 1)
  }
})

test('buy snapshots require fresh item evidence after death and observed side changes', async () => {
  const actors = table('actors', [actor(30, '/Equippables/Guns/Rifles/AK/Weapon'), actor(31, '/Equippables/Armor/HeavyArmorItem')])
  const full = t => [put(t, 10, 100, 30), put(t, 10, 101, 0), put(t, 10, 102, 31)]
  const slots = [bind(0, 10, 100, 2, 3092365079), bind(0, 10, 101, 3, 15587442), bind(0, 10, 102),
    bind(0, 10, 103, 5, 2867073273)]
  const starts = [0, 1000, 2000, 3000, 4000, 5000]
  const events = table('events', starts.map((time1, word0) => ({ group: 'roundStarted', time1, word0 }))
    .concat({ time1: 1500, group: 'characterDeath', word0: 20, word1: 10 }, { time1: 3999, group: 'switchTeams' })
    .sort((a, b) => a.time1 - b.time1))
  const phases = starts.flatMap((t, i) => [...rpc(t + 90, 88, 'MulticastSetPhase', { NewPhase: 4 }),
    ...rpc(t + 95, 88, 'RoundResults[' + i + ']', { RoundNumber: i, WinningTeam: i === 4 ? 'Blue' : 'Red', WinningTeamRole: 'attacker' })])
  const fields = table('fields', [...slots, ...full(5), ...phases, put(1001, 10, 103, 0), put(2001, 10, 103, 0),
    ...full(3001), field(4000, 1, 'Money', 800), field(4000, 2, 'Money', 800),
    put(4001, 10, 103, 0), ...full(4100), put(5001, 10, 103, 0)].sort((a, b) => a.time_ms - b.time_ms))
  const doc = await loadFiles([actors, fields, events, manifest(), table('movement', [move(10), move(20)])])
  assert.deepEqual(doc.rounds.map(r => r.loadouts?.length ?? 0), [1, 1, 0, 1, 0, 1])
  const m = new Replay(doc)
  assert.deepEqual([4005, 3005, 2005, 1005].map(t => player(m, t).armorType), [undefined, 'Heavy', undefined, 'Heavy'])
})

test('a revived pawn can reconfirm its live shield from a new balance without borrowing pre-death values', async () => {
  const path = '/Equippables/Armor/PlasmaArmorItem'
  const registry = table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }])
  const events = table('events', [{ group: 'characterDeath', time1: 30, word0: 20, word1: 10 }])
  const balance = (t, n) => rpc(t, 10, 'MulticastSectionLifeChange',
    { 'LifeChangeEvents[0].ChangedComponent': 300, 'LifeChangeEvents[0].LifeResult': n })
  const setLife = (t, n) => rpc(t, 30, 'MulticastNotifySetLife', { NewLife: n, bNewAlive: true }).map(r => ({ ...r, object_net_guid: 300 }))
  for (const mode of ['same', 'reopen', 'rebind', 'transfer']) {
    const actors = table('actors', [actor(30, path), ...mode === 'reopen' ? [close(30, 53), actor(30, path, 55)] : []])
    const fields = table('fields', [bind(0, 10, 130), bind(0, 20, 230), put(1, 10, 130, 30),
      ...balance(20, 22), field(21, 30, 'CurrentRegenPool', 34),
      ...rpc(50, 10, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 1 }),
      ...setLife(51, 17), field(52, 30, 'CurrentRegenPool', 28),
      ...mode === 'rebind' ? [bind(53, 10, 131)] : mode === 'transfer' ? [put(53, 20, 230, 30)] : [],
      ...balance(60, 0), ...setLife(61, 10), field(62, 30, 'CurrentRegenPool', 0)])
    const m = new Replay(await loadFiles([actors, registry, fields, events, manifest(), table('movement', [move(10), move(20)])]))
    const empty = [undefined, undefined, undefined], cleared = [null, null, undefined]
    const state = mode === 'same' ? [['Plasma', 0, 28], ['Plasma', 10, 28], ['Plasma', 10, 0]] : [cleared, cleared, cleared]
    const expected = new Map([[20, ['Plasma', 22, undefined]], [21, ['Plasma', 22, 34]], [50, empty], [51, empty], [52, empty],
      [60, state[0]], [61, state[1]], [62, state[2]]])
    for (const t of [...expected.keys(), 52, 21, 60]) {
      const p = player(m, t)
      assert.deepEqual([p.armorType, p.armor, p.regenPool], expected.get(t), mode + ' ' + t)
    }
  }
})

test('item-only measurements after repeated revivals need both live references', async () => {
  const rows = [bind(1, 10, 130), put(2, 10, 130, 30), field(3, 30, 'Owner', 10), field(4, 30, 'Instigator', 10),
    field(99, 30, 'Owner', 0), field(148, 30, 'Owner', 10), field(149, 30, 'Instigator', 20)]
  for (const [t, NewLife] of [[20, 28], [50, 0], [100, 9], [150, 11]]) {
    rows.push(...rpc(t, 10, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 1 }),
      ...rpc(t + 1, 30, 'MulticastNotifySetLife', { NewLife, bNewAlive: true }).map(r => ({ ...r, object_net_guid: 300 })))
  }
  const doc = await loadFiles([manifest(), table('actors', [actor(30, '/Equippables/Armor/HeavyArmorItem')]),
    table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }]),
    table('movement', [move(10), move(20)]), table('fields', rows.sort((a, b) => a.time_ms - b.time_ms))])
  const m = new Replay(doc)
  assert.deepEqual([21, 50, 51, 101, 151, 21, 51].map(t => player(m, t).armor), [28, undefined, 0, undefined, undefined, 28, 0])
})

test('a later owner cannot restore a shield on an earlier post-revival write', async () => {
  const rows = [bind(1, 10, 130), put(2, 10, 130, 30)]
  for (const [t, earlier, separate] of [[20, false, true], [30, false, false], [40, true, true], [50, true, false]]) {
    const refs = ['Owner', 'Instigator'].map(k => field(t + 1, 30, k, 10, { packet_id: separate ? earlier ? 29 : 31 : 30 }))
    const life = rpc(t + 1, 30, 'MulticastNotifySetLife', { NewLife: 17, bNewAlive: true }, 30)
      .map(r => ({ ...r, object_net_guid: 300 }))
    rows.push(field(t - 1, 30, 'Owner', 0), field(t - 1, 30, 'Instigator', 0),
      ...rpc(t, 10, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 1 }),
      ...earlier ? refs.concat(life) : life.concat(refs), field(t + 1, 30, 'Owner', 0, { packet_id: 32 }))
  }
  const data = await loadFiles([manifest(), table('actors', [actor(30, '/Equippables/Armor/HeavyArmorItem')]),
    table('net_guids', [{ net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }]),
    table('movement', [move(10)]), table('fields', rows)])
  const m = new Replay(data)
  assert.deepEqual([21, 31, 41, 51, 41, 31, 21].map(t => player(m, t).armor),
    [undefined, undefined, 17, 17, 17, undefined, undefined])
})

test('old gun updates need a matching new equip after revival or a change of body', async () => {
  const actors = table('actors', [actor(30, '/Equippables/Guns/Rifles/AK/Weapon'), actor(31, '/Equippables/Guns/Rifles/Carbine/Weapon')])
  const registry = table('net_guids', [[103, 'MagazineAmmo', 30], [104, 'ReserveAmmo', 30],
    [105, 'EquippableStateMachine', 30], [106, 'ReloadState', 30]].map(([net_guid, path, outer_net_guid]) =>
    ({ net_guid, path, outer_net_guid })))
  const mag = (t, n) => field(t, 30, 'AuthResourceAmount', n, { object_net_guid: 103 })
  const fields = table('fields', [field(0, 30, 'Owner', 10), field(1, 10, 'NewCurrentEquippable', 30), mag(2, 10),
    field(3, 30, 'AuthResourceAmount', 30, { object_net_guid: 104 }), field(4, 30, 'CurrentState', 106, { object_net_guid: 105 }),
    ...rpc(500, 10, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 1 }),
    mag(501, 9), field(600, 10, 'NewCurrentEquippable', 30), field(700, 11, 'NewCurrentEquippable', 31), mag(710, 8)])
  const events = table('events', [{ group: 'characterDeath', time1: 300, word0: 20, word1: 10 }])
  const roster = manifest({ players: [{ actor_net_guid: 1, character_net_guids: [10, 11] }, { actor_net_guid: 2, character_net_guid: 20 }] })
  const doc = await loadFiles([actors, registry, fields, events, roster, table('movement', [move(10), move(20), move(11, 700)])])
  assert.equal(doc.states.some(s => s.t === 501 || s.t === 710), false)
  const m = new Replay(doc)
  const snapshot = t => {
    const p = player(m, t)
    return [p.weapon, p.magazineAmmo]
  }
  assert.deepEqual([710, 610, 510, 299, 510].map(snapshot), [
    ['Phantom', undefined], ['Vandal', 9], [undefined, undefined], ['Vandal', 10], [undefined, undefined],
  ])
  assert.equal(player(m, 510).reloading, undefined)
})

test('Plasma reserve ends with its item and requires an unambiguous attached section', async () => {
  const path = '/Equippables/Armor/PlasmaArmorItem'
  const section = { net_guid: 300, path: 'AttachedDamageSection', outer_net_guid: 30 }
  const actors = table('actors', [actor(30, path), close(30, 6), actor(30, path, 9)])
  const fields = table('fields', [bind(1, 10, 130), put(2, 10, 130, 30),
    ...rpc(3, 30, 'MulticastNotifySetLife', { NewLife: 9, bNewAlive: true }).map(r => ({ ...r, object_net_guid: 300 })),
    field(4, 30, 'CurrentRegenPool', 31), put(5, 10, 130, 0), put(10, 10, 130, 30),
    field(11, 30, 'CurrentRegenPool', -1), field(12, 30, 'CurrentRegenPool', 0)])
  for (const entries of [[section], [], [section, { ...section, net_guid: 301 }], [{ ...section, outer_net_guid: 31 }]]) {
    const valid = entries[0] === section && entries.length === 1
    const game = new Replay(await loadFiles([actors, fields, table('net_guids', entries), manifest(), table('movement', [move(10)])]))
    const { diagnostics, counts } = game.data.provenance
    assert.deepEqual([diagnostics.missingArmorSection, diagnostics.invalidShield, counts.regenPool], valid ? [0, 1, 2] : [4, 0, 0])
    for (const t of [12, 10, 4, 5, 11, 12, 4]) {
      const { armor, armorType, regenPool } = player(game, t)
      assert.deepEqual([armor, armorType, regenPool], t === 5 ? [0, null, undefined] :
        [valid && t === 4 ? 9 : null, 'Plasma', valid && t === 4 ? 31 : valid && t === 12 ? 0 : undefined])
    }
  }
})

test('typed heal and decay members keep both overheal aliases independent through revive and temporary death', async () => {
  for (const path of ['OverhealDamageSection', 'DamageSection_Vampire_Q_BloodArmor']) for (const first of [true, false]) {
    const registry = table('net_guids', [
      { net_guid: 300, path: 'HealthDamageSection', outer_net_guid: 10 }, { net_guid: 301, path, outer_net_guid: 10 },
      { net_guid: 302, path, outer_net_guid: 20 }, { net_guid: 303, path: 'Other', outer_net_guid: 10 },
    ])
    const change = (t, component, life, index = 0) => rpc(t, 10, t < 20 || t >= 50 ? 'MulticastNotifyHeal' : 'MulticastNotifyOverhealDecay',
      { 'LifeChangeBySection[0].ChangedComponent': component, ['LifeChangeBySection[' + index + '].LifeResult']: life })
    const effect = rpc(60, 10, 'MulticastReceivePlayerTemporaryDeathEvent_Base', { DownedPlayer: 1, bRecoversInstantly: true })
    const rows = [field(0, 10, 'PlayerState', 1), ...change(5, 300, 88), ...change(10, 301, 30),
      ...change(20, 301, 12), ...change(21, 302, 77), ...change(22, 303, 77), ...change(23, 301, 77, 1),
      ...change(30, 301, 0), ...rpc(50, 10, 'MulticastReceivePlayerResurrectEvent', { ResurrectedPlayer: 1 }),
      ...change(50, 301, 17), ...(first ? effect : []), ...change(60, 301, 8), ...(!first ? effect : [])]
    const source = manifest({ adapter: { net_guid_rows_read: 4, field_rows_read: rows.length } })
    const fields = table('fields', rows.map(fullRow), false, fieldSchema)
    const direct = await loadFiles([source, registry, fields, table('movement', [move(10)])])
    const paired = await loadFiles([source, registry, fields, ndjson('events', [
      property(0, 10, { PlayerState: 1 }),
    ]), ndjson('movement', [move(10)])])
    for (const data of [direct, paired]) {
      assert.deepEqual(data.states.filter(s => Object.hasOwn(s, 'overheal')).map(s => [s.t, s.overheal]),
        [[10, 30], [20, 12], [30, 0], [50, 17], [60, 8]])
      const m = new Replay(data)
      for (const [t, bonus] of [[60, 8], [9, undefined], [30, 0], [50, 17], [20, 12], [49, 0], [23, 12], [60, 8]]) {
        const { hp, armor, overheal, temporary } = player(m, t)
        assert.deepEqual([hp, armor, overheal, temporary], [t < 50 ? 88 : undefined, undefined, bonus, t === 60 ? 'instant' : undefined])
      }
    }
  }
})

test('reopened shield items keep their own class and a closed gap supplies no class', async () => {
  const heavy = '/Equippables/Armor/HeavyArmorItem', light = '/Equippables/Armor/LightArmorItem'
  const actors = table('actors', [actor(30, heavy, 1), actor(30, heavy, 3), close(30, 5), actor(30, light, 8)])
  const fields = table('fields', [bind(1, 10, 100), put(2, 10, 100, 30), put(5, 10, 100, 0),
    put(6, 10, 100, 30), put(7, 10, 100, 0), put(8, 10, 100, 30)])
  const m = new Replay(await loadFiles([actors, fields, manifest(), table('movement', [move(10)])]))
  assert.deepEqual([8, 6, 2].map(t => player(m, t).armorType), ['Light', null, 'Heavy'])
})

test('site A needs adjacent ordered physical members, while a measured site stands alone', async () => {
  const marker = table('events', [{ group: 'spikePlanted', time1: 800 }])
  const actorRows = table('actors', [actor(40, '/Game/Bomb/TimedBomb_C', 800)])
  const rows = rpc(800, 99, 'BombPlantedRPC', { PlantLocation: '(1,2,3)', BombPlanter: 10 })
    .map(row => ({ ...row, channel_index: 7, object_net_guid: 55 }))
  const [loc, who] = rows
  const site = field(801, 40, 'PlantedAtSite', 1)
  async function plant(fields) {
    const doc = await loadFiles([manifest(), actorRows, marker, table('fields', fields), table('movement', [move(10)])])
    return doc.events.find(e => e.kind === 'plant')
  }
  assert.equal((await plant(rows)).site, 'A')
  assert.equal((await plant([site])).site, 'B')
  for (const fields of [[who], [loc], [who, loc], [loc, { ...who, channel_index: 1 }], [loc, { ...who, packet_id: 2 }],
    [loc, field(800, 99, 'Unrelated', 7), who], [loc, who, field(800, 99, 'BombPlantedRPC', 0)],
    [loc, who, field(800, 99, 'BombPlantedRPC.PlantSite', 2), site]]) {
    assert.equal((await plant(fields)).site, undefined)
  }
})

test('the last tick is inclusive for phase and site evidence and shared seams belong to the next round', async () => {
  const events = table('events', [{ time1: 0, group: 'roundStarted', word0: 1 }, { time1: 8999, group: 'spikePlanted' },
    { time1: 9000, group: 'roundStarted', word0: 2 }, { time1: 9001, group: 'spikePlanted' }])
  const fields = table('fields', [...rpc(9000, 99, 'MulticastSetPhase', { NewPhase: 4 }),
    ...rpc(9001, 99, 'MulticastSetPhase', { NewPhase: 5 }),
    ...rpc(9001, 99, 'BombPlantedRPC', { PlantLocation: '(45,35,1)', BombPlanter: 10, PlantSite: 1 })])
  const doc = await loadFiles([events, fields, table('movement', [move(10)]), manifest()])
  assert.deepEqual(doc.rounds.map(r => [r.live, r.post, r.end]), [[undefined, undefined, 9000], [9000, 9001, 9001]])
  assert.deepEqual(doc.events.filter(e => e.kind === 'plant').map(e => [e.p, e.at, e.site]),
    [[undefined, undefined, undefined], [1, [45, 35, 1], 'B']])
})

async function propertyProjections(actors, rows) {
  const typed = actors.map(([id, path, t]) => actor(id, path, t))
  const grouped = actors.map(([id, path, t]) => spawn(id, path, t))
  const fields = rows.flatMap(([t, id, payload, packet_id]) => Object.entries(payload)
    .map(([k, v]) => field(t, id, k, v, { packet_id })))
  grouped.push(...rows.map(([t, id, payload, packet_id]) => ({ ...property(t, id, payload), packet_id })))
  return Promise.all([
    loadFiles([manifest(), table('actors', typed), table('movement', [move(10), move(20)]), table('fields', fields)]),
    loadFiles([manifest(), ndjson('events', grouped), ndjson('movement', [valMove(10), valMove(20)])]),
  ])
}

test('a new pickup may open after the Spike handoff on the same tick, without borrowing a reused or later actor', async () => {
  for (const path of ['/EquippableGroundPickup', '/EquippablePickupProjectile']) {
    for (const [reuse, delay, accepted] of [[false, 0, true], [true, 0, false], [false, 1, false]]) {
      const actors = [actor(5, '/BombEquippable'), ...reuse ? [actor(6, path, 100), close(6, 180)] : [],
        { ...actor(6, path, 200 + delay, 350), packet_id: 31 }]
      const fields = [field(200, 5, 'Owner', 6, { packet_id: 30 })]
      const doc = await loadFiles([manifest(), table('actors', actors), table('fields', fields), table('movement', [move(10)])])
      assert.deepEqual(doc.events.filter(e => e.kind === 'drop').map(e => [e.t, e.at]), accepted ? [[200, [350, 200, 5]]] : [])
      const replay = new Replay(doc)
      assert.deepEqual([200, 199, 200].map(t => replay.frame(t).spike?.status),
        accepted ? ['dropped', undefined, 'dropped'] : Array(3).fill(undefined))
    }
  }
})

test('Wingman handoffs see only references available by their packet and row', async () => {
  const actors = [[10, '/Characters/AggroBot/AggroBot_PC'], [20, '/Characters/Wushu/Wushu_PC'],
    [5, '/BombEquippable'], [7, '/Characters/AggroBot/Pawn_Aggrobot_SeekerNade', 100]]
  const rows = [[200, 5, { Owner: 7 }, 30], [200, 7, { Instigator: 10 }, 31],
    [250, 5, { Owner: 7 }, 40], [250, 7, { Instigator: 0 }, 41],
    [300, 5, { Owner: 7 }, 50], [300, 7, { Instigator: 10 }, 50],
    [350, 5, { Owner: 7 }, 60], [350, 7, { Instigator: 20 }, 60],
    [400, 7, { Instigator: 10 }, 69], [400, 5, { Owner: 7 }, 70],
    [450, 7, { Instigator: 0 }, 80], [450, 5, { Owner: 7 }, 80]]
  for (const data of await propertyProjections(actors, rows)) {
    const events = data.events.filter(e => e.kind === 'carry')
    assert.deepEqual(events.map(e => e.p), [undefined, 1, undefined, 1, 1, undefined])
    assert.ok(events.every(e => e.viaProxy === 'Wingman'))
    const replay = new Replay(data)
    assert.deepEqual([450, 350, 200, 250, 300].map(t => replay.frame(t).spike?.carrier), [undefined, 1, undefined, 1, undefined])
  }
})

test('a typed defuse retains the first resolved operator at the observation time', async () => {
  const actors = [[10, '/Characters/AggroBot/AggroBot_PC'], [40, '/TimedBomb'],
    [7, '/Characters/AggroBot/Pawn_Aggrobot_SeekerNade', 415]]
  const rows = []
  for (const [t, initial, next] of [[100, 99, 20], [200, 0, 20], [300, 10, 20], [400, 99, 7]]) {
    rows.push([t, 40, { CurrentDefuser: initial, BombDefuseState: 1 }, t])
    if (next === 7) rows.push([t + 20, 7, { Instigator: 10 }, t + 20])
    rows.push([t + 20, 40, { CurrentDefuser: next }, t + 20],
      [t + 20, 7, { Instigator: 0 }, t + 20], [t + 30, 40, { BombDefuseState: 0 }, t + 30])
  }
  for (const data of await propertyProjections(actors, rows)) {
    const attempts = data.events.filter(e => e.kind === 'defusing')
    assert.deepEqual(attempts.map(e => [e.t, e.end, e.p, e.viaProxy]), [
      [100, 130, 2, undefined], [200, 230, 2, undefined], [300, 330, 1, undefined], [400, 430, 1, 'Wingman'],
    ])
  }
})

test('only packet-local defusers and verified stop/start pairs supply an operator and restart', async () => {
  const rows = []
  const add = (t, k, v, packet_id = t) => rows.push(field(t, 40, k, v, { packet_id }))
  const pair = (t, who, component = 91) => {
    rows.push(field(t, 88, 'BombDefuseStopRPC', 0, { object_net_guid: 91, packet_id: t }))
    rows.push(field(t, 88, 'BombDefuseStartRPC.Defuser', who, { object_net_guid: component, packet_id: t }))
    add(t, 'DefuseProgress', 0)
  }
  pair(850, 10)
  add(900, 'CurrentDefuser', 10, 899)
  add(900, 'BombDefuseState', 1)
  add(910, 'BombDefuseState', 0)
  add(920, 'CurrentDefuser', 10)
  add(920, 'CurrentDefuser', 0)
  add(920, 'BombDefuseState', 1)
  add(930, 'CurrentDefuser', 20)
  pair(940, 10)
  pair(950, 20, 92)
  pair(960, 20)
  add(970, 'BombDefuseState', 0)
  add(980, 'BombDefuseState', 1)
  add(990, 'BombDefuseState', 2)
  add(990, 'CurrentDefuser', 10)
  const result = await loadFiles([manifest(), table('movement', [move(10), move(20)]),
    table('actors', [actor(40, '/TimedBomb', 800)]), table('fields', rows)])
  assert.deepEqual(result.events.filter(e => e.kind === 'defusing').map(e => [e.t, e.end, e.p, e.outcome]), [
    [900, 910, undefined, 'cancelled'], [920, 960, 2, 'cancelled'], [960, 970, 2, 'cancelled'], [980, 990, 1, 'completed'],
  ])
})

test('bomb life, packet close and explicit zero or unknown snapshots survive both seek directions', async () => {
  const events = table('events', [{ time1: 0, group: 'roundStarted', word0: 0 }, { time1: 100, group: 'spikePlanted' },
    { time1: 1000, group: 'roundStarted', word0: 1 }, { time1: 1100, group: 'spikePlanted' }])
  const actors = table('actors', [actor(40, '/TimedBomb', 100), { ...close(40, 500), packet_id: 60 },
    actor(41, '/TimedBomb', 1110)])
  const rows = [field(500, 40, 'TimeRemainingToExplode', 9, { packet_id: 59 }),
    field(500, 40, 'TimeRemainingToExplode', 8, { packet_id: 60 }),
    field(1120, 41, 'TimeRemainingToExplode', 10), field(1130, 40, 'TimeRemainingToExplode', 2),
    field(1130, 40, 'PlantedAtSite', 1), field(1130, 40, 'CurrentDefuseSection', 1), field(1130, 40, 'BombDefuseState', 1),
    field(1140, 41, 'CurrentDefuseSection', 1), field(1150, 41, 'CurrentDefuseSection', 0),
    field(1160, 41, 'BombDefuseState', 1), field(1170, 41, 'DefuseProgress', 0),
    field(1180, 41, 'DefuseProgress', undefined), field(1180, 41, 'TimeRemainingToExplode', 5, { compatible_checksum: 1 }),
    field(1190, 41, 'CurrentDefuseSection', 1), field(1200, 41, 'CurrentDefuseSection', undefined)]
  const base = [manifest(), events, table('movement', [move(10)])]
  const data = await loadFiles([...base, actors, table('fields', rows)])
  const replay = new Replay(data)
  assert.deepEqual(data.events.filter(e => e.kind === 'fuse').map(e => e.seconds), [9, 10, null])
  assert.deepEqual(data.events.filter(e => e.kind === 'defusing').map(e => e.t), [1160])
  for (const t of [1130, 1140, 1160, 1170, 1180, 1200, 1190, 1170, 1150, 1140, 1130]) {
    const spike = replay.frame(t).spike
    assert.deepEqual(spike, new Replay(structuredClone(data)).frame(t).spike)
    assert.equal(spike.site, undefined)
    assert.equal(spike.section, t === 1140 || t === 1190 ? 1 : undefined)
    assert.equal(spike.progress, t === 1170 ? 0 : undefined)
    assert.equal(spike.seconds, t < 1180 ? 10 : undefined)
  }
  const orphan = await loadFiles([...base, table('actors', [actor(40, '/TimedBomb', 100)]), table('fields', rows)])
  assert.equal(orphan.events.some(e => e.t >= 1100 && e.kind === 'fuse'), false)
  const legacy = await loadFiles([...base, table('fields', [field(1130, 40, 'TimeRemainingToExplode', 0)])])
  assert.equal(new Replay(legacy).frame(1130).spike.seconds, 0)
})

test('timer writes follow packet-eligible openings through a same-tick close and a new plant', async () => {
  const timeline = [{ time1: 0, group: 'roundStarted', word0: 0 }, { time1: 100, group: 'spikePlanted' },
    { time1: 1000, group: 'roundStarted', word0: 1 }, { time1: 1100, group: 'spikePlanted' }]
  const actors = [{ ...actor(40, '/TimedBomb', 100), packet_id: 1 },
    { ...close(40, 500), packet_id: 60 }, { ...actor(40, '/TimedBomb', 500), packet_id: 61 },
    { ...close(40, 500), packet_id: 62 }, { ...actor(40, '/TimedBomb', 500), packet_id: 63 },
    { ...actor(41, '/TimedBomb', 1099), packet_id: 90 }, { ...close(41, 1120), packet_id: 93 }]
  const rows = [[40, 500, 59, 7], [40, 500, 60, 6], [40, 500, 61, 5], [40, 500, 62, 4],
    [40, 500, 63, 3], [41, 1100, 91, 45], [40, 1120, 94, 2]]
  const fields = rows.map(([id, t, packet_id, v]) => field(t, id, 'TimeRemainingToExplode', v, { packet_id }))
  const grouped = [...actors.map(r => ({ ...r, type: r.event === 'open' ? 'actor_spawned' : 'actor_closed',
    replication_class_path: r.class_path })), ...rows.map(([id, t, packet_id, v]) =>
    ({ ...property(t, id, { TimeRemainingToExplode: v }), packet_id }))].sort((a, b) => a.packet_id - b.packet_id)
  for (const files of [
    [table('events', timeline), table('actors', actors), table('fields', fields), table('movement', [move(10)])],
    [ndjson('events', [...timeline.map(r => ({ ...r, type: 'server_timeline_event' })), ...grouped]), ndjson('movement', [valMove(10)])],
  ]) {
    const data = await loadFiles([manifest(), ...files]), replay = new Replay(data)
    assert.deepEqual(data.events.filter(e => e.kind === 'fuse').map(e => e.seconds), [7, 5, 3, 45])
    assert.deepEqual([1100, 500, 1100].map(t => replay.frame(t).spike?.seconds), [45, 3, 45])
  }
})

test('JSONL, Valplay and a v1 round trip agree on zero, interruption and invalidated timer evidence', async () => {
  const { ticks, events } = JSON.parse(readFileSync(new URL('./fixtures/spike-clock.json', import.meta.url), 'utf8'))
  const typed = await loadFiles([manifest(), table('movement', [move(10)]), table('actors', [actor(40, '/TimedBomb', 110)]),
    table('events', [{ time1: 100, group: 'spikePlanted' }]), table('fields', ticks.flatMap(([t, values]) =>
      Object.entries(values).map(([k, v]) => field(t, 40, k, v, { packet_id: t }))))])
  const grouped = await loadFiles([manifest(), ndjson('movement', [valMove(10)]), ndjson('events', [
    { type: 'server_timeline_event', time_ms: 100, event_group: 'spikePlanted' },
    spawn(40, '/TimedBomb', 110),
    ...ticks.map(([t, payload]) => property(t, 40, payload)),
  ])])
  const read = doc => loadFiles([new File([JSON.stringify(doc)], 'review.json')])
  const reference = { ...typed, events: [{ kind: 'plant', t: 100 }, ...events] }
  const expected = t => [
    t >= 120 && t < 140 || t >= 150 ? 'defusing' : 'planted',
    t >= 120 && t < 140 ? 1 : undefined,
    t >= 130 && t < 145 ? 1 : undefined,
    t >= 130 && t < 140 ? 4 : t >= 150 && t < 160 ? 0 : undefined,
    t >= 120 && t < 150 ? 11 : t >= 150 && t < 160 ? 0 : undefined,
  ]
  const times = ticks.flatMap(([t]) => [t - 1, t, t + 1])
  for (const data of [typed, grouped, await read(typed), await read(reference)]) {
    assert.deepEqual(JSON.parse(JSON.stringify(data.events)), reference.events)
    const { counts } = data.provenance
    assert.deepEqual([counts.progress, counts.fuse, counts.defusing], [6, 3, 2])
    const replay = new Replay(data)
    const inspect = (m, t) => {
      const { status, defuser, section, progress, seconds } = m.frame(t).spike
      return [status, defuser, section, progress, seconds]
    }
    for (const t of [...times, ...times.toReversed(), 145, 170, 120, 160, 150]) {
      assert.deepEqual(inspect(replay, t), expected(t))
      assert.deepEqual(inspect(new Replay(data), t), expected(t))
    }
  }

})

test('proxy custody, caster and movement stop at each handoff or close in both direct formats', async () => {
  const wingman = '/Characters/AggroBot/Pawn_Aggrobot_SeekerNade'
  const actors = [actor(10, '/Characters/AggroBot/AggroBot_PC'), actor(20, '/Characters/Wushu/Wushu_PC'),
    actor(5, '/BombEquippable'), actor(7, wingman, 100, 40), close(7, 360), actor(7, wingman, 500, 550),
    close(7, 740), actor(7, '/Other', 800), actor(8, '/TimedBomb', 905)]
  const moves = [move(10), move(20), move(7, 100, 40), move(7, 235, 80), move(7, 340, 120), move(7, 500, 550)]
  const markers = [{ time1: 900, group: 'spikePlanted' }, { time1: 1300, group: 'spikeDefused' }]
  const props = [[10, 5, 'Owner', 10], [100, 7, 'Instigator', 10], [200, 5, 'Owner', 7],
    [300, 5, 'Owner', 10], [325, 5, 'Owner', 7], [380, 5, 'Owner', 7], [501, 5, 'Owner', 7],
    [510, 7, 'Instigator', 0], [530, 5, 'Owner', 7], [550, 7, 'Instigator', 20], [560, 5, 'Owner', 7],
    [620, 5, 'Owner', 10], [810, 5, 'Owner', 7], [830, 5, 'Owner', 10],
    [1000, 8, 'CurrentDefuser', 20], [1100, 8, 'CurrentDefuser', 0]]
  const byTime = (a, b) => a.time_ms - b.time_ms
  const proxy = 'Wingman', U = undefined
  for (const rival of [1310, 1360]) {
    const calls = [[240, 5, 'BombPlantStartRPC', { Planter: 7 }], [280, 5, 'BombPlantCancelRPC', {}],
      [535, 5, 'BombPlantStartRPC', { Planter: 7 }], [545, 5, 'BombPlantCancelRPC', {}],
      [580, 5, 'BombPlantStartRPC', { Planter: 7 }], [610, 5, 'BombPlantCancelRPC', {}],
      [850, 5, 'BombPlantStartRPC', { Planter: 10 }],
      [900, 5, 'BombPlantedRPC', { BombPlanter: 10, PlantLocation: '(11,22,33)' }],
      [1290, 8, 'BombDefusedRPC', { DefusingCharacter: 20 }], [rival, 8, 'BombDefusedRPC', { DefusingCharacter: 10 }]]
    const fields = [...props.map(row => field(...row)), ...calls.flatMap(([t, id, name, args]) =>
      Object.keys(args).length ? rpc(t, id, name, args) : field(t, id, name, 0))].sort(byTime)
    const grouped = [
      ...actors.map(({ event, actor_net_guid, time_ms, class_path, spawn_x }) =>
        ({ actor_net_guid, time_ms, type: event === 'open' ? 'actor_spawned' : 'actor_closed',
          replication_class_path: class_path, location: { x: spawn_x, y: 200, z: 5 } })),
      ...props.map(([t, id, k, v]) => property(t, id, { [k]: v })),
      ...calls.map(([t, id, name, args]) => call(t, id, name, Object.keys(args).length ? args : { '': 0 })),
      ...markers.map(({ time1, group }) => ({ time_ms: time1, type: 'server_timeline_event', event_group: group })),
    ].sort(byTime)
    const expected = [
      [0], [10, 'carried', 1], [200, 'carried', 1, proxy, 40], [235, 'carried', 1, proxy, 80],
      [240, 'planting', 1, proxy, 80, 1, proxy, U, 280], [280, 'carried', 1, proxy, 80], [300, 'carried', 1],
      [325, 'carried', 1, proxy, 80], [340, 'carried', 1, proxy, 120], [360], [380], [500],
      [501, 'carried', U, proxy, 550], [530, 'carried', U, proxy, 550], [535, 'planting', U, proxy, 550, U, proxy, U, 545],
      [545, 'carried', U, proxy, 550], [560, 'carried', U, proxy, 550], [580, 'planting', U, proxy, 550, U, proxy, U, 610],
      [610, 'carried', U, proxy, 550], [620, 'carried', 1], [810], [830, 'carried', 1],
      [850, 'planting', 1, U, U, 1, U, U, 900], [900, 'planted', U, U, 11, 1],
      [1000, 'defusing', U, U, 11, 1, U, 2, 1100], [1100, 'planted', U, U, 11, 1],
      [1300, 'defused', U, U, 11, 1, U, rival === 1310 ? U : 2],
    ]
    for (const inputs of [[table('actors', actors), table('movement', moves), table('events', markers), table('fields', fields)],
      [ndjson('events', grouped), ndjson('movement', moves)]]) {
      const data = await loadFiles([manifest(), ...inputs])
      assert.equal(data.provenance.diagnostics.unresolvedCarrier, 2)
      assert.deepEqual(data.events.filter(e => e.kind === 'carry').map(e => e.end), [200, 300, 325, 360, 530, 560, 620, 810, U])
      const replay = new Replay(data), times = expected.flatMap(([t]) => [t - 1, t, t + 1]).filter(t => t >= 0)
      for (const t of [...times, ...times.toReversed(), 1300, 359, 1000, 240, 10]) {
        const [, status, carrier, carrierProxy, x, planter, planterProxy, defuser, end] = expected.findLast(([start]) => start <= t)
        const s = replay.frame(t).spike
        assert.deepEqual([s?.status, s?.carrier, s?.carrierProxy, s?.at?.[0], s?.planter, s?.planterProxy, s?.defuser, s?.attemptEnd],
          [status, carrier, carrierProxy, x, planter, planterProxy, defuser, end], data.provenance.source + ' ' + t)
      }
    }
  }
})

test('motion-only anchors start at their first point and screen activations cannot borrow later positions or owners', async () => {
  const actors = table('actors', [
    actor(10, '/Characters/Pandemic/Pandemic_PC'), actor(20, '/Characters/AggroBot/AggroBot_PC'),
    actor(30, '/Characters/Pandemic/GameObject_Pandemic_E_SmokeScreenManager'),
    actor(40, '/Characters/Deadeye/GameObject_Deadeye_E_Teleporter_Tether', 100, null),
    actor(41, '/Characters/Deadeye/GameObject_Deadeye_E_Teleporter_Tether', 100, null),
    actor(50, '/Characters/AggroBot/Pawn_Aggrobot_SeekerNade', 100), actor(51, '/BombEquippable', 100),
    close(30, 600), close(40, 600), close(41, 600),
  ])
  const registry = table('net_guids', [{ net_guid: 80, path: 'AbilityRadius', outer_net_guid: 40 }])
  const fields = table('fields', [
    field(100, 40, 'RuntimeRadius', 1800, { object_net_guid: 80, compatible_checksum: 3152283665,
      group_path: '/Script/ShooterGame.AbilityRadiusComponent' }),
    field(100, 50, 'Instigator', 20), field(110, 30, 'WallActivated', true), field(120, 30, 'WallActivated', false),
    field(130, 30, 'WallActivated', true), field(140, 50, 'Instigator', 0),
    screenPoint(150, '(25,55,0)'),
    ...[150, 180].map(t => field(t, 40, 'ReplicatedMovement', JSON.stringify({ location: [t, 2, 3] }))),
    field(200, 51, 'Owner', 50), field(250, 30, 'Instigator', 10), field(300, 30, 'WallActivated', false),
    field(350, 30, 'WallActivated', true), field(400, 30, 'Instigator', 0),
    field(600, 41, 'ReplicatedMovement', JSON.stringify({ location: [600, 2, 3] })),
  ])
  const doc = await loadFiles([fields, actors, registry, table('movement', [move(10), move(20)]), manifest()])
  const [anchor] = doc.events.filter(e => e.summon)
  assert.deepEqual([anchor.openedAt, anchor.t, anchor.end, anchor.radius], [100, 150, 600, 1800])
  assert.deepEqual([anchor.at, anchor.motion], [[150, 2, 3], [180, 180, 2, 3]])
  assert.equal(doc.provenance.diagnostics.noEffectPosition, 1)
  assert.deepEqual(doc.events.filter(e => e.kind === 'wall').map(e => [e.at, e.p]), [
    [undefined, undefined], [undefined, undefined], [[25, 55, 0], 1],
  ])
  const carry = doc.events.find(e => e.kind === 'carry')
  assert.deepEqual([carry.viaProxy, carry.p], ['Wingman', undefined])
})

test('declared Valplay and typed death markers require a matching tuple and both clocks', async () => {
  const tuple = { payload_name: 'EReplayEventGroup::CharacterDeath', payload_tag: 8, payload_seconds: 0.6 }
  const words = { word0: 10, word1: 20 }
  for (const change of [{ payload_name: undefined }, { payload_name: null }, { payload_name: 'wrong' },
    { payload_tag: 7 }, { payload_seconds: 0.602 }, { word1: undefined }, { time2: 601, time2_ms: 601 }, {}]) {
    const row = { ...words, ...tuple, ...change }
    const grouped = { type: 'server_timeline_event', time_ms: 600, time2_ms: 600, event_group: 'characterDeath', ...row }
    const raw = { time1: 600, time2: 600, group: 'characterDeath', ...row }
    for (const inputs of [[manifest(), table('events', [raw]), table('movement', [move(10), move(20)])],
      [manifest({ bundle_schema_version: 2 }), ndjson('events', [grouped]), ndjson('movement', [move(10), move(20)])]]) {
      const doc = await loadFiles(inputs), [kill] = doc.events, valid = !Object.keys(change).length
      assert.deepEqual([kill.p, kill.target], valid ? [1, 2] : [undefined, undefined])
      assert.equal(doc.provenance.diagnostics.unverifiedEventLayout, Number(!valid))
      const replay = new Replay(doc)
      for (const t of [600, 599, 601]) assert.equal(!!player(replay, t, 2).death, valid && t >= 600)
    }
  }
  for (const [meta, verified] of [[{}, true], [{ adapter: { schema_version: 2 } }, false]]) {
    const doc = await loadFiles([manifest(meta), ndjson('movement', [move(10), move(20)]), ndjson('events', [
      { type: 'server_timeline_event', event_group: 'characterDeath', time_ms: 600, ...words }])])
    assert.equal(doc.events[0].target, verified ? 2 : undefined)
    assert.equal(doc.provenance.diagnostics.legacyDeathLayout, Number(verified))
  }
})

test('Valplay fabricated origins suppress ambiguous zero points while preserving rays and ammunition', async () => {
  const shots = [[0, 0, 0], [0, 0, 5]].map((location, i) => ({ time_ms: 40 + i, type: 'valorant_shot_received',
    shot: { location, firing_player_state: 1, ammo_remaining: 10, attack_vectors: [[1, 0, 0]] } }))
  for (const count of [0, 1]) {
    const meta = manifest({ adapter: { schema_version: 2, losses: { fabricated_shot_locations: count } } })
    const doc = await loadFiles([meta, ndjson('events', shots), ndjson('movement', [move(10)])])
    assert.deepEqual(doc.events.map(e => [e.at, e.ammo, e.vector]),
      [[count ? undefined : [0, 0, 0], 10, [1, 0, 0]], [[0, 0, 5], 10, [1, 0, 0]]])
    assert.equal(doc.provenance.diagnostics.ambiguousShotOrigin, count)
  }
})

test('long single-interval tables preserve actors and unusual roster sizes without inventing sides', async () => {
  for (const count of [1, 14, 20]) {
    const roster = Array.from({ length: count }, (_, i) => ({
      actor_net_guid: 2 * (i + 1), character_net_guid: 100 + 2 * (i + 1),
    }))
    const movement = [0, 719999].flatMap(t => roster.map((p, i) => move(p.character_net_guid, t, i * 100)))
    for (const actors of [false, true]) {
      const data = await loadFiles([manifest({ players: actors ? [] : roster.toReversed(), duration_ms: 720000 }),
        table('movement', movement, true)])
      assert.equal(data.players.length, count)
      assert.equal(data.tracks.length, count)
      assert.ok(data.players.every(p => p.team === null && p.agent === null))
      assert.equal(data.provenance.roster, actors ? 'actors' : 'players')
      assert.equal(data.provenance.diagnostics.unsegmented, 1)
      assert.equal(data.rounds.length, 1)
      assert.equal(data.rounds[0].start, 0)
      assert.ok(data.rounds[0].end >= 719999)
      for (const k of ['attack','winner','result','live','post','sourceNumber']) assert.ok(data.rounds[0][k] == null)
      const replay = new Replay(data), engine = new CoachingEngine(replay)
      for (const t of [0,719999,1,719999]) {
        const frame = replay.frame(t)
        assert.equal(frame.players.length, count)
        assert.equal(frame.aliveKnown, false)
      }
      assert.equal(engine.compute({}, { mode: 'positions' }).grid.observations, 2 * count)
      for (const side of ['attack', 'defense']) {
        const { grid, scope, wins } = engine.compute({ side }, { mode: 'positions' })
        assert.deepEqual([grid.observations,scope.selected,scope.unknown,wins.eligible], [0,0,1,0])
      }
    }
  }
})

test('roster membership survives an absent or parked track and respawn cuts follow the moving player ID', async () => {
  const players = [{ actor_net_guid: 2, character_net_guid: 20 }, { actor_net_guid: 1, character_net_guid: 10 }]
  const actors = table('actors', [actor(10, '/Characters/Phoenix/Phoenix_PC'), actor(20, '/Characters/Grenadier/Grenadier_PC')])
  const fields = table('fields', [field(10, 1, 'Money', 0), ...rpc(100, 50, 'MulticastResetForRespawn',
    { ShooterCharacter: 20, 249: '(0,0,0.5)', Translation: '(315,42,7)', Scale3D: '(1,1,1)' })])
  const events = table('events', [{ time1: 300, group: 'characterDeath', word0: 20, word1: 10 }])
  for (const stationary of [[], [{ ...move(10, 0, -50000), pos_z: -49900 }]]) {
    const movement = table('movement', [move(20), ...stationary, move(20, 200, 350)])
    const data = await loadFiles([manifest({ players }), actors, events, fields, movement])
    assert.deepEqual(data.players.map(p => p.agent), ['Phoenix', 'Grenadier'])
    assert.equal(data.provenance.layers.movement, 'partial')
    assert.equal(data.provenance.layers.players, 'present')
    assert.deepEqual(data.tracks.map(({ p, cuts }) => [p, cuts]), [[2, [100]]])
    const replay = new Replay(data)
    assert.equal(player(replay, 300).deadAt, 300)
    assert.equal(player(replay, 200).credits, 0)
    assert.equal(replay.pose(1, 200), undefined)
    assert.equal(replay.pose(2, 100).x, 315)
  }
})

test('a menu and repeated map root permit automatic alignment while two played maps disable it', async () => {
  const project = names => loadFiles([manifest({ level_names_and_times: names.map((name, i) => ({ name, time_ms: i * 5 })) }),
    table('movement', [move(10)])])
  const roots = ['/Game/Maps/Menu/MainMenu', '/Game/Maps/Triad/Triad', '/game/maps/triad/triad']
  assert.deepEqual((await project(roots)).map, { name: 'Triad', url: roots[1] })
  const doc = await project([...roots, '/Game/Maps/Duality/Duality'])
  assert.deepEqual(doc.map, { name: 'Unknown map' })
  assert.equal(doc.provenance.diagnostics.multipleMaps, 2)
})

test('nested mode and training maps have offline names in both languages without implying sides', async () => {
  for (const level of classes.mapLevels) {
    const url = '/Game/Maps/' + level, name = level.split('/').at(-1)
    const doc = await loadFiles([manifest({ level_names_and_times: [{ name: url.toLowerCase() }] }),
      table('movement', [move(10), move(20)])])
    assert.deepEqual(doc.map, { name, url })
    const en = labelFor('maps', name, 'en'), ko = labelFor('maps', name, 'ko')
    assert.match(en, /[a-z]/i)
    assert.match(ko, /[가-힣]/)
    assert.equal(labelFor('maps', ko, 'en'), en)
    assert.ok(doc.players.every(p => p.team === null))
    assert.equal(doc.rounds[0].attack, undefined)
  }
})

test('duplicate boundaries collapse and conflicting or repeated source numbers cannot seed round joins', async () => {
  const inputs = [[100, 0], [100, 0], [500, 3], [1000, 2], [1000, 4], [1500, 3]]
  const events = table('events', inputs.map(([time1, word0]) => ({ group: 'roundStarted', time1, word0 })))
  const fields = table('fields', [
    ...[0, 2, 3, 4].flatMap(n => rpc(2000, 88, 'RoundResults[' + n + ']', { RoundNumber: n, WinningTeam: 'Red' })),
    ...rpc(2100, 88, 'MulticastSetPhase', { NewPhase: 4 }),
    ...rpc(2200, 10, 'AbilityCastsThisRound[0]', { Player: 'local-test', Round: 3, RoundPhase: 4, CastTime: 0.1, Slot: 4 }),
  ])
  const data = await loadFiles([manifest(), events, fields, table('movement', [move(10, 200), move(20, 300)])])
  assert.deepEqual(data.rounds.map(r => [r.start, r.sourceNumber, r.winner]),
    [[100, 0, 'Red'], [500, undefined, undefined], [1000, undefined, undefined], [1500, undefined, undefined]])
  const { duplicateBoundaries, ambiguousRounds, unplacedCast } = data.provenance.diagnostics
  assert.deepEqual([duplicateBoundaries, ambiguousRounds, unplacedCast], [1, 3, 1])
  const unsegmented = await loadFiles([manifest(), table('movement', [move(10, 1500)]),
    table('events', [{ time1: 300, group: 'spikePlanted' }])])
  assert.equal(unsegmented.rounds[0].start, 0)
  assert.equal(new Replay(unsegmented).frame(500).spike.status, 'planted')
})

test('repeated raw ultimate markers are diagnostic-only regardless of later state activity', async () => {
  const events = table('events', [100, 110].map(time1 => ({ group: 'characterUltimateUsed', time1, word0: 10 }))
    .concat([{ time1: 0, group: 'roundStarted', word0: 0 }, { time1: 300, group: 'roundStarted', word0: 1 }]))
  for (const states of [[], [false], [true, false]]) {
    const data = await loadFiles([manifest(), events, table('movement', [move(10)]),
      table('fields', states.map(v => field(500, 1, 'bUltimateActive', v)))])
    assert.deepEqual(data.events.map(e => [e.t, e.kind, e.end]), states[0] ? [[500, 'ultimate', 500]] : [])
    assert.equal(data.provenance.diagnostics.ultimateMarkers, 2)
  }
})

test('clock projection requires a unique in-phase origin and rounds the absolute tick to even', async () => {
  const clocks = [[2, 0.199], [2, 0.2], [2, 0.201], [3, 0.799], [3, 0.8], [3, 0.801], [4, 0.0625],
    [4, 3.999], [4, 4], [4, 4.001], [5, 3.98], [5, 4], [5, 8], [5, 8.001]]
  const project = async (live, rows) => {
    const fields = [[0, 2], [200, 3], [live, 4], [5000, 5]].flatMap(([t, NewPhase]) =>
      rpc(t, 88, 'MulticastSetPhase', { NewPhase }))
    rows.forEach(([RoundPhase, CastTime], i) => fields.push(...rpc(9000, 10, 'AbilityCastsThisRound[' + i + ']',
      { Player: 'local-test', Round: 0, Slot: 5, RoundPhase, CastTime })))
    const doc = await loadFiles([manifest(), table('events', [{ time1: 200, group: 'roundStarted', word0: 0 }]),
      table('movement', [move(10)]), table('fields', fields)])
    return [doc.events.map(e => e.t), doc.provenance.diagnostics.ambiguousCastClock]
  }
  assert.deepEqual(await project(1000, clocks), [[199, 999, 1062, 4999, 8980, 9000], 1])
  assert.deepEqual(await project(1001, [[4, 0.0625]]), [[1064], 0])
})

test('successive cast arrays match by component, multiplicity and reset even when positions are reused', async () => {
  const cast = { Player: 'local-test', Round: 0, Slot: 5, CastTime: 0.1, RoundPhase: 4 }
  const typed = [...rpc(150, 88, 'MulticastSetPhase', { NewPhase: 4 })]
  const update = (t, object_net_guid, size, items = []) => {
    for (const [i, patch] of items) typed.push(...rpc(t, 10, 'AbilityCastsThisRound[' + i + ']', patch)
      .map(r => ({ ...r, object_net_guid })))
    typed.push(field(t, 10, 'AbilityCastsThisRound', 0, { packet_id: t, object_net_guid, handle: 2,
      compatible_checksum: 576266545, bit_count: 16, raw_bits: Buffer.from([size * 2, 0]).toString('hex') }))
  }
  update(300, 31, 1, [[0, cast]])
  update(305, 32, 1, [[0, cast]])
  update(310, 31, 2, [[1, cast]])
  update(315, 31, 1)
  update(320, 31, 2, [[1, { CastTime: 0.2 }]])
  update(325, 31, 0)
  update(330, 31, 1, [[0, cast]])
  update(335, 31, 1, [[1, cast]])
  update(340, 31, 1, [[0, { CastTime: 0.22 }]])
  const doc = await loadFiles([manifest(), table('movement', [move(10)]), table('fields', typed),
    table('events', [{ time1: 0, group: 'roundStarted', word0: 0 }])])
  assert.deepEqual(doc.events.map(e => e.t), [250, 250, 250, 250])
  assert.equal(doc.provenance.diagnostics.invalidCastArrays, 1)
  const group = (time_ms, object_net_guid, array) => ({ time_ms, actor_net_guid: 10, object_net_guid,
    type: 'export_group_received', payload: { AbilityCastsThisRound: array } })
  const grouped = await loadFiles([manifest(), ndjson('movement', [move(10)]), ndjson('events', [
    { type: 'server_timeline_event', event_group: 'roundStarted', time_ms: 0, word0: 0 },
    { type: 'rpc_received', function_name: 'MulticastSetPhase', time_ms: 150, payload: { NewPhase: 4 } },
    group(300, 31, [{ Index: 0, ...cast }]), group(305, 32, [{ Index: 0, ...cast }]),
    group(310, 31, [{ Index: 1, ...cast }]), group(320, 31, []), group(330, 31, [{ Index: 0, ...cast }]),
  ])])
  assert.deepEqual(grouped.events.map(e => e.t), [250, 250, 250, 250])
  assert.equal(grouped.provenance.diagnostics.sparseCastArrays, 4)
})

test('controlled-form casts require the state and body to share a separate current controller', async () => {
  const actors = table('actors', [actor(10, '/Characters/Rift/Rift_PC'), actor(30, '/Characters/Rift/Rift_TargetingForm_PC'),
    actor(1, '/Game/GameModes/Bomb/BombPlayerState')])
  const fields = [field(100, 30, 'Instigator', 10), field(100, 1, 'SpawnedCharacter', 10), field(100, 10, 'PlayerState', 1),
    ...rpc(150, 80, 'MulticastSetPhase', { NewPhase: 4 })]
  for (const [t, state, owner] of [[300, 2, 90], [400, 1, 10], [500, 1, 90], [600, 1, 90]]) {
    fields.push(field(t, 30, 'PlayerState', state), ...[1, 10, 30].map(id => field(t, id, 'Owner', owner)))
    if (t === 600) fields.push(field(t, 1, 'SpawnedCharacter', 0))
    fields.push(...rpc(t, 30, 'AbilityCastsThisRound[0]', { Player: 'local-test', Round: 0,
      Slot: 5, CastTime: (t - 150) / 1000, RoundPhase: 4 }), field(t, 30, 'Owner', 0))
  }
  const doc = await loadFiles([manifest(), actors, table('movement', [move(10)]), table('fields', fields),
    table('events', [{ time1: 0, group: 'roundStarted', word0: 0 }])])
  assert.deepEqual(doc.events.map(e => e.t), [500])
  assert.equal(doc.provenance.diagnostics.unplacedCast, 3)
})

test('opposing agent classes on one roster entry never select the last observed portrait', async () => {
  for (const history of [[10, 12], [12, 10]]) {
    const players = [{ actor_net_guid: 2, character_net_guids: history }]
    const actors = table('actors', [actor(10, '/Characters/Hunter/Hunter_PC'), actor(12, '/Characters/Wushu/Wushu_PC')])
    const data = await loadFiles([manifest({ players }), actors, table('movement', [move(10), move(12, 100)])])
    assert.deepEqual(data.players.map(p => p.agent), [null])
    assert.equal(data.provenance.diagnostics.ambiguousAgents, 1)
    assert.equal(data.provenance.layers.players, 'present')
    assert.deepEqual(data.tracks.map(track => track.p), [1])
  }
})
