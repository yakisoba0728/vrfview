import assert from 'node:assert/strict'
import test from 'node:test'
import { parseGlb, vertexFloats } from '../dist/view3d/glb.js'
import { ViewerError } from '../dist/i18n.js'
import { binaryGlb, Fixture, triangle } from './view3d-fixtures.mjs'

const xyz = [0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1]
const normals = Array(4).fill([0, 0, 1]).flat()
const vertex = (part, i) => [...part.vertices.slice(i * vertexFloats, (i + 1) * vertexFloats)]
const close = (actual, expected) => {
  assert.equal(actual.length, expected.length)
  assert.ok(actual.every((n, i) => Math.abs(n - expected[i]) < 1e-6), actual + ' vs ' + expected)
}
const rejected = (bytes, key) => assert.throws(() => parseGlb(bytes), err =>
  err instanceof ViewerError && (!key || err.notice.key === key))

test('non-indexed triangle has unit face normals, white vertex defaults and a default opaque material', () => {
  const { batches, triangles, bounds } = parseGlb(triangle().encode())
  assert.equal(triangles, 1)
  assert.deepEqual(bounds, { min: [0, 0, 0], max: [1, 1, 0] })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].indices, undefined)
  assert.deepEqual(batches[0].material, { baseColorFactor: [1, 1, 1, 1], alphaMode: 'OPAQUE', doubleSided: false, alphaCutoff: 0.5 })
  close(vertex(batches[0], 1), [1, 0, 0, 0, 0, 1, 1, 1, 1, 1])
})

test('flat normals split hard edges, preserve color for repeated indices and handle degeneracy', () => {
  const f = new Fixture()
  f.add(xyz, new Uint8Array([0, 1, 2, 0, 3, 1, 0, 0, 0]), undefined,
    new Uint8Array([255, 128, 0, 50, 0, 0, 255, 255, 0, 255, 0, 127, 255, 255, 255, 255]))
  const [part] = parseGlb(f.encode()).batches
  assert.equal(part.vertices.length, vertexFloats * 9)
  close(vertex(part, 0), [0, 0, 0, 0, 0, 1, 1, 128 / 255, 0, 50 / 255])
  close(vertex(part, 3), [0, 0, 0, 0, 1, 0, 1, 128 / 255, 0, 50 / 255])
  assert.ok(part.vertices.every(Number.isFinite))
})

test('8, 16 and 32 bit index buffers share transformed vertices and merge material batches with correct offsets', () => {
  for (const Index of [Uint8Array, Uint16Array, Uint32Array]) {
    const f = new Fixture()
    const prim = f.add(xyz, new Index([1, 2, 3]), normals)
    f.json.nodes.push({ mesh: 0, translation: [10, 0, 0] })
    f.json.scenes[0].nodes.push(1)
    f.json.materials = [{ pbrMetallicRoughness: { baseColorFactor: [0.25, 0.5, 0.75, 0.5] }, doubleSided: true, alphaMode: 'BLEND' }]
    prim.material = 0
    const { batches, triangles } = parseGlb(f.encode())
    assert.equal(triangles, 2)
    assert.equal(batches.length, 1)
    assert.deepEqual([...batches[0].indices], [1, 2, 3, 5, 6, 7])
    assert.equal(batches[0].vertices.length, vertexFloats * 8)
    assert.deepEqual(batches[0].material, { baseColorFactor: [0.25, 0.5, 0.75, 0.5], doubleSided: true,
      alphaMode: 'BLEND', alphaCutoff: 0.5 })
  }
})

test('manifest-independent glTF scene selection, parent matrix times child TRS and inverse transpose normal', () => {
  const f = new Fixture()
  f.add(xyz, new Uint16Array([0, 1, 2]), Array(4).fill([Math.SQRT1_2, Math.SQRT1_2, 0]).flat())
  f.json.scenes.push({ nodes: [1] })
  f.json.scene = 1
  f.json.nodes.push({ matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 4, 5, 6, 1], children: [2] },
    { mesh: 0, translation: [1, 2, 3], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 1, 3] })
  const { bounds, batches, triangles } = parseGlb(f.encode())
  assert.equal(triangles, 1)
  close(bounds.min, [4, 9, 12])
  close(bounds.max, [6, 17, 12]) // the final vertex is unused
  close(vertex(batches[0], 1).slice(0, 6), [6, 17, 12, -2 / Math.sqrt(5), 1 / Math.sqrt(5), 0])
})

