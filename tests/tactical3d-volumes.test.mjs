import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMapCalibration } from '../dist/calibration/map-calibration.js'
import { cross, dot, gltfPoint, sub } from '../dist/calibration/spatial.js'
import { Batches, lineInstances, tint } from '../dist/tactical3d/mesh.js'
import { barrierOpacity, buildMapVolumes, computeLayerClipY } from '../dist/tactical3d/volumes.js'

const round = { start: 100, live: 4000, end: 9000 }
function fixture() {
  const cornersUeCm = []
  for (const x of [100, 300]) for (const y of [200, 800]) for (const z of [100, 190]) cornersUeCm.push([x, y, z])
  const bounds = { min: cornersUeCm[0], max: cornersUeCm[7] }
  const zone = { name: 'pad', ueBoundsCm: bounds, cornersUeCm }
  const barrier = { name: 'wall', positionUeCm: [300, 700, 100], scale: [1, 1, 1],
    pitchYawRollDeg: [0, 90, 0], meshBoundsCm: { min: [295, 400, 100], max: [305, 1000, 600] } }
  return parseMapCalibration({ maps: [{ mapCode: 'test', displayName: 'Fixture', minimap: null,
    ueBoundsCm: { min: [-100, -100, -100], max: [1100, 1100, 1100] }, spawns: [], spawnRooms: [],
    barriers: [barrier], sites: [{ actor: 'A', site: 'A', positionUeCm: [200, 500, 100],
      plantBoundsCm: bounds, plantZones: [zone] }], floorZBoundariesCm: null,
    derivedLayerSamplesCm: [[0, 0, 100, 400, 250], [700, 700, 200, 430, 315]],
  }] }).maps[0]
}

test('static volumes are indexed in glTF metres, retain exact horizontal corners and use upward normals', () => {
  const map = fixture()
  const g = buildMapVolumes(map, { round, timeMs: 600, layerSamples: true })
  assert.deepEqual(gltfPoint([200, 500, 100]), [2, 1, -5])
  assert.deepEqual(g.beacons[0].at, [2, 4.1, -5])
  assert.equal(g.opaque.indices.length, 24)
  assert.equal(g.translucent.indices.length, 12)
  assert.equal(g.lines.indices.length / 2, 4 + 49 + 4 + 4)
  assert.deepEqual([...g.translucent.normals.slice(0, 3)].map(Math.abs), [0, 1, 0])
  const p = g.translucent.positions
  for (let i = 0; i < 12; i += 3) {
    assert.ok([1, 3].includes(p[i]))
    assert.ok(Math.abs(p[i + 1] - 1.035) < 1e-6)
    assert.ok([-2, -8].includes(p[i + 2]))
  }
  assert.deepEqual([...g.translucent.positions.slice(12, 18)], [3, 1, -4, 3, 1, -10])
})

test('buy gates ease out only at the live transition, including seeks and missing rounds', () => {
  assert.deepEqual([99, 100, 3999, 4000, 4250, 4500, 9000].map(t => barrierOpacity(t, round)), [0, 1, 1, 1, 0.5, 0, 0])
  assert.equal(barrierOpacity(100), 0)
  const map = fixture()
  for (const [timeMs, expected] of [[4300, 6], [4900, 0], [102, 6]]) {
    const frame = buildMapVolumes(map, { timeMs, round, sites: false })
    assert.equal(frame.translucent.indices.length, expected)
    assert.equal(frame.opaque.indices.length, 0)
  }
})

test('layer cut takes the closest overlapping pair, or a global gap, and honors authored boundaries', () => {
  const map = fixture()
  assert.equal(computeLayerClipY(map, 0), 3)
  assert.equal(computeLayerClipY(map, 0, [10, 20]), 2.5)
  assert.equal(computeLayerClipY(map, 0, [710, 690]), 3.15)
  assert.equal(computeLayerClipY(map, 0, [5000, 5000]), 3)
  assert.equal(computeLayerClipY(map, 1), undefined)
  assert.equal(computeLayerClipY(map, -1), undefined)
  assert.equal(computeLayerClipY({ ...map, floorZBoundariesCm: [345] }, 0), 3.45)
})

test('triangle winding follows normals for smooth spheres, domes, disks and sloped wall extrusions', () => {
  const b = new Batches(), color = tint(0xffc998)
  const surface = b.translucent
  surface.sphere([0, 0, 0], 3, color)
  surface.sphere([0, 0, 0], 4, color, true, 48)
  surface.cylinder([2, 0, 0], 2, 0.15, color)
  surface.wall([0, 0, 0], [1, 0.5, 3], 3, 0.2, color)
  const { indices, positions, normals } = surface.view()
  assert.ok(indices instanceof Uint32Array)
  const point = i => [...positions.slice(i * 3, i * 3 + 3)]
  for (let i = 0; i < indices.length; i += 3) {
    const [u, v, w] = indices.slice(i, i + 3)
    const [a, b, c] = [point(u), point(v), point(w)]
    const normal = normals.slice(u * 3, u * 3 + 3)
    assert.ok(dot(cross(sub(b, a), sub(c, a)), normal) > 0)
    assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-5)
  }
})

test('line adapter matches core instancing and caps oversized geometry without invalid indices', () => {
  const b = new Batches()
  const draw = () => b.lines.segment([1, 2, 3], [4, 5, 6], tint(0xff0000, 0.5), 2.5)
  draw()
  const storage = new Float32Array(20)
  const packed = lineInstances(b.lines.view(), storage)
  assert.equal(packed.buffer, storage.buffer)
  assert.deepEqual([...packed], [1, 2, 3, 4, 5, 6, 1, 0, 0, 0.5, 2.5])
  for (let i = 0; i < 70000; i++) draw()
  const { lines, truncated } = b.view()
  assert.equal(truncated, true)
  assert.ok(lines.indices.every(n => n < lines.positions.length / 3))
  b.reset()
  assert.equal(b.view().truncated, false)
  assert.equal(b.view().lines.widths.length, 0)
})
