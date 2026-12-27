import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../dist/model.js'
import { Replay } from '../dist/playback.js'
import { parseAbilitySpecs } from '../dist/calibration/ability-specs.js'
import { buildAbilityGeometry } from '../dist/tactical3d/abilities3d.js'

function replay(events = [], agent = 'Sage') {
  const players = [{ id: 1, label: 'P1', agent, team: 'Red' }, { id: 2, label: 'P2', agent: 'Omen', team: 'Blue' }]
  const tracks = players.map(({ id }) => ({ p: id, samples: Array.from({ length: 11 }, (_, i) =>
    [i * 1000, 500 * id, 200, 300, id === 1 ? 0 : 180, 0]).flat() }))
  return new Replay(validate({ format: 'vrfview', version: 1, map: { name: 'Fixture' }, players, tracks, events, states: [],
    rounds: [{ number: 1, start: 0, live: 100, end: 10000, attack: 'Red' }], provenance: { source: 'demo',
      redacted: true, layers: {}, build: null, vrfkitVersion: null, notes: [], counts: {}, diagnostics: {}, manifest: {} } }))
}

const build = (r, t, opts = {}) => buildAbilityGeometry(r, r.frame(t), { sightlines: false, ...opts })
const effect = { p: 1, t: 100, end: 2100, at: [500, 250, 150] }
function catalog(category, dimensions, actor = 'Utility') {
  const dir = '/Game/Characters/Demo/A/'
  return parseAbilitySpecs({ units: { distance: 'cm', time: 'ms' }, slotDirectories: { Demo: { Ability1: dir } }, tuning: [],
    abilities: [{ category, agentCode: 'Demo', slot: 'Ability1', exactClassPath: dir + actor + '.' + actor + '_C',
      radiusCm: null, innerRadiusCm: null, widthCm: null, lengthCm: null, thicknessCm: null, heightCm: null,
      activeDurationMs: null, windupMs: null, fadeMs: null, ...dimensions,
      sources: Object.fromEntries(Object.keys(dimensions).map(k => [k, 'fixture'])), additionalMeasurements: [] }] })
}
const vertical = mesh => Array.from(mesh.positions).filter((_, i) => i % 3 === 1)
const length = g => g.translucent.indices.length + g.opaque.indices.length + g.lines.indices.length

test('smoke respects observed radius, uses the exact half-open interval and gives a POV cue without changing geometry', () => {
  const specs = catalog('smoke', { radiusCm: 520, activeDurationMs: 8000 })
  const r = replay([{ ...effect, kind: 'smoke', radius: 300, referenceRadius: 430, fadeAt: 1900,
    motion: [1000, 500, 200, 100] }])
  const opts = { specs, classFor: () => 'Utility' }
  const outside = build(r, 1100, { ...opts, eye: [5, 4.01, -2] })
  const inside = build(r, 1100, { ...opts, eye: [5, 1, -2] })
  assert.equal(outside.insideSmoke, undefined)
  assert.ok(inside.insideSmoke)
  assert.equal(inside.anchors[0].radiusM, 3)
  assert.equal(inside.anchors[0].radiusSource, 'observed')
  assert.equal(inside.anchors[0].remainingMs, 1000)
  assert.deepEqual(inside.anchors[0].at, [5, 4, -2])
  assert.deepEqual(inside.translucent.positions, outside.translucent.positions)
  assert.ok(inside.translucent.colors[3] < outside.translucent.colors[3])
  assert.equal(outside.lines.widths.length, 48 + 24)
  assert.ok(build(r, 2080, opts).translucent.colors[3] < outside.translucent.colors[3])
  assert.equal(length(build(r, 2100, opts)), 0)
  assert.equal(length(build(r, 99, opts)), 0)
  assert.deepEqual(build(r, 900, opts).anchors[0].at, [5, 4.5, -2.5])
  const dome = build(replay([{ ...effect, kind: 'smoke', referenceRadius: 250 }]), 200,
    { ...opts, smokeShape: 'dome', eye: [5, 1, -2.5] })
  assert.equal(dome.insideSmoke, undefined)
  assert.equal(dome.anchors[0].radiusSource, 'extracted')
  assert.equal(dome.anchors[0].radiusM, 5.2)
  assert.equal(Math.min(...vertical(dome.translucent)), 1.5)
})

