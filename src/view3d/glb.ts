/** Flatten a static scene into material batches in a worker. No external resources or DOM. */
import { finite, record } from '../model.js'
import type { Vec } from '../model.js'
import { affine, emptyBounds, expand, identity, multiply, normalAxes } from './coords3d.js'
import type { Bounds3, Mat4 } from './coords3d.js'
import { check, readGlb, ref, rows, tuple, uint } from './glb-data.js'
import type { Accessor } from './glb-data.js'

export { glbLimit } from './glb-data.js'
export type Rgba = [number, number, number, number]
export type Material = {
  baseColorFactor: Rgba
  doubleSided: boolean
  alphaMode: 'OPAQUE' | 'MASK' | 'BLEND'
  alphaCutoff: number
}
export type Batch = {
  /** Interleaved world position, world normal and linear RGBA vertex multiplier. */
  vertices: Float32Array
  indices?: Uint32Array
  bounds: Bounds3
  material: Material
}
export type GlbScene = { batches: Batch[], bounds: Bounds3, triangles: number }
export const vertexFloats = 10
const decodedLimit = 384 * 1024 * 1024

type Row = Record<string, unknown>
function material({ pbrMetallicRoughness: pbr = {}, alphaMode = 'OPAQUE', doubleSided = false, alphaCutoff = 0.5 }: Row): Material {
  check(record(pbr) && typeof doubleSided === 'boolean' && finite(alphaCutoff) && alphaCutoff >= 0)
  check(alphaMode === 'OPAQUE' || alphaMode === 'MASK' || alphaMode === 'BLEND')
  const baseColorFactor: Rgba = pbr.baseColorFactor === undefined ? [1, 1, 1, 1] : tuple(pbr.baseColorFactor, 4) as Rgba
  check(baseColorFactor.every(v => v >= 0 && v <= 1))
  return { baseColorFactor, doubleSided, alphaMode, alphaCutoff }
}

function local(node: Row): Mat4 {
  if (node.matrix !== undefined) {
    const m = tuple(node.matrix, 16)
    check(node.translation === undefined && node.rotation === undefined && node.scale === undefined && affine(m), 'map3dScene')
    return m
  }
  const { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] } = node
  const [a, b, c] = tuple(scale, 3)
  const [tx, ty, tz] = tuple(translation, 3)
  const q = tuple(rotation, 4), length = Math.hypot(...q)
  check(Math.abs(length - 1) < 0.001, 'map3dScene')
  const [x, y, z, w] = q.map(v => v / length)
  // glTF applies scale, quaternion rotation (x,y,z,w), then translation.
  return [
    a * (1 - 2 * (y * y + z * z)), a * 2 * (x * y + z * w), a * 2 * (x * z - y * w), 0,
    b * 2 * (x * y - z * w), b * (1 - 2 * (x * x + z * z)), b * 2 * (y * z + x * w), 0,
    c * 2 * (x * z + y * w), c * 2 * (y * z - x * w), c * (1 - 2 * (x * x + y * y)), 0,
    tx, ty, tz, 1,
  ]
}

function hierarchy(json: Row, meshCount: number) {
  const list = json.nodes === undefined && json.scenes === undefined ?
    Array.from({ length: meshCount }, (_, mesh): Row => ({ mesh })) : rows(json.nodes)
  const parented = new Set<number>()
  const indices = (ids: unknown = []) => {
    check(Array.isArray(ids) && ids.every(i => uint(i) && i < list.length), 'map3dScene')
    return ids as number[]
  }
  const nodes = list.map(node => {
    const children = indices(node.children)
    for (const id of children) {
      check(!parented.has(id), 'map3dScene')
      parented.add(id)
    }
    check(node.mesh === undefined || uint(node.mesh) && node.mesh < meshCount, 'map3dScene')
    check(node.skin === undefined, 'map3dUnsupported')
    return { matrix: local(node), mesh: node.mesh, children }
  })
  // Check even disconnected components without recursing on untrusted depth.
  const roots = nodes.map((_, i) => i).filter(i => !parented.has(i))
  const visit = roots.slice()
  for (const i of visit) for (const child of nodes[i].children) visit.push(child)
  check(visit.length === list.length, 'map3dScene')
  if (json.scenes === undefined) {
    check(json.scene === undefined, 'map3dScene')
    return { nodes, roots }
  }
  const scenes = rows(json.scenes).map(scene => {
    const top = indices(scene.nodes)
    check(new Set(top).size === top.length && top.every(i => !parented.has(i)), 'map3dScene')
    return top
  })
  return { nodes, roots: ref(scenes, json.scene === undefined ? 0 : json.scene) }
}

