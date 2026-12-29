import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { framePath } from '../dist/coaching/filter.js'
import { setLanguage, t } from '../dist/i18n.js'
import { parseBundle } from '../dist/importers.js'
import { validate } from '../dist/model.js'
import { palette, setPalette } from '../dist/paint.js'
import { Replay } from '../dist/playback.js'
import { families, readReview } from '../dist/review/index.js'
import { Observations, sampleCount } from '../dist/review/observations.js'
import { EvidenceLayer } from '../dist/review/overlay.js'
import { measuredHead } from '../dist/review/spatial-overlay.js'
import { describe, familyCoverage } from '../dist/review/view.js'
import { synthetic } from './fixtures/review.mjs'

const spatial = ['deathSpots', 'lastSeen', 'forecasts', 'projectileRuns']
const read = doc => readReview(validate(doc))
const point = [5, 12, -45]
const target = { at: point, p: 1 }
const plan = { t: 40, object: 1, path: [{ elapsedSeconds: 0, at: point }] }
const run = { t: 100, object: 2, samples: [[100, ...point]] }

test('public Python bridge fixture round-trips in plain and gzip form, preserving sub-ms offsets and stable ties', async () => {
  // Python SpatialTests checks this exact fixture against attach_review on synthetic main receipts.
  const raw = readFileSync(new URL('fixtures/bridge-spatial.json', import.meta.url), 'utf8')
  const expected = JSON.parse(raw)
  const core = synthetic()
  delete core.review
  const json = JSON.stringify(core).slice(0, -1) + ',"review":' + raw + '}'
  assert.equal(families.length, 20)
  assert.deepEqual(families.slice(-4), spatial)
  for (const input of [json, gzipSync(json)]) {
    const bundle = await parseBundle(new Blob([input]))
    const { review, ...rest } = bundle
    assert.deepEqual(rest, core)
    assert.deepEqual(review, expected)
    assert.equal(review.forecasts[0].path[1].elapsedSeconds, .00001)
    assert.ok(Object.is(review.projectileRuns[0].samples[0][3], -0))
    assert.equal('targets' in review.deathSpots[0], false)
    assert.equal('p' in review.deathSpots[1].targets[1], false)
    const before = new Replay(core), after = new Replay(bundle)
    for (const tick of [0, 125, 200, 212, 241, 5000, 100]) assert.deepEqual(after.frame(tick), before.frame(tick))
    const index = new Observations(bundle, review)
    assert.deepEqual(index.groups.get('forecasts').items.map(r => r.i), [0, 1])
    assert.deepEqual(index.groups.get('projectileRuns').items.map(r => r.t), [205, 230, 241, 241, 400])
    assert.deepEqual(index.bands[0].spatial.map(r => r.t), [125, 125, 125, 200, 200, 205, 230, 241, 241, 400])
    for (const key of spatial) {
      const list = index.groups.get(key)
      for (const time of [0, 124, 125, 199, 200, 205, 230, 241, 400, 125, 0]) {
        assert.equal(list.visible(time).count, review[key].filter(r => r.t <= time).length)
      }
      for (const item of list.items) {
        assert.equal(item.reveal, item.t)
        assert.ok(item.seekable && item.round === 0)
        assert.equal(describe({}, item, item.t - 1), '')
        assert.equal(framePath({ layers: { wall: true }, evidence: { paths: true } }, after.frame(item.t), item), undefined)
      }
    }
  }
})

test('alarm lists preserve unknown players, co-located bodies and all five entries without aliasing any input', () => {
  const doc = synthetic()
  doc.review.deathSpots = [{ t: 0 }, { t: 0, caller: 1 },
    { t: 0, targets: [1, 2, 3, 4, undefined].map(p => p ? { p, at: point } : { at: point }) }]
  doc.review.lastSeen = [0, .42, 359.999999].map(yaw => ({ t: 5000, at: point, yaw }))
  const before = structuredClone(doc), { review, warnings } = read(doc)
  assert.deepEqual(warnings, [])
  assert.deepEqual(review, doc.review)
  review.deathSpots[2].targets[0].at[0]++
  review.lastSeen[0].at[2]++
  review.forecasts[0].path[0].at[2]++
  review.projectileRuns[0].samples[0][1]++
  assert.deepEqual(doc, before)
})

