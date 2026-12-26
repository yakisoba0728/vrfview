/** Stream the upstream interchange formats. Keep only the observations used by the viewer. */
import { KINDS, STRIDE, finite, record, validate } from './model.js'
import type { Bundle, Kind, Player, ReplayEvent, Round, State, Status, Team, Track, Vec } from './model.js'

type Row = Record<string, unknown>
type Progress = (message: string) => void
const time = (v: unknown): v is number => finite(v) && Number.isSafeInteger(v) && v >= 0
const num = (v: unknown) => finite(v) ? v : undefined
const str = (v: unknown) => typeof v === 'string' && v.length ? v : undefined
const team = (v: unknown) => v === 'Red' || v === 'Blue' ? v : undefined
const opposite = (v: Team) => v === 'Red' ? 'Blue' : 'Red'

function vector(v: unknown): Vec | undefined {
  const values = typeof v === 'string' ? v.replace(/[()]/g, '').split(',').map(Number) :
    record(v) ? [v.x, v.y, v.z] : v
  if (Array.isArray(values) && values.length === 3 && values.every(finite)) return values as Vec
  return undefined
}

async function stream(blob: Blob) {
  const signature = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
  if (signature[0] !== 31 || signature[1] !== 139) return blob.stream()
  if (!globalThis.DecompressionStream) throw new Error('Gzip needs a browser with DecompressionStream')
  return blob.stream().pipeThrough(new DecompressionStream('gzip'))
}

export async function parseBundle(blob: Blob): Promise<Bundle> {
  let data: unknown
  try { data = await new Response(await stream(blob)).json() }
  catch { throw new Error('Cannot read replay JSON. Check the file and gzip stream.') }
  return validate(data)
}

async function readLines(file: File, receive: (row: Row, index: number) => void, progress: Progress) {
  const reader = (await stream(file)).pipeThrough(new TextDecoderStream()).getReader()
  let tail = '', n = 0
  function line(text: string) {
    if (!text.trim()) return
    let value
    try { value = JSON.parse(text) } catch { throw new Error('Invalid JSON at line ' + (n + 1)) }
    if (!record(value)) throw new Error('Expected an object at line ' + (n + 1))
    receive(value, n++)
    if (n % 100000 === 0) progress(`Reading ${n.toLocaleString()} rows…`)
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const text = tail + value
      let start = 0, next
      while ((next = text.indexOf('\n', start)) !== -1) {
        line(text.slice(start, next))
        start = next + 1
      }
      tail = text.slice(start)
    }
    line(tail)
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  if (!n) throw new Error('Empty replay table')
  return n
}

const weaponNames: Record<string, string> = {
  ak: 'Vandal', carbine: 'Phantom', burst: 'Bulldog', battlerifle: 'Warden', dmr: 'Guardian',
  mp5: 'Spectre', vector: 'Stinger', leversniper: 'Marshal', boltsniper: 'Operator', doublesniper: 'Outlaw',
  pumpshotgun: 'Bucky', autoshotgun: 'Judge', lmg: 'Ares', hmg: 'Odin', revolver: 'Sheriff',
  luger: 'Ghost', slim: 'Shorty', autopistol: 'Frenzy', compact: 'Compact Pistol', basepistol: 'Classic',
  melee: 'Melee', bomb: 'Spike',
}

function weapon(path?: string) {
  const folder = path?.split('/').at(-2)?.toLowerCase()
  return folder && Object.hasOwn(weaponNames, folder) ? weaponNames[folder] : undefined
}

function placed(path: string): Kind | undefined {
  const leaf = path.split('/').at(-1) ?? ''
  if (!/^(zone|gameobject|patch|pawn)_/i.test(leaf)) return undefined
  if (/wall|screen|barrier/i.test(leaf)) return 'wall'
  if (/smoke|dome|nebula|darkcover/i.test(leaf)) return 'smoke'
  if (/cage|trap|tripwire|alarmbot/i.test(leaf)) return 'trap'
  if (/^patch_|molotov|nanoswarm|slowfield/i.test(leaf)) return 'ground'
  return undefined
}

const groups: Record<string, Kind> = {
  characterDeath: 'kill', characterUltimateUsed: 'ultimate', spikePlanted: 'plant',
  spikeDefused: 'defuse', spikeExploded: 'explode', switchTeams: 'switch',
}

