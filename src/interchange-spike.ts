import type { ActorHistory, Mark } from './interchange-actors.js'
import { actorName, agentCode, num, vector } from './interchange.js'
import type { Resolve, Row } from './interchange.js'
import { finite, timestamp } from './model.js'
import type { Player, ReplayEvent, Round, Vec } from './model.js'
import type { FieldOrder } from './interchange-fields.js'
import { inRound, roundIndex, upperBound } from './time.js'

type Source = { t: number, actor?: number, mark: Mark }
type Interaction = { event: ReplayEvent, source?: Source }
type BombWrite = { t: number, key: string, value?: number, packet?: unknown, mark: Mark }
type Bomb = { writes: BombWrite[], life?: { end?: number } }
type Pair = { id: string, stop: number, start?: number, source?: Source, key?: string, progress?: boolean }
type Call = Source & { at?: Vec, complete?: boolean }
const loose = new Set(['EquippableGroundPickup', 'EquippablePickupProjectile', 'GroundPickup', 'PickupProjectile'])

export class SpikeObservations {
  private sites: { t: number, site?: string }[] = []
  private calls: Record<'plant' | 'defuse', Call[]> = { plant: [], defuse: [] }
  private owners: (Source & { item: number, actor: number })[] = []
  private attempts: Interaction[] = []
  private open = new Map<string, Interaction>()
  private bombs = new Map<string, Bomb>()
  private pairs = new Map<number, Pair | null>()
  private lastTick?: number
  private ticks: ReplayEvent[] = []
  private plants: { t: number }[] = []

  constructor(private actors: ActorHistory) {}

