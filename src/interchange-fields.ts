import classes from './classes.js'
import type { ActorHistory } from './interchange-actors.js'
import type { Gear } from './interchange-gear.js'
import { wallField, wallRpc } from './interchange-walls.js'
import { num, shotDirections, str, vector, weapon } from './interchange.js'
import type { Row } from './interchange.js'
import { record, timestamp } from './model.js'

const rpc = /^(?:Multicast(?:NotifyDamage_(?:Point|Base)|SectionLifeChange|NotifySetLife|NotifyHeal|NotifyOverhealDecay|RecoverWhileDowned|EndDownedTimer|ResetForRespawn|ReceivePlayerResurrectEvent|ReceivePlayerTemporaryDeathEvent(?:_Point|_Base)?|SetPhase)|Bomb(?:Planted|Defused|PlantStart|PlantCancel|DefuseStart|DefuseStop|DefuseCheckpointReached)RPC|ReplayPlayContinuousEffectAtLocation|AbilityCastsThisRound\[\d+\])$/
const properties = new Set([...Object.keys(classes.checksums).filter(k => !k.includes('.')), '241', 'Multicast Destroy Smoke',
  'MulticastBeginDissipate', 'MulticastStartEndTelegraphAndDestroySmoke'])
export type FieldOrder = { packet: unknown, channel: unknown, group: unknown }
type Call = (t: number, actor: number, component: number, name: string, payload: Row, order?: FieldOrder) => void
type Packet = FieldOrder & { t: number, actor: number, component: number, name: string, payload: Row }

function castCapacity(row: Row) {
  const raw = row.raw_bits, bits = row.bit_count
  if (row.compatible_checksum != null && row.compatible_checksum !== 576266545) return -1
  if (raw == null) return bits === 16 && row.value_i64 === 0 ? 0 : undefined
  if (!timestamp(bits) || bits < 16 || typeof raw !== 'string' || raw.length !== 2 * Math.ceil(bits / 8) ||
      !/^[0-9a-f]{4}/i.test(raw) || row.handle != null && row.handle !== 2 ||
      row.group_path && !str(row.group_path)?.endsWith('.Comp_AbilityStatisticsReplicator_C')) return -1
  const first = parseInt(raw.slice(0, 2), 16), second = parseInt(raw.slice(2, 4), 16)
  if (first & 1 && (bits < 24 || second & 1 || !second)) return -1
  const size = (first >> 1) + (first & 1 ? (second >> 1) << 7 : 0)
  return size > 4096 || !size && (bits !== 16 || second) ? -1 : size
}

/** Preserve individual calls when a packet repeats a function or parameter. */
export class Fields {
  private pending?: Packet
  constructor(private actors: ActorHistory, private gear: Gear, private diag: Record<string, number>, private call: Call,
    private property: (t: number, actor: number, name: string, value: unknown, group?: string, component?: number, packet?: unknown) => void) {}

  flush() {
    if (!this.pending) return
    const { t, actor, component, name, payload } = this.pending
    this.call(t, actor, component, name, payload, this.pending)
    this.pending = undefined
  }

