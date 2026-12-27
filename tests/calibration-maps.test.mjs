import test from 'node:test'
import assert from 'node:assert/strict'
import { barrierGeometry, barrierDistanceCm, clusterFloorBands, crossesBarrier, findMapCalibration, findSiteForPlant,
  findSiteNearPlantFloor, findSpawnBarrier, isInsidePlantVolume, loadMapCalibration, parseMapCalibration, plantFloor, spawnBarriers,
} from '../dist/calibration/map-calibration.js'
import { calibrationByteLimit } from '../dist/calibration/read.js'

function zone(verticalFirst = false, shift = 0) {
  const cornersUeCm = []
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) {
    const [u, v, w] = verticalFirst ? [c, b, a] : [a, b, c]
    cornersUeCm.push([shift + 100 * u - 50 * v, 100 * u + 50 * v, 25 + 25 * w])
  }
  return { name: 'test', cornersUeCm, ueBoundsCm: { min: [shift - 150, -150, 0], max: [shift + 150, 150, 50] } }
}

function fixture() {
  const ueBoundsCm = { min: [-1000, -1000, -200], max: [1000, 1000, 1200] }
  const gate = { name: 'gate', positionUeCm: [0, 0, 0], pitchYawRollDeg: [0, 0, 0], scale: [1, 1, 1],
    meshBoundsCm: { min: [-200, -5, -300], max: [200, 500, 1500] } }
  return { maps: [{ mapCode: 'Port', displayName: 'Icebox', ueBoundsCm,
    minimap: { xMultiplier: 0.0001, yMultiplier: -0.0001, xScalarToAdd: 0.5, yScalarToAdd: 0.5 },
    sites: [{ actor: 'BombDestination_A', site: 'B', positionUeCm: [0, 0, 0],
      plantZones: [zone(), zone(true, 500)], plantBoundsCm: { min: [-150, -150, 0], max: [650, 150, 50] } }],
    spawns: [{ name: 'spawn', positionUeCm: [0, 500, 100] }], barriers: [gate], spawnRooms: [],
    floorZBoundariesCm: null, derivedLayerSamplesCm: [[0, 0, 90, 300, 195], [0, 0, 100, 320, 210]] }] }
}

test('exact oriented half-spaces exclude union and rotated AABB gaps, including sideways boxes', () => {
  const map = parseMapCalibration(JSON.stringify(fixture())).maps[0]
  const [one, two] = map.sites[0].plantZones
  for (const box of [one, two]) {
    for (const corner of box.cornersUeCm) assert.equal(isInsidePlantVolume(corner, box), true)
    assert.deepEqual(plantFloor(box).map(p => p[2]), [0, 0, 0, 0])
  }
  for (const point of [[0, 0, 25], [500, 0, 0]]) assert.equal(findSiteForPlant(map, point).site, 'B')
  for (const point of [[140, -140, 0], [250, 0, 0], [0, 0, -0.1], [0, 0, 51], [NaN, 0, 1]]) {
    assert.equal(findSiteForPlant(map, point), undefined)
  }
})

test('explicit floor contact reports the vertical gap without widening or lowering exact volumes', () => {
  const map = parseMapCalibration(fixture()).maps[0]
  for (const x of [0, 500]) {
    const point = [x, 0, -4.25]
    assert.equal(findSiteForPlant(map, point), undefined)
    const contact = findSiteNearPlantFloor(map, point, 5)
    assert.equal(contact.site.site, 'B')
    assert.equal(contact.riseCm, 4.25)
    assert.equal(findSiteNearPlantFloor(map, point, 4), undefined)
    assert.equal(findSiteNearPlantFloor(map, [x, 0, 51], 5), undefined)
    assert.equal(findSiteNearPlantFloor(map, [x, 0, 14], 0).riseCm, 0)
    assert.deepEqual(point, [x, 0, -4.25])
  }
  for (const point of [[140, -140, -2], [250, 0, 0], [0, 0, -6], [NaN, 0, 0]]) {
    assert.equal(findSiteNearPlantFloor(map, point, 5), undefined)
  }
  assert.equal(findSiteNearPlantFloor(map, [0, 0, 0], Infinity), undefined)
})

test('sloped floors use the local supporting plane, including where the global Z range overlaps', () => {
  const f = fixture()
  const cornersUeCm = []
  for (const x of [-100, 100]) for (const y of [-50, 50]) for (const z of [0, 100]) {
    cornersUeCm.push([0.8 * x - 0.6 * z, y, 0.6 * x + 0.8 * z])
  }
  const box = { min: [-140, -50, -60], max: [80, 50, 140] }
  Object.assign(f.maps[0].sites[0], { plantBoundsCm: box,
    plantZones: [{ name: 'ramp', ueBoundsCm: box, cornersUeCm }] })
  const map = parseMapCalibration(f).maps[0]
  for (const [x, floor] of [[-40, -30], [0, 0], [40, 30], [80, 60]]) {
    const p = [x, 0, floor - 4]
    assert.equal(findSiteForPlant(map, p), undefined)
    assert.equal(findSiteForPlant(map, [x, 0, floor]).site, 'B')
    assert.ok(Math.abs(findSiteNearPlantFloor(map, p, 4).riseCm - 4) < 1e-7)
  }
  assert.equal(findSiteNearPlantFloor(map, [81, 0, 58], 20), undefined)
})