const badVectors = [null, 'point', 3, [], [1, 2], [1, 2, 3, 4], ['1', 2, 3], [false, 0, 0], [0, NaN, 0],
  [0, 0, Infinity], [-Infinity, 0, 1], [0, 2 ** 53, 0], [0, 0, -(2 ** 53)]]
const badIds = [0, -1, 2 ** 53, 1.1, '1', null, true, NaN]
const badPlayers = [...badIds, 5]
const invalid = {
  deathSpots: [
    ...badPlayers.map(caller => ({ caller })), ...badPlayers.map(p => ({ targets: [{ at: point, p }] })),
    ...badVectors.map(at => ({ targets: [{ at }] })), { targets: null }, { targets: [] }, { targets: [null] },
    { targets: [target, { ...target, at: [8, 9, 10] }] }, { targets: [{ at: point }, { at: point }] },
    { targets: Array.from({ length: 6 }, (_, i) => ({ at: [i, 0, 0] })) },
    { targets: [{ at: point, body: 2 }] }, { targets: [{ at: point, p: undefined }] },
  ],
  lastSeen: [
    ...badPlayers.map(p => ({ p })), ...badVectors.map(at => ({ at })),
    ...[-.01, 360, 720, Infinity, NaN, null, false, '90'].map(yaw => ({ yaw })), { source: 'checkpoint_fields' },
  ],
  forecasts: [
    ...badIds.map(object => ({ object })), ...badVectors.map(at => ({ path: [{ elapsedSeconds: 0, at }] })),
    ...[[], null, [null], [{ elapsedSeconds: .01, at: point }], [{ elapsedSeconds: 0, at: point, velocity: point }],
      ...[0, -.5, .5, NaN, Infinity, 2 ** 53, '1', true, null].map(n => [0, .5, n].map(elapsedSeconds =>
        ({ elapsedSeconds, at: point })))].map(path => ({ path })),
  ],
  projectileRuns: [
    ...badIds.map(object => ({ object })), { object: 1 }, { samples: [] }, { samples: null }, { samples: [null] },
    { samples: [[2601, ...point]] }, { samples: [[2600, ...point, 0]] }, { samples: [[2600, 1, 2]] },
    ...badVectors.filter(Array.isArray).map(at => ({ samples: [[2600, ...at]] })),
    ...[2600, 2599, 2600.1, 5001, Infinity, NaN, false, null].map(t => ({ samples: [[2600, ...point], [t, ...point]] })),
  ],
}

for (const family of spatial) test('atomic quarantine and fixed warnings · ' + family, () => {
  const original = synthetic().review[family][0]
  const rows = [...invalid[family], { actor: 'untrusted' }, { packet: 1 }, { at: null },
    ...[-1, 1.1, 5001, 2 ** 53, null, '100', true, NaN].map(t => ({ t }))]
  const malformed = rows.map(patch => [original, { ...original, ...patch }])
  for (const key of Object.keys(original)) {
    if (['caller', 'targets', 'p'].includes(key)) continue
    const missing = { ...original }
    delete missing[key]
    malformed.push([original, missing])
  }
  for (const value of [false, null, {}, [null], [original, { ...original, t: 1 }], ...malformed]) {
    const doc = synthetic()
    doc.review[family] = value
    const before = structuredClone(doc)
    const { review, warnings } = read(doc)
    const siblings = { ...doc.review }
    delete siblings[family]
    assert.deepEqual(review, siblings)
    assert.deepEqual(warnings, [{ family, reason: 'invalid' }])
    assert.deepEqual(doc, before)
    assert.ok(!JSON.stringify(warnings).includes('untrusted'))
  }
})

function documentWith(review) {
  const data = synthetic()
  data.review = { revision: 1, ...review }
  return data
}

test('spatial clocks reject gaps, crossing a segment and the non-final end, but accept the last endpoint', () => {
  const data = documentWith({})
  data.rounds.push({ number: 2, start: 5500, end: 6500 })
  for (const t of [4999, 5000, 5400, 5500, 6500, 6501]) {
    const review = data.review = {
      revision: 1, deathSpots: [{ t }], lastSeen: [{ t, at: point, yaw: 0 }],
      forecasts: [{ ...plan, t }], projectileRuns: [{ ...run, t, samples: [[t, ...point]] }],
    }
    const good = t === 4999 || t === 5500 || t === 6500
    const result = read(data)
    assert.deepEqual(result.warnings.map(w => w.family), good ? [] : spatial)
    if (good) assert.deepEqual(result.review, review)
  }
  data.review = { revision: 1, projectileRuns: [{ ...run, samples: [[100, ...point], [5500, ...point]] }] }
  assert.deepEqual(read(data).warnings, [{ family: 'projectileRuns', reason: 'invalid' }])
})

