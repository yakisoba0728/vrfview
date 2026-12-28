import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  assistNames, chooseLanguage, displayOptions, errorNotice, eventNames, format, messages, number, outcomeName, outcomes,
  phaseName, phases, playerLabel, results, roundResult, setLanguage, t, ViewerError,
} from '../dist/i18n.js'
import { defaultLayers } from '../dist/board.js'
import classes from '../dist/classes.js'
import { layerKeys } from '../dist/coverage.js'
import { outputMessages } from '../dist/coaching/output.js'
import { evidenceMessages } from '../dist/review/strings.js'
import { coachingMessages } from '../dist/coaching/strings.js'
import { rawMessages } from '../dist/wasm-drop/messages.js'
import { details } from '../dist/details.js'
import { headshot, hitDetails } from '../dist/descriptions.js'
import { Camera, imageBounds } from '../dist/geometry.js'
import { glyphs } from '../dist/glyphs.js'
import { Labels } from '../dist/labels.js'
import { escapeHTML } from '../dist/ui.js'

test('every bridge layer and wire tag has a unique browser policy and localized label', () => {
  const facts = ['players', 'teams', 'rounds', 'movement', 'respawnPoses', 'loadouts', 'identifiedDeaths']
  const layers = [...facts, ...classes.stateKeys, ...Object.values(classes.layerSources).flat()]
  assert.deepEqual(layers.sort(), [...layerKeys].sort())
  assert.equal(new Set(layers).size, layers.length)
  for (const [tags, labels] of [[classes.assistTags, assistNames], [classes.spikeOutcomes, outcomes], [classes.roundResults, results]]) {
    assert.deepEqual([...tags].sort(), Object.keys(labels).sort())
  }
})

test('every control, tooltip, event, status and layer has matching English and Korean placeholders', () => {
  const placeholders = s => (s.match(/\{\d+\}/g) ?? []).sort()
  function pair(key, translations) {
    assert.equal(translations.length, 2, key)
    const [en, ko] = translations
    assert.ok(en.trim() && ko.trim(), key)
    assert.match(ko, /[가-힣]/, key)
    assert.doesNotMatch(en, /[가-힣]/, key)
    assert.deepEqual(placeholders(ko), placeholders(en), key)
  }
  for (const group of [eventNames, coachingMessages, evidenceMessages]) {
    for (const [key, translations] of Object.entries(group)) assert.deepEqual(messages[key], translations, key)
  }
  for (const group of [messages, rawMessages, outputMessages, phases, results, outcomes, eventNames, assistNames]) {
    for (const [key, translations] of Object.entries(group)) pair(key, translations)
  }
  for (const [key, [label, hint]] of Object.entries(displayOptions)) {
    pair(key, label)
    pair(key, hint)
  }
  const template = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')
  for (const [, key] of template.matchAll(/data-(?:i18n|label|title)="([^"]+)"/g)) {
    assert.ok(Object.hasOwn(messages, key), key + ' is missing from the dictionary')
  }
  for (const [, icon] of template.matchAll(/data-icon="([^"]+)"/g)) assert.ok(Object.hasOwn(glyphs, icon), icon)
  for (const icon of ['weapon', 'rifle', 'pistol', 'armor', 'shield', 'spike', 'agent', 'ability', 'role']) {
    assert.equal(Object.hasOwn(glyphs, icon), false)
  }
})

test('contact details explain zoom, native hit regions and legacy headshots', () => {
  const hit = { kind: 'kill', t: 50, hitRegion: 'head', zoomed: true, wallbang: true }
  assert.equal(headshot(hit), true)
  setLanguage('ko')
  assert.equal(hitDetails(hit), '헤드샷 · 조준 사격 · 벽 관통')
  assert.equal(hitDetails({ hitRegion: 'legs' }), '다리 적중')
  setLanguage('en')
  assert.equal(hitDetails(hit), 'Headshot · Zoomed shot · Wall penetration')
  assert.equal(hitDetails({ head: true }), 'Headshot')
  assert.equal(hitDetails({ hitRegion: 'normal', zoomed: false }), 'Normal hit')
})