function metrics(v: unknown): Row {
  const out: Row = {}
  if (record(v)) {
    for (const [key, value] of Object.entries(v)) {
      if (!/^[a-z][a-z0-9_]{0,95}$/i.test(key)) continue
      const normalized = key.replaceAll('_', '')
      if (/^(subject|puuid|guid|(account|player|match|user|replay|subject)(id|guid)?)$/i.test(normalized) ||
        /[0-9a-f]{32}/i.test(normalized)) continue
      if (finite(value) || typeof value === 'boolean') out[key] = value
      if (record(value)) out[key] = metrics(value)
    }
  }
  return out
}

type Ref = { state?: number, pawn?: number, target?: number, event: ReplayEvent }
class Projection {
  private timeline: { t: number, number?: number }[] = []
  private phases: [number, number][] = []
  private results = new Map<number, Row>()
  private samples = new Map<number, number[]>()
  private spawn = new Map<number, number>()
  private ambiguous = new Set<number>()
  private teams = new Map<number, Team>()
  private teamConflicts = new Set<number>()
  private classes = new Map<number, string>()
  private effects = new Map<number, ReplayEvent>()
  private updates: { state?: number, pawn?: number, changes: Omit<State, 'p'> }[] = []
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
    if (!time(guid) || !guid || !time(t) || !finite(x) || !finite(y) || !finite(z) || !finite(r.yaw) || !finite(r.pitch)) {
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
    if (group === 'roundStarted') this.timeline.push({ t, number: a })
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
      this.updates.push({ pawn: guid, changes: { t, weapon: weapon(this.classes.get(v)) ?? null } })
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
        weapon: record(s.equippable) ? str(s.equippable.name) : undefined, ammo: num(s.ammo_remaining),
        burst: num(s.burst_shot_number) } })
    } else if (r.type === 'rpc_received') {
      if (r.function_name === 'MulticastSetPhase' && finite(payload.NewPhase)) this.phases.push([t, payload.NewPhase])
      if (r.function_name === 'BombDefusedRPC') this.prop(t, guid, 'BombDefusedRPC.DefusingCharacter', payload.DefusingCharacter)
      if (r.function_name === 'MulticastReceivePlayerResurrectEvent') {
        this.prop(t, guid, 'MulticastReceivePlayerResurrectEvent.ResurrectedPlayer', payload.ResurrectedPlayer)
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
    const starts = this.timeline.sort((a, b) => a.t - b.t)
    if (!starts.length) {
      for (const [t, code] of this.phases) if (code === 3) starts.push({ t })
      if (!starts.length) {
        starts.push({ t: 0 })
        this.notes.push('No played rounds supplied. Showing one recording interval.')
      }
    }
    this.end = Math.max(this.end, num(this.manifest.duration_ms) ?? 0, starts.at(-1)!.t + 1)
    return starts.map(({ t, number }, i) => {
      const end = starts[i + 1]?.t ?? this.end
      const phase = (v: number) => this.phases.find(([at, code]) => code === v && at >= t && at < end)?.[0]
      const result = number === undefined ? undefined : this.results.get(number)
      const winner = team(result?.WinningTeam)
      const attack = !winner ? undefined : result?.WinningTeamRole === 'attacker' ? winner :
        result?.WinningTeamRole === 'defender' ? opposite(winner) : undefined
      return { number: i + 1, sourceNumber: number, start: t, end, live: phase(4), post: phase(5),
        winner, attack, result: str(result?.RoundResult) }
    })
  }

  finish(): Bundle {
    const tracks: Track[] = [], players: Player[] = [], states: State[] = []
    const playerId = new Map<number, number>()
    const anonymous = !this.spawn.size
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
      const target = tracks[p - 1].samples
      for (let i = 0; i < samples.length; i += STRIDE) {
        if (target.length && samples[i] <= target[target.length - STRIDE]) {
          this.diagnostics.skippedMovement++
          continue
        }
        target.push(...samples.slice(i, i + STRIDE))
      }
    }
    if (!tracks.length) throw new Error('Include movement with time, character, pos_x/y/z, yaw and pitch.')
    const resolve = (pawn?: number, state?: number) => anonymous && state !== undefined ? undefined :
      playerId.get(state ?? (anonymous ? pawn : this.spawn.get(pawn ?? 0)) ?? 0)
    for (const update of this.updates) {
      const p = resolve(update.pawn, update.state)
      if (p) states.push({ p, ...update.changes })
    }
    const rounds = this.rounds()
    const events: ReplayEvent[] = []
    for (const { event, pawn, state, target } of this.references) {
      if (event.kind === 'ultimate' && this.ultimate.size && state === undefined) continue
      const p = resolve(pawn, state)
      const victim = resolve(target)
      if ((pawn || state) && !p || target && !victim) this.diagnostics.unresolved++
      if (p) event.p = p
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
        const match = this.plants.filter(x => Math.abs(x.t - event.t) <= 100)
        if (match.length === 1) {
          event.at = match[0].at
          event.p = resolve(match[0].actor)
          const reports = this.siteReports.filter(x => Math.abs(x.t - event.t) <= 100)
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
      const hits = lethal.filter(hit => hit.target === e.target && Math.abs(hit.t - e.t) <= 100)
      if (hits.length !== 1 || (hits[0].p && e.p && hits[0].p !== e.p)) {
        this.diagnostics.unmatchedKillDamage++
        continue
      }
      const { weapon, head, wallbang, at } = hits[0]
      Object.assign(e, { weapon, head, wallbang, at })
    }
    states.sort((a, b) => a.t - b.t)
    const levels = this.manifest.level_names_and_times
    const url = Array.isArray(levels) && record(levels[0]) ? str(levels[0].name) : undefined
    const name = url?.split('/').at(-1) || 'Unknown map'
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
      format: 'vrfview', version: 1, map: { name, url }, players, rounds, states, tracks, events,
      provenance: { source: this.mode, build: str(this.manifest.replay_build) ?? null, redacted: true,
        vrfkitVersion: null, roster: anonymous ? 'actors' : 'players', notes: this.notes, counts, layers, diagnostics: this.diagnostics,
        manifest: { quality: metrics(this.manifest.quality), adapter: metrics(this.manifest.adapter),
          duration_ms: num(this.manifest.duration_ms) ?? null }, tables: this.tables, sampleHz: 12 },
    })
  }
}

