import test from 'node:test'
import assert from 'node:assert/strict'
import { interpolate } from '../dist/motion.js'
import { Camera3D, pick, project, screenRay, viewFor } from '../dist/view3d/camera.js'
import { corners, direction, dot, position, sub, transformBounds, uePoint, unit } from '../dist/view3d/coords3d.js'
import { mapEntry, mapPath, parseManifest, referenceAlignment } from '../dist/view3d/manifest.js'

function close(actual, expected, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length)
  for (const [i, v] of actual.entries()) assert.ok(Math.abs(v - expected[i]) < tolerance, actual + ' vs ' + expected)
}

const box = { min: [-50, -7, -35], max: [50, 14, 35] }
const map = { mapCode: 'Duality', displayName: 'Bind', file: 'models/collision.glb' }
const rows = [[0, 0.01, 0, 7], [0, 0, 0.01, 1], [0.01, 0, 0, -2], [0, 0, 0, 1]]
const custom = { ...map, transformFromUeCm: rows, bytes: 120, sha256: 'AB'.repeat(32), triangles: 16,
  ueBoundsCm: [[0, 0, 0], [500, 500, 500]], gltfBoundsM: { min: [7, 1, -2], max: [12, 6, 3] },
  referencePointsUeCm: [[0, 0, 0], { name: 'B', ueCm: [100, 200, 300], gltfM: [9, 4, -1] }] }

test('centimetres, crossed axes, signed yaw, wrapped pitch and all eight bounds corners', () => {
  close(uePoint([321, -75, 183]), [3.21, 1.83, 0.75])
  close(direction(0, 0), [1, 0, 0])
  close(direction(90, 0), [0, 0, -1])
  close(direction(180, 0), [-1, 0, 0])
  close(direction(-90, 0), [0, 0, 1])
  close(direction(53, 90), [0, 1, 0])
  close(direction(-721, 270), [0, -1, 0])
  close(direction(45, 45), [0.5, Math.SQRT1_2, -0.5])
  close(direction(45, 315), [0.5, -Math.SQRT1_2, -0.5])
  const bounds = transformBounds({ min: [-300, 100, 0], max: [400, 800, 600] })
  close(bounds.min, [-3, 0, -8])
  close(bounds.max, [4, 6, -1])
})

test('manifest transform replaces the default and translations do not rotate aim', () => {
  const [entry] = parseManifest({ maps: [custom] })
  assert.equal(entry.sha256, 'ab'.repeat(32))
  const matrix = entry.transformFromUeCm
  close(uePoint([100, 200, 300], matrix), [9, 4, -1])
  close(direction(90, 0, matrix), [1, 0, 0])
  close(direction(0, 45, matrix), [0, Math.SQRT1_2, Math.SQRT1_2])
  assert.deepEqual(transformBounds(entry.ueBoundsCm, matrix), entry.gltfBoundsM)
  assert.deepEqual(referenceAlignment(entry).map(p => p.inside), [true, true])
  assert.equal(referenceAlignment(entry)[1].errorM, 0)
  const [flat] = parseManifest({ maps: [{ ...custom, transformFromUeCm: matrix,
    referencePointsUeCm: { spawn: { x: 100, y: 200, z: 300 }, remote: [5000, 0, 0] } }] })
  assert.deepEqual(referenceAlignment(flat).map(p => p.inside), [true, false])
  close(referenceAlignment(flat)[0].world, [9, 4, -1])
  const [standard] = parseManifest({ maps: [map] })
  close(uePoint([100, 200, 300], standard.transformFromUeCm), [1, 3, -2])
})