test('only validated forecast ordinals constrain measured runs, including after equal-time replacements', () => {
  const data = documentWith({ forecasts: [plan, { ...plan, object: 2 }, plan], projectileRuns: [run] })
  assert.deepEqual(read(data).warnings, [{ family: 'projectileRuns', reason: 'invalid' }])
  data.review.forecasts[1] = { ...plan, object: 9, path: [] }
  const accepted = read(data)
  assert.deepEqual(accepted.warnings, [{ family: 'forecasts', reason: 'invalid' }])
  assert.deepEqual(accepted.review.projectileRuns, [run])
  data.review.forecasts = [{ ...plan, object: 4 }, { ...plan, object: 6 }]
  assert.deepEqual(read(data).review, data.review)
  for (const measured of [[{ ...run, object: 5 }], [run, { ...run, object: 7 }]]) {
    data.review.projectileRuns = measured
    assert.deepEqual(read(data).warnings, [{ family: 'projectileRuns', reason: 'invalid' }])
  }
})

test('combined 20-family caps count nested rows, vertices and one record per run, inclusively', () => {
  // 1 wall + 32 continuous pieces + 3 alarm records + 1 snapshot + 3 forecast records + 1 run.
  const records = 41
  const wall = Array(8192).fill([0, 0, 0, 0])
  for (const [rowExtra, pointExtra] of [[0, 0], [1, 0], [0, 1]]) {
    const pieces = [...Array(31).fill(wall), wall.slice(7 - pointExtra)]
    const data = documentWith({
      wallPaths: [{ route: 'anchor', pieces }],
      timerPauses: Array(65536 - records + rowExtra).fill({ t: 0, paused: false }),
      deathSpots: [{ t: 0, targets: [target, { at: point, p: 2 }] }],
      lastSeen: [{ t: 0, at: point, yaw: 0 }],
      forecasts: [{ ...plan, path: [...plan.path, { elapsedSeconds: .00001, at: point }] }],
      projectileRuns: [{ ...run, samples: [...run.samples, [101, ...point]] }],
    })
    const { review, warnings } = read(data)
    const over = rowExtra || pointExtra
    assert.deepEqual(warnings, over ? [{ family: 'projectileRuns', reason: 'limit' }] : [])
    assert.equal(review.projectileRuns?.[0].samples.length, over ? undefined : 2)
    assert.equal(review.forecasts[0].path.length, 2)
    assert.equal(review.wallPaths[0].pieces.length, 32)
  }
})

test('each family refunds both budgets on overflow, including nested lists and the per-piece cap', () => {
  for (const key of spatial) {
    const doc = synthetic()
    doc.review[key] = Array(65537).fill(doc.review[key][0])
    const { review, warnings } = read(doc)
    assert.deepEqual(warnings, [{ family: key, reason: 'limit' }])
    assert.equal(review[key], undefined)
    for (const sibling of spatial.filter(k => k !== key)) assert.deepEqual(review[sibling], doc.review[sibling])
  }
  const constrained = documentWith({
    timerPauses: Array(65532).fill({ t: 0, paused: true }),
    deathSpots: [{ t: 1, targets: [1, 2, 3, 4].map(p => ({ p, at: point })) }],
    lastSeen: [{ t: 1, yaw: 5, at: point }],
    forecasts: [{ ...plan, path: [0, 1, 2].map(elapsedSeconds => ({ at: point, elapsedSeconds })) }],
    projectileRuns: [run, run, run].map((r, i) => ({ ...r, object: i + 1 })),
  })
  const { review, warnings } = read(constrained)
  assert.deepEqual(warnings, ['deathSpots', 'forecasts'].map(family => ({ family, reason: 'limit' })))
  assert.equal(review.lastSeen.length, 1)
  assert.equal(review.projectileRuns.length, 3)
  for (const n of [8192, 8193]) {
    const doc = documentWith({
      forecasts: [{ ...plan, path: Array.from({ length: n }, (_, i) => ({ at: point, elapsedSeconds: i / 1000 })) }],
      projectileRuns: [{ ...run, samples: Array.from({ length: n }, (_, i) => [100 + i, ...point]) }],
    })
    doc.rounds[0].end = 10000
    const result = read(doc)
    assert.deepEqual(result.warnings, n === 8192 ? [] :
      ['forecasts', 'projectileRuns'].map(family => ({ family, reason: 'limit' })))
    if (n === 8192) assert.deepEqual(result.review, doc.review)
  }
})

