import assert from 'node:assert/strict'
import { Replay } from '../dist/playback.js'

export const player = (match, t, id = 1) => match.frame(t).players.find(p => p.id === id)

export function assertSeeks(match, rows, scenario = '') {
  const ordered = rows.toSorted(([a], [b]) => a - b)
  for (const [direction, cases] of [['mixed', rows], ['fresh', rows], ['forward', ordered], ['backward', ordered.toReversed()]]) {
    for (const [t, id, expected] of cases) {
      const current = player(direction === 'fresh' ? new Replay(match.data) : match, t, id)
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(current[key], value, [scenario, direction, t + 'ms', 'P' + id, key].join(' ').trim())
      }
    }
  }
}
