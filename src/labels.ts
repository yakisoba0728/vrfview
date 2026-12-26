/** Screen-space occupancy for labels. The underlying world points never move. */
import type { Point } from './model.js'

export type Rect = { x: number, y: number, w: number, h: number }

export class Labels {
  private used: Rect[] = []
  constructor(private width: number, private height: number) {}

  block(x: number, y: number, w: number, h = w) {
    this.used.push({ x, y, w, h })
  }

  /** Sites often have a player or the Spike on top of them. Keep a nearby
   * alternative label connected to the exact projected point by a leader. */
  site([x, y]: Point, w: number, h: number): Point | undefined {
    const direction = x < this.width / 2 ? -1 : 1
    for (const r of [24, 36, 48, 60, 72]) {
      for (const [dx, dy] of [[0, -1], [direction, 0], [0, 1], [-direction, 0],
        [direction, -0.75], [direction, 0.75], [-direction, -0.75], [-direction, 0.75]]) {
        const q: Point = [x + r * dx, y + r * dy]
        if (this.reserve(q, w, h)) return q
      }
    }
    return undefined
  }

  reserve([x, y]: Point, w: number, h: number) {
    if (x - w / 2 < 3 || x + w / 2 > this.width - 3 || y - h / 2 < 3 || y + h / 2 > this.height - 3) return false
    if (this.used.some(b => Math.abs(x - b.x) * 2 < w + b.w + 4 && Math.abs(y - b.y) * 2 < h + b.h + 4)) return false
    this.block(x, y, w, h)
    return true
  }
}