test('coverage preserves present, checked empty, partial, unavailable and legacy omissions in EN and KO', () => {
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    for (const family of spatial) {
      const data = synthetic(), source = data.review[family]
      for (const [status, rows, expected] of [
        ['present', source, 'present'], ['partial', source, 'limited'], ['partial', [], 'limited'],
        ['partial', undefined, 'limited'], ['empty', [], 'empty'], ['unavailable', undefined, 'unavailable'],
        [undefined, undefined, 'unavailable'], [undefined, [], 'empty'], [undefined, source, 'present'],
      ]) {
        if (rows === undefined) delete data.review[family]
        else data.review[family] = rows
        if (status === undefined) delete data.provenance.layers[family]
        else data.provenance.layers[family] = status
        data.provenance.counts[family] = rows?.length ?? 0
        const { review, warnings } = read(data)
        assert.deepEqual(warnings, [])
        assert.deepEqual(review[family], rows)
        assert.equal(familyCoverage(data, family), t(family) + ' · ' + t(expected))
      }
    }
  }
  const data = synthetic()
  data.provenance.counts = { spottedTargets: 2, forecastPoints: 3 }
  assert.deepEqual(read(data).warnings, [])
  data.provenance.counts = { spottedTargets: 3, forecastPoints: 0, lastSeen: 2 }
  data.provenance.layers = { projectileRuns: 'empty' }
  const { review, warnings } = read(data)
  assert.deepEqual(warnings, spatial.map(family => ({ family, reason: 'coverage' })))
  assert.deepEqual(review, data.review)
  for (const key of spatial) assert.ok(familyCoverage({ ...data, reviewWarnings: warnings }, key).includes(t('limited')))
  delete data.review.deathSpots
  assert.equal(read(data).warnings[0].family, 'deathSpots')
})

test('pickup index zero, delayed confirmation, legacy omission, missing custody and mismatched receipts', () => {
  const data = synthetic()
  data.review.weaponPickups[0].at = point
  const init = read(data)
  assert.deepEqual(init.warnings, [])
  assert.equal(init.review.transfers[0].pickup, 0)
  const old = structuredClone(data)
  delete old.review.transfers[0].pickup
  assert.deepEqual(read(old), { review: old.review, warnings: [] })
  for (const mutate of [
    ...[-1, 1, 2, .01, 2 ** 53, NaN, null, false, '0'].map(index => r => { r.transfers[0].pickup = index }),
    r => { r.transfers[0].t++ }, r => { r.transfers[0].gun = 'Classic' },
    r => { r.transfers[0].to = 4 }, r => { r.transfers[0].from = 4 },
    r => { delete r.weaponPickups[0].drop }, r => { r.transfers.push({ ...r.transfers[0] }) },
    r => { delete r.weaponDrops; r.transfers[0].pickup = 2 },
    r => { delete r.weaponDrops; r.transfers[0].t++ },
  ]) {
    const doc = structuredClone(data)
    delete doc.review.transfers[0].request
    mutate(doc.review)
    const { review, warnings } = read(doc)
    assert.equal(review.transfers, undefined)
    assert.deepEqual(warnings.at(-1), { family: 'transfers', reason: 'invalid' })
    assert.deepEqual(review.deathSpots, doc.review.deathSpots)
  }
  for (const lost of ['weaponPickups', 'weaponDrops']) {
    const doc = structuredClone(data)
    doc.review[lost][0].p = -1
    const { review, warnings } = read(doc)
    assert.deepEqual(review.transfers, old.review.transfers)
    assert.deepEqual(warnings.at(-1), { family: 'transfers', reason: 'link' })
  }
  const [item, self] = data.review.weaponPickups
  data.review.weaponPickups = [self, { ...item, t: 125 }]
  Object.assign(data.review.transfers[0], { t: 125, pickup: 1 })
  const index = new Observations(data, read(data).review)
  const board = { replay: { data }, info: { name: String }, art: { weapon: String } }
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    const transfers = index.groups.get('transfers')
    for (const tick of [124, 125, 12, 125]) {
      const shown = tick >= 125
      assert.equal(transfers.visible(tick).count, Number(shown))
      const row = transfers.items[0]
      assert.deepEqual(row.at, point)
      assert.equal(describe(board, row, tick).includes(t('pickupConfirmedAt', '0:00.125')), shown)
      assert.ok(describe(board, index.groups.get('gunRequests').items[2], tick)
        .includes(t(shown ? 'receiptVerified' : 'receiptUnknown')))
    }
  }
})

