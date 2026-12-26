import { Art, calloutName } from './assets.js'
import type { ImageLayer } from './assets.js'
import { Descriptions } from './descriptions.js'
import { Sketch } from './drawing.js'
import { apply, boundsOf, Camera, clamp, distance, imageBounds, radians } from './geometry.js'
import type { Matrix } from './geometry.js'
import { heatRaster } from './heat.js'
import { displayOptions, playerLabel, t } from './i18n.js'
import { Labels } from './labels.js'
import { slotKeys } from './names.js'
import { side, STRIDE } from './model.js'
import type { Point, ReplayEvent, Side, Vec } from './model.js'
import { heatmap, positionAt, Replay, sampleAfter } from './playback.js'
import type { Frame, Heat, PlayerFrame } from './playback.js'
import { Terrain, polyline } from './terrain.js'

export const palette = { attack: '#ff786e', defend: '#50dfdb', unknown: '#c1cfdf' }
export type Layer = keyof typeof displayOptions | 'heat'
const optional = new Set<Layer>(['grid', 'guns', 'heat', 'health', 'height'])
export const defaultLayers = () => Object.fromEntries([...Object.keys(displayOptions), 'heat'].map(k =>
  [k, !optional.has(k as Layer)])) as Record<Layer, boolean>
const TAU = Math.PI * 2
const top = -Math.PI / 2
const color = (who: Side) => palette[who]
type Ctx = CanvasRenderingContext2D
function disc(ctx: Ctx, point: Point, radius: number, fill: string | CanvasGradient, stroke?: string, line = 1) {
  ctx.beginPath()
  ctx.arc(...point, radius, 0, TAU)
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = line; ctx.stroke() }
}
function ring(ctx: Ctx, point: Point, radius: number, progress: number, stroke: string, line: number) {
  ctx.beginPath()
  ctx.arc(...point, radius, top, top + TAU * clamp(progress, 0, 1))
  ctx.lineWidth = line
  ctx.strokeStyle = stroke
  ctx.stroke()
}
function text(ctx: Ctx, value: string, x: number, y: number, size = 11, tint = '#fff') {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `700 ${size}px system-ui, "Noto Sans CJK KR", sans-serif`
  ctx.lineJoin = 'round'
  ctx.lineWidth = 3
  ctx.strokeStyle = '#091018ef'
  ctx.strokeText(value, x, y)
  ctx.fillStyle = tint
  ctx.fillText(value, x, y)
}
function project(m: Matrix, p: Vec): Point { return apply(m, p[0], p[1]) }
function heading(m: Matrix, yaw: number) {
  const x = Math.cos(radians(yaw)), y = Math.sin(radians(yaw))
  return Math.atan2(m[1] * x + m[3] * y, m[0] * x + m[2] * y)
}
function cone(ctx: Ctx, [x, y]: Point, direction: number, radius: number, tint: string) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
  gradient.addColorStop(0, tint + '96')
  gradient.addColorStop(0.6, tint + '3e')
  gradient.addColorStop(1, tint + '00')
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.arc(x, y, radius, direction - 0.65, direction + 0.65)
  ctx.closePath()
  ctx.fillStyle = gradient
  ctx.fill()
  ctx.strokeStyle = gradient
  ctx.lineWidth = 1
  ctx.stroke()
}

export class Board {
  readonly terrain: Terrain
  readonly camera: Camera
  readonly sketch = new Sketch()
  layers = defaultLayers()
  heat: Heat = { mode: 'positions', who: 'all', all: false }
  trail = 0
  readonly info: Descriptions
  follow?: number
  selectedEvent?: ReplayEvent
  spotlight?: ReplayEvent
  hideResults = false
  art = new Art()
  custom?: ImageLayer
  private background = document.createElement('canvas')
  private redraw = true
  private previousIndex = -1
  private heatKey = ''
  private heatImage = document.createElement('canvas')
  private heatCell = 1
  heatCount = 0
  private lastMatrix = ''
  private pixelRatio = 1
  private ctx: Ctx
  private hitTargets: { p: number, q: Point, title: string }[] = []
  private hotspots: { q: Point, title: string }[] = []
  private labels!: Labels
  private fitted?: ImageLayer

