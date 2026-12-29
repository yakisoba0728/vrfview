import type { Point } from './model.js'

export type Rect = { x: number, y: number, w: number, h: number }

export class Labels {
  private used: Rect[] = []
  constructor(private width: number, private height: number) {}

  block(x: number, y: number, w: number, h = w) {
    this.used.push({ x, y, w, h })
  }

  site([x, y]: Point, w: number, h: number, reach = 72): Point | undefined {
    const direction = x < this.width / 2 ? -1 : 1
    for (let r = 24; r <= reach; r += 12) {
      for (const [dx, dy] of [[0, -1], [direction, 0], [0, 1], [-direction, 0],
        [direction, -0.75], [direction, 0.75], [-direction, -0.75], [-direction, 0.75]]) {
        const q: Point = [x + r * dx, y + r * dy]
        if (this.reserve(q, w, h)) return q
      }
    }
    return undefined
  }

  /** Prefer a short leader. A crowded or tiny map may still have free
   * space between the eight normal search directions. Bound the last scan. */
  priority(point: Point, w: number, h: number) {
    if (this.reserve(point, w, h)) return point
    const near = this.site(point, w, h, 144)
    if (near) return near
    const [x, y] = point
    const cols = Math.min(24, Math.ceil(this.width / (w / 2)))
    const rows = Math.min(24, Math.ceil(this.height / (h / 2)))
    let best: Point | undefined, nearest = Infinity
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
      const u = w / 2 + 3 + c * (this.width - w - 6) / cols
      const v = h / 2 + 3 + r * (this.height - h - 6) / rows
      const d = (u - x) ** 2 + (v - y) ** 2
      if (d < nearest && this.fits(u, v, w, h)) { best = [u, v]; nearest = d }
    }
    if (best && this.reserve(best, w, h)) return best
    return undefined
  }

  private fits(x: number, y: number, w: number, h: number) {
    if (x - w / 2 < 3 || x + w / 2 > this.width - 3 || y - h / 2 < 3 || y + h / 2 > this.height - 3) return false
    return !this.used.some(b => Math.abs(x - b.x) * 2 < w + b.w + 4 && Math.abs(y - b.y) * 2 < h + b.h + 4)
  }

  reserve([x, y]: Point, w: number, h: number) {
    if (!this.fits(x, y, w, h)) return false
    this.block(x, y, w, h)
    return true
  }
}
