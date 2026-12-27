import assert from 'node:assert/strict'

export const expectsHead = e => e.hitRegion === 'head' || e.hitRegion === undefined && e.head === true

export function requiredDemo({ events, states }) {
  const find = (rows, expected) => {
    const row = rows.find(r => Object.keys(expected).every(k => r[k] === expected[k]))
    assert.ok(row, 'Missing demo evidence ' + JSON.stringify(expected))
    return row
  }
  const reload = find(states, { p: 7, t: 26500, reloading: true })
  const half = find(events, { kind: 'progress', t: 584000, section: 1, seconds: 3.5 })
  const proxy = find(events, { kind: 'carry', t: 44100, p: 2, viaProxy: 'Wingman' })
  const target = find(events, { kind: 'ability', t: 1038850, p: 3, targeting: 'multi' })
  assert.equal(target.points?.length, 2)
  const attempt = find(events, { kind: 'defusing', t: 580500, end: 587500 })
  const hits = [
    [34200, 4, 'head'], [53300, 6, undefined, true], [59300, 10, 'normal'],
    [68600, 5, 'legs'], [77700, 7], [160300, 7, undefined, false, true],
  ].map(([t, target, hitRegion, head, zoomed]) => find(events, { kind: 'kill', t, target, hitRegion, head, zoomed }))
  return { reload, half, proxy, target, attempt, hits }
}

export const sparseBundle = {
  format: 'vrfview', version: 1, map: { name: 'Training grid' },
  players: [
    { id: 1, label: 'One', agent: 'Jett', team: 'Red' },
    { id: 2, label: 'Two', agent: null, team: 'Blue' },
    { id: 3, label: 'Three', agent: 'Sage', team: 'Blue' },
  ],
  rounds: [{ number: 1, start: 0, live: 1000, end: 4000, attack: 'Red' }, { number: 2, start: 5000, end: 8000 }],
  tracks: [{ p: 1, samples: [1000, 25, 10, 0, 0, 0, 2000, 50, 15, 0, 0, 0] },
    { p: 2, samples: [5000, 80, 20, 0, 90, 0, 7900, 110, 20, 0, 90, 0] }],
  events: [{ kind: 'kill', t: 3000, p: 1, target: 2 }], states: [],
  provenance: { source: 'fixture', build: null, vrfkitVersion: null, redacted: true, notes: [], manifest: {},
    diagnostics: {}, layers: { players: 'present', movement: 'partial', kill: 'present' }, counts: { players: 3, movement: 4, kill: 1 } },
}

// Each list identifies the players with board artwork at the specified seek time.
export const sparseFrames = new Map([
  [0, []], [999, []], [1000, [1]], [1999, [1]], [3000, [1]], [3999, [1]],
  [5000, []], [6500, []], [8000, []],
])