function meshes(json: Row, accessors: Accessor[]) {
  const materials = json.materials === undefined ? [] : rows(json.materials).map(material)
  const fallback = material({})
  return rows(json.meshes).map(mesh => {
    const parts = rows(mesh.primitives)
    check(parts.length, 'map3dScene')
    return parts.map(p => {
      check((p.mode === undefined || p.mode === 4) && p.targets === undefined, 'map3dUnsupported')
      check(record(p.attributes))
      const attrs = p.attributes, pos = ref(accessors, attrs.POSITION)
      const normal = attrs.NORMAL === undefined ? undefined : ref(accessors, attrs.NORMAL)
      const color = attrs.COLOR_0 === undefined ? undefined : ref(accessors, attrs.COLOR_0)
      const indices = p.indices === undefined ? undefined : ref(accessors, p.indices)
      const used = new Set<Accessor['view']>()
      for (const index of Object.values(attrs)) {
        const a = ref(accessors, index)
        check(a.count === pos.count && a.view.target !== 34963 && a.byteOffset % 4 === 0)
        check(!used.has(a.view) || a.view.byteStride !== undefined)
        used.add(a.view)
      }
      check(pos.type === 'VEC3' && pos.componentType === 5126)
      check(!normal || normal.type === 'VEC3' && normal.componentType === 5126)
      check(!color || (color.type === 'VEC3' || color.type === 'VEC4') &&
        (color.componentType === 5126 || color.normalized && (color.componentType === 5121 || color.componentType === 5123)))
      check(!indices || indices.type === 'SCALAR' && [5121, 5123, 5125].includes(indices.componentType) &&
        !indices.normalized && !indices.view.byteStride && indices.view.target !== 34962 && !used.has(indices.view))
      const count = indices?.count ?? pos.count
      check(count % 3 === 0)
      const surface = p.material === undefined ? fallback : ref(materials, p.material)
      return { pos, normal, color, indices, count, surface }
    })
  })
}

type Primitive = ReturnType<typeof meshes>[number][number]
type Instance = { primitive: Primitive, matrix: Mat4, normals: NonNullable<ReturnType<typeof normalAxes>> }
type Group = { instances: Instance[], vertices: number, indices: number, material: Material }

function plan(json: Row, accessors: Accessor[]) {
  const parts = meshes(json, accessors)
  const { nodes, roots } = hierarchy(json, parts.length)
  const stack = roots.map(id => ({ id, parent: identity }))
  const groups = new Map<string, Group>()
  let bytes = 0, triangles = 0, instances = 0
  while (stack.length) {
    const { id, parent } = stack.pop()!
    const node = nodes[id], matrix = multiply(parent, node.matrix)
    check(affine(matrix), 'map3dScene')
    for (const child of node.children) stack.push({ id: child, parent: matrix })
    if (node.mesh === undefined) continue
    const normals = normalAxes(matrix)
    check(normals, 'map3dScene')
    for (const primitive of parts[node.mesh]) {
      const { pos, count, surface, indices, normal } = primitive
      // Keep shared indices for smooth meshes. Flat normals need distinct triangle corners.
      const indexed = !!normal && !!indices
      const vertices = indexed ? pos.count : count
      bytes += (vertices * vertexFloats + (indexed ? count : 0)) * 4
      triangles += count / 3
      instances++
      check(bytes <= decodedLimit && triangles <= 8_000_000 && instances <= 200_000, 'map3dLimit')
      const key = JSON.stringify([surface, indexed])
      let group = groups.get(key)
      if (!group) {
        group = { instances: [], vertices: 0, indices: 0, material: surface }
        groups.set(key, group)
        check(groups.size <= 8192, 'map3dLimit')
      }
      group.instances.push({ primitive, matrix, normals })
      group.vertices += vertices
      if (indexed) group.indices += count
    }
  }
  check(triangles, 'map3dScene')
  return { groups, triangles }
}

