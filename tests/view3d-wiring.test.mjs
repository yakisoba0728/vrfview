import test from 'node:test'
import assert from 'node:assert/strict'
import { eventReference, parseAbilitySpecs } from '../dist/calibration/ability-specs.js'
import { parseMapCalibration } from '../dist/calibration/map-calibration.js'
import { demo, DEMO_ROUND, DEMO_TIME } from '../dist/demo.js'
import { Replay } from '../dist/playback.js'
import { lineInstances, Tactical3DLayer } from '../dist/tactical3d/index.js'
import { Camera3D, project } from '../dist/view3d/camera.js'
import { uePoint } from '../dist/view3d/coords3d.js'
import { sidecarSources } from '../dist/view3d/local.js'
import { MapLoader } from '../dist/view3d/map-loader.js'
import { TacticalScene } from '../dist/view3d/scene.js'
import { sliceLevels, TacticalView } from '../dist/view3d/tactical.js'
import { triangle } from './view3d-fixtures.mjs'

const replay = new Replay(demo('Foundry'))
const time = replay.data.rounds[DEMO_ROUND].start + DEMO_TIME
const frame = replay.frame(time)
const base = 'https://example.invalid/view/?bundle=private&lang=en'
const file = (name, value) => new File([JSON.stringify(value)], name)
const manifest = file('maps-manifest.json', { maps: [{ mapCode: 'Foundry', displayName: 'Foundry', file: 'room.glb' }] })
const model = new File([triangle().encode()], 'room.glb')
const map = { mapCode: 'Foundry', displayName: 'Foundry', minimap: null,
  ueBoundsCm: { min: [-8000, -8000, -500], max: [8000, 8000, 900] }, spawns: [], spawnRooms: [],
  sites: [], barriers: [], floorZBoundariesCm: null, derivedLayerSamplesCm: [[0, 0, 100, 450, 275], [15, 0, 100, 450, 275]] }
const calibration = file('map-calibration.json', { maps: [map] })
const directory = '/Game/Characters/Wraith/Test/'
const catalog = { units: { distance: 'cm', time: 'ms' }, slotDirectories: { Wraith: { Ability2: directory } },
  abilities: [{ category: 'smoke', agentCode: 'Wraith', slot: 'Ability2',
    exactClassPath: directory + 'Zone_Wraith_4_Smoke.Zone_Wraith_4_Smoke_C',
    radiusCm: 532, innerRadiusCm: null, widthCm: null, lengthCm: null, thicknessCm: null, heightCm: null,
    activeDurationMs: null, windupMs: null, fadeMs: null, sources: { radiusCm: 'fixture' }, additionalMeasurements: [] }],
  tuning: [] }
const specs = file('ability-specs.json', catalog)
const smoke = { kind: 'smoke', t: time - 50, end: time + 1500, at: [0, 0, 150], slot: 5, specKey: 'dark' }
const isolated = e => ({ ...frame, effects: [e], players: [], flashes: [], spike: undefined })

function loaderFor(t) {
  const installs = [], notices = [], messages = []
  globalThis.location = { href: base }
  globalThis.Worker = class {
    postMessage(request) {
      messages.push(structuredClone(request))
      this.onmessage({ data: { scene: { triangles: 1 } } })
    }
    terminate() {}
  }
  t.after(() => { delete globalThis.Worker; delete globalThis.location })
  const loader = new MapLoader(replay.data.map, (scene, data) => installs.push({ scene, data }), n => notices.push(n?.key))
  return { loader, installs, notices, messages }
}

test('discovery makes no metadata probes for missing, empty, unrelated or disabled packs', async t => {
  const { loader, installs } = loaderFor(t)
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }))
  await loader.discover()
  request.mock.mockImplementation(async () => Response.json({ maps: [] }))
  await loader.discover()
  request.mock.mockImplementation(async () => Response.json({ maps: [{ displayName: 'Other', mapCode: 'Other', file: 'room.glb' }] }))
  await loader.discover()
  await loader.discover(null)
  assert.equal(request.mock.callCount(), 3)
  assert.ok(request.mock.calls.every(call => call.arguments[0].pathname === '/view/maps-3d/maps-manifest.json'))
  assert.deepEqual(installs, [])
})

