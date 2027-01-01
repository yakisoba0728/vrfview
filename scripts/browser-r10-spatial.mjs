/** Synthetic review v1, using the real import worker, controls and 2D canvas. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { apply } from '../dist/geometry.js'
import { format } from '../dist/i18n.js'
import { synthetic } from '../tests/fixtures/review.mjs'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'

const sizes = [[320,480,2], [931,480,1], [1280,720,1.5], [1920,1080,1]]
const groups = ['deathSpots', 'lastSeen', 'forecasts', 'projectileRuns']
const work = mkdtempSync(join(tmpdir(), 'spatial-review-'))
const data = synthetic()
for (const { samples } of data.tracks) {
  for (const t of [1000, 1500, 2000, 2600]) samples.push(t, ...samples.slice(1, 6))
}
const tag = '<b data-evidence-canary>test</b>'
data.players[2].label = tag
data.provenance.layers = { deathSpots: 'partial', lastSeen: 'present', forecasts: 'present', projectileRuns: 'present' }
data.provenance.counts = { deathSpots: 2, spottedTargets: 2, lastSeen: 1, forecasts: 1, forecastPoints: 3, projectileRuns: 1 }

// Wrap the already-loaded module in the test target. No hooks are shipped with the app.
async function traceCanvas() {
  const { EvidenceLayer } = await import('./review/overlay.js')
  const draw = EvidenceLayer.prototype.draw
  EvidenceLayer.prototype.draw = function(board, frame, matrix, passes) {
    const { ctx } = board, original = {}, calls = []
    let path
    for (const key of ['beginPath', 'moveTo', 'lineTo', 'closePath', 'rect', 'arc', 'fill', 'stroke']) {
      const method = original[key] = ctx[key]
      ctx[key] = function(...args) {
        if (key === 'beginPath') path = []
        else if (key === 'fill' || key === 'stroke') {
          calls.push({ path, dash: this.getLineDash(), tint: key === 'fill' ? this.fillStyle : this.strokeStyle })
        } else path.push([key, ...args])
        return method.apply(this, args)
      }
    }
    try {
      draw.call(this, board, frame, matrix, passes)
      window.ink = { calls, matrix, t: frame.t, family: this.selected?.family, focus: this.inspected?.q }
      window.frameSource = { board, frame }
    } finally { Object.assign(ctx, original) }
  }
}

/** Compare actual frame pixels against the same core with all labels replaced and review removed. */
async function cleanFrame() {
  const { board, frame } = window.frameSource
  const { paintFrame } = await import('./coaching/frame-export.js')
  const { framePath } = await import('./coaching/filter.js')
  const { Replay } = await import('./playback.js')
  const { review, ...core } = board.replay.data
  core.players = core.players.map(p => ({ ...p, label: 'Token ' + p.id }))
  const plain = new Replay(core)
  const pixels = (replay, snapshot, selected) => {
    const canvas = document.createElement('canvas')
    const result = paintFrame(canvas, board.camera, replay, snapshot, {}, board.hideResults, selected)
    if (!result?.count || result.path) throw Error('unexpected exported marks')
    const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    return new Uint32Array(image.data.buffer)
  }
  const chosen = framePath(board, frame, board.evidence.selected)
  const actual = pixels(board.replay, frame, chosen), expected = pixels(plain, plain.frame(frame.t))
  return !!review && !chosen && actual.length === expected.length && actual.every((v, i) => v === expected[i])
}

function layout() {
  const $ = selector => document.querySelector(selector)
  const faults = []
  for (const selector of ['body', '#inspector', '#evidence-panel', '#evidence-selection', '#evidence-records']) {
    const node = $(selector)
    if (node.scrollWidth > node.clientWidth + 1) faults.push(selector + ' overflow')
  }
  const box = $('#board').getBoundingClientRect(), panel = $('#inspector').getBoundingClientRect()
  if (Math.min(box.bottom, panel.bottom) > Math.max(box.top, panel.top) + .5 &&
    Math.min(box.right, panel.right) > Math.max(box.left, panel.left) + .5) faults.push('map overlap')
  if (!box.width || !box.height || box.top < 0 || box.bottom > innerHeight + .5) faults.push('map bounds')
  const picker = $('#evidence-family'), r = picker.getBoundingClientRect()
  if (r.height < 44 || document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== picker) faults.push('picker')
  const chosen = $('#evidence-chosen')
  if (!$('#evidence-selection').hidden) {
    const line = chosen.getClientRects()[0]
    if (!line || document.elementFromPoint(line.x + line.width / 2, line.y + line.height / 2) !== chosen)
      faults.push('selected description obscured')
    if (document.activeElement !== chosen) faults.push('selection focus')
  }
  for (const control of document.querySelectorAll('#evidence-panel button')) {
    const b = control.getBoundingClientRect()
    if (b.width && (b.width < 44 || b.height < 44)) faults.push('touch target')
  }
  return faults
}

