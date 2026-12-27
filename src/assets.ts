/** Runtime imagery. No replay-derived string ever enters an asset URL. */
import { calibration } from './geometry.js'
import type { Matrix } from './geometry.js'
import { language, locales, ViewerError } from './i18n.js'
import type { Language } from './i18n.js'
import type { Bundle, ReplayEvent } from './model.js'
import { eventSlot, labelFor, normalize, skillWeapon } from './names.js'
import type { AbilitySlot } from './names.js'
import { findAgent, findCreds, findGear, findMap, findSpike, findWeapon, mediaURL, trimCatalog } from './catalog.js'
import type { Ability, AssetRecord, Callout } from './catalog.js'

export * from './catalog.js'

export type ImageLayer = {
  image: HTMLImageElement
  transform: Matrix
  opacity: number
}
const BASE = 'https://valorant-api.com/v1/'
const paths = { maps: 'maps', agents: 'agents?isPlayableCharacter=true', weapons: 'weapons', gear: 'gear',
  gamemodes: 'gamemodes', equippables: 'gamemodes/equippables', currencies: 'currencies' }
const catalogVersion = '2'
export type Catalog = Record<keyof typeof paths, AssetRecord[]>
export const cacheName = 'vrfview-imagery-v4'
export const maxAge = 24 * 60 * 60 * 1000
/** Locale is in each catalogue URL. Identical, language-neutral PNGs share a cache entry. */
async function request<T>(url: string, signal: AbortSignal, decode: (response: Response) => Promise<T>): Promise<T> {
  let cache: Cache | undefined, hit: Response | undefined
  try {
    cache = await globalThis.caches?.open(cacheName)
    hit = await cache?.match(url)
  } catch { /* Private browsing and insecure origins may have no Cache Storage. */ }
  signal.throwIfAborted()
  const age = Date.now() - Number(hit?.headers.get('x-vrfview-cached-at'))
  const current = url.endsWith('.png') || hit?.headers.get('x-vrfview-catalog') === catalogVersion
  if (hit && (globalThis.navigator?.onLine === false || current && age >= 0 && age < maxAge)) {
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
    // CORS can hide Date, so cache entries carry a local timestamp.
    const headers = { 'x-vrfview-cached-at': String(Date.now()) }
    const result = url.endsWith('.png') ? new Response(await response.blob(), { headers }) :
      Response.json({ data: trimCatalog(await response.json()) }, { headers: { ...headers, 'x-vrfview-catalog': catalogVersion } })
    signal.throwIfAborted()
    // Never replace a working image with a truncated response, even for HTTP 200.
    const decoded = await decode(cache ? result.clone() : result)
    if (cache && !signal.aborted) void cache.put(url, result).catch(() => {})
    return decoded
  } catch (error) {
    if (hit && !signal.aborted) {
      try { return await decode(hit) } catch {
        try { await cache?.delete(url) } catch { /* Storage is optional. */ }
      }
    }
    throw error
  }
}

export async function catalog(kind: keyof Catalog, signal: AbortSignal, lang: Language = language) {
  const url = new URL(BASE + paths[kind])
  url.searchParams.set('language', locales[lang])
  return request(url.href, signal, async response => {
    const entries = trimCatalog(await response.json())
    if (!entries.length && kind !== 'currencies' && kind !== 'equippables') throw new Error('Empty catalogue')
    return entries
  })
}

export async function decodeImage(blob: Blob) {
  const image = new Image()
  image.src = URL.createObjectURL(blob)
  try {
    await image.decode()
    if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error('Empty image')
  } catch {
    URL.revokeObjectURL(image.src)
    throw new ViewerError('imageError')
  }
  return image
}

export function release(image?: HTMLImageElement) {
  if (image?.src.startsWith('blob:')) URL.revokeObjectURL(image.src)
}

export type AssetState = 'off' | 'loading' | 'ready' | 'partial' | 'fallback'
export type Skill = { name: string, slot: AbilitySlot, image?: HTMLImageElement, description?: string }

