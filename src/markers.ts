import type { Board } from './board.js'
import { crosses, distance, visible } from './geometry.js'
import type { Matrix } from './geometry.js'
import { t } from './i18n.js'
import { side } from './model.js'
import type { Point, ReplayEvent } from './model.js'
import { color, cone, heading, disc, enqueue, palette, project, ring, sideCue, text, textWidth, xyz } from './paint.js'
import type { Passes } from './paint.js'
import type { Frame } from './playback.js'
import { defuseFraction } from './spike.js'

export function combat(board: Board, e: ReplayEvent, frame: Frame, m: Matrix, passes?: Passes) {
  const { ctx, layers } = board
  const elapsed = frame.t - e.t
  const player = (id?: number) => {
    const pose = id && board.replay.pose(id, e.t, true)
    return pose ? xyz(m, pose.x, pose.y, pose.z) : undefined
  }
  if (elapsed < 0) return
  if (e.kind === 'shot' && (layers.shots || board.camera.orbit && board.preset === 'watch') && e.vector && e.at) {
    ctx.save()
    const from = project(m, e.at)
    const directions = [e.vector, ...e.extraVectors ?? []]
    ctx.globalAlpha = (1 - elapsed / 160) / Math.sqrt(directions.length)
    ctx.lineWidth = directions.length > 1 ? 1.3 : 2
    for (const [dx, dy, dz] of directions) {
      const x = from[0] + (m[0] * dx + m[2] * dy) * 1600
      const y = from[1] + (m[1] * dx + m[3] * dy) * 1600 -
        (m.lift ? m.lift(dz * 1600) - m.lift(0) : 0)
      if (!crosses(board.camera, from, x, y, 2)) continue
      const stroke = ctx.createLinearGradient(...from, x, y)
      stroke.addColorStop(0, '#fff'); stroke.addColorStop(0.7, '#ffda8a'); stroke.addColorStop(1, '#ffca6100')
      ctx.beginPath(); ctx.moveTo(...from)
      if (board.camera.orbit) board.camera.orbit.arc(ctx, from, [x, y])
      else ctx.lineTo(x, y)
      ctx.strokeStyle = stroke; ctx.stroke()
    }
    ctx.restore()
  } else if (e.kind === 'damage' && (layers.damage || board.preset === 'watch' && board.follow !== undefined &&
    (board.follow === e.p || board.follow === e.target))) {
    const hit = e.at ? project(m, e.at) : player(e.target)
    if (hit && visible(board.camera, hit, 64)) {
      const loss = e.taken ?? e.amount
      const value = loss === undefined ? '?' : loss === 0 ? '0' : '−' + (loss < 1 ? Number(loss.toFixed(2)) : Math.round(loss))
      const at: Point = [hit[0] + 22, hit[1] - 25 - (board.reduceMotion ? 0 : elapsed * 0.06)]
      const w = textWidth(ctx, value, 13)
      const q = board.labels.reserve(at, w, 18) ? at : board.labels.site(at, w, 18)
      if (q) enqueue(passes?.captions, () => {
        ctx.save()
        ctx.globalAlpha = 1 - elapsed / 540
        text(ctx, value, ...q, 13, '#ffc379')
        ctx.restore()
      })
    }
  } else if (e.kind === 'kill' && layers.kills) kill(board, e, frame, m, passes)
}

