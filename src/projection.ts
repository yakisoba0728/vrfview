import classes from './classes.js'
import { coverage } from './coverage.js'
import { ViewerError } from './i18n.js'
import { ActorHistory } from './interchange-actors.js'
import { componentLayouts, Fields, fieldsOf, firingTags, firingWeapon, shot } from './interchange-fields.js'
import type { FieldOrder } from './interchange-fields.js'
import { Gear } from './interchange-gear.js'
import { MotionReader, resetPose } from './interchange-motion.js'
import type { Reset } from './interchange-motion.js'
import { RoundObservations } from './interchange-rounds.js'
import { SpikeObservations } from './interchange-spike.js'
import { exportedClass, wallPayload, wallRpc } from './interchange-walls.js'
import { actorName, agentCode, damageLabel, groups, hitFlags, mergeTracks, metrics, num, publicBuild, publicMap, publicWeapon, shotDirections, str, vector } from './interchange.js'
import type { Resolve, Row, Update } from './interchange.js'
import { finite, record, timestamp as time, validate } from './model.js'
import type { Bundle, Player, ReplayEvent, Round, State, Team, Track } from './model.js'
import { lethalContacts } from './tactics.js'
import { roundIndex } from './time.js'

type Ref = {
  state?: number, pawn?: number, target?: number, caster?: number, credit?: number, event: ReplayEvent
  source?: { item?: number, cause?: string, type?: number, packet?: number }
}
const scalars = { Money: 'credits', NumUltimatePoints: 'ult', AggregateAssists: 'assists' } as const
const forms = new Set(['Smonk_PostDeath_PC', 'Rift_TargetingForm_PC'])
const actorProperties = new Set(['Owner', 'Instigator', 'PlayerState', 'ReplicatedMovement', 'WallActivated', 'IsAlive_0', ...classes.dissipation])
const spikeProperties = new Set(['Owner', ...classes.bombFields])
const damageKey = (t: number, id: number, component: number, name: string, data: Row) =>
  [t, id, component, name, data.DamageDealt, num(data.DamagerPlayerState) ?? 0, num(data.DamageCauser) ?? 0].join('/')

export class Projection {
  private spawn = new Map<number, number>()
  private roster = new Set<number>()
  private partialRoster = false
  private ambiguous = new Set<number>()
  private teams = new Map<number, Team>()
  private teamConflicts = new Set<number>()
  private updates: Update[] = []
  private references: Ref[] = []
  private pairedDamage = new Map<string, { count: number, cause?: string }>()
  private resets: Reset[] = []
  private temporary: { t: number, state: number, temporary: 'instant' | 'down' | null }[] = []
  private recoveries: { t: number, pawn: number }[] = []
  private timerEnds = new Set<string>()
  private killCounts = new Map<number, number>()
  private increases = new Map<number, Map<number, number>>()
  private ultimate = new Map<number, ReplayEvent | undefined>()
  private diagnostics = {
    legacyDeathLayout: 0, ambiguousShotOrigin: 0, ambiguousRounds: 0, conflictingResults: 0, ambiguousCastClock: 0,
    sparseCastArrays: 0, invalidCastArrays: 0, rejectedWallPoint: 0, unorderedResetSamples: 0, incompleteShots: 0,
    skippedMovement: 0, duplicateTimes: 0, parked: 0, unresolved: 0, filteredPawns: 0, nonFinite: 0,
    missingArmorSection: 0, invalidShield: 0,
    omittedPlantSite: 0, conflictingPlantSite: 0, unknownPlantSite: 0, ultimateMarkers: 0, unresolvedCarrier: 0,
    ambiguousPawns: 0, conflictingTeam: 0, unmatchedKillDamage: 0, unverifiedFieldLayout: 0, unverifiedEventLayout: 0,
    malformedEffects: 0, noEffectPosition: 0, invalidPhaseOrder: 0, duplicateBoundaries: 0, unsegmented: 0, unplacedCast: 0, verifiedKillCredit: 0,
  }
  private actors = new ActorHistory()
  private rounds = new RoundObservations(this.diagnostics, (id, t) => forms.has(actorName(this.actors.path(id, t))) ?
    this.actors.controlledBody(id, t, this.spawn, this.roster) : id)
  private gear = new Gear(this.actors, this.updates, this.diagnostics)
  private spike = new SpikeObservations(this.actors)
  private fields = new Fields(this.actors, this.gear, this.diagnostics, this.rpc.bind(this), this.prop.bind(this))
  private tags: Map<number, string>
  private layouts: Map<string, Row>
  private motion?: MotionReader
  private strictDeaths: boolean
  private ambiguousOrigin: boolean
  private end = 0
  readonly tables: Record<string, number> = {}
  readonly notes = ['Partial projection. Use the Python packer for complete supported layers.']

