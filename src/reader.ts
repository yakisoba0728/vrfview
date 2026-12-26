/** A file selection supersedes both an initial URL request and any worker. */
import { errorNotice } from './i18n.js'
import type { Notice } from './i18n.js'
import type { Bundle } from './model.js'

type Reply = { progress?: number, error?: Notice, bundle?: Bundle }
type ReaderEvents = {
  progress: (rows: number) => void
  ready: (data: Bundle) => void
  fail: (error: Notice) => void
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

  begin() {
    this.cancel()
    this.request = new AbortController()
    return this.request.signal
  }

  read(files: File[]) {
    this.cancel()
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
