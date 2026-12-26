/** Runtime imagery. No replay-derived string ever enters an asset URL. */
import { calibration, neutral } from './geometry.js'
import type { Matrix, Orientation } from './geometry.js'
import { language, locales, ViewerError } from './i18n.js'
import type { Language } from './i18n.js'
import { finite, record } from './model.js'
import type { Bundle, ReplayEvent } from './model.js'
import { eventSlot, labelFor, normalize, skillWeapon, slots } from './names.js'
import type { AbilitySlot, Group } from './names.js'

export type ImageLayer = {
  image: HTMLImageElement
  transform: Matrix
  opacity: number
}
type NamedIcon = { displayName: string, displayIcon?: string }
export type Callout = { regionName: string, superRegionName?: string, location: { x: number, y: number } }
export type Ability = NamedIcon & { slot: AbilitySlot }
export type AssetRecord = NamedIcon & {
  developerName?: string
  mapUrl?: string
  killStreamIcon?: string
  role?: NamedIcon
  abilities?: Ability[]
  assetPath?: string
  callouts?: Callout[]
  xMultiplier?: number
  yMultiplier?: number
  xScalarToAdd?: number
  yScalarToAdd?: number
}
const BASE = 'https://valorant-api.com/v1/'
const paths = { maps: 'maps', agents: 'agents?isPlayableCharacter=true', weapons: 'weapons', gear: 'gear', gamemodes: 'gamemodes' }
export type Catalog = Record<keyof typeof paths, AssetRecord[]>
export const cacheName = 'vrfview-imagery-v2'
export const maxAge = 24 * 60 * 60 * 1000
const mediaPath = /^\/(?:(?:maps|agents|gear|gamemodes|agents\/roles)\/[a-z0-9-]+\/displayicon|weapons\/[a-z0-9-]+\/(?:displayicon|killstreamicon)|agents\/[a-z0-9-]+\/abilities\/(?:ability1|ability2|grenade|ultimate)\/displayicon)\.png$/i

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
  return catalog.find(m => !!m.mapUrl && m.mapUrl.toLowerCase() === map.url?.toLowerCase()) ??
    catalog.find(m => matches('maps', map.name, m.displayName, m.mapUrl?.split('/').at(-1)))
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

export const calloutName = (c: Callout) => [c.superRegionName, c.regionName].filter(Boolean).join(' ')

/** Retain only used fields, including after reading an existing cache entry. */
export function trimCatalog(result: unknown): AssetRecord[] {
  if (!record(result) || !Array.isArray(result.data)) throw new Error('Imagery catalog unavailable')
  const string = (s: unknown) => typeof s === 'string' && s.length <= 512 ? s : undefined
  const number = (v: unknown) => finite(v) ? v : undefined
  const named = (r: unknown): NamedIcon | undefined => {
    if (!record(r)) return
    const displayName = string(r.displayName)
    return displayName ? { displayName, displayIcon: mediaURL(string(r.displayIcon)) } : undefined
  }
  return result.data.flatMap((r: unknown) => {
    const icon = named(r)
    if (!record(r) || !icon) return []
    const abilities = Array.isArray(r.abilities) ? r.abilities.flatMap((v: unknown) => {
      const skill = named(v)
      const slot = slots.find(k => record(v) && k === v.slot)
      return slot && skill ? [{ ...skill, slot }] : []
    }) : undefined
    const callouts = Array.isArray(r.callouts) ? r.callouts.flatMap((c: unknown) => {
      if (!record(c) || !record(c.location)) return []
      const { x, y } = c.location, regionName = string(c.regionName)
      return regionName && finite(x) && finite(y) ?
        [{ regionName, superRegionName: string(c.superRegionName), location: { x, y } }] : []
    }) : undefined
    return [{
      ...icon, developerName: string(r.developerName), mapUrl: string(r.mapUrl),
      killStreamIcon: mediaURL(string(r.killStreamIcon)), role: named(r.role), assetPath: string(r.assetPath),
      xMultiplier: number(r.xMultiplier), yMultiplier: number(r.yMultiplier),
      xScalarToAdd: number(r.xScalarToAdd), yScalarToAdd: number(r.yScalarToAdd), abilities, callouts,
    }]
  })
}

/** Locale is in each catalogue URL. Identical, language-neutral PNGs share a cache entry. */
async function request<T>(url: string, signal: AbortSignal, decode: (response: Response) => Promise<T>): Promise<T> {
  let cache: Cache | undefined, hit: Response | undefined
  try {
    cache = await globalThis.caches?.open(cacheName)
    hit = await cache?.match(url)
  } catch { /* Private browsing and insecure origins may have no Cache Storage. */ }
  signal.throwIfAborted()
  const age = Date.now() - Number(hit?.headers.get('x-vrfview-cached-at'))
  if (hit && (globalThis.navigator?.onLine === false || age >= 0 && age < maxAge)) {
    try { return await decode(hit) } catch {
      hit = undefined
      try { await cache?.delete(url) } catch { /* A successful fetch can replace it. */ }
    }
    signal.throwIfAborted()
  }
  if (globalThis.navigator?.onLine === false) throw new Error('No cached imagery')
  try {
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache: 'no-cache',
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    })
    if (!response.ok) throw new Error('Imagery unavailable')
    // Date is not consistently exposed over CORS. Stamp reduced JSON and media ourselves.
    const headers = { 'x-vrfview-cached-at': String(Date.now()) }
    const result = url.endsWith('.png') ? new Response(await response.blob(), { headers }) :
      Response.json({ data: trimCatalog(await response.json()) }, { headers })
    signal.throwIfAborted()
    // Never replace a working image with a truncated response, even for HTTP 200.
    const decoded = await decode(cache ? result.clone() : result)
    if (cache && !signal.aborted) void cache.put(url, result).catch(() => {})
    return decoded
  } catch (error) {
    if (hit && !signal.aborted) return decode(hit)
    throw error
  }
}