test('reflected nodes restore winding for both indexed and expanded triangles', () => {
  for (const smooth of [true, false]) {
    const f = new Fixture()
    f.add(xyz, new Uint16Array([0, 1, 2]), smooth ? normals : undefined)
    f.json.nodes[0].scale = [-1, 1, 1]
    const [part] = parseGlb(f.encode()).batches
    if (smooth) assert.deepEqual([...part.indices], [0, 2, 1])
    else close(vertex(part, 1).slice(0, 3), [0, 1, 0])
    close(vertex(part, 1).slice(3, 6), [0, 0, 1])
  }
})

test('interleaved positions, normals and normalized colors honor buffer, view and accessor offsets', () => {
  const f = new Fixture()
  f.view(new Uint8Array([1, 2, 3]))
  const records = Buffer.alloc(3 * 32)
  for (let i = 0; i < 3; i++) {
    for (const [j, v] of [...xyz.slice(i * 3, i * 3 + 3), 0, 0, 1].entries()) records.writeFloatLE(v, i * 32 + j * 4)
    records.set([20, 100, 40, 255 - 20 * i], i * 32 + 24)
  }
  const bufferView = f.view(records, 32)
  f.json.accessors = [
    { bufferView, count: 3, componentType: 5126, type: 'VEC3' },
    { bufferView, count: 3, componentType: 5126, type: 'VEC3', byteOffset: 12 },
    { bufferView, count: 3, componentType: 5121, type: 'VEC4', byteOffset: 24, normalized: true },
  ]
  f.json.meshes[0].primitives.push({ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 } })
  close(vertex(parseGlb(f.encode()).batches[0], 2), [0, 1, 0, 0, 0, 1, 20 / 255, 100 / 255, 40 / 255, 215 / 255])
})

test('RGB and RGBA float, normalized u8/u16, multiple alpha modes and cutoffs', () => {
  for (const n of [3, 4]) for (const Color of [Float32Array, Uint8Array, Uint16Array]) {
    const f = new Fixture()
    const max = Color === Float32Array ? 1 : Color === Uint8Array ? 255 : 65535
    const rgba = [max, 0, Math.round(max * 0.4), max * 0.2].slice(0, n)
    const color = new Color(Array(4).fill(rgba).flat())
    f.add(xyz, new Uint8Array([1, 2, 0]), normals, color).material = 0
    f.add(xyz, new Uint8Array([0, 1, 2]), normals, color).material = 1
    f.json.materials = [{ alphaMode: 'MASK', alphaCutoff: 0.3 }, { alphaMode: 'OPAQUE' }]
    const { batches } = parseGlb(f.encode())
    assert.equal(batches.length, 2)
    assert.equal(batches[0].material.alphaCutoff, 0.3)
    assert.equal(batches[0].material.alphaMode, 'MASK')
    close(vertex(batches[0], 0).slice(6), [1, 0, rgba[2] / max, n === 3 ? 1 : 0.2])
  }
})

test('reject every truncation, bad header, misaligned/duplicate chunks, broken UTF-8 and nonzero BIN padding', () => {
  const f = triangle(), good = f.encode()
  for (let end = 0; end < good.byteLength; end++) rejected(good.slice(0, end), 'map3dHeader')
  for (const [at, value] of [[0, 0], [4, 1], [8, 0], [12, 30], [12, 0xfffffffc], [16, 0], [20, 255]]) {
    const bad = good.slice(0)
    new DataView(bad).setUint32(at, value, true)
    rejected(bad, 'map3dHeader')
  }
  rejected(binaryGlb(f.json), 'map3dHeader')
  rejected(binaryGlb('bad!', f.bin), 'map3dHeader')
  rejected(binaryGlb(f.json, f.bin, [[0x004e4942, f.bin]]), 'map3dHeader')
  assert.equal(parseGlb(binaryGlb(f.json, f.bin, [[42, f.bin]])).triangles, 1)
  const padded = new Fixture()
  padded.add(xyz, new Uint8Array([0, 1, 2]))
  const bad = padded.encode()
  new Uint8Array(bad)[bad.byteLength - 1] = 42
  rejected(bad)
})

