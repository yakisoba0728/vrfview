import assert from 'node:assert/strict'
import test from 'node:test'
import { Art } from '../dist/assets.js'
import { Board, defaultLayers } from '../dist/board.js'
import classes from '../dist/classes.js'
import { Descriptions } from '../dist/descriptions.js'
import { effect } from '../dist/effects.js'
import { setLanguage } from '../dist/i18n.js'
import { Labels } from '../dist/labels.js'
import { validate } from '../dist/model.js'
import { Replay } from '../dist/playback.js'
import { resolveSpecRadius } from '../dist/spec-radius.js'

const matrix = [1, 0, 0, 1, 0, 0]
const bundle = (events = [], agent = 'Wraith', build = '++Ares-Core+release-13.11') => ({
  format: 'vrfview', version: 1, map: { name: 'Test' },
  players: [{ id: 1, label: 'Player 1', team: 'Red', agent }],
  rounds: [{ number: 1, start: 0, live: 100, end: 5000, attack: 'Red' }],
  tracks: [{ p: 1, samples: [0, 90, 50, 0, 0, 0] }], events, states: [],
  provenance: { source: 'fixture', build, vrfkitVersion: null, redacted: true, manifest: {},
    layers: {}, counts: {}, diagnostics: {}, notes: [] },
})
function scene(replay, scale = 0.1) {
  const paint = [], stack = []
  const ctx = new Proxy({
    globalAlpha: 1, dash: [],
    save() { stack.push([this.globalAlpha, this.dash]) },
    restore() { [this.globalAlpha, this.dash] = stack.pop() },
    setLineDash(dash) { this.dash = dash },
    createRadialGradient() { return { addColorStop() {} } },
  }, { get: (ctx, key) => ctx[key] ?? ((...args) => paint.push({
    key, args, alpha: ctx.globalAlpha, dash: ctx.dash, color: ctx.strokeStyle,
  })) })
  const art = new Art(), info = new Descriptions({ replay, art })
  return { replay, art, info, ctx, paint, layers: defaultLayers(), hotspots: [], labels: new Labels(800, 600),
    camera: { width: 800, height: 600, scale }, pick: () => [] }
}

const smoke = { t: 100, end: 2100, kind: 'smoke', slot: 5, at: [300, 200, 10], specKey: 'dark' }
const radii = { dark: 410, ruse: 400, sky: 415, waveform: 472, nebula: 475, burst: 335, cloud: 450, cove: 460,
  swarm: 450, orbital: 900, alarm: 550, choke: 658, trademark: 1000 }

test('v1 accepts bounded opaque ASCII keys and rejects malformed keys without requiring a catalog hit', () => {
  for (const specKey of [undefined, 'dark', 'future_3.2-ABC', 'x'.repeat(48)]) {
    assert.equal(validate(bundle([{ ...smoke, specKey }])).events[0].specKey, specKey)
  }
  for (const specKey of [null, false, 1, [], {}, '', ' ', 'dark\n', '다크', '/Game/Characters', 'x'.repeat(49)]) {
    assert.throws(() => validate(bundle([{ ...smoke, specKey }])), /spec key/)
  }
})

test('all reviewed 13.11 radial roots scale and draw with dashed borders, all other keys stay non-radial', () => {
  assert.equal(classes.reference.revision, 'r8.1')
  let drawn = 0
  for (const [specKey, [agent, , , slotName, kind]] of Object.entries(classes.reference.classKeys)) {
    const slot = classes.abilitySlots.find(([, , name]) => name === slotName)[0]
    const e = { ...smoke, specKey, kind, slot, p: 1 }
    const data = bundle([e], agent)
    const radius = radii[specKey]
    if (!radius) {
      assert.equal(resolveSpecRadius(e, data), undefined, specKey)
      continue
    }
    drawn++
    const replay = new Replay(validate(data)), frame = replay.frame(500)
    assert.deepEqual(resolveSpecRadius(e, data), { radius, source: 'reference' })
    for (const scale of [0.05, 0.2]) {
      const b = scene(replay, scale)
      b.layers.ability = false
      effect(b, e, frame, matrix)
      assert.equal(b.paint.find(x => x.key === 'arc').args[2], radius * scale, specKey)
      assert.deepEqual(b.paint.find(x => x.key === 'stroke').dash, [5, 3])
      assert.ok(b.paint.some(x => x.key === 'fill'))
      assert.equal(b.hotspots[0].event, e)
    }
  }
  assert.equal(drawn, 13)
})

