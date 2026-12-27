import type { Board } from '../board.js'
import { clamp } from '../geometry.js'
import { t } from '../i18n.js'
import { Labels } from '../labels.js'
import type { Rect } from '../labels.js'
import type { Point, Vec } from '../model.js'
import { byInventory } from '../names.js'
import { disc, TAU, text } from '../paint.js'
import type { Ctx } from '../paint.js'
import { project } from './camera.js'
import type { View } from './camera.js'
import type { Badge, TacticalScene } from './scene.js'

type Hit = Rect & { id: number }
type Marker = { at: Vec, name: string }
const font = 'system-ui, "Noto Sans CJK KR", sans-serif'

function icon(ctx: Ctx, image: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const ratio = Math.min(w / image.naturalWidth, h / image.naturalHeight)
  const width = image.naturalWidth * ratio, height = image.naturalHeight * ratio
  ctx.drawImage(image, x - width / 2, y - height / 2, width, height)
}

/** HUD positions, hit targets and WebGL use the same View and CSS viewport. */
export class Overlay {
  private ctx: Ctx
  private hits: Hit[] = []

  constructor(private canvas: HTMLCanvasElement, private board: Board) {
    this.ctx = canvas.getContext('2d')!
  }

  pick([x, y]: Point) {
    return this.hits.find(r => Math.abs(r.x - x) <= r.w / 2 && Math.abs(r.y - y) <= r.h / 2)?.id
  }

  draw(view: View, scene: TacticalScene, show: boolean, pov: boolean, sites: Marker[]) {
    const { ctx, canvas, board } = this
    const { width, height } = view
    this.hits.length = 0
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
    ctx.clearRect(0, 0, width, height)
    if (pov) {
      const q: Point = [width / 2, height / 2]
      disc(ctx, q, 2.2, '#f7ffff', '#13212d', 1.4)
    }
    if (!show) return
    const labels = new Labels(width, height)
    labels.block(width / 2, 25, width, 52)
    labels.block(width / 2, height - 25, width, 52)
    if (board.follow && height > 260) labels.block(width / 2, 75, Math.min(width, 270), 34)
    if (pov) labels.block(width / 2, height / 2, 28)
    if (board.selectedEvent) labels.block(width / 2, height - 75, Math.min(width, 340), 50)
    const pins = scene.badges.flatMap(badge => {
      const point = project(view, badge.head) ?? project(view, badge.foot)
      if (!point) return []
      labels.block(...point, 9)
      return [{ badge, point }]
    })
    const ordered = pins.sort((a, b) => Number(b.badge.player.id === board.follow) - Number(a.badge.player.id === board.follow) ||
      Number(!!a.badge.player.death) - Number(!!b.badge.player.death))
    const badges: { badge: Badge, q: Point, full: boolean, selected: boolean }[] = []
    for (const { badge, point } of ordered) {
      const selected = board.follow === badge.player.id
      const dead = badge.player.deadAt !== undefined
      const full = selected || !dead && width > 485 && height > 300
      const w = full ? 100 : 27, h = dead && !full ? 25 : 33
      const above: Point = [point[0], point[1] - 29]
      const slot = labels.reserve(above, w, h) ? above : labels.site(point, w, h, selected ? 156 : 108)
      const compact = !slot && full ? labels.site(point, 27, 31) : undefined
      const q = slot ?? compact
      if (q) {
        this.connector(point, q, badge.tint)
        badges.push({ badge, q, full: full && !!slot, selected })
        this.hits.push({ id: badge.player.id, x: q[0], y: q[1], w: slot ? w : 27, h })
      } else {
        disc(ctx, point, 3.5, badge.tint, '#091017')
        this.hits.push({ id: badge.player.id, x: point[0], y: point[1], w: 14, h: 14 })
      }
    }
    const spike = scene.spike && project(view, scene.spike)
    if (spike) {
      const q = labels.reserve(spike, 24, 24) ? spike : labels.site(spike, 24, 24)
      if (q) {
        this.connector(spike, q, '#ffda7c')
        disc(ctx, q, 11, '#252014', '#ffda7c', 1.6)
        if (board.art.spike) icon(ctx, board.art.spike, ...q, 15, 15)
        else text(ctx, t('objective').slice(0, 1), ...q, 11, '#ffda7c')
      }
    }
    for (const { at, event } of scene.effects) {
      const point = project(view, at)
      if (!point) continue
      const skill = board.info.skill(event)
      if (skill?.image && labels.reserve(point, 21, 21)) {
        disc(ctx, point, 10, '#101b29d9', '#bfd2fa99')
        icon(ctx, skill.image, ...point, 15, 15)
      }
    }
    for (const marker of sites) {
      const q = project(view, marker.at)
      if (q && labels.reserve(q, 22, 28)) text(ctx, marker.name, ...q, 17, '#f9da94')
    }
    // Later leader lines must never cover another player's name or health.
    for (const { badge, q, full, selected } of badges) this.badge(badge, q, full, selected)
  }

