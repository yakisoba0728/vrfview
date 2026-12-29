import policy from '../dist/wasm-drop/policy.js'

export function anonymous() {
  const counts = Object.fromEntries(policy.keys.counts.map(k => [k, 0]))
  Object.assign(counts, { players: 1, rounds: 1, movement: 3 })
  const layers = Object.fromEntries(policy.keys.layers.map(k => [k, counts[k] ? 'present' : 'unavailable']))
  layers.movement = 'partial'
  layers.kill = 'empty'
  return {
    format: 'vrfview', version: 1, map: { name: 'Unknown map' },
    players: [{ id: 1, label: 'Player 1', team: null, agent: null }],
    rounds: [{ number: 1, start: 0, end: 5000 }],
    tracks: [{ p: 1, samples: [100, 0, 0, 0, 0, 0, 300, 8, 0, 0, 0, 0, 500, 15, 0, 0, 0, 0],
      gaps: [200, 850], cuts: [500] }],
    states: [], events: [],
    provenance: {
      source: 'vrfkit', projection: 'native', redacted: true, build: policy.builds[0],
      sampleHz: 12, vrfkitVersion: policy.vrfkitVersion, notes: [...policy.notes], counts, layers,
      tables: { movement: 4, actors: 0, fields: 0, events: 0 },
      diagnostics: { resetGaps: 2, resetCorrections: 1, previousLifeSamples: 2 },
      manifest: { packets: 1, frames: 4, replay_data_chunks: 1, decode_errors: 0 },
    },
  }
}
