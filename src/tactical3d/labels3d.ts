/** CSS-pixel HUD layout. The View shape matches the WebGL camera without a DOM or renderer dependency. */
import classes from '../classes.js'
import { sub } from '../calibration/spatial.js'
import { clamp } from '../geometry.js'
import { Labels } from '../labels.js'
import type { Rect } from '../labels.js'
import type { Point, Team, Vec } from '../model.js'
import { labelFor } from '../names.js'
import type { Frame } from '../playback.js'
import type { Spike } from '../spike.js'
import type { EffectAnchor } from './abilities3d.js'
import { playerPoint } from './anchors.js'
import { teamColor } from './combat.js'
import { tint } from './mesh.js'
import type { Color } from './mesh.js'
import type { SiteBeacon } from './volumes.js'

export type View = {
  eye: Vec, forward: Vec, right: Vec, up: Vec, matrix: readonly number[], width: number, height: number, focal: number
}
export type LabelData =
  | { type: 'player', id: number, team: Team | null, agent?: string, hp?: number, weapon?: string,
      carrier: boolean, flashed: boolean, dead: boolean, down: boolean }
  | { type: 'ability', kind: EffectAnchor['kind'], remainingMs: number, source: EffectAnchor['radiusSource'], index: number }
  | { type: 'site', site: SiteBeacon['site'] }
  | { type: 'spike', status: Spike['status'], remainingMs?: number }
export type LabelAnchor = Rect & {
  data: LabelData
  at: Vec
  anchor: Point
  color: Color
  scale: number
  distanceM: number
}
export type LabelOptions = {
  originCm?: number
  selected?: number
  pov?: number
  reserved?: readonly Rect[]
  lang?: 'en' | 'ko'
  showDead?: boolean
  compact?: boolean
  siteReferences?: readonly SiteBeacon[]
}
type Candidates = { beacons?: SiteBeacon[], anchors?: EffectAnchor[], spike?: { core: Vec, status: Spike['status'] } }
type Pending = LabelAnchor & { priority: number }

const agents = new Set(classes.agentNames.map(a => a[0]))
const weapons = new Set([...Object.values(classes.weapons).map(v => labelFor('weapons', v)), 'Unarmed', 'Defuser'])

function publicName(group: 'agents' | 'weapons', value?: string | null, lang?: 'ko' | 'en') {
  if (!value) return
  const name = labelFor(group, value)
  return (group === 'agents' ? agents : weapons).has(name) ? labelFor(group, name, lang) : undefined
}

/** Column-major homogeneous coordinates, including near and far clipping before perspective division. */
export function project(view: View, [x, y, z]: Vec): Point | undefined {
  const m = view.matrix
  const w = m[3] * x + m[7] * y + m[11] * z + m[15]
  if (!(w > 0 && Number.isFinite(w))) return
  const u = m[0] * x + m[4] * y + m[8] * z + m[12]
  const v = m[1] * x + m[5] * y + m[9] * z + m[13]
  const depth = m[2] * x + m[6] * y + m[10] * z + m[14]
  if (!(Math.max(Math.abs(u), Math.abs(v), Math.abs(depth)) <= w)) return
  return [(1 + u / w) * view.width / 2, (1 - v / w) * view.height / 2]
}

/** Keep the original projected anchor for connector lines, even when its badge has to move. */
export function layoutLabels(view: View, frame: Frame, candidates: Candidates = {}, options: LabelOptions = {}): LabelAnchor[] {
  const { width, height } = view
  if (width <= 0 || height <= 0) return []
  const pending: Pending[] = [], slots = new Labels(width, height)
  for (const blocked of options.reserved ?? []) slots.block(blocked.x, blocked.y, blocked.w, blocked.h)
  function queue(data: LabelData, at: Vec, color: Color, priority: number, w: number, h: number) {
    const anchor = project(view, at)
    if (!anchor) return
    const distanceM = Math.hypot(...sub(at, view.eye))
    const scale = clamp(0.74 + view.focal / (80 * Math.max(1, distanceM)), 0.76, 1.16)
    w = Math.ceil(w * scale)
    h = Math.ceil(h * scale)
    if (w + 8 > width || h + 8 > height) return
    const x = Math.round(clamp(anchor[0], w / 2 + 4, width - w / 2 - 4))
    const y = Math.round(anchor[1] - h / 2 - 8)
    pending.push({ data, anchor, at, color, priority, distanceM, scale, w, h, x, y })
  }
  for (const p of frame.players) {
    const dead = p.deadAt !== undefined, down = p.temporary === 'down'
    if (p.id === options.pov || dead && options.showDead === false) continue
    const at = playerPoint(p, dead ? 0.29 : down ? 0.94 : 2.02, options.originCm)
    if (!at) continue
    // Never relay a roster label, account field or unrecognized free text to the overlay.
    const data: LabelData = { type: 'player', id: p.id, team: p.team, hp: dead ? 0 : p.hp,
      agent: publicName('agents', p.agent, options.lang), weapon: publicName('weapons', p.weapon, options.lang),
      dead, down, flashed: p.blind, carrier: p.carrier }
    const priority = p.id === options.selected ? 100 : p.carrier ? 90 : dead ? 10 : 70
    const compact = options.compact && p.id !== options.selected
    queue(data, at, teamColor(p.team, frame), priority, compact ? 34 : dead ? 88 : 124, compact ? 34 : dead ? 24 : 36)
  }
  for (const site of candidates.beacons ?? []) {
    queue({ type: 'site', site: site.site }, site.at, site.color, 60, 34, 30)
  }
  for (const site of options.siteReferences ?? []) {
    if (!candidates.beacons?.some(b => b.site === site.site)) {
      queue({ type: 'site', site: site.site }, site.at, site.color, 60, 34, 30)
    }
  }
  if (candidates.spike && candidates.spike.status !== 'carried') {
    const remainingMs = frame.phase === 'POST-PLANT' && frame.spike?.seconds !== undefined ? frame.clock : undefined
    queue({ type: 'spike', status: candidates.spike.status, remainingMs }, candidates.spike.core, tint(0xffcd65), 95, 90, 25)
  }
  for (const [index, effect] of (candidates.anchors ?? []).entries()) {
    const { remainingMs, kind, radiusSource: source } = effect
    if (remainingMs === undefined || remainingMs <= 0) continue
    queue({ type: 'ability', kind, remainingMs, source, index }, effect.at, effect.color, 40, 106, 24)
  }
  // Stable ties prevent neighboring badges from swapping as players move through each other.
  pending.sort((a, b) => b.priority - a.priority)
  const result: LabelAnchor[] = []
  for (const { priority, ...item } of pending) {
    const { w, h, x, y } = item
    const reach = priority >= 70 ? 5 : 3
    for (let i = 0; i <= reach * 2; i++) {
      const step = (i % 2 ? -1 : 1) * Math.ceil(i / 2)
      const next = y + step * (h + 5)
      if (slots.reserve([x, next], w, h)) {
        result.push({ ...item, y: next })
        break
      }
    }
    if (result.length >= 128) break
  }
  return result
}
