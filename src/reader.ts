/** A file selection supersedes both an initial URL request and any worker. */
import { confirmBytes, MiB, rawCandidate, validSize } from './file-format.js'
import type { Origin, Stage, Status } from './wasm-drop/types.js'
import { errorNotice, t, ViewerError } from './i18n.js'
import type { MessageKey, Notice } from './i18n.js'
import type { Bundle } from './model.js'

export type Preview = { show(bundle: Bundle): void, retry(): void }

type Reply = { progress?: number | null, error?: Notice, bundle?: Bundle }
type ReaderEvents = {
  loading: (step: 'opening' | 'reading' | 'checking') => void
  progress: (rows: number) => void
  ready: (data: Bundle, origin?: Origin) => void
  prepareReview?: () => Promise<void>
  raw?: (state?: Status) => void
  fail: (error: Notice, retry?: () => void) => void
}

/** The only request derived from the query string is an explicit same-origin replay URL. */
export function bundleUrl(raw: string, base: string) {
  let url: URL
  try { url = new URL(raw, base) } catch { throw new ViewerError('urlError') }
  if (url.origin !== new URL(base).origin || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new ViewerError('urlError')
  }
  let path = url.pathname
  try { path = decodeURIComponent(path) } catch { throw new ViewerError('urlError') }
  if (rawCandidate(path.replace(/\\/g, '/').replace(/\/+$/, ''))) throw new ViewerError('urlError')
  return url
}

type RawSlot = {
  id: number, stage: Stage, controller: AbortController
  blob?: Blob, dispose?: () => void, timer?: number, lastStep?: () => string
}

function supported() {
  return typeof Worker === 'function' && typeof MessageChannel === 'function' &&
    typeof globalThis.Blob?.prototype.slice === 'function' && typeof globalThis.WebAssembly?.instantiate === 'function' &&
    typeof TextDecoder === 'function'
}

export class ReplayReader {
  private generation = 0
  private raw?: RawSlot
  private worker?: Worker
  private request?: AbortController

  constructor(private events: ReaderEvents, private create = () =>
    new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' }),
    private load = () => import('./wasm-drop/job.js')) {}

  cancel() {
    const slot = this.raw
    this.raw = undefined
    this.generation++
    if (slot) {
      clearTimeout(slot.timer)
      slot.controller.abort()
      slot.dispose?.()
      slot.blob = undefined
    }
    this.events.raw?.()
    this.request?.abort()
    this.request = undefined
    this.worker?.terminate()
    this.worker = undefined
  }

  private reject(key: MessageKey, cli = false) {
    if (this.events.raw) this.events.raw({ stage: 'error', text: () => t(key), cli })
    else this.events.fail({ key, values: [] })
  }

  private admit(files: File[]) {
    const file = files[0]
    if (files.length !== 1 || !/\.vrf$/i.test(file.name)) return this.reject('rawSelection')
    const size = file.size
    if (!validSize(size)) return this.reject('rawSize', size > 256 * MiB)
    if (!supported()) return this.reject('rawUnsupported', true)
    let blob: Blob
    try { blob = file.slice(0, size) } catch { return this.reject('rawRead') }
    if (!(blob instanceof Blob) || blob instanceof File || blob.size !== size) return this.reject('rawRead')
    this.raw = { id: this.generation, stage: 'confirm', controller: new AbortController(), blob }
    if (size >= confirmBytes) {
      const mib = Math.ceil(size / MiB)
      this.events.raw?.({ stage: 'confirm', text: () => t('rawLarge', mib) })
    } else void this.confirm()
  }

  async confirm() {
    const slot = this.raw
    if (!slot || slot.stage !== 'confirm') return
    const { signal } = slot.controller
    const current = () => slot === this.raw && slot.id === this.generation && !signal.aborted
    const fail = (state: Status) => {
      if (!current()) return
      // Capture only the fixed localized progress label before retiring both workers.
      const { stage: failedAt, lastStep } = slot
      this.cancel()
      if (this.events.raw) this.events.raw({ ...state, failedAt, lastStep })
      else this.events.fail({ key: 'workerError', values: [] })
    }
    const timeout = () => fail({ stage: 'error', text: () => t('rawTimeout'), cli: true })
    slot.stage = 'loading'
    slot.timer = setTimeout(() => { if (slot.stage === 'loading') timeout() }, 30000)
    slot.lastStep = () => t('rawReading')
    this.events.raw?.({ stage: 'loading', text: slot.lastStep })
    try {
      if (!current()) return
      const { job } = await this.load()
      if (!current()) return
      const active = job({
        id: slot.id, signal, timeout,
        update: state => {
          if (!current() || state.stage === 'error') return
          if (state.stage !== 'loading') clearTimeout(slot.timer)
          slot.stage = state.stage
          slot.lastStep = state.text
          this.events.raw?.(state)
        },
        fail,
        ready: data => {
          if (!current() || slot.stage !== 'validate') return
          this.cancel()
          try { this.events.ready(data, 'direct-vrf') } catch { this.reject('workerError', true) }
        },
      })
      slot.dispose = active.dispose
      const blob = slot.blob!
      slot.blob = undefined
      active.start(blob)
    } catch {
      fail({ stage: 'error', text: () => t('rawModule'), cli: true })
    }
  }

  async open(raw: string, base: string) {
    this.cancel()
    this.request = new AbortController()
    const { signal } = this.request
    try {
      const address = bundleUrl(raw, base)
      this.events.loading('opening')
      const response = await fetch(address, { redirect: 'error', referrerPolicy: 'no-referrer', signal })
      if (!response.ok) throw new ViewerError('serverError', response.status)
      const blob = await response.blob()
      if (!signal.aborted) this.read([new File([blob], 'replay.vrfview.json')])
    } catch (reason) {
      if (signal.aborted) return
      this.cancel()
      this.events.fail(errorNotice(reason))
    }
  }

  read(files: File[], preview?: Preview) {
    this.cancel()
    if (files.some(file => rawCandidate(file.name))) return this.admit(files)
    this.events.loading('reading')
    const fail = (notice: Notice = { key: 'workerError', values: [] }) => {
      this.cancel()
      this.events.fail(notice, preview?.retry)
    }
    try {
      const current = this.worker = this.create()
      current.onmessage = async ({ data }: MessageEvent<Reply>) => {
        if (current !== this.worker) return
        if (data?.progress === null) { this.events.loading('checking'); return }
        if (data?.progress !== undefined) { this.events.progress(data.progress); return }
        if (!data?.bundle) { fail(data?.error); return }
        if (this.events.prepareReview && (data.bundle.review || data.bundle.reviewWarnings?.length)) {
          // Keep Cancel and replacement live while the optional UI module loads.
          try { await this.events.prepareReview() }
          catch { if (this.worker === current) fail(); return }
          if (this.worker !== current) return
        }
        this.cancel()
        try {
          if (preview) preview.show(data.bundle)
          else this.events.ready(data.bundle)
        } catch (reason) { this.events.fail(errorNotice(reason), preview?.retry) }
      }
      current.onerror = event => {
        event.preventDefault()
        if (current === this.worker) fail()
      }
      current.onmessageerror = () => { if (current === this.worker) fail() }
      current.postMessage(files)
    } catch { fail() }
  }
}