test('matched packs use sibling metadata with same-origin credentials, referrer and redirect restrictions', async t => {
  const { loader, messages } = loaderFor(t)
  const routes = new Map([['/pack/maps/maps-manifest.json', manifest], ['/pack/maps/room.glb', model],
    ['/pack/metadata/map-calibration.json', calibration], ['/pack/metadata/ability-specs.json', specs]])
  const request = t.mock.method(globalThis, 'fetch', async url => new Response(routes.get(url.pathname)))
  await loader.discover('/pack/maps')
  assert.deepEqual(request.mock.calls.map(c => c.arguments[0].pathname).sort(), [...routes.keys()].sort())
  for (const { arguments: [url, options] } of request.mock.calls) {
    assert.equal(url.origin, new URL(base).origin)
    assert.equal(url.search + url.hash, '')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.redirect, 'error')
    assert.equal(options.mode, 'same-origin')
  }
  assert.equal(loader.sidecars.specs.resolve('Zone_Wraith_4_Smoke').radiusM, 5.32)
  assert.equal(loader.sidecars.calibration.maps[0].floors.length, 2)
  assert.deepEqual(Object.keys(messages[0]).sort(), ['entry', 'file'])
  assert.equal(loader.selection.model.scene, undefined)
  assert.equal(loader.selection.sidecars, loader.sidecars)
  const before = request.mock.callCount()
  await loader.restore(loader.selection)
  assert.equal(request.mock.callCount(), before)
  await loader.discover('/pack/maps', 'off')
  assert.equal(request.mock.callCount(), before + 2)
  assert.equal(loader.sidecars.specs, undefined)
})

test('explicit calibration even without a model requests only approved paths and supports a single document', async t => {
  const { loader, notices } = loaderFor(t)
  const request = t.mock.method(globalThis, 'fetch', async url => new Response(url.pathname.endsWith('/ability-specs.json') ? specs : calibration))
  for (const address of ['https://elsewhere.invalid/a', '//elsewhere.invalid/b', 'file:///private', 'data:text/plain,abc',
    'https://user@example.invalid/metadata', '/meta?auth=1', '/meta#tag']) {
    assert.throws(() => sidecarSources(new AbortController().signal, undefined, address))
    await loader.discover(null, address)
    assert.equal(notices.at(-1), 'map3dMetadata')
  }
  assert.equal(request.mock.callCount(), 0)
  await loader.discover(null, './custom.json')
  assert.equal(request.mock.callCount(), 1)
  assert.equal(request.mock.calls[0].arguments[0].pathname, '/view/custom.json')
  assert.equal(loader.current, undefined)
  assert.ok(loader.sidecars.calibration)
  await loader.discover(null, './local')
  assert.equal(request.mock.callCount(), 3)
  assert.ok(loader.sidecars.specs)
  assert.ok(loader.sidecars.calibration)
  loader.clear()
  assert.equal(loader.selection, undefined)
})

test('manual sidecars attach before, with or after a model, and a malformed sibling does not erase a working file', async t => {
  const { loader, messages, notices } = loaderFor(t)
  const request = t.mock.method(globalThis, 'fetch', () => { throw Error('No transport for picked files') })
  await loader.open([calibration])
  assert.ok(loader.sidecars.calibration)
  await loader.open([manifest, specs])
  assert.equal(notices.at(-1), 'map3dChoose')
  await loader.open([model])
  const initial = loader.current
  assert.equal(initial.entry.file, 'room.glb')
  assert.equal(messages.length, 1)
  const original = loader.sidecars.calibration
  await loader.open([file('map-calibration.json', {}), specs])
  assert.equal(notices.at(-1), 'map3dMetadata')
  assert.equal(loader.current, initial)
  assert.equal(loader.sidecars.calibration, original)
  assert.equal(messages.length, 1)
  await loader.open([specs, specs, model])
  assert.equal(notices.at(-1), 'map3dFiles')
  assert.equal(loader.current, initial)
  loader.clear()
  await loader.open([manifest, model, calibration, new File(['{'], 'ability-specs.json')])
  assert.ok(loader.sidecars.calibration)
  assert.equal(loader.sidecars.specs, undefined)
  assert.equal(notices.at(-1), 'map3dMetadata')
  assert.equal(loader.current.file, model)
  assert.equal(request.mock.callCount(), 0)
})

test('clear and replacement cancel late sidecars independently of the GLB worker', async t => {
  const { loader, installs } = loaderFor(t)
  const pending = Promise.withResolvers(), started = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/map-calibration.json')) {
      started.resolve(options.signal)
      return pending.promise
    }
    if (url.pathname.endsWith('/ability-specs.json')) return new Response('', { status: 410 })
    return new Response(url.pathname.endsWith('.glb') ? model : manifest)
  })
  const task = loader.discover()
  const signal = await started.promise
  await loader.open([model])
  assert.ok(signal.aborted)
  pending.resolve(new Response(calibration))
  await task
  assert.equal(loader.current.file, model)
  assert.equal(loader.sidecars.calibration, undefined)
  assert.equal(installs.length, 1)
})

