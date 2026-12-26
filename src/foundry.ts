/** Floor paint for the invented Foundry scenario, in its local metre grid.
 * The actual silhouette still comes from the same occupancy pass as every replay. */
const steps = [
  [38, 20, 0], [22, 48, 90], [46, 70, 0], [59, 29, 135], [61, 77, 90],
  [84, 18, 90], [102, 23, 90], [118, 29, 135], [110, 68, 90], [137, 71, 90],
]
const bays = [
  [20, 19, 8, 4, 0], [54, 13, 7, 4, -45], [115, 12, 7, 4, 0], [137, 21, 6, 4, 24],
  [15, 39, 3, 4, 0], [54, 44, 4, 5, 0], [88, 41, 4, 4, 0], [125, 58, 5, 3, 0],
  [12, 65, 6, 4, 90], [31, 86, 6, 4, 0], [58, 69, 5, 4, 45], [77, 70, 4, 3, 0],
  [100, 86, 8, 4, 0], [126, 84, 6, 5, 0], [148, 61, 6, 4, 90],
]

export function foundryFloor(ctx: CanvasRenderingContext2D, scale: number) {
  ctx.save()
  ctx.transform(0, 100, -100, 0, 5000, -8000)
  ctx.lineJoin = 'miter'
  ctx.lineWidth = Math.max(0.09, 0.009 / scale)
  for (const [x, y, w, h, angle] of bays) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle * Math.PI / 180)
    ctx.translate(-w / 2, -h / 2)
    ctx.fillStyle = '#0f202a6e'; ctx.fillRect(-0.4, -0.4, w + 0.8, h + 0.8)
    ctx.strokeStyle = '#91acba69'; ctx.strokeRect(0, 0, w, h)
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(w, h); ctx.moveTo(w, 0); ctx.lineTo(0, h)
    ctx.strokeStyle = '#a8c1cc39'; ctx.stroke()
    ctx.fillStyle = '#9db9c690'
    for (const left of [0, w - 1.2]) for (const top of [0, h - 0.24]) ctx.fillRect(left, top, 1.2, 0.24)
    ctx.restore()
  }
  for (const [x, y, angle] of steps) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle * Math.PI / 180)
    ctx.fillStyle = '#121f2e59'
    ctx.fillRect(-2.7, -3.2, 5.4, 6.4)
    ctx.strokeStyle = '#b6cdd04f'
    ctx.beginPath()
    for (let i = -3; i <= 3; i++) {
      ctx.moveTo(i * 0.8, -3.2)
      ctx.lineTo(i * 0.8, 3.2)
    }
    ctx.stroke()
    ctx.restore()
  }
  for (const [y, direction] of [[11.5, 1], [88.5, -1]]) {
    ctx.save()
    ctx.translate(80, y)
    ctx.scale(1, direction)
    ctx.strokeStyle = direction > 0 ? '#87e8e99e' : '#ff9f8d99'
    ctx.beginPath()
    for (const sign of [1, -1]) {
      ctx.moveTo(sign * 14, -1.7)
      ctx.lineTo(sign * 14, 0.8)
      ctx.lineTo(sign * 12, 2.8)
      ctx.lineTo(sign * 4, 2.8)
    }
    ctx.stroke()
    ctx.fillStyle = direction > 0 ? '#87e8e94a' : '#ff9f8d4a'
    ctx.transform(1, 0, -0.5, 1, 0, 0)
    for (let i = -2; i <= 2; i++) ctx.fillRect(1.15 * i + 1, 2.25, 0.6, 1.2)
    ctx.restore()
  }
  ctx.restore()
}
