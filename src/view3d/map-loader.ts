import { ViewerError } from '../i18n.js'
import type { MessageKey, Notice } from '../i18n.js'
import type { Bundle } from '../model.js'
import type { GlbScene } from './glb.js'
import { glbLimit } from './glb-data.js'
import { downloadMap } from './local.js'
import { manifestLimit, mapEntry, parseManifest, referenceAlignment } from './manifest.js'
import type { MapEntry } from './manifest.js'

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

/** Manual selections supersede discovery. Keep the last working scene until its replacement is ready. */
export class MapLoader {
  private controller?: AbortController
  private pending?: MapEntry[]
  current?: LoadedMap

  constructor(private map: Bundle['map'], private install: (map?: LoadedMap) => void,
              private status: (notice?: Notice) => void) {}

  cancel() {
    this.controller?.abort()
    this.controller = undefined
  }

  clear() {
    this.cancel()
    this.pending = undefined
    this.current = undefined
    this.install()
    this.status()
  }

  discover(directory?: string) {
    return this.load(async signal => {
      let file: File
      try {
        file = await downloadMap(signal, undefined, directory)
      } catch (reason) {
        if (reason instanceof ViewerError && reason.notice.key !== 'map3dRead') throw reason
        return // The optional local directory may be missing.
      }
      const entries = await readManifest(file)
      signal.throwIfAborted()
      const entry = mapEntry(entries, this.map)
      if (entry) {
        this.status({ key: 'map3dChecking', values: [] })
        return { entry, file: await downloadMap(signal, entry.file, directory) }
      }
      return undefined
    })
  }

  restore(source: MapSource) { return this.load(async () => source) }

  open(files: File[]) {
    return this.load(async signal => {
      const manifests = files.filter(file => /^maps-manifest\.json$/i.test(file.name))
      const models = files.filter(file => /\.glb$/i.test(file.name))
      if (!files.length || manifests.length > 1 || manifests.length + models.length !== files.length) {
        throw new ViewerError('map3dFiles')
      }
      const entries = manifests[0] ? await readManifest(manifests[0]) : this.pending
      signal.throwIfAborted()
      if (!entries) {
        if (models.length !== 1) throw new ViewerError('map3dFiles')
        return { file: models[0] }
      }
      if (!models.length) {
        const entry = mapEntry(entries, this.map)
        if (!entry) throw new ViewerError('map3dMismatch')
        if (this.current && mapEntry(entries, this.map, this.current.file.name) === entry) {
          return { file: this.current.file, entry }
        }
        this.pending = entries
        this.status({ key: 'map3dChoose', values: [entry.file] })
        return undefined
      }
      const choices = models.map(file => ({ file, entry: mapEntry(entries, this.map, file.name) })).filter(p => p.entry)
      if (choices.length !== 1) throw new ViewerError('map3dMismatch')
      return choices[0]
    })
  }

  private async load(source: (signal: AbortSignal) => Promise<MapSource | undefined>) {
    this.cancel()
    this.controller = new AbortController()
    const { signal } = this.controller
    try {
      const selection = await source(signal)
      if (!selection || signal.aborted) return
      this.status({ key: 'map3dChecking', values: [] })
      const scene = await decode(selection, signal)
      if (signal.aborted) return
      const next = { ...selection, scene }
      this.install(next)
      this.current = next
      this.pending = undefined
      const outside = next.entry && referenceAlignment(next.entry, scene.bounds).some(p => !p.inside)
      this.status(outside ? { key: 'map3dOutside', values: [] } : undefined)
    } catch (error) {
      if (!signal.aborted) this.status(error instanceof ViewerError ? error.notice : { key: 'map3dRead', values: [] })
    }
  }
}
