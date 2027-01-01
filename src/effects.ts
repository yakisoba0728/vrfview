import type { Board } from './board.js'
import { apply, clamp, distance, visible } from './geometry.js'
import type { Matrix } from './geometry.js'
import { t } from './i18n.js'
import { side } from './model.js'
import type { Point, ReplayEvent } from './model.js'
import { byInventory, slotKeys } from './names.js'
import { color, disc, enqueue, project, ring, TAU, text, textWidth, xyz } from './paint.js'
import type { Passes } from './paint.js'
import { lastAt, movementGap, positionAt, sampleAfter, upperBound } from './playback.js'
import type { Frame } from './playback.js'
import { resolveSpecRadius } from './spec-radius.js'
import { polyline } from './terrain.js'

const linger = 1200
type TrailIndex = { ends: { t: number, event: ReplayEvent }[], drops: ReplayEvent[] }
const trails = new WeakMap<ReplayEvent[], TrailIndex>()

function trailLayer(e: ReplayEvent) {
  if (!e.motion || e.emptyPatch || e.targeting) return
  if (e.summon) return 'summon'
  if (e.kind === 'drop') return 'spike'
  if (e.kind === 'ability' || e.kind === 'ultimate') return 'ability'
  if (e.kind === 'smoke' || e.kind === 'ground' || e.kind === 'trap' || e.kind === 'wall') return e.kind
  return
}

// Clip before stroking. A very long offscreen dash or hover loop must never
// cost work proportional to a bundle's world coordinates.
function clip(a: Point, b: Point, width: number, height: number): [Point, Point] | undefined {
  let lo = 0, hi = 1
  for (const axis of [0, 1]) {
    const limit = axis ? height : width
    const d = b[axis] - a[axis]
    if (!Number.isFinite(d)) return
    if (!d) {
      if (a[axis] < 0 || a[axis] > limit) return
      continue
    }
    const start = -a[axis] / d, end = (limit - a[axis]) / d
    lo = Math.max(lo, Math.min(start, end))
    hi = Math.min(hi, Math.max(start, end))
    if (lo >= hi) return
  }
  const at = (u: number): Point => [clamp(a[0] + (b[0] - a[0]) * u, 0, width),
    clamp(a[1] + (b[1] - a[1]) * u, 0, height)]
  return [lo ? at(lo) : a, hi < 1 ? at(hi) : b]
}

/** Project only elapsed segments. The next observation can contribute just
 * the fraction up to the current clock, never another vertex or hover point. */
