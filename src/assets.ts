/** Optional runtime imagery. No replay-derived string ever enters an asset URL. */
import { calibration, neutral } from './geometry.js'
import type { Matrix, Orientation } from './geometry.js'
import { record } from './model.js'
import type { Bundle } from './model.js'

export type ImageLayer = {
  image: HTMLImageElement
  transform: Matrix
  opacity: number
}
export type AssetRecord = {
  displayName: string
  developerName?: string
  mapUrl?: string
  displayIcon?: string
  killStreamIcon?: string
  role?: { displayName?: string }
  assetPath?: string
}
export type Catalog = Record<'maps' | 'agents' | 'weapons', AssetRecord[]>
const BASE = 'https://valorant-api.com/v1/'
const paths = { maps: 'maps', agents: 'agents?isPlayableCharacter=true', weapons: 'weapons' }
const cacheName = 'vrfview-imagery-v1'
const normalize = (s?: string) => s?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? ''

export function mediaURL(url?: string) {
  if (!url) return
  try {
    const parsed = new URL(url)
    if (parsed.origin === 'https://media.valorant-api.com' && !parsed.username && !parsed.password &&
        /^\/(maps|agents|weapons)\/[a-z0-9-]+\/(displayicon|killstreamicon)\.png$/i.test(parsed.pathname)
        && !parsed.search && !parsed.hash) return parsed.href
  } catch { /* Invalid media stays vector-only. */ }
  return undefined
}

export function findMap(catalog: AssetRecord[], map: Bundle['map']) {
  return catalog.find(m => !!m.mapUrl && m.mapUrl.toLowerCase() === map.url?.toLowerCase()) ??
    catalog.find(m => normalize(m.displayName) === normalize(map.name))
}

export function findAgent(catalog: AssetRecord[], name: string) {
  const match = name.match(/\/Characters\/([a-z]+)\//i)?.[1] ?? name.replace(/_PC(?:_C)?$/i, '')
  const key = normalize(match)
  return key ? catalog.find(a => [a.developerName, a.displayName, a.assetPath?.split('/').at(-2)]
    .some(n => normalize(n) === key)) : undefined
}

export function findWeapon(catalog: AssetRecord[], name: string) {
  const key = normalize(name === 'Compact Pistol' ? 'Bandit' : name)
  return key ? catalog.find(w => normalize(w.displayName) === key ||
    normalize(w.assetPath?.split('/').at(-2)) === key) : undefined
}

async function request(url: string, signal: AbortSignal): Promise<Response> {
  const cache = await globalThis.caches?.open(cacheName).catch(() => undefined)
  const hit = await cache?.match(url).catch(() => undefined)
  const isIcon = url.endsWith('.png')
  // Cross-origin Date is often invisible. Stamp our own reduced catalog on this device.
  const fetched = Number(hit?.headers.get('x-vrfview-cached-at'))
  if (globalThis.navigator?.onLine === false) {
    if (hit) return hit
    throw new Error('No offline imagery available')
  }
  if (hit && (isIcon || Date.now() - fetched < 86400000)) return hit
  try {
    let result = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    })
    if (!result.ok) throw new Error('Imagery unavailable')
    if (!isIcon) {
      const data = trimCatalog(await result.json())
      result = Response.json({ data }, { headers: { 'x-vrfview-cached-at': String(Date.now()) } })
    }
    if (cache) void cache.put(url, result.clone()).catch(() => {})
    return result
  } catch (error) {
    if (hit) return hit
    throw error
  }
}

/** Never retain unrelated metadata such as skins, biographies or alternate art. */
function trimCatalog(result: unknown) {
  if (!record(result) || !Array.isArray(result.data)) throw new Error('Imagery catalog unavailable')
  const string = (s: unknown) => typeof s === 'string' ? s : undefined
  const metric = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? x : undefined
  return result.data.flatMap((r: unknown) => {
    if (!record(r) || typeof r.displayName !== 'string') return []
    return [{
      displayName: r.displayName, developerName: string(r.developerName), mapUrl: string(r.mapUrl),
      displayIcon: mediaURL(string(r.displayIcon)), killStreamIcon: mediaURL(string(r.killStreamIcon)),
      role: record(r.role) ? { displayName: string(r.role.displayName) } : undefined, assetPath: string(r.assetPath),
      xMultiplier: metric(r.xMultiplier), yMultiplier: metric(r.yMultiplier),
      xScalarToAdd: metric(r.xScalarToAdd), yScalarToAdd: metric(r.yScalarToAdd),
    }]
  })
}

export async function catalog(kind: keyof Catalog, signal: AbortSignal): Promise<AssetRecord[]> {
  const response = await request(BASE + paths[kind], signal)
  return trimCatalog(await response.json())
}

export async function decodeImage(blob: Blob) {
  const image = new Image()
  image.src = URL.createObjectURL(blob)
  try { await image.decode() } catch {
    URL.revokeObjectURL(image.src)
    throw new Error('Choose a valid PNG, WebP or SVG map.')
  }
  return image
}

export function release(image?: HTMLImageElement) {
  if (image?.src.startsWith('blob:')) URL.revokeObjectURL(image.src)
}

/** Separate generations allow switching bundles or disabling the network mid-load. */
export class Art {
  map?: ImageLayer
  mapName?: string
  names = new Map<string, string>()
  roles = new Map<string, string>()
  portraits = new Map<string, HTMLImageElement>()
  weapons = new Map<string, HTMLImageElement>()
  status = 'Offline vector'
  private controller = new AbortController()

  dispose() {
    this.controller.abort()
    release(this.map?.image)
    for (const image of this.portraits.values()) release(image)
    for (const image of this.weapons.values()) release(image)
  }

  async load(bundle: Bundle, changed: () => void) {
    this.status = 'Loading imagery'
    const signal = this.controller.signal
    const read = async (url?: string) => {
      const path = mediaURL(url)
      if (!path || signal.aborted) return
      const response = await request(path, signal)
      const image = await decodeImage(await response.blob())
      if (signal.aborted) { release(image); return }
      return image
    }
    const update = () => { if (!signal.aborted) changed() }
    const map = async () => {
      const entry = findMap(await catalog('maps', signal), bundle.map)
      if (!entry) return
      this.mapName = entry.displayName
      const transform = calibration(entry)
      const image = await read(entry.displayIcon)
      if (image) this.map = { transform, image, opacity: 0.86 }
      update()
    }
    const agents = async () => {
      const list = await catalog('agents', signal)
      const names = new Set(bundle.players.map(p => p.agent).filter((n): n is string => !!n))
      await Promise.allSettled(Array.from(names, async name => {
        const a = findAgent(list, name)
        if (!a) return
        this.names.set(name, a.displayName)
        if (a.role?.displayName) this.roles.set(name, a.role.displayName)
        const icon = await read(a.displayIcon)
        if (icon) this.portraits.set(name, icon)
        update()
      }))
    }
    const weapons = async () => {
      const list = await catalog('weapons', signal)
      const names = new Set([...bundle.states, ...bundle.events].map(e => e.weapon).filter((n): n is string => !!n))
      await Promise.allSettled(Array.from(names, async name => {
        const w = findWeapon(list, name)
        if (!w) return
        const icon = await read(mediaURL(w.killStreamIcon) ?? w.displayIcon)
        if (icon) this.weapons.set(name, icon)
        update()
      }))
    }
    await Promise.allSettled([map(), agents(), weapons()])
    this.status = this.map || this.portraits.size || this.weapons.size ? 'Imagery ready' : 'Vector fallback'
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