  planted(t: number) {
    this.plants.push({ t })
    this.plants.sort((a, b) => a.t - b.t)
  }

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
    const key = id + '/' + component, mark = this.actors.mark(order?.packet)
    if (name === 'BombDefuseStartRPC' || name === 'BombDefuseStopRPC' || name === 'BombDefuseCheckpointReachedRPC') {
      const pair = this.pairs.get(t), packet = order?.packet
      if (id && component && timestamp(packet) && this.lastTick !== t && pair === undefined && name === 'BombDefuseStopRPC') {
        this.pairs.set(t, { id: key, stop: packet })
      } else if (pair && pair.id === key && pair.start === undefined && name === 'BombDefuseStartRPC' &&
          timestamp(packet) && packet >= pair.stop && timestamp(payload.Defuser) && payload.Defuser) {
        pair.start = packet
        pair.source = { t, actor: payload.Defuser, mark }
      } else this.pairs.set(t, null)
    } else if (name === 'BombPlantStartRPC') {
      this.stop(key, t, 'superseded')
      const entry: Interaction = { source: { t, actor: num(payload.Planter), mark }, event: { t, kind: 'planting' } }
      this.attempts.push(entry)
      this.open.set(key, entry)
    } else if (name === 'BombPlantCancelRPC') this.stop(key, t, 'cancelled')
    else if (name === 'BombPlantedRPC') {
      this.stop(key, t, 'planted')
      const complete = !!id && !!component && timestamp(order?.packet) && timestamp(order?.channel) &&
        Object.keys(payload).join() === 'PlantLocation,BombPlanter' &&
        (!order?.group || String(order.group).endsWith('Comp_BombEvents_C_ClassNetCache'))
      this.calls.plant.push({ t, mark, at: vector(payload.PlantLocation), actor: num(payload.BombPlanter), complete })
      if ('PlantSite' in payload || '' in payload) this.site(t, payload.PlantSite)
    } else if (name === 'BombDefusedRPC') this.calls.defuse.push({ t, mark, actor: num(payload.DefusingCharacter) })
  }

  property(t: number, id: number, k: string, v: unknown, packet?: unknown, group?: string) {
    const life = this.actors.life(id, t, num(packet)), leaf = actorName(life?.path)
    if (k === 'Owner') {
      if (leaf === 'BombEquippable') this.owners.push({ t, actor: timestamp(v) ? v : 0, item: id, mark: this.actors.mark(packet) })
      return
    }
    if (!id || !this.actors.timedBomb(id, t, life, num(packet)) || group && actorName(group) !== 'TimedBomb') return
    const plant = upperBound(this.plants, t) - 1
    if (life && plant > 0 && (life.t < this.plants[plant].t - 50 || life.t <= this.plants[plant - 1].t)) return
    const key = 'bomb/' + id + '/' + life?.opening
    const pair = this.pairs.get(t)
    if (pair) {
      if (pair.start === undefined || !timestamp(packet) || pair.start > packet || pair.key && pair.key !== key ||
          k !== 'TimeRemainingToExplode' && k !== 'DefuseProgress') this.pairs.set(t, null)
      else {
        pair.key = key
        if (k === 'DefuseProgress' && finite(v) && v >= 0) pair.progress = true
      }
    }
    this.lastTick = t
    if (k === 'PlantedAtSite') this.site(t, v)
    if (k === 'BombDefuseState' || k === 'CurrentDefuser' || k === 'CurrentDefuseSection') {
      const bomb = this.bombs.get(key) ?? { writes: [], life }
      const value = timestamp(v) ? v : undefined
      bomb.writes.push({ t, key: k, value, packet, mark: this.actors.mark(packet) })
      this.bombs.set(key, bomb)
      if (k === 'CurrentDefuseSection') this.ticks.push({ t, kind: 'progress', section: value === 0 || value === 1 || value === 2 ? value : null })
    }
    if (k === 'TimeRemainingToExplode' || k === 'DefuseProgress') {
      this.ticks.push({ t, kind: k === 'DefuseProgress' ? 'progress' : 'fuse', seconds: finite(v) && v >= 0 ? v : null })
    }
  }

  private defuses(valid: (source: Source) => boolean) {
    for (const [t, pair] of this.pairs) if (pair?.progress && pair.key && pair.source) {
      this.bombs.get(pair.key)?.writes.push({ t, key: 'restart', value: pair.source.actor, mark: pair.source.mark })
    }
    for (const [key, { writes, life }] of this.bombs) {
      const typed = writes.some(w => w.key === 'BombDefuseState')
      let candidate: { packet: unknown, source: Source } | undefined
      let completed: { packet: unknown, attempt: Interaction } | undefined
      let section: 1 | undefined
      for (const { t, key: field, value, packet, mark } of writes.sort((a, b) => a.t - b.t)) {
        if (field === 'CurrentDefuseSection') { section = value === 1 ? 1 : undefined; continue }
        const active = this.open.get(key), observed = { actor: value, t, mark }
        if (field === 'CurrentDefuser' && typed) {
          const known = value && valid(observed)
          candidate = known && packet != null ? { packet, source: observed } : undefined
          const attempt = active ?? (completed && completed.packet === packet ? completed.attempt : undefined)
          if (attempt && !attempt.source && known) {
            attempt.source = observed
            candidate = undefined
          }
          continue
        }
        const restart = field === 'restart'
        if (restart && (!active || active.event.t >= t || active.source?.actor !== value)) continue
        if (!typed && field !== 'CurrentDefuser' && !restart) continue
        const state = restart ? 1 : typed ? value : Number(!!value)
        const source = restart || !typed ? observed : candidate && candidate.packet === packet ? candidate.source : undefined
        candidate = completed = undefined
        if (state === 1) {
          this.stop(key, t, restart ? 'cancelled' : 'superseded')
          const entry: Interaction = { source, event: { t, kind: 'defusing', section } }
          this.attempts.push(entry)
          this.open.set(key, entry)
        } else if (state === 0 || state === 2) {
          this.stop(key, t, state === 2 ? 'completed' : 'cancelled')
          if (state === 2 && packet != null && active) completed = { packet, attempt: active }
        }
      }
      if (life?.end !== undefined) this.stop(key, life.end, 'bomb_closed')
    }
  }

  append(events: ReplayEvent[], rounds: Round[], resolve: Resolve, players: Player[], diag: Record<string, number>) {
    const operator = ({ actor: id, t, mark }: Source) => {
      const p = resolve(id)
      if (p) return { p }
      const life = id && this.actors.life(id, t, mark.packet)
      if (!life || actorName(life.path) !== 'Pawn_Aggrobot_SeekerNade' || agentCode(life.path) !== 'AggroBot') return
      const caster = this.actors.caster(life, t, resolve, mark)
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
      if (call) Object.assign(e, operator(call))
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
    this.defuses(source => !!operator(source))
    for (const { event, source } of this.attempts) {
      if (source) Object.assign(event, operator(source))
      if (event.kind === 'defusing' && event.end === undefined) {
        event.end = events.find(e => (e.kind === 'defuse' || e.kind === 'explode') && e.t >= event.t &&
          roundIndex(rounds, event.t) === roundIndex(rounds, e.t))?.t
      }
      if (event.end === undefined) event.outcome = 'open_at_end'
      events.push(event)
    }
    for (const [i, source] of this.owners.entries()) {
      const { actor, t, item, mark } = source
      if (!actor) continue
      const end = this.actors.life(item, t, mark.packet)?.end
      const ref = operator(source)
      const close = ref?.viaProxy && this.actors.life(actor, t, mark.packet)?.end
      const stop = Math.min(end ?? Infinity, this.owners[i + 1]?.t ?? Infinity, close ?? Infinity)
      if (stop <= t) continue
      const interval = { t, end: Number.isFinite(stop) ? stop : undefined }
      const leaf = actorName(this.actors.pickupPath(actor, t, mark.packet))
      if (loose.has(leaf)) {
        events.push({ ...interval, kind: 'drop', ...this.actors.position(actor, t, stop) })
        continue
      }
      if (!ref) { diag.unresolvedCarrier++; continue }
      const motion = ref.viaProxy ? this.actors.position(actor, t, stop) : {}
      events.push({ ...interval, kind: 'carry', ...ref, ...motion })
    }
    for (const tick of this.ticks) events.push(tick)
  }
}