test('keyed smokes have a full sphere before the optional pack and preserve observed and extracted precedence', () => {
  const layer = new Tactical3DLayer(replay)
  const scene = new TacticalScene()
  for (const [specKey, slot, radius] of [['dark', 5, 410], ['ruse', 5, 400], ['burst', 3, 335],
    ['sky', 5, 415], ['nebula', 5, 475], ['cove', 5, 460]]) {
    const event = Object.freeze({ ...smoke, slot, specKey })
    const g = layer.buildTacticalFrame(isolated(event))
    assert.equal(g.effects[0].radiusSource, 'reference')
    assert.equal(g.effects[0].radiusM, radius / 100)
    const ys = g.translucent.positions.filter((_, i) => i % 3 === 1)
    assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 2 * radius / 100) < 1e-5)
    scene.build(replay, isolated(event), { floor: 0, fallback: true, sightlines: false })
    assert.equal(scene.objects[0].shape, 'sphere')
    assert.ok(Math.abs(scene.objects[0].matrix[0] - radius / 100) < 1e-10)
  }
  const exact = new Tactical3DLayer(replay, { specs: parseAbilitySpecs(catalog) })
  const radius = (opts, props) => opts.buildTacticalFrame(isolated({ ...smoke, ...props })).effects[0]
  assert.equal(radius(exact, {}).radiusM, 5.32)
  assert.equal(radius(exact, { referenceRadius: 211 }).radiusSource, 'extracted')
  assert.equal(radius(exact, { radius: 299 }).radiusM, 2.99)
  assert.equal(radius(layer, { referenceRadius: 321 }).radiusM, 3.21)
  for (const token of ['__proto__', 'constructor', 'toString', 'swarm', 'unrecognized', 3, null, {}, 'x'.repeat(1000)]) {
    assert.equal(eventReference({ ...smoke, specKey: token }), undefined)
  }
  assert.equal(eventReference(smoke, 'Jett'), undefined)
  assert.equal(eventReference({ ...smoke, slot: 3 }), undefined)
  assert.equal(eventReference({ ...smoke, kind: 'ground' }), undefined)
})

test('motion ribbons include moving smokes, recon summons and deployed actors without cursor or future samples', () => {
  const layer = new Tactical3DLayer(replay)
  for (const props of [{ kind: 'smoke' }, { kind: 'ability', effectAgent: 'Sova', summon: true },
    { kind: 'ability', summon: true }, { kind: 'trap' }, { kind: 'ground' }]) {
    const event = { ...smoke, ...props, t: time - 200 }
    const geometry = motion => {
      const g = layer.buildTacticalFrame(isolated({ ...event, motion }))
      return { lines: g.lines.indices.length / 2, triangles: g.translucent.indices.length / 3 }
    }
    const start = geometry()
    const flight = [time - 100, 60, 0, 200, time, 120, 0, 150, time + 10, 180, 0, 140]
    assert.deepEqual(geometry(flight), { lines: start.lines + 2, triangles: start.triangles + 4 })
    assert.deepEqual(geometry([time, 7000, 0, 0]), start)
    event.t = time - 900
    assert.deepEqual(geometry([time - 750, 20, 0, 160]), geometry(), 'Expired trails must not consume batch space')
    event.targeting = 'cursor'
    assert.deepEqual(geometry(flight), { lines: 0, triangles: 0 })
  }
})

test('dropped and proxy-carried Spike motion outside frame.effects is drawn once and ends with the event', () => {
  for (const props of [{ kind: 'drop' }, { kind: 'carry', p: 2, viaProxy: 'Wingman' }]) {
    const e = { ...props, t: time - 200, end: time + 250, at: [0, 0, 50],
      motion: [time - 100, 60, 10, 150, time, 120, 0, 110] }
    const b = { ...replay.data, events: [e] }
    const r = new Replay(b)
    const layer = new Tactical3DLayer(r)
    const triangles = t => layer.buildTacticalFrame(t, { sightlines: false }).translucent.indices.length / 3
    assert.deepEqual(r.frame(time).effects, [])
    assert.equal(triangles(time), 4)
    assert.equal(triangles(e.end), 0)
    assert.equal(triangles(e.t), 0)
    assert.equal(triangles(time - 1), 2)
    assert.equal(layer.buildTacticalFrame(time, { sightlines: false, spike: false }).lines.indices.length, 0)
  }
})

