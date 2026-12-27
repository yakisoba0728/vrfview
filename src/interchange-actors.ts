import classes from './classes.js'
import { actorName, agentCode, num, placed, vector } from './interchange.js'
import type { Resolve } from './interchange.js'
import { wallPoints } from './interchange-walls.js'
import { sampleAfter } from './motion.js'
import { record, STRIDE, timestamp } from './model.js'
import type { Player, ReplayEvent, Vec } from './model.js'
import { lastAt } from './time.js'

export type Mark = { ordinal: number, packet?: number }
type Binding = Mark & { t: number, value: number }
type Life = {
  opening: number
  t: number, end?: number, packet?: number, closePacket?: number, path: string, at?: Vec, yaw?: number
  Owner: Binding[], Instigator: Binding[], PlayerState: Binding[], SpawnedCharacter: Binding[]
  fadeAt?: number, radius?: number | null, broken?: number
  wallPath?: ReplayEvent['wallPath']
  vertices: { t: number, at: Vec }[], switches: { t: number, active: boolean }[]
}

const screen = 'GameObject_Pandemic_E_SmokeScreenManager'
const wire = /^GameObject_Gumshoe_(?:4|E)_TripWire(_SecondWire)?$/

function opened(life: Life, t: number, packet?: number) {
  return life.t < t || life.t === t && (packet === undefined || life.packet === undefined || life.packet <= packet)
}

function precedes(a: Mark, b: Mark) {
  if (a.packet !== undefined && b.packet !== undefined && a.packet !== b.packet) return a.packet < b.packet
  return a.ordinal <= b.ordinal
}

function binding(rows: Binding[], t: number, mark?: Mark) {
  let latest: Binding | undefined
  for (const row of rows) {
    if (row.t > t || row.t === t && mark && !precedes(row, mark)) continue
    if (!latest || row.t > latest.t || row.t === latest.t && precedes(latest, row)) latest = row
  }
  return latest?.value
}

function summon(path: string) {
  const key = actorName(path)
  const entry = Object.hasOwn(classes.summons, key) && classes.summons[key]
  return entry && entry[0].toLowerCase() === agentCode(path)?.toLowerCase() ? entry[1] : undefined
}

export class ActorHistory {
  readonly registry = new Map<number, { path: string, outer?: number }>()
  readonly samples = new Map<number, number[]>()
  private lives = new Map<number, Life[]>()
  private openings = 0
  private ordinal = 0
  private timers: Life[] = []
  private replicated = new Map<number, Map<number, Vec>>()
  private motion = new Map<number, number[]>()

  actor(t: number, id: number, opening: boolean, path?: string, at?: Vec, yaw?: number, packet?: number) {
    if (!id) return
    let list = this.lives.get(id)
    if (!list) this.lives.set(id, list = [])
    const last = list.at(-1)
    if (last && last.end === undefined) {
      if (last.t > t || opening && last.path === path) return
      last.end = t
      last.closePacket = packet
    }
    if (opening && path && (!last || t >= (last.end ?? last.t))) {
      list.push({ t, opening: ++this.openings, packet, path, at, yaw, Owner: [], Instigator: [], PlayerState: [], SpawnedCharacter: [], vertices: [], switches: [] })
      if (actorName(path) === 'TimedBomb') {
        this.timers.push(list.at(-1)!)
        this.timers.sort((a, b) => a.t - b.t || (a.packet ?? -1) - (b.packet ?? -1) || a.opening - b.opening)
      }
    }
  }

  timedBomb(id: number, t: number, life?: Life, packet?: number) {
    if (!this.timers.length && !this.lives.has(id)) return true
    return !!life && this.timers.findLast(timer => opened(timer, t, packet)) === life
  }

  life(id: number, t: number, packet?: number) {
    const entries = this.lives.get(id)
    if (!entries) return
    if (packet !== undefined) return entries.findLast(e =>
      opened(e, t, packet) &&
      (e.end === undefined || t < e.end || t === e.end && e.closePacket !== undefined && packet < e.closePacket))
    const life = lastAt(entries, t)
    return life && (life.end === undefined || t < life.end) ? life : undefined
  }

  path(id: number | undefined, t?: number, packet?: number) {
    if (!id) return
    const entries = this.lives.get(id)
    if (!entries) return this.registry.get(id)?.path
    if (t === undefined) return entries.every(e => e.path === entries[0].path) ? entries[0]?.path : undefined
    return this.life(id, t, packet)?.path
  }

  itemPath(id: number | undefined, t: number, packet?: number) {
    if (!id) return
    const lives = this.lives.get(id)
    return lives?.length === 1 && t < lives[0].t ? lives[0].path : this.path(id, t, packet)
  }

  pickupPath(id: number, t: number, packet?: number) {
    // A Spike handoff can precede its new pickup's opening packet on the same tick.
    const lives = this.lives.get(id)
    return lives?.length === 1 && lives[0].t === t ? this.path(id, t) : this.path(id, t, packet)
  }

