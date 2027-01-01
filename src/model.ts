import classes from './classes.js'
import type { Review, Warning } from './review/types.js'

/** Portable v1 wire types. Coordinates are Unreal centimetres, time is replay milliseconds. */
export type Team = 'Red' | 'Blue'
export type Side = 'attack' | 'defend' | 'unknown'
export type Point = [number, number]
export type Vec = [number, number, number]
export type Player = {
  id: number
  team: Team | null
  label: string
  agent: string | null
  role?: string
  player_slot?: number
  share_code?: unknown
  crosshair?: unknown
  crosshairUpdates?: (import('./crosshair.js').Crosshair & { t: number })[]
}
export type ArmorType = 'Heavy' | 'Light' | 'Plasma'
/** A complete inventory observation at buy-end. Null denotes an explicitly empty slot. */
export type Loadout = { p: number, primary: string | null, sidearm: string | null, armorType: ArmorType | null }
export type Clutch = { p: number, against: number, t: number, end?: number, won?: boolean }
type Contact = { t: number, p: number, target: number }
export type AssistKind = 'Smoke' | 'Blind' | 'Reveal' | 'Heal' | 'Suppression' | 'CombatBuff' | 'Slow' |
  'Concussion' | 'Resurrection' | 'Detain' | 'Decay' | 'Vulnerable'
export const assistKinds = classes.assistTags
export type Round = {
  number: number
  sourceNumber?: number
  sourceBase?: 0 | 1
  scoreAward?: boolean
  hasPlayedResult?: boolean
  start: number
  live?: number
  post?: number
  end: number
  attack?: Team
  winner?: Team
  result?: string
  loadouts?: Loadout[]
  tactics?: { firstHit?: Contact, firstKill?: Contact, clutches?: Clutch[] }
}
export type State = {
  t: number
  p: number
  temporary?: 'instant' | 'down' | null
  hp?: number
  overheal?: number
  armor?: number | null
  armorType?: ArmorType | null
  regenPool?: number | null
  credits?: number
  weapon?: string | null
  equippedSlot?: 3 | 4 | 5 | 9
  magazineAmmo?: number | null
  reserveAmmo?: number | null
  reloading?: boolean | null
  ult?: number
  ultReady?: boolean
  assists?: number
}
export const KINDS = [
  'kill', 'revive', 'damage', 'shot', 'footsteps', 'smoke', 'ground', 'trap', 'wall', 'patch', 'cells',
  'blind', 'ability', 'ultimate', 'carry', 'drop', 'planting', 'plant', 'fuse', 'progress',
  'defusing', 'defuse', 'explode', 'switch',
] as const
export type Kind = typeof KINDS[number]
export type ReplayEvent = {
  t: number
  kind: Kind
  p?: number
  target?: number
  caster?: number
  credit?: number
  assists?: { p: number, kind?: AssistKind }[]
  tradeMs?: number
  postPlant?: boolean
  end?: number
  at?: Vec
  vector?: Vec
  extraVectors?: Vec[]
  projectileCount?: number
  points?: Point[]
  times?: number[]
  /** Updates to the starting position, interleaved t,x,y,z. Predicted paths set estimate. */
  motion?: number[]
  outcome?: 'planted' | 'cancelled' | 'superseded' | 'open_at_end' | 'completed' | 'bomb_closed'
  radius?: number
  /** Producer-verified class token. Only the local, build-scoped catalog supplies geometry. */
  specKey?: string
  referenceRadius?: number
  emptyPatch?: true
  fadeAt?: number
  segments?: { t: number, end?: number, points: [Point, Point] }[]
  wallPath?: 'centerline' | 'planned'
  site?: string
  weapon?: string
  amount?: number
  taken?: number
  seconds?: number | null
  section?: 0 | 1 | 2 | null
  viaProxy?: 'Wingman'
  summon?: true
  /** An ability in flight, independent of its cast and any subsequent placement. */
  projectile?: true
  openedAt?: number
  targeting?: 'cursor' | 'single' | 'multi'
  ammo?: number
  burst?: number
  slot?: number
  /** Public agent codename for a placed effect without an attributed player. */
  effectAgent?: string
  active?: boolean
  lethal?: boolean
  head?: boolean
  hitRegion?: 'normal' | 'head' | 'legs'
  zoomed?: boolean
  wallbang?: boolean
  estimate?: boolean
}
export const STRIDE = 6
export type Samples = number[] | Float64Array
export type Track<T extends Samples = number[]> = { p: number, samples: T, cuts?: number[], gaps?: number[] }
export type Status = 'present' | 'partial' | 'empty' | 'unavailable'
export type Provenance = {
  source: string
  projection?: string
  build: string | null
  vrfkitVersion: string | null
  redacted: boolean
  notes: string[]
  counts: Record<string, number>
  layers: Record<string, Status>
  diagnostics: Record<string, number>
  manifest: Record<string, unknown>
  tables?: Record<string, number>
  sampleHz?: number
  roster?: 'players' | 'actors'
  extractors?: Record<string, unknown>
}
export type Bundle = {
  format: 'vrfview'
  version: 1
  map: { name: string, url?: string }
  players: Player[]
  rounds: Round[]
  tracks: Track<Samples>[]
  events: ReplayEvent[]
  states: State[]
  provenance: Provenance
  review?: Review
  /** Local reader status. Never accept this field from the source. */
  reviewWarnings?: Warning[]
}