  receive(t: number, actor: number, row: Row) {
    const k = str(row.field_name)
    if ((this.pending?.name.startsWith('MulticastNotifyDamage_') || this.pending?.name === 'BombPlantedRPC') && !k?.startsWith(this.pending.name + '.')) this.flush()
    if (!k) return
    let value = row.value_i64 ?? row.value_f64 ?? row.value_bool ?? row.value_str
    const component = num(row.object_net_guid) ?? 0
    if (k === 'AbilityCastsThisRound') {
      this.flush()
      this.call(t, actor, component, k, { capacity: castCapacity(row) },
        { packet: row.packet_id, channel: row.channel_index, group: row.group_path })
      return
    }
    if (k === 'Contents' || k === 'ItemSlots' || k === 'CurrentState' || k === 'AuthResourceAmount') {
      this.flush()
      if (k === 'Contents' || k === 'ItemSlots') return this.gear.slot(t, actor, row, value)
      return this.gear.ammo(t, actor, row, value, this.diag)
    }
    const check = k.startsWith('MulticastReceivePlayerTemporaryDeathEvent') ? k.replace(/_(Point|Base)\./, '.') : k
    const checksum = k === '241' ? 965928656 : Object.hasOwn(classes.checksums, check) ? classes.checksums[check] : undefined
    if (checksum && (k === 'RuntimeRadius' || row.compatible_checksum != null) && row.compatible_checksum !== checksum) {
      this.flush()
      this.diag.unverifiedFieldLayout++
      if (!classes.bombFields.includes(k)) return
      value = undefined
    }
    if (properties.has(k) || k.startsWith('RoundResults[')) {
      if (component && classes.actorOnly.includes(k)) return
      this.flush()
      const raw = k === '241' && row.bit_count === 8 && (row.raw_bits === '00' || row.raw_bits === '01')
      this.property(t, actor, k, value ?? (raw ? Number(row.raw_bits) : undefined), str(row.group_path), component, row.packet_id)
      return
    }
    const dot = k.indexOf('.'), name = dot === -1 ? k : k.slice(0, dot)
    if (!rpc.test(name) && !wallRpc(name)) return
    const channel = row.channel_index, group = row.group_path
    if (name.startsWith('MulticastNotifyDamage_') && (dot < 0 || group && group !== '/Script/ShooterGame.DamageableComponent_ClassNetCache')) {
      this.flush()
      this.diag.unverifiedFieldLayout++
      return
    }
    let member = dot === -1 ? '' : k.slice(dot + 1)
    if (wallRpc(name)) {
      if (!Object.hasOwn(classes.wallRpcs[name][1], member)) return
      const life = this.actors.life(actor, t, num(row.packet_id))
      value = life && life.end !== t ? wallField(life.path, name, member, row, value) : undefined
      if (!value) this.diag.rejectedWallPoint++
    }
    if (name.startsWith('MulticastReceivePlayerTemporaryDeathEvent') && member !== 'DownedPlayer' && member !== 'bRecoversInstantly') return
    if (name.startsWith('AbilityCastsThisRound[')) {
      member = member.split('_', 1)[0]
      if (!['Player', 'Round', 'RoundPhase', 'Slot', 'CastTime', 'CastLocation'].includes(member)) return
    }
    const packet = row.packet_id, prior = this.pending
    if (prior && (prior.t !== t || prior.packet !== packet || prior.actor !== actor || prior.channel !== channel || prior.group !== group ||
        prior.component !== component || name !== prior.name || Object.hasOwn(prior.payload, member))) this.flush()
    this.pending ??= { t, actor, component, name, packet, channel, group, payload: Object.create(null) }
    this.pending.payload[member] = value
  }
}

export function fieldsOf(manifest: Row, path: string): Row[] {
  const groups = manifest.net_field_export_groups
  if (!Array.isArray(groups)) return []
  const rows = groups.filter(g => record(g) && g.path === path)
  return rows.length === 1 && Array.isArray(rows[0].fields) ? rows[0].fields.filter(record) : []
}

export function componentLayouts(manifest: Row) {
  const result = new Map<string, Row>()
  for (const [group, field_name] of [['AmmoComponent', 'AuthResourceAmount'], ['EquippableStateMachineComponent', 'CurrentState'],
    ['AbilityRadiusComponent', 'RuntimeRadius']]) {
    const path = '/Script/ShooterGame.' + group
    const entries = fieldsOf(manifest, path).filter(f => f.name === field_name)
    if (entries.length === 1) result.set(path, { field_name, compatible_checksum: entries[0].compatible_checksum })
  }
  return result
}

export function firingTags(manifest: Row) {
  const tags = new Map<number, string>()
  for (const row of fieldsOf(manifest, 'NetworkGameplayTagNodeIndex')) {
    if (!record(row) || !timestamp(row.handle) || !str(row.name)) continue
    if (tags.has(row.handle)) { tags.clear(); break }
    tags.set(row.handle, String(row.name))
  }
  return tags
}

export function shot(t: number, payload: Row, tags: Map<number, string>, actors: ActorHistory, diag: Record<string, number>) {
  if (!tags.size) return
  const data = new Map<string, unknown>()
  for (const key of ['ObjectValues', 'VectorValues', 'FloatValues']) {
    const encoded = payload[key]
    if (typeof encoded !== 'string') continue
    try {
      const values = JSON.parse(encoded)
      if (!Array.isArray(values)) throw new Error()
      for (const pair of values) {
        if (!record(pair) || !timestamp(pair.tag)) throw new Error()
        const tag = tags.get(pair.tag)
        if (tag?.startsWith('FiringState.')) data.set(tag.slice(12), pair.value)
      }
    } catch { diag.malformedEffects++; return }
  }
  const state = num(data.get('FiringPlayerState')), firing = num(data.get('FiringState'))
  if (!state) return
  const rays = Array.from({ length: 15 }, (_, i) => data.get('AttackVector.' + (i + 1)))
  return { state, event: { t, kind: 'shot' as const, at: vector(payload['248']),
    ...shotDirections(rays, data.get('NumProjectiles'), diag),
    weapon: firingWeapon(actors, firing, t), ammo: num(data.get('AmmoRemaining')), burst: num(data.get('BurstShotNumber')) } }
}

export function firingWeapon(actors: ActorHistory, firing: number | undefined, t: number) {
  const instance = firing && actors.registry.get(firing)?.outer
  return weapon(actors.itemPath(instance, t))
}
