/** Exercise the production viewer with generated recordings. Monitor page and worker requests via CDP. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { synthetic } from '../tests/fixtures/review.mjs'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'
import { Camera, boundsOf, apply } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'
import { format } from '../dist/i18n.js'

const sizes = [[320, 480], [931, 480], [1280, 720], [1920, 1080]]
const work = mkdtempSync(join(tmpdir(), 'r9-viewer-'))
let counter = 0
function fixture(data) {
  const path = join(work, 'generated-' + ++counter + '.json.gz')
  writeFileSync(path, gzipSync(JSON.stringify(data)))
  return path
}

function drill() {
  const players = [1, 2, 3, 4].map(id => ({ id, team: id < 3 ? 'Red' : 'Blue', label: 'Player ' + id, agent: null }))
  players[0].label = '<b data-probe>1 & 2</b>'
  const rounds = Array.from({ length: 18 }, (_, i) => {
    const start = i * 12000
    return { number: i + 1, start, live: start + 100, post: start + 11000, end: start + 12000,
      winner: 'Red', attack: 'Red', result: 'elimination' }
  })
  const events = rounds.flatMap(({ start }) => [
    { t: start + 1000, kind: 'kill', p: 1, target: 3, at: [95, 95, 0] },
  ])
  const tracks = players.map(({ id: p }) => ({ p, samples: rounds.flatMap(({ start }) =>
    [0, 1000, 1500, 2000].flatMap(dt => [start + dt, p === 4 ? (dt ? 2000 : 1235) : 95, 95, 0, 0, 0])) }))
  const states = rounds.flatMap(({ start }) => players.map(({ id: p }) => ({ t: start, p, credits: 0 })))
  return { format: 'vrfview', version: 1, map: { name: 'Drill' }, players, rounds, events, tracks, states,
    provenance: { source: 'fixture', redacted: false, build: null, vrfkitVersion: null, layers: { kill: 'present', movement: 'present' },
      notes: [], counts: {}, diagnostics: {}, manifest: {} } }
}

function actions(client, lang) {
  const { evaluate: js, send } = client
  const c = controls(client)
  const field = (id, prop) => js(c.node('#' + id) + '.' + prop)
  const text = id => field(id, 'textContent')
  const value = id => field(id, 'value')
  const ready = () => c.check('!document.getElementById("review-export").disabled')
  async function load(data) {
    await c.file('#file', [fixture(data)])
    await c.check('document.getElementById("map-name").textContent === ' + JSON.stringify(data.map.name) +
      ' && document.getElementById("workspace").ariaBusy !== "true"')
    await client.settled()
    await c.tick()
  }
  async function seekTime(time) {
    await js('{const s=document.getElementById("seek");s.value=' + time + ';s.dispatchEvent(new Event("input"))}')
    await c.tick()
  }
  return { ...c, js, send, lang, t: (k, ...args) => format(lang, k, ...args), load, field, value, text, ready, seekTime }
}

async function privacy({ load, resize, click, select, ready, js, text, value, t, key, tick }) {
  await resize(1280, 720)
  const data = drill()
  await load(data)
  await click('#map-settings')
  await click('#review')
  await ready()
  await select('#review-page', 'economy')
  assert.ok((await text('review-series')).includes(data.players[0].label))
  assert.equal(await js('document.querySelector("#review-series [data-page]").getAttribute("aria-label")'), t('reviewPrevious'))
  await click('#review-series [data-page="1"]')
  assert.ok(await js('document.activeElement.matches("#review-series [data-page]:enabled")'))
  await select('#review-page', 'fights')
  await click('#review-series [data-kill="0"]')
  assert.equal(await value('seek'), '1000')
  assert.ok((await text('review-fight')).includes(data.players[0].label))
  assert.ok(await js('!document.querySelector("[data-probe]")'))
  await key('Escape')
  await click('#language')
  await js('window.dispatchEvent(new Event("online"))')
  await click('#language')
  await tick()
  assert.ok(await js('!document.getElementById("assets").checked'))
}

async function mapClicks({ js, load, click, select, ready, seekTime, rect, clickAt, touch, value, text, t, key, check }) {
  const data = drill()
  data.map.name = 'Overlaps'
  await load(data)
  await click('#map-settings')
  await click('#review')
  await select('#review-mode', 'positions')
  await click('#review-apply')
  await ready()
  await seekTime(1500)
  const camera = new Camera(boundsOf(new Replay(data))), area = await rect('#board')
  camera.width = area.width
  camera.height = area.height
  const point = x => {
    const [u, v] = apply(camera.matrix, x, 95)
    return [area.x + u, area.y + v]
  }
  const shared = async press => {
    await press(...point(95))
    assert.equal(await value('seek'), '1500')
    assert.deepEqual(await js('["player","kill","cell"].map(k=>document.querySelectorAll("#player-choices [data-"+k+"]").length)'), [2, 1, 1])
    assert.equal(await js('document.querySelector("[data-cell]").textContent'), t('firstInCell'))
  }
  await shared(clickAt)
  await key('Escape')
  assert.equal(await js('document.activeElement.id'), 'board')
  await shared(touch)
  await click('#player-choices [data-player="2"]')
  assert.equal(await value('seek'), '1500')
  assert.ok((await text('following')).includes('2'))
  await click('#reset')
  await shared(clickAt)
  await click('#player-choices [data-kill]')
  assert.equal(await value('seek'), '1000')
  await ready()
  await seekTime(1500)
  await shared(clickAt)
  await js('window.staleChoice=document.querySelector("[data-cell]")')
  await select('#review-mode', 'kills')
  await click('#review-apply')
  await ready()
  await check('document.getElementById("player-choices").hidden')
  await js('staleChoice.click();delete window.staleChoice')
  assert.equal(await value('seek'), '1500')
  await select('#review-mode', 'positions')
  await click('#review-apply')
  await ready()
  await shared(touch)
  await click('#player-choices [data-cell]')
  assert.equal(await value('seek'), '0')
  await ready()
  await seekTime(1500)
  await clickAt(...point(1045))
  assert.equal(await value('seek'), '1500', 'a smoothed fringe has no records')
  await clickAt(...point(1235))
  assert.equal(await value('seek'), '0', 'an unoccupied, recorded cell seeks immediately')
}

function wallDrill() {
  const data = synthetic()
  for (const track of data.tracks) for (const time of [100, 110, 220]) track.samples.push(time, ...track.samples.slice(1, 6))
  return data
}

async function presets({ load, js, click, select, ready, value, field, seekTime }) {
  await load(wallDrill())
  const checks = () => js('[...document.querySelectorAll("[data-layer],#evidence-panel input")].map(e=>e.checked)')
  const before = await checks()
  assert.ok(await js('[...document.querySelectorAll("#evidence-panel input")].every(e=>e.checked)'))
  await js(`{
    const ctx=document.getElementById('board').getContext('2d'), stroke=ctx.stroke, fill=ctx.fillRect
    window.wallCount=0
    ctx.fillRect=function(x,y,w,h) {
      if (x===0&&y===0&&w>200&&h>100) window.wallCount=0
      return fill.apply(this,arguments)
    }
    ctx.stroke=function() {
      if (['#a7e7ff','#8cffaa'].includes(ctx.strokeStyle)) window.wallCount++
      return stroke.apply(this,arguments)
    }
    window.endWallCheck=()=>{ctx.stroke=stroke;ctx.fillRect=fill}
  }`)
  await seekTime(220)
  assert.ok(await js('wallCount > 0'))
  await click('#map-settings')
  await click('#evidence')
  await click('#evidence-paths')
  assert.equal(await field('custom-preset', 'hidden'), false)
  await click('[data-panel="layers"]')
  await js('window.wallCount=0')
  await click('#watch')
  assert.deepEqual(await checks(), before)
  assert.ok(await js('wallCount > 0'))
  await js('endWallCheck()')
  const data = drill()
  data.map.name = 'Presets'
  await load(data)
  await click('#map-settings')
  await click('#review')
  await select('#review-round', 'range')
  await select('#review-from', '2')
  await select('#review-to', '5')
  await select('#review-mode', 'deaths')
  await click('#review-apply')
  await ready()
  await select('#review-page', 'summary')
  await click('#review-pin')
  await click('[data-panel="layers"]')
  for (const mode of ['watch', 'analyze', 'watch']) {
    await click('#' + mode)
    assert.equal(await field('review-unpin', 'disabled'), false)
    assert.deepEqual(await Promise.all(['review-from', 'review-to', 'review-mode'].map(value)), ['2','5','deaths'])
    assert.ok(await field('heat-on', 'checked'))
  }
  await click('#defaults')
  await ready()
  assert.ok(await field('review-unpin', 'disabled'))
  assert.equal(await value('review-round'), 'all')
  assert.equal(await field('heat-on', 'checked'), false)
  await click('#hide-results')
  await seekTime(11000)
  await ready()
  await click('#review-pin')
  assert.equal(await field('review-unpin', 'disabled'), false)
  await seekTime(10999)
  assert.ok(await field('review-unpin', 'disabled'))
  await click('#defaults')
}

async function suite(client, host, lang) {
  const a = actions(client, lang)
  const { send, check, resize, js } = a
  await send('Page.navigate', { url: host.base + '/?assets=off&lang=' + lang })
  await check('document.getElementById("round-number")?.textContent==="R11"')
  assert.equal(await js('document.documentElement.lang'), lang)
  for (const [w, h] of sizes) {
    await resize(w, h)
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'))
  }
  await privacy(a)
  await mapClicks(a)
  await presets(a)
  await client.settled()
  assert.ok(client.control.started > 0)
  assert.deepEqual(host.faults, [], 'No third-party requests, sockets or page errors under ?assets=off')
  console.log(lang, 'coaching checks passed at', sizes.length, 'sizes, zero external requests')
}

const host = await site()
let client
try {
  client = await guard(join(work, 'profile'), host)
  for (const lang of ['en', 'ko']) await suite(client, host, lang)
} finally {
  await client?.close()
  host.server.close()
  rmSync(work, { recursive: true, force: true })
}