export function side(team: Team | null | undefined, round: Round): Side {
  return !team || !round.attack ? 'unknown' : team === round.attack ? 'attack' : 'defend'
}

export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const armorType = (v: unknown) => v === null || v === 'Heavy' || v === 'Light' || v === 'Plasma'
const team = (v: unknown): v is Team => v === 'Red' || v === 'Blue'
const label = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256
export const timestamp = (v: unknown): v is number => finite(v) && Number.isSafeInteger(v) && v >= 0
export const spatial = (v: unknown): v is number => finite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER
const point = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(spatial)
// Keep metadata safe to stringify in the details panel.
function metadata(v: unknown, depth = 0): boolean {
  if (depth > 64) return false
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || finite(v)) return true
  return (Array.isArray(v) || record(v)) && Object.values(v).every(x => metadata(x, depth + 1))
}
const kinds = new Set<string>(KINDS)
function check(ok: unknown, field: string): asserts ok {
  if (!ok) throw new Error('Invalid vrfview v1 bundle · ' + field)
}

export function validate(value: unknown): Bundle {
  check(record(value) && value.format === 'vrfview' && value.version === 1, 'expected format vrfview and version 1')
  check(record(value.map) && label(value.map.name), 'map name')
  check(value.map.url === undefined || label(value.map.url), 'map reference')
  const ids = new Set<number>()
  const id = (v: unknown) => finite(v) && ids.has(v)
  check(Array.isArray(value.players) && value.players.length > 0, 'empty roster')
  for (const player of value.players) {
    check(record(player) && timestamp(player.id) && player.id > 0 && !ids.has(player.id), 'duplicate or invalid player')
    check((team(player.team) || player.team === null) && label(player.label) &&
      (player.agent === null || label(player.agent)) && (player.role === undefined || label(player.role)), 'player fields')
    ids.add(player.id)
  }
  check(Array.isArray(value.rounds) && value.rounds.length, 'empty rounds')
  let end = 0
  for (let i = 0; i < value.rounds.length; i++) {
    const r = value.rounds[i]
    check(record(r) && r.number === i + 1 && timestamp(r.start) && timestamp(r.end) &&
      r.start >= end && r.end > r.start, 'round order or bounds')
    check(r.live === undefined || (timestamp(r.live) && r.live >= r.start && r.live <= r.end), 'live phase')
    check(r.post === undefined || (timestamp(r.post) && r.post >= (r.live ?? r.start) && r.post <= r.end), 'post phase')
    check((r.winner === undefined || team(r.winner)) && (r.attack === undefined || team(r.attack)), 'round team')
    check(r.result === undefined || label(r.result), 'round result')
    check(r.sourceNumber === undefined || timestamp(r.sourceNumber), 'source number')
    check(r.sourceBase === undefined || !i && (r.sourceBase === 0 || r.sourceBase === 1), 'source numbering')
    check((r.scoreAward === undefined || typeof r.scoreAward === 'boolean') &&
      (r.hasPlayedResult === undefined || typeof r.hasPlayedResult === 'boolean') &&
      !(r.scoreAward && r.hasPlayedResult), 'played result')
    if (r.tactics !== undefined) {
      check(record(r.tactics), 'round tactics')
      for (const e of [r.tactics.firstHit, r.tactics.firstKill]) {
        check(e === undefined || record(e) && timestamp(e.t) && e.t >= r.start &&
          (e.t < r.end || i === value.rounds.length - 1 && e.t === r.end) &&
          id(e.p) && id(e.target) && e.p !== e.target, 'first contact')
      }
      const windows = r.tactics.clutches
      if (windows !== undefined) {
        check(Array.isArray(windows), 'clutch windows')
        for (const w of windows) {
          check(record(w) && timestamp(w.t) && w.t >= r.start && w.t < r.end && id(w.p) &&
            timestamp(w.against) && w.against > 0 && w.against < ids.size &&
            (w.end === undefined || timestamp(w.end) && w.end > w.t && w.end <= r.end) &&
            (w.won === undefined || typeof w.won === 'boolean'), 'clutch window')
        }
      }
    }
    if (r.loadouts !== undefined) {
      check(r.live !== undefined && Array.isArray(r.loadouts), 'loadout snapshots')
      const seen = new Set<number>()
      for (const item of r.loadouts) {
        check(record(item) && finite(item.p) && id(item.p) && !seen.has(item.p) &&
          (item.primary === null || label(item.primary)) && (item.sidearm === null || label(item.sidearm)) &&
          armorType(item.armorType), 'loadout fields')
        seen.add(item.p)
      }
    }
    end = r.end
  }
  const tracked = new Set<number>()
  check(Array.isArray(value.tracks) && value.tracks.length > 0, 'no movement')
  for (const track of value.tracks) {
    check(record(track) && finite(track.p) && id(track.p) && !tracked.has(track.p), 'track player')
    const a = track.samples
    check(Array.isArray(a) && a.length > 0 && a.length % STRIDE === 0, 'track stride')
    const cuts = track.cuts
    if (cuts !== undefined) {
      check(Array.isArray(cuts), 'track cuts')
      let offset = STRIDE
      for (const cut of cuts) {
        check(timestamp(cut), 'track cut timestamp')
        while (offset < a.length && a[offset] < cut) offset += STRIDE
        check(a[offset] === cut, 'track cut order')
        offset += STRIDE
      }
    }
    if (track.gaps !== undefined) {
      check(Array.isArray(track.gaps), 'track gaps')
      let previous = a[0]
      for (const gap of track.gaps) {
        check(timestamp(gap) && gap > previous, 'track gap order')
        previous = gap
      }
    }
    for (let i = 0; i < a.length; i += STRIDE) {
      check(timestamp(a[i]) && (!i || a[i] > a[i - STRIDE]), 'movement time order')
      for (let j = 1; j < STRIDE; j++) check(spatial(a[i + j]), 'movement outside numeric range')
    }
    tracked.add(track.p)
  }
  for (const key of ['events', 'states'] as const) {
    const list = value[key]
    check(Array.isArray(list), key)
    let prev = -1
    for (const e of list) {
      check(record(e) && timestamp(e.t) && e.t >= prev, key + ' time order')
      prev = e.t
      check((key === 'events' && e.p === undefined) || id(e.p), key + ' player')
      check(e.weapon === undefined || (key === 'states' && e.weapon === null) || label(e.weapon), 'weapon')
      check(e.armorType === undefined || armorType(e.armorType), 'armor type')
      if (key === 'events') {
        check(label(e.kind) && kinds.has(e.kind), 'event kind')
        check(e.specKey === undefined || typeof e.specKey === 'string' && /^[A-Za-z0-9_.-]{1,48}$/.test(e.specKey),
          'effect spec key')
        check(e.effectAgent === undefined || (label(e.effectAgent) && /^[a-z]{2,24}$/i.test(e.effectAgent)), 'effect agent')
        check(e.target === undefined || id(e.target), 'target player')
        check(e.caster === undefined || e.kind === 'revive' && id(e.caster), 'revive caster')
        check(e.credit === undefined || e.kind === 'damage' && id(e.credit), 'kill credit')
        if (e.hitRegion !== undefined || e.zoomed !== undefined) {
          check(e.kind === 'damage' || e.kind === 'kill', 'hit details')
          if (e.hitRegion !== undefined) {
            check(e.hitRegion === 'normal' || e.hitRegion === 'head' || e.hitRegion === 'legs', 'hit region')
            check(e.head === undefined || e.head === (e.hitRegion === 'head'), 'headshot flag')
          }
          check(e.zoomed === undefined || typeof e.zoomed === 'boolean', 'zoom flag')
        }
        check(e.postPlant === undefined || e.kind === 'kill' && typeof e.postPlant === 'boolean', 'post-plant kill')
        check(e.tradeMs === undefined || e.kind === 'kill' && timestamp(e.tradeMs) && e.tradeMs > 0 && e.tradeMs <= 5000, 'trade timing')
        if (e.assists !== undefined) {
          check(e.kind === 'kill' && Array.isArray(e.assists), 'kill assists')
          for (const a of e.assists) {
            check(record(a) && id(a.p) && (a.kind === undefined || assistKinds.includes(a.kind as AssistKind)), 'assist')
          }
        }
        check(e.end === undefined || (timestamp(e.end) && e.end >= e.t), 'effect duration')
        check(e.at === undefined || point(e.at, 3), 'event position')
        check(e.vector === undefined || point(e.vector, 3), 'event direction')
        check(e.projectileCount === undefined || e.kind === 'shot' && timestamp(e.projectileCount), 'projectile count')
        if (e.extraVectors !== undefined) {
          check(e.kind === 'shot' && e.vector !== undefined && Array.isArray(e.extraVectors) &&
            e.extraVectors.length <= 14 && e.extraVectors.every(v => point(v, 3)), 'additional shot directions')
        }
        check(e.site === undefined || label(e.site), 'site')
        check(e.section === undefined || e.kind === 'progress' && (e.section === 0 || e.section === 1 || e.section === 2 || e.section === null) ||
          e.kind === 'defusing' && e.section === 1, 'defuse section')
        check(e.viaProxy === undefined || e.viaProxy === 'Wingman' &&
          ['carry', 'planting', 'plant', 'defusing', 'defuse'].includes(e.kind), 'spike proxy')
        check(e.summon === undefined || e.summon === true && e.kind === 'ability' &&
          finite(e.slot) && [3, 4, 5, 9].includes(e.slot) && e.end !== undefined && e.at !== undefined, 'summon')
        check(e.projectile === undefined || e.projectile === true && e.kind === 'ability' &&
          !e.summon && e.targeting === undefined && e.at !== undefined && e.motion !== undefined &&
          finite(e.end) && e.end > e.t && (e.slot === undefined || finite(e.slot) && [3, 4, 5, 9].includes(e.slot)),
          'ability projectile')
        check(e.openedAt === undefined || e.summon && timestamp(e.openedAt) && e.openedAt <= e.t, 'summon opening')
        if (e.targeting !== undefined) {
          check(e.kind === 'ability' && !e.summon && id(e.p) && (e.slot === 5 || e.slot === 9) &&
            e.at !== undefined && (e.targeting === 'single' || e.targeting === 'multi' ||
              e.targeting === 'cursor' && e.end !== undefined && e.end > e.t), 'map targeting')
          check(e.targeting === 'multi' || e.points === undefined, 'multiple targets')
          check(e.targeting === 'cursor' || e.motion === undefined, 'moving click')
        }
        check(e.outcome === undefined || (typeof e.outcome === 'string' &&
          classes.spikeOutcomes.includes(e.outcome)),
          'interaction result')
        if (e.motion !== undefined) {
          const a = e.motion
          check(Array.isArray(a) && a.length > 0 && a.length % 4 === 0, 'actor motion stride')
          for (let i = 0; i < a.length; i += 4) {
            check(timestamp(a[i]) && a[i] >= e.t && (!i || a[i] > a[i - 4]), 'actor motion order')
            if (e.projectile) check(finite(e.end) && a[i] <= e.end, 'projectile duration')
            if (e.targeting === 'cursor') check(finite(e.end) && a[i] < e.end, 'cursor duration')
            check(spatial(a[i + 1]) && spatial(a[i + 2]) && spatial(a[i + 3]), 'actor position')
          }
        }
        check(e.points === undefined || (Array.isArray(e.points) && e.points.every(v => point(v, 2))), 'geometry')
        check(e.times === undefined || (Array.isArray(e.times) && Array.isArray(e.points) &&
          e.points.length === e.times.length && e.times.every(timestamp)), 'geometry clocks')
        if (e.wallPath !== undefined) {
          check(e.kind === 'wall' && e.estimate === true && Array.isArray(e.points) &&
            (e.wallPath === 'centerline' || e.wallPath === 'planned' && e.points.length === 2), 'wall path')
        }
        for (const k of ['active', 'lethal', 'head', 'wallbang', 'estimate']) {
          check(e[k] === undefined || typeof e[k] === 'boolean', k)
        }
        check(e.radius === undefined || (spatial(e.radius) && e.radius > 0), 'radius')
        check(e.referenceRadius === undefined || spatial(e.referenceRadius) && e.referenceRadius > 0, 'reference radius')
        check(e.emptyPatch === undefined || e.kind === 'ground' && e.emptyPatch === true &&
          e.radius === undefined && e.referenceRadius === undefined && e.points === undefined, 'empty patch')
        check(e.fadeAt === undefined || timestamp(e.fadeAt) && e.fadeAt >= e.t &&
          (e.end === undefined || e.fadeAt <= e.end), 'effect fade')
        if (e.segments !== undefined) {
          check(e.kind === 'wall' && Array.isArray(e.segments), 'wall segments')
          for (const segment of e.segments) {
            check(record(segment) && timestamp(segment.t) && segment.t >= e.t &&
              (segment.end === undefined || timestamp(segment.end) && segment.end >= segment.t) &&
              Array.isArray(segment.points) && segment.points.length === 2 &&
              segment.points.every(p => point(p, 2)), 'wall segment')
          }
        }
      }
      if (key === 'states') {
        check(e.temporary == null || e.temporary === 'instant' || e.temporary === 'down', 'temporary life change')
        check(e.assists === undefined || finite(e.assists), 'assists')
        check(e.ultReady === undefined || typeof e.ultReady === 'boolean', 'ultimate readiness')
        check(e.equippedSlot === undefined || finite(e.equippedSlot) && [3, 4, 5, 9].includes(e.equippedSlot), 'equipped ability')
        check(e.magazineAmmo == null || timestamp(e.magazineAmmo), 'magazine balance')
        check(e.reserveAmmo == null || timestamp(e.reserveAmmo), 'reserve balance')
        check(e.reloading == null || typeof e.reloading === 'boolean', 'reload state')
      }
      for (const k of ['hp', 'overheal', 'armor', 'regenPool', 'credits', 'ult', 'amount', 'taken', 'ammo', 'seconds', 'burst', 'slot']) {
        check(e[k] === undefined || (k === 'armor' || k === 'regenPool' ||
          k === 'seconds' && (e.kind === 'fuse' || e.kind === 'progress')) && e[k] === null || finite(e[k]), 'non-finite ' + k)
      }
    }
  }
  const p = value.provenance
  check(record(p) && label(p.source) && (p.build === null || label(p.build)) &&
    (p.vrfkitVersion === null || label(p.vrfkitVersion)) && typeof p.redacted === 'boolean', 'provenance')
  check(record(p.layers) && Object.values(p.layers).every(v =>
    v === 'present' || v === 'empty' || v === 'partial' || v === 'unavailable'), 'layer coverage')
  check(Array.isArray(p.notes) && p.notes.every(v => typeof v === 'string') && record(p.manifest), 'source metadata')
  check(metadata(p) && (p.extractors === undefined || record(p.extractors)), 'source metadata values')
  check(p.roster === undefined || p.roster === 'players' || p.roster === 'actors', 'roster mode')
  check(p.sampleHz === undefined || (finite(p.sampleHz) && p.sampleHz >= 0), 'sample rate')
  for (const metrics of [p.counts, p.diagnostics, p.tables ?? {}]) {
    check(record(metrics) && Object.values(metrics).every(finite), 'source counters')
  }
  return value as Bundle
}