  mark(packet?: unknown): Mark {
    return { ordinal: this.ordinal, packet: num(packet) }
  }

  attached(id: number, t: number, body: number, pawnReading: boolean, mark: Mark) {
    const life = this.life(id, t, mark.packet)
    return !!life && [life.Owner, life.Instigator].every(rows => {
      const ref = binding(rows, t, mark)
      return ref === body || pawnReading && ref === undefined
    })
  }

  *closures() {
    for (const [id, lives] of this.lives) for (const { path, end } of lives) {
      if (end !== undefined) yield { id, path, end }
    }
  }

  radius(t: number, id: number, component: number, value: number) {
    const life = this.life(id, t), entry = this.registry.get(component)
    if (!life || life.t !== t || value <= 0 || entry?.outer !== id || entry.path !== 'AbilityRadius' ||
      !classes.runtimeRadii.includes(actorName(life.path))) return
    life.radius = life.radius === undefined || life.radius === value ? value : null
  }

  wall(t: number, id: number, name: string, payload: Record<string, unknown>) {
    wallPoints(this.life(id, t), t, name, payload)
  }

  observe(t: number, id: number, k: string, v: unknown, packet?: unknown) {
    const life = this.life(id, t, num(packet))
    if (!life) return
    if (k === 'ReplicatedMovement') {
      let value = v
      if (typeof value === 'string') {
        try { value = JSON.parse(value) } catch { return }
      }
      const at = record(value) && vector(value.location)
      if (at) {
        let samples = this.replicated.get(id)
        if (!samples) this.replicated.set(id, samples = new Map())
        samples.set(t, at)
      }
      return
    }
    if ((k === 'Instigator' || k === 'Owner' || k === 'PlayerState' || k === 'SpawnedCharacter') && timestamp(v)) {
      life[k].push({ t, value: v, packet: num(packet), ordinal: ++this.ordinal })
    }
    if (classes.dissipation.includes(k)) life.fadeAt ??= t
    if (k === 'IsAlive_0' && v === false && actorName(life.path) === 'GameObject_Thorne_E_Wall_Segment_Fortifying') life.broken ??= t
    if (k === 'WallActivated' && typeof v === 'boolean' && actorName(life.path) === screen) life.switches.push({ t, active: v })
  }

  caster(life: Life, t: number, resolve: Resolve, mark?: Mark) {
    const source = binding(life.Instigator, t, mark)
    if (!source) return
    const p = resolve(source)
    if (p) return p
    const form = this.life(source, t, mark?.packet)
    if (!form || !['Smonk_PostDeath_PC', 'Rift_TargetingForm_PC'].includes(actorName(form.path))) return
    const parent = resolve(binding(form.Instigator, t, mark)), owner = resolve(binding(form.Owner, t, mark))
    if (parent && (!owner || parent === owner)) return parent
    return
  }

  controlledBody(id: number, t: number, spawn: Map<number, number>, roster: Set<number>) {
    const form = this.life(id, t)
    if (!form) return
    const body = binding(form.Instigator, t), state = binding(form.PlayerState, t), owner = binding(form.Owner, t)
    if (!body || !state || !owner || owner === id || owner === state || spawn.has(owner) || roster.has(owner) ||
        spawn.get(body) !== state || [...spawn.values()].includes(owner)) return
    const actor = this.life(body, t), player = this.life(state, t)
    const source = agentCode(form.path)
    if (actor && player && source && actorName(form.path).startsWith(source + '_') && actorName(actor.path) === source + '_PC' &&
        ['BombPlayerState', 'Swiftplay_EoRCredits_PlayerState'].includes(actorName(player.path)) &&
        binding(actor.PlayerState, t) === state && binding(player.SpawnedCharacter, t) === body &&
        binding(actor.Owner, t) === owner && binding(player.Owner, t) === owner) return body
    return
  }

  position(id: number, t: number, end?: number) {
    const life = this.life(id, t), a = this.motion.get(id) ?? this.samples.get(id)
    let at = life?.at
    if (!a || !life) return { at }
    const motion = []
    let i = sampleAfter(a, t)
    if (i && a[i - STRIDE] >= life.t) at = a.slice(i - STRIDE + 1, i - 2) as Vec
    for (; i < a.length && a[i] < Math.min(life.end ?? Infinity, end ?? Infinity); i += STRIDE) {
      motion.push(a[i], a[i + 1], a[i + 2], a[i + 3])
    }
    return { at, motion: motion.length ? motion : undefined }
  }

