/** A bounded world-space raster. Each bin contributes a 2-D Gaussian kernel.
 * Color is relative to the selected population, with transparent empty space. */
import { clamp } from './geometry.js'
import type { Bounds } from './geometry.js'
import type { Bin } from './playback.js'

const ramp = [
  [50, 97, 231], [30, 190, 224], [67, 230, 163], [253, 214, 77], [255, 132, 44], [255, 54, 76],
]

export function heatRaster(bins: Bin[], bounds: Bounds, sigma: number) {
  const dx = bounds.maxX - bounds.minX, dy = bounds.maxY - bounds.minY
  const size = Math.max(30, Math.max(dx, dy) / 480)
  const width = Math.ceil(dx / size), height = Math.ceil(dy / size)
  const field = new Float32Array(width * height)
  const pixels = new Uint8ClampedArray(field.length * 4)
  const r = sigma * 2.75 / size, scale = size * size / (2 * sigma * sigma)
  let max = 0
  for (const { point, count } of bins) {
    const cx = (point[0] - bounds.minX) / size - 0.5
    const cy = (point[1] - bounds.minY) / size - 0.5
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(width, Math.ceil(cx + r))
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(height, Math.ceil(cy + r))
    for (let y = y0; y < y1; y++) {
      const vertical = count * Math.exp(-scale * (y - cy) ** 2)
      for (let x = x0; x < x1; x++) {
        const k = x + y * width
        field[k] += vertical * Math.exp(-scale * (x - cx) ** 2)
        max = Math.max(max, field[k])
      }
    }
  }
  for (let k = 0; k < field.length; k++) {
    if (!field[k]) continue
    const v = Math.sqrt(field[k] / max)
    const t = v * (ramp.length - 1)
    const i = Math.min(ramp.length - 2, Math.floor(t))
    const f = t - i
    for (let c = 0; c < 3; c++) pixels[4 * k + c] = ramp[i][c] * (1 - f) + ramp[i + 1][c] * f
    pixels[4 * k + 3] = 220 * clamp(v * 2.4, 0, 1)
  }
  return { pixels, width, height, size }
}
