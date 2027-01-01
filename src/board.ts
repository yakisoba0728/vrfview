import type { HeatGrid, Trade } from './coaching/index.js'
import type { EvidenceLayer } from './review/overlay.js'
import { Art } from './assets.js'
import type { ImageLayer } from './assets.js'
import { Descriptions, join, lifeStatus } from './descriptions.js'
import { Sketch } from './drawing.js'
import { apply, boundsOf, Camera, clamp, distance, imageBounds, transform, visible } from './geometry.js'
import type { Matrix } from './geometry.js'
import { displayOptions, language, t } from './i18n.js'
import { Labels } from './labels.js'
import { callouts } from './callouts.js'
import { drawEffects } from './effects.js'
import { combat, drawSpike } from './markers.js'
import { color, cone, disc, heading, Passes, project, ring, sideCue, TAU, text, textWidth, xyz } from './paint.js'
import type { Ctx } from './paint.js'
import { side } from './model.js'
import type { Point, ReplayEvent, Side } from './model.js'
import { angleDelta, Replay } from './playback.js'
import { fullTrail, Trail } from './trails.js'
import type { Frame, Heat, PlayerFrame, Pose } from './playback.js'
import { Terrain, polyline } from './terrain.js'

export type Layer = keyof typeof displayOptions | 'heat'
const optional = new Set<Layer>(['grid', 'guns', 'heat', 'health', 'height', 'labels', 'cones', 'shots', 'damage', 'cells', 'targeting'])
export const defaultLayers = () => Object.fromEntries([...Object.keys(displayOptions), 'heat'].map(k =>
  [k, !optional.has(k as Layer)])) as Record<Layer, boolean>

export type Target = { p: number, q: Point, radius: number, death?: ReplayEvent, pose?: Pose }

type Face = { player: PlayerFrame, q: Point, r: number, role: Side, name: string, direction: number,
  selected: boolean, priority: boolean }

export function nearby(targets: Target[], point: Point, selected?: number, touch = false) {
  return targets.filter(t => distance(t.q, point) <= Math.max(t.radius, touch ? 22 : 16)).sort((a, b) =>
    distance(a.q, point) - distance(b.q, point) || Number(b.p === selected) - Number(a.p === selected) ||
    Number(!!a.death) - Number(!!b.death) || a.p - b.p)
}

export class Board {
  pro?: import('./pro-overlay.js').Overlay
  readonly terrain: Terrain
  readonly camera: Camera
  readonly sketch = new Sketch()
  layers = defaultLayers()
  preset: 'watch' | 'analyze' | 'custom' = 'watch'
  private motion = matchMedia('(prefers-reduced-motion: reduce)')
  get reduceMotion() { return this.motion.matches }
  heat: Heat = { mode: 'positions', who: 'all', all: false }
  trail = 0
  private trails = new Map<number, Trail>()
  readonly info: Descriptions
  follow?: number
  selectedEvent?: ReplayEvent
  spotlight?: ReplayEvent
  hideResults = false
  art = new Art()
  custom?: ImageLayer
  private background = document.createElement('canvas')
  private redraw = true
  private penScene?: unknown[]
  private previousIndex = -1
  private heatImage = document.createElement('canvas')
  reviewGrid?: HeatGrid
  fightGuide?: { event: ReplayEvent, fight: Trade['fight'] }
  private lastMatrix?: Matrix
  private pixelRatio = 1
  readonly ctx: Ctx
  private hitTargets: Target[] = []
  get targets(): readonly Target[] { return this.hitTargets }
  reticle?: Point
  private travel?: { start: number, zoom: number, from: Point }
  readonly overlays: HTMLElement[]
  hotspots: { q: Point, title?: string, event?: ReplayEvent }[] = []
  labels!: Labels
  private fitted?: ImageLayer

