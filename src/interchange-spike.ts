import type { ActorHistory } from './interchange-actors.js'
import { actorName, agentCode, num, vector } from './interchange.js'
import type { Resolve, Row } from './interchange.js'
import { finite, timestamp } from './model.js'
import type { Player, ReplayEvent, Round, Vec } from './model.js'
import type { FieldOrder } from './interchange-fields.js'
import { inRound, roundIndex } from './time.js'

type Interaction = { event: ReplayEvent, actor?: number }
type BombWrite = { t: number, actor: number, key: string, value: number }
type Call = { t: number, actor?: number, at?: Vec, complete?: boolean }
const loose = new Set(['EquippableGroundPickup', 'EquippablePickupProjectile', 'GroundPickup', 'PickupProjectile'])

export class SpikeObservations {
  private sites: { t: number, site?: string }[] = []
  private calls: Record<'plant' | 'defuse', Call[]> = { plant: [], defuse: [] }
  private owners: { t: number, item: number, actor: number }[] = []
  private attempts: Interaction[] = []
  private open = new Map<string, Interaction>()
  private bombs = new Map<string, BombWrite[]>()
  private ticks: ReplayEvent[] = []

  constructor(private actors: ActorHistory) {}

  private stop(key: string, t: number, outcome?: ReplayEvent['outcome']) {
    const last = this.open.get(key)
    if (last && t >= last.event.t) {
      last.event.end = t
      last.event.outcome = outcome
      this.open.delete(key)
    }
  }

  private site(t: number, v: unknown) {
    this.sites.push({ t, site: timestamp(v) ? 'ABC'[v] : undefined })
  }

  rpc(t: number, id: number, component: number, name: string, payload: Row, order?: FieldOrder) {
    const key = id + '/' + component
    if (name === 'BombPlantStartRPC') {
      this.stop(key, t, 'superseded')
      const entry: Interaction = { actor: num(payload.Planter), event: { t, kind: 'planting' } }
      this.attempts.push(entry)
      this.open.set(key, entry)
    } else if (name === 'BombPlantCancelRPC') this.stop(key, t, 'cancelled')
    else if (name === 'BombPlantedRPC') {
      this.stop(key, t, 'planted')
      const complete = !!id && !!component && timestamp(order?.packet) && timestamp(order?.channel) &&
        Object.keys(payload).join() === 'PlantLocation,BombPlanter' &&
        (!order?.group || String(order.group).endsWith('Comp_BombEvents_C_ClassNetCache'))
      this.calls.plant.push({ t, at: vector(payload.PlantLocation), actor: num(payload.BombPlanter), complete })
      if ('PlantSite' in payload || '' in payload) this.site(t, payload.PlantSite)
    } else if (name === 'BombDefusedRPC') this.calls.defuse.push({ t, actor: num(payload.DefusingCharacter) })
  }

  property(t: number, id: number, k: string, v: unknown, packet?: unknown, group?: string) {
    const life = this.actors.life(id, t, num(packet)), leaf = actorName(life?.path)
    if (k === 'Owner') {
      if (leaf === 'BombEquippable') this.owners.push({ t, actor: timestamp(v) ? v : 0, item: id })
      return
    }
    if (this.actors.known(id) && leaf !== 'TimedBomb' || group && actorName(group) !== 'TimedBomb') return
    if (k === 'PlantedAtSite') this.site(t, v)
    if (timestamp(v) && (k === 'BombDefuseState' || k === 'CurrentDefuser' || k === 'CurrentDefuseSection')) {
      const bomb = 'bomb/' + id + '/' + life?.t
      const writes = this.bombs.get(bomb) ?? []
      writes.push({ t, actor: id, key: k, value: v })
      this.bombs.set(bomb, writes)
      if (k === 'CurrentDefuseSection' && (v === 1 || v === 2)) this.ticks.push({ t, kind: 'progress', section: v })
    }
    if (finite(v) && v >= 0 && (k === 'TimeRemainingToExplode' || k === 'DefuseProgress')) {
      this.ticks.push({ t, kind: k === 'DefuseProgress' ? 'progress' : 'fuse', seconds: v })
    }
  }