test('reference intervals use the release allowlist and exclude missing builds, other tracks and detail-only rows', () => {
  const sky = { ...smoke, specKey: 'sky' }
  for (const build of [...classes.reference.builds, '++Ares-Core+release-11.06']) {
    const data = bundle([], null, build)
    assert.equal(resolveSpecRadius(sky, data).radius, 415)
    assert.equal(resolveSpecRadius({ ...smoke, specKey: 'nebula' }, data).radius, 475)
    assert.equal(resolveSpecRadius({ ...smoke, specKey: 'cove' }, data)?.radius, build === '13.11' ? 460 : undefined)
  }
  for (const build of [null, '11.05', '13.03', '13.07', '13.1', '13.12', '13.11.0', '13.11\n',
    '++Ares-Core+release-china-13.11', '++Ares-Core+release-13.11extra', ' 13.11']) {
    assert.equal(resolveSpecRadius(sky, bundle([], null, build)), undefined)
  }
  for (const metadata of [{ region: 'china' }, { ruleset: 'console' }, { manifest: { region: 'unknown' } }]) {
    const data = bundle()
    Object.assign(data.provenance, metadata)
    assert.equal(resolveSpecRadius(sky, data), undefined)
  }
  for (const [specKey, slot] of [['mosh', 3], ['slow', 4], ['wire4', 3], ['wireE', 3]]) {
    const kind = specKey.startsWith('wire') ? 'trap' : 'ground'
    assert.equal(resolveSpecRadius({ ...smoke, kind, slot, specKey }, bundle()), undefined)
  }
})

test('the key, root, slot, and every known caster must agree, even if an untrusted bundle supplies its own catalog', () => {
  const data = bundle()
  data.reference = data.provenance.reference = { rows: [{ classKey: 'dark', render: 'radius', radiusCm: 999 }] }
  assert.equal(resolveSpecRadius(smoke, data).radius, 410)
  assert.equal(resolveSpecRadius({ ...smoke, p: 1 }, data, 'Wraith').radius, 410)
  assert.equal(resolveSpecRadius({ ...smoke, p: 1 }, bundle([], null)), undefined)
  assert.equal(resolveSpecRadius({ ...smoke, p: 1 }, bundle([], 'Sarge'), 'Wraith'), undefined)
  assert.equal(resolveSpecRadius(smoke, data, 'Sarge'), undefined)
  for (const changes of [{ slot: undefined }, { slot: 4 }, { effectAgent: 'Sarge' }, { kind: 'ground' },
    { points: [[2, 4]] }, ...[undefined, 'Dark', 'future', '__proto__', 'constructor'].map(specKey => ({ specKey }))]) {
    assert.equal(resolveSpecRadius({ ...smoke, ...changes }, data), undefined)
  }
})

test('wire measurements and empty patches win, followed by keyed references, old estimates and hollow locators', () => {
  const base = { ...smoke, referenceRadius: 390 }
  assert.deepEqual(resolveSpecRadius({ ...base, radius: 412 }, bundle()), { radius: 412, source: 'measured' })
  assert.deepEqual(resolveSpecRadius(base, bundle()), { radius: 410, source: 'reference' })
  assert.deepEqual(resolveSpecRadius({ ...base, specKey: 'unknown' }, bundle()), { radius: 390, source: 'legacy' })
  const empty = { ...smoke, kind: 'ground', slot: 3, specKey: 'swarm', emptyPatch: true }
  assert.equal(resolveSpecRadius(empty, bundle()), undefined)
  const replay = new Replay(validate(bundle([empty])))
  const board = scene(replay)
  board.layers.ability = false
  effect(board, empty, replay.frame(500), matrix)
  assert.deepEqual(board.paint, [])
  assert.deepEqual(board.hotspots, [])
  effect(board, { ...smoke, specKey: 'unknown' }, replay.frame(500), matrix)
  assert.equal(board.paint.find(x => x.key === 'arc').args[2], 14)
  assert.ok(!board.paint.some(x => x.key === 'fill'))
})

test('outline and localized hover details use the same dimension source', () => {
  for (const [change, en, ko, dash] of [
    [{ radius: 420 }, 'Measured radius 4.2 m', '실측 반경 4.2m', []],
    [{}, 'Patch reference radius 4.1 m', '패치 참고 반경 4.1m', [5, 3]],
    [{ specKey: undefined, referenceRadius: 381 }, 'Approx. radius 3.81 m', '추정 반경 3.81m', [5, 3]],
  ]) {
    const e = { ...smoke, ...change }
    const b = scene(new Replay(validate(bundle([e]))))
    effect(b, e, b.replay.frame(500), matrix)
    assert.deepEqual(b.paint.find(x => x.key === 'stroke').dash, dash)
    for (const [lang, text] of [['ko', ko], ['en', en]]) {
      setLanguage(lang)
      assert.ok(Board.prototype.tooltip.call(b, [300, 200]).includes(text))
    }
  }
})