test('walls grow by timestamp, honor independent breaks and lift only by the extracted height', () => {
  const specs = catalog('wall', { heightCm: 270, thicknessCm: 160 })
  const opts = { specs, classFor: () => 'Utility', floorAt: x => x < 500 ? 100 : 150 }
  const r = replay([{ ...effect, kind: 'wall', segments: [
    { t: 200, end: 700, points: [[0, 200], [300, 200]] },
    { t: 300, end: 1100, points: [[300, 200], [600, 200]] },
  ] }])
  for (const [t, count] of [[199, 0], [200, 1], [350, 2], [700, 1], [1100, 0], [350, 2]]) {
    const g = build(r, t, opts)
    assert.equal(g.translucent.indices.length, count * 36)
    if (count === 2) {
      const y = vertical(g.translucent)
      assert.equal(Math.min(...y), 1)
      assert.ok(Math.abs(Math.max(...y) - 4.2) < 1e-5)
      assert.equal(g.anchors[0].spec.thicknessM, 1.6)
    }
  }
  for (const agent of ['Viper', 'Harbor', 'Sage', 'Phoenix', 'Neon', 'Iso', 'Deadlock']) {
    const path = { ...effect, kind: 'wall', times: [100, 200, 500], points: [[100, 100], [300, 100], [700, 100]] }
    if (agent === 'Neon') Object.assign(path, { wallPath: 'centerline', estimate: true })
    if (agent === 'Deadlock') Object.assign(path, { wallPath: 'planned', estimate: true, times: [100, 200],
      points: [[100, 100], [300, 100]] })
    const r = replay([path], agent)
    assert.equal(length(build(r, 180)), 0)
    const n = agent === 'Neon' ? 2 : 1
    assert.equal(build(r, 250).translucent.indices.length, 36 * n)
    assert.equal(build(r, 510).translucent.indices.length, 36 * n * (agent === 'Deadlock' ? 1 : 2))
  }
})

test('molly cylinders, tether endpoints, measured patches, recon scans and victim cues stay distinct', () => {
  const fire = build(replay([{ ...effect, kind: 'ground', radius: 250 }]), 200)
  assert.ok(fire.translucent.indices.length > 0)
  assert.equal(fire.anchors[0].kind, 'molly')
  assert.equal(length(build(replay([{ ...effect, kind: 'ground', emptyPatch: true }]), 200)), 0)
  const wire = build(replay([{ ...effect, kind: 'trap', points: [[10, 200], [450, 200]] }]), 200)
  assert.deepEqual(wire.anchors[0].at, [2.3, 1.5, -2])
  assert.ok(wire.translucent.indices.length > 0)
  const patch = build(replay([{ ...effect, kind: 'patch', points: [[0, 0], [20, 20], [20, 0]] }]), 200)
  assert.equal(patch.lines.indices.length, 6)
  assert.deepEqual(patch.anchors, [])
  const scan = build(replay([{ ...effect, kind: 'ability' }]), 500,
    { specs: catalog('projectile', { radiusCm: 1750 }, 'SonarPing'), classFor: () => 'SonarPing' })
  assert.equal(scan.anchors[0].kind, 'recon')
  assert.equal(scan.anchors[0].radiusM, 17.5)
  assert.ok(scan.lines.indices.length > 0)
  const blind = build(replay([{ ...effect, kind: 'blind', target: 2 }]), 200)
  assert.deepEqual(blind.anchors[0].at, [10, 3.65, -2])
})

test('projectile ribbons use past observations only, expire through gaps and exclude targeting cursors', () => {
  const event = { ...effect, kind: 'ability', slot: 5, motion: [200, 600, 250, 175, 300, 700, 250, 150, 1350, 800, 250, 200] }
  const r = replay([event])
  assert.equal(build(r, 199).lines.indices.length, 0)
  assert.equal(build(r, 210).lines.indices.length, 2)
  assert.equal(build(r, 320).lines.indices.length, 4)
  const horizontal = replay([{ ...event, motion: [200, 600, 250, 150, 300, 700, 250, 150] }])
  assert.equal(build(horizontal, 320, { eye: [8, 1.5, -2.5] }).translucent.indices.length,
    build(horizontal, 150).translucent.indices.length + 12)
  assert.equal(build(r, 1350).lines.indices.length, 0)
  assert.equal(length(build(replay([{ ...event, targeting: 'cursor' }]), 400)), 0)
})

