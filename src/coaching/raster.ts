import { binSize, maxSide } from './heat.js'
import type { HeatGrid, HeatScratch } from './heat.js'

const ramp = [
  [50, 97, 231], [30, 190, 224], [67, 230, 163], [253, 214, 77], [255, 132, 44], [255, 54, 76],
]

/** Resumable counterpart to heatRaster. Coverage cells are physical units and never blurred. */
export function* rasterize(grid: HeatGrid, scratch: HeatScratch) {
  const dx = binSize * grid.width, dy = binSize * grid.height
  const coverage = grid.mode === 'coverage'
  const size = coverage ? binSize : Math.max(30, Math.max(dx, dy) / maxSide)
  const width = Math.min(maxSide, Math.ceil(dx / size)), height = Math.min(maxSide, Math.ceil(dy / size))
  const field = scratch.field.subarray(0, width * height).fill(0)
  const pixels = new Uint8ClampedArray(field.buffer, 0, field.byteLength)
  const sigma = grid.mode === 'positions' ? 185 : 320
  const r = sigma * 2.75 / size, scale = size * size / (2 * sigma * sigma)
  // Coverage marking is complete. Borrow the same storage for a single horizontal Gaussian kernel.
  const weights = new Float64Array(scratch.touched.buffer, 0, maxSide)
  let max = 0, work = 0
  for (let k = 0; k < grid.counts.length; k++) {
    if (!(k % 512)) yield
    const count = grid.counts[k]
    if (!count) continue
    if (coverage) {
      field[k] = count
      max = Math.max(max, count)
      continue
    }
    const cx = (k % grid.width + 0.5) * binSize / size - 0.5
    const cy = (Math.floor(k / grid.width) + 0.5) * binSize / size - 0.5
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(width, Math.ceil(cx + r))
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(height, Math.ceil(cy + r))
    for (let x = x0; x < x1; x++) weights[x] = Math.exp(-scale * (x - cx) ** 2)
    for (let y = y0; y < y1; y++) {
      work += x1 - x0
      if (work >= 512) { yield; work = 0 }
      const vertical = count * Math.exp(-scale * (y - cy) ** 2)
      for (let x = x0; x < x1; x++) {
        const index = x + y * width
        field[index] += vertical * weights[x]
        max = Math.max(max, field[index])
      }
    }
  }
  for (let k = 0; k < field.length; k++) {
    if (!(k % 256)) yield
    if (!field[k]) continue
    const v = Math.sqrt(field[k] / max)
    const t = v * (ramp.length - 1)
    const i = Math.min(ramp.length - 2, Math.floor(t)), f = t - i
    for (let c = 0; c < 3; c++) pixels[4 * k + c] = ramp[i][c] * (1 - f) + ramp[i + 1][c] * f
    pixels[4 * k + 3] = 220 * Math.min(v * 2.4, 1)
  }
  grid.raster = { pixels, width, height, size }
}
