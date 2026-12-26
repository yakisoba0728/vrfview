import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply, calibration } from '../dist/geometry.js'
import { parseBundle } from '../dist/importers.js'
import { Replay } from '../dist/playback.js'

const schema = readFileSync(new URL('../docs/BUNDLE_SCHEMA.md', import.meta.url), 'utf8')
const [example, ...calibrations] = [...schema.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => m[1])

test('the documented minimal match plays from the documented wire format', async () => {
  const replay = new Replay(await parseBundle(new Blob([example])))
  assert.equal(replay.frame(150).phase, 'BUY')
  const f = replay.frame(500)
  assert.equal(f.phase, 'LIVE')
  assert.equal(f.players[0].pose.yaw, 0)
  assert.equal(f.players[0].pose.x, 100)
  assert.equal(f.players[0].hp, 85)
  assert.equal(f.players[0].credits, 1200)
})

test('all three documented calibrations yield equivalent normalized UVs', () => {
  assert.equal(calibrations.length, 3)
  for (const input of calibrations) {
    const m = calibration(JSON.parse(input))
    assert.deepEqual(apply(m, 2000, 3000), [0.8, 0.3])
  }
})