function coloredPixels(tint) {
  const canvas = document.getElementById('board')
  const [x, y] = window.ink.focus, size = Math.ceil(28 * devicePixelRatio)
  const image = canvas.getContext('2d').getImageData(Math.round(x * devicePixelRatio) - size,
    Math.round(y * devicePixelRatio) - size, size * 2, size * 2)
  const rgb = tint.slice(1).match(/../g).map(v => parseInt(v, 16))
  let count = 0
  for (let i = 0; i < image.data.length; i += 4) {
    if (rgb.every((component, j) => Math.abs(component - image.data[i + j]) < 10)) count++
  }
  return count
}

const matches = (q, expected) => q && Math.hypot(q[0] - expected[0], q[1] - expected[1]) < .01
const family = '#evidence-family'
const first = '#evidence-records [data-record="0"]'

async function exercise(client, host) {
  const { evaluate: js, send, settled } = client
  const { check, resize, tick, file, select, click, pointerClick, key } = controls(client)
  const text = id => js('document.getElementById(' + JSON.stringify(id) + ').textContent')
  const seek = async t => {
    await js(`{ const s = document.getElementById("seek"); s.value = ${t}; s.dispatchEvent(new Event("input")) }`)
    await tick()
    assert.equal(await js('ink.t'), t)
  }
  const load = async (doc, name, gzip = false) => {
    const bytes = JSON.stringify({ ...doc, map: { name } }), path = join(work, name + (gzip ? '.json.gz' : '.json'))
    writeFileSync(path, gzip ? gzipSync(bytes) : bytes)
    await file('#file', [path])
    await check('document.getElementById("map-name").textContent===' + JSON.stringify(name))
    await settled()
    await tick()
  }
  const open = async () => {
    await pointerClick('#map-settings')
    await pointerClick('#evidence')
  }
  await resize(1280, 720)
  await send('Page.navigate', { url: host.base + '/?assets=off&lang=en' })
  await check('document.getElementById("round-number")?.textContent==="R11"')
  const { review, ...ordinary } = synthetic()
  assert.ok(review)
  await load(ordinary, 'Ordinary')
  const lazy = ['index', 'spatial', 'observations', 'overlay', 'spatial-overlay', 'view', 'panel']
  for (const module of lazy) assert.ok(!host.requests.includes('review/' + module + '.js'), 'cold ' + module)
  await load(data, 'Spatial', true)
  for (const module of lazy) assert.ok(host.requests.includes('review/' + module + '.js'), 'deferred ' + module)
  await js('(' + traceCanvas + ')()')
  await open()

  for (const lang of ['en', 'ko']) {
    const tr = (key, ...args) => format(lang, key, ...args)
    if (lang === 'ko') await pointerClick('#language')
    assert.equal(await text('panel-title'), tr('evidence'))
    for (const group of groups) {
      assert.equal(await js('document.querySelector("#evidence-family option[value=' + group + ']").textContent'), tr(group))
    }
    for (const [w, h, dpr] of sizes) {
      await resize(w, h, dpr)
      const contrast = w === 320 || w === 1920
      if (contrast !== await js('document.getElementById("side-contrast").checked')) await click('#side-contrast')
      const neutral = contrast ? '#ecf1f6' : '#c1cfdf', defend = contrast ? '#71b8ff' : '#50dfdb'
      for (const group of groups) {
        const row = data.review[group][0], at = row.targets?.[0].at ?? row.at ?? row.path?.[0].at ?? row.samples[0].slice(1)
        const where = [lang, w, group].join(' ')
        await select(family, group)
        assert.ok((await text('evidence-coverage')).includes(tr(group === 'deathSpots' ? 'limited' : 'present')), where)
        assert.deepEqual(await js('(' + layout + ')()'), [], where)
        await pointerClick(first)
        const ink = await js('window.ink')
        assert.equal(ink.family, group, where)
        assert.equal(ink.t, row.t, where)
        assert.ok(matches(ink.focus, apply(ink.matrix, at[0], at[1])), where + ' map selection')
        assert.ok((await text('evidence-chosen')).includes(tr(group)), where)
        assert.ok(await js('document.querySelector("[data-record]").ariaPressed==="true" && document.getElementById("path-to-frame").hidden'))
        assert.deepEqual(await js('(' + layout + ')()'), [], where + ' selected')
        const tint = group === 'deathSpots' || group === 'lastSeen' ? defend : neutral
        const strokes = ink.calls.filter(c => c.tint === tint)
        const has = op => strokes.some(s => s.path.some(([k]) => k === op))
        if (group === 'deathSpots') {
          assert.ok(has('closePath') && has('arc'), where + ' ringed diamond')
          assert.ok((await text('evidence-chosen')).includes(tag))
          assert.ok(!await js('document.querySelector("[data-evidence-canary]") !== null'))
        } else if (group === 'lastSeen') {
          assert.ok(has('lineTo') && has('arc'), where + ' chevron and pin')
          assert.ok((await text('evidence-chosen')).includes(tr('facingAngle', 90)))
          assert.ok(await js('document.getElementById("evidence-navigation").hidden'))
        } else if (group === 'forecasts') {
          assert.ok(has('rect') && strokes.some(s => s.dash.length && s.path.some(([k]) => k === 'lineTo')), where + ' square and dashes')
        } else {
          assert.ok(has('arc') && strokes.every(s => !s.dash.length), where + ' solid dot')
        }
        assert.ok(await js('(' + coloredPixels + ')("' + tint + '")') > 0, where + ' visible pixels')
        if (w === 1280) {
          assert.ok(await js('(' + cleanFrame + ')()'), where + ' clean export matches core')
          await pointerClick('#inspect')
          // The first click imports the inspection controller asynchronously.
          await check('document.getElementById("inspect").ariaExpanded === "true" && document.getElementById("inspect-list")?.options.length > 0')
          const label = await js('document.getElementById("inspect-list").options[0].textContent')
          assert.ok(label.includes(group === 'deathSpots' ? tag : tr(group)), where + ' keyboard inspection')
          assert.ok(!await js('!!document.querySelector("[data-evidence-canary]")'))
          await key('Escape')
        }
      }
    }
    await select(family, 'transfers')
    assert.ok((await text('evidence-records')).includes(tr('pickupConfirmedAt', '0:00.012')))
    await resize(1280, 720)
    await select(family, 'deathSpots')
    await pointerClick(first)
    await pointerClick('#point-next')
    assert.equal(await js('ink.t'), 1000)
    assert.ok((await text('evidence-position')).includes('410 / -180 / 0'))
    await pointerClick('#evidence-points')
    assert.ok(await js('!ink.focus && !ink.calls.some(c=>c.path.some(([op])=>op==="closePath"))'))
    await pointerClick('#evidence-points')
    await pointerClick('#evidence-records [data-record="1"]')
    assert.ok(await js('!ink.focus && !ink.calls.some(c=>c.path.some(([op])=>op==="closePath")) && document.getElementById("evidence-vertex").hidden'))
    assert.ok((await text('evidence-chosen')).includes(tr('noTargets')))
    await select(family, 'forecasts')
    await js('document.querySelector("[data-record]").focus()')
    await key('Enter')
    await key('Tab')
    assert.equal(await js('document.activeElement.id'), 'point-next')
    await key('Enter')
    assert.equal(await js('ink.t'), 2000, 'plan navigation must not seek to a future tick')
    assert.ok((await text('evidence-position')).includes(tr('planOffset', '0.00001')))
    await pointerClick('#evidence-paths')
    assert.ok(await js('!ink.focus && !ink.calls.some(c=>c.dash.length)'))
    await pointerClick('#evidence-paths')
    await seek(1999)
    assert.ok(await js('!ink.focus && !ink.calls.some(c=>c.dash.length)'))
    await seek(2000)
    assert.ok(await js('ink.calls.some(c=>c.dash.length)'))
    await select(family, 'projectileRuns')
    await pointerClick(first)
    await pointerClick('#point-next')
    assert.equal(await js('ink.t'), 2700)
    await pointerClick('#point-next')
    assert.equal(await js('ink.t'), 2800)
    assert.ok(await js('document.getElementById("point-next").disabled'))
    assert.equal(await js('document.activeElement.id'), 'point-previous')
    await pointerClick('#point-previous')
    assert.equal(await js('ink.t'), 2700)
    await pointerClick('[data-panel="layers"]')
    await pointerClick('#hide-results')
    await pointerClick('#layers-panel [data-panel="evidence"]')
    for (const group of groups) {
      const { t } = data.review[group][0]
      await select(family, group)
      await seek(t - 1)
      assert.equal(await text('evidence-coverage'), '')
      assert.equal(await text('evidence-records'), '')
      assert.ok(!await js('!!document.querySelector("#provenance pre")'))
      await seek(t)
      assert.ok((await text('evidence-records')).includes(tr(group)))
      if (group === 'projectileRuns') {
        assert.ok((await text('evidence-records')).includes(tr('pathMeasure', 1)))
        await pointerClick(first)
        assert.ok(await js('document.getElementById("point-next").disabled'), 'hidden future sample')
        await seek(2650)
        const ink = await js('window.ink')
        const head = apply(ink.matrix, 125, 160)
        const line = ink.calls.find(c => c.tint === '#ecf1f6' && c.path.some(([op]) => op === 'lineTo'))
        assert.ok(line && line.dash.length === 0 && line.path.length === 2)
        assert.ok(matches(line.path[1].slice(1), head))
        assert.ok(ink.calls.some(c => c.path.some(([op, x, y]) => op === 'arc' && matches([x,y], head))))
        assert.ok((await text('evidence-records')).includes(tr('pathMeasure', 1)))
        await seek(2800)
        assert.ok((await text('evidence-records')).includes(tr('pathMeasure', 3)))
        await seek(2801)
        assert.ok(await js('!ink.calls.some(c=>c.tint==="#ecf1f6")'), 'no measured head after the last sample')
      }
      await pointerClick(first)
      assert.equal(await js('ink.t'), t)
      await js(`{
        const s=document.getElementById("seek");s.value=${t - 1};s.dispatchEvent(new Event("input"))
        if (["evidence-chosen","evidence-position","evidence-records","evidence-caption"].some(id=>
          document.getElementById(id).textContent)) throw Error("stale evidence on rewind")
      }`)
      await tick()
      assert.ok(await js('!ink.focus && !ink.family'))
      assert.equal(await text('evidence-records'), '')
    }
    await pointerClick('[data-panel="layers"]')
    await pointerClick('#hide-results')
    await pointerClick('#layers-panel [data-panel="evidence"]')
    await select(family, 'lastSeen')
    await pointerClick(first)
    await pointerClick('#zoom-in')
    assert.equal(await js('ink.family'), 'lastSeen')
    assert.ok((await text('evidence-chosen')).includes(tr('facingAngle', 90)))
    await pointerClick('#reset')
  }
  const partial = synthetic()
  delete partial.review.lastSeen
  partial.review.forecasts = []
  partial.review.deathSpots[1].unrecognized = 'untrusted-marker'
  partial.review.projectileRuns[0].samples[0] = [2600, 50000, -80000, 0]
  partial.provenance.layers = { deathSpots: 'present', lastSeen: 'unavailable', forecasts: 'empty', projectileRuns: 'partial' }
  await load(partial, 'Partial')
  await open()
  assert.ok((await text('evidence-issues')).includes(format('ko', 'reviewInvalid')))
  for (const [key, status] of [['deathSpots','limited'], ['lastSeen','unavailable'], ['forecasts','empty'], ['projectileRuns','limited']]) {
    await select(family, key)
    assert.ok((await text('evidence-coverage')).includes(format('ko', status)))
    assert.equal(!!await text('evidence-records'), key === 'projectileRuns')
  }
  assert.ok(await js('!document.body.textContent.includes("untrusted-marker")'))
  await pointerClick(first)
  assert.ok(await js(`(() => {
    const { width, height } = document.getElementById('board').getBoundingClientRect()
    return Math.hypot(ink.focus[0] - width / 2, ink.focus[1] - height / 2) < 1
  })()`), 'an off-map selection comes into view')
  await load(ordinary, 'Restored')
  assert.ok(await js('document.getElementById("evidence").hidden && !document.querySelector("#evidence-panel [data-record]")'))
  await settled()
}

const host = await site()
let client
try {
  client = await guard(join(work, 'profile'), host)
  await exercise(client, host)
  assert.deepEqual(host.faults, [])
  console.log('Spatial review passed in EN and KO at four sizes with no external requests or page errors')
} finally {
  await client?.close()
  host.server.close()
  rmSync(work, { recursive: true, force: true })
}
