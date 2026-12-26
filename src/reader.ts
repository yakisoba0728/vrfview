/** A file selection supersedes both an initial URL request and any worker. */
import { errorNotice, ViewerError } from './i18n.js'
import type { Notice } from './i18n.js'
import type { Bundle } from './model.js'

type Reply = { progress?: number, error?: Notice, bundle?: Bundle }
type ReaderEvents = {
  loading: (step: 'opening' | 'reading') => void
  progress: (rows: number) => void
  ready: (data: Bundle) => void
  fail: (error: Notice) => void
}

/** The only request derived from the query string is an explicit same-origin replay URL. */
export function bundleUrl(raw: string, base: string) {
  let url: URL
  try { url = new URL(raw, base) } catch { throw new ViewerError('urlError') }
  if (url.origin !== new URL(base).origin || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new ViewerError('urlError')
  }
  return url
}

export class ReplayReader {
  private worker?: Worker
  private request?: AbortController

  constructor(private events: ReaderEvents, private create = () =>
    new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' })) {}

  cancel() {
    this.request?.abort()
    this.request = undefined
    this.worker?.terminate()
    this.worker = undefined
  }

  async open(raw: string, base: string) {
    this.cancel()
    this.request = new AbortController()
    const { signal } = this.request
    try {
      const address = bundleUrl(raw, base)
      this.events.loading('opening')
      const response = await fetch(address, { redirect: 'error', signal })
      if (!response.ok) throw new ViewerError('serverError', response.status)
      const blob = await response.blob()
      if (!signal.aborted) this.read([new File([blob], 'replay.vrfview.json')])
    } catch (reason) {
      if (signal.aborted) return
      this.cancel()
      this.events.fail(errorNotice(reason))
    }
  }

  read(files: File[]) {
    this.cancel()
    this.events.loading('reading')
    const fail = (notice: Notice = { key: 'workerError', values: [] }) => {
      this.cancel()
      this.events.fail(notice)
    }
    try {
      const current = this.worker = this.create()
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (current !== this.worker) return
        if (data?.progress !== undefined) { this.events.progress(data.progress); return }
        if (!data?.bundle) { fail(data?.error); return }
        this.cancel()
        try { this.events.ready(data.bundle) } catch (reason) { this.events.fail(errorNotice(reason)) }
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
