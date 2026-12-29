/** Exercise the production viewer through public controls with a synthetic v1 file. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { controls, viewerServer } from './browser-tools.mjs'
import { synthetic as evidenceFixture } from '../tests/fixtures/review.mjs'
import { chromium } from './chrome.mjs'
import { format } from '../dist/i18n.js'
import { Camera, boundsOf, apply } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'
import { computeCoachingSnapshot } from '../dist/coaching/index.js'

const viewports = [[320,480,3],[390,844,2],[500,500,1],[844,390,1],[931,480,1],[1280,720,1.5],[1500,920,1]]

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
    ['header', '#board', '#inspector', 'footer'], ['#transport', '.track-wrap', '#jump-controls', '.dock'],
    ['header', '#toast', '#inspector', 'footer'], ['#close', '#review-page', '#evidence-family'],
    ['#zoom', '#following', '#heat-legend', '#spotlight', '#scale']]) {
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
  for (const s of ['body', '#review-panel', '#evidence-panel', '#inspector', '.match', '.scoreboard', '.actions']) {
    if ($(s).scrollWidth > $(s).clientWidth + 1) faults.push(s + ' overflow')
  }
  for (const n of document.querySelectorAll('.analysis :is(button,select,summary)')) {
    const r = n.getBoundingClientRect()
    if (r.width && (r.width < 43.99 || r.height < 43.99)) faults.push('target ' + (n.id || n.tagName))
  }
  for (const selector of ['#evidence-family', '#review-page']) {
    const r = box(selector)
    if (r.width && !$(selector).contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2))) {
      faults.push('covered ' + selector)
    }
  }
  if (innerWidth <= 499 && innerHeight <= 572) {
    if (!$('#review-panel').scrollTop && box('#review-round').bottom > box('#review-panel').bottom + 1) {
      faults.push('clipped round selector')
    }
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
  for (const [w, h, dpr] of viewports) {
    await resize(w, h, dpr)
    if (w === 500) {
      const camera = new Camera(boundsOf(new Replay(data)))
      const { width, height } = await rect('#board')
      camera.width = width
      camera.height = height
      for (const zoom of [1, 1.25, 1.5625]) {
        if (zoom !== 1) await click('#zoom-in')
        camera.zoom = zoom
        const pixels = (await rect('#scale span')).width
        assert.ok(pixels > 0 && Math.abs(parseFloat(await text('scale')) * 100 * camera.scale - pixels) < 0.1)
        await verify('map scale', w, h)
      }
      await click('#reset')
    }
    for (const page of ['scope','summary','economy','fights','output']) {
      await select('#review-page', page)
      if (page==='output') await check('!!document.getElementById("view-preview")')
      await verify(page, w, h)
      if (w === 320) assert.equal(await js('document.querySelector("#review-panel").scrollTop'), 0)
      await js('document.querySelector("#review-panel").scrollTop = 99999')
      await verify(page + ' after scrolling', w, h)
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
  assert.equal(await js('document.getElementById("heat-legend").role'), 'img')
  assert.ok(legend.includes(format(lang,'reviewCoverage')))
  const replay = new Replay(data), camera = new Camera(boundsOf(replay)), area = await rect('#board')
  camera.width = area.width
  camera.height = area.height
  const [x,y] = apply(camera.matrix, 95, 95)
  async function chooseCell() {
    const before = await position()
    await clickAt(area.x+x, area.y+y)
    assert.equal(await position(), before, 'overlapping map hits await the analyst’s choice')
    await click('#player-choices [data-cell]')
  }
  await chooseCell()
  assert.equal(await position(), 200)
  assert.equal(await text('review-cell'), format(lang, 'coveredCell', 18))
  await seek(48000)
  await chooseCell()
  await ready()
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
  await select('#review-mode','coverage')
  await click('#review-apply')
  await ready()
  await chooseCell()
  await ready()
  assert.equal(await position(), 200)
  assert.equal(await text('review-cell'), '')
  assert.ok((await text('review-caption')).includes(format(lang,'noMatchingRounds')))
  await seek(9000)
  await ready()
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

async function longMatch(client, work, lang) {
  const { evaluate: js } = client
  const { check, click, file, key, resize, tick } = controls(client)
  const fixture = scenario()
  for (let id=5; id<=9; id++) {
    fixture.players.push({id, agent:null, team:id<8?'Red':'Blue', label:'Player '+id})
    fixture.tracks.push({p:id, samples:[0,id*200,0,0,0,0]})
  }
  fixture.map.name = 'Extended'
  fixture.rounds = Array.from({length:40}, (_,i) => {
    const start = i * 10000
    return { ...fixture.rounds[0], number:i+1, sourceNumber:i, start, live:start+100,
      post:start+9000, end:start+10000, winner:i%2?'Blue':'Red',
      attack:i<12 || i>=24 && i%2===0 ? 'Red':'Blue' }
  })
  const path = join(work,'extended.json')
  writeFileSync(path, JSON.stringify(fixture))
  await file('#file', [path])
  await check('document.getElementById("map-name").textContent === "Extended"')
  const counts = () => js('["attack-count","defend-count"].map(id=>document.getElementById(id).textContent)')
  assert.deepEqual(await counts(), ['5/5','4/4'])
  await js(`{const box=document.getElementById('hide-results')
    box.checked=true;box.dispatchEvent(new Event('change'))}`)
  const headings = () => js('Array.from(document.querySelectorAll("#strip span"),n=>n.textContent || n.title).filter(Boolean)')
  for (const [width,height] of [[320,480],[931,480],[1500,920]]) {
    await resize(width,height)
    await click('[data-round="0"]')
    assert.deepEqual(await headings(), [])
    await click('[data-round="23"]')
    assert.deepEqual(await headings(), [format(lang,'switch')])
    await click('[data-round="38"]')
    assert.deepEqual(await headings(), [format(lang,'halfLabel'), format(lang,'overtime')])
    await js('document.querySelector("#strip .current").focus()')
    await key('ArrowRight')
    assert.equal(await js('document.activeElement.dataset.round'), '39')
    assert.equal(await js('document.getElementById("round-number").textContent'), 'R40')
    assert.ok(await js(`(()=>{const a=document.activeElement.getBoundingClientRect()
      const s=document.querySelector('#strip').getBoundingClientRect()
      return a.left>=s.left-1&&a.right<=s.right+1})()`))
    await js(`{const s=document.getElementById('seek');s.value=s.max;s.dispatchEvent(new Event('input'))}`)
    await tick()
    assert.equal(await js('Number(document.querySelector("#seek").value)'), 400000)
    await key('ArrowLeft')
    assert.equal(await js('document.activeElement.dataset.round'), '38')
    await click('[data-round="6"]')
    assert.deepEqual(await headings(), [])
  }
  fixture.map.name = 'Late arrival'
  fixture.players.push({id:10,agent:null,team:'Blue',label:'Player 10'})
  fixture.tracks.push({p:10,samples:[500,2000,0,0,0,0]})
  fixture.events = [{t:650,kind:'revive'}]
  fixture.provenance.diagnostics.unknownRevive=1
  writeFileSync(path, JSON.stringify(fixture))
  await file('#file',[path])
  await check('document.getElementById("map-name").textContent === "Late arrival"')
  assert.deepEqual(await counts(), ['—','—'])
  assert.equal(await js('document.querySelector("#defend-count").title.includes('+JSON.stringify(format(lang,'aliveUnknown'))+')'), true)
  for (const t of [500,650,510,200]) {
    await js(`{const s=document.querySelector('#seek');s.value=${t};s.dispatchEvent(new Event('input'))}`)
    await tick()
    assert.deepEqual(await counts(), t>=500 && t<650 ? ['5/5','5/5'] : ['—','—'])
  }
}

// A v1 view can contain only actor paths, a one-round game with no side data,
// or more roster slots than the ten numeric shortcuts. None imply a five-player team.
async function irregularRosters(client, work, lang) {
  const { evaluate: js } = client
  const { check, file, key, resize, tick } = controls(client)
  const path = join(work, 'paths.json')
  for (const [name, size, roster, teams] of [
    ['Track review', 14, 'actors', false], ['No sides', 12, 'players', true],
    ['No teams', 20, 'players', false], ['Incomplete teams', 11, 'players', 'partial'],
  ]) {
    const { provenance } = scenario()
    provenance.roster = roster
    const players = Array.from({ length: size }, (_, i) => ({
      id: i + 1, label: 'Player ' + (i + 1), agent: null, team: teams ? i % 2 ? 'Red' : 'Blue' : null,
    }))
    if (teams === 'partial') players.at(-1).team = null
    const rounds = [{ number: 1, start: 0, live: 0, end: 720000 }]
    const tracks = players.map(({ id: p }) => ({ p, samples: [0,p*420,0,0,45,0] }))
    writeFileSync(path, JSON.stringify({ format:'vrfview', version:1, map:{ name }, players,
      tracks, rounds, states:[], events:[], provenance }))
    await file('#file', [path])
    await check('document.getElementById("map-name").textContent === ' + JSON.stringify(name))
    const pair = suffix => js(`['attack','defend'].map(k=>document.getElementById(k+'-${suffix}').textContent)`)
    const complete = teams === true
    const count = roster === 'actors' ? String(size/2) : complete ? '6/6' : '—'
    assert.deepEqual(await pair('count'), [count,count])
    assert.deepEqual(await pair('score'), complete ? ['00','00'] : ['–','–'])
    const roles = complete ? ['Red','Blue'] : ['paths',teams ? 'Blue' : 'paths']
    assert.deepEqual(await pair('role'), roles.map(k => format(lang,k)))
    const title = await js('document.getElementById("attack-count").title')
    if (roster === 'actors') assert.ok(title.includes(format(lang,'activeTracks',size/2)))
    else if (!complete) assert.ok(title.includes(format(lang,'aliveUnknown')))
    assert.equal(await js('document.querySelectorAll(".players .player").length'), size)
    assert.equal(await js('document.querySelectorAll(".players .player .badge b").length'), 10)
    for (const [w,h] of [[320,480],[500,390],[625,480],[931,480],[1500,920]]) {
      await resize(w,h)
      await tick()
      assert.deepEqual(await js('(' + layout.toString() + ')()'), [], lang + ' ' + name + ' ' + w)
    }
    await key('0')
    await tick()
    assert.equal(await js('document.querySelectorAll(".players .player.selected").length'), 1)
  }
}

async function evidence(client, work, lang) {
  const { evaluate: js } = client
  const { check, tick, file, resize, pointerClick: click, select, key } = controls(client)
  const text = id => js(`document.getElementById("${id}").textContent`)
  const position = () => js('Number(document.querySelector("#seek").value)')
  const data = evidenceFixture(), panel = '#evidence-family'
  for (const track of data.tracks) {
    for (const time of [100,110,220]) track.samples.push(time,...track.samples.slice(1,6))
  }
  const load = async (doc, name) => {
    doc.map.name = name
    const path = join(work, name + '.json')
    writeFileSync(path, JSON.stringify(doc))
    await file('#file', [path])
    await check(`document.getElementById('map-name').textContent === "${name}"`)
    await click('#map-settings')
    await click('#evidence')
  }
  const seek = async t => {
    await js(`{const s=document.querySelector('#seek');s.value=${t};s.dispatchEvent(new Event('input'))}`)
    await tick()
  }
  await js(`{
    const box = document.getElementById('hide-results')
    box.checked=false
    box.dispatchEvent(new Event('change'))
    const ctx = document.getElementById('board').getContext('2d'), stroke=ctx.stroke
    window.pathInk=[]
    ctx.stroke=function(...args) {
      if(['#a7e7ff','#8cffaa'].includes(ctx.strokeStyle)) window.pathInk.push([ctx.strokeStyle,ctx.lineWidth])
      return stroke.apply(this,args)
    }
  }`)
  await load(data, 'Grid')
  assert.equal(await text('panel-title'), format(lang, 'evidence'))
  assert.equal(await js('document.querySelectorAll("[data-record]").length'),16)
  await resize(320,480,3)
  await click('#evidence-next')
  await js('document.getElementById("evidence-panel").scrollTop = 190')
  for (const [w,h] of [[931,480],[1500,920]]) {
    await resize(w,h)
    assert.deepEqual(await js('(' + layout.toString() + ')()'), [], lang + ' scrolled page at ' + w)
  }
  await click('#evidence-prev')
  for (const [w,h,dpr] of viewports) {
    await resize(w,h,dpr)
    for (const family of ['wallPaths','votes','gunRequests','spikeClocks']) {
      await select(panel, family)
      const faults = await js('(' + layout.toString() + ')()')
      assert.deepEqual(faults, [], [lang,w,h,family,...faults].join(' '))
      if (w === 320) assert.equal(await js('document.querySelector("#evidence-panel").scrollTop'), 0)
      await js('document.querySelector("#evidence-panel").scrollTop = 99999')
      const scrolled = await js('(' + layout.toString() + ')()')
      assert.deepEqual(scrolled, [], [lang,w,h,family,'after scrolling',...scrolled].join(' '))
    }
  }
  for (const [family, snippet] of [
    ['wallPaths',format(lang,'pathMeasure',3)],['transfers','→'],['weaponPickups',format(lang,'selfPickup')],
    ['ultSteps',format(lang,'ultBalance',2,1,2)],['ultUses',format(lang,'repeatMarker')],['orbPickups',format(lang,'orbPickups')],
    ['skillLineage',format(lang,'eventRef',3)],['activeEffects',format(lang,'endUnknown')],['votes',format(lang,'voteTally',4,0,4)],
    ['timerPauses',format(lang,'timerRunning')],['matchEnd',format(lang,'playedScore',1,0)],['spikeClocks',format(lang,'timerAudit',7,1,1)]
  ]) {
    await select(panel,family)
    const contents=await text('evidence-records')
    assert.ok(contents.includes(snippet), [lang,family,contents].join(' '))
    if (family === 'activeEffects') assert.ok(contents.includes(format(lang,'effectCloud')))
    assert.ok(await js('Array.from(document.querySelectorAll("[data-record]")).every(b=>b.getAttribute("aria-label")?.length>5)'))
  }
  await select(panel,'wallPaths')
  await js('document.querySelector("[data-record]").focus()')
  await key('Enter')
  assert.ok(await js('!document.getElementById("evidence-selection").hidden'), 'Enter opens the measured record')
  assert.equal(await position(),100)
  await click('#point-next')
  assert.equal(await position(),110)
  await click('#point-next')
  assert.equal(await position(),220)
  assert.ok((await text('evidence-position')).includes('9 / 0 / 3'))
  assert.ok(await js('window.pathInk.some(([color,w])=>color==="#8cffaa" && w===1.5)'))
  await click('#path-to-frame')
  assert.equal(await js('document.getElementById("review-page").value'), 'output')
  await check('!!document.getElementById("frame-preview") && !document.getElementById("review-export").disabled')
  await click('#frame-preview')
  assert.ok((await text('frame-message')).includes(format(lang,'pathMeasure',3)))
  assert.ok(await js(`(()=>{
    const c=document.getElementById('frame-image')
    const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    for(let i=0;i<a.length;i+=4)if(a[i]===255 && a[i+1]===198 && a[i+2]===92)return true
    return false
  })()`), 'the paused path is drawn on the clean frame')
  await click('#map-settings')
  await click('#evidence')
  assert.equal(await js('document.getElementById("frame-image").width'),0)
  assert.ok(await js('document.getElementById("evidence-selection").hidden'), 'a frame consumes its path handoff once')
  await click('[data-record="0"]')
  await click('#point-next')
  await click('#point-next')
  await click('#point-previous')
  assert.equal(await position(),110)
  await click('#evidence-before')
  await check('document.getElementById("seek").value === "110" && document.getElementById("evidence-selection").hidden && ' +
    'document.getElementById("play").getAttribute("aria-label") === ' + JSON.stringify(format(lang, 'play')))
  // Begin recording after the switch. A queued repaint can still draw the preceding frame.
  await js('document.getElementById("evidence-paths").click(); window.pathInk=[]')
  await seek(299)
  assert.equal(await js('window.pathInk.length'),0)
  await click('#evidence-paths')
  await click('[data-panel="layers"]')
  await click('#hide-results')
  await click('#layers-panel [data-panel="evidence"]')
  await select(panel,'spikeClocks')
  assert.equal(await text('evidence-records'),'')
  await seek(4900)
  assert.ok((await text('evidence-records')).includes(format(lang,'timerAudit',7,1,1)))
  await select(panel,'matchEnd')
  assert.equal(await text('evidence-records'),'')
  await seek(5000)
  assert.ok((await text('evidence-records')).includes(format(lang,'playedScore',1,0)))
  assert.ok(await js(`(()=>{const s=document.querySelector('#seek');s.value=100;s.dispatchEvent(new Event('input'))
    return !document.getElementById('evidence-records').childElementCount &&
      !document.getElementById('evidence-caption').textContent && !document.querySelector('#provenance pre')})()`))
  await tick()
  await select(panel,'wallPaths')
  assert.ok((await text('evidence-records')).includes(format(lang,'pathMeasure',1)))
  await key('Escape')
  assert.equal(await js('document.activeElement.dataset.panel'),'layers')
  data.review.wallPaths[0].pieces[0][0][1]=null
  await load(data, 'Partial')
  assert.ok(await js('document.getElementById("hide-results").checked'))
  assert.equal(await text('evidence-issues'),format(lang,'evidenceHide'))
  await click('[data-panel="layers"]')
  await click('#hide-results')
  await click('#layers-panel [data-panel="evidence"]')
  assert.ok((await text('evidence-issues')).includes(format(lang,'reviewInvalid')))
  await select(panel,'gunRequests')
  assert.equal(await js('document.querySelectorAll("[data-record]").length'),3)
  // Long quarantine warnings must leave the one supported family within reach.
  for (const family of Object.keys(data.review)) {
    if (family !== 'revision' && family !== 'gunRequests') data.review[family] = null
  }
  await load(data, 'Quarantined')
  await select(panel,'gunRequests')
  assert.equal(await js('document.querySelectorAll("[data-record]").length'),3)
  assert.ok((await text('evidence-issues')).split(format(lang,'reviewInvalid')).length > 10)
  for (const [w,h,dpr] of viewports) {
    await resize(w,h,dpr)
    for (const offset of [0, 99999]) {
      await js('document.getElementById("evidence-panel").scrollTop = ' + offset)
      assert.deepEqual(await js('(' + layout.toString() + ')()'), [], [lang,w,h,'warnings',offset].join(' '))
    }
  }
  data.review.revision=8
  await load(data, 'Unsupported')
  assert.ok((await text('evidence-issues')).includes(format(lang,'reviewVersion')))
  assert.ok(await js('document.getElementById("evidence-body").hidden'))
  assert.ok(await js('document.getElementById("evidence-family").hidden'))
  await seek(1600)
  assert.equal(await position(),1600)
}

async function comparison(client, work, lang) {
  const {evaluate:js}=client
  const {click,check,tick,resize,file,select}=controls(client)
  const data=scenario()
  data.map.name='Confirmed outcomes'
  for (const r of data.rounds) {
    r.hasPlayedResult=true
    r.winner=r.number<5?'Red':'Blue'
  }
  Object.assign(data.provenance,{source:'vrfkit',projection:'enriched',build:'++Ares-Core+release-13.11',
    extractors:{rounds:{status:'ok'},match_observations:{status:'ok'}}})
  data.provenance.layers.transitions='present'
  data.review={revision:1,transitions:data.rounds.flatMap(r=>[
    {r:r.number,t:r.start,phase:'buy'},{r:r.number,t:r.post,phase:'result'}])}
  const fixture=join(work,'outcomes.json'), input=join(work,'comparison.json')
  writeFileSync(fixture,JSON.stringify(data))
  writeFileSync(input,JSON.stringify({schema:'vrfkit.compare',definitions:1,version:1,profile:'match_report_v1',
    build:'13.11',scope:{perspective:'role_population',role:'attack'},metrics:{win:{observed:3,eligible:6,unknown:0}}}))
  await file('#file',[fixture])
  await check('document.getElementById("map-name").textContent==="Confirmed outcomes"')
  if(await js('document.getElementById("hide-results").checked')) await click('#hide-results')
  await click('#review')
  await select('#review-side','attack')
  await select('#review-round','range')
  await select('#review-to','5')
  await click('#review-apply')
  await check('!document.getElementById("review-export").disabled')
  await select('#review-page','summary')
  const output='document.getElementById("review-imported").textContent'
  await file('#review-input',[input])
  await check(output+'.includes("+30")')
  assert.ok((await js(output)).includes(format(lang,'reviewDelta','+30')))
  for(const [w,h] of [[320,480],[931,480],[1500,920]]) {
    await resize(w,h)
    assert.deepEqual(await js('('+layout.toString()+')()'),[])
  }
  await click('#review-pin')
  assert.equal(await js(output),'')
  writeFileSync(input,'{"version":1}')
  await file('#review-input',[input])
  await check(output+'==='+JSON.stringify(format(lang,'reviewFileError')))
  assert.ok(await js('!document.getElementById("review-carry").disabled'))
  await click('#hide-results')
  await tick()
  assert.equal(await js(output),'')
  assert.ok(await js('document.getElementById("review-import").disabled'))
  await click('#hide-results')
}

async function sharing(client, lang) {
  const {evaluate:js}=client
  const {click,check,resize,select,tick}=controls(client)
  const value=id=>js('document.getElementById("'+id+'").value')
  const inspect=async text=>{
    await js('{const code=document.getElementById("view-text");code.value='+JSON.stringify(text)+';code.dispatchEvent(new Event("input"))}')
    await click('#view-preview')
  }
  if (await js('document.getElementById("review-panel").hidden')) await click('#review')
  await select('#review-page','output')
  await check('!!document.getElementById("view-preview")')
  const start=await value('seek')
  const code='#review=1&r=3&ms=1000&rs=2-4.7&side=all&who=pick&hm=positions'
  const ink='&ink=a0.4.9.16.9'
  await inspect(code+ink)
  await click('#view-apply')
  assert.equal(await value('seek'),start)
  assert.equal(await js('document.getElementById("view-show").checked'),false)
  await select('#view-player','1')
  for (const [w,h] of [[320,480],[931,480],[1500,920]]) {
    await resize(w,h)
    assert.deepEqual(await js('('+layout.toString()+')()'),[])
  }
  await click('#view-apply')
  await check('!document.getElementById("review-export").disabled')
  assert.equal(await value('seek'),'21000')
  assert.equal(await value('review-player'),'1')
  assert.equal(await value('review-round'),'selection')
  assert.equal(await js('document.getElementById("view-remove").hidden'),true)
  await click('#view-show')
  await click('#view-apply')
  await check('!document.getElementById("review-export").disabled')
  assert.equal(await js('document.getElementById("view-remove").hidden'),false)
  assert.ok(await js('document.getElementById("undo").disabled'))
  await click('#view-create')
  assert.equal(await value('view-text'),code)
  await js('Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.copied=text}}})')
  await click('#view-copy')
  assert.equal(await js('window.copied'),code)
  await js('location.hash="#review=1&r=9&ms=0&rs=all&side=all&hm=off"')
  await check('document.getElementById("view-checked").hidden')
  assert.equal(await value('seek'),'21000')
  await inspect(code+'&assets=on')
  assert.ok(await js('document.getElementById("view-checked").hidden'))
  await click('#view-apply')
  assert.equal(await value('seek'),'21000')
  await click('#view-remove')
  await click('#frame-options summary')
  await js(`{
    const canvas=document.getElementById('frame-image')
    const context=canvas.getContext('2d',{alpha:false})
    window.labels=[]
    const write=context.fillText.bind(context)
    context.fillText=(text,...args)=>{window.labels.push(text);write(text,...args)}
    context.drawImage=()=>{throw Error('unexpected artwork')}
  }`)
  await click('#frame-preview')
  const drawn=await js(`(()=>{
    const canvas=document.getElementById('frame-image')
    return [canvas.width,canvas.height,canvas.hidden,window.labels.some(s=>/Player|Confirmed|Practice/.test(s))]
  })()`)
  assert.deepEqual(drawn,[1440,810,false,false])
  assert.ok((await js('window.labels')).includes(format(lang,'attack')))
  await js(`{
    const canvas=document.getElementById('frame-image'), save=document.getElementById('frame-save')
    const original=canvas.toBlob
    for(const method of [fn=>fn(null),()=>{throw Error('unavailable')}]) {
      canvas.toBlob=method
      save.click()
      if(save.disabled||save.hidden||!document.getElementById('frame-message').textContent)throw Error('missing retry')
    }
    canvas.toBlob=original
  }`)
  const png=await js(`(async()=>{
    let saved,timer
    const url=URL.createObjectURL, click=HTMLAnchorElement.prototype.click
    URL.createObjectURL=blob=>{saved=blob;return url(blob)}
    try {
      const name=await new Promise((ok,fail)=>{
        timer=setTimeout(()=>fail(Error('PNG encoder timed out')),20000)
        HTMLAnchorElement.prototype.click=function(){ok(this.download)}
        document.getElementById('frame-save').click()
      })
      return [saved.type,name,Array.from(new Uint8Array(await saved.slice(0,8).arrayBuffer()))]
    } finally {clearTimeout(timer);URL.createObjectURL=url;HTMLAnchorElement.prototype.click=click}
  })()`)
  assert.deepEqual(png,['image/png','review-frame.png',[137,80,78,71,13,10,26,10]])
  assert.equal(await js('document.getElementById("frame-image").width'),0)
  await click('#frame-preview')
  await js(`{
    const canvas=document.getElementById('frame-image'), original=canvas.toBlob, url=URL.createObjectURL
    let pending
    canvas.toBlob=fn=>{pending=fn}
    URL.createObjectURL=()=>{window.staleFrame=true;throw Error('unexpected export')}
    try {
      document.getElementById('frame-save').click()
      const s=document.getElementById('seek');s.value=20000;s.dispatchEvent(new Event('input'))
      pending(new Blob(['test']))
    } finally {canvas.toBlob=original;URL.createObjectURL=url}
  }`)
  assert.ok(await js('!window.staleFrame && !document.getElementById("frame-image").width'))
  await tick()
  await click('#hide-results')
  await inspect('#review=1&r=2&ms=500&rs=current&side=all&hm=off')
  await click('#view-apply')
  assert.equal(await value('seek'),'10500')
  assert.equal(await js('document.getElementById("hide-results").checked'),true)
  assert.equal(await js('document.getElementById("heat").getAttribute("aria-pressed")'),'false')
  await click('#hide-results')
  await click('#demo')
  await check('!document.getElementById("save-demo").hidden')
  await click('#review')
  await select('#review-page','output')
  await check('!!document.getElementById("view-preview")')
  const demo=await value('seek')
  await click('#view-preview')
  await click('#view-apply')
  assert.equal(await value('seek'),demo)
  await js('history.replaceState(null,"",location.pathname+location.search)')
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
    await longMatch(client, work, lang)
    await irregularRosters(client, work, lang)
    await evidence(client, work, lang)
    await comparison(client, work, lang)
    await sharing(client, lang)
    assert.deepEqual(faults, [])
    console.log(lang, 'coaching, evidence, ' + viewports.length + ' layouts, uneven and unassigned rosters, comparison, view code, frame export and spoiler limits passed')
  }
} finally {
  await client?.close()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
