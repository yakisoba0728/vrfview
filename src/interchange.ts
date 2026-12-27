import classes from './classes.js'
import { finite, record, spatial, STRIDE, timestamp } from './model.js'
import type { Kind, ReplayEvent, State, Team, Track, Vec } from './model.js'
import { skillWeapon } from './names.js'

export type Row = Record<string, unknown>
export type Resolve = (pawn?: number, state?: number) => number | undefined
export type Update = { state?: number, pawn?: number, changes: Omit<State, 'p'> }
export const num = (v: unknown) => finite(v) ? v : undefined
export const str = (v: unknown) => typeof v === 'string' && v.length ? v : undefined
export const team = (v: unknown) => v === 'Red' || v === 'Blue' ? v : undefined
export const opposite = (v: Team) => v === 'Red' ? 'Blue' : 'Red'

export function hitFlags(payload: Row): Pick<ReplayEvent, 'hitRegion' | 'head' | 'zoomed' | 'wallbang'> {
  const { RegionalDamage: region, DamagedBone: bone } = payload
  const hitRegion = region === 1 || region === 'regional_damage__headshot' ? 'head' :
    region === 2 || region === 'regional_damage__legshot' ? 'legs' :
    region === 0 || region === 'regional_damage__normal' ? 'normal' : undefined
  const zoom = payload.bEquippableUsedZoomed ?? payload.EquippableUsedZoomed
  const wall = payload.bIsWallPenetration ?? payload.IsWallPenetration
  return { hitRegion, head: hitRegion ? hitRegion === 'head' :
    region == null && typeof bone === 'string' && bone.toLowerCase() !== 'neck' ? bone.toLowerCase() === 'head' : undefined,
    zoomed: typeof zoom === 'boolean' ? zoom : undefined, wallbang: typeof wall === 'boolean' ? wall : undefined }
}

export function vector(v: unknown): Vec | undefined {
  const values = typeof v === 'string' ? v.trim().replace(/^\((.*)\)$/, '$1').split(',').map(x => x.trim() ? Number(x) : NaN) :
    record(v) ? [v.x, v.y, v.z] : v
  if (Array.isArray(values) && values.length === 3 && values.every(spatial)) return values as Vec
  return undefined
}

export function shotDirections(values: unknown, count: unknown, diag: Record<string, number>) {
  const projectileCount = timestamp(count) ? count : undefined
  const rows = Array.isArray(values) ? values : []
  const rays = rows.slice(0, 15).map(vector).filter(v => v !== undefined)
  if (rays.length < rows.findLastIndex(v => v != null) + 1 || projectileCount !== undefined && projectileCount !== rays.length) {
    diag.incompleteShots++
  }
  return { projectileCount, vector: rays[0], extraVectors: rays.length > 1 ? rays.slice(1) : undefined }
}