  constructor(private manifest: Row, private mode: 'valplay' | 'jsonl', private fieldCompanion = false) {
    const adapter = record(manifest.adapter) ? manifest.adapter : {}
    this.strictDeaths = mode === 'valplay' &&
      ((num(manifest.bundle_schema_version) ?? 0) >= 2 || (num(adapter.schema_version) ?? 0) >= 2)
    const losses = record(adapter.losses) ? adapter.losses : {}
    this.ambiguousOrigin = (num(losses.fabricated_shot_locations) ?? 0) > 0
    this.tags = firingTags(manifest)
    this.layouts = componentLayouts(manifest)
    if (Array.isArray(manifest.players)) for (const player of manifest.players) {
      if (!record(player) || !time(player.actor_net_guid) || !player.actor_net_guid) {
        this.partialRoster = true
        continue
      }
      if (this.roster.has(player.actor_net_guid)) throw new ViewerError('manifestError')
      this.roster.add(player.actor_net_guid)
      this.rounds.subject(player.actor_net_guid, player.subject)
      const history = Array.isArray(player.character_net_guids) ? player.character_net_guids : []
      for (const pawn of [...history, player.character_net_guid]) {
        if (time(pawn) && pawn) this.claim(pawn, player.actor_net_guid)
      }
    }
  }

  private claim(pawn: number, state: number) {
    if (!state || this.ambiguous.has(pawn)) return
    if (this.roster.size && !this.roster.has(state)) { this.partialRoster = true; return }
    const observed = this.spawn.get(pawn)
    if (observed && observed !== state) {
      this.spawn.delete(pawn)
      this.ambiguous.add(pawn)
      this.diagnostics.ambiguousPawns++
    } else this.spawn.set(pawn, state)
  }

  private movement(r: Row) {
    if (!this.motion) {
      this.fields.flush()
      for (const { t, pawn } of this.recoveries) {
        const state = this.spawn.get(pawn)
        if (state && this.timerEnds.delete(t + '/' + state) && agentCode(this.actors.path(pawn, t)) === 'Grenadier') {
          this.temporary.push({ t, state, temporary: null })
        }
      }
      const points = this.references.filter(ref => ['kill', 'revive'].includes(ref.event.kind)).map(ref => ref.event.t)
      for (const { t } of this.temporary) points.push(t)
      this.motion = new MotionReader(this.actors.samples, this.spawn,
        points.concat(this.rounds.timeline.map(e => e.t), this.rounds.phases.map(([t]) => t)), this.diagnostics, this.resets)
    }
    this.end = Math.max(this.end, this.motion.receive(r))
  }

  timelineSchema(header: Row) {
    if (Array.isArray(header.columns)) this.strictDeaths = true
  }

  private deathLayout(t: number, r: Row) {
    if (!this.strictDeaths && !('time2_ms' in r || 'payload_name' in r || 'payload_tag' in r || 'payload_seconds' in r)) {
      this.diagnostics.legacyDeathLayout++
      return true
    }
    return r.payload_tag === 8 && r.payload_name === 'EReplayEventGroup::CharacterDeath' &&
      (this.mode === 'valplay' ? r.time2_ms : r.time2) === t && finite(r.payload_seconds) &&
      Math.abs(Math.fround(r.payload_seconds) * 1000 - t) <= 1.001 &&
      time(r.word0) && r.word0 <= 0xffffffff && time(r.word1) && r.word1 <= 0xffffffff
  }

