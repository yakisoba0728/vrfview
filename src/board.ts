import type { HeatGrid, Trade } from './coaching/index.js'
import { Observations } from './review/observations.js'
import { EvidenceLayer } from './review/overlay.js'
import { Art } from './assets.js'
import type { ImageLayer } from './assets.js'
import { Descriptions, join, lifeStatus } from './descriptions.js'
import { Sketch } from './drawing.js'
import { apply, boundsOf, Camera, clamp, distance, imageBounds } from './geometry.js'
import type { Matrix } from './geometry.js'
import { heatRaster } from './heat.js'
import { displayOptions, t } from './i18n.js'
import { Labels } from './labels.js'
import { callouts } from './callouts.js'
import { drawEffects } from './effects.js'
import { combat, drawSpike } from './markers.js'
import { color, cone, disc, heading, project, ring, TAU, text } from './paint.js'
import type { Ctx } from './paint.js'
import { side, STRIDE } from './model.js'
import type { Point, ReplayEvent } from './model.js'
import { angleDelta, continuous, heatmap, Replay, sampleAfter } from './playback.js'
import type { Frame, Heat, PlayerFrame, Pose } from './playback.js'
import { Terrain, polyline } from './terrain.js'

export type Layer = keyof typeof displayOptions | 'heat'
const optional = new Set<Layer>(['grid', 'guns', 'heat', 'health', 'height', 'labels', 'cones', 'shots', 'damage', 'cells', 'targeting'])
export const defaultLayers = () => Object.fromEntries([...Object.keys(displayOptions), 'heat'].map(k =>
  [k, !optional.has(k as Layer)])) as Record<Layer, boolean>

export type Target = { p: number, q: Point, radius: number, death?: ReplayEvent, pose?: Pose }

export function nearby(targets: Target[], point: Point, selected?: number, touch = false) {
  return targets.filter(t => distance(t.q, point) <= Math.max(t.radius, touch ? 22 : 16)).sort((a, b) =>
    distance(a.q, point) - distance(b.q, point) || Number(b.p === selected) - Number(a.p === selected) ||
    Number(!!a.death) - Number(!!b.death) || a.p - b.p)
}

export class Board {
  readonly terrain: Terrain
  readonly camera: Camera
  readonly sketch = new Sketch()
  layers = defaultLayers()
  preset: 'watch' | 'analyze' | 'custom' = 'watch'
  private motion = matchMedia('(prefers-reduced-motion: reduce)')
  get reduceMotion() { return this.motion.matches }
  heat: Heat = { mode: 'positions', who: 'all', all: false }
  trail = 0
  readonly info: Descriptions
  readonly evidence?: EvidenceLayer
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
  reviewActive = false
  reviewGrid?: HeatGrid
  fightGuide?: { event: ReplayEvent, fight: Trade['fight'] }
  heatCount = 0
  private lastMatrix = ''
  private pixelRatio = 1
  readonly ctx: Ctx
  private hitTargets: Target[] = []
  private travel?: { start: number, zoom: number, from: Point }
  readonly overlays: HTMLElement[]
  hotspots: { q: Point, title?: string, event?: ReplayEvent }[] = []
  labels!: Labels
  private fitted?: ImageLayer

