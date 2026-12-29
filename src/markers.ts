import type { Board } from './board.js'
import { apply, distance } from './geometry.js'
import type { Matrix } from './geometry.js'
import { t } from './i18n.js'
import { side } from './model.js'
import type { Point, ReplayEvent } from './model.js'
import { color, cone, heading, disc, palette, project, ring, text } from './paint.js'
import type { Frame } from './playback.js'
import { defuseFraction } from './spike.js'

export function combat(board: Board, e: ReplayEvent, frame: Frame, m: Matrix) {
  const { ctx, layers } = board
  const elapsed = frame.t - e.t
  const player = (id?: number) => {
    const pose = id && board.replay.pose(id, e.t, true)
    return pose ? apply(m, pose.x, pose.y) : undefined
  }
  ctx.save()
  if (e.kind === 'shot' && layers.shots && e.vector && e.at) {
    const from = project(m, e.at)
    const directions = [e.vector, ...e.extraVectors ?? []]
    ctx.globalAlpha = (1 - elapsed / 160) / Math.sqrt(directions.length)
    ctx.lineWidth = directions.length > 1 ? 1.3 : 2
    for (const [dx, dy] of directions) {
      const x = from[0] + (m[0] * dx + m[2] * dy) * 1600
      const y = from[1] + (m[1] * dx + m[3] * dy) * 1600
      const stroke = ctx.createLinearGradient(...from, x, y)
      stroke.addColorStop(0, '#fff'); stroke.addColorStop(0.7, '#ffda8a'); stroke.addColorStop(1, '#ffca6100')
      ctx.beginPath(); ctx.moveTo(...from); ctx.lineTo(x, y)
      ctx.strokeStyle = stroke; ctx.stroke()
    }
  } else if (e.kind === 'damage' && (layers.damage || board.preset === 'watch' && board.follow !== undefined &&
    (board.follow === e.p || board.follow === e.target))) {
    const hit = e.at ? project(m, e.at) : player(e.target)
    if (hit) {
      const loss = e.taken ?? e.amount
      const value = loss === undefined ? '?' : loss === 0 ? '0' : '−' + (loss < 1 ? Number(loss.toFixed(2)) : Math.round(loss))
      const at: Point = [hit[0] + 22, hit[1] - 25 - (board.reduceMotion ? 0 : elapsed * 0.06)]
      const q = board.labels.reserve(at, 42, 18) ? at : board.labels.site(at, 42, 18)
      ctx.globalAlpha = 1 - elapsed / 540
      if (q) text(ctx, value, ...q, 13, '#ffc379')
    }
  } else if (e.kind === 'kill' && layers.kills) kill(board, e, frame, m)
  ctx.restore()
}