  private server(t: number, r: Row) {
    const group = str(r.event_group) ?? str(r.group) ?? ''
    if (group === 'roundStarted') this.rounds.timeline.push({ t, number: time(r.word0) ? r.word0 : undefined })
    else if (group === 'characterUltimateUsed') this.diagnostics.ultimateMarkers++
    else if (Object.hasOwn(groups, group)) {
      if (group === 'spikePlanted') this.spike.planted(t)
      const invalid = group === 'characterDeath' && !this.deathLayout(t, r)
      if (invalid) this.diagnostics.unverifiedEventLayout++
      this.references.push({ event: { t, kind: groups[group] }, pawn: !invalid && group.startsWith('character') ? num(r.word0) : undefined,
        target: !invalid && group === 'characterDeath' ? num(r.word1) : undefined })
    }
  }

  private prop(t: number, id: number, k: string, v: unknown, group?: string, component = 0, packet?: unknown) {
    if (component && component !== id && classes.actorOnly.includes(k)) return
    if (k === 'SpawnedCharacter') this.actors.observe(t, id, k, v, packet)
    if (k === 'SpawnedCharacter' && time(v) && v) {
      this.claim(v, id)
      this.gear.record(t, () => this.gear.activate(t, v))
    }
    else if (k === 'RuntimeRadius' && group === '/Script/ShooterGame.AbilityRadiusComponent' && finite(v)) {
      this.actors.radius(t, id, component, v)
    } else if (k === 'Subject') this.rounds.subject(id, v)
    else if (k === '241' && group === '/Script/ShooterGame.BombTeamComponent' && !this.teamConflicts.has(id)) {
      const code = record(v) && v.BitCount === 8 ? v.Data : v
      const value = code === 0 || code === 'AA==' ? 'Red' : code === 1 || code === 'AQ==' ? 'Blue' : undefined
      if (value && this.teams.has(id) && this.teams.get(id) !== value) {
        this.teams.delete(id)
        this.teamConflicts.add(id)
        this.diagnostics.conflictingTeam++
      } else if (value) this.teams.set(id, value)
    } else if (Object.hasOwn(scalars, k) && finite(v)) {
      this.updates.push({ state: id, changes: { t, [scalars[k as keyof typeof scalars]]: v } })
    } else if (k === 'AggregateKills' && time(v)) {
      const prior = this.killCounts.get(id)
      if (prior !== undefined && v > prior) {
        const times = this.increases.get(id) ?? new Map<number, number>()
        times.set(t, (times.get(t) ?? 0) + v - prior)
        this.increases.set(id, times)
      }
      this.killCounts.set(id, v)
    } else if ((k === 'bUltimateActive' || k === 'UltimateActive') && typeof v === 'boolean') {
      const current = this.ultimate.get(id)
      if (v && !current) {
        const event: ReplayEvent = { t, kind: 'ultimate' }
        this.references.push({ state: id, event })
        this.ultimate.set(id, event)
      } else if (!v) {
        if (current && current.t <= t) current.end = t
        this.ultimate.set(id, undefined)
      }
    } else if ((k === 'CurrentEquippable' || k === 'NewCurrentEquippable') && time(v)) {
      this.gear.record(t, () => this.gear.equip(t, id, v, k === 'CurrentEquippable'))
    } else if (k === 'CurrentRegenPool') this.gear.record(t, () => this.gear.pool(t, id, v))
    else if (k.startsWith('RoundResults') || k === 'AbilityCastsThisRound') this.rounds.property(t, id, component, k, v, packet)
    else {
      if (k === 'Owner' && time(v)) this.gear.record(t, () => this.gear.owner(t, id, v))
      if (actorProperties.has(k)) this.actors.observe(t, id, k, v, packet)
      if (spikeProperties.has(k)) this.spike.property(t, id, k, v, packet, group)
    }
  }