test('language priority is explicit query, stored preference, browser language, then English', () => {
  assert.equal(chooseLanguage('ko', 'en', 'en-US'), 'ko')
  assert.equal(chooseLanguage('en', 'ko', 'ko-KR'), 'en')
  assert.equal(chooseLanguage('zz', 'ko', 'en-GB'), 'ko')
  assert.equal(chooseLanguage(null, 'en', 'ko-KR'), 'en')
  assert.equal(chooseLanguage(null, 'invalid', 'KO-KR'), 'ko')
  assert.equal(chooseLanguage(undefined, null, 'fr-CA'), 'en')
  assert.equal(chooseLanguage(), 'en')
})

test('messages sent by workers and generated replay labels are localized at render time', () => {
  const error = errorNotice(new ViewerError('serverError', 404))
  assert.deepEqual(error.values, [404])
  assert.match(format('en', error.key, ...error.values), /404/)
  setLanguage('ko')
  assert.match(t(error.key, ...error.values), /없습니다 \(404\)/)
  assert.equal(t('alive', 4, 5), '5명 중 4명 생존')
  assert.equal(playerLabel('Player 10', true), '플레이어 10')
  assert.equal(playerLabel('Actor 1', true), '이동 경로 1')
  assert.equal(playerLabel('Player 10', false), 'Player 10')
  assert.equal(playerLabel('Atlas', true), 'Atlas')
  assert.equal(phaseName('POST-PLANT'), '스파이크 설치됨')
  assert.equal(outcomeName('cancelled'), '취소')
  assert.equal(roundResult({ result: 'bomb_detonated' }), '폭발')
  assert.equal(roundResult({ result: 'detonate' }), '폭발')
  assert.equal(roundResult({ result: 'constructor' }), '결과 정보 없음')
  assert.equal(number(3900), '3,900')
  assert.equal(errorNotice(new Error('Invalid vrfview v1 bundle.')).key, 'bundleError')
  assert.deepEqual(errorNotice(new Error('sensitive exception')), { key: 'error', values: [] })
  setLanguage('en')
  assert.equal(phaseName('POST-PLANT'), 'Spike planted')
  assert.equal(roundResult({ result: 'defuse' }), 'Defuse')
  assert.equal(playerLabel('Player 3', true), 'Player 3')
  assert.equal(escapeHTML('x <i> & "a"'), 'x &lt;i&gt; &amp; &quot;a&quot;')
})

test('replay details translate extractor labels, outcomes and diagnostic counters before raw metadata', () => {
  const source = { source: 'vrfkit', build: '++Ares-Core+release-china-13.11', layers: { mapCursor: 'partial' }, counts: { mapCursor: 300 },
    diagnostics: { offMapCursor: 12, duplicateTimes: 3 }, extractors: {
      map_targeting: { status: 'ok', rows: 42 }, patch_geometry: { status: 'ok', rows: 7 }, armor: { status: 'requires checkpoints' },
      damage_events: { status: 'rejected' }, spike_interactions: { status: 'invalid' },
      blinds: { status: 'missing' }, lives: { status: 'unsupported' }, constructor: { status: 'unknown' },
    } }
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    const html = details(source).split('<pre>')[0]
    assert.ok(html.includes(t('chinaBuild', '13.11')))
    assert.ok(html.includes(t('reportGeometry')))
    for (const key of ['reportTitle', 'reportTargeting', 'reportCheckpoints', 'reportRejected', 'reportInvalid',
      'reportVersion', 'reportMissing', 'offMapCursor', 'duplicateTimes', 'mapCursor']) assert.ok(html.includes(t(key)))
    assert.ok(html.includes(t('reportReady') + ' · 42'))
    assert.doesNotMatch(html, /map_targeting|requires checkpoints|spike_interactions|constructor|offMapCursor/)
  }
})