export async function catalog(kind: keyof Catalog, signal: AbortSignal, lang: Language = language) {
  const url = new URL(BASE + paths[kind])
  url.searchParams.set('language', locales[lang])
  return request(url.href, signal, async response => trimCatalog(await response.json()))
}

export async function decodeImage(blob: Blob) {
  const image = new Image()
  image.src = URL.createObjectURL(blob)
  try { await image.decode() } catch {
    URL.revokeObjectURL(image.src)
    throw new ViewerError('imageError')
  }
  return image
}

export function release(image?: HTMLImageElement) {
  if (image?.src.startsWith('blob:')) URL.revokeObjectURL(image.src)
}

export type AssetState = 'off' | 'loading' | 'ready' | 'partial' | 'fallback'
export type Skill = { name: string, slot: AbilitySlot, image?: HTMLImageElement }

/** Each replay and language has its own generation. Decode each requested image once. */
export class Art {
  map?: ImageLayer
  // Some Team Deathmatch icons have no usable coordinate multipliers.
  adjustable?: { image: HTMLImageElement, key: string }
  mapName?: string
  callouts: Callout[] = []
  names = new Map<string, string>()
  roles = new Map<string, string>()
  portraits = new Map<string, HTMLImageElement>()
  roleIcons = new Map<string, HTMLImageElement>()
  weapons = new Map<string, HTMLImageElement>()
  weaponNames = new Map<string, string>()
  gear = new Map<string, HTMLImageElement>()
  gearNames = new Map<string, string>()
  abilities = new Map<string, Map<AbilitySlot, Skill>>()
  spike?: HTMLImageElement
  status: AssetState = 'off'
  private controller = new AbortController()
  private images = new Map<string, Promise<HTMLImageElement | undefined>>()
  private decoded = new Set<HTMLImageElement>()
  private failed = false

  constructor(readonly lang: Language = language) {}

  dispose() {
    this.controller.abort()
    for (const image of this.decoded) release(image)
    this.decoded.clear()
    this.images.clear()
  }

  agent(name: string) { return this.names.get(name) ?? labelFor('agents', name, this.lang) }
  weapon(name: string) {
    const ability = skillWeapon(name)
    return this.weaponNames.get(name) ?? (ability ? ability[this.lang === 'ko' ? 3 : 2] : labelFor('weapons', name, this.lang))
  }
  armor(name: string) { return this.gearNames.get(name) ?? labelFor('gear', name, this.lang) }

  skill(event: ReplayEvent, caster?: string | null) {
    // In older bundles a lone p on a blind is the victim, never the caster.
    const agent = event.effectAgent ?? (event.kind === 'blind' && !event.target ? null : caster)
    if (!agent) return
    const slot = eventSlot(event, agent)
    return slot && this.abilities.get(agent)?.get(slot)
  }

  /** Keep only the user-selected transform. The game image retains its normal cache lifetime. */
  align(transform?: Matrix) {
    if (!this.adjustable) return false
    const { image, key } = this.adjustable
    this.map = transform && { image, transform, opacity: 0.88 }
    try {
      if (transform) localStorage.setItem(key, JSON.stringify(transform))
      else localStorage.removeItem(key)
      return true
    } catch { return false }
  }

  private async image(url: string) {
    const signal = this.controller.signal
    const image = await request(url, signal, async response => decodeImage(await response.blob()))
    if (signal.aborted) { release(image); return }
    this.decoded.add(image)
    return image
  }

  private read(url?: string) {
    const path = mediaURL(url)
    if (!path || this.controller.signal.aborted) return
    if (!this.images.has(path)) this.images.set(path, this.image(path).catch(() => undefined))
    return this.images.get(path)
  }

