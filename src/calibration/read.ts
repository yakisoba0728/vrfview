/** A caller must explicitly supply a transport. Opening a file never starts a network request. */
import { finite, record } from '../model.js'
import { bundleUrl } from '../reader.js'

export const calibrationByteLimit = 2 * 1024 * 1024
export type CalibrationSource = Blob | string | { url: string, request: typeof fetch, signal?: AbortSignal }

export function check(valid: unknown, field: string): asserts valid {
  if (!valid) throw new Error('Invalid calibration · ' + field)
}

export function object(value: unknown, field: string) {
  check(record(value), field)
  return value
}

export function list(value: unknown, max: number, field: string, min = 0): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max, field)
  return value
}

export function name(value: unknown, field: string, max = 128) {
  check(typeof value === 'string' && value.length <= max && value.trim() && !/[\u0000-\u001f\u007f]/.test(value), field)
  return value
}

export function numberIn(value: unknown, field: string, min = -1e6, max = 1e6) {
  check(finite(value) && value >= min && value <= max, field)
  return value
}

/** Guard unconsumed metadata too. Object inputs have the same depth, string and node limits as JSON. */
export function documentRoot(input: unknown) {
  if (typeof input === 'string') {
    check(input.length <= calibrationByteLimit && new TextEncoder().encode(input).length <= calibrationByteLimit, 'size')
    try { input = JSON.parse(input) } catch { throw new Error('Invalid calibration · JSON') }
  }
  let budget = calibrationByteLimit, nodes = 0
  function visit(value: unknown, depth: number) {
    check(++nodes <= 120_000 && depth <= 16, 'complexity')
    budget -= 1
    if (typeof value === 'string') {
      check(value.length <= 2048, 'text')
      budget -= value.length
    } else if (Array.isArray(value)) {
      check(value.length <= 16_384, 'list')
      for (const item of value) visit(item, depth + 1)
    } else if (record(value)) {
      const prototype = Object.getPrototypeOf(value)
      check(prototype === Object.prototype || prototype === null, 'object')
      let count = 0
      for (const key in value) {
        check(Object.hasOwn(value, key) && ++count <= 256 && key.length <= 256 &&
          key !== '__proto__' && key !== 'constructor' && key !== 'prototype', 'key')
        budget -= key.length
        visit(value[key], depth + 1)
      }
    } else check(value === null || typeof value === 'boolean' || finite(value), 'value')
    check(budget >= 0, 'size')
  }
  visit(input, 0)
  const root = object(input, 'root')
  if (root.build != null) name(root.build, 'build')
  if (root.packageSetSha256 !== undefined) {
    check(/^[a-f0-9]{64}$/i.test(name(root.packageSetSha256, 'package digest')), 'package digest')
  }
  return root
}

/** Limit decoded bytes even when the server omits Content-Length or compresses its response. */
async function download({ url, request, signal }: Extract<CalibrationSource, { url: string }>) {
  const address = bundleUrl(url, globalThis.location.href)
  check(!address.search && !address.hash, 'URL')
  const response = await request(address, { mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', signal })
  if (!response.ok || response.redirected || Number(response.headers.get('Content-Length')) > calibrationByteLimit) {
    await response.body?.cancel()
    if (response.status === 404 || response.status === 410) return
    throw new Error('Calibration unavailable or too large')
  }
  check(response.body, 'empty response')
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  let text = '', bytes = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      check(bytes <= calibrationByteLimit, 'size')
      text += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
}

export async function readCalibration<T>(source: CalibrationSource | undefined, parse: (input: unknown) => T) {
  if (source === undefined) return
  if (typeof source === 'string') return parse(source)
  if (source instanceof Blob) {
    check(source.size <= calibrationByteLimit, 'size')
    return parse(new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer()))
  }
  const text = await download(source)
  return text === undefined ? undefined : parse(text)
}
