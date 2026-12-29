/** Exercise the production viewer with generated recordings. Monitor page and worker requests via CDP. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'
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
    [0, 1000, 1500, 2000].flatMap(dt => [start + dt, p === 4 ? 2000 : 95, 95, 0, 0, 0])) }))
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
