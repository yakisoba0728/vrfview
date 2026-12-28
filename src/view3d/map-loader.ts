import { ViewerError } from '../i18n.js'
import type { MessageKey, Notice } from '../i18n.js'
import type { Bundle } from '../model.js'
import type { GlbScene } from './glb.js'
import { glbLimit } from './glb-data.js'
import { downloadMap, sidecarSources } from './local.js'
import { manifestLimit, mapEntry, parseManifest, referenceAlignment } from './manifest.js'
import type { MapEntry } from './manifest.js'
import { readSidecars } from './sidecars.js'
import type { Sidecars } from './sidecars.js'

export type MapSource = { file: File, entry?: MapEntry }
export type LoadedMap = MapSource & { scene: GlbScene }
type Reply = { scene?: GlbScene, error?: MessageKey }

async function readManifest(file: File) {
  if (file.size > manifestLimit) throw new ViewerError('map3dLimit')
  try { return parseManifest(JSON.parse(await file.text())) }
  catch (error) { throw error instanceof ViewerError ? error : new ViewerError('map3dManifest') }
}

function decode(source: MapSource, signal: AbortSignal) {
  signal.throwIfAborted()
  if (source.file.size > glbLimit) throw new ViewerError('map3dLimit')
  const worker = new Worker(new URL('./map-worker.js', import.meta.url), { type: 'module' })
  return new Promise<GlbScene>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.scene) resolve(data.scene)
      else reject(new ViewerError(data.error ?? 'map3dRead'))
    }
    worker.onerror = event => { event.preventDefault(); reject(new ViewerError('map3dRead')) }
    worker.onmessageerror = () => reject(new ViewerError('map3dRead'))
    worker.postMessage(source)
  }).finally(() => worker.terminate())
}

export type MapSelection = { model?: MapSource, sidecars: Sidecars }
type Plan = MapSelection & { invalid?: boolean, pending?: MapEntry[], notice?: Notice }

/** Manual selections supersede discovery. Keep the last working scene until its replacement is ready. */
export class MapLoader {
  private controller?: AbortController
  private pending?: MapEntry[]
  current?: LoadedMap
  sidecars: Sidecars = {}

  constructor(private map: Bundle['map'], private install: (map: LoadedMap | undefined, sidecars: Sidecars) => void,
              private status: (notice?: Notice) => void) {}

  /** No decoded mesh, floor index or GL handles survive a switch to 2D. */
  get selection(): MapSelection | undefined {
    const { current, sidecars } = this
    if (!current && !sidecars.specs && !sidecars.calibration) return
    return { model: current && { file: current.file, entry: current.entry }, sidecars }
  }

  cancel() {
    this.controller?.abort()
    this.controller = undefined
  }

  clear() {
    this.cancel()
    this.pending = undefined
    this.install(undefined, {})
    this.current = undefined
    this.sidecars = {}
    this.status()
  }

  private async discoverEntry(signal: AbortSignal, directory?: string) {
    let file: File
    try {
      file = await downloadMap(signal, undefined, directory)
    } catch (reason) {
      if (reason instanceof ViewerError && reason.notice.key !== 'map3dRead') throw reason
      return // The optional local directory may be missing.
    }
    return mapEntry(await readManifest(file), this.map)
  }

  discover(directory?: string | null, explicit?: string | null) {
    return this.load(async signal => {
      const entry = directory === null ? undefined : await this.discoverEntry(signal, directory)
      signal.throwIfAborted()
      if (!entry && (!explicit || explicit === 'off')) return
      this.status({ key: 'map3dChecking', values: [] })
      let metadata
      try {
        metadata = readSidecars(sidecarSources(signal, directory ?? undefined, explicit))
      } catch {
        metadata = { sidecars: {}, invalid: true }
      }
      const model = entry && { entry, file: await downloadMap(signal, entry.file, directory ?? undefined) }
      return { model, ...await metadata }
    })
  }

  restore(selection: MapSelection) { return this.load(async () => selection) }

  open(files: File[], previous?: MapSelection) {
    return this.load(async signal => {
      const named = (name: string) => files.find(file => file.name.toLowerCase() === name)
      const manifest = named('maps-manifest.json')
      const calibration = named('map-calibration.json'), specs = named('ability-specs.json')
      const models = files.filter(file => /\.glb$/i.test(file.name))
      if (!files.length || [manifest, calibration, specs].filter(Boolean).length + models.length !== files.length) {
        throw new ViewerError('map3dFiles')
      }
      // Dropping just a JSON file in 2D may reopen a previously selected map.
      const current = this.current ?? previous?.model
      const metadata = await readSidecars({ calibration, specs }, previous?.sidecars ?? this.sidecars)
      signal.throwIfAborted()
      if (!manifest && !models.length) return { model: current, pending: this.pending, ...metadata }
      const entries = manifest ? await readManifest(manifest) : this.pending
      signal.throwIfAborted()
      if (!entries) {
        if (models.length !== 1) throw new ViewerError('map3dFiles')
        return { model: { file: models[0] }, ...metadata }
      }
      if (!models.length) {
        const entry = mapEntry(entries, this.map)
        if (!entry) throw new ViewerError('map3dMismatch')
        if (current && mapEntry(entries, this.map, current.file.name) === entry) {
          return { model: { file: current.file, entry }, ...metadata }
        }
        return { model: current, pending: entries, notice: { key: 'map3dChoose', values: [entry.file] }, ...metadata }
      }
      const choices = models.map(file => ({ file, entry: mapEntry(entries, this.map, file.name) })).filter(p => p.entry)
      if (choices.length !== 1) throw new ViewerError('map3dMismatch')
      return { model: choices[0], ...metadata }
    })
  }

  private async load(source: (signal: AbortSignal) => Promise<Plan | undefined>) {
    this.cancel()
    this.controller = new AbortController()
    const { signal } = this.controller
    try {
      const plan = await source(signal)
      if (!plan || signal.aborted) return
      const { model, sidecars } = plan
      let next = this.current
      if (model && model !== this.current) {
        this.status({ key: 'map3dChecking', values: [] })
        const scene = await decode(model, signal)
        if (signal.aborted) return
        next = { ...model, scene }
      }
      if (next !== this.current || sidecars.specs !== this.sidecars.specs || sidecars.calibration !== this.sidecars.calibration) {
        this.install(next, sidecars)
        this.current = next
        this.sidecars = sidecars
      }
      this.pending = plan.pending
      const outside = next?.entry && referenceAlignment(next.entry, next.scene.bounds).some(p => !p.inside)
      const key = outside ? 'map3dOutside' : plan.invalid ? 'map3dMetadata' : undefined
      this.status(plan.notice ?? (key && { key, values: [] }))
    } catch (error) {
      if (!signal.aborted) this.status(error instanceof ViewerError ? error.notice : { key: 'map3dRead', values: [] })
    }
  }
}