const { weapons, abilities, damageTypes, placements } = classes
// A package and its exported class can differ in case, including Chamber's ultimate.
const abilityWeapons = new Map(Object.entries(abilities).map(([k, v]) => [k.toLowerCase(), v]))
const lookup = <T>(table: Record<string, T>, key: string) => Object.hasOwn(table, key) ? table[key] : undefined
export const actorName = (path?: string) => path?.split('/').at(-1)?.split('.')[0].replace(/_C$/, '') ?? ''
export const agentCode = (path?: string) => path?.match(/\/Characters\/([a-z]{2,24})\//i)?.[1]

export function weapon(path?: string) {
  if (!path) return
  const parts = path.split('/'), folder = parts.at(-2)?.toLowerCase()
  if (folder && parts.includes('Equippables')) {
    if (folder === 'bomb' && !parts.at(-1)?.startsWith('BombEquippable')) return
    return lookup(weapons, folder)
  }
  if (agentCode(path) && path.includes('/Ability_')) {
    return abilityWeapons.get(parts.at(-1)!.split('.').at(-1)!.toLowerCase().replace(/_c$/, ''))
  }
  return
}

export function damageLabel(path?: string, type?: string) {
  return lookup(damageTypes, actorName(type)) ?? weapon(path)
}

export function placed(path: string) {
  const leaf = actorName(path), name = agentCode(path)
  const row = lookup(placements, leaf)
  if (row && row[0].toLowerCase() === name?.toLowerCase()) {
    return { kind: row[1], effectAgent: name, slot: row[2] ?? undefined, referenceRadius: row[3] }
  }
  if (name === 'Gumshoe' && ['Zone_CyberCage', 'GameObject_Tripwire'].includes(leaf)) {
    return { kind: 'trap' as const, effectAgent: name, slot: leaf === 'Zone_CyberCage' ? 4 : undefined }
  }
  if (/^Zone_([a-z]+_)?Smoke$/i.test(leaf)) return { kind: 'smoke' as const, effectAgent: name }
  return
}

export const groups: Record<string, Kind> = {
  characterDeath: 'kill', spikePlanted: 'plant',
  spikeDefused: 'defuse', spikeExploded: 'explode', switchTeams: 'switch',
}

export function metrics(v: unknown, depth = 0): Row {
  const out: Row = {}
  if (depth <= 48 && record(v)) {
    for (const [key, value] of Object.entries(v)) {
      if (!/^[a-z][a-z0-9_]{0,95}$/i.test(key)) continue
      const normalized = key.replaceAll('_', '')
      if (/(puuid|uuid|guid|(account|player|match|user|replay|subject)(id)?)$/i.test(normalized) ||
        /[0-9a-f]{32}/i.test(normalized)) continue
      if (finite(value) || typeof value === 'boolean') out[key] = value
      if (record(value)) out[key] = metrics(value, depth + 1)
    }
  }
  return out
}

/** Only known, public metadata and equipment names travel into a redacted projection. */
export function publicMap(manifest: Row, diag: Record<string, number>) {
  const levels = manifest.level_names_and_times
  const roots = new Map<string, string>()
  if (Array.isArray(levels)) for (const level of levels) {
    const url = record(level) && str(level.name)
    if (!url || !/^\/Game\/Maps\/(?:[a-z0-9_]{1,48}\/){0,4}[a-z0-9_]{1,48}$/i.test(url) ||
        /\/(?:(?:main)?menu(?:map)?|frontend|lobby|loading)(?:\/|$)|[a-f0-9]{32}/i.test(url)) continue
    if (!roots.has(url.toLowerCase())) roots.set(url.toLowerCase(), url)
  }
  const [url] = roots.values()
  if (roots.size === 1) return { name: url.split('/').at(-1)!, url }
  if (roots.size) diag.multipleMaps = roots.size
  return { name: 'Unknown map' }
}

export function publicBuild(v: unknown) {
  return typeof v === 'string' && /^(?:\+\+Ares-Core\+release-(?:china-)?)?\d{1,3}\.\d{1,3}$/.test(v) ? v : null
}

const equipment = new Set([...Object.values(weapons), 'Unarmed', 'Bandit'])
export function publicWeapon(v: unknown) {
  if (typeof v === 'string' && (equipment.has(v) || skillWeapon(v))) return v
  return undefined
}

export function mergeTracks(track: Track, b: number[], diagnostics: { duplicateTimes: number }) {
  const a = track.samples
  if (!a.length) { track.samples = b; return }
  const combined: number[] = [], cuts = new Set(track.cuts)
  let i = 0, j = 0, prior: boolean | undefined
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      cuts.delete(a[i])
      diagnostics.duplicateTimes++
      i += STRIDE
    }
    const first = i < a.length && (j >= b.length || a[i] < b[j])
    const samples = first ? a : b, offset = first ? i : j
    if (prior !== undefined && first !== prior) cuts.add(samples[offset])
    combined.push(...samples.slice(offset, offset + STRIDE))
    if (first) i += STRIDE
    else j += STRIDE
    prior = first
  }
  track.samples = combined
  if (cuts.size) track.cuts = [...cuts].sort((x, y) => x - y)
}