/** The line connects the two observed player positions. */
function kill(board: Board, event: ReplayEvent, frame: Frame, matrix: Matrix, passes?: Passes) {
  const { ctx, replay, info, layers, art, labels } = board
  const guide = board.fightGuide?.event === event ? board.fightGuide.fight : undefined
  const selected = board.selectedEvent === event || board.spotlight === event || !!guide
  const pair = guide ? undefined : replay.engagement(event)
  const tint = color(side(info.players.get(event.p ?? 0)?.team, frame.round))
  const origin = guide?.from, end = guide?.to ?? guide?.eventLocation
  const start = origin ? xyz(matrix, origin.x, origin.y, origin.z) : pair?.from && project(matrix, pair.from)
  const hit = end ? xyz(matrix, end.x, end.y, end.z) : pair?.to && project(matrix, pair.to)
  const meters = guide?.meters ?? pair?.meters
  if (start && origin?.yaw !== undefined && layers.players) {
    const r = Math.max(44, Math.min(135, 1200 * board.camera.scale))
    const direction = heading(matrix, origin.yaw)
    if (visible(board.camera, start, r + 1)) enqueue(passes?.quiet, () => cone(ctx, start, direction, r, tint))
  }
  if (!hit) return
  const alpha = selected ? 1 : Math.sqrt(Math.max(0, 1 - (frame.t - event.t) / 1900))
  if (start && distance(start, hit) > 1 && crosses(board.camera, start, hit[0], hit[1], 4)) {
    enqueue(selected ? passes?.connection : undefined, () => {
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.moveTo(...start)
      if (board.camera.orbit) board.camera.orbit.arc(ctx, start, hit)
      else ctx.lineTo(...hit)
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
      ctx.restore()
    })
  }
  if (visible(board.camera, hit, 23)) {
    if (!layers.players || !layers.dead || !frame.players.some(p => p.death === event)) {
      const victim = side(info.players.get(event.target ?? 0)?.team, frame.round)
      labels.block(...hit, 26)
      enqueue(passes?.badges, () => {
        ctx.save()
        ctx.globalAlpha = alpha
        disc(ctx, hit, 11, '#141820', color(victim), 1.7)
        text(ctx, '×', ...hit, 17, '#ffede5')
        sideCue(ctx, victim, [hit[0] + 8, hit[1] - 8], 4)
        ctx.restore()
      })
    }
    if (selected) {
      labels.block(...hit, 45)
      enqueue(passes?.foreground, () => {
        ring(ctx, hit, 20, 1, '#091018', 5)
        ring(ctx, hit, 20, 1, tint, 2.5)
      })
    }
  }

  const anchor: Point = selected && start ? [(start[0] + hit[0]) / 2, (start[1] + hit[1]) / 2] : hit
  if (!visible(board.camera, anchor, selected ? 144 : 72)) return
  const skill = info.skill(event)
  const icon = skill ? layers.ability && skill.image : selected && event.weapon && art.weapons.get(event.weapon)
  const caption = selected && meters !== undefined ? meters.toFixed(1) + ' m' : ''
  if (!icon && !caption) return
  const width = icon ? skill ? 17 : 35 : 0
  const labelWidth = width + (caption ? textWidth(ctx, caption, 11) + 6 : 0) + 10
  const at: Point = [anchor[0], anchor[1] - (selected && start ? 19 : 36)]
  const q = selected ? labels.priority(at, labelWidth, 26) :
    labels.reserve(at, labelWidth, 26) ? at : labels.site(at, labelWidth, 26)
  // The selected-event spotlight retains the measured distance even here.
  if (!q) return
  const [x, y] = q, left = x - labelWidth / 2
  if (selected && distance(anchor, q) > 45) enqueue(passes?.connection, () => {
    ctx.beginPath()
    ctx.moveTo(...anchor)
    ctx.lineTo(x, y)
    ctx.strokeStyle = '#d4e4faad'
    ctx.lineWidth = 1
    ctx.setLineDash([2, 3])
    ctx.stroke()
    ctx.setLineDash([])
  })
  enqueue(passes?.captions, () => {
    ctx.save()
    ctx.globalAlpha = alpha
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
    ctx.restore()
  })
}

export function drawSpike(board: Board, frame: Frame, m: Matrix, passes?: Passes) {
  const { ctx } = board, s = frame.spike
  if (!s?.at || s.status === 'carried' && !s.carrierProxy) return
  const at = project(m, s.at)
  if (!visible(board.camera, at)) return
  const active = frame.phase === 'POST-PLANT' && (s.status === 'planted' || s.status === 'defusing')
  const tint = s.status === 'defused' ? palette.defend : '#ffd36b'
  const diameter = active ? 46 : 29
  const full = board.labels.priority(at, diameter, diameter)
  const small = !full && board.labels.priority(at, 21, 21)
  const p = full || small || at
  if (p !== at) enqueue(passes?.connection, () => {
    ctx.beginPath()
    ctx.moveTo(...at)
    ctx.lineTo(...p)
    ctx.lineWidth = 1.4
    ctx.strokeStyle = tint
    ctx.stroke()
    disc(ctx, at, 2.5, tint)
  })
  enqueue(passes?.badges, () => {
    ctx.save()
    if (!full) {
      if (small) {
        disc(ctx, p, 9, '#161a20', tint)
        text(ctx, 'S', ...p, 11, tint)
      } else ring(ctx, at, 25, 1, tint, 2)
    } else if (active) {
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
    if (full) {
      if (emblem) ctx.drawImage(emblem, p[0] - 10, p[1] - 10, 20, 20)
      else text(ctx, s.site && s.site.length <= 2 ? s.site : 'S', ...p, 13, tint)
    }
    const proxy = s.carrierProxy || s.defuserProxy || s.planterProxy
    const title = [t(s.status), proxy && t('wingman'), s.section === 1 && t('halfDefused')].filter(Boolean).join(' · ')
    board.hotspots.push({ q: p, title })
    ctx.restore()
  })
}