test('pack lookup honors map URL and exact codes before localized aliases, with no default map', () => {
  const f = fixture()
  for (const [mapCode, displayName] of [['Range', 'The Range'], ['RangeV2', 'The Range (V2)'], ['Skirmish_A', 'Skirmish A']]) {
    f.maps.push({ ...f.maps[0], mapCode, displayName, sites: [], minimap: null })
  }
  const pack = parseMapCalibration(f)
  for (const key of ['Port', 'ice BOX', '아이스박스', { name: 'test', url: '/Game/Maps/Port/Port.Port' }]) {
    assert.equal(findMapCalibration(pack, key).mapCode, 'Port')
  }
  assert.equal(findMapCalibration(pack, { name: 'The Range', url: '/Game/Maps/RangeV2/RangeV2' }).mapCode, 'RangeV2')
  assert.equal(findMapCalibration(pack, 'Skirmish A').mapCode, 'Skirmish_A')
  assert.equal(findMapCalibration(pack, 'unknown'), undefined)
  assert.equal(findMapCalibration(undefined, 'Icebox'), undefined)
})

test('static gate plane, clipped box and actor-only estimates preserve finite spans', () => {
  const map = parseMapCalibration(fixture()).maps[0]
  const [gate] = spawnBarriers(map)
  assert.equal(gate.boxUeCm.length, 8)
  assert.deepEqual(gate.quadUeCm, [[-200, 0, -200], [200, 0, -200], [200, 0, 1200], [-200, 0, 1200]])
  assert.equal(gate.barrier.meshBoundsCm.max[2], 1500)
  assert.equal(findSpawnBarrier(map, [45, 4, 30]).barrier.name, 'gate')
  assert.equal(findSpawnBarrier(map, [45, 120, 30]), undefined)
  assert.equal(barrierDistanceCm([203, 4, 5], gate), 5)
  assert.equal(crossesBarrier([0, -40, 90], [0, 45, 150], gate), true)
  assert.equal(crossesBarrier([300, -40, 90], [300, 45, 150], gate), false)
  assert.equal(crossesBarrier([0, -40, 1300], [0, 45, 1350], gate), false)
  const estimated = barrierGeometry({ ...gate.barrier, meshBoundsCm: null, pitchYawRollDeg: [0, 45, 0] })
  assert.equal(estimated.estimated, true)
  assert.equal(estimated.boxUeCm, undefined)
  assert.ok(Math.abs(estimated.quadUeCm[0][1] + 250 / Math.sqrt(2)) < 1e-5)
})

test('floor bands use metres on Y and resist staircase chaining', () => {
  const { floors } = parseMapCalibration(fixture()).maps[0]
  assert.deepEqual(floors.map(f => [f.zCm, f.yM, f.samples]), [[95, 0.95, 2], [310, 3.1, 2]])
  const result = clusterFloorBands([[0, 0, 0, 300, 150], [0, 0, 110, 400, 255], [0, 0, 220, 550, 385]])
  assert.ok(result.every(b => b.maxCm - b.minCm <= 125))
  assert.deepEqual(clusterFloorBands([]), [])
})

test('invalid geometry, ordering, units, non-finite and excessive input fail closed', () => {
  for (const edit of [
    m => { m.sites[0].plantZones[0].cornersUeCm.pop() },
    m => { m.sites[0].plantZones[0].cornersUeCm[0][0] += 1 },
    m => { m.sites[0].site = 'D' },
    m => { m.sites.push(m.sites[0]) },
    m => { m.ueBoundsCm.min[2] = 1400 },
    m => { m.minimap.xMultiplier = 0 },
    m => { m.barriers[0].scale[2] = Infinity },
    m => { m.spawns[0].positionUeCm[1] = NaN },
    m => { m.derivedLayerSamplesCm[0][4] = 0 },
    m => { m.floorZBoundariesCm = [30, 10] },
    m => { m.barriers = Array(257).fill(m.barriers[0]) },
    m => { m.metadata = Array(18).fill(0).reduce(a => [a], []) },
  ]) {
    const f = fixture()
    edit(f.maps[0])
    assert.throws(() => parseMapCalibration(f), /Invalid calibration/)
  }
  assert.throws(() => parseMapCalibration({ ...fixture(), units: 'm' }))
  assert.throws(() => parseMapCalibration(' '.repeat(calibrationByteLimit + 1)), /size/)
  assert.throws(() => parseMapCalibration('{"maps":[],"__proto__":{}}'), /key/)
  assert.throws(() => parseMapCalibration('{'), /JSON/)
})

test('optional Blob and same-origin streaming loaders enforce size before and during decoding', async t => {
  assert.equal(await loadMapCalibration(), undefined)
  const json = JSON.stringify(fixture())
  assert.equal((await loadMapCalibration(new Blob([json]))).maps[0].mapCode, 'Port')
  await assert.rejects(loadMapCalibration(new Blob([new Uint8Array(calibrationByteLimit + 1)])), /size/)
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://viewer.invalid/') })
  t.after(() => { if (prior) Object.defineProperty(globalThis, 'location', prior); else delete globalThis.location })
  const url = './metadata/map-calibration.json'
  const request = async (address, options) => {
    assert.equal(address.origin, location.origin)
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    return new Response(json)
  }
  assert.equal((await loadMapCalibration({ url, request })).maps.length, 1)
  let attempts = 0
  for (const invalid of ['//other.invalid/file', 'https://name@viewer.invalid/a', 'file:///data', '/a?q=1']) {
    await assert.rejects(loadMapCalibration({ url: invalid, request: async () => { attempts++ } }))
  }
  assert.equal(attempts, 0)
  assert.equal(await loadMapCalibration({ url, request: async () => new Response(null, { status: 404 }) }), undefined)
  await assert.rejects(loadMapCalibration({ url, request: async () =>
    new Response('{}', { headers: { 'Content-Length': calibrationByteLimit + 1 } }) }), /large/)
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(65536)) },
    cancel() { cancelled = true },
  })
  await assert.rejects(loadMapCalibration({ url, request: async () => new Response(stream) }), /size/)
  assert.equal(cancelled, true)
})
