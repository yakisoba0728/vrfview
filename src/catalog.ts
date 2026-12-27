/** Public catalogue projection and local matching. Server identifiers never come from the replay. */
import { finite, record } from './model.js'
import type { Bundle } from './model.js'
import { labelFor, normalize, slots } from './names.js'
import type { AbilitySlot, Group } from './names.js'

type NamedIcon = { displayName: string, displayIcon?: string, description?: string }
export type Callout = { regionName: string, superRegionName?: string, location: { x: number, y: number } }
export type Ability = NamedIcon & { slot: AbilitySlot, instructions?: string }
export type DamageRange = {
  rangeStartMeters: number, rangeEndMeters: number, headDamage: number, bodyDamage: number, legDamage: number
}
export type ShopItem = {
  category?: string
  shopData?: { cost: number, categoryText?: string }
  weaponStats?: { fireRate?: number, magazineSize?: number, reloadTimeSeconds?: number,
    wallPenetration?: 'Low' | 'Medium' | 'High', damageRanges?: DamageRange[], shotgunPelletCount?: number }
}
export type AssetRecord = NamedIcon & ShopItem & {
  listViewIcon?: string
  minimapPortrait?: string
  accent?: string
  developerName?: string
  mapUrl?: string
  killStreamIcon?: string
  role?: NamedIcon
  abilities?: Ability[]
  passive?: NamedIcon
  assetPath?: string
  callouts?: Callout[]
  xMultiplier?: number
  yMultiplier?: number
  xScalarToAdd?: number
  yScalarToAdd?: number
}
const mediaPath = /^\/(?:(?:agents|gear|gamemodes|currencies|agents\/roles)\/[a-z0-9-]+\/displayicon|maps\/[a-z0-9-]+\/(?:displayicon|listviewicon)|(?:weapons|gamemodeequippables)\/[a-z0-9-]+\/(?:displayicon|killstreamicon)|agents\/[a-z0-9-]+\/minimapportrait|agents\/[a-z0-9-]+\/abilities\/(?:ability1|ability2|grenade|ultimate|passive)\/displayicon)\.png$/i

export function mediaURL(url?: string) {
  if (!url) return
  try {
    const parsed = new URL(url)
    if (parsed.origin === 'https://media.valorant-api.com' && !parsed.username && !parsed.password &&
        mediaPath.test(parsed.pathname) && !parsed.search && !parsed.hash) return parsed.href
  } catch { /* A missing or malformed icon falls back to a text label. */ }
  return undefined
}

function matches(group: Group, name: string, ...alternates: (string | undefined)[]) {
  const key = normalize(labelFor(group, name))
  return !!key && alternates.some(value => value && normalize(labelFor(group, value)) === key)
}

export function findMap(catalog: AssetRecord[], map: Bundle['map']) {
  if (map.name === 'Unknown map' && !map.url) return
  const unique = (rows: AssetRecord[]) => rows.length === 1 ? rows[0] : undefined
  const path = (m: AssetRecord) => m.mapUrl?.split('/').at(-1)
  return unique(catalog.filter(m => !!m.mapUrl && m.mapUrl.toLowerCase() === map.url?.toLowerCase())) ??
    unique(catalog.filter(m => normalize(path(m)) === normalize(map.name))) ??
    unique(catalog.filter(m => matches('maps', map.name, m.displayName, path(m))))
}

export function findAgent(catalog: AssetRecord[], name: string) {
  return catalog.find(a => matches('agents', name, a.developerName, a.displayName, a.assetPath?.split('/').at(-2)))
}

export function findWeapon(catalog: AssetRecord[], name: string) {
  return catalog.find(w => matches('weapons', name, w.displayName, w.assetPath?.split('/').at(-2)))
}

export function findGear(catalog: AssetRecord[], name: string) {
  return catalog.find(g => matches('gear', name, g.displayName, g.assetPath?.split('/').at(-1)?.replace(/_PrimaryAsset$/i, '')))
}

export function findAbility(agent: AssetRecord, slot: AbilitySlot) {
  return agent.abilities?.find(a => a.slot === slot)
}

// Exact names only. Spike Rush's Golden Gun and Kingdom Credits are unrelated.
export function findSpike(items: AssetRecord[]) {
  return items.find(item => ['spike', '스파이크'].includes(normalize(item.displayName)))
}

export function findCreds(items: AssetRecord[]) {
  return items.find(item => ['creds', '크레드'].includes(normalize(item.displayName)))
}

function brief(value: unknown, limit = 148) {
  if (typeof value !== 'string') return
  const text = value.replace(/<[^<>]{1,64}>/g, '').replace(/\s+/g, ' ').trim()
  if (text.length <= limit) return text || undefined
  const clip = text.slice(0, limit - 1)
  const sentence = clip.match(/^.*[.!?](?=\s)/u)?.[0]
  return sentence ?? clip.replace(/\s+\S*$/, '').trimEnd() + '…'
}

function penetration(value: unknown): 'Low' | 'Medium' | 'High' | undefined {
  const grade = typeof value === 'string' && value.replace(/^EWallPenetrationDisplayType::/, '')
  return grade === 'Low' || grade === 'Medium' || grade === 'High' ? grade : undefined
}

