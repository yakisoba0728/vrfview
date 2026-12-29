/** Exercise the production viewer with generated recordings. Monitor page and worker requests via CDP. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { synthetic } from '../tests/fixtures/review.mjs'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'
import { until } from './chrome.mjs'
import { Camera, boundsOf, apply } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'
import { rawMessages } from '../dist/wasm-drop/messages.js'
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
  const visible = (selector, container) => js(`(()=>{
    const el=${c.node(selector)}, box=${c.node(container)}.getBoundingClientRect(), r=el.getBoundingClientRect()
    return r.height>=44 && r.width>=44 && r.left>=box.left && r.right<=box.right && r.top>=box.top && r.bottom<=box.bottom &&
      el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  })()`)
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
  return { ...c, js, send, lang, t: (k, ...args) => format(lang, k, ...args), load, field, value, text, ready, seekTime, visible }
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

async function mapClicks({ js, load, click, select, ready, seekTime, rect, clickAt, touch, point: buttonPoint, value, text, t, key, check, tick }) {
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
  await click('#play')
  await clickAt(...point(95))
  assert.ok(await js('document.querySelector("#player-choices [data-cell]") !== null'))
  assert.equal(await js('document.getElementById("play").ariaLabel'), t('play'))
  const held = await value('seek')
  await tick()
  assert.ok(Number(held) >= 1500)
  assert.equal(await value('seek'), held, 'a shared selection pauses a running replay')
  await key('Escape')
  await seekTime(1500)
  await ready()
  await shared(touch)
  await touch(...await buttonPoint('#player-choices [data-player="2"]'))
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
  await touch(...await buttonPoint('#player-choices [data-cell]'))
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
  await click('#map-settings')
  await click('#review')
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

async function drafts({ load, js, click, select, ready, field, text, value, check, t, lang, resize, visible }) {
  const data = drill()
  data.map.name = 'Draft'
  await load(data)
  await click('#map-settings')
  await click('#review')
  await select('#review-round', 'range')
  await select('#review-to', '3')
  await click('#review-apply')
  await ready()
  await select('#review-from', '3')
  await select('#review-to', '1')
  assert.ok(await field('review-pending', 'hidden'), 'reversed endpoints represent the same committed range')
  await select('#review-mode', 'positions')
  assert.equal(await field('review-pending', 'hidden'), false)
  await click('#review-revert')
  assert.equal(await value('review-mode'), 'first')
  await select('#review-from', '4')
  await select('#review-to', '6')
  for (const [page, size] of [['fights', sizes[0]], ['summary', sizes[1]], ['output', sizes[2]]]) {
    await resize(...size)
    await select('#review-page', page)
    for (const id of ['review-revert', 'review-commit']) assert.ok(await visible('#' + id, '#review-panel'), id + ' visible')
    assert.equal(await field('review-pending', 'hidden'), false)
    assert.ok((await text('review-pending')).includes(t('reviewPending')))
    assert.ok((await text('review-applied')).includes('R1–3'))
    assert.ok(await field('review-pin', 'disabled') && await field('review-export', 'disabled'))
    if (page === 'fights') assert.deepEqual(await js('[...document.querySelectorAll("#review-series th")].map(n=>n.firstChild.textContent)'), ['R1', 'R2', 'R3'])
  }
  await check('!!document.getElementById("view-create")')
  await click('#language')
  assert.ok((await text('review-pending')).includes(format(lang === 'en' ? 'ko' : 'en', 'reviewPending')))
  assert.ok((await text('review-applied')).includes('R1–3'))
  assert.ok(await field('view-create', 'disabled') && await field('frame-preview', 'disabled'))
  assert.equal(await field('view-preview', 'disabled'), false)
  await click('#language')
  await click('#review-revert')
  assert.deepEqual(await Promise.all(['review-from', 'review-to'].map(value)), ['1', '3'])
  assert.equal(await field('view-create', 'disabled'), false)
  await select('#review-page', 'scope')
  await select('#review-from', '6')
  await select('#review-to', '4')
  await select('#review-page', 'fights')
  await click('#review-series [data-kill="0"]')
  assert.ok((await text('review-fight')).length, 'the selected loss belongs to the previously applied range')
  await click('#review-commit')
  await ready()
  assert.deepEqual(await js('[...document.querySelectorAll("#review-series th")].map(n=>n.firstChild.textContent)'), ['R4', 'R5', 'R6'])
  assert.ok((await text('review-applied')).includes('R4–6'))
  assert.equal(await text('review-fight'), '', 'the new range excludes the previously selected loss')
  await click('#review-series [data-kill="3"]')
  assert.ok((await text('review-fight')).length)
  await select('#review-page', 'scope')
  await select('#review-team', 'Red')
  await select('#review-page', 'fights')
  await click('#review-commit')
  await ready()
  assert.equal(await text('review-fight'), '', 'losses by the other team are also excluded')
  await select('#review-page', 'output')
  await js('document.getElementById("view-text").value="#review=1&r=1&ms=125&rs=2-3.6&side=all&hm=positions"')
  await click('#view-preview')
  await click('#view-apply')
  await ready()
  await select('#review-page', 'scope')
  await select('#review-round', 'current')
  await click('#review-revert')
  assert.equal(await value('review-round'), 'selection')
  assert.ok((await text('review-applied')).includes('R2–3, R6'))
}

function generatedRaw(size = 100, code = 1) {
  const path = join(work, 'generated-' + ++counter + '.vrf')
  writeFileSync(path, Buffer.from([code, 0, 1, 2]))
  truncateSync(path, size)
  return path
}

// Delay the transfer and validation independently without changing production deadlines.
function observeImport() {
  const post = Worker.prototype.postMessage, after = window.setTimeout
  const history = window.importSteps = []
  const read = id => document.getElementById(id)
  const record = () => {
    const label = read('raw-status').textContent
    if (history.at(-1)?.[0] !== label) history.push([label, read('raw-progress').getAttribute('value')])
  }
  Worker.prototype.postMessage = function(message, ...rest) {
    if (message.type === 'start') {
      const receive = this.onmessage
      this.onmessage = event => {
        const data = event.data
        if (data.type === 'progress' && data.phase < 3 && data.done === data.total) {
          for (let done = 1; done < data.total; done++) {
            receive({ data: { ...data, done } })
            record()
          }
        }
        receive(event)
        record()
      }
    }
    if (message.type === 'send') {
      window.finishTransfer = () => post.call(this, message, ...rest)
      return
    }
    if (message.type !== 'parse') post.call(this, message, ...rest)
  }
  window.setTimeout = (fn, ms, ...args) => {
    if (ms === 60000) window.validationTimeout = fn
    return after(fn, ms, ...args)
  }
  window.stopObservation = () => {
    window.setTimeout = after
    Worker.prototype.postMessage = post
    delete window.finishTransfer
    delete window.validationTimeout
  }
}

async function rawImport({ js, file, t, resize, pointerClick, click, check, field, text, key, lang }, host, client) {
  host.mode = 'mock'
  const stage = s => check('!document.getElementById("raw-import").hidden && document.getElementById("raw-import").dataset.stage === "' + s + '"')
  const start = await js('dropResults.starts')
  for (const [i, size] of [48, 64].entries()) {
    await resize(...sizes[i])
    await file('#file', [generatedRaw(size * 1024 ** 2)])
    await stage('confirm')
    assert.equal(await js('dropResults.starts'), start)
    assert.equal(await js('document.activeElement.id'), 'raw-cancel')
    assert.equal(await text('raw-status'), t('rawLarge', size))
    if (i) await key('Escape')
    else await pointerClick('#raw-cancel')
    assert.ok(await field('raw-import', 'hidden'))
  }
  const path = generatedRaw()
  await js('(' + observeImport.toString() + ')()')
  await file('#file', [path])
  await stage('handoff')
  assert.equal(await js('document.getElementById("raw-progress").hasAttribute("value")'), false)
  const progress = await js('importSteps')
  const label = key => rawMessages[key][lang === 'en' ? 0 : 1]
  for (const key of ['evidence', 'motion']) {
    const pass = progress.filter(([s]) => s.startsWith(label(key).split('{0}')[0]))
    assert.equal(pass.length, 11, 'announce each decile only once')
    assert.deepEqual(pass.at(-1), [label(key).replace('{0}', '100'), '100'])
  }
  assert.ok(progress.some(([s, v]) => s === label('build') && v === null))
  assert.equal(await text('raw-status'), label('handoff'))
  assert.equal(await js('document.getElementById("raw-progress").getAttribute("aria-labelledby")'), 'raw-status')
  await js('finishTransfer()')
  await stage('validate')
  assert.equal(await text('raw-status'), label('validate'))
  assert.equal(await js('document.getElementById("raw-progress").hasAttribute("value")'), false)
  await js('validationTimeout();stopObservation()')
  await stage('error')
  assert.equal(await text('raw-status'), t('rawTimeout'))
  assert.ok((await text('raw-last-step')).includes(label('validate')))
  assert.equal(await field('raw-fallback', 'hidden'), false)
  assert.equal(await text('raw-retry'), t('chooseAnother'))
  await click('#language')
  assert.ok((await text('raw-last-step')).includes(rawMessages.validate[lang === 'en' ? 1 : 0]))
  await click('#language')
  await js('document.getElementById("file").addEventListener("click",e=>{e.preventDefault();window.retryRequested=true},{once:true})')
  await pointerClick('#raw-retry')
  assert.ok(await js('window.retryRequested'))
  await file('#file', [path])
  await check('document.getElementById("raw-import").hidden && dropResults.ready.length > 0')
  await client.settled()
  assert.equal(await text('source'), t('partialReplay'))
  await file('#file', [generatedRaw(100, 8)])
  await stage('error')
  assert.ok(await field('raw-fallback', 'hidden'))
  assert.ok(!await js('document.body.innerText.includes("generated-") || document.body.innerText.includes("must never")'))
  await key('Escape')
  await client.settled()
  await resize(1280, 720)
}

async function addInk({ mouse, rect, check }) {
  const board = await rect('#board'), x = board.x + board.width / 2, y = board.y + board.height / 2
  await mouse('mousePressed', x, y)
  await mouse('mouseMoved', x + 35, y + 12)
  await mouse('mouseReleased', x + 35, y + 12)
  await check('!document.getElementById("undo").disabled')
}

async function drawingTools(a) {
  const { js, send, resize, key, t, field, click } = a
  const tools = ['pan', 'pen', 'arrow', 'circle', 'ruler', 'undo', 'clear']
  for (const size of sizes) {
    await resize(...size)
    await js('document.getElementById("draw").focus()')
    await key('Enter')
    assert.equal(await js('document.activeElement.dataset.tool'), 'pen')
    assert.ok(await js('document.activeElement.matches(":focus-visible") && getComputedStyle(document.activeElement).outlineStyle!=="none"'))
    const { root } = await send('DOM.getDocument')
    const { nodeIds } = await send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '#tools button' })
    assert.equal(nodeIds.length, tools.length)
    for (const [i, nodeId] of nodeIds.entries()) {
      const { nodes } = await send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })
      const ax = nodes[0]
      assert.equal(ax.name.value, t(tools[i]))
      assert.equal(ax.description.value, t(tools[i] + 'Hint'))
      if (i < 5) assert.equal(ax.properties.find(p => p.name === 'pressed').value.value, String(i === 1))
    }
    assert.ok(await field('undo', 'disabled') && await field('clear', 'disabled'))
    await addInk(a)
    await js('document.querySelector("[data-tool=pen]").focus()')
    for (let i = 2; i < tools.length; i++) {
      await key('Tab')
      assert.equal(await js('document.activeElement.dataset.tool || document.activeElement.id'), tools[i])
      assert.ok(await js(`(()=>{const b=document.activeElement,r=b.getBoundingClientRect()
        return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`))
    }
    await key('Enter')
    assert.ok(await field('clear', 'disabled'))
    assert.equal(await js('document.activeElement.dataset.tool'), 'pen')
    await key('Escape')
    assert.ok(await field('tools', 'hidden'))
    assert.equal(await js('document.activeElement.id'), 'draw')
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'))
  }
  await click('#draw')
  await click('[data-panel="layers"]')
  assert.equal(await js('document.activeElement.id'), 'close', 'panel transitions retain their own focus destination')
  await key('Escape')
  await resize(1280, 720)
}

async function keyboard({ js, click, key, select, value, load, t, field, check }) {
  await load(drill())
  const focus = id => js('document.getElementById("' + id + '").focus()')
  const hangul = options => js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",' +
    JSON.stringify({ key: 'ㅏ', code: 'KeyK', bubbles: true, cancelable: true, ...options }) + '))')
  await focus('board')
  for (const running of [false, true]) {
    if (running) await click('#play')
    for (const [command, speeds] of [['-', [.5, .25, .25]], ['=', [.5, 1, 2, 4, 8, 8]]]) {
      for (const speed of speeds) {
        await key(command)
        assert.equal(await value('speeds'), String(speed))
      }
    }
    if (running) await click('#play')
    else assert.equal(await value('seek'), '100')
    await select('#speeds', '1')
  }
  await click('[data-round="0"]')
  await focus('board')
  for (const options of [{ isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) await hangul(options)
  await key('=', 2)
  assert.equal(await value('speeds'), '1')
  await js('document.body.style.zoom="1"')
  assert.equal(await value('seek'), '0')
  await hangul({})
  await check('document.getElementById("seek").value==="1000"')
  await click('#map-settings')
  await click('#review')
  await select('#review-page', 'output')
  await check('!!document.getElementById("view-text")')
  await focus('view-text')
  await key('l')
  await key('-')
  assert.equal(await value('seek'), '1000')
  assert.equal(await value('speeds'), '1')
  await key('Escape')
  await click('#help')
  assert.ok((await field('keys', 'textContent')).includes(t('shortcutSpeed')))
  await key('l')
  await click('#single-keys')
  await key('Escape')
  await focus('board')
  for (const command of ['-', '=', 'l', 'ArrowRight', ' ', 'h', 'm', 'u', 'w']) await key(command)
  assert.equal(await value('seek'), '1000')
  assert.equal(await value('speeds'), '1')
  assert.equal(await field('heat-on', 'checked'), false)
  assert.ok(await js('document.querySelector("[data-layer=wall]").checked'))
  await click('#help')
  await click('#single-keys')
  await key('Escape')
  await focus('board')
  await key('l')
  assert.equal(await value('seek'), '6000')
}

async function pathPreview({ js, click, select, load, ready, check, value, t, text, field, tick, seekTime, key }) {
  const data = wallDrill()
  data.map.name = 'Measured'
  await load(data)
  const choose = async () => {
    await click('#map-settings')
    await click('#evidence')
    await select('#evidence-family', 'wallPaths')
    await click('#evidence-records [data-record="0"]')
    await click('#point-next')
    assert.equal(await value('seek'), '110')
    assert.equal(await text('path-to-frame'), t('useFramePath'))
  }
  const transfer = async () => {
    await choose()
    await click('#path-to-frame')
    await check('!!document.getElementById("frame-preview") && !document.getElementById("frame-path").hidden')
    await ready()
    await tick()
    assert.equal(await value('review-page'), 'output')
    assert.ok(await field('evidence-selection', 'hidden'))
    assert.ok(await field('frame-options', 'open'))
  }
  const clean = async () => {
    assert.ok(await field('frame-save', 'hidden') && await field('frame-image', 'hidden'))
    assert.equal(await field('frame-image', 'width'), 0)
  }
  await transfer()
  await js(`{
    const ctx=document.getElementById('frame-image').getContext('2d'), arc=ctx.arc, fill=ctx.fillText
    window.frameChecks={marks:0,images:0,labels:0}
    ctx.drawImage=()=>{frameChecks.images++}
    ctx.arc=function(x,y,r){if (r===2.5) frameChecks.marks++;return arc.apply(this,arguments)}
    ctx.fillText=function(text){if (/Player |플레이어 /.test(text)) frameChecks.labels++;return fill.apply(this,arguments)}
  }`)
  await click('#frame-preview')
  assert.ok((await text('frame-message')).includes(t('pathMeasure', 2)))
  assert.deepEqual(await js('frameChecks'), { marks: 2, images: 0, labels: 0 }, 'no third vertex or artwork at 110 ms')
  await click('#frame-preview')
  assert.ok(!(await text('frame-message')).includes(t('pathButton')), 'one use only')
  await transfer()
  await click('#frame-remove')
  await clean()
  await click('#frame-preview')
  assert.ok(!(await text('frame-message')).includes(t('pathButton')))
  for (const action of ['play', 'wall', 'paths', 'seek', 'scope', 'remove']) {
    await transfer()
    await click('#frame-preview')
    assert.equal(await field('frame-save', 'hidden'), false)
    if (action === 'play') await js('document.getElementById("play").click();document.getElementById("play").click()')
    if (action === 'wall') { await key('Escape'); await click('[data-panel="layers"]'); await click('[data-layer=wall]'); await click('[data-layer=wall]') }
    if (action === 'paths') { await click('#evidence-paths'); await click('#evidence-paths') }
    if (action === 'seek') await seekTime(100)
    if (action === 'scope') { await select('#review-team', 'Red'); await click('#review-revert') }
    if (action === 'remove') await click('#frame-remove')
    await clean()
  }
  await choose()
  await click('#map-settings')
  await click('#review')
  await select('#review-page', 'output')
  await click('#frame-preview')
  assert.ok(!(await text('frame-message')).includes(t('pathButton')), 'selection alone is not an offer')
  await transfer()
  await click('#demo')
  assert.ok(await js('!document.getElementById("frame-image")'))
}

async function handoff(a, host, client) {
  const { js, file, click, check, text, value, field, seekTime, key, ready, select, t, resize, visible } = a
  host.mode = 'mock'
  const direct = async () => {
    const before = await js('dropResults.direct')
    await file('#file', [generatedRaw()])
    await check('document.getElementById("raw-import").hidden && dropResults.direct>' + before)
    await client.settled()
    assert.ok((await text('display-recording')).startsWith(t('rawSource')))
    assert.ok((await text('display-recording')).includes(t('movement') + ' · ' + t('limited')))
    assert.ok((await text('display-recording')).includes(t('utilityAreas') + ' · ' + t('unavailable')))
    assert.ok(await js('[...document.querySelectorAll("[data-panel=evidence]")].every(el=>el.hidden)'))
    assert.ok(await js('document.querySelector("[data-layer=smoke]").disabled'))
    await js('document.getElementById("board").focus()')
    await key('s')
    assert.equal(await text('toast'), t('layerUnavailable'))
  }
  await resize(1280, 720)
  await direct()
  await seekTime(110)
  await click('#draw')
  await addInk(a)
  await click('#draw')
  await click('[data-panel=layers]')
  await resize(320, 480)
  await click('#layers-panel [data-enriched]')
  assert.ok(await field('handoff', 'open'))
  assert.ok(await visible('#handoff-cancel', '#handoff'))
  assert.ok(await visible('#handoff-pick', '#handoff'))
  assert.equal(await text('handoff-art'), t('artDisabled'))
  assert.equal(await text('handoff-warning'), t('switchWarning'))
  assert.ok((await text('handoff')).includes('--review'))
  assert.ok(await js('document.getElementById("handoff").scrollWidth<=document.getElementById("handoff").clientWidth'))
  await file('#enriched-file', [generatedRaw()])
  assert.equal(await text('handoff-source'), t('filesError'))
  const data = wallDrill()
  data.map.name = 'Enriched'
  Object.assign(data.provenance, { source: 'vrfkit', projection: 'enriched',
    layers: { movement: 'present', kill: 'empty', smoke: 'present', patch: 'empty', wall: 'present' } })
  data.review.orbPickups = null
  const enriched = fixture(data)
  const preview = async path => {
    await file('#enriched-file', [path])
    await check('document.getElementById("handoff").open && !document.getElementById("handoff-start").hidden')
    assert.ok(await visible('#handoff-cancel', '#handoff'))
    assert.ok(await visible('#handoff-start', '#handoff'))
    if (!await field('handoff-resume', 'hidden')) assert.ok(await visible('#handoff-resume', '#handoff'))
    assert.ok(!await field('undo', 'disabled'))
    assert.equal(await value('seek'), '110')
    assert.ok((await text('display-recording')).startsWith(t('rawSource')))
  }
  await preview(enriched)
  assert.equal(await field('handoff-resume', 'hidden'), false)
  assert.ok((await text('handoff-source')).includes(t('enrichedParquet')))
  assert.ok((await text('handoff-source')).includes(t('evidence') + ' · ' + t('limited')))
  await key('Escape')
  assert.ok(!await field('handoff', 'open') && !await field('undo', 'disabled'))
  const short = synthetic()
  delete short.review
  short.rounds = [{ number: 1, start: 0, end: 100 }]
  short.events = short.states = []
  await click('#layers-panel [data-enriched]')
  await preview(fixture(short))
  assert.equal(await field('handoff-resume', 'hidden'), true)
  assert.equal(await text('handoff-offset'), t('invalidResume'))
  await click('#handoff-cancel')
  await resize(1280, 720)
  await click('#map-settings')
  await click('#review')
  await ready()
  assert.ok((await text('review-recording')).startsWith(t('rawSource')))
  await select('#review-player', '1')
  await click('#review-apply')
  await ready()
  await click('#review-source [data-enriched]')
  await preview(enriched)
  await click('#handoff-resume')
  await check('document.getElementById("map-name").textContent==="Enriched"')
  assert.equal(await value('seek'), '110')
  assert.ok(await field('undo', 'disabled'))
  assert.ok(await field('following', 'hidden'))
  assert.equal(await value('review-player'), 'all')
  assert.ok(await js('[...document.querySelectorAll("[data-panel=evidence]")].some(el=>!el.hidden)'))
  await click('#map-settings')
  await click('#review')
  await ready()
  assert.ok((await text('review-recording')).includes(t('recordedHere')))
  await select('#review-page', 'output')
  assert.equal(await field('review-source', 'hidden'), false)
  assert.equal(await text('review-recording'), await text('display-recording'))
  await direct()
  await client.settled()
}

async function bundleImport(a, host, client) {
  const { js, send, load, file, click, key, check, field, text, resize, t, lang } = a
  await resize(1280, 720)
  await load(drill())
  await click('#draw')
  await addInk(a)
  await click('#draw')
  const stage = s => check('document.querySelector("#raw-import[data-source=bundle]:not([hidden])")?.dataset.stage === "' + s + '"')
  const intact = async () => {
    assert.equal(await field('workspace', 'ariaBusy'), 'false')
    assert.equal(await text('map-name'), 'Drill')
    assert.ok(!await field('undo', 'disabled'))
  }
  // Capture the real gzip worker's completion and replay it after cancellation and replacement.
  await js(`{
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function(files, ...args) {
      Worker.prototype.postMessage = post
      const receive = this.onmessage
      this.onmessage = event => {
        if (event.data.progress === null) {
          window.readLabel = document.getElementById('raw-message').textContent
          receive(event)
        } else window.completeOld = () => receive(event)
      }
      post.call(this, files, ...args)
    }
    document.getElementById("open").focus()
  }`)
  await file('#file', [fixture(wallDrill())])
  await check('!!window.completeOld')
  await stage('checking')
  assert.equal(await js('window.readLabel'), t('reading'))
  assert.equal(await text('raw-status'), t('checking'))
  assert.ok(await js('!document.getElementById("raw-progress").hasAttribute("value")'))
  assert.ok(await field('raw-privacy', 'hidden') && await field('raw-fallback', 'hidden'))
  assert.equal(await js('document.activeElement.id'), 'raw-cancel')
  await key('Escape')
  await client.settled()
  await intact()
  assert.equal(await js('document.activeElement.id'), 'open')
  const corrupt = fixture(drill())
  truncateSync(corrupt, 14)
  await resize(320, 480)
  await file('#file', [corrupt])
  await stage('error')
  assert.equal(await text('raw-message'), t('jsonError'))
  assert.equal(await text('raw-retry'), t('chooseAgain'))
  assert.equal(await js('document.activeElement.id'), 'raw-retry')
  await click('#language')
  await js('new Promise(resolve=>setTimeout(()=>resolve(true),5050))')
  await stage('error')
  assert.equal(await text('raw-status'), format(lang === 'en' ? 'ko' : 'en', 'jsonError'))
  await intact()
  await click('#language')
  await js('document.getElementById("file").addEventListener("click",e=>{e.preventDefault();window.bundleRetry=true},{once:true});document.getElementById("raw-retry").focus()')
  await key('Enter')
  assert.ok(await js('window.bundleRetry'))
  // Exercise a browser without gzip in the actual worker's own realm.
  const disableGzip = (request, response) => {
    if (request.url !== '/import-worker.js') return
    const end = response.end
    response.end = function(content, ...args) {
      return end.call(this, 'globalThis.DecompressionStream = undefined; ' + content, ...args)
    }
  }
  host.server.prependListener('request', disableGzip)
  try {
    await file('#file', [fixture(drill())])
    await stage('error')
    assert.equal(await text('raw-message'), t('gzipError'))
    await intact()
  } finally { host.server.removeListener('request', disableGzip) }
  await key('Escape')
  await click('[data-panel=layers]')
  await click('#layers-panel [data-enriched]')
  await file('#enriched-file', [corrupt])
  await stage('error')
  await intact()
  await js('document.getElementById("enriched-file").addEventListener("click",e=>e.preventDefault(),{once:true})')
  await click('#raw-retry')
  assert.ok(await field('handoff', 'open'))
  await file('#enriched-file', [fixture(synthetic())])
  await check('document.getElementById("handoff").open && !document.getElementById("handoff-start").hidden')
  await intact()
  await click('#handoff-cancel')
  const replacement = drill()
  replacement.map.name = 'Replacement'
  await load(replacement)
  await js('completeOld();delete window.completeOld')
  assert.equal(await text('map-name'), 'Replacement')
  assert.ok(await field('raw-import', 'hidden'))
  await resize(1280, 720)
  await send('Page.navigate', { url: host.base + '/?assets=off&lang=' + lang + '&bundle=sample.vrf' })
  await stage('error')
  assert.equal(await text('raw-status'), t('urlError'))
  assert.ok(await js('!document.body.classList.contains("pending") && document.getElementById("workspace").ariaBusy === "false"'))
  await key('Escape')
  await load(drill())
  await client.settled()
}

function tiedDrill() {
  const data = drill()
  data.map.name = 'Ties'
  data.events = [
    { t: 120, kind: 'ability', p: 2, at: [2, 3, 4], slot: 5, targeting: 'cursor', end: 160 },
    { t: 180, kind: 'patch', p: 2, active: true, points: [[0, 0], [380, 0], [380, 190], [0, 190]] },
    { t: 200, kind: 'ultimate', p: 1 },
    { t: 200, kind: 'ultimate', p: 2 },
    { t: 200, kind: 'kill', p: 1, target: 3, at: [95, 95, 0] },
    { t: 350, kind: 'ability', p: 2, at: [2, 3, 4], slot: 5, targeting: 'single' },
    { t: 600, kind: 'plant', p: 1 }, { t: 700, kind: 'defuse', p: 4 },
    { t: 900, kind: 'plant', p: 1 }, { t: 24500, kind: 'plant', p: 2 },
  ]
  return data
}

async function eventSteps({ js, click, key, load, check, field, text, value, seekTime, select, pointerClick, resize, t }) {
  await load(tiedDrill())
  await click('[data-panel=events]')
  for (const size of sizes) {
    await resize(...size)
    assert.ok(await js(`[...document.querySelectorAll('.event-options > *')].every(el=>{
      const r=el.getBoundingClientRect(), box=el.parentElement.getBoundingClientRect()
      return !r.width || (r.left>=box.left-1 && r.right<=box.right+1 && (innerWidth>930 || r.width>=44 && r.height>=44))
    })`), 'event buttons fit at ' + size)
    await pointerClick('#event-steps')
    assert.ok(await js('document.getElementById("event-jumps").matches(":popover-open")'))
    await key('Escape')
    assert.ok(!await field('events-panel', 'hidden'))
  }
  const current = async (time, id) => {
    assert.equal(await value('seek'), String(time))
    assert.equal(await js('document.querySelector("#log .now")?.dataset.entry'), String(id))
    assert.ok(!await field('spotlight', 'hidden'))
    return text('spotlight')
  }
  await select('#event-filter', 'utility')
  assert.equal(await js('document.querySelectorAll("#log .log-row").length'), 3)
  await js('document.getElementById("event-player").focus()')
  await key('u')
  assert.equal(await value('seek'), '100')
  await js('document.getElementById("board").focus()')
  await key('u')
  const first = await current(200, 0)
  await key('u')
  const second = await current(200, 1)
  assert.notEqual(first, second)
  await key('b')
  await check('document.getElementById("seek").value==="200" && !document.getElementById("spotlight").hidden')
  assert.equal(await current(200, 1), second)
  await key('U', 8)
  assert.equal(await current(200, 0), first)
  await key('U', 8)
  assert.equal(await text('toast'), t('noMoreUtility'))
  assert.equal(await current(200, 0), first)
  for (const [id, time, row] of [['next-utility', 200, 1], ['next-utility', 350, 2], ['prev-utility', 200, 1]]) {
    await pointerClick('#event-steps')
    await pointerClick('#' + id)
    await current(time, row)
  }
  await select('#event-filter', 'all')
  await key('.')
  await current(200, 2)
  await key(',')
  assert.equal(await current(200, 1), second)
  await key(',')
  assert.equal(await current(200, 0), first)
  await key(',')
  assert.equal(await text('toast'), t('noMoreMarkers'))
  await seekTime(190)
  await key('k')
  await current(200, 2)
  await key('p')
  await current(600, 3)
  await key('P', 8)
  await current(900, 5)
  await pointerClick('#event-steps')
  await pointerClick('#next-plant')
  await current(24500, 0)
  await key('P', 8)
  assert.equal(await text('toast'), t('noLaterPlant'))
  await current(24500, 0)
  await key('Escape')
}

async function isolation(a) {
  const { js, load, click, key, check, select, field, ready, seekTime, text, value, t } = a
  const data = wallDrill()
  data.events[0].points = [[0, 0], [5, 5]]
  await load(data)
  await js(`(async()=>{
    const proto=(await import('./board.js')).Board.prototype, draw=proto.draw
    const ctx=document.getElementById('board').getContext('2d'), stroke=ctx.stroke
    proto.draw=function(...args) {
      window.wallPaint=[0,0]
      window.pose=[this.camera.zoom,this.selectedEvent?.kind ?? 'none']
      return draw.apply(this,args)
    }
    ctx.stroke=function() {
      if (['#a7e7ff','#8cffaa'].includes(ctx.strokeStyle) && this.lineWidth===1.5) wallPaint[0]++
      if (ctx.strokeStyle==='#e0fff5') wallPaint[1]++
      return stroke.apply(this,arguments)
    }
    window.stopPaint=()=>{proto.draw=draw;ctx.stroke=stroke;delete window.pose;delete window.wallPaint}
  })()`)
  await seekTime(220)
  assert.deepEqual(await js('wallPaint'), [1, 0])
  await js('document.getElementById("board").focus()')
  await key('w')
  assert.deepEqual(await js('wallPaint'), [0, 0])
  await click('[data-panel=layers]')
  assert.equal(await text('restore-layers'), t('restoreLayers'))
  await click('#restore-layers')
  assert.deepEqual(await js('wallPaint'), [1, 0])
  assert.ok(await js('document.getElementById("restore-layers").getAttribute("aria-disabled")==="true"'))
  await click('#evidence-paths')
  assert.deepEqual(await js('wallPaint'), [0, 1])
  await key('w')
  assert.deepEqual(await js('wallPaint'), [0, 0])
  const practice = drill()
  practice.map.name = 'Layers'
  await load(practice)
  await click('#draw')
  await addInk(a)
  await click('#draw')
  await click('#map-settings')
  await click('#review')
  await select('#review-round', 'range')
  await select('#review-to', '3')
  await select('#review-mode', 'deaths')
  await click('#review-apply')
  await ready()
  await select('#review-page', 'summary')
  await click('#review-pin')
  await select('#review-page', 'fights')
  await click('#review-series [data-kill="0"]')
  await click('#zoom-in')
  const before = await js('pose')
  assert.ok(before[0] > 1 && before[1] === 'kill')
  const state = () => js('[...document.querySelectorAll("[data-layer]")].reduce((o,n)=>(o[n.dataset.layer]=n.checked,o),{})')
  const initial = await state()
  assert.ok(initial.ground && !initial.cells && initial.heat && initial.ability)
  await key('g')
  assert.deepEqual(await state(), { ...initial, ground: false })
  assert.equal(await field('custom-preset', 'hidden'), false)
  await key('g')
  assert.deepEqual(await state(), initial)
  await js(`for (const key of "swgt") window.dispatchEvent(new KeyboardEvent('keydown',{key,cancelable:true}))`)
  await check('!document.querySelector("[data-layer=wall]").checked')
  assert.deepEqual(await state(), { ...initial, smoke: false, wall: false, ground: false, trap: false })
  assert.equal(await field('review-fight', 'hidden'), false)
  assert.ok((await text('review-fight')).length)
  await click('[data-panel=layers]')
  await js('document.getElementById("restore-layers").focus()')
  await key('Enter')
  assert.deepEqual(await state(), initial)
  assert.equal(await value('seek'), '1000')
  assert.deepEqual(await js('pose'), before)
  assert.equal(await value('review-to'), '3')
  assert.equal(await value('review-mode'), 'deaths')
  assert.ok(!await field('undo', 'disabled') && !await field('review-unpin', 'disabled'))
  await js('stopPaint()')
  await key('Escape')
}

async function bookmarks(a) {
  const { js, key, load, file, click, text, check, field, value, seekTime, select, ready, resize, t } = a
  await resize(1280, 720)
  await load(tiedDrill())
  await click('#map-settings')
  await click('#review')
  await ready()
  const open = async () => {
    if (await field('review-panel', 'hidden')) { await click('#map-settings'); await click('#review') }
    await select('#review-page', 'bookmarks')
  }
  const focus = () => js('document.getElementById("board").focus()')
  const count = () => js('document.querySelectorAll("#bookmark-list li").length')
  const exported = async () => {
    await select('#review-page', 'output')
    await check('!!document.getElementById("view-create") && !document.getElementById("view-create").disabled')
    await click('#view-create')
    const code = await value('view-text')
    assert.ok(code.startsWith('#review=1'))
    await select('#review-page', 'summary')
    await ready()
    const report = await js(`(async()=>{
      const click=HTMLAnchorElement.prototype.click, create=URL.createObjectURL
      let result
      try {
        URL.createObjectURL=blob=>{ result=blob.text();return create(blob) }
        HTMLAnchorElement.prototype.click=()=>{}
        document.getElementById('review-export').click()
      } finally { HTMLAnchorElement.prototype.click=click;URL.createObjectURL=create }
      return result
    })()`)
    assert.ok(report && !/bookmark/i.test(report))
    return [code, report, await text('provenance'), await js('JSON.stringify([localStorage,sessionStorage])')]
  }
  const baseline = await exported()
  await open()
  assert.equal(await count(), 0)
  await focus()
  await key('u')
  const first = await text('spotlight')
  await key('m')
  await key('u')
  const second = await text('spotlight')
  await key('m')
  await seekTime(730)
  await click('#bookmark-toggle')
  assert.equal(await count(), 3)
  assert.ok((await text('bookmark-list')).includes(t('bookmarkEvent', 3)))
  assert.ok((await text('bookmark-list')).includes(t('bookmarkEvent', 4)))
  assert.ok((await text('bookmark-list')).includes('0:00.730'))
  assert.equal(await field('bookmark-next', 'disabled'), true)
  for (const size of sizes) {
    await resize(...size)
    assert.ok(await js(`(()=>{
      const ticks=[...document.querySelectorAll('#bookmark-ticks i')]
      const track=document.getElementById('timeline').getBoundingClientRect()
      const r=ticks[2].getBoundingClientRect(), x=r.x+r.width/2
      return ticks.length===3 && getComputedStyle(ticks[2]).pointerEvents==='none' &&
        getComputedStyle(ticks[2]).backgroundColor==='rgba(0, 0, 0, 0)' && r.bottom<=track.y+0.1 &&
        Math.abs(x-track.x-(5+(track.width-10)*730/12000))<1 &&
        document.getElementById('review-panel').scrollWidth<=document.getElementById('review-panel').clientWidth
    })()`), 'hollow ticks outside event lanes at ' + size)
  }
  await click('#bookmark-prev')
  assert.equal(await value('seek'), '200')
  assert.equal(await text('spotlight'), second)
  await click('#bookmark-prev')
  assert.equal(await text('spotlight'), first)
  assert.ok(await field('bookmark-prev', 'disabled'))
  await click('#bookmark-next')
  assert.equal(await text('spotlight'), second)
  await js(`(async()=>{
    const proto=(await import('./transport.js')).Transport.prototype, tick=proto.tick
    window.setupTimes=[]
    proto.tick=function(now){const f=tick.call(this,now);setupTimes.push(f.t);return f}
    window.stopTimes=()=>{proto.tick=tick}
  })()`)
  await key('b')
  await check('document.getElementById("seek").value==="200" && !document.getElementById("spotlight").hidden')
  assert.equal(await text('spotlight'), second)
  assert.ok(await js('setupTimes.includes(0)'))
  await js('stopTimes()')
  await click('[data-mark="0"][data-action=lead]')
  await check('document.getElementById("seek").value==="200" && !document.getElementById("spotlight").hidden')
  assert.equal(await text('spotlight'), first)
  await js('document.querySelector("[data-mark=\\\"0\\\"][data-action=remove]").focus()')
  await key('Enter')
  assert.equal(await count(), 2)
  assert.deepEqual(await js('[document.activeElement.dataset.mark,document.activeElement.dataset.action]'), ['0', 'remove'])
  assert.ok(!(await text('bookmark-list')).includes(t('bookmarkEvent', 3)))
  await seekTime(100)
  await ready()
  assert.deepEqual(await exported(), baseline, 'marks stay out of codes, reports, storage and diagnostics')
  await open()
  await click('#hide-results')
  assert.equal(await count(), 0)
  assert.equal(await js('document.getElementById("bookmark-ticks").childElementCount'), 0)
  await seekTime(200)
  assert.equal(await count(), 1)
  await click('#bookmark-next')
  assert.equal(await text('spotlight'), second)
  assert.equal(await field('bookmark-next', 'disabled'), true)
  await click('#hide-results')
  assert.equal(await count(), 2)
  await file('#file', [generatedRaw(48 * 1024 ** 2)])
  await check('document.getElementById("raw-import").dataset.stage==="confirm"')
  await key('Escape')
  assert.equal(await count(), 2)
  await click('[data-mark="0"][data-action=jump]')
  assert.equal(await text('spotlight'), second)
  await focus()
  await key('m')
  assert.equal(await count(), 1)
  await load(drill())
  await open()
  assert.equal(await count(), 0)
  assert.equal(await js('document.getElementById("bookmark-ticks").childElementCount'), 0)
  await key('Escape')
}

function tradeDrill() {
  const data = drill()
  data.map.name = 'Trades'
  data.provenance.layers.loadouts = 'present'
  data.events = data.rounds.flatMap((r, i) => {
    r.loadouts = data.players.map(({ id: p }) => ({ p, primary: null,
      sidearm: i === 16 && p === 1 ? 'Ghost' : 'Classic', armorType: null }))
    const loss = { kind: 'kill', p: 1, target: 3, t: r.start + 1000 }
    const reply = { kind: 'kill', p: 4, target: 1, t: r.start + 6000 }
    if (i === 0) return [loss, reply]
    if (i === 1) return [loss, { ...reply, t: reply.t + 1 }]
    if (i === 2) return [{ ...loss, t: r.start + 10000 }]
    if (i <= 4) {
      r.tactics = {}
      return i === 3 ? [{ ...loss, tradeMs: 600 }] : [loss, { ...reply, tradeMs: 5000 }]
    }
    return [loss, { kind: 'kill', p: 2, target: 4, t: r.start + 1500 }]
  })
  return data
}

async function lossReview(a) {
  const { js, key, check, load, pointerClick, click, select, field, value, text, ready, resize, t, tick } = a
  const data = tradeDrill()
  await load(data)
  // Use one synthetic shop record locally, keeping the external artwork switch off.
  await js(`(async()=>{
    const proto=(await import('./coaching/panel.js')).CoachingPanel.prototype, open=proto.open
    proto.open=function(...args){
      proto.open=open
      this.board.art.weaponCatalog=[{displayName:'Classic',category:'EEquippableCategory::Sidearm',shopData:{cost:0}}]
      this.catalogs()
      return open.apply(this,args)
    }
  })()`)
  for (const size of sizes) {
    await resize(...size)
    assert.ok(await js('document.getElementById("strip").clientWidth>=44 && document.documentElement.scrollWidth<=innerWidth'))
    assert.equal(await js('document.getElementById("round-buy").getAttribute("aria-label")'), t('buyThisRound', 1))
    await pointerClick('#round-buy')
    await ready()
    assert.equal(await value('review-page'), 'economy')
    assert.equal(await js('document.querySelectorAll("#review-series tbody tr").length'), 1)
    assert.ok((await text('review-series')).includes(t('reviewInventory')))
    assert.ok((await text('review-series')).includes(t('equipmentGap') + ' · 0'))
    await key('Escape')
    await pointerClick('#round-trades')
    await ready()
    assert.equal(await value('review-page'), 'fights')
    assert.equal(await js('document.querySelectorAll("#review-series tbody tr").length'), 2)
    assert.ok((await text('review-series')).includes(t('tradeDerived')))
    assert.ok((await text('review-series')).includes(t('replyAfter', '5,000')))
    await key('Escape')
  }
  await resize(1280, 720)
  await click('#round-trades')
  await click('#review-all-applied')
  const row = id => js('document.querySelector(\'#review-series [data-buy-for="' + id + '"]\')?.closest("tr")?.textContent ?? ""')
  assert.ok((await row(2)).includes(t('noReply')), '5,001 ms is not a reply')
  assert.ok((await row(3)).includes(t('missingObservationWindow')))
  assert.ok((await row(6)).includes(t('reviewReported')))
  await select('#review-trade-filter', 'incomplete')
  assert.ok((await row(3)).includes(t('missingObservationWindow')))
  assert.ok((await text('review-series')).includes(t('reviewUnknownLink')))
  assert.ok(!(await row(2)))
  await select('#review-trade-filter', 'untraded')
  assert.ok((await row(2)).includes(t('noReply')))
  assert.ok(!await row(0) && !await row(3) && !await row(6))
  assert.ok(!(await text('review-series')).includes(t('reviewUnknownLink')))
  await click('#review-series [data-page="1"]')
  const time = data.rounds[16].start + 1500, id = data.events.findIndex(e => e.t === time)
  const link = '[data-buy-for="' + id + '"]'
  await js('document.querySelector(' + JSON.stringify(link) + ').focus()')
  await tick()
  const top = await field('review-panel', 'scrollTop')
  assert.ok(top > 0)
  const applied = await text('review-applied')
  await key('Enter')
  assert.equal(await value('review-page'), 'economy')
  assert.equal(await js('document.activeElement.id'), 'loss-jump')
  const context = await text('review-series')
  assert.ok(context.includes(t('reviewIncomplete')) && context.includes(t('reviewInventory')))
  assert.equal((context.split(t('equipmentGap') + ' · –').length - 1), 2)
  assert.ok(await js('document.querySelector("#review-series tbody tr th").innerText.includes("R17")'))
  await key('Enter')
  assert.equal(await value('seek'), String(time))
  assert.ok(!await field('spotlight', 'hidden'))
  const selected = await text('spotlight')
  await js('document.getElementById("loss-lead").focus()')
  await key('Enter')
  await check('document.getElementById("seek").value==="' + time + '" && !document.getElementById("spotlight").hidden')
  await ready()
  assert.equal(await text('spotlight'), selected)
  assert.equal(await js('document.activeElement.id'), 'loss-return')
  await key('Enter')
  await ready()
  assert.equal(await js('document.activeElement.dataset.buyFor'), String(id))
  assert.equal(await value('review-page'), 'fights')
  assert.equal(await value('review-trade-filter'), 'untraded')
  assert.equal(await text('review-applied'), applied)
  assert.equal(await field('review-panel', 'scrollTop'), top)
  assert.ok(await js(`(()=>{
    const r=document.activeElement.getBoundingClientRect(), panel=document.getElementById('review-panel').getBoundingClientRect()
    return r.top>=panel.top-1 && r.bottom<=panel.bottom+1
  })()`), 'return focus stays visible at the restored scroll position')
  assert.ok((await text('review-series')).includes(t('reviewPageCount', 2, 2)))
  assert.ok((await text('review-fight')).includes(t('visibilityUnknown')))
  await select('#review-trade-filter', 'incomplete')
  assert.equal(await text('review-fight'), '', 'do not retain fight details from an excluded row')
  await select('#review-page', 'scope')
  await select('#review-round', 'range')
  await select('#review-to', '3')
  await click('#review-apply')
  await ready()
  await pointerClick('#round-buy')
  assert.equal(await text('review-round-note'), t('beyondScope', 17))
  assert.equal(await value('review-to'), '3')
  assert.equal(await text('review-series'), '')
  await select('#review-page', 'scope')
  await click('#review-clear')
  await ready()
  await click('#hide-results')
  await pointerClick('#round-trades')
  await ready()
  assert.equal(await text('review-round-note'), t('hiddenContext'))
  assert.equal(await text('review-series'), '')
  assert.equal(await text('review-fight'), '')
  await pointerClick('#round-buy')
  assert.equal(await text('review-series'), '')
  await click('#hide-results')
  await key('Escape')
}

async function offlineEntry({ send, js, key, click, resize, check, field, lang, t, text }, host, client) {
  // Both duplicate orders must override a remembered preference to load artwork.
  await js('localStorage.setItem("vrfview:runtime-imagery","on")')
  for (const query of ['assets=on&assets=off', 'assets=off&assets=on']) {
    await send('Page.navigate', { url: host.base + '/?lang=' + lang + '&' + query + '&bundle=waiting.js' })
    await until(() => !!host.url, 'pending same-origin bundle')
    await check('document.body.classList.contains("pending") && document.getElementById("workspace").ariaBusy==="true"')
    assert.equal(await text('raw-status'), t('opening'))
    assert.equal(await field('assets', 'checked'), false)
    assert.ok(!await js('document.getElementById("raw-progress").hasAttribute("value")'))
    await key('Escape')
    host.url()
    host.url = undefined
    await check('!document.body.classList.contains("pending") && document.getElementById("raw-import").hidden')
    assert.equal(await field('workspace', 'ariaBusy'), 'false')
    assert.equal(await text('round-number'), 'R11')
    await js('window.dispatchEvent(new Event("online"))')
    await client.settled()
  }
  await resize(1920, 1080)
  await resize(1920, 1080, 3)
  await click('#language')
  await check('document.getElementById("board").width===Math.round(3*document.getElementById("board").getBoundingClientRect().width)')
  assert.equal(await js('document.documentElement.lang'), lang === 'ko' ? 'en' : 'ko')
  assert.equal(await field('assets', 'checked'), false)
  await resize(1280, 720)
  await click('#language')
  await js('localStorage.removeItem("vrfview:runtime-imagery")')
  assert.equal(await js('document.documentElement.lang'), lang)
  await client.settled()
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
  for (const size of sizes) {
    await resize(...size)
    await mapClicks(a)
    await a.key('Escape')
  }
  await resize(1280, 720)
  await presets(a)
  await drafts(a)
  await rawImport(a, host, client)
  await drawingTools(a)
  await keyboard(a)
  await pathPreview(a)
  await handoff(a, host, client)
  await bundleImport(a, host, client)
  await eventSteps(a)
  await isolation(a)
  await bookmarks(a)
  await lossReview(a)
  await offlineEntry(a, host, client)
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
