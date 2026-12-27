import type { ActorHistory } from './interchange-actors.js'
import { actorName, agentCode, num, vector } from './interchange.js'
import type { Resolve, Row } from './interchange.js'
import { finite, timestamp } from './model.js'
import type { Player, ReplayEvent, Round, Vec } from './model.js'
import { roundIndex } from './time.js'

type Interaction = { event: ReplayEvent, actor?: number }
type Call = { t: number, actor?: number, at?: Vec }
const loose = new Set(['EquippableGroundPickup', 'EquippablePickupProjectile', 'GroundPickup', 'PickupProjectile'])

export class SpikeObservations {
  private sites: { t: number, site?: string }[] = []
  private calls: Record<'plant' | 'defuse', Call[]> = { plant: [], defuse: [] }
  private owners: { t: number, item: number, actor: number }[] = []
  private attempts: Interaction[] = []
  private open = new Map<string, Interaction>()
  private confirmed = new Set<number>()
  private half = new Set<number>()
  private defusers = new Map<number, { t: number, actor: number }>()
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

  rpc(t: number, id: number, component: number, name: string, payload: Row) {
    const key = id + '/' + component
    if (name === 'BombPlantStartRPC') {
      this.stop(key, t, 'superseded')
      const entry: Interaction = { actor: num(payload.Planter), event: { t, kind: 'planting' } }
      this.attempts.push(entry)
      this.open.set(key, entry)
    } else if (name === 'BombPlantCancelRPC') this.stop(key, t, 'cancelled')
    else if (name === 'BombPlantedRPC') {
      this.stop(key, t, 'planted')
      this.calls.plant.push({ t, at: vector(payload.PlantLocation), actor: num(payload.BombPlanter) })
      if ('PlantSite' in payload || '' in payload) this.site(t, payload.PlantSite)
    } else if (name === 'BombDefusedRPC') this.calls.defuse.push({ t, actor: num(payload.DefusingCharacter) })
  }

  property(t: number, id: number, k: string, v: unknown) {
    const life = this.actors.life(id, t), leaf = actorName(life?.path)
    if (k === 'Owner') {
      if (leaf === 'BombEquippable') this.owners.push({ t, actor: timestamp(v) ? v : 0, item: id })
      return
    }
    if (leaf && leaf !== 'TimedBomb') return
    if (k === 'PlantedAtSite') this.site(t, v)
    const key = String(id), current = this.open.get(key)
    if (k === 'BombDefuseState' && (v === 0 || v === 1 || v === 2)) {
      this.confirmed.add(id)
      if (v !== 1) this.stop(key, t, v === 2 ? 'completed' : 'cancelled')
      else if (current?.event.t !== t) {
        const recent = this.defusers.get(id)
        this.begin(id, t, recent?.t === t ? recent.actor : undefined)
      }
    } else if (k === 'CurrentDefuser' && timestamp(v)) {
      this.defusers.set(id, { t, actor: v })
      if (current?.event.t === t && v) current.actor = v
      else if (!this.confirmed.has(id) && current?.actor !== v) {
        if (v) this.begin(id, t, v)
        else this.stop(key, t)
      }
    } else if (k === 'CurrentDefuseSection') {
      if (v === 1) this.half.add(id)
      else this.half.delete(id)
      if (v === 1 || v === 2) this.ticks.push({ t, kind: 'progress', section: v })
    }
    if (finite(v) && v >= 0 && (k === 'TimeRemainingToExplode' || k === 'DefuseProgress')) {
      this.ticks.push({ t, kind: k === 'DefuseProgress' ? 'progress' : 'fuse', seconds: v })
    }
  }

  private begin(id: number, t: number, actor?: number) {
    const key = String(id)
    this.stop(key, t, 'superseded')
    const entry: Interaction = { event: { t, kind: 'defusing', active: true, section: this.half.has(id) ? 1 : undefined }, actor }
    this.attempts.push(entry)
    this.open.set(key, entry)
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
      const segment = rounds[roundIndex(rounds, e.t)]
      const inside = ({ t }: { t: number }) => segment.start <= t && t < segment.end
      if (!inside(e)) continue
      const matches = this.calls[e.kind].filter(inside)
      const near = matches.filter(call => Math.abs(e.t - call.t) <= 50)
      const call = near.length === 1 ? near[0] : matches.length === 1 ? matches[0] : undefined
      if (!call) continue
      Object.assign(e, operator(call.actor, call.t))
      if (e.kind !== 'plant') continue
      e.at = call.at
      const reports = this.sites.filter(inside), names = new Set(reports.map(r => r.site).filter(Boolean))
      if (names.size === 1) e.site = [...names][0]
      else if (names.size > 1) diag.conflictingPlantSite++
      else if (e.at && call.actor && !reports.length) {
        e.site = 'A'
        diag.omittedPlantSite++
      } else diag.unknownPlantSite++
    }
    for (const { event, actor } of this.attempts) {
      Object.assign(event, operator(actor, event.t))
      if (event.kind === 'defusing' && event.end === undefined) {
        event.end = events.find(e => (e.kind === 'defuse' || e.kind === 'explode') && e.t >= event.t &&
          roundIndex(rounds, event.t) === roundIndex(rounds, e.t))?.t
      }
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
