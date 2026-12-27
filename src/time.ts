import { clamp } from './geometry.js'
import type { Round } from './model.js'

export type Moment = { t: number }
export const timeText = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

export function preciseTime(ms: number) {
  return timeText(ms) + '.' + String(Math.max(0, Math.floor(ms)) % 1000).padStart(3, '0')
}

export function upperBound<T extends Moment>(items: T[], t: number) {
  let low = 0, high = items.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (items[mid].t <= t) low = mid + 1
    else high = mid
  }
  return low
}
export const lastAt = <T extends Moment>(rows: T[], t: number): T | undefined => rows[upperBound(rows, t) - 1]

export function roundIndex(rounds: Round[], t: number) {
  let lo = 0, hi = rounds.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1
    if (rounds[mid].start <= t) lo = mid
    else hi = mid
  }
  return lo
}

export const liveStart = (r: Round) => r.live !== undefined && r.live < r.end ? r.live : undefined
export const roundEntry = (r: Round, skipBuy = true) => skipBuy ? liveStart(r) ?? r.start : r.start

/** Skip unrecorded gaps without charging them to continuous playback. */
export function advanceTime(rounds: Round[], t: number, delta: number, loop: boolean, skipBuy = false) {
  let i = roundIndex(rounds, t)
  const r = rounds[i]
  if (loop) {
    const start = t + delta >= r.end ? roundEntry(r, skipBuy) : r.start
    const length = r.end - start
    const offset = (t - start + delta) % length
    return start + (offset < 0 ? offset + length : offset)
  }
  let target = t + delta
  if (delta >= 0) {
    while (i + 1 < rounds.length && target >= rounds[i].end) {
      target += roundEntry(rounds[i + 1], skipBuy) - rounds[i].end
      i++
    }
  } else {
    while (i > 0 && target < rounds[i].start) {
      target -= rounds[i].start - rounds[i - 1].end
      i--
    }
  }
  return clamp(target, rounds[0].start, rounds.at(-1)!.end)
}

export function lastSeekTime(rounds: Round[], i: number) {
  return rounds[i].end - Number(i < rounds.length - 1)
}

export function inRound(rounds: Round[], i: number, t: number) {
  return t >= rounds[i].start && (t < rounds[i].end || i === rounds.length - 1 && t === rounds[i].end)
}