export class Art {
  map?: ImageLayer
  // Some Team Deathmatch icons have no usable coordinate multipliers.
  adjustable?: { image: HTMLImageElement, key: string }
  mapName?: string
  preview?: HTMLImageElement
  accents = new Map<string, string>()
  weaponCatalog: AssetRecord[] = []
  gearCatalog: AssetRecord[] = []
  weaponSkills = new Map<string, Skill>()
  credits?: HTMLImageElement
  creditsName?: string
  spikeItem = false
  callouts: Callout[] = []
  names = new Map<string, string>()
  roles = new Map<string, string>()
  profiles = new Map<string, AssetRecord>()
  passiveIcons = new Map<string, HTMLImageElement>()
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
  private fullSize = new Map<string, HTMLImageElement>()
  private upgrades = new Map<string, () => Promise<void>>()
  private failed = false

  constructor(readonly lang: Language = language) {}

  dispose() {
    this.controller.abort()
    for (const image of this.decoded) release(image)
    this.decoded.clear()
    this.images.clear()
    this.upgrades.clear()
    this.fullSize.clear()
  }

  cardPortrait(name: string, selected: boolean) {
    const upgrade = selected && this.upgrades.get(name)
    if (upgrade) {
      this.upgrades.delete(name)
      void upgrade()
    }
    return this.fullSize.get(name) ?? this.portraits.get(name)
  }

  agent(name: string) { return this.names.get(name) ?? labelFor('agents', name, this.lang) }
  weapon(name: string) {
    const ability = skillWeapon(name)
    return this.weaponNames.get(name) ?? (ability ? ability[this.lang === 'ko' ? 3 : 2] : labelFor('weapons', name, this.lang))
  }
  armor(name: string) { return this.gearNames.get(name) ?? labelFor('gear', name, this.lang) }