  private connector([x, y]: Point, q: Point, tint: string) {
    const { ctx } = this
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(...q)
    ctx.lineWidth = 2.5
    ctx.strokeStyle = '#09121bc2'
    ctx.stroke()
    ctx.strokeStyle = tint + 'd0'
    ctx.lineWidth = 1.1
    ctx.stroke()
    disc(ctx, [x, y], 2.4, tint, '#09121b')
  }

  private badge({ player: p, tint }: Badge, [x, y]: Point, full: boolean, selected: boolean) {
    const { ctx, board } = this
    const { art } = board
    const dead = p.deadAt !== undefined
    const left = Math.round(x - (full ? 49 : 13)), cy = Math.round(y)
    const portrait = p.agent && art.portraits.get(p.agent)
    const face: Point = [left + 13, cy], r = dead ? 10 : 12
    const name = board.info.name(p.id)
    ctx.save()
    if (dead && !selected) ctx.globalAlpha = 0.8
    if (full) {
      ctx.beginPath()
      ctx.roundRect(left - 1, cy - 15, 100, 30, 7)
      ctx.fillStyle = '#0b141fec'
      ctx.fill()
      ctx.strokeStyle = selected ? '#fff' : tint + 'ad'
      ctx.lineWidth = selected ? 1.7 : 1
      ctx.stroke()
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#f7fbff'
      ctx.font = '700 11px ' + font
      ctx.fillText(name, left + 29, cy - 5, 65)
      if (!dead) {
        const slot = p.agent && p.equippedSlot && art.abilities.get(p.agent)?.get(byInventory[p.equippedSlot])
        const image = p.carrier ? art.spike : slot && slot.image || p.weapon && art.weapons.get(p.weapon)
        if (image) icon(ctx, image, left + 81, cy + 7, 27, 10)
        else {
          const gear = p.carrier ? t('objective') : p.weapon ? art.weapon(p.weapon) : ''
          ctx.fillStyle = p.carrier ? '#ffd56d' : '#c6d2dd'
          ctx.font = '600 9px ' + font
          ctx.fillText(gear, left + 67, cy + 7, 28)
        }
      } else {
        ctx.font = '600 9px ' + font
        ctx.fillStyle = '#bcc9d8'
        ctx.fillText(t('eliminated'), left + 29, cy + 7, 63)
      }
    }
    disc(ctx, face, r, '#142431', selected ? '#fff' : tint, 2)
    if (portrait) {
      ctx.save()
      ctx.beginPath()
      ctx.arc(...face, r - 1, 0, TAU)
      ctx.clip()
      ctx.drawImage(portrait, face[0] - r, face[1] - r, r * 2, r * 2)
      ctx.restore()
    } else {
      const fallback = p.agent ? art.agent(p.agent) : name
      text(ctx, fallback.slice(0, 2).toUpperCase(), ...face, 9, tint)
    }
    if (!dead) {
      const w = full ? 34 : 23, dx = left + (full ? 29 : 2), dy = cy + (full ? 3 : 12)
      for (const [i, value] of [p.hp, p.armor].entries()) {
        if (value == null) continue
        ctx.fillStyle = '#354351'
        ctx.fillRect(dx, dy + 4 * i, w, 3)
        ctx.fillStyle = i ? '#97cbff' : value < 40 ? '#ffd170' : tint
        ctx.fillRect(dx, dy + 4 * i, w * clamp(value / (i ? 50 : 100), 0, 1), 3)
      }
    }
    if (dead || p.carrier && !full) {
      const at: Point = [face[0] + 9, face[1] + 6]
      disc(ctx, at, 6.5, '#111c27', dead ? tint : '#ffda7c')
      if (p.carrier && art.spike && !dead) icon(ctx, art.spike, ...at, 9, 9)
      else text(ctx, dead ? '×' : t('objective').slice(0, 1), ...at, 10, dead ? '#fff' : '#ffda7c')
    }
    ctx.restore()
  }
}