  async load(bundle: Bundle, onAssetLoaded: () => void) {
    this.status = 'loading'
    const signal = this.controller.signal
    const update = () => { if (!signal.aborted) onAssetLoaded() }
    const load = async (url: string | undefined, attach: (icon: HTMLImageElement) => void, fallback?: string) => {
      const icon = await this.read(url) ?? await this.read(fallback)
      if (!icon) { this.failed = true; return }
      if (signal.aborted) return
      attach(icon)
      update()
    }
    const map = async () => {
      const entry = findMap(await catalog('maps', signal, this.lang), bundle.map)
      if (!entry) return
      this.mapName = entry.displayName
      this.callouts = entry.callouts ?? []
      update()
      const url = entry.displayIcon
      if (!url) return
      await load(url, image => {
        let transform: Matrix
        try { transform = calibration(entry) }
        catch {
          const key = 'vrfview:alignment:' + url
          this.adjustable = { image, key }
          try { transform = calibration({ affine: JSON.parse(localStorage.getItem(key) ?? 'null') }) }
          catch { return } // Wait for two known points instead of guessing a scale.
        }
        this.map = { transform, image, opacity: 0.88 }
      })
    }
    const equipment = new Set<string>(), agents = new Set<string>()
    for (const p of bundle.players) if (p.agent) agents.add(p.agent)
    for (const e of bundle.events) {
      if (e.weapon) equipment.add(e.weapon)
      if (e.effectAgent) agents.add(e.effectAgent)
    }
    for (const s of bundle.states) if (s.weapon) equipment.add(s.weapon)
    const characters = async () => {
      const list = await catalog('agents', signal, this.lang)
      const primary: Promise<void>[] = [], secondary: (() => Promise<void>)[] = []
      for (const name of agents) {
        const a = findAgent(list, name)
        if (!a) continue
        this.names.set(name, a.displayName)
        if (a.role) {
          this.roles.set(name, a.role.displayName)
          primary.push(load(a.role.displayIcon, image => this.roleIcons.set(name, image)))
        }
        primary.push(load(a.displayIcon, image => this.portraits.set(name, image)))
        const skills = new Map<AbilitySlot, Skill>()
        this.abilities.set(name, skills)
        for (const ability of a.abilities ?? []) {
          const skill: Skill = { name: ability.displayName, slot: ability.slot }
          skills.set(ability.slot, skill)
          const task = () => load(ability.displayIcon, image => { skill.image = image })
          if (ability.slot === 'Ultimate') primary.push(task())
          else secondary.push(task)
        }
      }
      for (const weapon of equipment) {
        const alias = skillWeapon(weapon)
        const agent = alias && findAgent(list, alias[0])
        const skill = agent && findAbility(agent, alias[1])
        if (skill) {
          this.weaponNames.set(weapon, skill.displayName)
          primary.push(load(skill.displayIcon, image => this.weapons.set(weapon, image)))
        }
      }
      update()
      await Promise.all([...primary, ...secondary.map(task => task())])
    }
    const weapons = async () => {
      const list = await catalog('weapons', signal, this.lang)
      await Promise.all(Array.from(equipment, async name => {
        const w = findWeapon(list, name)
        if (!w) return
        this.weaponNames.set(name, w.displayName)
        await load(w.killStreamIcon, image => this.weapons.set(name, image), w.displayIcon)
      }))
    }
    const armor = async () => {
      const list = await catalog('gear', signal, this.lang)
      await Promise.all(['Heavy', 'Light', 'Plasma'].map(async name => {
        const g = findGear(list, name)
        if (!g) return
        this.gearNames.set(name, g.displayName)
        await load(g.displayIcon, image => this.gear.set(name, image))
      }))
    }
    const spike = async () => {
      const modes = await catalog('gamemodes', signal, this.lang)
      // The API has a standard bomb mode emblem, no separate Spike item.
      const mode = modes.find(m => m.assetPath?.endsWith('/Bomb/BombGameMode_PrimaryAsset'))
      if (mode) await load(mode.displayIcon, image => {
        this.spike = image
        for (const name of equipment) if (labelFor('weapons', name) === 'Spike') this.weapons.set(name, image)
      })
    }
    const results = await Promise.allSettled([map(), characters(), weapons(), armor(), spike()])
    if (signal.aborted) return
    this.status = !this.decoded.size ? 'fallback' :
      this.failed || results.some(r => r.status === 'rejected') ? 'partial' : 'ready'
    update()
  }
}

export type LocalMap = ImageLayer & {
  blob: Blob
  orientation: Orientation
}
export type SavedMap = Omit<LocalMap, 'image'>
function mapStore<T>(key: string, mode: 'save' | 'load' | 'remove', value?: SavedMap) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('vrfview-local-maps', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('maps')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const transaction = db.transaction('maps', mode === 'load' ? 'readonly' : 'readwrite')
      const store = transaction.objectStore('maps')
      const result = mode === 'load' ? store.get(key) : mode === 'save' ? store.put(value, key) : store.delete(key)
      transaction.oncomplete = () => { resolve(result.result as T); db.close() }
      transaction.onabort = () => { reject(transaction.error); db.close() }
    }
  })
}

export function saveMap(key: string, layer?: LocalMap) {
  if (!layer) return mapStore<void>(key, 'remove')
  const { blob, transform, opacity, orientation } = layer
  return mapStore<void>(key, 'save', { blob, transform, opacity, orientation })
}

export async function restoreMap(key: string): Promise<LocalMap | undefined> {
  const saved = await mapStore<SavedMap | undefined>(key, 'load')
  if (!saved) return
  return { ...saved, transform: calibration({ affine: saved.transform }), orientation: saved.orientation ?? neutral(),
    image: await decodeImage(saved.blob) }
}
