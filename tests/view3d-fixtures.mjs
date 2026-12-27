/** In-memory fixtures only. Nothing from a client or external asset service. */
export function binaryGlb(json, bin, extra = []) {
  const encoded = typeof json === 'string' ? Buffer.from(json) : Buffer.from(JSON.stringify(json))
  const chunks = [[0x4e4f534a, encoded, 32], ...(bin ? [[0x004e4942, bin, 0]] : []), ...extra]
  const parts = chunks.map(([type, data, pad]) => {
    const length = Math.ceil(data.length / 4) * 4
    const chunk = Buffer.alloc(8 + length, pad)
    chunk.writeUInt32LE(length)
    chunk.writeUInt32LE(type, 4)
    chunk.set(data, 8)
    return chunk
  })
  const bytes = Buffer.concat([Buffer.alloc(12), ...parts])
  bytes.writeUInt32LE(0x46546c67)
  bytes.writeUInt32LE(2, 4)
  bytes.writeUInt32LE(bytes.length, 8)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

export class Fixture {
  json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [] }], buffers: [{ byteLength: 0 }], accessors: [], bufferViews: [] }
  bin = Buffer.alloc(0)

  view(data, stride) {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    const offset = Math.ceil(this.bin.length / 4) * 4
    this.bin = Buffer.concat([this.bin, Buffer.alloc(offset - this.bin.length), bytes])
    this.json.buffers[0].byteLength = this.bin.length
    return this.json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, byteStride: stride }) - 1
  }

  attr(data, type, normalized) {
    const componentType = data instanceof Float32Array ? 5126 : data.BYTES_PER_ELEMENT === 4 ? 5125 :
      data.BYTES_PER_ELEMENT === 2 ? 5123 : 5121
    const count = data.length / (type === 'SCALAR' ? 1 : Number(type.at(-1)))
    return this.json.accessors.push({ bufferView: this.view(data), type, componentType, count, normalized }) - 1
  }

  add(vertices, index, normals, color) {
    const attributes = { POSITION: this.attr(new Float32Array(vertices), 'VEC3') }
    if (normals) attributes.NORMAL = this.attr(new Float32Array(normals), 'VEC3')
    if (color) attributes.COLOR_0 = this.attr(color, color.length === vertices.length ? 'VEC3' : 'VEC4',
      !(color instanceof Float32Array))
    const part = { attributes }
    if (index) part.indices = this.attr(index, 'SCALAR')
    this.json.meshes[0].primitives.push(part)
    return part
  }

  encode() { return binaryGlb(this.json, this.bin) }
}

export function triangle() {
  const f = new Fixture()
  f.add([0, 0, 0, 1, 0, 0, 0, 1, 0])
  return f
}