function trail(board: Board, e: ReplayEvent, frame: Frame, m: Matrix, passes?: Passes) {
  const layer = trailLayer(e), a = e.motion
  if (!layer || !board.layers[layer] || !a || frame.t < e.t || layer === 'wall' && board.evidence?.replaces(e)) return
  const { ctx, camera: { width, height } } = board
  const now = Math.min(frame.t, e.end ?? frame.t), age = frame.t - now
  if (age >= linger) return
  const after = sampleAfter(a, now, 4)
  if (!after && !e.at) return
  // Keep a contiguous tail. Decimating by stride can connect two observations
  // across a discarded teleport or erase a sharp turn in a dense track.
  const initial = a[0] !== e.t && e.at ? -4 : 0
  const start = Math.max(initial, after - 512 * 4)
  const origin = start < 0 ? e.at : undefined
  let t = origin ? e.t : a[start]
  let x = origin ? origin[0] : a[start + 1], y = origin ? origin[1] : a[start + 2]
  let z = origin ? origin[2] : a[start + 3]
  let head = xyz(m, x, y, z), length = 0
  const launch = start === initial ? head : undefined
  const lines: [Point, Point][] = []
  const step = (i: number, partial = false) => {
    const dt = a[i] - t, dx = a[i + 1] - x, dy = a[i + 2] - y
    const dz = a[i + 3] - z
    const cm = Math.hypot(dx, dy, m.lift ? dz : 0)
    // Keep fast darts continuous, but break at portals and long observation gaps.
    const continuous = dt <= movementGap && (cm < 1600 || cm <= dt * 24)
    if (partial && !continuous) return
    const u = partial ? (now - t) / dt : 1
    x = partial ? x + dx * u : a[i + 1]
    y = partial ? y + dy * u : a[i + 2]
    z = partial ? z + dz * u : a[i + 3]
    t = a[i]
    const q = xyz(m, x, y, z)
    if (continuous && cm > 0) {
      length += cm * u
      const segment = clip(head, q, width, height)
      if (segment) lines.push(segment)
    }
    head = q
  }
  for (let i = start + 4; i < after; i += 4) step(i)
  // The Spike has a separate held-position marker, including while Wingman carries it.
  const held = e.kind === 'drop' ||
    e.summon && board.layers.spike && frame.spike?.carrierProxy && frame.spike.carrier === e.p
  if (!held && !board.reduceMotion && now > t && after < a.length && a[after] <= (e.end ?? Infinity)) {
    step(after, true)
  }
  if (length <= 30 || !lines.length) return head

  enqueue(passes?.quiet, () => {
    const player = frame.players.find(p => p.id === e.p)
    const tint = player?.team ? color(side(player.team, frame.round)) : layer === 'spike' ? '#ffdf8b' : '#cbdcff'
    const ended = e.end !== undefined && frame.t >= e.end
    ctx.save()
    ctx.globalAlpha = ended ? board.reduceMotion ? 0.45 : 1 - age / linger : 1
    ctx.beginPath()
    let previous: Point | undefined, offset = 0, marks = 0
    for (const [from, to] of lines) {
      if (from !== previous) { ctx.moveTo(...from); offset = 0 }
      ctx.lineTo(...to)
      previous = to
      const d = distance(from, to)
      for (; offset < d && marks < 128; offset += 20, marks++) {
        const u = offset / d
        board.hotspots.push({ event: e, q: [from[0] + u * (to[0] - from[0]), from[1] + u * (to[1] - from[1])] })
      }
      offset -= d
    }
    ctx.setLineDash([])
    ctx.lineWidth = 4; ctx.strokeStyle = '#0b1320bd'; ctx.stroke()
    if (!e.summon) ctx.setLineDash(e.estimate ? [2, 5] : [7, 5])
    ctx.lineWidth = e.summon ? 1.6 : 2; ctx.strokeStyle = tint; ctx.stroke()
    ctx.setLineDash([])
    if (launch && visible(board.camera, launch)) disc(ctx, launch, 2.6, tint, '#0b1320')
    if (ended && visible(board.camera, head)) {
      disc(ctx, head, 3.8, tint, '#0b1320', 1.5)
      board.hotspots.push({ event: e, q: head })
    } else if (e.projectile && !e.slot && previous === head) {
      // A flight can be located even without an identified skill.
      const [from] = lines[lines.length - 1]
      const angle = Math.atan2(head[1] - from[1], head[0] - from[0])
      const dx = Math.cos(angle), dy = Math.sin(angle)
      ctx.beginPath()
      ctx.moveTo(head[0] - 10 * dx - 5 * dy, head[1] - 10 * dy + 5 * dx)
      ctx.lineTo(...head)
      ctx.lineTo(head[0] - 10 * dx + 5 * dy, head[1] - 10 * dy - 5 * dx)
      ctx.stroke()
    }
    ctx.restore()
  })
  return head
}

type Multi = Map<string, number>
const targetKey = (e: ReplayEvent) => e.p + '/' + e.slot

/** Same-time multi-target confirmations coexist. They supersede only the
 * single selection from that caster and slot, never an unrelated cursor. */
export function latestTargets(events: ReplayEvent[]) {
  const latest: Multi = new Map()
  for (const e of events) if (e.targeting === 'multi') {
    const key = targetKey(e)
    latest.set(key, Math.max(latest.get(key) ?? -Infinity, e.t))
  }
  return latest
}

/** Combine only consecutive, disjoint cells from one event. Flushing before
 * an overlap preserves fill/stroke order, opacity and anti-aliased edges. */
function cells(board: Board, points: Point[], m: Matrix) {
  const { ctx, camera } = board, radius = camera.scale * 92
  const gapSquared = (2 * radius + 3) ** 2
  const batch: Point[] = []
  const flush = () => {
    if (!batch.length) return
    ctx.beginPath()
    for (const [x, y] of batch) {
      ctx.moveTo(x + radius, y)
      ctx.arc(x, y, radius, 0, TAU)
    }
    ctx.fillStyle = '#76cfdf69'; ctx.fill()
    ctx.lineWidth = 1; ctx.strokeStyle = '#acf6ff9f'; ctx.stroke()
    batch.length = 0
  }
  for (const p of points) {
    const q = apply(m, ...p)
    if (!visible(camera, q, radius + 2)) continue
    // Bounding the run also bounds neighbor probes on very large patches.
    if (batch.length === 64) flush()
    for (let i = batch.length - 1; i >= 0; i--) {
      const dx = batch[i][0] - q[0], dy = batch[i][1] - q[1]
      if (dx * dx + dy * dy <= gapSquared) { flush(); break }
    }
    batch.push(q)
  }
  flush()
}