  skill(event: ReplayEvent, caster?: string | null) {
    if (event.viaProxy) return this.abilities.get('AggroBot')?.get('Ability1')
    if (event.weapon) return this.weaponSkills.get(event.weapon)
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
      if (!entry) { this.failed = true; return }
      if (!entry.displayIcon) this.failed = true
      this.mapName = entry.displayName
      this.callouts = entry.callouts ?? []
      update()
      const preview = entry.listViewIcon && load(entry.listViewIcon, image => { this.preview = image })
      if (entry.displayIcon) await load(entry.displayIcon, image => {
        let transform: Matrix
        try { transform = calibration(entry) }
        catch {
          const key = 'vrfview:alignment:' + entry.displayIcon
          this.adjustable = { image, key }
          try { transform = calibration({ affine: JSON.parse(localStorage.getItem(key) ?? 'null') }) }
          catch { return } // Wait for two known points instead of guessing a scale.
        }
        this.map = { transform, image, opacity: 0.88 }
      })
      await preview
    }
    const equipment = new Set<string>(), agents = new Set<string>()
    for (const p of bundle.players) if (p.agent) agents.add(p.agent)
    for (const e of bundle.events) {
      if (e.weapon) equipment.add(e.weapon)
      if (e.effectAgent) agents.add(e.effectAgent)
      if (e.viaProxy) agents.add('AggroBot')
    }
    for (const s of bundle.states) if (s.weapon) equipment.add(s.weapon)
    for (const r of bundle.rounds ?? []) for (const loadout of r.loadouts ?? []) {
      if (loadout.primary) equipment.add(loadout.primary)
      if (loadout.sidearm) equipment.add(loadout.sidearm)
    }
    const characters = async () => {
      const list = await catalog('agents', signal, this.lang)
      const primary: Promise<void>[] = [], secondary: (() => Promise<void>)[] = []
      const skillFor = (a: Ability): Skill => ({ name: a.displayName, slot: a.slot, description: a.description })
      for (const name of agents) {
        const a = findAgent(list, name)
        if (!a) { this.failed = true; continue }
        this.names.set(name, a.displayName)
        this.profiles.set(name, a)
        const passive = a.passive?.displayIcon
        if (passive) secondary.push(() => load(passive, image => this.passiveIcons.set(name, image)))
        if (a.accent) this.accents.set(name, a.accent)
        if (a.role) {
          this.roles.set(name, a.role.displayName)
          primary.push(load(a.role.displayIcon, image => this.roleIcons.set(name, image)))
        }
        primary.push(load(a.minimapPortrait, image => this.portraits.set(name, image), a.displayIcon))
        if (a.minimapPortrait && a.displayIcon) this.upgrades.set(name, async () => {
          const image = await this.read(a.displayIcon)
          if (!image || signal.aborted || this.portraits.get(name) === image) return
          this.fullSize.set(name, image)
          update()
        })
        const skills = new Map<AbilitySlot, Skill>()
        this.abilities.set(name, skills)
        for (const ability of a.abilities ?? []) {
          const skill = skillFor(ability)
          skills.set(ability.slot, skill)
          const task = () => load(ability.displayIcon, image => { skill.image = image })
          if (ability.slot === 'Ultimate') primary.push(task())
          else secondary.push(task)
        }
      }
      for (const weapon of equipment) {
        const alias = skillWeapon(weapon)
        const entry = alias && findAgent(list, alias[0])
        const matches = entry && alias ? entry.abilities?.filter(a => a.slot === alias[1]) :
          list.flatMap(a => a.abilities ?? []).filter(a => normalize(a.displayName) === normalize(weapon))
        if (matches?.length !== 1) continue
        const skill = skillFor(matches[0])
        this.weaponNames.set(weapon, skill.name)
        this.weaponSkills.set(weapon, skill)
        primary.push(load(matches[0].displayIcon, image => {
          this.weapons.set(weapon, image)
          skill.image = image
        }))
      }
      update()
      await Promise.all(primary)
      if (!signal.aborted) await Promise.all(secondary.map(task => task()))
    }
    const weapons = async () => {
      const list = this.weaponCatalog = await catalog('weapons', signal, this.lang)
      update()
      await Promise.all(Array.from(equipment, async name => {
        const w = findWeapon(list, name)
        if (!w) return
        this.weaponNames.set(name, w.displayName)
        await load(w.killStreamIcon, image => this.weapons.set(name, image), w.displayIcon)
      }))
    }
    const armor = async () => {
      const list = this.gearCatalog = await catalog('gear', signal, this.lang)
      update()
      await Promise.all(['Heavy', 'Light', 'Plasma'].map(async name => {
        const g = findGear(list, name)
        if (!g) return
        this.gearNames.set(name, g.displayName)
        await load(g.displayIcon, image => this.gear.set(name, image))
      }))
    }
    const credits = async () => {
      const item = findCreds(await catalog('currencies', signal, this.lang))
      if (item?.displayIcon) await load(item.displayIcon, icon => {
        this.credits = icon
        this.creditsName = item.displayName
      })
    }
    const spike = async () => {
      const [items, modes] = await Promise.allSettled([
        catalog('equippables', signal, this.lang), catalog('gamemodes', signal, this.lang),
      ])
      const item = items.status === 'fulfilled' ? findSpike(items.value) : undefined
      const mode = modes.status === 'fulfilled' ?
        modes.value.find(m => m.assetPath?.endsWith('/Bomb/BombGameMode_PrimaryAsset')) : undefined
      const exact = await this.read(item?.displayIcon) ?? await this.read(item?.killStreamIcon)
      const image = exact ?? await this.read(mode?.displayIcon)
      if (!image) { this.failed = true; return }
      this.spikeItem = !!exact
      this.spike = image
      for (const name of equipment) if (labelFor('weapons', name) === 'Spike') this.weapons.set(name, image)
      update()
    }
    const results = await Promise.allSettled([map(), characters(), weapons(), armor(), spike(), credits()])
    if (signal.aborted) return
    this.status = !this.decoded.size ? 'fallback' :
      this.failed || results.some(r => r.status === 'rejected') ? 'partial' : 'ready'
    update()
  }
}
