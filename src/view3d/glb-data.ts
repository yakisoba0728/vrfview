/** Read an embedded, uncompressed binary buffer. Nothing in a GLB initiates a request. */
import { ViewerError } from '../i18n.js'
import type { MessageKey } from '../i18n.js'
import { finite, record } from '../model.js'

export const glbLimit = 256 * 1024 * 1024
const jsonLimit = 16 * 1024 * 1024
const jsonTag = 0x4e4f534a, binTag = 0x004e4942
type Row = Record<string, unknown>
export function check(ok: unknown, key: MessageKey = 'map3dData'): asserts ok {
  if (!ok) throw new ViewerError(key)
}

export const uint = (n: unknown): n is number => finite(n) && Number.isSafeInteger(n) && n >= 0
export function ref<T>(items: T[], index: unknown): T {
  check(uint(index) && index < items.length)
  return items[index]
}
export function rows(input: unknown): Row[] {
  check(Array.isArray(input))
  // A short JSON array of empty objects can expand into millions of node matrices.
  check(input.length <= 200_000, 'map3dLimit')
  check(input.every(record))
  return input
}

export function tuple(input: unknown, length: number): number[] {
  check(Array.isArray(input) && input.length === length && input.every(finite))
  return input
}

function chunks(buffer: ArrayBuffer) {
  const size = buffer.byteLength
  check(size <= glbLimit, 'map3dLimit')
  const data = new DataView(buffer)
  const word = (i: number) => data.getUint32(i, true)
  check(size >= 12 && word(0) === 0x46546c67 && word(4) === 2 && word(8) === size, 'map3dHeader')
  let json: unknown, start = 0, length = 0
  for (let offset = 12; offset < size;) {
    check(offset + 8 <= size, 'map3dHeader')
    const bytes = word(offset), type = word(offset + 4)
    offset += 8
    check(bytes % 4 === 0 && bytes <= size - offset, 'map3dHeader')
    if (json === undefined) {
      check(type === jsonTag && bytes > 0, 'map3dHeader')
      check(bytes <= jsonLimit, 'map3dLimit')
      try {
        const payload = new Uint8Array(buffer, offset, bytes)
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
      } catch { throw new ViewerError('map3dHeader') }
    } else if (!start) {
      check(type === binTag && bytes > 0, 'map3dHeader')
      start = offset
      length = bytes
    } else {
      // Unknown trailing extension chunks may be skipped, but never a second JSON or BIN.
      check(type !== jsonTag && type !== binTag, 'map3dHeader')
    }
    offset += bytes
  }
  check(start && record(json) && record(json.asset) && json.asset.version === '2.0', 'map3dHeader')
  check(json.asset.minVersion === undefined || json.asset.minVersion === '2.0', 'map3dUnsupported')
  check(json.extensionsRequired === undefined ||
    Array.isArray(json.extensionsRequired) && !json.extensionsRequired.length, 'map3dUnsupported')
  const buffers = rows(json.buffers)
  check(buffers.length === 1 && buffers[0].uri === undefined, 'map3dUnsupported')
  const bytes = buffers[0].byteLength
  check(uint(bytes) && bytes > 0 && bytes <= length && length - bytes <= 3)
  for (let i = bytes; i < length; i++) check(data.getUint8(start + i) === 0)
  return { json, start, bytes }
}

const types = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }
const components = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
}
export type Accessor = ReturnType<typeof readGlb>['accessors'][number]

export function readGlb(buffer: ArrayBuffer) {
  const { json, start, bytes } = chunks(buffer)
  const views = rows(json.bufferViews).map(v => {
    const { byteLength: length, byteOffset = 0, byteStride, target } = v
    check(v.buffer === 0 && uint(byteOffset) && uint(length) && length > 0 && length <= bytes - byteOffset)
    check(byteStride === undefined || uint(byteStride) && byteStride >= 4 && byteStride <= 252 && byteStride % 4 === 0)
    check(target === undefined || target === 34962 || target === 34963 && byteStride === undefined)
    return { start: start + byteOffset, length, byteStride, target }
  })
  const accessors = rows(json.accessors).map(a => {
    const { bufferView, type, componentType, count, byteOffset = 0, normalized = false } = a
    check(a.sparse === undefined && bufferView !== undefined, 'map3dUnsupported')
    const view = ref(views, bufferView)
    check(uint(count) && count > 0 && uint(byteOffset) && uint(componentType) && Object.hasOwn(components, componentType))
    check(typeof type === 'string' && Object.hasOwn(types, type))
    check(typeof normalized === 'boolean' && (!normalized || componentType < 5125))
    const ArrayType = components[componentType as keyof typeof components]
    const size = ArrayType.BYTES_PER_ELEMENT
    const n = types[type as keyof typeof types]
    const min = a.min === undefined ? undefined : tuple(a.min, n)
    const max = a.max === undefined ? undefined : tuple(a.max, n)
    check(!min || !max || min.every((v, i) => v <= max[i]))
    const offset = view.start + byteOffset
    check(byteOffset % size === 0 && offset % size === 0)
    // Matrix columns start at four-byte boundaries, including packed byte/short data.
    const columns = type.startsWith('MAT') ? Math.sqrt(n) : 1
    const width = n / columns * size
    const column = columns === 1 ? width : Math.ceil(width / 4) * 4
    const element = column * (columns - 1) + width
    const strideBytes = view.byteStride ?? column * columns
    check(strideBytes >= element && strideBytes % size === 0)
    check(count - 1 <= (view.length - byteOffset - element) / strideBytes)
    const stride = strideBytes / size
    const data = new ArrayType(buffer, offset, (count - 1) * stride + element / size)
    return { data, count, type, componentType, normalized, stride, byteOffset, view }
  })
  return { json, accessors }
}