  constructor(readonly canvas: HTMLCanvasElement, readonly replay: Replay) {
    this.info = new Descriptions(this)
    const bounds = boundsOf(replay.data.tracks)
    this.camera = new Camera(bounds)
    this.terrain = new Terrain(replay, bounds)
    this.ctx = canvas.getContext('2d', { alpha: false })!
    this.resize()
  }

  resize() {
    const { width, height } = this.canvas.getBoundingClientRect()
    if (!width || !height) return
    const ratio = Math.min(3, window.devicePixelRatio || 1)
    if (this.camera.width === width && this.camera.height === height && ratio === this.pixelRatio) return
    this.pixelRatio = ratio
    this.camera.width = width; this.camera.height = height
    this.background.width = this.canvas.width = Math.round(width * this.pixelRatio)
    this.background.height = this.canvas.height = Math.round(height * this.pixelRatio)
    this.invalidate()
  }
  invalidate() { this.redraw = true }
  pick(screen: Point) { return this.hitTargets.find(({ q }) => distance(q, screen) < 20)?.p }
  tooltip(screen: Point) {
    return this.hitTargets.find(({ q }) => distance(q, screen) < 18)?.title ??
      this.hotspots.find(({ q }) => distance(q, screen) < 18)?.title ?? ''
  }