function flatFace(v: Float32Array, at: number) {
  const b = at + vertexFloats, c = b + vertexFloats
  const x1 = v[b] - v[at], y1 = v[b + 1] - v[at + 1], z1 = v[b + 2] - v[at + 2]
  const x2 = v[c] - v[at], y2 = v[c + 1] - v[at + 1], z2 = v[c + 2] - v[at + 2]
  const x = y1 * z2 - z1 * y2, y = z1 * x2 - x1 * z2, z = x1 * y2 - y1 * x2
  const length = Math.hypot(x, y, z)
  for (let i = at; i <= c; i += vertexFloats) {
    v[i + 3] = length ? x / length : 0
    v[i + 4] = length ? y / length : 1
    v[i + 5] = length ? z / length : 0
  }
}

function batch(group: Group): Batch {
  const v = new Float32Array(group.vertices * vertexFloats)
  const out = group.indices ? new Uint32Array(group.indices) : undefined
  const bounds = emptyBounds()
  const point: Vec = [0, 0, 0]
  let base = 0, offset = 0
  for (const { primitive, matrix: m, normals } of group.instances) {
    const { pos, normal, color, indices, count } = primitive
    const n = normals.matrix, data = pos.data
    const restart = indices ? 2 ** (indices.data.BYTES_PER_ELEMENT * 8) - 1 : 0
    const divisor = color?.componentType === 5121 ? 255 : color?.componentType === 5123 ? 65535 : 1
    const index = (i: number) => {
      // A reflected node reverses face orientation. Restore CCW winding after baking it.
      if (normals.mirrored) i += i % 3 === 1 ? 1 : i % 3 === 2 ? -1 : 0
      if (!indices) return i
      const id = indices.data[i]
      check(id < pos.count && id !== restart)
      return id
    }
    const length = out ? pos.count : count
    for (let i = 0; i < length; i++) {
      const src = out ? i : index(i), dst = (base + i) * vertexFloats
      const j = src * pos.stride, x = data[j], y = data[j + 1], z = data[j + 2]
      for (let k = 0; k < 3; k++) {
        v[dst + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]
        check(Number.isFinite(v[dst + k]))
      }
      if (normal) {
        const b = src * normal.stride, a = normal.data
        const nx = a[b], ny = a[b + 1], nz = a[b + 2]
        const u = n[0] * nx + n[4] * ny + n[8] * nz
        const w = n[1] * nx + n[5] * ny + n[9] * nz
        const r = n[2] * nx + n[6] * ny + n[10] * nz
        const len = Math.hypot(u, w, r)
        check(len > 0 && Number.isFinite(len))
        v[dst + 3] = u / len
        v[dst + 4] = w / len
        v[dst + 5] = r / len
      } else if (i % 3 === 2) flatFace(v, dst - 2 * vertexFloats)
      for (let k = 0; k < 4; k++) {
        const value = color && (k < 3 || color.type === 'VEC4') ? color.data[src * color.stride + k] / divisor : 1
        check(Number.isFinite(value))
        v[dst + 6 + k] = Math.max(0, Math.min(1, value))
      }
    }
    // Ignore unused vertices when fitting the camera.
    for (let i = 0; i < count; i++) {
      const id = base + (out ? index(i) : i)
      if (out) out[offset++] = id
      for (let k = 0; k < 3; k++) point[k] = v[id * vertexFloats + k]
      expand(bounds, point)
    }
    base += length
  }
  return { vertices: v, indices: out, bounds, material: group.material }
}

export function parseGlb(buffer: ArrayBuffer): GlbScene {
  const { json, accessors } = readGlb(buffer)
  const { groups, triangles } = plan(json, accessors)
  const bounds = emptyBounds(), batches: Batch[] = []
  for (const group of groups.values()) {
    const result = batch(group)
    batches.push(result)
    expand(bounds, result.bounds.min)
    expand(bounds, result.bounds.max)
  }
  return { batches, triangles, bounds }
}