test('map selection matches internal and localized names and declines ambiguous matches', () => {
  const entries = parseManifest({ maps: [map] })
  for (const input of [{ name: 'Bind' }, { name: '바인드' }, { name: 'Other', url: '/Game/Maps/Duality/Duality' }]) {
    assert.equal(mapEntry(entries, input, 'COLLISION.GLB'), entries[0])
  }
  assert.equal(mapEntry(entries, { name: 'Bind' }, 'other.glb'), undefined)
  assert.equal(mapEntry(entries, { name: 'Ascent' }), undefined)
  assert.equal(mapEntry([...entries, ...entries], { name: 'Bind' }), undefined)
  assert.equal(mapPath('./maps-3d/maps/바인드 A.glb'), 'maps/바인드 A.glb')
})

test('Windows extraction entries inherit or override row-major transform descriptors and named UE references', () => {
  const transformFromUeCm = { matrix: rows, matrixConvention: 'row-major, column vector [x,y,z,1]' }
  const referencePointsUeCm = [{ name: 'Site C', positionUeCm: [100, 200, 300] }]
  const [a, b] = parseManifest({ transformFromUeCm, maps: [{ ...map, referencePointsUeCm },
    { ...map, referencePointsUeCm, transformFromUeCm: { matrix: rows.map((r, i) => i ? r : [0, 0.01, 0, 2]) } }] })
  assert.equal(a.referencePointsUeCm[0].name, 'Site C')
  close(referenceAlignment(a)[0].world, [9, 4, -1])
  close(referenceAlignment(b)[0].world, [4, 4, -1])
  assert.throws(() => parseManifest({ transformFromUeCm: {}, maps: [] }), /4×4/)
})

test('reject invalid manifest metadata, transforms, reference pairs and nonlocal paths', () => {
  for (const file of ['//server/a.glb', '/a.glb', 'a/../b.glb', 'a%2Fb.glb', 'file:x.glb', 'x\\y.glb',
    'a.glb#z', 'a.glb?b.glb', 'data:x.glb', 'a//b.glb', 'a.gltf', 'https://example.invalid/a.glb']) {
    assert.throws(() => mapPath(file), /maps-manifest/)
  }
  for (const change of [{ bytes: 1.2 }, { triangles: -100 }, { sha256: 'zz'.repeat(32) }, { mapCode: '' },
    { gltfBoundsM: [[1, 0, 0], [0, 0, 0]] }, { referencePointsUeCm: [[0, 0]] }]) {
    assert.throws(() => parseManifest({ maps: [{ ...map, ...change }] }), /maps-manifest/)
  }
  for (const transformFromUeCm of [[], [1, 2, 3], Array(16).fill(0), [...rows.slice(0, 3), [0, 1, 0, 1]],
    [[0, 0, 0, 0], ...rows.slice(1)], [[NaN, 0, 0, 0], ...rows.slice(1)]]) {
    assert.throws(() => parseManifest({ maps: [{ ...map, transformFromUeCm }] }), /4×4/)
  }
  assert.throws(() => parseManifest({ maps: [{ ...custom, transformFromUeCm: undefined }] }), /4×4/)
})

test('perspective clips behind, outside, near and far geometry and inverts the projection for picking', () => {
  const view = viewFor([0, 1, 10], [0, 0, -1], 800, 500)
  close(project(view, [0, 1, 0]), [400, 250])
  for (const p of [[0, 0, 11], [0, 1, 9.99], [0, 1, -4000], [0, 100, 0], [100, 1, 0]]) assert.equal(project(view, p), undefined)
  for (const p of [[1, 0.1, 4], [-2, 1, 0], [0, 1, 3]]) {
    const ray = screenRay(view, project(view, p))
    close(ray.direction, unit(sub(p, view.eye)))
  }
  const capsule = (id, z) => ({ id, a: [0, 0.4, z], b: [0, 1.4, z], radius: 0.4 })
  const bodies = [capsule(1, 0), capsule(2, 5), capsule(3, 11)]
  assert.equal(pick(screenRay(view, [400, 250]), bodies), 2)
  assert.equal(pick(screenRay(view, [0, 0]), bodies), undefined)
  assert.equal(pick({ origin: [0, 10, 0], direction: [0, -1, 0] }, bodies), 1)
  assert.equal(pick({ origin: [0, 1.7, 1], direction: [0, 0, -1] }, bodies), 1)
})