  draw(frame: Frame) {
    const { camera, ctx, layers } = this
    const official = layers.image && !this.custom ? this.art.map : undefined
    if (this.fitted !== official) {
      this.fitted = official
      camera.fit(official && imageBounds(official.transform))
    }
    const selected = frame.players.find(p => p.id === this.follow)
    if (selected?.pose) camera.center = [selected.pose.x, selected.pose.y]
    const matrix = camera.matrix, key = matrix.join(',')
    if (this.redraw || this.lastMatrix !== key || this.previousIndex !== frame.index) {
      const bg = this.background.getContext('2d', { alpha: false })!
      bg.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0)
      const image = layers.image ? this.custom ?? this.art.map : undefined
      this.terrain.draw(bg, camera, image, layers.grid, layers.corridors)
      if (layers.heat) this.paintHeat(bg, frame, matrix)
      if (layers.markers && !official) this.terrain.annotations(bg, matrix, camera.scale)
      this.redraw = false
      this.lastMatrix = key
      this.previousIndex = frame.index
    }
    ctx.resetTransform()
    ctx.drawImage(this.background, 0, 0)
    ctx.scale(this.pixelRatio, this.pixelRatio)
    ctx.lineJoin = ctx.lineCap = 'round'
    this.hitTargets = []
    this.hotspots = []
    this.labels = new Labels(camera.width, camera.height)
    this.labels.block(camera.width - 70, camera.height - 30, 130, 52)
    this.labels.block(52, camera.height - 26, 104, 48)
    if (this.follow) this.labels.block(camera.width / 2, 33, 255, 48)
    if (layers.heat) {
      const height = this.follow && camera.width <= 740 ? 130 : 88
      this.labels.block(125, height / 2, 250, height)
    }
    if (this.sketch.tool !== 'pan') this.labels.block(80, camera.height / 2, 160, 305)
    const players = frame.players.filter(p => !!p.pose && (p.deadAt === undefined || layers.dead))
    const position = (p: PlayerFrame) => apply(matrix, p.pose!.x, p.pose!.y)
    if (layers.players) for (const p of players) {
      const [x, y] = position(p)
      this.labels.block(x, y, p.deadAt === undefined ? 42 : 22)
    }
    if (this.trail > 0 && layers.players) {
      for (const p of players) this.trace(frame, p, matrix)
    }
    for (const e of frame.effects) this.effect(e, frame, matrix)
    if (layers.players && layers.cones) {
      for (const p of players) if (p.deadAt === undefined) {
        cone(ctx, position(p), heading(matrix, p.pose!.yaw), clamp(camera.scale * 1580, 48, 165), color(side(p.team, frame.round)))
      }
    }
    for (const e of frame.flashes) this.combat(e, frame, matrix)
    if (layers.spike) this.drawSpike(frame, matrix)
    if (layers.players) {
      const ordered = players.sort((a, b) => Number(a.id === this.follow) - Number(b.id === this.follow) ||
        Number(b.deadAt !== undefined) - Number(a.deadAt !== undefined))
      for (const p of ordered) {
        const q = position(p)
        this.player(p, frame, q, heading(matrix, p.pose!.yaw))
        const title = playerLabel(p.label, this.replay.data.provenance.redacted)
        const hint = this.follow === p.id ? t('unfollow') : t('followHint', title)
        this.hitTargets.unshift({ p: p.id, q, title: [p.agent && this.art.agent(p.agent), hint].filter(Boolean).join(' · ') })
      }
    }
    if (official && layers.callouts) this.callouts(matrix)
    if (layers.drawings) this.sketch.draw(ctx, matrix, frame.index)
  }

  private callouts(m: Matrix) {
    const { ctx, camera } = this
    ctx.save()
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    // Give sites first choice, then fit other labels without covering players or effects.
    const site = (name: string) => name === 'Site' || name === '지점'
    const calls = this.art.callouts.slice().sort((a, b) => Number(site(b.regionName)) - Number(site(a.regionName)))
    const size = clamp(Math.min(camera.height, camera.width) / 58, 10, 13)
    for (const c of calls) {
      const point = apply(m, c.location.x, c.location.y), [x, y] = point
      if (x < 0 || x > camera.width || y < 0 || y > camera.height) continue
      const title = calloutName(c), main = site(c.regionName)
      ctx.font = (main ? '700 ' : '500 ') + (size + Number(main)) + 'px system-ui, "Noto Sans CJK KR", sans-serif'
      const w = Math.ceil(ctx.measureText(title).width) + 12, h = size + 8
      this.hotspots.push({ q: point, title })
      const label = this.labels.reserve(point, w, h) ? point : main && this.labels.site(point, w, h)
      if (!label) continue
      const [u, v] = label
      if (label !== point) {
        this.hotspots.push({ q: label, title })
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

  private trace({ round, t }: Frame, p: PlayerFrame, matrix: Matrix) {
    const samples = this.replay.tracks.get(p.id)
    if (!samples) return
    const end = Math.min(p.deadAt ?? t, t)
    const start = Math.max(t - this.trail * 1000, round.start)
    if (start >= end) return
    const { ctx } = this
    ctx.beginPath()
    let last: Point | undefined
    for (let i = sampleAfter(samples, start - 1); i < samples.length && samples[i] <= end; i += STRIDE) {
      const q = apply(matrix, samples[i + 1], samples[i + 2])
      if (!last || distance(q, last) > this.camera.scale * 1600 || samples[i] - samples[i - STRIDE] > 1250) ctx.moveTo(...q)
      else ctx.lineTo(...q)
      last = q
    }
    ctx.lineWidth = 2
    ctx.strokeStyle = color(side(p.team, round)) + '91'
    ctx.stroke()
  }

  private paintHeat(ctx: Ctx, frame: Frame, matrix: Matrix) {
    const key = JSON.stringify([this.heat.all ? -1 : frame.index, this.heat])
    const image = this.heatImage
    const bounds = this.camera.bounds
    if (key !== this.heatKey) {
      const bins = heatmap(this.replay, frame.round, this.heat)
      this.heatCount = bins.reduce((n, bin) => n + bin.count, 0)
      const { pixels, width, height, size } = heatRaster(bins, bounds, this.heat.mode === 'positions' ? 185 : 320)
      image.width = width
      image.height = height
      this.heatCell = size
      image.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0)
      this.heatKey = key
    }
    ctx.save()
    ctx.transform(...matrix)
    ctx.drawImage(image, bounds.minX, bounds.minY, image.width * this.heatCell, image.height * this.heatCell)
    ctx.restore()
  }

  private skillIcon(event: ReplayEvent, frame: Frame, point: Point, size: number, tint: string, badge = false) {
    if (!this.layers.ability) return false
    const caster = frame.players.find(p => p.id === event.p)
    const skill = this.art.skill(event, caster?.agent)
    if (!skill?.image) return false
    const { ctx } = this
    const [x, y] = point
    const center = badge ? ([[x + 35, y - 14], [x - 35, y - 14], [x + 36, y + 5],
      [x - 36, y + 5], [x, y - 36]] as Point[]).find(q => this.labels.reserve(q, size + 6, size + 6)) : point
    if (!center) return false
    if ((event.kind === 'cells' || event.kind === 'patch') && !this.labels.reserve(center, size + 6, size + 6)) return false
    const [u, v] = center
    this.labels.block(u, v, size + 6)
    ctx.save()
    ctx.setLineDash([])
    disc(ctx, center, size / 2 + 3, '#111a25ee', tint, 1.25)
    ctx.drawImage(skill.image, u - size / 2, v - size / 2, size, size)
    ctx.restore()
    this.hotspots.push({ q: center, title: skill.name + ' · ' + slotKeys[skill.slot] })
    return true
  }

  private effect(e: ReplayEvent, frame: Frame, m: Matrix) {
    const { ctx, layers, camera } = this
    const position = positionAt(e, frame.t)
    const q = position && project(m, position)
    if (e.kind === 'ultimate' || e.kind === 'blind' || e.kind === 'ability') {
      if (e.kind === 'blind' && (!layers.players || !layers.blind)) return
      const player = frame.players.find(p => p.id === (e.kind === 'blind' ? e.target ?? e.p : e.p))
      const location = q ?? (player?.pose && apply(m, player.pose.x, player.pose.y))
      const isUlt = e.kind === 'ultimate' || e.slot === 9
      if (e.kind === 'ability' && isUlt && player?.ultimateActive) return
      if (location) this.skillIcon(e, frame, location, 17, isUlt ? '#ffdf8b' : '#e5eeff', true)
      return
    }
    const duration = e.end === undefined ? undefined : e.end - e.t
    const remaining = e.end === undefined ? undefined : e.end - frame.t
    ctx.save()
    // Seeking directly to an activation should reveal the new effect even
    // before playback resumes. Continue the fade from this first visible step.
    const elapsed = frame.t - e.t
    ctx.globalAlpha = clamp(Math.min(0.3 + elapsed / 500, (remaining ?? (750 - elapsed)) / 360), 0, 1)
    if (e.kind === 'smoke' && layers.smoke && q) {
      const radius = e.radius ? Math.max(6, e.radius * camera.scale) : 18
      const g = ctx.createRadialGradient(...q, 0, ...q, radius)
      g.addColorStop(0, '#90a7e861'); g.addColorStop(0.86, '#94a6ef89'); g.addColorStop(1, '#818dd9c7')
      if (!e.radius) ctx.setLineDash([3, 3])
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
      const icon = this.skillIcon(e, frame, q, clamp(radius * 0.95, 14, 22), '#bdc6ff')
      const labelY = q[1] + (icon ? Math.min(radius + 5, 24) : 0)
      if (remaining && radius > 14 && (!icon || this.labels.reserve([q[0], labelY], 28, 12))) {
        text(ctx, t('seconds', Math.ceil(remaining / 1000)), q[0], labelY, 10.5, '#f1f2ff')
      }
      this.labels.block(q[0], q[1], radius * 2)
    } else if (q && ((e.kind === 'ground' && layers.ground) || (e.kind === 'trap' && layers.trap))) {
      const trap = e.kind === 'trap'
      const radius = e.radius ? Math.max(5, e.radius * camera.scale) : trap ? 10 : 15
      const tint = trap ? '#ff98d7' : '#ff9855'
      if (!e.radius) ctx.setLineDash([4, 3])
      disc(ctx, q, radius, tint + '45', tint, 1.5)
      if (duration && remaining) ring(ctx, q, radius + 3, remaining / duration, tint, 1.4)
      this.skillIcon(e, frame, q, clamp(radius * 1.25, 13, 20), tint)
      this.labels.block(q[0], q[1], radius * 2)
    } else if (e.kind === 'wall' && layers.wall) {
      const points = e.points?.filter((_, i) => !e.times || e.times[i] <= frame.t).map(v => apply(m, ...v))
      if (points?.length) {
        ctx.beginPath(); polyline(ctx, points)
        ctx.strokeStyle = '#72edd2a6'; ctx.lineWidth = 7; ctx.stroke()
        ctx.strokeStyle = '#e0fff5'; ctx.lineWidth = 1.5; ctx.stroke()
      } else if (q) disc(ctx, q, 5, '#80f0d9', '#fff')
      const center = points?.[Math.floor(points.length / 2)] ?? q
      if (center) this.skillIcon(e, frame, center, 16, '#72edd2')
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
      this.skillIcon(e, frame, apply(m, ...center), 15, '#ffb25c')
    }
    ctx.restore()
  }

  private combat(e: ReplayEvent, frame: Frame, m: Matrix) {
    const { ctx, layers } = this
    const elapsed = frame.t - e.t
    const player = (id?: number) => {
      const pose = id && this.replay.pose(id, e.t)
      return pose ? apply(m, pose.x, pose.y) : undefined
    }
    const hit = e.at ? project(m, e.at) : player(e.target)
    ctx.save()
    if (e.kind === 'shot' && layers.shots && e.vector) {
      const from = e.at ? project(m, e.at) : player(e.p)
      if (from) {
        const [dx, dy] = e.vector
        const x = from[0] + (m[0] * dx + m[2] * dy) * 1600
        const y = from[1] + (m[1] * dx + m[3] * dy) * 1600
        const stroke = ctx.createLinearGradient(...from, x, y)
        stroke.addColorStop(0, '#fff'); stroke.addColorStop(0.7, '#ffda8a'); stroke.addColorStop(1, '#ffca6100')
        ctx.globalAlpha = 1 - elapsed / 160
        ctx.beginPath(); ctx.moveTo(...from); ctx.lineTo(x, y)
        ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke()
      }
    } else if (e.kind === 'damage' && hit && layers.damage) {
      ctx.globalAlpha = 1 - elapsed / 540
      text(ctx, e.amount === undefined ? '×' : '−' + Math.round(e.amount), hit[0] + 18, hit[1] - 18 - elapsed * 0.06, 13, '#ffc379')
    } else if (e.kind === 'kill' && hit && layers.kills) {
      const from = player(e.p)
      const tint = color(side(frame.players.find(p => p.id === e.p)?.team, frame.round))
      ctx.globalAlpha = Math.sqrt(1 - elapsed / 1900)
      if (from) {
        ctx.beginPath()
        ctx.moveTo(...from)
        ctx.quadraticCurveTo((from[0] + hit[0]) / 2, (from[1] + hit[1]) / 2 - 24, ...hit)
        ctx.strokeStyle = tint; ctx.lineWidth = 1.8
        ctx.setLineDash([5, 5]); ctx.stroke(); ctx.setLineDash([])
      }
      disc(ctx, hit, 12, '#141820', tint, 1.7)
      text(ctx, '×', ...hit, 17, '#ffede5')
      this.labels.block(...hit, 26)
    }
    ctx.restore()
  }

  private drawSpike(frame: Frame, m: Matrix) {
    const { ctx } = this
    const s = frame.spike
    if (!s || !s.at || s.status === 'carried') return
    const p = project(m, s.at)
    const active = s.status === 'planted' || s.status === 'defusing'
    const tint = s.status === 'defused' ? palette.defend : '#ffd36b'
    ctx.save()
    if (active) {
      const pulse = (frame.t % 1200) / 1200
      ctx.globalAlpha = 1 - pulse
      ring(ctx, p, 20 + pulse * 24, 1, tint, 1.8)
      ctx.globalAlpha = 1
      disc(ctx, p, 16, '#1e1d18', '#302e2a', 4)
      if (s.duration) ring(ctx, p, 16, frame.clock / 1000 / s.duration, tint, 2.8)
      if (s.status === 'defusing') {
        const elapsed = (s.progress ?? 0) + (frame.t - (s.progressAt ?? frame.t)) / 1000
        ring(ctx, p, 21, elapsed / 7, palette.defend, 3)
      }
    } else disc(ctx, p, 13, '#161a20', tint)
    const emblem = this.art.spike
    if (emblem) ctx.drawImage(emblem, p[0] - 10, p[1] - 10, 20, 20)
    else text(ctx, s.site ?? 'S', ...p, 13, tint)
    this.labels.block(...p, 44)
    this.hotspots.push({ q: p, title: t(s.status) })
    ctx.restore()
  }

  private player(player: PlayerFrame, frame: Frame, q: Point, direction: number) {
    const { ctx, layers, camera, art } = this
    const [x, y] = q
    const selected = this.follow === player.id
    const tint = color(side(player.team, frame.round))
    const r = clamp(Math.min(camera.width, camera.height * 1.45) / 66, 10.5, 15.5) + (selected ? 2 : 0)
    const name = player.agent ? art.agent(player.agent) : playerLabel(player.label, this.replay.data.provenance.redacted)
    ctx.save()
    if (player.deadAt !== undefined) {
      const elapsed = frame.t - player.deadAt
      if (elapsed > 1900 || !layers.kills) {
        ctx.globalAlpha = clamp(1 - elapsed / 10000, 0.35, 0.75)
        disc(ctx, q, r * 0.72, '#12191e', tint)
        text(ctx, '×', ...q, 14, tint)
      }
      ctx.restore()
      return
    }
    if (selected) ring(ctx, q, r + 9, 1, '#fff', 1.5)
    if (layers.blind && player.blind) {
      const halo = ctx.createRadialGradient(x, y, 1, x, y, r * 3)
      halo.addColorStop(0, '#fff'); halo.addColorStop(1, '#fffefa00')
      disc(ctx, q, r * 3, halo)
    }
    const point = (dist: number, angle: number): Point =>
      [x + Math.cos(direction + angle) * dist, y + Math.sin(direction + angle) * dist]
    ctx.beginPath()
    polyline(ctx, [point(r + 10, 0), point(r, 0.36), point(r, -0.36)], true)
    ctx.fillStyle = tint; ctx.fill()
    disc(ctx, q, r + 2, '#0a1016', '#0a1016', 1.5)
    disc(ctx, q, r, '#15212e', tint, 2.7)
    const portrait = player.agent && art.portraits.get(player.agent)
    if (portrait) {
      ctx.save()
      ctx.beginPath(); ctx.arc(x, y, r - 1.4, 0, TAU); ctx.clip()
      ctx.drawImage(portrait, x - r, y - r, r * 2, r * 2)
      ctx.restore()
    } else {
      disc(ctx, q, r - 2, tint + '2d')
      text(ctx, name.slice(0, 2).toUpperCase(), x, y + 0.5, 10)
    }
    if (layers.health) {
      if (player.hp !== undefined) ring(ctx, q, r + 3.6, player.hp / 100, player.hp < 40 ? '#ffc04a' : '#eaffff', 1.4)
      if (player.armor) ring(ctx, q, r + 5.8, player.armor / 100, '#81b9ff', 1.55)
    }
    const captions = [layers.labels && name, layers.guns && player.weapon && art.weapon(player.weapon)]
      .filter((v): v is string => !!v)
    if (captions.length) {
      ctx.font = '700 11.5px system-ui, "Noto Sans CJK KR", sans-serif'
      const width = Math.max(...captions.map(c => ctx.measureText(c).width)) + 10
      const height = 15 * captions.length
      const positions: Point[] = [[x, y + 25 + height / 2], [x, y - 25 - height / 2]]
      const label = positions.find(q => this.labels.reserve(q, width, height))
      if (label) captions.forEach((caption, i) => text(ctx, caption, label[0],
        label[1] - height / 2 + i * 15 + 8, i === 0 ? 11.5 : 10, i === 0 ? '#fff' : tint))
    }
    if (layers.height && Math.abs(player.pose!.z - this.terrain.middleZ) > 150) {
      const high = player.pose!.z > this.terrain.middleZ
      text(ctx, high ? '↑' : '↓', x + r + 8, y, 13, '#ebf0ff')
    }
    if (layers.spike && player.carrier) {
      const p: Point = [x - r - 4, y - r]
      disc(ctx, p, 9, '#211c0e', '#ffdf7e')
      if (art.spike) ctx.drawImage(art.spike, p[0] - 6, p[1] - 6, 12, 12)
      else text(ctx, 'S', ...p, 10, '#ffe894')
      this.labels.block(...p, 18)
    }
    ctx.restore()
  }
}