  private defuses() {
    for (const [key, writes] of this.bombs) {
      const typed = writes.some(w => w.key === 'BombDefuseState' && w.value <= 2)
      const actors = new Map<number, Set<number>>()
      for (const { key, t, value } of writes) if (key === 'CurrentDefuser' && value) {
        const ids = actors.get(t) ?? new Set()
        ids.add(value)
        actors.set(t, ids)
      }
      let section: 1 | undefined
      for (const { t, key: field, value } of writes) {
        if (field === 'CurrentDefuseSection') { section = value === 1 ? 1 : undefined; continue }
        if (typed && field !== 'BombDefuseState') continue
        const state = typed ? value : Number(!!value)
        if (state === 1) {
          this.stop(key, t, 'superseded')
          const candidates = actors.get(t)
          const actor = candidates?.size === 1 ? candidates.values().next().value : undefined
          const entry: Interaction = { actor, event: { t, kind: 'defusing', section } }
          this.attempts.push(entry)
          this.open.set(key, entry)
        } else if (state === 0 || state === 2) this.stop(key, t, state === 2 ? 'completed' : 'cancelled')
      }
      const end = this.actors.life(writes[0].actor, writes[0].t)?.end
      if (end !== undefined) this.stop(key, end, 'bomb_closed')
    }
  }

  append(events: ReplayEvent[], rounds: Round[], resolve: Resolve, players: Player[], diag: Record<string, number>) {
    const operator = (id: number | undefined, t: number) => {
      const p = resolve(id)
      if (p) return { p }
      const life = id && this.actors.life(id, t)
      if (!life || actorName(life.path) !== 'Pawn_Aggrobot_SeekerNade' || agentCode(life.path) !== 'AggroBot') return
      const caster = this.actors.caster(life, t, t + 1, resolve)
      return { viaProxy: 'Wingman' as const, p: caster && players[caster - 1].agent === 'AggroBot' ? caster : undefined }
    }
    for (const e of events) {
      if (e.kind !== 'plant' && e.kind !== 'defuse') continue
      const i = roundIndex(rounds, e.t)
      const inside = ({ t }: { t: number }) => inRound(rounds, i, t)
      if (!inside(e)) continue
      const matches = this.calls[e.kind].filter(inside)
      const near = matches.filter(call => Math.abs(e.t - call.t) <= 50)
      const call = near.length === 1 ? near[0] : matches.length === 1 ? matches[0] : undefined
      if (call) Object.assign(e, operator(call.actor, call.t))
      if (e.kind !== 'plant') continue
      if (call?.at) e.at = call.at
      const reports = this.sites.filter(inside), names = new Set(reports.map(r => r.site).filter(Boolean))
      if (names.size === 1) e.site = [...names][0]
      else if (names.size > 1) diag.conflictingPlantSite++
      else if (matches.length === 1 && call?.complete && e.at && timestamp(call.actor) && call.actor && !reports.length) {
        e.site = 'A'
        diag.omittedPlantSite++
      } else diag.unknownPlantSite++
    }
    this.defuses()
    for (const { event, actor } of this.attempts) {
      Object.assign(event, operator(actor, event.t))
      if (event.kind === 'defusing' && event.end === undefined) {
        event.end = events.find(e => (e.kind === 'defuse' || e.kind === 'explode') && e.t >= event.t &&
          roundIndex(rounds, event.t) === roundIndex(rounds, e.t))?.t
      }
      if (event.end === undefined) event.outcome = 'open_at_end'
      events.push(event)
    }
    for (const [i, { actor, t, item }] of this.owners.entries()) {
      const end = this.actors.life(item, t)?.end
      const stop = Math.min(end ?? Infinity, this.owners[i + 1]?.t ?? Infinity)
      if (!actor || stop <= t) continue
      const interval = { t, end: Number.isFinite(stop) ? stop : undefined }
      const leaf = actorName(this.actors.path(actor, t))
      if (loose.has(leaf)) {
        events.push({ ...interval, kind: 'drop', ...this.actors.position(actor, t, stop) })
        continue
      }
      const ref = operator(actor, t)
      if (!ref) { diag.unresolvedCarrier++; continue }
      const motion = ref.viaProxy ? this.actors.position(actor, t, stop) : {}
      events.push({ ...interval, kind: 'carry', ...ref, ...motion })
    }
    for (const tick of this.ticks) events.push(tick)
  }
}
