/** Structural subset of the core's flattened GlbScene. Each vertex is XYZ, normal XYZ, RGBA. */
type Scene = { batches: readonly { vertices: Float32Array, indices?: Uint32Array }[] }

export type FloorSampler = (xCm: number, yCm: number, hintZCm: number) => number | undefined

const stride = 10
const cell = (m: number) => Math.floor(m / 4)
const key = (x: number, z: number) => x * 8192 + z
const maxCoord = 10000 // metres, at most 5001 cells across either axis
const coefficients = 9

/**
 * Index a standard UE-to-glTF level once. Use only for XY paths or visual ground rings.
 * A height hint disambiguates stacked floors. This is a visual surface, not a collision test.
 * If the scene exceeds the index budget, return no sampler and let the renderer use its hint.
 */
export function createFloorSampler(scene: Scene, maxGapCm = 180): FloorSampler | undefined {
  if (!Number.isFinite(maxGapCm) || maxGapCm < 0 || scene.batches.length > 8192) return
  let count = 0
  for (const { vertices, indices } of scene.batches) {
    const size = indices?.length ?? vertices.length / stride
    if (vertices.length % stride || size % 3) return
    count += size / 3
  }
  if (!count || count > 300000) return
  const triangles = new Float64Array(count * coefficients)
  const grid = new Map<number, number[]>(), broad: number[] = []
  let used = 0, references = 0

  for (const { vertices: p, indices } of scene.batches) {
    const n = indices?.length ?? p.length / stride
    for (let i = 0; i < n; i += 3) {
      const a = (indices ? indices[i] : i) * stride
      const b = (indices ? indices[i + 1] : i + 1) * stride
      const c = (indices ? indices[i + 2] : i + 2) * stride
      const ax = p[a], ay = p[a + 1], az = p[a + 2]
      const bx = p[b] - ax, by = p[b + 1] - ay, bz = p[b + 2] - az
      const cx = p[c] - ax, cy = p[c + 1] - ay, cz = p[c + 2] - az
      const size = Math.max(Math.abs(ax), Math.abs(ay), Math.abs(az),
        Math.abs(p[b]), Math.abs(p[b + 1]), Math.abs(p[b + 2]), Math.abs(p[c]), Math.abs(p[c + 1]), Math.abs(p[c + 2]))
      if (!Number.isFinite(size) || size > maxCoord) return
      const det = bx * cz - bz * cx, nx = by * cz - bz * cy, nz = bx * cy - by * cx
      // Ignore degenerate faces and slopes steeper than 45 degrees, regardless of winding.
      if (Math.abs(det) < 1e-8 || det * det < nx * nx + nz * nz) continue
      const offset = used
      triangles.set([ax, az, ay, cz / det, -cx / det, -bz / det, bx / det, by, cy], offset)
      used += coefficients
      const x0 = cell(Math.min(ax, p[b], p[c])), x1 = cell(Math.max(ax, p[b], p[c]))
      const z0 = cell(Math.min(az, p[b + 2], p[c + 2])), z1 = cell(Math.max(az, p[b + 2], p[c + 2]))
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 256) {
        if (broad.length === 256) return
        broad.push(offset)
        continue
      }
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const id = key(x, z)
        let bucket = grid.get(id)
        if (!bucket) {
          if (grid.size === 65536) return
          grid.set(id, bucket = [])
        }
        if (++references > 1000000 || bucket.length === 4096) return
        bucket.push(offset)
      }
    }
  }
  if (!used) return
  return (xCm, yCm, hintZCm) => {
    const x = xCm / 100, z = -yCm / 100
    if (!(Math.abs(x) <= maxCoord && Math.abs(z) <= maxCoord && Number.isFinite(hintZCm))) return
    let best: number | undefined, gap = maxGapCm
    function sample(offsets: number[]) {
      const p = triangles
      for (const i of offsets) {
        const dx = x - p[i], dz = z - p[i + 1]
        const u = p[i + 3] * dx + p[i + 4] * dz, v = p[i + 5] * dx + p[i + 6] * dz
        if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue
        const h = (p[i + 2] + p[i + 7] * u + p[i + 8] * v) * 100
        const delta = Math.abs(h - hintZCm)
        if (delta < gap || delta === gap && (best === undefined || h < best)) {
          best = h
          gap = delta
        }
      }
    }
    const bucket = grid.get(key(cell(x), cell(z)))
    if (bucket) sample(bucket)
    if (broad.length) sample(broad)
    return best
  }
}