test('measured heads interpolate strictly within the run and never change the observed prefix', () => {
  const samples = [[100, 12, 16, 0], [140, 20, 0, 4], [200, 20, 30, 8]]
  for (const [tick, expected] of [[0], [99], [100, [1, 12, 16]], [110, [1, 14, 12]], [139, [1, 19.8, .4]],
    [140, [2, 20, 0]], [170, [2, 20, 15]], [200, [3, 20, 30]], [201], [140, [2, 20, 0]], [0]]) {
    const head = measuredHead(samples, tick)
    if (!expected) assert.equal(head, undefined)
    else {
      assert.equal(head.count, expected[0])
      assert.ok(Math.hypot(head.x - expected[1], head.y - expected[2]) < 1e-8)
    }
    assert.equal(sampleCount(samples, tick), samples.filter(([time]) => time <= tick).length)
  }
  assert.deepEqual(measuredHead(run.samples, 100), { count: 1, x: 5, y: 12 })
  assert.equal(measuredHead(run.samples, 100.01), undefined)
})

// Observe Canvas operations without installing any test instrumentation in the viewer.
function scene(review) {
  const data = documentWith(review)
  const result = read(data)
  assert.deepEqual(result.warnings, [])
  const layer = new EvidenceLayer(new Observations(data, result.review))
  const players = new Map(data.players.map(p => [p.id, p]))
  const ink = [], captions = [], hotspots = []
  let path = [], dash = []
  const ctx = {
    save() {}, restore() {}, beginPath() { path = [] }, setLineDash(d) { dash = d },
    moveTo(...q) { path.push(['move', ...q]) }, lineTo(...q) { path.push(['line', ...q]) },
    arc(x, y, r) { path.push(['arc', x, y, r]) }, closePath() { path.push(['close']) },
    rect(...args) { path.push(['rect', ...args]) },
    stroke() { ink.push({ dash, path, c: this.strokeStyle }) }, fill() { ink.push({ dash, path, c: this.fillStyle }) },
    measureText: () => ({ width: 50 }), strokeText() {}, fillText(label) { captions.push(label) },
  }
  const board = {
    ctx, camera: { width: 500, height: 450, zoom: 1 }, hideResults: true, preset: 'watch', hotspots,
    labels: { site: q => q, reserve: () => false }, info: { players, name: id => players.get(id)?.label || '?' },
    layers: { wall: false }, replay: { data },
  }
  const paint = (time, m = [1, 0, 0, 1, 0, 0]) => {
    ink.length = captions.length = hotspots.length = 0
    layer.draw(board, { t: time, index: 0, round: data.rounds[0] }, m)
    assert.deepEqual(dash, [])
    return ink.flatMap(stroke => stroke.path)
  }
  return { layer, board, ink, captions, hotspots, paint }
}

test('predictions use latest received plan and a hollow square, independent of measured flight and side colors', () => {
  const forecast = (t, x) => ({ t, object: 1, path: [
    { elapsedSeconds: 0, at: [x, 100, 0] }, { elapsedSeconds: .6, at: [x + 30, 200, 0] },
  ] })
  const { layer, board, paint, ink, captions } = scene({ forecasts: [forecast(100, 30), forecast(200, 100), forecast(200, 200)] })
  for (const contrast of [true, false]) {
    setPalette(contrast, { setProperty() {} })
    for (const hidden of [false, true]) {
      board.hideResults = hidden
      layer.clear()
      for (const [tick, x] of [[99], [100, 30], [199, 30], [200, 200], [800, 200], [801], [199, 30]]) {
        const path = paint(tick)
        if (x === undefined) { assert.equal(path.length, 0); continue }
        assert.ok(ink.some(s => s.dash.length && s.c === palette.unknown && s.path[0][1] === x))
        assert.equal(path.some(([op]) => op === 'rect'), true)
        assert.equal(captions.length, 0)
      }
      layer.selected = layer.index.groups.get('forecasts').items[1]
      layer.vertex = 1
      paint(199)
      assert.equal(layer.inspected, undefined)
      paint(200)
      assert.deepEqual(layer.inspected.q, [130, 200])
      assert.ok(captions.length)
      layer.paths = false
      assert.deepEqual(paint(200), [])
      layer.paths = true
    }
  }
})

