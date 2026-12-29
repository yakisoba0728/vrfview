import type { Matrix } from './geometry.js'
import { STRIDE } from './model.js'
import type { Samples } from './model.js'
import { continuous, sampleAfter } from './motion.js'

/** Cache only completed 64-edge sections. The unfinished tail is always drawn from raw samples. */
const section = STRIDE * 64
export const fullTrail = 99999

/** Keep every turn that reverses direction or leaves a quarter-device-pixel corridor.
 * Splitting at the middle bounds recursion to six levels, even on a noisy track. */
function simplify(a: Samples, lo: number, hi: number, tolerance: number, out: number[]) {
  if (hi <= lo) return
  const x = a[lo + 1], y = a[lo + 2], dx = a[hi + 1] - x, dy = a[hi + 2] - y
  const length2 = dx * dx + dy * dy
  let prior = 0
  for (let k = lo + STRIDE; k < hi; k += STRIDE) {
    const u = a[k + 1] - x, v = a[k + 2] - y
    const along = u * dx + v * dy, cross = u * dy - v * dx
    if (along < prior || along > length2 || cross * cross > tolerance * length2 ||
        length2 === 0 && (u !== 0 || v !== 0)) {
      const mid = lo + Math.floor((hi - lo) / (STRIDE * 2)) * STRIDE
      simplify(a, lo, mid, tolerance, out)
      simplify(a, mid, hi, tolerance, out)
      return
    }
    prior = along
  }
  out.push(hi)
}

export class Trail {
  private first = -1
  private through = -1
  private scale = 0
  // A negative sample offset starts a detached piece. The first point is drawn separately.
  private offsets: number[] = []

  constructor(private a: Samples) {}

  draw(ctx: Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo'>, matrix: Matrix,
       start: number, end: number, ratio: number, full: boolean) {
    const a = this.a, first = sampleAfter(a, Math.ceil(start) - 1), stop = sampleAfter(a, end)
    if (first >= stop) return
    const [xx, yx, xy, yy, tx, ty] = matrix
    const scale = Math.hypot(xx, yx) * ratio
    if (!full || this.first !== first || this.scale !== scale || stop <= this.through) {
      this.offsets.length = 0
      this.first = this.through = first
      this.scale = scale
    }
    if (full) {
      const tolerance = (.25 / scale) ** 2
      while (this.through + section < stop) {
        let lo = this.through
        this.through += section
        for (let i = lo + STRIDE; i <= this.through; i += STRIDE) {
          if (!continuous(a, i - STRIDE, i)) {
            simplify(a, lo, i - STRIDE, tolerance, this.offsets)
            this.offsets.push(-i)
            lo = i
          }
        }
        simplify(a, lo, this.through, tolerance, this.offsets)
      }
    }
    const point = (i: number, move: boolean) => {
      const x = xx * a[i + 1] + xy * a[i + 2] + tx, y = yx * a[i + 1] + yy * a[i + 2] + ty
      if (move) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    point(first, true)
    for (const offset of this.offsets) point(Math.abs(offset), offset < 0)
    for (let i = this.through + STRIDE; i < stop; i += STRIDE) point(i, !continuous(a, i - STRIDE, i))
  }
}