  private rpc(t: number, id: number, component: number, name: string, payload: Row, order?: FieldOrder) {
    if (wallRpc(name)) this.actors.wall(t, id, name, payload)
    else if (name.startsWith('Bomb')) this.spike.rpc(t, id, component, name, payload, order)
    else if (name === 'MulticastSetPhase' && time(payload.NewPhase)) this.rounds.phases.push([t, payload.NewPhase])
    else if (name === 'MulticastResetForRespawn') {
      const pose = resetPose(t, payload), packet = num(order?.packet)
      const life = pose && this.actors.life(pose.body, t, packet)
      if (pose && life) this.resets.push({ ...pose, life, packet })
    } else if (name.startsWith('MulticastReceivePlayerTemporaryDeathEvent') && time(payload.DownedPlayer)) {
      this.temporary.push({ t, state: payload.DownedPlayer, temporary: payload.bRecoversInstantly === true ? 'instant' : 'down' })
    } else if (name === 'MulticastRecoverWhileDowned' && Object.hasOwn(payload, 'RecoveredByPlayer')) {
      this.recoveries.push({ t, pawn: id })
    } else if (name === 'MulticastEndDownedTimer') {
      this.timerEnds.add(t + '/' + id)
    } else if (name === 'MulticastReceivePlayerResurrectEvent' && time(payload.ResurrectedPlayer)) {
      this.references.push({ state: payload.ResurrectedPlayer, caster: num(payload.ResurrectorPlayer), event: { t, kind: 'revive' } })
    } else if (name === 'AbilityCastsThisRound') {
      this.rounds.begin(t, id, component, order?.packet)
      this.rounds.commit(num(payload.capacity))
    } else if (name.startsWith('AbilityCastsThisRound[')) {
      this.rounds.patch(t, id, component, Number(name.split('[')[1].slice(0, -1)), payload, order?.packet)
    } else if (name === 'ReplayPlayContinuousEffectAtLocation') {
      if (this.fieldCompanion) return // Already represented by valorant_shot_received.
      const ref = shot(t, payload, this.tags, this.actors, this.diagnostics)
      if (ref) this.references.push(ref)
    } else if (name.startsWith('MulticastNotifyDamage_')) {
      this.gear.reading(t, id, component, name, payload, order?.packet)
      if (!finite(payload.DamageDealt)) return
      const item = record(payload.EquippableUsed) ? num(payload.EquippableUsed.NetGuid) : num(payload.EquippableUsed)
      const causer = num(payload.DamageCauser), packet = num(order?.packet)
      let cause: string | undefined
      if (this.fieldCompanion) {
        const key = damageKey(t, id, component, name, payload)
        const grouped = this.pairedDamage.get(key)
        if (!grouped) throw new ViewerError('fieldCompanionError')
        cause = grouped.cause
        if (!--grouped.count) this.pairedDamage.delete(key)
      } else cause = this.actors.path(causer, t, packet)
      const killed = payload.bDamageKilledTarget ?? payload.DamageKilledTarget
      this.references.push({ state: num(payload.DamagerPlayerState), target: id, credit: killed === true ? num(payload.KillCreditPlayerState) : undefined,
        source: { item, cause, type: num(payload.DamageType), packet },
        event: { t, kind: 'damage', at: vector(payload.DamageImpactLocation), amount: payload.DamageDealt, taken: num(payload.DamageTaken),
          lethal: typeof killed === 'boolean' ? killed : undefined, ...hitFlags(payload) } })
    } else if (name === 'MulticastNotifySetLife' || name === 'MulticastNotifyHeal' ||
        name === 'MulticastSectionLifeChange' || name === 'MulticastNotifyOverhealDecay') {
      this.gear.reading(t, id, component, name, payload, order?.packet)
    } else if (actorProperties.has(name)) this.actors.observe(t, id, name, payload.Translation, order?.packet)
  }