export async function loadFiles(files: File[], progress: Progress = () => {}): Promise<Bundle> {
  if (!files.length) throw new Error('Select a replay bundle or a set of upstream tables.')
  const name = (f: File) => f.name.toLowerCase().replace(/\.gz$/, '')
  if (files.length === 1 && !/\.(ndjson|jsonl)$/.test(name(files[0]))) return parseBundle(files[0])
  const manifest = files.find(f => name(f) === 'manifest.json')
  const metadata: unknown = manifest ? await new Response(await stream(manifest)).json() : {}
  if (!record(metadata)) throw new Error('Expected a manifest object')
  const valplay = files.some(f => name(f).endsWith('.ndjson'))
  const projection = new Projection(metadata, valplay ? 'valplay' : 'jsonl')
  for (const file of files) {
    if (file === manifest) continue
    const ndjson = name(file).endsWith('.ndjson')
    if (ndjson && !['events.ndjson', 'movement.ndjson'].includes(name(file))) throw new Error('Use events.ndjson and movement.ndjson together.')
    let table = name(file).split('.')[0], expected: number | undefined
    const count = await readLines(file, (r, i) => {
      if (ndjson) return projection.receive(r, table)
      if (!i) {
        if (r.format !== 'vrfkit.parquet-jsonl' || r.type !== 'schema' || r.version !== 1 || !str(r.table)) {
          throw new Error('Expected a vrfkit.parquet-jsonl v1 schema header')
        }
        table = String(r.table).replace(/\.parquet$/, '')
        expected = num(r.rows)
        return
      }
      if (r.type !== 'row' || !record(r.values)) throw new Error('Invalid JSONL row envelope')
      projection.receive(r.values, table)
    }, progress)
    const observations = count - (ndjson ? 0 : 1)
    if (expected !== undefined && expected !== observations) throw new Error('JSONL row count does not match its header')
    projection.tables[table] = observations
  }
  return projection.finish()
}

/** The only request derived from the query string is an explicit same-origin replay URL. */
export function bundleUrl(raw: string, base: string) {
  const url = new URL(raw, base)
  if (url.origin !== new URL(base).origin || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new Error('Use a replay URL on this static server.')
  }
  return url
}
