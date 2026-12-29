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

test('v1 still reads omitted values and distinguishes explicit Spike clears from measured zero', async () => {
  const initial = [{ kind: 'plant', t: 800, seconds: 45 }, { kind: 'progress', t: 810, section: 1, seconds: 4 }]
  for (const [change, expected] of [
    [{ kind: 'fuse' }, [45, 1, 4]], [{ kind: 'fuse', seconds: 0 }, [0, 1, 4]],
    [{ kind: 'fuse', seconds: null }, [undefined, 1, 4]],
    [{ kind: 'progress', seconds: null }, [45, 1, undefined]],
    [{ kind: 'progress', section: 0 }, [45, undefined, undefined]],
    [{ kind: 'progress', section: null }, [45, undefined, 4]],
  ]) {
    const data = JSON.parse(example)
    data.events = [...initial, { t: 900, ...change }]
    const replay = new Replay(await parseBundle(new Blob([JSON.stringify(data)])))
    assert.deepEqual(replay.data.events, data.events)
    for (const t of [900, 899, 900]) {
      const { seconds, section, progress } = replay.frame(t).spike
      assert.deepEqual([seconds, section, progress], t === 899 ? [45, 1, 4] : expected)
    }
  }
})

test('empty patches cannot also have a measured, estimated or polygonal area', async () => {
  const data = JSON.parse(example)
  const read = () => parseBundle(new Blob([JSON.stringify(data)]))
  const empty = { kind: 'ground', t: 100, end: 150, emptyPatch: true }
  data.events = [empty]
  assert.deepEqual((await read()).events, [empty])
  for (const change of [{ kind: 'trap' }, { radius: 7 }, { referenceRadius: 7 }, { points: [[0, 1]] }]) {
    data.events = [{ ...empty, ...change }]
    await assert.rejects(read, /Invalid vrfview/)
  }
})

test('contact metadata stays on hits and must agree with legacy flags', async () => {
  const data = JSON.parse(example)
  const read = () => parseBundle(new Blob([JSON.stringify(data)]))
  const hit = { kind: 'damage', t: 10, hitRegion: 'head', zoomed: true, head: true }
  data.events = [hit]
  assert.deepEqual((await read()).events, [hit])
  for (const change of [{ kind: 'shot' }, { hitRegion: 'neck' }, { head: false }, { zoomed: 1 }]) {
    data.events = [{ ...hit, ...change }]
    await assert.rejects(read, /Invalid vrfview/)
  }
})

test('shot directions are bounded and require a primary direction', async () => {
  const data = JSON.parse(example)
  const read = () => parseBundle(new Blob([JSON.stringify(data)]))
  const shot = { kind: 'shot', t: 50, projectileCount: 15, vector: [1, 0, 0], extraVectors: Array(14).fill([0, 1, 0]) }
  data.events = [shot]
  assert.deepEqual((await read()).events, [shot])
  for (const change of [{ kind: 'damage' }, { vector: undefined }, { extraVectors: [[1]] },
    { projectileCount: -1 }, { projectileCount: 1.5 }, { extraVectors: Array(15).fill([0, 0, 1]) }]) {
    data.events = [{ ...shot, ...change }]
    const error = change.kind || change.projectileCount != null ? /projectile count/ : /additional shot directions/
    await assert.rejects(read, error)
  }
})

test('all three documented calibrations yield equivalent normalized UVs', () => {
  assert.equal(calibrations.length, 3)
  for (const input of calibrations) {
    const m = calibration(JSON.parse(input))
    assert.deepEqual(apply(m, 2000, 3000), [0.8, 0.3])
  }
})

test('inventory snapshots distinguish an observed empty slot from absent evidence', async () => {
  const data = JSON.parse(example)
  const segment = data.rounds[0]
  const valid = { p: 1, primary: null, sidearm: 'Classic', armorType: null }
  const read = () => parseBundle(new Blob([JSON.stringify(data)]))
  segment.loadouts = [valid]
  assert.deepEqual((await read()).rounds[0].loadouts, [valid])
  for (const loadouts of [[{ ...valid, p: 7 }], [valid, valid], [{ ...valid, armorType: 'unknown' }],
    [{ ...valid, primary: undefined }], [{ ...valid, sidearm: '' }], [null], 'missing']) {
    segment.loadouts = loadouts
    await assert.rejects(read, /loadout/)
  }
  segment.loadouts = [valid]
  delete segment.live
  await assert.rejects(read, /loadout/)
})

test('the documented review adds independent evidence to the unchanged minimal v1 match', async () => {
  const guide = readFileSync(new URL('../docs/REVIEW.md', import.meta.url), 'utf8')
  const extension = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)[1])
  const original = await parseBundle(new Blob([example]))
  const bundle = await parseBundle(new Blob([JSON.stringify({ ...JSON.parse(example), ...extension })]))
  assert.equal(bundle.reviewWarnings, undefined)
  assert.deepEqual(bundle.review, extension.review)
  const { review, ...core } = bundle
  assert.equal(review.wallPaths[0].pieces[0][1][0], 700)
  assert.deepEqual(core, original)
  for (const t of [0, 700, 999, 2000, 500]) {
    assert.deepEqual(new Replay(bundle).frame(t), new Replay(original).frame(t))
  }
})