test('coverage distinguishes producer, sampling, zero, unavailable and unknown layers in both languages', () => {
  const source = { source: 'vrfkit', layers: { ultReady: 'present', futureKey: 'partial', blind: 'empty', armor: 'unavailable' },
    counts: { ultReady: 1, blind: 0, futureKey: 8 }, diagnostics: { projectiles: 13, ultimateMarkers: 1 },
    notes: ['Main stream only.'], manifest: { packets: 3, frames: 2, replay_data_chunks: 1, decode_errors: 0 } }
  for (const lang of ['en', 'ko', 'en']) {
    setLanguage(lang)
    const visible = props => details({ ...source, ...props }).split('<pre>')[0]
    const html = visible()
    for (const key of ['directNative', 'readinessLayer', 'moreLayers', 'unreported', 'recordedProjectiles',
      'noProblems', 'ultimateMarkers', 'unavailable']) assert.ok(html.includes(t(key)), key)
    assert.ok(html.includes(t('empty') + ' · 0'))
    assert.ok(!html.includes(t('originalTimes')) && !html.includes(t('otherIssues')))
    assert.doesNotMatch(html, /futureKey|ultReady|Main stream only/)
    assert.match(details(source), /futureKey/)
    assert.ok(visible({ sampleHz: 0 }).includes(t('originalTimes')))
    assert.ok(visible({ sampleHz: 7.5 }).includes('7.5 Hz'))
    for (const [props, key] of [[{ projection: 'parquet' }, 'directParquet'], [{ projection: 'native' }, 'directNative'],
      [{ projection: 'enriched' }, 'enrichedParquet'], [{ source: 'valplay' }, 'directValplay'],
      [{ source: 'valplay', tables: { fields: 0 } }, 'pairedValplay'], [{ source: 'jsonl' }, 'directJSONL'],
      [{ source: 'futureMode' }, 'otherSource']]) assert.ok(visible(props).includes(t(key)), key)
  }
})

test('display defaults emphasize players, abilities and callouts before enabling overlays', () => {
  const defaults = defaultLayers()
  assert.deepEqual(Object.keys(defaults).sort(), [...Object.keys(displayOptions), 'heat'].sort())
  for (const key of ['players', 'ability', 'callouts', 'image', 'dead', 'spike']) assert.equal(defaults[key], true)
  for (const key of ['grid', 'guns', 'heat', 'height', 'labels', 'cones', 'shots', 'damage']) assert.equal(defaults[key], false)
  defaults.callouts = false
  assert.equal(defaultLayers().callouts, true)
})

test('labels avoid the viewport edges, reserved badges and each other', () => {
  const labels = new Labels(400, 320)
  labels.block(100, 110, 42)
  assert.ok(!labels.reserve([100, 110], 40, 14))
  assert.ok(!labels.reserve([3, 100], 20, 16))
  const displaced = labels.site([100, 110], 40, 14)
  assert.ok(displaced)
  assert.ok(!labels.reserve(displaced, 37, 14))
  assert.ok(labels.reserve([240, 150], 64, 18))
  assert.ok(!labels.reserve([280, 152], 46, 20))
  assert.ok(labels.reserve([300, 182], 62, 18))
  assert.equal(new Labels(32, 22).site([14, 12], 60, 24), undefined)
})

test('a late minimap fits its true world bounds without resetting a manual pan or zoom', () => {
  const area = imageBounds([0, -0.01, 0.005, 0, 0.25, 0.5])
  assert.deepEqual(area, { minX: -50, maxX: 50, minY: -50, maxY: 150 })
  const camera = new Camera({ minX: 0, minY: 0, maxX: 250, maxY: 350 })
  camera.fit(area)
  assert.deepEqual(camera.center, [0, 50])
  camera.center = [123, 234]
  camera.zoom = 2
  camera.fit()
  camera.fit(area)
  assert.equal(camera.zoom, 2)
  assert.deepEqual(camera.center, [123, 234])
  camera.reset()
  assert.deepEqual(camera.center, [0, 50])
  camera.fit()
  assert.deepEqual(camera.center, [125, 175])
})

test('evidence counts, extractor status and withheld facts are localized without revealing hidden results', () => {
  const source = { source:'vrfkit', layers:{wallPaths:'partial',matchEnd:'present'}, counts:{wallPaths:2,wallVertices:15,matchEnd:1},
    diagnostics:{review_wallPaths_Conflict:2,review_matchEnd_NoLink:1},extractors:{wall_paths:{status:'ok',rows:15}} }
  for (const lang of ['ko','en']) {
    setLanguage(lang)
    const html = details(source).split('<pre>')[0]
    for (const key of ['reportWalls','wallPaths','reviewPoints','matchEnd']) assert.ok(html.includes(t(key)))
    assert.ok(html.includes(t('reviewConflict',2)) && html.includes(t('reviewNoLink',1)))
    assert.ok(!html.includes(t('otherIssues')))
    assert.ok(!details(source,0,true).includes(t('matchEnd')))
    assert.ok(!details(source,0,true).includes('<pre>'))
  }
  setLanguage('en')
})
