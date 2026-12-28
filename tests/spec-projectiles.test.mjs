import assert from 'node:assert/strict'
import test from 'node:test'
import { Art } from '../dist/assets.js'
import { Board, defaultLayers } from '../dist/board.js'
import classes from '../dist/classes.js'
import { Descriptions } from '../dist/descriptions.js'
import { drawEffects, effect } from '../dist/effects.js'
import { setLanguage } from '../dist/i18n.js'
import { Labels } from '../dist/labels.js'
import { validate } from '../dist/model.js'
import { positionAt, Replay } from '../dist/playback.js'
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
  for (const metadata of [{ region: 'china' }, { ruleset: 'console' }, { manifest: { region: 'unknown' } },
    { track: 'cn' }, { manifest: { rules: 'unknown' } }]) {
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

const flight = {
  kind: 'ability', projectile: true, slot: 4, p: 1, t: 100, end: 700, at: [100, 100, 50],
  motion: [300, 300, 100, 80, 500, 300, 300, 60, 700, 200, 200, 10],
}
const simulate = (events = [flight], agent = 'Hunter') => new Replay(validate(bundle(events, agent)))
function draw(replay, t, layers = {}, reduceMotion = false, transform = matrix) {
  const b = scene(replay)
  Object.assign(b.layers, layers)
  b.reduceMotion = reduceMotion
  const frame = replay.frame(t)
  drawEffects(b, frame, transform)
  return b
}
const calls = (b, key) => b.paint.filter(x => x.key === key)
const lines = b => calls(b, 'lineTo').map(x => x.args)
const head = b => b.hotspots.at(-1)?.q
const hint = (b, point) => Board.prototype.tooltip.call(b, point)

test('v1 validates timed flights without narrowing the existing actor motion contract', () => {
  assert.equal(validate(bundle([flight])).events[0].projectile, true)
  assert.doesNotThrow(() => simulate([{ ...flight, p: undefined, slot: undefined, effectAgent: 'Hunter' }]))
  for (const changes of [
    { kind: 'ground' }, { projectile: 'true' }, { projectile: false }, { projectile: 1 }, { projectile: null },
    { targeting: 'cursor', slot: 5 }, { summon: true }, { slot: 2 }, { at: undefined }, { end: undefined },
    { end: 100 }, { end: 699 }, { motion: undefined }, { motion: [] }, { motion: [200, 0, 0] },
    { motion: [90, 0, 0, 0] }, { motion: [130, 0, 0, 0, 130, 1, 2, 3] }, { motion: [140, 1, 2, Infinity] },
  ]) assert.throws(() => simulate([{ ...flight, ...changes }]), /projectile|actor/)
  for (const kind of ['smoke', 'ground', 'trap', 'drop', 'ability']) {
    const legacy = { ...flight, projectile: undefined, kind, end: 600 }
    assert.doesNotThrow(() => validate(bundle([legacy])))
  }
})

test('a flight is drawn at the interpolated head, with no future vertices, marks, or cast badge', () => {
  const replay = simulate()
  assert.deepEqual(draw(replay, 99).paint, [])
  const launch = draw(replay, 100)
  assert.deepEqual(lines(launch), [])
  assert.deepEqual(head(launch), [100, 100])
  assert.deepEqual(lines(draw(replay, 130)), [])
  assert.deepEqual(lines(draw(replay, 200)), [[200, 100]])
  assert.deepEqual(lines(draw(replay, 300)), [[300, 100]])
  const b = draw(replay, 400)
  assert.deepEqual(lines(b), [[300, 100], [300, 200]])
  assert.deepEqual(head(b), [300, 200])
  assert.deepEqual(calls(b, 'arc').map(x => x.args.slice(0, 3)), [[100, 100, 2.6], [300, 200, 10]])
  assert.deepEqual(calls(b, 'stroke').find(x => x.dash.length).dash, [7, 5])
  assert.equal(calls(b, 'stroke').find(x => x.dash.length).color, '#ff786e')
  assert.ok(b.hotspots.every(({ event, q }) => event === flight && q[0] <= 300 && q[1] <= 200))
  assert.equal(hint(b, [300, 260]), '')
  assert.deepEqual(positionAt(flight, 400), [300, 100, 80])
  const alternate = { ...flight, motion: [...flight.motion.slice(0, -4), 700, 700, 550, 900] }
  assert.deepEqual(draw(simulate([alternate]), 400).paint, b.paint)
})

test('trajectory and head tooltips include agent, ability and source in both languages', () => {
  try {
    for (const [lang, text, skill, agent, estimate] of [
      ['ko', '투사체 궤적', '충격 화살 (Q)', '소바', '예상 비행 경로'],
      ['en', 'Projectile flight', 'Shock Bolt (Q)', 'Sova', 'Predicted flight path'],
    ]) {
      setLanguage(lang)
      const b = draw(simulate(), 400)
      for (const point of [[100, 100], [210, 100], [300, 145], [300, 200]]) {
        const detail = hint(b, point)
        for (const word of [agent, skill, text]) assert.ok(detail.includes(word), detail)
        assert.ok(!detail.includes(estimate))
      }
      const predicted = draw(simulate([{ ...flight, estimate: true, p: undefined, effectAgent: 'Phoenix', slot: 5 }]), 400)
      assert.ok(hint(predicted, [150, 100]).includes(estimate))
      assert.deepEqual(calls(predicted, 'stroke').find(x => x.dash.length).dash, [2, 5])
    }
  } finally { setLanguage('en') }
})

test('a flight without a known slot shows a directional head without guessing a skill or a team', () => {
  const e = { ...flight, slot: undefined, p: undefined, effectAgent: 'Hunter' }
  const b = draw(simulate([e]), 400)
  assert.deepEqual(calls(b, 'fillText'), [])
  assert.deepEqual(head(b), [300, 200])
  assert.deepEqual(lines(b).slice(-2), [[300, 200], [305, 190]])
  assert.equal(calls(b, 'stroke')[1].color, '#cbdcff')
  assert.ok(hint(b, [300, 200]).includes('Sova'))
  assert.ok(!hint(b, [300, 200]).includes('Shock Bolt'))
})

test('seek and reverse playback show the same trail through a 1.2 s fade without extending effect lifetimes', () => {
  const replay = simulate()
  assert.equal(replay.frame(699).effects.length, 1)
  assert.equal(replay.frame(700).effects.length, 0)
  const first = draw(replay, 1300)
  assert.deepEqual(lines(first), [[300, 100], [300, 300], [200, 200]])
  assert.deepEqual(head(first), [200, 200])
  assert.equal(calls(first, 'stroke')[0].alpha, 0.5)
  assert.equal(calls(first, 'fillText').length, 0)
  assert.equal(calls(draw(replay, 700), 'stroke')[0].alpha, 1)
  assert.ok(hint(draw(replay, 1899), [200, 200]).includes('Sova'))
  for (const t of [1900, 3000]) {
    const b = draw(replay, t)
    assert.deepEqual(b.hotspots, [])
    assert.deepEqual(b.paint, [])
  }
  const times = [99, 100, 290, 310, 499, 550, 699, 700, 801, 1300, 1899, 1900]
  const views = times.map(t => draw(replay, t))
  for (const [i, t] of [...times.entries()].reverse()) {
    const b = draw(replay, t)
    assert.deepEqual(b.paint, views[i].paint)
    assert.deepEqual(b.hotspots, views[i].hotspots)
  }
  const data = bundle([flight], 'Hunter')
  data.rounds[0].end = 800
  data.rounds.push({ number: 2, start: 800, end: 2000, attack: 'Blue' })
  assert.deepEqual(draw(new Replay(validate(data)), 800).paint, [])
})

test('smokes, ground effects, traps, summons and projectiles follow their own layers and close cleanly', () => {
  for (const [layer, kind, fields] of [
    ['ability', 'ability', { projectile: true }],
    ['summon', 'ability', { summon: true }],
    ['smoke', 'smoke', { slot: 5, specKey: 'dark' }],
    ['ground', 'ground', { radius: 415 }],
    ['trap', 'trap', { referenceRadius: 100 }],
  ]) {
    const e = { ...flight, projectile: undefined, kind, ...fields }
    const replay = simulate([e], 'Wraith')
    for (const t of [450, 1000]) {
      const hidden = draw(replay, t, { [layer]: false })
      assert.deepEqual(hidden.paint, [], layer)
      assert.deepEqual(hidden.hotspots, [], layer)
      const b = draw(replay, t, { ability: layer === 'ability' })
      assert.deepEqual(head(b), t === 450 ? [300, 250] : [200, 200], layer)
      assert.deepEqual(calls(b, 'stroke')[1].dash, layer === 'summon' ? [] : [7, 5], layer)
      assert.ok(hint(b, [200, 100]).includes('Omen'))
      if (t === 450 && kind === 'smoke') {
        assert.ok(calls(b, 'arc').some(x => x.args[0] === 300 && x.args[1] === 250 && x.args[2] === 41))
      }
      if (t >= e.end) assert.ok(calls(b, 'arc').every(x => x.args[2] < 5), layer)
    }
  }
})

test('reduced motion holds observed samples and the residual mark has a fixed opacity', () => {
  const replay = simulate()
  const held = draw(replay, 450, {}, true)
  assert.deepEqual(lines(held), [[300, 100]])
  assert.deepEqual(head(held), [300, 100])
  assert.deepEqual(draw(replay, 700, {}, true).paint, draw(replay, 1850, {}, true).paint)
  assert.deepEqual(draw(replay, 1900, {}, true).hotspots, [])
})

test('all flight paths are painted before skill icons, even when a later projectile crosses a smoke', () => {
  const b = draw(simulate([smoke, flight], 'Wraith'), 400)
  const firstIcon = b.paint.findIndex(x => x.key === 'fillText')
  const lastTrail = b.paint.findLastIndex(x => x.key === 'stroke' && x.dash[0] === 7)
  assert.ok(lastTrail >= 0 && firstIcon > lastTrail)
  assert.equal(calls(b, 'stroke').filter(x => x.dash[0] === 7).length, 1)
})

test('map previews and stationary or purely vertical movement never leave flight trails', () => {
  const cursor = { ...flight, slot: 5, projectile: undefined, end: 701, targeting: 'cursor' }
  const replay = simulate([cursor])
  const b = draw(replay, 420, { targeting: true })
  assert.deepEqual(head(b), [300, 100])
  assert.deepEqual(lines(b), [])
  assert.deepEqual(draw(replay, 760, { targeting: true }).paint, [])
  for (const motion of [[300, 100, 100, 0, 700, 100, 100, 800], [300, 105, 110, 900, 700, 100, 100, 1]]) {
    const nearlyStill = simulate([{ ...flight, motion }])
    assert.deepEqual(lines(draw(nearlyStill, 600)), [])
    assert.deepEqual(draw(nearlyStill, 700).hotspots, [])
  }
})

test('a dropped spike follows its held position and Wingman gets one head even while carrying it', () => {
  const drop = { t: 100, end: 700, at: flight.at, motion: flight.motion, kind: 'drop' }
  const replay = simulate([drop])
  assert.deepEqual(lines(draw(replay, 440)), [[300, 100]])
  assert.deepEqual(draw(replay, 440, { spike: false }).paint, [])
  assert.deepEqual(draw(replay, 730, { spike: false }).paint, [])
  const replaced = simulate([{ ...drop, end: undefined }, { kind: 'drop', t: 400, at: [450, 10, 0] }])
  assert.deepEqual(lines(draw(replaced, 450)), [])
  const carry = { ...drop, p: 1, kind: 'carry', viaProxy: 'Wingman' }
  const summon = { ...flight, projectile: undefined, summon: true }
  for (const agent of ['AggroBot', 'Aggrobot']) {
    const delivery = simulate([summon, carry], agent)
    const b = draw(delivery, 440)
    assert.deepEqual(lines(b), [[300, 100]])
    assert.equal(calls(b, 'fillText').length, 0)
    assert.equal(calls(b, 'arc').length, 1)
    assert.deepEqual(head(draw(delivery, 440, { spike: false })), [300, 240])
  }
  const other = simulate([{ ...summon, effectAgent: 'Hunter' }, carry], 'Aggrobot')
  assert.equal(calls(draw(other, 440), 'arc').length, 2)
})

test('the renderer honors the first available point, same-clock updates and missing movement intervals', () => {
  const e = { ...flight, projectile: undefined, kind: 'smoke', at: undefined }
  const replay = simulate([e])
  assert.deepEqual(draw(replay, 200).hotspots, [])
  assert.deepEqual(lines(draw(replay, 400)), [[300, 200]])
  const startUpdate = simulate([{ ...flight, motion: [100, 150, 170, 0, ...flight.motion] }])
  assert.deepEqual(head(draw(startUpdate, 100)), [150, 170])
  assert.deepEqual(calls(draw(startUpdate, 300), 'moveTo')[0].args, [150, 170])
  const gap = simulate([{ ...flight, end: 4000, motion: [2000, 500, 450, 30, 2100, 350, 320, 50] }])
  assert.deepEqual(head(draw(gap, 1500)), [100, 100])
  assert.deepEqual(lines(draw(gap, 2050)), [[425, 385]])
  const late = simulate([{ ...e, at: flight.at, end: 450 }])
  assert.deepEqual(head(draw(late, 410)), [300, 100])
  assert.deepEqual(head(draw(late, 460)), [300, 100])
})

test('camera transforms, reversals and fast darts survive while a teleporter breaks the polyline', () => {
  const rotated = draw(simulate(), 400, {}, false, [0, -1, 1, 0, 100, 500])
  assert.deepEqual(lines(rotated), [[200, 200], [300, 200]])
  assert.deepEqual(head(rotated), [300, 200])
  const motion = [200, 2100, 100, 50, 210, 4500, 100, 50, 310, 3900, 100, 50, 410, 4500, 100, 50]
  const replay = simulate([{ ...flight, motion }]), transform = [0.1, 0, 0, 0.1, 0, 0]
  assert.deepEqual(head(draw(replay, 150, {}, false, transform)), [110, 10])
  assert.deepEqual(head(draw(replay, 205, {}, false, transform)), [210, 10])
  const b = draw(replay, 510, {}, false, transform)
  assert.deepEqual(calls(b, 'moveTo').map(x => x.args), [[10, 10], [450, 10]])
  assert.deepEqual(lines(b), [[210, 10], [390, 10], [450, 10]])
  assert.equal(hint(b, [330, 10]), '')
})

test('a long or far offscreen track has bounded work and clipped hover targets', () => {
  const motion = []
  for (let i = 1; i <= 35000; i++) motion.push(i + 100, (i * 37) % 1200 - 200, (i * 43) % 850 - 120, 0)
  const data = bundle([{ ...flight, end: 35100, motion }])
  data.rounds[0].end = 40000
  const dense = draw(new Replay(validate(data)), 35100)
  assert.ok(lines(dense).length <= 512 && lines(dense).length > 50)
  assert.ok(dense.hotspots.length <= 129)
  const crossing = draw(simulate([{ ...flight, at: [-300, 40, 0], motion: [300, 1100, 40, 0] }]), 500)
  assert.deepEqual(lines(crossing), [[800, 40]])
  assert.deepEqual(calls(crossing, 'moveTo')[0].args, [0, 40])
  const far = Number.MAX_SAFE_INTEGER
  const extreme = draw(simulate([{ ...flight, at: [-far, 0, 0], motion: [300, far, 0, 0] }]), 310)
  assert.deepEqual(extreme.paint, [])
  assert.deepEqual(extreme.hotspots, [])
  for (const b of [dense, crossing]) {
    for (const [x, y] of [...lines(b), ...b.hotspots.map(x => x.q)]) assert.ok(x >= 0 && x <= 800 && y >= 0 && y <= 600)
  }
})

test('the bounded trail preserves observed turns, breaks at hidden jumps and never invents a launch', () => {
  const motion = []
  for (let i = 1; i <= 600; i++) {
    // The 598th sample is a split-second portal. Its neighbours are close to each other.
    const x = i === 598 ? 4100 : i < 598 ? 100 : i === 599 ? 400 : 480
    motion.push(i + 100, x, 100, 0)
  }
  const dense = simulate([{ ...flight, motion }])
  const b = draw(dense, 700)
  assert.deepEqual(calls(b, 'moveTo').map(x => x.args), [[400, 100]])
  assert.deepEqual(lines(b), [[480, 100]])
  assert.deepEqual(head(b), [480, 100])
  assert.equal(hint(b, [200, 100]), '')
  assert.ok(calls(b, 'arc').every(x => x.args[2] !== 2.6))
  const interpolated = draw(dense, 699.5)
  assert.deepEqual(head(interpolated), [440, 100])
  assert.deepEqual(draw(dense, 550).hotspots.map(h => h.q), [[100, 100]])
  assert.deepEqual(draw(dense, 699.5).paint, interpolated.paint)
})

test('overlapping smoke timers respect reserved positions with icons off and reduced motion holds opacity', () => {
  const replay = simulate([{ ...smoke }, { ...smoke, end: 2500 }], 'Wraith')
  const b = draw(replay, 2099, { ability: false }, true)
  const timers = calls(b, 'fillText')
  assert.equal(timers.length, 1)
  assert.equal(timers[0].alpha, 1)
  assert.ok(calls(b, 'stroke').every(stroke => stroke.alpha === 1))
  assert.ok(calls(draw(replay, 2099, { ability: false }), 'stroke').some(stroke => stroke.alpha < 0.1))
  assert.equal(calls(b, 'arc').length, 4)
  assert.deepEqual(draw(replay, 2500).paint, [])
})