  constructor(readonly canvas: HTMLCanvasElement, readonly replay: Replay) {
    this.info = new Descriptions(this)
    if (replay.data.review) this.evidence = new EvidenceLayer(new Observations(replay.data, replay.data.review))
    this.overlays = Array.from(canvas.parentElement!.querySelectorAll<HTMLElement>(
      '#zoom, #following, #scale, #tools, #heat-legend, #spotlight'))
    const bounds = boundsOf(replay)
    this.camera = new Camera(bounds)
    this.terrain = new Terrain(replay, bounds)
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Canvas unavailable')
    this.ctx = context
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
  dispose() {
    this.art.dispose()
    this.evidence?.clear()
    this.reviewGrid = this.fightGuide = undefined
    this.background.width = this.background.height = this.heatImage.width = this.heatImage.height = 0
    this.sketch.cancel()
  }

  pick(screen: Point, touch = false) { return nearby(this.hitTargets, screen, this.follow, touch) }
  title(target: Target) {
    if (target.death) return join(this.info.detail(target.death), t('inspectDeath'))
    const agent = this.info.players.get(target.p)?.agent
    const pose = target.pose
    return join(agent && this.art.agent(agent), this.follow === target.p ? t('unfollow') :
      t('followHint', this.info.name(target.p)), pose && t('aim', (Math.round(pose.yaw) % 360 + 360) % 360,
      Math.round(angleDelta(0, pose.pitch))))
  }
  tooltip(screen: Point) {
    const hits = this.pick(screen)
    if (hits.length > 1) return join(t('selectPlayer'), ...hits.map(h => this.info.name(h.p)))
    if (hits.length) return this.title(hits[0])
    let spot, nearest = 16
    for (const mark of this.hotspots) {
      const d = distance(mark.q, screen)
      if (d < nearest || spot && d === nearest) { spot = mark; nearest = d }
    }
    return spot?.event ? this.info.detail(spot.event) : spot?.title ?? ''
  }

  get animating() { return !!this.travel }
  focus(id?: number) {
    this.follow = id
    this.travel = id && !this.reduceMotion ?
      { start: performance.now(), from: this.camera.center, zoom: this.camera.zoom } : undefined
    if (!id) this.camera.reset()
    else if (!this.travel) this.camera.zoom = Math.max(this.camera.zoom, 1.55)
  }

  pan(dx: number, dy: number) {
    this.follow = this.travel = undefined
    this.camera.pan(dx, dy)
  }

  zoom(ratio: number, at?: Point) {
    this.travel = undefined
    const c = this.camera
    c.zoomAt(at && !this.follow ? at : [c.width / 2, c.height / 2], ratio)
  }

  private track(frame: Frame, now: number) {
    if (!this.follow) return
    const player = frame.players.find(p => p.id === this.follow)
    const target = player?.pose ?? (player?.deathPosition && { x: player.deathPosition[0], y: player.deathPosition[1] })
    if (!target) { this.travel = undefined; return }
    const a = this.travel
    if (!a) { this.camera.center = [target.x, target.y]; return }
    const u = 1 - (1 - clamp((now - a.start) / 240, 0, 1)) ** 3
    this.camera.zoom = a.zoom + Math.max(0, 1.55 - a.zoom) * u
    this.camera.center = [a.from[0] + u * (target.x - a.from[0]), a.from[1] + u * (target.y - a.from[1])]
    if (u === 1) this.travel = undefined
  }

  draw(frame: Frame, now: number) {
    const { camera, ctx, layers } = this
    const official = layers.image && !this.custom ? this.art.map : undefined
    if (this.fitted !== official) {
      this.fitted = official
      this.redraw = true
      camera.fit(official && imageBounds(official.transform))
    }
    this.track(frame, now)
    const pixelX = this.canvas.width / camera.width, pixelY = this.canvas.height / camera.height
    const matrix = camera.matrix, key = matrix.join(',')
    if (this.redraw || this.lastMatrix !== key || this.previousIndex !== frame.index) {
      const bg = this.background.getContext('2d', { alpha: false })!
      bg.setTransform(pixelX, 0, 0, pixelY, 0, 0)
      const image = layers.image ? this.custom ?? this.art.map : undefined
      this.terrain.draw(bg, camera, image, layers.grid, layers.corridors)
      if (layers.heat) this.paintHeat(bg, frame, matrix)
      this.redraw = false
      this.lastMatrix = key
      this.previousIndex = frame.index
    }
    ctx.resetTransform()
    ctx.drawImage(this.background, 0, 0)
    ctx.scale(pixelX, pixelY)
    ctx.lineJoin = ctx.lineCap = 'round'
    this.hitTargets = []
    this.hotspots = []
    this.labels = new Labels(camera.width, camera.height)
    const origin = this.canvas.getBoundingClientRect()
    for (const element of this.overlays) {
      if (element.hidden) continue
      const r = element.getBoundingClientRect()
      if (r.width && r.height) this.labels.block(r.x - origin.x + r.width / 2, r.y - origin.y + r.height / 2, r.width, r.height)
    }
    const players = frame.players.filter(p => p.death ? layers.dead && p.deathPosition : p.pose)
    const position = (p: PlayerFrame) => p.deathPosition ? project(matrix, p.deathPosition) :
      apply(matrix, p.pose!.x, p.pose!.y)
    if (layers.players) for (const p of players) {
      const [x, y] = position(p)
      this.labels.block(x, y, p.deadAt === undefined ? 42 : 30)
    }
    if (layers.markers && !official) this.terrain.annotations(ctx, matrix, camera.scale, this.labels)
    if (this.trail > 0 && layers.players) {
      for (const p of players) this.trace(frame, p, matrix)
    }
    this.evidence?.draw(this, frame, matrix)
    drawEffects(this, frame, matrix)
    if (layers.players) {
      for (const p of players) if (p.id !== this.fightGuide?.event.p && p.deadAt === undefined && p.temporary !== 'down' &&
          (layers.cones || this.preset === 'watch' && p.id === this.follow)) {
        cone(ctx, position(p), heading(matrix, p.pose!.yaw), p.id === this.follow ? clamp(camera.scale * 1580, 55, 165) : clamp(camera.scale * 1100, 36, 105), color(side(p.team, frame.round)))
      }
    }
    if (layers.spike) drawSpike(this, frame, matrix)
    const marked = this.fightGuide?.event ?? this.spotlight
    if (marked) combat(this, marked, frame, matrix)
    for (const e of frame.flashes) if (e !== marked) combat(this, e, frame, matrix)
    if (layers.players) {
      const ordered = players.sort((a, b) => Number(a.id === this.follow) - Number(b.id === this.follow) ||
        Number(b.deadAt !== undefined) - Number(a.deadAt !== undefined))
      for (const p of ordered) {
        const q = position(p)
        const radius = this.player(p, frame, q, p.pose ? heading(matrix, p.pose.yaw) : 0)
        this.hitTargets.push({ p: p.id, q, radius: radius + 5, death: p.death, pose: p.pose })
      }
    }
    if (official && layers.callouts) callouts(this, matrix)
    if (layers.drawings) this.sketch.draw(ctx, matrix, frame.index)
  }

  private trace({ round, t }: Frame, p: PlayerFrame, matrix: Matrix) {
    const samples = this.replay.tracks.get(p.id)
    if (!samples) return
    const end = Math.min(p.deadAt ?? t, t)
    const start = Math.max(t - this.trail * 1000, this.replay.motionBounds(p.id, end, round)[0])
    if (start >= end) return
    const { ctx } = this
    ctx.beginPath()
    let last: Point | undefined
    for (let i = sampleAfter(samples, start - 1); i < samples.length && samples[i] <= end; i += STRIDE) {
      const q = apply(matrix, samples[i + 1], samples[i + 2])
      if (!last || !continuous(samples, i - STRIDE, i)) ctx.moveTo(...q)
      else ctx.lineTo(...q)
      last = q
    }
    ctx.lineWidth = 2
    ctx.strokeStyle = color(side(p.team, round)) + '91'
    ctx.stroke()
  }

  /** The engine loans one grid. Release it before another query reuses its storage. */
  setReview(grid?: HeatGrid, active = true) {
    this.reviewActive = active
    this.reviewGrid = grid
    this.heatKey = ''
    this.heatCount = grid?.observations ?? 0
    this.invalidate()
    const r = grid?.raster, image = this.heatImage
    if (!r) { image.width = image.height = 0; return }
    image.width = r.width
    image.height = r.height
    const pixels = new Uint8ClampedArray(r.pixels.buffer as ArrayBuffer, r.pixels.byteOffset, r.pixels.byteLength)
    image.getContext('2d')!.putImageData(new ImageData(pixels, r.width, r.height), 0, 0)
  }

  private paintHeat(ctx: Ctx, frame: Frame, matrix: Matrix) {
    if (this.reviewActive) {
      const g = this.reviewGrid, raster = g?.raster
      if (!g || !raster) return
      ctx.save()
      ctx.transform(...matrix)
      ctx.imageSmoothingEnabled = g.mode !== 'coverage'
      ctx.drawImage(this.heatImage, g.x, g.y, raster.width * raster.size, raster.height * raster.size)
      ctx.restore()
      return
    }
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

  private player(player: PlayerFrame, frame: Frame, q: Point, direction: number) {
    const { ctx, layers, camera, art } = this
    const [x, y] = q
    const selected = this.follow === player.id
    const tint = color(side(player.team, frame.round))
    const r = clamp(Math.min(camera.width, camera.height * 1.45) / 66, 10.5, 15.5) + (selected ? 2 : 0)
    const name = player.agent ? art.agent(player.agent) : this.info.name(player.id)
    const portrait = player.agent && art.portraits.get(player.agent)
    const face = (radius: number) => {
      if (portrait) {
        ctx.save()
        ctx.beginPath(); ctx.arc(x, y, radius - 1.4, 0, TAU); ctx.clip()
        ctx.drawImage(portrait, x - radius, y - radius, radius * 2, radius * 2)
        ctx.restore()
      } else {
        disc(ctx, q, radius - 2, tint + '2d')
        text(ctx, name.slice(0, 2).toUpperCase(), x, y + 0.5, 10)
      }
    }
    ctx.save()
    if (player.deadAt !== undefined) {
      const radius = r * 0.84
      if (selected) ring(ctx, q, radius + 5, 1, '#fff', 1.5)
      disc(ctx, q, radius, '#101a24d9', tint + 'bb', 1.3)
      ctx.globalAlpha = selected ? 0.76 : 0.48
      face(radius)
      ctx.globalAlpha = 1
      const badge: Point = [x + radius * 0.76, y + radius * 0.68]
      disc(ctx, badge, 6.7, '#121820', tint)
      text(ctx, '×', ...badge, 12, '#ffeae5')
      ctx.restore()
      return radius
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
    face(r)
    if (layers.health) {
      if (player.hp !== undefined) ring(ctx, q, r + 3.6, player.hp / 100, player.hp < 40 ? '#ffc04a' : '#eaffff', 1.4)
      if (player.armor != null) text(ctx, String(Math.ceil(player.armor)), x + r + 7, y + 9, 10, '#a3d2ff')
    }
    const life = lifeStatus(player)
    const captions = [(layers.labels || selected && this.preset === 'watch') && name, life || layers.guns && this.info.equipped(player).name]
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
    return r
  }
}