  effects(resolve: Resolve, players: Player[], diag: Record<string, number>) {
    for (const [id, frames] of this.replicated) {
      const body = this.samples.get(id)
      if (body) for (let i = 0; i < body.length; i += STRIDE) frames.set(body[i], [body[i + 1], body[i + 2], body[i + 3]])
      const motion: number[] = []
      for (const t of [...frames.keys()].sort((a, b) => a - b)) motion.push(t, ...frames.get(t)!, 0, 0)
      this.motion.set(id, motion)
    }
    this.replicated.clear()
    const events: ReplayEvent[] = [], barriers = new Map<number, ReplayEvent[]>()
    const wires = new Map<string, ReplayEvent[]>(), anchors = new Map<string, Life[]>(), sections: Life[] = []
    for (const [id, lives] of this.lives) for (const life of lives) {
      const { path, t, end, vertices } = life, leaf = actorName(path)
      const owner = binding(life.Owner, t), source = binding(life.Instigator, t)
      const pair = wire.test(leaf) && owner && source ? [t, leaf.replace(/_SecondWire$/, ''), owner, source].join() : ''
      if (leaf === 'GameObject_Thorne_E_Wall_Segment_Fortifying') sections.push(life)
      if (pair && leaf.endsWith('_SecondWire') && life.at) {
        anchors.set(pair, [...anchors.get(pair) ?? [], life])
        continue
      }
      const add = (e: ReplayEvent) => {
        if (life.radius !== undefined) {
          delete e.referenceRadius
          if (life.radius) e.radius = life.radius
        }
        const p = this.caster(life, e.openedAt ?? e.t, resolve), name = agentCode(path)
        if (p && name && players[p - 1].agent === name) e.p = p
        if (name === 'Deadeye' && e.kind === 'ground') {
          const parent = actorName(this.path(owner, e.t))
          if (parent.startsWith('Gun_Deadeye_X_Giantslayer')) e.slot = 9
          if (parent.startsWith('GameObject_Deadeye_E_Trap')) e.slot = 3
        }
        if (life.fadeAt !== undefined && life.fadeAt >= e.t && life.fadeAt < (e.end ?? Infinity)) e.fadeAt = life.fadeAt
        if (pair) wires.set(pair, [...wires.get(pair) ?? [], e])
        if (leaf === 'GameObject_Thorne_E_Wall_Fortifying') barriers.set(id, [...barriers.get(id) ?? [], e])
        if (vertices.length && e.kind === 'wall') {
          e.points = vertices.map(({ at }) => [at[0], at[1]])
          e.times = vertices.map(v => v.t)
          if (life.wallPath) { e.wallPath = life.wallPath; e.estimate = true }
        }
        events.push(e)
      }
      const slot = summon(path), samples = this.motion.get(id) ?? this.samples.get(id)
      const first = samples?.[sampleAfter(samples, t - 1)]
      const observed = first !== undefined && first < (end ?? Infinity) ? first : undefined
      if (slot && samples) {
        if (observed === undefined) continue
        const stop = end ?? samples[samples.length - STRIDE] + 1
        add({ kind: 'ability', summon: true, slot, effectAgent: agentCode(path), t: observed, end: stop,
          ...this.position(id, observed, stop) })
      } else if (leaf === screen && vertices.length) {
        let current: ReplayEvent | undefined
        for (const change of life.switches) {
          if (change.active && !current) {
            current = { kind: 'wall', t: change.t, end, at: vertices[0].t <= change.t ? vertices[0].at : undefined, effectAgent: agentCode(path), slot: 5 }
            add(current)
          } else if (!change.active && current) {
            current.end = change.t
            current = undefined
          }
        }
      } else {
        const shape = placed(path)
        if (!shape || shape.kind === 'ability' && end === undefined) continue
        const start = life.at ? t : vertices[0]?.t ?? observed ?? t
        const position = this.position(id, start, end)
        position.at ??= vertices[0]?.at
        if (!position.at) { diag.noEffectPosition++; continue }
        if (leaf === 'Patch_Deadeye_E_Slow_Large' && !position.motion && position.at?.every(v => v === 0)) continue
        add({ ...shape, t: start, end, ...position, ...(shape.kind === 'ability' && { summon: true as const,
          openedAt: start > t ? t : undefined }) })
      }
    }
    for (const [key, list] of wires) {
      const matches = anchors.get(key)
      if (list.length !== 1 || matches?.length !== 1) continue
      const event = list[0], a = event.at!, b = matches[0].at!
      if (a[0] === b[0] && a[1] === b[1]) continue
      event.points = [[a[0], a[1]], [b[0], b[1]]]
      const stop = matches[0].end
      if (stop !== undefined) event.end = Math.min(stop, event.end ?? Infinity)
    }
    for (const { Owner, at, yaw, t, end, broken } of sections) {
      const barrier = barriers.get(binding(Owner, t) ?? 0)?.find(e => t >= e.t && t < (e.end ?? Infinity))
      if (!barrier || !at || yaw === undefined) continue
      const dx = 130 * Math.sin(yaw * Math.PI / 180), dy = -130 * Math.cos(yaw * Math.PI / 180)
      barrier.estimate = true
      barrier.segments ??= []
      barrier.segments.push({ t, end: broken ?? end, points: [[at[0] - dx, at[1] - dy], [at[0] + dx, at[1] + dy]] })
    }
    for (const event of events) {
      if (event.end !== undefined && event.fadeAt !== undefined && event.fadeAt >= event.end) delete event.fadeAt
    }
    return events
  }
}