test('orbit fits perspective at every aspect ratio, pans, zooms and eases to a selected player', () => {
  const camera = new Camera3D(box)
  for (const [width, height] of [[1200, 300], [300, 1200], [900, 600]]) {
    camera.resize(width, height)
    const view = camera.view(0)
    for (const p of corners(box)) assert.ok(project(view, p))
  }
  const initial = camera.view(0)
  camera.rotate(70, -90)
  camera.pan(100, -80)
  camera.zoom(-200)
  assert.notDeepEqual(camera.view(0).eye, initial.eye)
  camera.reset()
  close(camera.view(0).eye, initial.eye)
  const p = { id: 3, pose: { x: -300, y: 100, z: 0, yaw: 12, pitch: 0 } }
  camera.focusOn(p.id, 20)
  close(camera.view(20, p).eye, initial.eye)
  assert.equal(camera.animating, true)
  const view = camera.view(370, p)
  assert.equal(camera.animating, false)
  close(project(view, uePoint(position(p.pose, 85))), [450, 300])
})

test('free flight preserves the starting view, normalizes diagonal speed and clamps long frame gaps', () => {
  const camera = new Camera3D(box)
  const initial = camera.view(0)
  camera.switch('free', initial)
  close(camera.view(0).eye, initial.eye)
  close(camera.view(0).forward, initial.forward)
  camera.move(new Set(['w', 'd']), 0.1)
  const next = camera.view(0)
  close([Math.hypot(...sub(next.eye, initial.eye))], [0.8])
  camera.move(new Set([' ', 'e', 'shift']), 12)
  close(sub(camera.view(0).eye, next.eye), [0, 2.7, 0])
  camera.move(new Set(['q', 'c']), 0.1)
  close(sub(camera.view(0).eye, next.eye), [0, 1.9, 0])
  camera.rotate(60, 35)
  assert.notDeepEqual(camera.view(0).forward, next.forward)
})

test('free flight retains close detail near the ground and raises the near plane above the map', () => {
  const camera = new Camera3D(box)
  camera.resize(800, 600)
  camera.switch('free', viewFor([0, 1, 0], [0, 0, -1], 800, 600))
  close(project(camera.view(0), [0, 1, -0.05]), [400, 300])
  for (let i = 0; i < 30; i++) camera.move(new Set(['shift', 'e']), 0.1)
  const high = camera.view(1)
  assert.equal(project(high, [0, high.eye[1], -0.25]), undefined)
  close(project(high, [0, high.eye[1], -2]), [400, 300])
})

test('POV uses the exact interpolated eye and facing through a wrap and falls back on death, down or missing pose', () => {
  const pose = interpolate([0, 100, 200, 300, 359, 355, 100, 300, 300, 400, 1, 5], 50)
  const [entry] = parseManifest({ maps: [custom] })
  const camera = new Camera3D(box, entry.transformFromUeCm)
  camera.resize(720, 450)
  const p = { id: 1, pose }
  camera.switch('pov')
  const view = camera.view(0, p)
  close(view.eye, [9.5, 6.15, 0])
  close(view.forward, [0, 0, 1])
  const vertical = camera.view(1, { ...p, pose: { ...pose, pitch: 90 } })
  close(vertical.forward, [0, 1, 0])
  close([dot(vertical.forward, vertical.up), Math.hypot(...vertical.right)], [0, 1])
  camera.shoulder = true
  assert.notDeepEqual(camera.view(2, p).eye, view.eye)
  camera.focusOn(p.id, 2)
  assert.equal(camera.animating, false)
  close(camera.view(2, p).forward, view.forward)
  for (const player of [undefined, { ...p, deadAt: 0 }, { ...p, temporary: 'down' }, { id: 1 }]) {
    camera.switch('pov')
    camera.view(4, player)
    assert.equal(camera.mode, 'orbit')
  }
  camera.reset()
  assert.equal(camera.shoulder, false)
})