test('body-only build appends every tactical beam after player marks, grows the buffer and clears stale state', () => {
  const scene = new TacticalScene()
  const options = { sightlines: true, fallback: true, floor: 0 }
  const many = { ...frame, effects: Array(24).fill(smoke) }
  const g = new Tactical3DLayer(replay).buildTacticalFrame(many)
  const body = new TacticalScene().build(replay, { ...many, spike: undefined, flashes: [], effects: [] },
    { ...options, sightlines: false })
  scene.build(replay, many, { ...options, tactical: g })
  assert.deepEqual(scene.objects, body.objects)
  assert.equal(scene.spike, undefined)
  assert.deepEqual(scene.effects, [])
  assert.equal(scene.tactical, g)
  assert.ok(scene.lineCount > 1024)
  assert.equal(scene.lineCount, body.lineCount + g.lines.indices.length / 2)
  assert.deepEqual(scene.lines.slice(0, body.lineCount * 11), body.lines.slice(0, body.lineCount * 11))
  assert.deepEqual(scene.lines.slice(body.lineCount * 11, scene.lineCount * 11), lineInstances(g.lines))
  const buffer = scene.lines.buffer
  scene.build(replay, frame, options)
  assert.equal(scene.lines.buffer, buffer)
  assert.equal(scene.tactical, undefined)
  assert.ok(scene.spike)
})

test('XY-only tether endpoints sample the map while a recorded trap height stays intact', () => {
  const layer = new Tactical3DLayer(replay, { floorCm: 25, floorAt: x => x === 0 ? 80 : 120 })
  const trap = { kind: 'trap', t: time - 100, end: time + 600, points: [[0, 100], [600, 100]] }
  assert.deepEqual(layer.buildTacticalFrame(isolated(trap)).effects[0].at, [3, 1, -1])
  const measured = { ...trap, at: [0, 100, 225] }
  assert.deepEqual(layer.buildTacticalFrame(isolated(measured)).effects[0].at, [3, 2.25, -1])
})

test('presets fill missing site labels from replay, cuts are cumulative and switching to all restores fitted levels', () => {
  const cornersUeCm = []
  for (const x of [-900, 900]) for (const y of [0, 600]) for (const z of [0, 200]) cornersUeCm.push([x, y, z])
  const box = { min: cornersUeCm[0], max: cornersUeCm.at(-1) }
  const site = { actor: 'Pad', site: 'A', positionUeCm: [0, 300, 0], plantBoundsCm: box,
    plantZones: [{ name: 'zone', cornersUeCm, ueBoundsCm: box }] }
  const calibration = parseMapCalibration({ maps: [{ ...map, sites: [site] }] })
  const system = new TacticalView(replay, { calibration, aspect: 1 })
  assert.deepEqual(system.presets.map(p => p.id), ['overview', 'A', 'B', 'C'])
  assert.deepEqual(system.presets[1].target, [0, 2, -3], 'Recorded plants must not shift an authored pad')
  assert.deepEqual(system.floors, [0])
  const fitted = [-3, 9]
  assert.deepEqual(sliceLevels(fitted, system.layer.buildTacticalFrame(frame, { layer: 0 }).clipY), [-3, 2.75])
  assert.equal(sliceLevels(fitted), fitted)
  assert.equal(sliceLevels(), undefined)
  assert.deepEqual(sliceLevels([6, 12], 3), [-1e20, 3])
})

test('director and preset shots become the same orbit used by picking, with interruptible and reduced-motion transitions', () => {
  const system = new TacticalView(replay, { aspect: 16 / 9 })
  const camera = new Camera3D({ min: [-40, 0, -65], max: [40, 5, 65] })
  camera.resize(1280, 720)
  for (const pose of [...system.presets, system.layer.director.at(frame)]) {
    camera.frameShot(pose)
    const view = camera.view(100)
    assert.ok(Math.hypot(...view.eye.map((p, i) => p - pose.eye[i])) < 1e-8)
    assert.ok(Math.hypot(...project(view, pose.target).map((p, i) => p - [640, 360][i])) < 1e-8)
  }
  const before = camera.view(400).eye
  camera.frameShot(system.presets[0], 400)
  assert.equal(camera.animating, true)
  assert.deepEqual(camera.view(400).eye, before)
  const mid = camera.view(550)
  assert.notDeepEqual(mid.eye, before)
  camera.rotate(18, 30)
  assert.equal(camera.animating, false)
  const manual = camera.view(1000)
  assert.notDeepEqual(manual.eye, system.presets[0].eye)
  camera.frameShot(system.presets[1], 1000)
  assert.ok(project(camera.view(1500), uePoint([1200, -5100, 0])))
  assert.equal(camera.animating, false)
})
