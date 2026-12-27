/** Collect only the fields needed to project Valplay or Parquet JSONL. */
import { ViewerError, results as resultNames } from './i18n.js'
import { KINDS, STRIDE, finite, record, spatial, timestamp as time, validate } from './model.js'
import type { Bundle, Player, ReplayEvent, Round, State, Status, Team, Track, Vec } from './model.js'
import { groups, mergeTracks, metrics, num, opposite, placed, publicBuild, publicMap, publicWeapon, str, team, vector, weapon } from './interchange.js'
import type { Row } from './interchange.js'
import { roundIndex } from './playback.js'

type Ref = { state?: number, pawn?: number, target?: number, caster?: number, event: ReplayEvent }
export class Projection {
  private timeline: { t: number, number?: number }[] = []
  private phases: [number, number][] = []
  private results = new Map<number, Row>()
  private resultFields = new Map<string, Row>()
  private samples = new Map<number, number[]>()
  private spawn = new Map<number, number>()
  private ambiguous = new Set<number>()
  private teams = new Map<number, Team>()
  private teamConflicts = new Set<number>()
  private classes = new Map<number, string>()
  private effects = new Map<number, ReplayEvent>()
  private updates: { state?: number, pawn?: number, equipment?: number, changes: Omit<State, 'p'> }[] = []
  private references: Ref[] = []
  private plants: { t: number, at?: Vec, actor?: number }[] = []
  private defuses: { t: number, actor: number }[] = []
  private siteReports: { t: number, site?: string }[] = []
  private ultimate = new Map<number, ReplayEvent | undefined>()
  private diagnostics = {
    skippedMovement: 0, duplicateTimes: 0, parked: 0, unresolved: 0, filteredPawns: 0, nonFinite: 0,
    omittedPlantSite: 0, conflictingPlantSite: 0, ultimateMarkers: 0,
    ambiguousPawns: 0, conflictingTeam: 0, unmatchedKillDamage: 0,
  }
  private end = 0
  readonly tables: Record<string, number> = {}
  readonly notes = ['Partial projection. Use the Python packer for complete supported layers.']

  constructor(private manifest: Row, private mode: 'valplay' | 'jsonl') {
    if (Array.isArray(manifest.players)) for (const player of manifest.players) {
      if (!record(player) || !time(player.actor_net_guid)) continue
      const history = Array.isArray(player.character_net_guids) ? player.character_net_guids : []
      for (const pawn of [...history, player.character_net_guid]) {
        if (time(pawn) && pawn) this.claim(pawn, player.actor_net_guid)
      }
    }
  }

  private claim(pawn: number, state: number) {
    if (!state || this.ambiguous.has(pawn)) return
    const observed = this.spawn.get(pawn)
    if (observed && observed !== state) {
      this.spawn.delete(pawn)
      this.ambiguous.add(pawn)
      this.diagnostics.ambiguousPawns++
    } else this.spawn.set(pawn, state)
  }

  movement(r: Row) {
    const guid = r.shooter_character_net_guid ?? r.character_net_guid, t = r.time_ms
    const pos = record(r.position) ? r.position : undefined
    const x = pos?.x ?? r.pos_x, y = pos?.y ?? r.pos_y, z = pos?.z ?? r.pos_z
    if (!time(guid) || !guid || !time(t) || !spatial(x) || !spatial(y) || !spatial(z) || !spatial(r.yaw) || !spatial(r.pitch)) {
      this.diagnostics.skippedMovement++
      this.diagnostics.nonFinite += [t, x, y, z, r.yaw, r.pitch].filter(n => typeof n === 'number' && !finite(n)).length
      return
    }
    if (Math.abs(x + 50000) <= 2000 && Math.abs(z + 49900) <= 2000) {
      this.diagnostics.parked++
      return
    }
    let samples = this.samples.get(guid)
    if (!samples) { samples = []; this.samples.set(guid, samples) }
    const last = samples.length - STRIDE
    // Keep the first sample per 12 Hz bin and a provisional tail. Only throw
    // away the tail once the next observation rules out a gap or track end.
    if (last >= 0 && samples[last] === t) {
      samples.length = last
      this.diagnostics.duplicateTimes++
    } else if (last >= 0 && t < samples[last]) {
      this.diagnostics.skippedMovement++
      return
    } else if (last >= STRIDE && t - samples[last] <= 1000 &&
      Math.floor(samples[last] * 12 / 1000) === Math.floor(samples[last - STRIDE] * 12 / 1000)) {
      samples.length = last
    }
    samples.push(t, x, y, z, r.yaw, r.pitch)
    this.end = Math.max(t, this.end)
  }