test('measured strokes never draw the future vertex or bridge a gap, in either spoiler mode', () => {
  const first = { t: 50, object: 1, samples: [[50, 30, 10, 0], [150, 130, 10, 0], [250, 130, 110, 0]] }
  const { layer, board, paint, ink } = scene({ projectileRuns: [first, { t: 260, object: 2, samples: [[260, 99, 99, 9]] }] })
  for (const hidden of [true, false]) {
    board.hideResults = hidden
    for (const [time, x, y] of [[49], [50, 30, 10], [100, 80, 10], [150, 130, 10],
      [200, 130, 60], [250, 130, 110], [251], [260, 99, 99], [261], [100, 80, 10]]) {
      const path = paint(time)
      if (!x) { assert.equal(path.length, 0); continue }
      assert.ok(path.some(([op, u, v]) => op === 'arc' && u === x && v === y))
      assert.ok(path.every(([, u, v]) => u <= x && v <= y))
      assert.ok(ink.every(s => !s.dash.length))
      if (time === 260) assert.ok(path.every(([op]) => op === 'arc'))
    }
    layer.paths = false
    assert.deepEqual(paint(200), [])
    layer.paths = true
  }
})

test('alarm rings and diamonds use the side palette, with labels on selection only and no invented caller location', () => {
  const targets = [{ p: 3, at: [110, 80, 0] }, { at: [190, 75, 0] }]
  const { layer, board, paint, ink, captions, hotspots } = scene({ deathSpots: [{ t: 0, caller: 1 }, { t: 20, caller: 2, targets }] })
  const [noLocation, selected] = layer.index.groups.get('deathSpots').items
  layer.selected = noLocation
  assert.deepEqual(paint(0), [])
  layer.clear()
  for (const contrast of [true, false]) {
    setPalette(contrast, { setProperty() {} })
    const path = paint(20)
    assert.ok(path.some(([k]) => k === 'close') && path.some(([k]) => k === 'arc'))
    assert.ok(ink.some(p => p.c === palette.defend))
    assert.ok(ink.some(p => p.c === palette.unknown))
    assert.equal(captions.length, 0)
    assert.ok(hotspots.every(h => !h.title.includes('Player')))
    layer.selected = selected
    paint(20)
    assert.ok(captions.some(c => c.includes('Player 2') && c.includes('Player 3')))
    assert.deepEqual(layer.inspected.q, [110, 80])
    layer.vertex = 1
    paint(20)
    assert.deepEqual(layer.inspected.q, [190, 75])
    assert.equal(paint(19).length, 0)
    assert.equal(layer.inspected, undefined)
    layer.clear()
  }
  assert.deepEqual(paint(21), [])
  layer.paused = false
  assert.ok(paint(370).length > 0)
  assert.deepEqual(paint(371), [])
  layer.points = false
  assert.deepEqual(paint(20), [])
  assert.equal(board.hotspots.length, 0)
})

test('last-seen chevrons transform the reported yaw through the camera, scale with zoom and clear on rewind', () => {
  const { layer, board, paint } = scene({ lastSeen: [
    { t: 10, at: [100, 90, 4], yaw: 90, p: 1 }, { t: 20, at: [120, 100, 6], yaw: 0, p: 1 },
  ] })
  const arrow = (time, m) => paint(time, m).filter(([op]) => op === 'line')[0]
  assert.equal(arrow(9), undefined)
  assert.deepEqual(arrow(10), ['line', 100, 103])
  assert.deepEqual(arrow(15, [0, -1, 1, 0, 0, 300]), ['line', 103, 200])
  assert.deepEqual(arrow(20), ['line', 133, 100])
  assert.equal(paint(22).filter(([op]) => op === 'arc').length, 2)
  board.camera.zoom = 4
  assert.ok(arrow(20)[1] > 133)
  assert.deepEqual(paint(9), [])
  layer.points = false
  assert.deepEqual(paint(20), [])
})