// One path of staggered dots clipped to the measured shape. Bound work by
// the visible bounds and keep the phase attached to the moving shape.
function stipple({ ctx, camera }: Board, x: number, y: number, right: number, bottom: number) {
  right = Math.min(camera.width + 1, right)
  bottom = Math.min(camera.height + 1, bottom)
  if (x >= right || y >= bottom || right <= 0 || bottom <= 0) return
  const start = (x < 0 ? x % 10 : x) - 10
  const top = y < 0 ? y % 16 - 16 : y
  ctx.save()
  ctx.clip()
  ctx.beginPath()
  let shift = 0
  for (let v = top + 3; v < bottom; v += 8) {
    for (let u = start + shift; u < right; u += 10) ctx.rect(u, v, 1.5, 1.5)
    shift = 5 - shift
  }
  ctx.fillStyle = '#ffca847a'
  ctx.fill()
  ctx.restore()
}

function corners({ ctx }: Board, [x, y]: Point, radius: number) {
  const d = Math.max(6, radius * 0.78), length = Math.min(7, d / 2)
  ctx.save()
  ctx.setLineDash([])
  ctx.strokeStyle = '#ff98d7'
  ctx.lineWidth = 2
  ctx.beginPath()
  for (const i of [-1, 1]) for (const j of [-1, 1]) {
    ctx.moveTo(x + (d - length) * i, y + d * j)
    ctx.lineTo(x + d * i, y + d * j)
    ctx.lineTo(x + d * i, y + (d - length) * j)
  }
  ctx.stroke()
  ctx.restore()
}

/** Playback removes an effect at its observed close. Index the extra 2D
 * marks by round so a seek needs no previously rendered frames. */
export function drawEffects(board: Board, frame: Frame, m: Matrix, passes?: Passes) {
  const events = board.replay.events[frame.index]
  let index = trails.get(events)
  if (!index) {
    index = { ends: [], drops: [] }
    for (const event of events) {
      if (event.kind === 'drop') index.drops.push(event)
      if (event.end !== undefined && trailLayer(event)) index.ends.push({ t: event.end, event })
    }
    index.ends.sort((a, b) => a.t - b.t)
    trails.set(events, index)
  }
  const { ends, drops } = index
  enqueue(passes?.quiet, () => {
    const last = upperBound(ends, frame.t)
    for (let i = upperBound(ends, frame.t - linger); i < last; i++) trail(board, ends[i].event, frame, m)
    if (board.layers.spike && frame.spike?.status === 'dropped') {
      const drop = lastAt(drops, frame.t)
      if (drop && frame.t < (drop.end ?? Infinity)) trail(board, drop, frame, m)
    }
  })
  // Draw every line under every icon, including those on earlier placements.
  const { effects } = frame, { layers } = board
  const latest = layers.targeting ? latestTargets(effects) : undefined
  const heads: (Point | undefined)[] = []
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]
    if (e.motion && !(passes && e.kind === 'wall')) heads[i] = trail(board, e, frame, m, passes)
  }
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]
    if (!layers.targeting && e.targeting || !layers.cells && (e.kind === 'cells' || e.kind === 'patch')) continue
    // Delay both wall paths and their moving heads until the evidence pass
    // has recorded which linked traces were actually painted this frame.
    if (passes && e.kind === 'wall') passes.quiet.push(() => effect(board, e, frame, m, undefined, passes, latest))
    else effect(board, e, frame, m, heads[i] ?? null, passes, latest)
  }
}

