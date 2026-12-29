import { MiB } from '../file-format.js'
import type { Code, Failure, Phase } from './types.js'

export const validId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
export const validLength = (v: unknown): v is number => validId(v) && v <= 32 * MiB
export const rustCode = (v: unknown): v is Code => validId(v) && v <= 15
export const failureCode = (v: unknown): v is Failure => rustCode(v) ||
  ['unsupported', 'gzip', 'module', 'trap', 'invalid', 'worker'].some(code => v === code)
export const exactBuffer = (v: unknown, length: number): v is ArrayBuffer => v instanceof ArrayBuffer &&
  v.byteLength === length && !(v as ArrayBuffer & { resizable?: boolean }).resizable

/** Never accept an untagged result, additional text, inherited field or payload from a different job. */
export function isMessage<K extends string>(v: unknown, id: number, type: string, ...fields: K[]):
  v is Record<K, unknown> & { id: number, type: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== fields.length + 2) return false
  const row = v as Record<string, unknown>
  return Object.hasOwn(v, 'id') && validId(id) && row.id === id && Object.hasOwn(v, 'type') &&
    row.type === type && fields.every(key => Object.hasOwn(v, key))
}

export type Counter = { phase: Phase, done: number, total: number }

/** Both the synchronous callback and the throttled page protocol require completed passes. */
export class Passes {
  private phase = 0
  private offset = 0
  constructor(private size: number) {}

  get complete() { return this.phase === 3 }

  accept(phase: unknown, done: unknown, total: unknown): Counter | undefined {
    if (this.complete || phase !== 1 && phase !== 2 && phase !== 3 || total !== (phase === 3 ? 0 : this.size) ||
      typeof done !== 'number' || !Number.isSafeInteger(done) || done < 0 || done > total) return
    if (phase === this.phase) {
      if (done < this.offset) return
    } else if (phase !== this.phase + 1 || done !== 0 || this.phase && this.offset !== this.size) return
    this.phase = phase
    this.offset = done
    return { phase, done, total }
  }
}