  receive(r: Row, table: string) {
    if (table === 'movement') return this.movement(r)
    if (table === 'net_guids') {
      if (this.mode === 'valplay' && (!time(r.net_guid) || !r.net_guid || this.actors.registry.has(r.net_guid) ||
          typeof r.path !== 'string' || r.outer_net_guid != null && !time(r.outer_net_guid))) throw new ViewerError('registryError')
      if (time(r.net_guid) && r.net_guid) {
        if (typeof r.path === 'string') this.actors.registry.set(r.net_guid, { path: r.path, outer: num(r.outer_net_guid) })
        else this.actors.registry.delete(r.net_guid)
      }
      return
    }
    const t = r.time_ms ?? r.time1
    if (!time(t)) {
      if (table === 'fields') this.fields.flush()
      return
    }
    const trailingClose = (r.event === 'close' || r.type === 'actor_closed') &&
      time(this.manifest.duration_ms) && t === this.manifest.duration_ms + 1
    if (!trailingClose) this.end = Math.max(this.end, t)
    const id = time(r.actor_net_guid) ? r.actor_net_guid : 0
    if (this.mode === 'valplay' && this.tables.net_guids !== undefined) {
      const group = table === 'fields' ? r.group_path : r.export_group_path
      const k = group === '/Script/ShooterGame.AmmoComponent' ? 'AuthResourceAmount' :
        group === '/Script/ShooterGame.EquippableStateMachineComponent' ? 'CurrentState' :
        group === '/Script/ShooterGame.AbilityRadiusComponent' ? 'RuntimeRadius' : undefined
      if (k && (r.field_name === k || record(r.payload) && k in r.payload) &&
          (!time(r.object_net_guid) || this.actors.registry.get(r.object_net_guid)?.outer !== id)) throw new ViewerError('registryError')
    }
    if (table === 'fields') return this.fields.receive(t, id, r)
    if (table === 'actors') {
      if (r.event === 'open' || r.event === 'close') this.actors.actor(t, id, r.event === 'open', str(r.class_path),
        vector([r.spawn_x, r.spawn_y, r.spawn_z]), num(r.spawn_yaw), num(r.packet_id))
    } else if (r.type === 'server_timeline_event' || typeof r.group === 'string') this.server(t, r)
    else if (r.type === 'actor_spawned' || r.type === 'actor_closed') {
      this.actors.actor(t, id, r.type === 'actor_spawned', str(r.replication_class_path), vector(r.location),
        record(r.rotation) ? num(r.rotation.yaw) : undefined, num(r.packet_id))
    } else if (r.type === 'export_group_received' && record(r.payload)) {
      const group = str(r.export_group_path)
      const layout = this.layouts.get(group ?? '')
      if (layout && typeof layout.field_name === 'string' && Object.hasOwn(r.payload, layout.field_name)) {
        this.fields.receive(t, id, { ...layout, group_path: group, object_net_guid: r.object_net_guid,
          value_f64: r.payload[layout.field_name] })
      }
      const packet = r.packet_id ?? Symbol()
      for (const [k, v] of Object.entries(r.payload)) {
        if (k !== 'RuntimeRadius') this.prop(t, id, k, v, group, num(r.object_net_guid) ?? 0, packet)
      }
    } else if (r.type === 'valorant_shot_received' && record(r.shot)) {
      const s = r.shot
      if (!time(s.firing_player_state)) return
      const equipped = record(s.equippable) ? publicWeapon(s.equippable.name) : undefined
      const resolved = firingWeapon(this.actors, num(s.firing_state), t)
      if (equipped && resolved && equipped !== resolved) throw new ViewerError('registryError')
      const location = vector(s.location)
      const ambiguous = this.ambiguousOrigin && location?.every(v => v === 0)
      if (ambiguous) this.diagnostics.ambiguousShotOrigin++
      this.references.push({ state: s.firing_player_state, event: { t, kind: 'shot',
        at: ambiguous ? undefined : location, ...shotDirections(s.attack_vectors, s.num_projectiles, this.diagnostics),
        weapon: equipped ?? resolved, ammo: num(s.ammo_remaining),
        burst: num(s.burst_shot_number) } })
    } else if (r.type === 'rpc_received' && typeof r.function_name === 'string') {
      const name = r.function_name, payload = record(r.payload) ? r.payload : {}
      if (this.fieldCompanion) {
        // Valplay orders RPCs and closures by packet, but omits the actor packet IDs.
        if (name.startsWith('MulticastNotifyDamage_') && finite(payload.DamageDealt)) {
          const key = damageKey(t, id, num(r.object_net_guid) ?? 0, name, payload)
          const cause = this.actors.path(num(payload.DamageCauser), t, num(r.packet_id))
          const group = this.pairedDamage.get(key)
          if (!group) this.pairedDamage.set(key, { count: 1, cause })
          else {
            group.count++
            if (group.cause !== cause) group.cause = undefined
          }
        }
        return
      }
      if (wallRpc(name)) {
        const path = this.actors.life(id, t, num(r.packet_id))?.path
        const coords = (!r.object_net_guid || r.object_net_guid === id) &&
          wallPayload(path, name, fieldsOf(this.manifest, exportedClass(path) + ':' + name), payload)
        if (coords) this.actors.wall(t, id, name, coords)
        else this.diagnostics.rejectedWallPoint++
      } else this.rpc(t, id, num(r.object_net_guid) ?? 0, name, payload,
        { packet: r.packet_id, channel: undefined, group: r.export_group_path })
    }
  }