test('reject malformed buffer, accessor, node, scene, topology, material and unsupported extension data', () => {
  for (const mutate of [
    j => { j.asset.version = '1.0' }, j => { j.buffers[0].uri = 'secret.bin' },
    j => { j.buffers[0].byteLength++ }, j => { j.bufferViews[0].byteLength-- },
    j => { j.bufferViews[0].buffer = 1 }, j => { j.bufferViews[0].byteOffset = -1 },
    j => { j.bufferViews[0].byteStride = 8 }, j => { j.bufferViews[0].byteStride = 13 },
    j => { j.bufferViews[0].byteStride = 256 }, j => { j.bufferViews[0].byteStride = 16 },
    j => { j.accessors[0].count = 1e30 }, j => { j.accessors[0].count = 2 },
    j => { j.accessors[0].count = 0 }, j => { j.accessors[0].byteOffset = 1 },
    j => { j.accessors[0].sparse = {} }, j => { j.accessors[0].type = 'constructor' },
    j => { j.accessors[0].type = 'VEC2' }, j => { j.accessors[0].componentType = 5125 },
    j => { j.accessors[0].normalized = true }, j => { j.accessors[0].bufferView = 8 },
    j => { j.meshes[0].primitives[0].attributes.POSITION = -1 },
    j => { j.meshes[0].primitives[0].mode = 1 }, j => { j.meshes[0].primitives[0].material = 99 },
    j => { j.scene = -1 }, j => { j.scenes[0].nodes = [12] }, j => { j.scenes[0].nodes = [] },
    j => { j.scenes[0].nodes.push(0) }, j => { j.nodes[0].children = [0] },
    j => { j.nodes.push({ children: [2] }, { children: [1] }) },
    j => { j.nodes[0].children = [1, 1]; j.nodes.push({}) },
    j => { j.nodes[0].rotation = [0, 0, 0, 0] }, j => { j.nodes[0].matrix = Array(16).fill(1) },
    j => { j.nodes[0].mesh = 1 }, j => { j.nodes[0].translation = [0, 2] },
    j => { j.materials = [{ alphaMode: 'NONE' }] }, j => { j.materials = [{ doubleSided: 1 }] },
    j => { j.materials = [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, -1] } }] },
    j => { j.extensionsRequired = ['KHR_draco_mesh_compression'] },
  ]) {
    const f = triangle()
    mutate(f.json)
    assert.throws(() => parseGlb(f.encode()), ViewerError, String(mutate))
  }
})

test('reject invalid index types/values, nonfinite geometry, invalid normals and mismatched or unnormalized color counts', () => {
  for (const bad of [new Uint16Array([1, 2, 4]), new Uint8Array([0, 1]), new Float32Array([0, 1, 2])]) {
    const f = new Fixture()
    f.add(xyz, bad)
    rejected(f.encode())
  }
  for (const issue of ['color-count', 'normalized', 'invalid-normal', 'nonfinite', 'bad-stride']) {
    const f = new Fixture()
    const { attributes, indices } = f.add(xyz, new Uint16Array([0, 1, 2]), normals, new Uint8Array(16))
    if (issue === 'color-count') f.json.accessors[attributes.COLOR_0].count--
    if (issue === 'normalized') f.json.accessors[attributes.COLOR_0].normalized = false
    if (issue === 'invalid-normal') f.bin.fill(0, 48, 60)
    if (issue === 'nonfinite') f.bin.writeFloatLE(NaN, 4)
    if (issue === 'bad-stride') f.json.bufferViews[f.json.accessors[indices].bufferView].byteStride = 4
    rejected(f.encode())
  }
})

test('preflight limits repeated mesh expansion before allocating attribute arrays', () => {
  const f = new Fixture()
  f.add(new Float32Array(3000 * 3))
  f.json.nodes = Array.from({ length: 4000 }, () => ({ mesh: 0 }))
  f.json.scenes[0].nodes = f.json.nodes.map((_, i) => i)
  rejected(f.encode(), 'map3dLimit')
})

test('bound untrusted scene tables before constructing node matrices', () => {
  const f = triangle()
  f.json.nodes = Array(200_001).fill({})
  rejected(f.encode(), 'map3dLimit')
})