test('selecting one simultaneous alarm isolates its witnesses, including a missing list', () => {
  const { layer, paint, hotspots } = scene({ deathSpots: [
    { t: 90, caller: 1 }, { t: 90, caller: 2, targets: [target] },
    { t: 90, caller: 3, targets: [{ at: [188, 90, 0] }] },
  ] })
  const [unknown, located] = layer.index.groups.get('deathSpots').items
  paint(90)
  assert.equal(hotspots.length, 2)
  layer.selected = unknown
  assert.deepEqual(paint(90), [])
  assert.equal(layer.inspected, undefined)
  layer.selected = located
  paint(90)
  assert.deepEqual(hotspots.map(h => h.q), [point.slice(0, 2)])
})

test('paint budgets reserve a selected plan, clip distant dashed segments and bound dense alarm marks', () => {
  const far = Number.MAX_SAFE_INTEGER
  const path = Array.from({ length: 8192 }, (_, elapsedSeconds) =>
    ({ elapsedSeconds, at: [elapsedSeconds === 0 ? -far : elapsedSeconds === 1 ? far : 70, 110, 0] }))
  const { layer, paint, hotspots } = scene({
    forecasts: [{ ...plan, path }], deathSpots: Array(1024).fill({ t: 40, targets: [target] }),
  })
  layer.selected = layer.index.groups.get('forecasts').items[0]
  layer.vertex = 8191
  const lines = paint(40).filter(([op]) => op === 'line')
  assert.equal(layer.limited, true)
  assert.deepEqual(layer.inspected.q, [70, 110])
  assert.ok(lines.length && lines.length <= 2048 * 2)
  assert.ok(lines.every(([, x, y]) => x >= -10 && x <= 510 && y >= -10 && y <= 460))
  layer.clear()
  layer.paths = false
  paint(40)
  assert.equal(layer.limited, true)
  assert.ok(hotspots.length > 0 && hotspots.length <= 5)
})

test('expired rows do not crowd earlier live flights or the latest sighting out of dense rounds', () => {
  const prediction = { t: 1, object: 1, path: [0, 2].map(elapsedSeconds => ({ elapsedSeconds, at: point })) }
  const samples = Array.from({ length: 21 }, (_, i) => [i * 100, 25 + i, 30, 0])
  const singles = Array.from({ length: 1000 }, (_, i) => ({ t: 10 + i, object: i + 4, samples: [[10 + i, ...point]] }))
  const { layer, paint, hotspots } = scene({
    lastSeen: [{ t: 0, at: [45, 65, 0], yaw: 0, p: 1 }],
    forecasts: [prediction, { ...prediction, object: 2 }, { ...plan, object: 2 }],
    projectileRuns: [{ t: 0, object: 3, samples }, ...singles],
  })
  for (const [time, count] of [[0, 2], [1, 4], [1009, 4], [1400, 3], [2000, 3], [2001, 2], [2002, 1], [1400, 3]]) {
    paint(time)
    assert.equal(hotspots.length, count, String(time))
    assert.equal(layer.limited, false)
  }
})

test('clipped predictions cap dashed stroke length and reserve room for the selected trajectory', () => {
  const path = Array.from({ length: 256 }, (_, i) =>
    ({ elapsedSeconds: i, at: [i % 2 ? 1e12 : -1e12, 70, 0] }))
  const { layer, paint, ink } = scene({ forecasts: [1, 2, 3].map(object => ({ t: 0, object, path })) })
  layer.selected = layer.index.groups.get('forecasts').items[0]
  paint(0)
  assert.equal(layer.limited, true)
  const strokes = ink.filter(s => s.dash.length && s.c === palette.unknown)
  assert.equal(strokes.length, 2)
  for (const stroke of strokes) {
    let distance = 0
    for (const [i, [op, x, y]] of stroke.path.entries()) {
      if (op !== 'line') continue
      const [, a, b] = stroke.path[i - 1]
      distance += Math.hypot(x - a, y - b)
    }
    assert.ok(distance > 32000 && distance <= 32768)
  }
})
