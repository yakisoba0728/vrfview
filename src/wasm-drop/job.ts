import { localized } from '../i18n.js'
import type { Bundle } from '../model.js'
import { failure, progress, rawMessages } from './messages.js'
import { failureCode, isMessage, Passes, validLength } from './protocol.js'
import type { Failure, JobOptions, Stage } from './types.js'

const browser = {
  decode: () => new Worker(new URL('./decode-worker.js', import.meta.url), { type: 'module' }),
  validate: () => new Worker(new URL('./validate-worker.js', import.meta.url), { type: 'module' }),
  channel: () => new MessageChannel(),
  after: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
  clear: (timer: number) => window.clearTimeout(timer),
}

/** Worker B is the schema authority. Check the envelope, never reparse on the page. */
function ready(v: unknown): v is Bundle {
  return !!v && typeof v === 'object' && 'format' in v && v.format === 'vrfview' && 'version' in v && v.version === 1 &&
    'players' in v && Array.isArray(v.players) && v.players.length > 0 && 'provenance' in v && !!v.provenance
}

function retire(worker?: Worker) {
  if (!worker) return
  worker.onmessage = worker.onmessageerror = worker.onerror = null
  worker.terminate()
}

/** The owner arms the loading deadline before importing this module. Subsequent deadlines are per stage. */
export function job(options: JobOptions, io = browser) {
  const { signal, id } = options
  let a: Worker | undefined, b: Worker | undefined, channel: MessageChannel | undefined
  let stage: Stage | 'done' = 'loading', timer: number | undefined, passes: Passes
  const active = () => stage !== 'done' && !signal.aborted
  function dispose() {
    if (stage === 'done') return
    stage = 'done'
    signal.removeEventListener('abort', dispose)
    if (timer !== undefined) io.clear(timer)
    channel?.port1.close()
    channel?.port2.close()
    channel = undefined
    retire(a)
    retire(b)
    a = b = undefined
  }
  function fail(code: Failure = 'worker') {
    if (!active()) return
    dispose()
    options.fail(failure(code))
  }
  function enter(next: 'decode' | 'handoff' | 'validate', ms: number) {
    if (timer !== undefined) io.clear(timer)
    stage = next
    timer = io.after(() => {
      if (active() && stage === next) { dispose(); options.timeout() }
    }, ms)
    options.update({ stage, text: () => localized(next === 'decode' ? rawMessages.loading : rawMessages.build) })
  }
  function wire(worker: Worker) {
    const current = () => active() && (worker === a || worker === b)
    worker.onerror = e => { e.preventDefault(); if (current()) fail() }
    worker.onmessageerror = () => { if (current()) fail() }
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (!current()) return
      try {
        if (isMessage(data, id, 'fail', 'code')) return fail(failureCode(data.code) ? data.code : 'worker')
        if (worker === a) fromDecoder(data)
        else fromValidator(data)
      } catch { fail() }
    }
  }
  function fromDecoder(data: unknown) {
    if (stage === 'loading' && isMessage(data, id, 'loaded')) return enter('decode', 180000)
    if (stage !== 'decode') return fail()
    if (isMessage(data, id, 'progress', 'phase', 'done', 'total')) {
      const value = passes.accept(data.phase, data.done, data.total)
      if (!value) return fail()
      options.update(progress(value.phase, value.done, value.total))
      return
    }
    if (!passes.complete || !isMessage(data, id, 'prepared', 'length') || !validLength(data.length)) return fail()
    enter('handoff', 10000)
    if (!active()) return
    b = io.validate()
    wire(b)
    const { port1, port2 } = channel = io.channel()
    b.postMessage({ id, type: 'accept', length: data.length, port: port2 }, [port2])
    if (!active()) return
    a!.postMessage({ id, type: 'send', port: port1 }, [port1])
    channel = undefined
  }
  function fromValidator(data: unknown) {
    if (stage === 'handoff' && isMessage(data, id, 'received')) {
      // B must hold only independent bytes until A and its linear memory have been retired.
      retire(a)
      a = undefined
      enter('validate', 60000)
      if (active()) b!.postMessage({ id, type: 'parse' })
      return
    }
    if (stage !== 'validate' || !isMessage(data, id, 'ready', 'bundle') || !ready(data.bundle)) return fail()
    dispose()
    options.ready(data.bundle)
  }
  function start(blob: Blob) {
    if (!active() || a || b) return
    try {
      passes = new Passes(blob.size)
      options.update({ stage: 'loading', text: () => localized(rawMessages.loading) })
      if (!active()) return
      a = io.decode()
      wire(a)
      a.postMessage({ id, type: 'start', blob })
    } catch { fail() }
  }
  signal.addEventListener('abort', dispose, { once: true })
  return { start, dispose }
}