  private players() {
    const players: Player[] = [], playerId = new Map<number, number>()
    const tracks = new Map<number, Track>()
    const anonymous = !this.spawn.size && !this.ambiguous.size
    const add = (state: number, agent: string | null) => {
      const id = players.length + 1
      playerId.set(state, id)
      players.push({ id, label: (anonymous ? 'Actor ' : 'Player ') + id, agent,
        team: anonymous ? null : this.teams.get(state) ?? null })
      return id
    }
    if (anonymous) this.notes.push('No body ownership data. Each moving actor has a separate anonymous label.')
    else {
      const states = this.roster.size ? this.roster : new Set(this.spawn.values())
      const agents = new Map<number, string | null>()
      for (const [pawn, state] of this.spawn) {
        const agent = agentCode(this.actors.path(pawn))
        if (agent) agents.set(state, agents.has(state) && agents.get(state) !== agent ? null : agent)
      }
      const ambiguousAgents = [...agents.values()].filter(agent => agent === null).length
      if (ambiguousAgents) Object.assign(this.diagnostics, { ambiguousAgents })
      for (const state of [...states].sort((a, b) => a - b)) add(state, agents.get(state) ?? null)
    }
    for (const [pawn, samples] of this.actors.samples) {
      const path = this.actors.path(pawn), leaf = actorName(path)
      const owner = anonymous ? pawn : this.spawn.get(pawn)
      if (!owner || forms.has(leaf) || anonymous && path && !/_PC$/i.test(leaf)) {
        this.diagnostics.filteredPawns++
        continue
      }
      const p = playerId.get(owner) ?? add(owner, agentCode(path) ?? null)
      const track = tracks.get(p) ?? { p, samples: [] }
      mergeTracks(track, samples, this.diagnostics)
      tracks.set(p, track)
    }
    if (!tracks.size) throw new ViewerError('movementError')
    const resolve: Resolve = (pawn, state) => anonymous && state !== undefined ? undefined :
      playerId.get(state ?? (anonymous ? pawn : this.spawn.get(pawn ?? 0)) ?? 0)
    return { tracks: [...tracks.values()].sort((a, b) => a.p - b.p), players, resolve, anonymous }
  }

  finish(): Bundle {
    this.fields.flush()
    if (this.pairedDamage.size) throw new ViewerError('fieldCompanionError')
    this.motion?.flush()
    const { tracks, players, resolve, anonymous } = this.players()
    const events = this.actors.effects(resolve, players, this.diagnostics)
    const declared = time(this.manifest.duration_ms) ? this.manifest.duration_ms : 0
    const duration = Math.max(this.end, declared)
    const rounds = this.rounds.build(duration, events, resolve, this.diagnostics, this.notes)
    for (const { event, pawn, state, target, caster, credit, source } of this.references) {
      const p = resolve(pawn, state), victim = resolve(target)
      if (event.kind === 'damage' && !victim) continue
      if (source) {
        const path = source.item ? this.actors.itemPath(source.item, event.t, source.packet) :
          source.cause?.includes('/Ability_') ? source.cause : undefined
        event.weapon = damageLabel(path, this.actors.path(source.type, event.t))
      }
      if ((pawn || state) && !p || target && !victim) this.diagnostics.unresolved++
      if (p) event.p = p
      if (caster) event.caster = resolve(undefined, caster)
      if (credit && credit !== state) event.credit = resolve(undefined, credit)
      if (victim) event.target = victim
      events.push(event)
    }
    this.spike.append(events, rounds, resolve, players, this.diagnostics)
    events.sort((a, b) => a.t - b.t)
    const last = rounds.at(-1)!
    last.end = Math.max(last.end, events.at(-1)?.t ?? 0)
    this.gear.finalize(rounds, players, events, resolve)
    const states: State[] = []
    for (const update of this.updates) {
      const p = resolve(update.pawn, update.state)
      if (p) states.push({ p, ...update.changes })
    }
    for (const { state, t, temporary } of this.temporary) {
      const p = resolve(undefined, state)
      if (p && (temporary === 'instant' || players[p - 1].agent === 'Grenadier')) states.push({ p, t, temporary })
    }
    states.sort((a, b) => a.t - b.t)
    last.end = Math.max(last.end, states.at(-1)?.t ?? 0)
    this.enrichKills(events, rounds, resolve)
    const { counts, layers } = coverage({ players, rounds, tracks, events, states })
    counts.respawnPoses = this.motion?.attachCuts(resolve, tracks) ?? 0
    if (counts.respawnPoses) layers.respawnPoses = 'partial'
    layers.players = anonymous || !this.roster.size || this.partialRoster || this.ambiguous.size ? 'partial' : 'present'
    if (this.tables.events !== undefined && this.strictDeaths) {
      layers.kill = !counts.kill ? 'empty' : counts.identifiedDeaths < counts.kill ? 'partial' : 'present'
    }
    layers.identifiedDeaths = layers.kill
    return validate({
      format: 'vrfview', version: 1, map: publicMap(this.manifest, this.diagnostics), players, rounds, states, tracks, events,
      provenance: { source: this.mode, build: publicBuild(this.manifest.replay_build), redacted: true,
        vrfkitVersion: null, roster: anonymous ? 'actors' : 'players', notes: this.notes, counts, layers, diagnostics: this.diagnostics,
        manifest: { quality: metrics(this.manifest.quality, 'quality'), adapter: metrics(this.manifest.adapter, 'adapter'),
          duration_ms: time(this.manifest.duration_ms) ? this.manifest.duration_ms : null }, tables: this.tables, sampleHz: 12 },
    })
  }