function damageRanges(value: unknown): DamageRange[] | undefined {
  if (!Array.isArray(value)) return
  const ranges: DamageRange[] = []
  for (const row of value) {
    if (!record(row)) continue
    const { rangeStartMeters, rangeEndMeters, headDamage, bodyDamage, legDamage } = row
    if (finite(rangeStartMeters) && rangeStartMeters >= 0 && finite(rangeEndMeters) && rangeEndMeters > rangeStartMeters &&
        finite(headDamage) && headDamage >= 0 && finite(bodyDamage) && bodyDamage >= 0 && finite(legDamage) && legDamage >= 0) {
      ranges.push({ rangeStartMeters, rangeEndMeters, headDamage, bodyDamage, legDamage })
    }
  }
  return ranges.length ? ranges.sort((a, b) => a.rangeStartMeters - b.rangeStartMeters) : undefined
}

function accent(row: Record<string, unknown>) {
  const color = Array.isArray(row.backgroundGradientColors) ? row.backgroundGradientColors[0] : row.accent
  if (typeof color !== 'string') return
  const rgb = /^#?([a-f0-9]{6})(?:[a-f0-9]{2})?$/i.exec(color)?.[1]
  return rgb && '#' + rgb
}

export const isSite = (c: Callout) => /^[ABC]$/.test(c.superRegionName ?? '') &&
  ['Site', '지점', '스파이크 지점'].includes(c.regionName)
export const calloutName = (c: Callout) => [c.superRegionName, c.regionName].filter(Boolean).join(' ')

export function trimCatalog(result: unknown): AssetRecord[] {
  if (!record(result) || !Array.isArray(result.data)) throw new Error('Imagery catalog unavailable')
  const string = (s: unknown) => typeof s === 'string' && s.length <= 512 ? s : undefined
  const number = (v: unknown) => finite(v) ? v : undefined
  const named = (r: unknown): NamedIcon | undefined => {
    if (!record(r)) return
    const displayName = string(r.displayName)
    if (!displayName) return
    const icon: NamedIcon = { displayName, displayIcon: mediaURL(string(r.displayIcon)) }
    const description = brief(r.description)
    if (description) icon.description = description
    return icon
  }
  const records = result.data.flatMap((r: unknown) => {
    const icon = named(r)
    if (!record(r) || !icon) return []
    const extra = named(r.passive ?? (Array.isArray(r.abilities) && r.abilities.find(v => record(v) && v.slot === 'Passive')))
    const passive = extra?.description || extra?.displayIcon ? extra : undefined
    const abilities = Array.isArray(r.abilities) ? r.abilities.flatMap((v: unknown) => {
      const skill = named(v)
      const slot = slots.find(k => record(v) && k === v.slot)
      return slot && skill && record(v) ? [{ ...skill, slot, instructions: brief(v.instructions ?? v.description, 340) }] : []
    }) : undefined
    const callouts = Array.isArray(r.callouts) ? r.callouts.flatMap((c: unknown) => {
      if (!record(c) || !record(c.location)) return []
      const { x, y } = c.location, regionName = string(c.regionName)
      return regionName && finite(x) && finite(y) ?
        [{ regionName, superRegionName: string(c.superRegionName), location: { x, y } }] : []
    }) : undefined
    const shop = r.shopData, stats = r.weaponStats
    const shopData = record(shop) && finite(shop.cost) && Number.isSafeInteger(shop.cost) && shop.cost >= 0
      ? { cost: shop.cost, categoryText: string(shop.categoryText) } : undefined
    const weaponStats = record(stats) ? {
      fireRate: finite(stats.fireRate) && stats.fireRate > 0 ? stats.fireRate : undefined,
      reloadTimeSeconds: finite(stats.reloadTimeSeconds) && stats.reloadTimeSeconds > 0 ? stats.reloadTimeSeconds : undefined,
      wallPenetration: penetration(stats.wallPenetration),
      damageRanges: damageRanges(stats.damageRanges),
      shotgunPelletCount: finite(stats.shotgunPelletCount) && Number.isSafeInteger(stats.shotgunPelletCount) &&
        stats.shotgunPelletCount > 1 ? stats.shotgunPelletCount : undefined,
      magazineSize: finite(stats.magazineSize) && Number.isSafeInteger(stats.magazineSize) && stats.magazineSize > 0
        ? stats.magazineSize : undefined,
    } : undefined
    return [{
      ...icon, minimapPortrait: mediaURL(string(r.minimapPortrait)), listViewIcon: mediaURL(string(r.listViewIcon)), accent: accent(r),
      category: string(r.category), shopData, weaponStats,
      developerName: string(r.developerName), mapUrl: string(r.mapUrl),
      killStreamIcon: mediaURL(string(r.killStreamIcon)), role: named(r.role), assetPath: string(r.assetPath),
      xMultiplier: number(r.xMultiplier), yMultiplier: number(r.yMultiplier),
      xScalarToAdd: number(r.xScalarToAdd), yScalarToAdd: number(r.yScalarToAdd), abilities, passive, callouts,
    }]
  })
  if (result.data.length && !records.length) throw new Error('No valid catalogue entries')
  return records
}