test('placed recon sources scan, while casts and mobile scouts do not', () => {
  for (const agent of ['Sova', 'Fade']) {
    const placement = { ...effect, kind: 'ability', slot: 5, referenceRadius: 2750 }
    const shown = e => build(replay([e], agent), 500).anchors[0]
    assert.equal(shown(placement).kind, 'projectile')
    assert.equal(shown({ ...placement, summon: true, slot: 3 }).kind, 'projectile')
    const active = shown({ ...placement, summon: true })
    assert.equal(active.kind, 'recon')
    assert.equal(active.radiusM, 27.5)
    assert.equal(active.radiusSource, 'reference')
  }
})

test('Spike visuals change with custody, attempts, post-plant clock, checkpoints and closure', () => {
  const r = replay([
    { kind: 'carry', t: 200, p: 1, end: 400 },
    { kind: 'drop', t: 400, at: [800, 300, 200], end: 500 },
    { kind: 'planting', t: 500, end: 4500, p: 1 },
    { kind: 'plant', t: 4500, at: [500, 200, 200], seconds: 45, p: 1 },
    { kind: 'defusing', t: 4700, end: 6100, p: 2, section: 1 },
    { kind: 'progress', t: 5000, seconds: 5.25 },
    { kind: 'defuse', t: 6100, p: 2 },
  ])
  assert.deepEqual(build(r, 200).spike.at, [5, 2, -2])
  assert.equal(build(r, 200).lines.widths.length, 96)
  assert.equal(build(r, 200, { pov: 1 }).lines.widths.length, 0)
  const unknown = { ...r.frame(200), spike: { status: 'carried', at: [500, 200, 200] } }
  assert.equal(buildAbilityGeometry(r, unknown, { sightlines: false }).lines.widths.length, 96)
  assert.equal(build(r, 400).spike.status, 'dropped')
  assert.equal(build(r, 2500).lines.widths.at(-1), Math.fround(3.3))
  const tap = replay([{ kind: 'planting', t: 400, end: 600, p: 1, outcome: 'cancelled' }])
  const strokes = g => g.lines.widths.filter(v => v === Math.fround(3.3)).length
  assert.equal(strokes(build(tap, 599)), 24)
  assert.equal(strokes(build(r, 4499)), 48)
  const full = build(r, 4600), noBlast = build(r, 4600, { blastRadiusM: 0 })
  assert.equal(full.spike.status, 'planted')
  assert.ok(full.translucent.indices.length > noBlast.translucent.indices.length)
  assert.equal(build(r, 5100).spike.status, 'defusing')
  assert.equal(build(r, 5100).lines.widths.filter(v => v > 3.5).length, 36)
  assert.equal(build(r, 6100).translucent.indices.length, 0)
  assert.equal(build(r, 6100).spike.status, 'defused')
  assert.equal(build(replay([{ kind: 'carry', t: 0, p: 1, viaProxy: 'Wingman' }]), 100).spike, undefined)
})

test('sightlines start at capsule-relative eyes and firing rays preserve the recorded origin and direction', () => {
  const r = replay([{ kind: 'shot', p: 1, t: 200, at: [600, 400, 250], vector: [0, 1, 0] },
    { kind: 'kill', p: 1, target: 2, at: [1000, 200, 300], t: 1000 }])
  const eye = build(r, 150, { sightlines: true }).lines.positions
  assert.ok(Math.abs(eye[1] - 3.65) < 1e-5)
  assert.deepEqual([...build(r, 220).lines.positions.slice(0, 6)], [6, 2.5, -4, 6, 2.5, -20])
  assert.equal(length(build(r, 360)), 0)
  const kill = build(r, 1100)
  assert.equal(kill.lines.widths.length, 12)
  assert.ok(build(r, 2100).lines.colors[3] < kill.lines.colors[3])
  assert.equal(length(build(r, 2900)), 0)
  assert.deepEqual(build(r, 1100).lines, kill.lines)
})