  private enrichKills(events: ReplayEvent[], rounds: Round[], resolve: Resolve) {
    const increases = new Map<number, Map<number, number>>()
    for (const [state, times] of this.increases) {
      const p = resolve(undefined, state)
      if (p) increases.set(p, times)
    }
    const candidate = (death: ReplayEvent, hit: ReplayEvent) => {
      const p = hit.credit ?? hit.p
      return !!p && p !== death.target && (!death.p || death.p === death.target) && hit.t >= death.t &&
        hit.t <= death.t + 50 && increases.get(p)?.has(hit.t) === true
    }
    const groups: ReplayEvent[][] = rounds.map(() => [])
    for (const e of events) if ((e.kind === 'kill' || e.kind === 'damage' && e.lethal) && e.t >= rounds[0].start) {
      groups[roundIndex(rounds, e.t)].push(e)
    }
    for (const [index, group] of groups.entries()) {
      const hits = lethalContacts(group, rounds[index], candidate)
      const claims = new Map<string, ReplayEvent[]>()
      const unmatched: ReplayEvent[] = []
      for (const e of group) if (e.kind === 'kill' && e.target) {
        const hit = hits.get(e)
        if (e.p && e.p !== e.target) {
          const times = increases.get(e.p)
          if (!hit) unmatched.push(e)
          else if (times?.has(hit.t)) times.set(hit.t, times.get(hit.t)! - 1)
        } else if (hit && candidate(e, hit)) {
          const key = (hit.credit ?? hit.p) + '/' + hit.t
          const list = claims.get(key) ?? []
          list.push(e)
          claims.set(key, list)
        }
      }
      for (const list of claims.values()) {
        const hit = hits.get(list[0])!, p = (hit.credit ?? hit.p)!
        const reserved = unmatched.filter(e => e.p === p && e.t <= hit.t && hit.t <= e.t + 50).length
        if (list.length + reserved <= increases.get(p)!.get(hit.t)!) {
          for (const e of list) e.p = p
          this.diagnostics.verifiedKillCredit += list.length
        }
      }
      for (const e of group) if (e.kind === 'kill' && e.target) {
        const hit = hits.get(e)
        const credit = hit?.credit ?? hit?.p
        if (!hit || credit && e.p && e.p !== credit) { this.diagnostics.unmatchedKillDamage++; continue }
        const { weapon, head, hitRegion, zoomed, wallbang, at } = hit
        Object.assign(e, { weapon, head, hitRegion, zoomed, wallbang, at })
      }
    }
  }
}
