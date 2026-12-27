import test from 'node:test'
import assert from 'node:assert/strict'
import { createFloorSampler } from '../dist/tactical3d/index.js'

const batch = (xyz, indices) => ({
  vertices: new Float32Array(xyz.flatMap(p => [...p, 0, 1, 0, 1, 1, 1, 1])),
  indices: indices && new Uint32Array(indices),
})
const square = y => batch([[-5, y, 0], [0, y, 0], [0, y, 5], [-5, y, 5]], [0, 1, 2, 2, 3, 0])

test('sample glTF XZ in UE cm, disambiguate stacked floors and avoid jumps at gaps and tile seams', () => {
  for (const batches of [[square(2), square(5)], [square(5), square(2)]]) {
    const floor = createFloorSampler({ batches })
    assert.equal(floor(-400, -400, 202), 200)
    assert.equal(floor(-400, -400, 390), 500)
    assert.equal(floor(-250, -250, 350), 200)
    assert.equal(floor(0, -500, 20), 200)
    assert.equal(floor(-500, 0, 700), undefined)
    assert.equal(floor(10, -200, 200), undefined)
    assert.equal(floor(-100, 200, 200), undefined)
    assert.equal(floor(-200, -250, NaN), undefined)
    assert.equal(floor(Infinity, 0, 50), undefined)
  }
})

test('sample ramps and very broad triangles without treating walls as ground', () => {
  const ramp = batch([[0, 1, 0], [0, 3, -8], [8, 5, 0]])
  const wall = batch([[0, 2, 0], [4, 2, 0], [0, 20, -4]])
  const broad = batch([[-400, -1, -400], [400, -1, -400], [400, -1, 400]])
  const floor = createFloorSampler({ batches: [ramp, wall, broad] }, 50)
  assert.equal(floor(200, 200, 250), 250)
  assert.equal(floor(200, 200, -100), -100)
  assert.equal(floor(100, 200, 1100), undefined)
  assert.equal(floor(500, 500, 300), undefined)
  assert.equal(floor(25000, 25000, -100), -100)
})

test('reject incompatible, corrupt or excessive scenes without returning a partial floor index', () => {
  const a = square(2)
  for (const b of [
    { ...a, indices: new Uint32Array([1, 0, 9000]) }, { ...a, vertices: a.vertices.slice(1) },
    { ...a, indices: new Uint32Array(4) }, { ...a, indices: new Uint32Array(300001 * 3) },
    batch([[1, 2, 3], [4, NaN, 5], [10, 20, 30]]),
    batch([[1, 2, 3], [4, 0, 5], [1e8, 0, 30]]),
  ]) assert.equal(createFloorSampler({ batches: [a, b] }), undefined)
  assert.equal(createFloorSampler({ batches: [] }), undefined)
  assert.equal(createFloorSampler({ batches: [a] }, -1), undefined)
})
