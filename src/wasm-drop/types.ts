import type { Bundle } from '../model.js'

export type Origin = 'direct-vrf'
export type Phase = 1 | 2 | 3
export type Stage = 'confirm' | 'loading' | 'decode' | 'handoff' | 'validate'
export type Code = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15
export type Failure = Code | 'unsupported' | 'gzip' | 'module' | 'trap' | 'invalid' | 'worker'
export type Status = { stage: Stage | 'error', text: () => string, percent?: number, phase?: Phase, cli?: boolean,
  failedAt?: Stage, lastStep?: () => string }
export type JobOptions = {
  id: number
  signal: AbortSignal
  update: (state: Status) => void
  timeout: () => void
  fail: (state: Status) => void
  ready: (value: Bundle) => void
}
export type Decoder = {
  memory: WebAssembly.Memory
  convert: (size: number, read: (offset: number, length: number) => Uint8Array,
    progress: (phase: Phase, done: number, total: number) => void, redact: true) => Uint8Array
}
export type Reader = { readAsArrayBuffer(blob: Blob): ArrayBuffer }
export type Host = Pick<Worker, 'onmessage' | 'onmessageerror' | 'postMessage'> & {
  FileReaderSync?: new () => Reader
}