/** The line connects the two observed player positions. */
function kill(board: Board, event: ReplayEvent, frame: Frame, matrix: Matrix) {
  const { ctx, replay, info, layers, art, labels } = board
  const guide = board.fightGuide?.event === event ? board.fightGuide.fight : undefined
  const selected = board.spotlight === event || !!guide
  const pair = guide ? undefined : replay.engagement(event)
  const tint = color(side(info.players.get(event.p ?? 0)?.team, frame.round))
  const origin = guide?.from, end = guide?.to ?? guide?.eventLocation
  const start = origin ? apply(matrix, origin.x, origin.y) : pair?.from && project(matrix, pair.from)
  const hit = end ? apply(matrix, end.x, end.y) : pair?.to && project(matrix, pair.to)
  const meters = guide?.meters ?? pair?.meters
  if (start && origin?.yaw !== undefined && layers.players) {
    cone(ctx, start, heading(matrix, origin.yaw), Math.max(44, Math.min(135, 1200 * board.camera.scale)), tint)
  }
  if (!hit) return
  ctx.globalAlpha = selected ? 1 : Math.sqrt(1 - (frame.t - event.t) / 1900)
  if (start && distance(start, hit) > 1) {
    ctx.beginPath()
    ctx.moveTo(...start)
    ctx.lineTo(...hit)
    if (selected) {
      ctx.lineWidth = 5
      ctx.strokeStyle = '#080f1be0'
      ctx.stroke()
    }
    if (!selected || guide) ctx.setLineDash([5, 5])
    ctx.strokeStyle = tint
    ctx.lineWidth = selected ? 2.5 : 1.6
    ctx.stroke()
    ctx.setLineDash([])
    if (selected && distance(start, hit) > 48) {
      const angle = Math.atan2(hit[1] - start[1], hit[0] - start[0])
      ctx.save()
      ctx.translate(...hit)
      ctx.rotate(angle)
      ctx.beginPath()
      ctx.moveTo(-27, -5); ctx.lineTo(-19, 0); ctx.lineTo(-27, 5)
      ctx.stroke()
      ctx.restore()
    }
  }
  if (!layers.players || !layers.dead || !frame.players.some(p => p.death === event)) {
    disc(ctx, hit, 11, '#141820', tint, 1.7)
    text(ctx, '×', ...hit, 17, '#ffede5')
    labels.block(...hit, 24)
  } else if (selected) ring(ctx, hit, 17, 1, tint, 2)

  const skill = info.skill(event)
  const icon = skill ? layers.ability && skill.image : selected && event.weapon && art.weapons.get(event.weapon)
  const caption = selected && meters !== undefined ? meters.toFixed(1) + ' m' : ''
  if (!icon && !caption) return
  const width = icon ? skill ? 17 : 35 : 0, labelWidth = width + (caption ? 50 : 0) + 10
  const anchor: Point = selected && start ? [(start[0] + hit[0]) / 2, (start[1] + hit[1]) / 2] : hit
  const at: Point = [anchor[0], anchor[1] - (selected && start ? 19 : 36)]
  const q = labels.reserve(at, labelWidth, 25) ? at : labels.site(at, labelWidth, 25, selected ? 144 : 72)
  if (!q) return
  const [x, y] = q, left = x - labelWidth / 2
  if (selected && distance(anchor, q) > 45) {
    ctx.beginPath()
    ctx.moveTo(...anchor)
    ctx.lineTo(x, y)
    ctx.strokeStyle = '#d4e4faad'
    ctx.lineWidth = 1
    ctx.setLineDash([2, 3])
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.beginPath()
  ctx.roundRect(left, y - 12.5, labelWidth, 25, 8)
  ctx.fillStyle = '#0c1723f2'
  ctx.fill()
  ctx.strokeStyle = tint
  ctx.lineWidth = 1.15
  ctx.stroke()
  if (icon) ctx.drawImage(icon, left + 5, y - 8.5, width, 17)
  if (caption) text(ctx, caption, x + width / 2, y, 11)
  board.hotspots.push({ q, title: info.detail(event) })
}

export function drawSpike(board: Board, frame: Frame, m: Matrix) {
  const { ctx } = board
  const s = frame.spike
  if (!s || !s.at || s.status === 'carried' && !s.carrierProxy) return
  const at = project(m, s.at)
  if (at[0] < 0 || at[1] < 0 || at[0] > board.camera.width || at[1] > board.camera.height) return
  const p = board.labels.reserve(at, 44, 44) ? at : board.labels.site(at, 44, 44) ?? at
  const active = frame.phase === 'POST-PLANT' && (s.status === 'planted' || s.status === 'defusing')
  const tint = s.status === 'defused' ? palette.defend : '#ffd36b'
  ctx.save()
  if (p !== at) {
    ctx.beginPath()
    ctx.moveTo(...at)
    ctx.lineTo(...p)
    ctx.lineWidth = 1.4
    ctx.strokeStyle = tint
    ctx.stroke()
    disc(ctx, at, 2.5, tint)
  }
  if (active) {
    if (!board.reduceMotion) {
      const pulse = (frame.t % 1200) / 1200
      ctx.globalAlpha = 1 - pulse
      ring(ctx, p, 20 + pulse * 13, 1, tint, 1.8)
      ctx.globalAlpha = 1
    }
    disc(ctx, p, 16, '#1e1d18', '#302e2a', 4)
    if (s.duration && s.seconds !== undefined) ring(ctx, p, 16, frame.clock / 1000 / s.duration, tint, 2.8)
    const progress = defuseFraction(s)
    if (progress) ring(ctx, p, 21, progress, palette.defend, 3)
    else if (progress === undefined && s.status === 'defusing') {
      ctx.setLineDash([3, 4])
      ring(ctx, p, 20, 1, palette.defend, 1.5)
    }
  } else disc(ctx, p, 13, '#161a20', tint)
  const wingman = s.carrierProxy || s.status === 'planting' && s.planterProxy ? board.art.abilities.get('AggroBot')?.get('Ability1') : undefined
  const emblem = wingman?.image ?? board.art.spike
  if (emblem) ctx.drawImage(emblem, p[0] - 10, p[1] - 10, 20, 20)
  else text(ctx, s.site ?? 'S', ...p, 13, tint)
  board.labels.block(...p, 44)
  const proxy = s.carrierProxy || s.defuserProxy || s.planterProxy
  const title = [t(s.status), proxy && t('wingman'), s.section === 1 && t('halfDefused')].filter(Boolean).join(' · ')
  board.hotspots.push({ q: p, title })
  ctx.restore()
}