function skillIcon(board: Board, event: ReplayEvent, frame: Frame, point: Point, size: number, tint: string,
                   badge = false, passes?: Passes) {
  if (!visible(board.camera, point, badge ? 50 : size / 2 + 5)) return false
  if (!badge) board.hotspots.push({ q: point, event })
  if (!board.layers.ability) return false
  const caster = event.kind === 'blind' && !event.target ? undefined : frame.players.find(p => p.id === event.p)
  const skill = board.art.skill(event, caster?.agent)
  const slot = skill?.slot ?? (event.kind === 'ultimate' ? 'Ultimate' : byInventory[event.slot ?? -1])
  if (!skill?.image && !slot) return false
  const { ctx } = board
  const [x, y] = point
  let center = badge ? ([[x + 35, y - 14], [x - 35, y - 14], [x + 36, y + 5],
    [x - 36, y + 5], [x, y - 36]] as Point[]).find(q => board.labels.reserve(q, size + 8, size + 8)) : point
  if (!center) return false
  if (!badge && (passes || event.kind === 'cells' || event.kind === 'patch') &&
      !board.labels.reserve(center, size + 8, size + 8)) {
    if (event !== board.selectedEvent) return false
    // Keep a selected placement identifiable even when a face occupies its center.
    const at = board.labels.site(point, size + 8, size + 8)
    if (!at) return false
    center = at
    board.hotspots.push({ q: at, event })
    enqueue(passes?.connection, () => {
      ctx.beginPath()
      ctx.moveTo(...point); ctx.lineTo(...at)
      ctx.lineWidth = 1; ctx.strokeStyle = tint; ctx.stroke()
    })
  }
  const [u, v] = center
  const alpha = ctx.globalAlpha
  enqueue(passes?.badges, () => {
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.setLineDash([])
    const team = caster && side(caster.team, frame.round)
    disc(ctx, center, size / 2 + 3, '#111a25ee', team && team !== 'unknown' ? color(team) : tint, 1.8)
    if (skill?.image) ctx.drawImage(skill.image, u - size / 2, v - size / 2, size, size)
    else if (slot) text(ctx, slotKeys[slot], u, v, 11)
    ctx.restore()
  })
  if (badge) board.hotspots.push({ q: center, event })
  return true
}

