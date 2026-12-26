/** Official locations use the same projection as the viewed map and all tokens. */
import type { Board } from './board.js'
import { calloutName, isSite } from './catalog.js'
import { apply, clamp, distance } from './geometry.js'
import type { Matrix } from './geometry.js'
import type { Point } from './model.js'

export function callouts(board: Board, m: Matrix) {
  const { ctx, camera } = board
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  // Give sites first choice, then fit other labels without covering players or effects.
  const calls = board.art.callouts.slice().sort((a, b) => Number(isSite(b)) - Number(isSite(a)))
  const size = clamp(Math.min(camera.height, camera.width) / 58, 10, 13)
  const density = clamp(camera.zoom ** 1.5, 0.5, 4)
  const budget = Math.max(3, Math.round(camera.width * camera.height / 88000 * density))
  const drawn: Point[] = []
  for (const c of calls) {
    const point = apply(m, c.location.x, c.location.y), [x, y] = point
    if (x < 0 || x > camera.width || y < 0 || y > camera.height) continue
    const title = calloutName(c), main = isSite(c)
    if (!main && (drawn.length >= budget || drawn.some(q => distance(q, point) < 94 / Math.sqrt(density)))) continue
    ctx.font = (main ? '700 ' : '500 ') + (size + Number(main)) + 'px system-ui, "Noto Sans CJK KR", sans-serif'
    const w = Math.ceil(ctx.measureText(title).width) + 12, h = size + 8
    board.hotspots.push({ q: point, title })
    const label = board.labels.reserve(point, w, h) ? point : main && board.labels.site(point, w, h)
    if (!label) continue
    if (!main) drawn.push(label)
    const [u, v] = label
    if (label !== point) {
      board.hotspots.push({ q: label, title })
      const leader = ctx.createLinearGradient(x, y, u, v)
      leader.addColorStop(0, '#ffe7a800')
      leader.addColorStop(0.8, '#ffe7a8bd')
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(u, v)
      ctx.lineWidth = 1
      ctx.strokeStyle = leader
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.roundRect(u - w / 2, v - h / 2, w, h, 6)
    ctx.fillStyle = main ? '#171913da' : '#0a141dbd'
    ctx.fill()
    ctx.fillStyle = main ? '#ffe7a8' : '#e1eaf1'
    ctx.fillText(title, u, v + 0.4)
  }
  ctx.restore()
}