  private server(t: number, group: string, a?: number, b?: number) {
    if (group === 'roundStarted') this.timeline.push({ t, number: time(a) ? a : undefined })
    else if (Object.hasOwn(groups, group)) {
      if (group === 'characterUltimateUsed') this.diagnostics.ultimateMarkers++
      this.references.push({ event: { t, kind: groups[group] }, pawn: group.startsWith('character') ? a : undefined,
        target: group === 'characterDeath' ? b : undefined })
    }
  }

  private actor(t: number, guid: number, opening: boolean, path?: string, at?: Vec) {
    if (opening && path) {
      this.classes.set(guid, path)
      const kind = placed(path)
      if (kind && at && !this.effects.has(guid)) {
        const effectAgent = path.match(/\/Characters\/([a-z]{2,24})\//i)?.[1]
        const event: ReplayEvent = { t, kind, at, effectAgent }
        if (effectAgent === 'Gumshoe' && kind === 'trap' && /cage/i.test(path.split('/').at(-1)!)) event.slot = 4
        this.effects.set(guid, event)
        this.references.push({ event })
      }
    } else if (!opening) {
      const effect = this.effects.get(guid)
      if (effect && t >= effect.t) effect.end = t
      this.effects.delete(guid)
    }
  }

  private prop(t: number, guid: number, k: string, v: unknown, group?: string) {
    if (k === 'SpawnedCharacter' && time(v) && v) this.claim(v, guid)
    if (k === '241' && group === '/Script/ShooterGame.BombTeamComponent' && !this.teamConflicts.has(guid)) {
      const code = record(v) && v.BitCount === 8 ? v.Data : v
      const value = code === 0 || code === 'AA==' ? 'Red' : code === 1 || code === 'AQ==' ? 'Blue' : undefined
      if (value && this.teams.has(guid) && this.teams.get(guid) !== value) {
        this.teams.delete(guid)
        this.teamConflicts.add(guid)
        this.diagnostics.conflictingTeam++
      } else if (value) this.teams.set(guid, value)
    }
    if (k === 'BombDefusedRPC.DefusingCharacter' && time(v) && v) this.defuses.push({ t, actor: v })
    if (k === 'MulticastReceivePlayerResurrectEvent.ResurrectedPlayer' && time(v) && v) {
      this.references.push({ state: v, event: { t, kind: 'revive' } })
    }
    if (k === 'Money' && finite(v)) this.updates.push({ state: guid, changes: { t, credits: v } })
    if (k === 'NumUltimatePoints' && finite(v)) this.updates.push({ state: guid, changes: { t, ult: v } })
    if ((k === 'bUltimateActive' || k === 'UltimateActive') && typeof v === 'boolean') {
      const current = this.ultimate.get(guid)
      if (v && !current) {
        const event: ReplayEvent = { t, kind: 'ultimate' }
        this.references.push({ state: guid, event })
        this.ultimate.set(guid, event)
      } else if (!v) {
        if (current && current.t <= t) current.end = t
        this.ultimate.set(guid, undefined)
      }
    }
    if (k === 'AggregateAssists' && finite(v)) this.updates.push({ state: guid, changes: { t, assists: v } })
    if ((k === 'CurrentEquippable' || k === 'NewCurrentEquippable') && time(v)) {
      this.updates.push({ pawn: guid, equipment: v, changes: { t } })
    }
    const resultField = /^RoundResults\[(\d+)\]\.(RoundNumber|WinningTeam|WinningTeamRole|RoundResult)$/.exec(k)
    if (resultField) {
      const row = this.resultFields.get(resultField[1]) ?? {}
      row[resultField[2]] = v
      this.resultFields.set(resultField[1], row)
    }
    if (k === 'RoundResults' && Array.isArray(v)) {
      for (const row of v) if (record(row) && time(row.RoundNumber)) this.results.set(row.RoundNumber, row)
    }
    if (k === 'MulticastSetPhase.NewPhase' && time(v)) this.phases.push([t, v])
    if (k === 'Owner' && time(v) && this.classes.get(guid)?.includes('BombEquippable')) {
      if (this.spawn.has(v)) this.references.push({ event: { t, kind: 'carry' }, pawn: v })
      else if (/GroundPickup|PickupProjectile/.test(this.classes.get(v) ?? '')) this.references.push({ event: { t, kind: 'drop' } })
    }
    if (k === 'TimeRemainingToExplode' && finite(v)) this.references.push({ event: { t, kind: 'fuse', seconds: v } })
    if (k === 'DefuseProgress' && finite(v)) this.references.push({ event: { t, kind: 'progress', seconds: v } })
    if (k === 'CurrentDefuser' && time(v)) this.references.push({ event: { t, kind: 'defusing', active: !!v }, pawn: v || undefined })
    if (k === 'PlantedAtSite' || k === 'BombPlantedRPC.PlantSite' || k === 'BombPlantedRPC') {
      this.siteReports.push({ t, site: k !== 'BombPlantedRPC' && time(v) ? 'ABC'[v] : undefined })
    }
  }

  receive(r: Row, table: string) {
    if (table === 'movement') return this.movement(r)
    const t = r.time_ms ?? r.time1
    if (!time(t)) return
    this.end = Math.max(this.end, t)
    const guid = num(r.actor_net_guid) ?? 0
    const payload: Row = record(r.payload) ? r.payload : {}
    if (table === 'actors') {
      if (r.event !== 'dormant') this.actor(t, guid, r.event === 'open', str(r.class_path),
        vector([r.spawn_x, r.spawn_y, r.spawn_z]))
    } else if (table === 'fields') {
      const k = str(r.field_name)
      if (!k) return
      if (k === '241' && r.compatible_checksum != null && r.compatible_checksum !== 965928656) return
      const v = r.value_i64 ?? r.value_f64 ?? r.value_bool ?? r.value_str
      this.prop(t, guid, k, v, str(r.group_path))
      if (k === '241' && r.bit_count === 8 && (r.raw_bits === '00' || r.raw_bits === '01')) {
        this.prop(t, guid, k, Number(r.raw_bits), str(r.group_path))
      }
      if (k === 'BombPlantedRPC.PlantLocation') this.plants.push({ t, at: vector(v) })
    } else if (r.type === 'server_timeline_event' || typeof r.group === 'string') {
      this.server(t, str(r.event_group) ?? str(r.group) ?? '', num(r.word0), num(r.word1))
    } else if (r.type === 'actor_spawned' || r.type === 'actor_closed') {
      this.actor(t, guid, r.type === 'actor_spawned', str(r.replication_class_path), vector(r.location))
    } else if (r.type === 'export_group_received') {
      for (const k of Object.keys(payload)) this.prop(t, guid, k, payload[k], str(r.export_group_path))
    } else if (r.type === 'valorant_shot_received' && record(r.shot)) {
      const s = r.shot
      if (!time(s.firing_player_state)) return
      this.references.push({ state: s.firing_player_state, event: { t, kind: 'shot',
        at: vector(s.location), vector: Array.isArray(s.attack_vectors) ? vector(s.attack_vectors[0]) : undefined,
        weapon: record(s.equippable) ? publicWeapon(s.equippable.name) : undefined, ammo: num(s.ammo_remaining),
        burst: num(s.burst_shot_number) } })
    } else if (r.type === 'rpc_received') {
      if (r.function_name === 'MulticastSetPhase' && finite(payload.NewPhase)) this.phases.push([t, payload.NewPhase])
      if (r.function_name === 'BombDefusedRPC') this.prop(t, guid, 'BombDefusedRPC.DefusingCharacter', payload.DefusingCharacter)
      if (r.function_name === 'MulticastReceivePlayerResurrectEvent' && time(payload.ResurrectedPlayer)) {
        this.references.push({ state: payload.ResurrectedPlayer, caster: num(payload.ResurrectorPlayer),
          event: { t, kind: 'revive' } })
      }
      if (r.function_name === 'BombPlantedRPC') {
        this.plants.push({ t, at: vector(payload.PlantLocation), actor: num(payload.BombPlanter) })
        if ('PlantSite' in payload) this.prop(t, guid, 'BombPlantedRPC.PlantSite', payload.PlantSite)
      }
      if (str(r.function_name)?.startsWith('MulticastNotifyDamage_') && finite(payload.DamageDealt)) {
        const w = record(payload.EquippableUsed) ? num(payload.EquippableUsed.NetGuid) : undefined
        this.references.push({ state: num(payload.DamagerPlayerState), target: guid, event: {
          t, kind: 'damage', at: vector(payload.DamageImpactLocation), amount: payload.DamageDealt,
          lethal: typeof payload.DamageKilledTarget === 'boolean' ? payload.DamageKilledTarget : undefined,
          head: typeof payload.DamagedBone === 'string' ? payload.DamagedBone.toLowerCase() === 'head' : undefined,
          wallbang: typeof payload.IsWallPenetration === 'boolean' ? payload.IsWallPenetration : undefined,
          weapon: w ? weapon(this.classes.get(w)) : undefined,
        } })
      }
    }
  }

  private rounds(): Round[] {
    for (const row of this.resultFields.values()) if (time(row.RoundNumber)) this.results.set(row.RoundNumber, row)
    const starts = this.timeline.sort((a, b) => a.t - b.t).filter((entry, i, list) =>
      !i || entry.t !== list[i - 1].t || entry.number !== list[i - 1].number)
    this.phases.sort((a, b) => a[0] - b[0])
    if (!starts.length) {
      let started = false
      for (const [t, code] of this.phases) {
        if (code === 3 && !started && starts.at(-1)?.t !== t) { starts.push({ t }); started = true }
        else if (code === 2 || code === 4 || code === 5) started = false
      }
      if (!starts.length) {
        starts.push({ t: 0 })
        this.notes.push('No played rounds supplied. Showing one recording interval.')
      }
    }
    const resets = [...new Set(this.phases.filter(([, code]) => code === 2).map(([t]) => t))]
    let previous = -1, cursor = 0
    for (const start of starts) {
      const native = start.t
      const first = cursor
      while (cursor < resets.length && resets[cursor] <= native) cursor++
      if (cursor === first + 1 && resets[first] > previous) start.t = resets[first]
      previous = native
    }
    this.end = Math.max(this.end, time(this.manifest.duration_ms) ? this.manifest.duration_ms : 0, starts.at(-1)!.t + 1)
    return starts.map(({ t, number }, i) => {
      const end = starts[i + 1]?.t ?? this.end
      const phase = (v: number) => this.phases.find(([at, code]) => code === v && at >= t && at < end)?.[0]
      const result = number === undefined ? undefined : this.results.get(number)
      const winner = team(result?.WinningTeam)
      const attack = !winner ? undefined : result?.WinningTeamRole === 'attacker' ? winner :
        result?.WinningTeamRole === 'defender' ? opposite(winner) : undefined
      const live = phase(4), post = phase(5), method = str(result?.RoundResult)
      return { number: i + 1, sourceNumber: number, start: t, end, live,
        post: post !== undefined && post >= (live ?? t) ? post : undefined,
        winner, attack, result: method && Object.hasOwn(resultNames, method) ? method : undefined }
    })
  }

  finish(): Bundle {
    const tracks: Track[] = [], players: Player[] = [], states: State[] = []
    const playerId = new Map<number, number>()
    const anonymous = !this.spawn.size && !this.ambiguous.size
    if (anonymous) this.notes.push('No body ownership data. Each moving actor has a separate anonymous label.')
    for (const [pawn, samples] of this.samples) {
      const owner = anonymous ? pawn : this.spawn.get(pawn)
      if (!owner) { this.diagnostics.filteredPawns++; continue }
      let p = playerId.get(owner)
      if (!p) {
        p = players.length + 1
        playerId.set(owner, p)
        const agent = this.classes.get(pawn)?.match(/\/Characters\/([a-z]{2,24})\//i)?.[1] ?? null
        players.push({ id: p, label: (anonymous ? 'Actor ' : 'Player ') + p, agent, team: this.teams.get(owner) ?? null })
        tracks.push({ p, samples: [] })
      }
      const track = tracks[p - 1]
      track.samples = mergeTracks(track.samples, samples, this.diagnostics)
    }
    if (!tracks.length) throw new ViewerError('movementError')
    const resolve = (pawn?: number, state?: number) => anonymous && state !== undefined ? undefined :
      playerId.get(state ?? (anonymous ? pawn : this.spawn.get(pawn ?? 0)) ?? 0)
    for (const update of this.updates) {
      const p = resolve(update.pawn, update.state)
      if (p) {
        if (update.equipment !== undefined) update.changes.weapon = weapon(this.classes.get(update.equipment)) ?? null
        states.push({ p, ...update.changes })
      }
    }
    const rounds = this.rounds()
    const events: ReplayEvent[] = []
    const sameRound = (a: number, b: number) => a >= rounds[0].start && b >= rounds[0].start &&
      roundIndex(rounds, a) === roundIndex(rounds, b)
    for (const { event, pawn, state, target, caster } of this.references) {
      const owner = pawn && this.spawn.get(pawn)
      if (event.kind === 'ultimate' && owner && this.ultimate.has(owner) && state === undefined) continue
      const p = resolve(pawn, state)
      const victim = resolve(target)
      if ((pawn || state) && !p || target && !victim) this.diagnostics.unresolved++
      if (p) event.p = p
      if (caster) event.caster = resolve(undefined, caster)
      if (victim) event.target = victim
      if (event.kind === 'damage' && !victim) continue
      if (event.kind === 'defuse') {
        const round = rounds.find(r => r.start <= event.t && event.t < r.end)
        if (round) {
          const matches = this.defuses.filter(d => round.start <= d.t && d.t < round.end)
          if (matches.length === 1) event.p = resolve(matches[0].actor)
        }
      }
      if (event.kind === 'plant') {
        const match = this.plants.filter(x => Math.abs(x.t - event.t) <= 100 && sameRound(x.t, event.t))
        if (match.length === 1) {
          event.at = match[0].at
          event.p = resolve(match[0].actor)
          const reports = this.siteReports.filter(x => Math.abs(x.t - event.t) <= 100 && sameRound(x.t, event.t))
          const labels = new Set(reports.map(x => x.site).filter(Boolean))
          if (labels.size === 1) event.site = [...labels][0]
          else if (labels.size > 1) this.diagnostics.conflictingPlantSite++
          else if (event.at && !reports.length) {
            event.site = 'A'
            this.diagnostics.omittedPlantSite++
          }
        }
      }
      events.push(event)
    }
    events.sort((a, b) => a.t - b.t)
    // Server kills and RPCs have separate clocks. Enrich only unambiguous
    // matches for the same victim and compatible shooter, as in the packer.
    const lethal = events.filter(e => e.kind === 'damage' && e.lethal && e.target)
    for (const e of events) {
      if (e.kind !== 'kill' || !e.target) continue
      const hits = lethal.filter(hit => hit.target === e.target && Math.abs(hit.t - e.t) <= 100 && sameRound(hit.t, e.t))
      if (hits.length !== 1 || (hits[0].p && e.p && hits[0].p !== e.p)) {
        this.diagnostics.unmatchedKillDamage++
        continue
      }
      const { weapon, head, wallbang, at } = hits[0]
      Object.assign(e, { weapon, head, wallbang, at })
    }
    states.sort((a, b) => a.t - b.t)
    const counts: Record<string, number> = { players: players.length, rounds: rounds.length,
      movement: tracks.reduce((n, tr) => n + tr.samples.length / STRIDE, 0) }
    for (const e of events) counts[e.kind] = (counts[e.kind] ?? 0) + 1
    counts.teams = players.filter(p => p.team !== null).length
    const layers: Record<string, Status> = { movement: 'present', rounds: 'partial', players: anonymous ? 'partial' : 'present',
      teams: counts.teams === players.length ? 'present' : counts.teams ? 'partial' : 'unavailable' }
    for (const key of KINDS) layers[key] = counts[key] ? 'partial' : 'unavailable'
    for (const key of ['hp', 'armor', 'credits', 'weapon', 'ult', 'assists']) {
      layers[key] = states.some(s => key in s) ? 'partial' : 'unavailable'
    }
    return validate({
      format: 'vrfview', version: 1, map: publicMap(this.manifest), players, rounds, states, tracks, events,
      provenance: { source: this.mode, build: publicBuild(this.manifest.replay_build), redacted: true,
        vrfkitVersion: null, roster: anonymous ? 'actors' : 'players', notes: this.notes, counts, layers, diagnostics: this.diagnostics,
        manifest: { quality: metrics(this.manifest.quality), adapter: metrics(this.manifest.adapter),
          duration_ms: time(this.manifest.duration_ms) ? this.manifest.duration_ms : null }, tables: this.tables, sampleHz: 12 },
    })
  }
}
