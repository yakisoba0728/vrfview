/** Exercise the production viewer through public controls with a synthetic v1 file. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { controls, viewerServer } from './browser-tools.mjs'
import { chromium } from './chrome.mjs'
import { format } from '../dist/i18n.js'
import { Camera, boundsOf, apply } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'
import { computeCoachingSnapshot } from '../dist/coaching/index.js'

function scenario() {
  const players = [1, 2, 3, 4].map(id => ({ id, agent: null, team: id < 3 ? 'Red' : 'Blue', label: 'Player ' + id }))
  const rounds = Array.from({ length: 18 }, (_, i) => {
    const start = 10000 * i
    return { number: i + 1, sourceNumber: i, start, live: start + 100, post: start + 9000, end: start + 10000,
      attack: i < 9 ? 'Red' : 'Blue', winner: i % 3 ? 'Blue' : 'Red', result: 'elimination',
      loadouts: players.map(({ id: p }) => ({ p, primary: null, sidearm: 'Classic', armorType: null })) }
  })
  const events = rounds.flatMap(({ start }) => [
    { t: start + 200, kind: 'smoke', at: [95, 95, 0], p: 1, radius: 250, end: start + 4200 },
    { t: start + 300, kind: 'smoke', at: [95, 95, 0], p: 2, radius: 220, end: start + 3200 },
    { t: start + 1000, kind: 'kill', p: 1, target: 3, at: [475, 95, 0] },
    { t: start + 2200, kind: 'kill', p: 4, target: 1 },
  ])
  const states = rounds.flatMap(({ start }) => players.map(({ id: p }) =>
    ({ t: start, p, credits: p === 1 ? 0 : 100, ult: 0, ultReady: false })))
  const tracks = players.map(({ id: p }) => ({ p, samples: rounds.flatMap(({ start, number }) =>
    [0, 1000, 2200].filter(dt => !(p === 3 && number === 2 && dt === 1000)).flatMap(dt =>
      [start + dt, (p - 1) * 190 + 95, 95, 0, 45, 0])) }))
  return { format: 'vrfview', version: 1, players, rounds, states, events, tracks, map: { name: 'Practice · Long description' },
    provenance: { source: 'fixture', build: null, vrfkitVersion: null, redacted: true, notes: [],
      layers: { players: 'present', kill: 'present', plant: 'empty' }, counts: {}, diagnostics: {}, manifest: {} } }
}

function layout() {
  const $ = selector => document.querySelector(selector)
  const box = selector => $(selector).getBoundingClientRect()
  const faults = []
  for (const group of [['.identity', '.scoreboard', '.actions'], ['.score.attack', '.clock', '.score.defend'],
    ['header', '#board', '#inspector', 'footer'], ['#transport', '.track-wrap', '#jump-controls', '.dock']]) {
    for (const [i, key] of group.entries()) {
      const r = box(key)
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) faults.push(key + ' bounds')
      for (const other of group.slice(i + 1)) {
        const b = box(other)
        if (Math.min(r.right, b.right) > Math.max(r.left, b.left) + 0.5 &&
          Math.min(r.bottom, b.bottom) > Math.max(r.top, b.top) + 0.5) faults.push(key + ' overlaps ' + other)
      }
    }
  }
  for (const s of ['body', '#review-panel', '#inspector', '.match', '.scoreboard', '.actions']) {
    if ($(s).scrollWidth > $(s).clientWidth + 1) faults.push(s + ' overflow')
  }
  for (const n of document.querySelectorAll('#review-panel :is(button,select,summary)')) {
    const r = n.getBoundingClientRect()
    if (r.width && (r.width < 43.99 || r.height < 43.99)) faults.push('target ' + (n.id || n.tagName))
  }
  return faults
}

async function coaching(client, base, work, lang, prefix, data) {
  const { send, evaluate: js } = client
  const { check, tick, key, file, resize, pointerClick: click, clickAt, select, rect } = controls(client)
  const text = id => js(`document.getElementById("${id}").textContent`)
  const ready = () => check('!document.getElementById("review-export").disabled')
  const seek = async t => {
    await js(`{ const s = document.querySelector('#seek'); s.value=${t}; s.dispatchEvent(new Event('input')) }`)
    await tick()
  }
  const position = () => js('Number(document.querySelector("#seek").value)')
  await resize(1500, 920)
  await send('Page.navigate', { url: base + prefix + '?assets=off&lang=' + lang })
  await check('document.getElementById("round-number")?.textContent==="R11"')
  const input = join(work, 'fixture.json.gz')
  writeFileSync(input, gzipSync(JSON.stringify(data)))
  await file('#file', [input])
  await check('document.querySelector("#map-name")?.textContent.startsWith("Practice")')
  await click('#map-settings')
  await click('#review')
  await ready()
  assert.equal(await text('panel-title'), format(lang, 'review'))
  const verify = async (page, width, height) => {
    const faults = await js('(' + layout.toString() + ')()')
    assert.deepEqual(faults, [], [lang, width, height, page, ...faults].join(' '))
  }
  for (const [w, h, dpr] of [[320,480,3],[390,844,2],[844,390,1],[931,480,1],[1280,720,1.5],[1500,920,1]]) {
    await resize(w, h, dpr)
    for (const page of ['scope','summary','economy','fights']) {
      await select('#review-page', page)
      await verify(page, w, h)
    }
  }
  await select('#review-page','economy')
  assert.equal(await js('document.querySelectorAll("#review-series tbody tr").length'), 16)
  assert.ok((await text('review-series')).includes(format(lang, 'credits') + ' · 0'))
  await click('#review-series [data-page="1"]')
  assert.equal(await js('document.querySelectorAll("#review-series tbody tr").length'), 2)
  await select('#review-page','scope')
  await select('#review-mode','coverage')
  await click('#review-apply')
  await ready()
  await tick()
  const legend = await js('document.getElementById("heat-legend").getAttribute("aria-label")')
  assert.ok(legend.includes(format(lang,'reviewCoverage')))
  const replay = new Replay(data), camera = new Camera(boundsOf(replay)), area = await rect('#board')
  camera.width = area.width
  camera.height = area.height
  const [x,y] = apply(camera.matrix, 95, 95)
  await clickAt(area.x+x, area.y+y)
  assert.equal(await position(), 200)
  assert.equal(await text('review-cell'), format(lang, 'coveredCell', 18))
  await select('#review-team','Red')
  await select('#review-side','attack')
  await select('#review-player','1')
  await select('#review-mode','first')
  await click('#review-apply')
  await ready()
  assert.ok((await text('review-caption')).includes(format(lang,'selectedRounds',9)))
  await select('#review-page','summary')
  await click('#review-pin')
  await select('#review-page','scope')
  await select('#review-round','range')
  await select('#review-from','1')
  await select('#review-to','3')
  await click('#review-apply')
  await ready()
  await select('#review-page','summary')
  assert.ok((await text('review-metrics')).includes(format(lang,'reviewDelta','0')))
  const saved = await js(`(async()=>{
    let result
    const old=URL.createObjectURL
    URL.createObjectURL=blob=>{result=blob;return old(blob)}
    const click=HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click=function(){}
    try {document.getElementById('review-export').click();return JSON.parse(await result.text())}
    finally { URL.createObjectURL=old; HTMLAnchorElement.prototype.click=click }
  })()`)
  const expected = computeCoachingSnapshot(replay, {rounds:[1,2,3],team:'Red',side:'attack',playerIds:[1]}).exportObject
  assert.deepEqual(saved, JSON.parse(JSON.stringify(expected)))
  await select('#review-page','scope')
  await click('#review-clear')
  await ready()
  await select('#review-page','fights')
  await click('#review-series button[data-kill="0"]')
  assert.equal(await position(),1000)
  assert.ok((await text('review-fight')).includes(format(lang,'reviewBearing','-45')))
  await click('#review-fight [data-preroll]')
  await check('document.querySelector("#seek").value === "1000" && !document.getElementById("spotlight").hidden')
  await ready()
  await click('#review-series button[data-kill="1"]')
  assert.equal(await position(),2200)
  await key('Escape')
  assert.equal(await js('document.activeElement.id'), 'map-settings')
  await click('[data-panel="layers"]')
  await click('#hide-results')
  await click('#map-settings')
  await click('#review')
  await ready()
  assert.ok((await text('review-caption')).includes(format(lang,'noMatchingRounds')))
  await seek(9000)
  await ready()
  assert.ok((await text('review-caption')).includes(format(lang,'selectedRounds',1)))
  await select('#review-page','summary')
  await click('#review-pin')
  const removed = await js(`(()=>{
    const s = document.querySelector('#seek')
    for(const v of [8999,9050,8998]){s.value=v;s.dispatchEvent(new Event('input'))}
    return document.getElementById('review-export').disabled && !document.getElementById('review-metrics').textContent &&
      !document.getElementById('heat-count').textContent && !document.getElementById('heat-legend').hasAttribute('aria-label')
  })()`)
  assert.ok(removed)
  await ready()
  assert.ok((await text('review-caption')).includes(format(lang,'noMatchingRounds')))
  assert.ok(await js('document.getElementById("review-unpin").disabled'))
  await js(`{document.getElementById('review-apply').click();document.getElementById('demo').click();window.dispatchEvent(new Event('online'))}`)
  await check('document.getElementById("round-number").textContent==="R11"')
  await ready()
  assert.equal(await js('document.querySelector("#review-player").value'), 'all')
  assert.ok(await js('document.querySelector("#heat-legend").hidden'))
}

const work = mkdtempSync(join(tmpdir(), 'viewer-analysis-'))
const { server, base } = await viewerServer()
let client
try {
  client = await chromium(join(work, 'profile'))
  const faults = []
  client.on('Runtime.exceptionThrown', () => faults.push('uncaught exception'))
  client.on('Runtime.consoleAPICalled', e => { if (e.type === 'error') faults.push('console.error') })
  client.on('Log.entryAdded', e => { if (e.entry.level === 'error') faults.push('error log') })
  client.on('Network.requestWillBeSent', ({request})=>{
    if (/^https?:/.test(request.url) && (new URL(request.url).origin !== base || request.method !== 'GET')) faults.push('unexpected request')
  })
  for (const domain of ['Page','Runtime','Log','DOM','Network']) await client.send(domain + '.enable')
  for (const [lang,prefix] of [['en','/'], ['ko','/vrfview/']]) {
    await coaching(client,base,work,lang,prefix,scenario())
    assert.deepEqual(faults, [])
    console.log(lang, 'coaching, 6 layouts, generation, export, spoiler limits and private playback passed')
  }
} finally {
  await client?.close()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
