/** Paint active utility and ability badges at the recorded sample time. */
import type { Board } from './board.js'
import { skillHint } from './descriptions.js'
import { apply, clamp } from './geometry.js'
import type { Matrix } from './geometry.js'
import { t } from './i18n.js'
import type { Point, ReplayEvent } from './model.js'
import { disc, project, ring, text } from './paint.js'
import { positionAt } from './playback.js'
import type { Frame } from './playback.js'
import { polyline } from './terrain.js'

function skillIcon(board: Board, event: ReplayEvent, frame: Frame, point: Point, size: number, tint: string, badge = false) {
  if (!board.layers.ability) return false
  const caster = frame.players.find(p => p.id === event.p)
  const skill = board.art.skill(event, caster?.agent)
  if (!skill?.image) return false
  const { ctx } = board
  const [x, y] = point
  const center = badge ? ([[x + 35, y - 14], [x - 35, y - 14], [x + 36, y + 5],
    [x - 36, y + 5], [x, y - 36]] as Point[]).find(q => board.labels.reserve(q, size + 6, size + 6)) : point
  if (!center) return false
  if ((event.kind === 'cells' || event.kind === 'patch') && !board.labels.reserve(center, size + 6, size + 6)) return false
  const [u, v] = center
  board.labels.block(u, v, size + 6)
  ctx.save()
  ctx.setLineDash([])
  disc(ctx, center, size / 2 + 3, '#111a25ee', tint, 1.25)
  ctx.drawImage(skill.image, u - size / 2, v - size / 2, size, size)
  ctx.restore()
  board.hotspots.push({ q: center, title: skillHint(skill) })
  return true
}

export function effect(board: Board, e: ReplayEvent, frame: Frame, m: Matrix) {
  const { ctx, layers, camera } = board
  const position = positionAt(e, frame.t)
  const q = position && project(m, position)
  if (e.kind === 'ultimate' || e.kind === 'blind' || e.kind === 'ability') {
    if (e.kind === 'blind' && (!layers.players || !layers.blind)) return
    const player = frame.players.find(p => p.id === (e.kind === 'blind' ? e.target ?? e.p : e.p))
    const location = q ?? (player?.pose && apply(m, player.pose.x, player.pose.y))
    const isUlt = e.kind === 'ultimate' || e.slot === 9
    if (e.kind === 'ability' && isUlt && player?.ultimateActive) return
    if (location) skillIcon(board, e, frame, location, 17, isUlt ? '#ffdf8b' : '#e5eeff', true)
    return
  }
  const duration = e.end === undefined ? undefined : e.end - e.t
  const remaining = e.end === undefined ? undefined : e.end - frame.t
  ctx.save()
  // Seeking directly to an activation should reveal the new effect even
  // before playback resumes. Continue the fade from this first visible step.
  const elapsed = frame.t - e.t
  ctx.globalAlpha = clamp(Math.min(0.3 + elapsed / 500, (remaining ?? (750 - elapsed)) / 360), 0, 1)
  if (q && !e.radius && (e.kind === 'smoke' || e.kind === 'ground' || e.kind === 'trap') && layers[e.kind]) {
    // Only a position is known. Keep this locator the same size at every zoom.
    const tint = e.kind === 'smoke' ? '#bdc6ff' : e.kind === 'trap' ? '#ff98d7' : '#ff9855'
    ctx.setLineDash([4, 3])
    ring(ctx, q, 14, 1, tint, 1.6)
    skillIcon(board, e, frame, q, 15, tint)
    board.labels.block(...q, 28)
  } else if (e.kind === 'smoke' && layers.smoke && q && e.radius) {
    const radius = Math.max(6, e.radius * camera.scale)
    const g = ctx.createRadialGradient(...q, 0, ...q, radius)
    g.addColorStop(0, '#90a7e82e'); g.addColorStop(0.86, '#94a6ef40'); g.addColorStop(1, '#818dd992')
    disc(ctx, q, radius, g, '#9dadf3b0')
    ctx.save(); ctx.clip()
    ctx.beginPath()
    // Keep work proportional to visible pixels even for very large radii.
    const left = Math.max(0, q[0] - radius), right = Math.min(camera.width, q[0] + radius)
    const y0 = Math.max(0, q[1] - radius), y1 = Math.min(camera.height, q[1] + radius)
    const dx = (y1 - y0) / 2
    if (dx > 0 && left < right) for (let x = left - dx; x < right; x += 6) {
      ctx.moveTo(x, y0); ctx.lineTo(x + dx, y1)
    }
    ctx.strokeStyle = '#c8d0ff29'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore()
    if (duration && remaining) ring(ctx, q, radius, remaining / duration, '#d4d9ff', 2)
    const icon = skillIcon(board, e, frame, q, clamp(radius * 0.95, 14, 22), '#bdc6ff')
    const labelY = q[1] + (icon ? Math.min(radius + 5, 24) : 0)
    if (remaining && radius > 14 && (!icon || board.labels.reserve([q[0], labelY], 28, 12))) {
      text(ctx, t('seconds', Math.ceil(remaining / 1000)), q[0], labelY, 10.5, '#f1f2ff')
    }
    board.labels.block(q[0], q[1], radius * 2)
  } else if (q && e.radius && ((e.kind === 'ground' && layers.ground) || (e.kind === 'trap' && layers.trap))) {
    const trap = e.kind === 'trap'
    const radius = Math.max(5, e.radius * camera.scale)
    const tint = trap ? '#ff98d7' : '#ff9855'
    disc(ctx, q, radius, tint + '45', tint, 1.5)
    if (duration && remaining) ring(ctx, q, radius + 3, remaining / duration, tint, 1.4)
    skillIcon(board, e, frame, q, clamp(radius * 1.25, 13, 20), tint)
    board.labels.block(q[0], q[1], radius * 2)
  } else if (e.kind === 'wall' && layers.wall) {
    const points = e.points?.filter((_, i) => !e.times || e.times[i] <= frame.t).map(v => apply(m, ...v))
    if (points?.length) {
      ctx.beginPath(); polyline(ctx, points)
      ctx.strokeStyle = '#72edd2a6'; ctx.lineWidth = 7; ctx.stroke()
      ctx.strokeStyle = '#e0fff5'; ctx.lineWidth = 1.5; ctx.stroke()
    } else if (q) disc(ctx, q, 5, '#80f0d9', '#fff')
    const center = points?.[Math.floor(points.length / 2)] ?? q
    if (center) skillIcon(board, e, frame, center, 16, '#72edd2')
  } else if (e.kind === 'patch' && e.points && layers.cells) {
    ctx.beginPath(); polyline(ctx, e.points.map(v => apply(m, ...v)), true)
    ctx.fillStyle = e.active ? '#ff8e3675' : '#ff8e3622'; ctx.fill()
    ctx.lineWidth = 0.75; ctx.strokeStyle = '#ffb25c99'; ctx.stroke()
  } else if (e.kind === 'cells' && layers.cells) {
    for (const point of e.points ?? []) disc(ctx, apply(m, ...point), camera.scale * 92, '#76cfdf69', '#acf6ff9f')
  }
  if (e.points?.length && (e.kind === 'patch' || e.kind === 'cells') && layers.cells) {
    const center: Point = [0, 0]
    for (const p of e.points) { center[0] += p[0] / e.points.length; center[1] += p[1] / e.points.length }
    skillIcon(board, e, frame, apply(m, ...center), 15, '#ffb25c')
  }
  ctx.restore()
}