export function effect(board: Board, e: ReplayEvent, frame: Frame, m: Matrix,
                       head: Point | null | undefined = e.motion && trail(board, e, frame, m),
                       passes?: Passes, latest?: Multi) {
  if (e.emptyPatch || frame.t < e.t || e.kind === 'wall' && board.evidence?.replaces(e)) return
  const { ctx, layers, camera } = board
  if (e.end !== undefined && frame.t >= e.end) return
  const icon = (point: Point, size: number, tint: string, badge = false) =>
    skillIcon(board, e, frame, point, size, tint, badge, passes)
  const position = positionAt(e, frame.t)
  if (e.kind === 'wall' && e.times && frame.t < e.times[0] && !e.segments &&
      (!position || position[0] === e.points?.[0][0] && position[1] === e.points[0][1])) return
  const q = head ?? (position && project(m, position))
  if (e.targeting) {
    if (!layers.targeting || !q || !position) return
    const cursor = e.targeting === 'cursor'
    if (cursor && board.art.map && !board.custom) {
      const uv = project(board.art.map.transform, position)
      if (uv.some(v => v < 0 || v > 1)) return
    }
    if (!cursor) {
      const confirmed = (latest ?? latestTargets(frame.effects)).get(targetKey(e))
      if (confirmed !== undefined && (confirmed > e.t || confirmed === e.t && e.targeting === 'single')) return
    }
    const player = frame.players.find(p => p.id === e.p)
    const tint = color(side(player?.team, frame.round))
    const points = e.points?.length ? e.points.map(([x, y]) => apply(m, x, y)) : [q]
    ctx.save()
    if (cursor) { ctx.setLineDash([3, 3]); ctx.globalAlpha = 0.75 }
    const pulse = board.reduceMotion ? 0 : (frame.t - e.t) / 750
    for (const point of points) {
      if (!visible(camera, point, 30)) continue
      if (!cursor) ctx.globalAlpha = clamp(1 - pulse, 0, 1)
      ring(ctx, point, cursor ? 13 : 14 + pulse * 14, 1, tint, cursor ? 1.5 : 2)
      if (!cursor) ctx.globalAlpha = 1
      if (!icon(point, cursor ? 11 : 15, tint)) disc(ctx, point, 4, tint, '#091018')
    }
    ctx.restore()
    return
  }
  if (e.summon) {
    if (!q || !position || !layers.summon) return
    const player = frame.players.find(p => p.id === e.p)
    const spike = frame.spike, agent = e.effectAgent ?? player?.agent
    // Native and Parquet projections use different casing for this codename.
    if (layers.spike && spike?.carrierProxy === 'Wingman' && spike.at && e.p && spike.carrier === e.p &&
        (agent === 'AggroBot' || agent === 'Aggrobot') && e.slot === 4 &&
        spike.at.every((x, i) => x === position[i])) return
    const range = resolveSpecRadius(e, board.replay?.data, player?.agent)
    if (!visible(camera, q, Math.max(15, (range?.radius ?? 0) * camera.scale + 2))) return
    if (range) {
      ctx.save()
      if (range.source !== 'measured') ctx.setLineDash([5, 3])
      ring(ctx, q, range.radius * camera.scale, 1, color(side(player?.team, frame.round)) + '90', 1.4)
      ctx.restore()
    }
    if (visible(camera, q, 14) && !icon(q, 16, '#cbdcff')) disc(ctx, q, 4, '#cbdcff', '#161e2c')
    return
  }
  if (e.kind === 'ability' && e.motion) {
    if (!layers.ability || !q || !visible(camera, q, 12)) return
    if (!icon(q, 14, '#cbdcff')) disc(ctx, q, 4, '#cbdcff', '#161e2c')
    return
  }
  if (e.kind === 'ultimate' || e.kind === 'blind' || e.kind === 'ability') {
    if (e.kind === 'blind' && (!layers.players || !layers.blind)) return
    const player = frame.players.find(p => p.id === (e.kind === 'blind' ? e.target ?? e.p : e.p))
    const pose = player?.pose && xyz(m, player.pose.x, player.pose.y, player.pose.z)
    const location = e.kind === 'blind' ? pose ?? q : q ?? pose
    const isUlt = e.kind === 'ultimate' || e.slot === 9
    if (e.kind === 'ability' && isUlt && player?.ultimateActive) return
    if (location) icon(location, 17, isUlt ? '#ffdf8b' : '#e5eeff', true)
    return
  }
  const duration = e.end === undefined ? undefined : e.end - e.t
  const remaining = e.end === undefined ? undefined : e.end - frame.t
  ctx.save()
  const elapsed = frame.t - e.t
  const fade = e.fadeAt !== undefined && e.end !== undefined ? Math.max(1, e.end - e.fadeAt) : 360
  if (!board.reduceMotion) ctx.globalAlpha = clamp(Math.min(0.4 + elapsed / 400, (remaining ?? (750 - elapsed)) / fade), 0, 1)
  const size = resolveSpecRadius(e, board.replay?.data)
  const extent = size?.radius
  if (q && !e.points && extent && !visible(camera, q, extent * camera.scale + 6)) { ctx.restore(); return }
  if (size && size.source !== 'measured') { ctx.lineCap = 'butt'; ctx.setLineDash([5, 3]) }
  if (e.kind === 'trap' && layers.trap && e.points?.length === 2) {
    const [a, b] = e.points.map(pt => apply(m, ...pt))
    ctx.beginPath(); polyline(ctx, [a, b])
    ctx.strokeStyle = '#141623'; ctx.lineWidth = 4; ctx.stroke()
    ctx.strokeStyle = '#ff98d7'; ctx.lineWidth = 1.8; ctx.stroke()
    for (const pt of [a, b]) { disc(ctx, pt, 3, '#ff98d7', '#141623'); corners(board, pt, 7) }
    icon([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 14, '#ff98d7')
  } else if (q && !extent && (e.kind === 'smoke' || e.kind === 'ground' || e.kind === 'trap') && layers[e.kind]) {
    // Only a position is known. Keep this locator the same size at every zoom.
    const tint = e.kind === 'smoke' ? '#bdc6ff' : e.kind === 'trap' ? '#ff98d7' : '#ff9855'
    ctx.setLineDash([4, 3])
    ring(ctx, q, 14, 1, tint, 1.6)
    icon(q, 15, tint)
    if (e.kind === 'trap') corners(board, q, 14)
  } else if (e.kind === 'smoke' && layers.smoke && q && extent) {
    const radius = extent * camera.scale
    const g = ctx.createRadialGradient(...q, 0, ...q, radius)
    g.addColorStop(0, '#90a7e82e'); g.addColorStop(0.86, '#94a6ef40'); g.addColorStop(1, '#818dd992')
    disc(ctx, q, radius, g, '#bdcbffdc', 1.7)
    ctx.setLineDash([])
    if (camera.orbit) camera.orbit.sphere(ctx, q, radius)
    else {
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
    }
    if (duration && remaining) ring(ctx, q, radius + 4, remaining / duration, '#d4d9ff', 1.6)
    const badge = icon(q, clamp(radius * 0.95, 14, 22), '#bdc6ff')
    if (remaining && radius > 14 && visible(camera, q, 25)) {
      const timer = t('seconds', Math.ceil(remaining / 1000)), alpha = ctx.globalAlpha
      const point: Point = [q[0], q[1] + (badge ? 25 : 0)]
      if (board.labels.reserve(point, textWidth(ctx, timer, 10.5), 15)) enqueue(passes?.captions, () => {
        ctx.save(); ctx.globalAlpha = alpha
        text(ctx, timer, ...point, 10.5, '#f1f2ff')
        ctx.restore()
      })
    }
  } else if (q && extent && ((e.kind === 'ground' && layers.ground) || (e.kind === 'trap' && layers.trap))) {
    const trap = e.kind === 'trap'
    const radius = extent * camera.scale
    const tint = trap ? '#ff98d7' : '#ff9855'
    // The outer radius can cross solid cover. Leave the interior to recorded cells.
    disc(ctx, q, radius, tint + (trap ? '17' : size.source === 'measured' ? '0c' : '28'), tint, 1.5)
    ctx.setLineDash([])
    if (trap) corners(board, q, radius)
    else if (size.source === 'measured' && !e.estimate) stipple(board, q[0] - radius, q[1] - radius, q[0] + radius, q[1] + radius)
    if (duration && remaining) ring(ctx, q, radius + 3, remaining / duration, tint, 1.4)
    icon(q, clamp(radius * 1.25, 13, 20), tint)
  } else if (e.kind === 'wall' && layers.wall) {
    const base = (pt: Point) => position ? xyz(m, ...pt, position[2]) : apply(m, ...pt)
    const points = e.points?.filter((_, i) => !e.times || e.times[i] <= frame.t).map(base)
    const segments = e.segments?.filter(s => s.t <= frame.t && (s.end === undefined || frame.t < s.end))
    const lines = segments?.map(s => s.points.map(base)) ?? (points?.length ? [points] : [])
    for (const line of lines) {
      if (!e.wallPath && !e.estimate) camera.orbit?.wall(ctx, line, camera.scale)
      ctx.beginPath(); polyline(ctx, line)
      if (e.wallPath) ctx.setLineDash(e.wallPath === 'planned' ? [6, 5] : [3, 4])
      ctx.strokeStyle = '#72edd2a6'; ctx.lineWidth = segments ? clamp(150 * camera.scale, 2.5, 30) : e.wallPath ? 3 : 7; ctx.stroke()
      if (e.estimate && !e.wallPath) ctx.setLineDash([4, 3])
      ctx.strokeStyle = '#e0fff5'; ctx.lineWidth = 1.5; ctx.stroke()
      ctx.setLineDash([])
    }
    if (!lines.length && q && !segments) disc(ctx, q, 5, '#80f0d9', '#fff')
    const middle = lines[Math.floor(lines.length / 2)]
    const center: Point | undefined = segments || middle?.length === 2 ? middle && [(middle[0][0] + middle[1][0]) / 2,
      (middle[0][1] + middle[1][1]) / 2] : points?.[Math.floor(points.length / 2)] ?? q
    if (center) icon(center, 16, '#72edd2')
  } else if (e.kind === 'patch' && e.points && layers.cells) {
    const points = e.points.map(v => apply(m, ...v))
    ctx.beginPath(); polyline(ctx, points, true)
    ctx.fillStyle = '#ff8e365c'; ctx.fill()
    ctx.lineWidth = 0.75; ctx.strokeStyle = '#ffb25c99'; ctx.stroke()
    if (e.active && !e.estimate && points.length >= 3) {
      let [x, y] = points[0], right = x, bottom = y
      for (const [a, b] of points) {
        x = Math.min(x, a); y = Math.min(y, b)
        right = Math.max(right, a); bottom = Math.max(bottom, b)
      }
      stipple(board, x, y, right, bottom)
    }
  } else if (e.kind === 'cells' && layers.cells) cells(board, e.points ?? [], m)
  if (e.points?.length && (e.kind === 'patch' || e.kind === 'cells') && layers.cells) {
    const center: Point = [0, 0]
    for (const p of e.points) { center[0] += p[0] / e.points.length; center[1] += p[1] / e.points.length }
    icon(apply(m, ...center), 15, '#ffb25c')
  }
  ctx.restore()
}