  constructor(readonly canvas: HTMLCanvasElement, readonly replay: Replay, readonly evidence?: EvidenceLayer) {
    this.info = new Descriptions(this)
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
    this.canvas.width = Math.round(width * this.pixelRatio)
    this.canvas.height = Math.round(height * this.pixelRatio)
    this.invalidate()
  }
  invalidate() { this.redraw = true }
  dispose() {
    this.art.dispose()
    this.evidence?.clear()
    this.trails.clear()
    this.penScene = undefined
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
      Math.round(angleDelta(0, pose.pitch))), pose && (this.layers.height || this.camera.orbit) &&
      t('relativeZ', ((pose.z - this.terrain.middleZ) / 100).toFixed(1)))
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
    if (this.camera.orbit) return this.camera.orbit.turn(dx, dy)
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

  /** Reuse the existing terrain surface while following at fixed scale.
   * Only the static floor gets a border. Heat, evidence and player positions
   * keep the exact camera transform. Pausing always restores direct geometry. */
  private backdrop(index: number, m: Matrix, running: boolean) {
    const { camera, canvas, ctx, background, layers, lastMatrix: prior } = this
    const rx = canvas.width / camera.width, ry = canvas.height / camera.height
    const image = layers.image ? this.custom ?? this.art.map : undefined
    const follow = running && this.follow !== undefined
    let pad = 0
    if (follow && !camera.orbit && !this.travel && !image && !layers.grid && layers.corridors && this.pixelRatio <= 2) {
      const p = Math.round(128 * this.pixelRatio)
      if (2 * p * (canvas.width + canvas.height + 2 * p) * 4 <= 8 * 1024 * 1024) pad = p
    }
    if (follow && !pad) {
      // Unstable scales, artwork and high DPR would require a large copy
      // every frame. Paint this moving view directly and leave no cached heat.
      this.redraw = true
      ctx.setTransform(rx, 0, 0, ry, 0, 0)
      ctx.save()
      ctx.lineCap = 'butt'
      this.terrain.draw(ctx, camera, image, layers.grid, layers.corridors)
      ctx.restore()
      if (layers.heat) this.paintHeat(ctx, m)
      return
    }
    const width = canvas.width + 2 * pad, height = canvas.height + 2 * pad
    const resize = background.width !== width || background.height !== height
    let dx = prior ? (m[4] - prior[4]) * rx : 0, dy = prior ? (m[5] - prior[5]) * ry : 0
    if (this.redraw || resize || this.previousIndex !== index || !prior ||
        m[0] !== prior[0] || m[1] !== prior[1] || m[2] !== prior[2] || m[3] !== prior[3] ||
        Math.abs(dx) > pad || Math.abs(dy) > pad) {
      if (resize) { background.width = width; background.height = height }
      const bg = background.getContext('2d', { alpha: false })!
      bg.setTransform(rx, 0, 0, ry, 0, 0)
      this.terrain.draw(bg, pad ? camera.padded(pad / rx, pad / ry) : camera, image, layers.grid, layers.corridors)
      if (!pad && layers.heat) this.paintHeat(bg, m)
      this.redraw = false
      this.lastMatrix = m
      this.previousIndex = index
      dx = dy = 0
    }
    ctx.resetTransform()
    ctx.drawImage(background, dx - pad, dy - pad)
    ctx.scale(rx, ry)
    if (pad && layers.heat) this.paintHeat(ctx, m)
  }

  draw(frame: Frame, now: number, running = false) {
    // Some display changes land between the media query and the next paint.
    if (Math.min(3, window.devicePixelRatio || 1) !== this.pixelRatio) this.resize()
    const { camera, ctx, layers } = this
    const official = layers.image && !this.custom ? this.art.map : undefined
    if (this.fitted !== official) {
      this.fitted = official
      this.redraw = true
      camera.fit(official && imageBounds(official.transform))
    }
    this.track(frame, now)
    const matrix = camera.matrix, evidence = this.evidence
    // While a pen moves on a paused map the existing background can hold the
    // complete scene below all ink. Replay data is immutable at a fixed time.
    // Include position-only HUD changes and all transient visual selections.
    const key = !running && !this.travel && !this.reticle && layers.drawings && this.sketch.penActive &&
      this.art.status !== 'loading' && document.fonts.status === 'loaded' ?
      [frame.t, frame.index, ...matrix, this.follow, this.selectedEvent, this.spotlight,
        this.fightGuide, this.hideResults, this.reviewGrid, this.trail, this.art, this.custom, this.preset, this.reduceMotion,
        evidence?.selected, evidence?.vertex, evidence?.points, evidence?.paths, evidence?.paused,
        color('attack'), language, document.fonts.ready,
        ...Object.values(layers)] : undefined
    const labels = new Labels(camera.width, camera.height)
    const origin = this.canvas.getBoundingClientRect()
    for (const element of this.overlays) {
      if (element.hidden) continue
      const r = element.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const x = r.x - origin.x, y = r.y - origin.y
      key?.push(x, y, r.width, r.height)
      labels.block(x + r.width / 2, y + r.height / 2, r.width, r.height)
    }
    const prior = this.penScene
    if (prior && (!key || key.length !== prior.length || key.some((v, i) => v !== prior[i]))) this.redraw = true
    const reuse = prior && !this.redraw
    this.penScene = key
    this.backdrop(frame.index, matrix, running)
    if (reuse) { this.sketch.draw(ctx, matrix, frame.index); return }
    ctx.lineJoin = ctx.lineCap = 'round'
    this.hitTargets = []
    this.hotspots = []
    this.labels = labels
    const marked = this.fightGuide?.event ??
      (this.selectedEvent?.kind === 'kill' && this.selectedEvent.t === frame.t ? this.selectedEvent : this.spotlight)
    this.pro?.draw(this, frame, matrix)
    const passes = new Passes()
    const players = layers.players ? frame.players.filter(p => p.death ? layers.dead && p.deathPosition : p.pose) : []
    const faces: Face[] = []
    const size = clamp(Math.min(camera.width, camera.height * 1.45) / 66, 10.5, 15.5)
    for (const player of players) {
      const { pose, deathPosition, deadAt, id, team } = player
      const q = deathPosition ? project(matrix, deathPosition) : xyz(matrix, pose!.x, pose!.y, pose!.z)
      const selected = id === this.follow, role = side(team, frame.round)
      const direction = pose ? heading(matrix, pose.yaw) : 0
      if (id !== this.fightGuide?.event.p && deadAt === undefined && player.temporary !== 'down' &&
          !this.pro?.sight && (layers.cones || this.preset === 'watch' && selected)) {
        const radius = selected ? clamp(camera.scale * 1580, 55, 165) : clamp(camera.scale * 1100, 36, 105)
        if (visible(camera, q, radius + 1)) passes.quiet.push(() => cone(ctx, q, direction, radius, color(role)))
      }
      if (!visible(camera, q, 32)) continue
      if (camera.orbit && !player.death && pose)
        camera.orbit.pillar(ctx, q, apply(matrix, pose.x, pose.y)[1], color(role))
      const r = (size + (selected ? 2 : 0)) * (deadAt === undefined ? 1 : 0.84)
      const name = player.agent ? this.art.agent(player.agent) : this.info.name(id)
      const face = { player, q, r, role, name, direction, selected, priority: selected || id === marked?.p || id === marked?.target }
      faces.push(face)
      this.blockFace(face)
    }
    // Physical faces and HUD cannot move. The selected fight, Spike and
    // followed player get first choice of all remaining label positions.
    if (marked) combat(this, marked, frame, matrix, passes)
    if (layers.spike) drawSpike(this, frame, matrix, passes)
    for (const face of faces) if (face.priority) this.caption(face, passes)
    if (layers.markers && !official) this.terrain.annotations(ctx, matrix, camera.scale, this.labels)
    drawEffects(this, frame, matrix, passes)
    if (this.trail > 0 && layers.players) {
      for (const p of players) this.trace(frame, p, matrix)
    } else this.trails.clear()
    this.evidence?.draw(this, frame, matrix, passes)
    for (const draw of passes.quiet) draw()
    for (const e of frame.flashes) if (e !== marked) combat(this, e, frame, matrix, passes)
    for (const draw of passes.connection) draw()
    for (const draw of passes.badges) draw()

    // A followed ghost must not obscure a living player at the same point.
    faces.sort((a, b) => Number(!!b.player.death) - Number(!!a.player.death) ||
      Number(a.priority) - Number(b.priority) || Number(a.selected) - Number(b.selected) || (camera.orbit ? a.q[1] - b.q[1] : 0))
    for (const face of faces) {
      this.player(face)
      const { player: p, q, r } = face
      this.hitTargets.push({ p: p.id, q, radius: r + 5, death: p.death, pose: p.pose })
      if (!face.priority) this.caption(face, passes)
    }
    for (const draw of passes.foreground) draw()
    if (official && layers.callouts) callouts(this, matrix)
    for (const draw of passes.captions) draw()
    if (this.reticle) this.highlight(apply(matrix, ...this.reticle))
    if (key) {
      const bg = this.background.getContext('2d')!
      bg.resetTransform()
      bg.drawImage(this.canvas, 0, 0)
    }
    if (layers.drawings) this.sketch.draw(ctx, matrix, frame.index)
  }

  private blockFace({ player, q: [x, y], r, direction, selected }: Face) {
    const dead = !!player.death
    this.labels.block(x, y, (r + (selected ? dead ? 6 : 10 : 4)) * 2)
    if (dead) {
      this.labels.block(x + r * .76, y + r * .68, 15)
      return
    }
    this.labels.block(x + (r + 5) * Math.cos(direction), y + (r + 5) * Math.sin(direction), 12)
    if (this.layers.health && player.armor != null)
      this.labels.block(x + r + 7, y + 9, textWidth(this.ctx, String(Math.ceil(player.armor)), 10), 14)
    if ((this.layers.height || this.camera.orbit) && Math.abs(player.pose!.z - this.terrain.middleZ) > 150) this.labels.block(x + r + 8, y, 16)
    if (this.layers.spike && player.carrier) this.labels.block(x - r - 4, y - r, 20)
  }

  private caption({ player, q: [x, y], name, role, r, priority }: Face, passes: Passes) {
    const { ctx, layers } = this
    if (player.death && !priority) return
    const label = layers.labels || priority && this.preset === 'watch'
    const captions = [label && (player.death ? name + ' ×' : name),
      !player.death && (lifeStatus(player) || layers.guns && this.info.equipped(player).name)]
      .filter((v): v is string => !!v)
    if (!captions.length) return
    const width = Math.max(...captions.map((c, i) => textWidth(ctx, c, i ? 10 : 11.5))) + 4
    const height = 16 * captions.length, dy = Math.max(24, r + 13) + height / 2
    const positions: Point[] = [[x, y + dy], [x, y - dy]]
    const labelAt = positions.find(q => this.labels.reserve(q, width, height)) ??
      (priority && this.labels.site([x, y], width, height, 96))
    if (!labelAt) return
    passes.captions.push(() => captions.forEach((caption, i) => text(ctx, caption, labelAt[0],
      labelAt[1] - height / 2 + i * 16 + 8, i ? 10 : 11.5, i ? color(role) : '#fff')))
  }

  private highlight([x, y]: Point) {
    const { ctx } = this
    ctx.save()
    ctx.beginPath()
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
      ctx.moveTo(x + dx * 16, y + dy * 26)
      ctx.lineTo(x + dx * 26, y + dy * 26)
      ctx.lineTo(x + dx * 26, y + dy * 16)
    }
    ctx.lineWidth = 5; ctx.strokeStyle = '#050c15'; ctx.stroke()
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke()
    ctx.restore()
  }

  private trace({ round, t }: Frame, p: PlayerFrame, matrix: Matrix) {
    const samples = this.replay.tracks.get(p.id)
    if (!samples) return
    const end = Math.min(p.deadAt ?? t, t)
    const full = this.trail === fullTrail
    const start = Math.max(full ? round.start : t - this.trail * 1000, this.replay.motionBounds(p.id, end, round)[0])
    if (start >= end) return
    const { ctx } = this
    ctx.beginPath()
    let trail = this.trails.get(p.id)
    if (!trail) this.trails.set(p.id, trail = new Trail(samples))
    trail.draw(ctx, matrix, start, end, this.pixelRatio, full)
    ctx.lineWidth = 2
    ctx.strokeStyle = color(side(p.team, round)) + '91'
    ctx.stroke()
  }

  /** The engine loans one grid. Release it before another query reuses its storage. */
  setReview(grid?: HeatGrid) {
    if (!grid?.raster && !this.reviewGrid?.raster) {
      this.reviewGrid = grid
      return
    }
    this.reviewGrid = grid
    this.invalidate()
    const r = grid?.raster, image = this.heatImage
    if (!r) { image.width = image.height = 0; return }
    image.width = r.width
    image.height = r.height
    const pixels = new Uint8ClampedArray(r.pixels.buffer as ArrayBuffer, r.pixels.byteOffset, r.pixels.byteLength)
    image.getContext('2d')!.putImageData(new ImageData(pixels, r.width, r.height), 0, 0)
  }

  private paintHeat(ctx: Ctx, matrix: Matrix) {
    const g = this.reviewGrid, raster = g?.raster
    if (!g || !raster) return
    ctx.save()
    transform(ctx, matrix)
    ctx.imageSmoothingEnabled = g.mode !== 'coverage'
    ctx.drawImage(this.heatImage, g.x, g.y, raster.width * raster.size, raster.height * raster.size)
    ctx.restore()
  }

  private player({ player, q, r, direction, selected, role, name }: Face) {
    const { ctx, layers, art } = this
    const [x, y] = q
    const tint = color(role)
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
      const radius = r
      if (selected) ring(ctx, q, radius + 5, 1, '#fff', 1.5)
      disc(ctx, q, radius, '#101a24d9', tint + 'bb', 1.3)
      ctx.globalAlpha = selected ? 0.76 : 0.48
      face(radius)
      ctx.globalAlpha = 1
      const badge: Point = [x + radius * 0.76, y + radius * 0.68]
      disc(ctx, badge, 6.7, '#121820', tint)
      text(ctx, '×', ...badge, 12, '#ffeae5')
      sideCue(ctx, role, [x + r * .76, y - r * .76], 4)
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
    face(r)
    if (layers.health) {
      if (player.hp !== undefined) ring(ctx, q, r + 3.6, player.hp / 100, player.hp < 40 ? '#ffc04a' : '#eaffff', 1.4)
      if (player.armor != null) text(ctx, String(Math.ceil(player.armor)), x + r + 7, y + 9, 10, '#a3d2ff')
    }
    sideCue(ctx, role, [x + r * .76, y - r * .76], 4.4)
    if ((layers.height || this.camera.orbit) && Math.abs(player.pose!.z - this.terrain.middleZ) > 150) {
      const high = player.pose!.z > this.terrain.middleZ
      text(ctx, high ? '↑' : '↓', x + r + 8, y, 13, high ? '#ffdb85' : '#91d5ff')
    }
    if (layers.spike && player.carrier) {
      const p: Point = [x - r - 4, y - r]
      disc(ctx, p, 9, '#211c0e', '#ffdf7e')
      if (art.spike) ctx.drawImage(art.spike, p[0] - 6, p[1] - 6, 12, 12)
      else text(ctx, 'S', ...p, 10, '#ffe894')
    }
    ctx.restore()
  }
}
