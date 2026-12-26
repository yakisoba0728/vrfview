import { finite, record, spatial, STRIDE } from './model.js'
import type { Kind, Team, Vec } from './model.js'
import { skillWeapon } from './names.js'

export type Row = Record<string, unknown>
export const num = (v: unknown) => finite(v) ? v : undefined
export const str = (v: unknown) => typeof v === 'string' && v.length ? v : undefined
export const team = (v: unknown) => v === 'Red' || v === 'Blue' ? v : undefined
export const opposite = (v: Team) => v === 'Red' ? 'Blue' : 'Red'

export function vector(v: unknown): Vec | undefined {
  const values = typeof v === 'string' ? v.trim().replace(/^\((.*)\)$/, '$1').split(',').map(x => x.trim() ? Number(x) : NaN) :
    record(v) ? [v.x, v.y, v.z] : v
  if (Array.isArray(values) && values.length === 3 && values.every(spatial)) return values as Vec
  return undefined
}

const weaponNames: Record<string, string> = {
  ak: 'Vandal', carbine: 'Phantom', burst: 'Bulldog', battlerifle: 'Warden', dmr: 'Guardian',
  mp5: 'Spectre', vector: 'Stinger', leversniper: 'Marshal', boltsniper: 'Operator', doublesniper: 'Outlaw',
  pumpshotgun: 'Bucky', autoshotgun: 'Judge', lmg: 'Ares', hmg: 'Odin', revolver: 'Sheriff',
  luger: 'Ghost', slim: 'Shorty', autopistol: 'Frenzy', compact: 'Compact Pistol', basepistol: 'Classic',
  melee: 'Melee', bomb: 'Spike',
}

export function weapon(path?: string) {
  const folder = path?.split('/').at(-2)?.toLowerCase()
  if (folder === 'bomb' && !path?.split('/').at(-1)?.startsWith('BombEquippable')) return
  return folder && Object.hasOwn(weaponNames, folder) ? weaponNames[folder] : undefined
}

export function placed(path: string): Kind | undefined {
  const leaf = path.split('/').at(-1) ?? ''
  if (!/^(zone|gameobject|patch|pawn)_/i.test(leaf)) return undefined
  if (/wall|screen|barrier/i.test(leaf)) return 'wall'
  if (/smoke|dome|nebula|darkcover/i.test(leaf)) return 'smoke'
  if (/cage|trap|tripwire|alarmbot/i.test(leaf)) return 'trap'
  if (/^patch_|molotov|nanoswarm|slowfield/i.test(leaf)) return 'ground'
  return undefined
}

export const groups: Record<string, Kind> = {
  characterDeath: 'kill', characterUltimateUsed: 'ultimate', spikePlanted: 'plant',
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
export function publicMap(manifest: Row) {
  const levels = manifest.level_names_and_times
  if (Array.isArray(levels)) for (const level of levels) {
    const url = record(level) && str(level.name)
    if (url && /^\/Game\/Maps\/(?:[a-z0-9_]{1,48}\/){0,4}[a-z0-9_]{1,48}$/i.test(url)) {
      return { name: url.split('/').at(-1)!, url }
    }
  }
  return { name: 'Unknown map' }
}

export function publicBuild(v: unknown) {
  return typeof v === 'string' && /^(?:\+\+Ares-Core\+release-(?:china-)?)?\d{1,3}\.\d{1,3}$/.test(v) ? v : null
}

const equipment = new Set([...Object.values(weaponNames), 'Unarmed', 'Bandit'])
export function publicWeapon(v: unknown) {
  if (typeof v === 'string' && (equipment.has(v) || skillWeapon(v))) return v
  return undefined
}

/** Merge sorted, independently sampled pawn lifetimes. Avoid copying the common one-body case. */
export function mergeTracks(a: number[], b: number[], diagnostics: { duplicateTimes: number }) {
  if (!a.length) return b
  const combined: number[] = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      diagnostics.duplicateTimes++
      i += STRIDE
    }
    if (i < a.length && (j >= b.length || a[i] < b[j])) {
      combined.push(...a.slice(i, i + STRIDE))
      i += STRIDE
    } else {
      combined.push(...b.slice(j, j + STRIDE))
      j += STRIDE
    }
  }
  return combined
}
