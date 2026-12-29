/** Synthetic, local-only Chromium checks. Paint traces and screenshots live only in memory. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { parseBundle } from '../dist/importers.js'
import { format } from '../dist/i18n.js'
import { ramp } from '../dist/heat.js'
import { preciseTime, Replay } from '../dist/playback.js'
import { synthetic } from '../tests/fixtures/review.mjs'
import { controls, viewerServer } from './browser-tools.mjs'
import { chromium } from './chrome.mjs'

function execute() {
  const data = synthetic()
  const positions = [[-855,95],[465,90],[90,95],[-490,90],[475,95],[480,100],
    [-1560,-1160],[-1340,1240],[1740,-620],[1650,1350]]
  data.map.name = 'Practice grid'
  data.players = positions.map((_, i) => ({ id: i + 1, team: i < 3 || i === 6 || i === 7 ? 'Red' : 'Blue', agent: null,
    label: i === 2 ? 'Player 3 · 연습용 긴 이름 · Practice' : 'Player ' + (i + 1) }))
  data.rounds = [0,18000,36000].map((start, i) => ({ start, number: i + 1, live: start + 1000,
    post: start + 17000, end: start + 18000, attack: ['Red','Blue'][i], winner: 'Red', result: 'elimination' }))
  data.provenance.layers = { players: 'present', kill: 'present', plant: 'present' }
  data.tracks = positions.map(([x, y], i) => ({ p: i + 1, samples: Array.from({ length: 271 }, (_, k) =>
    [200 * k, x, y, 0, i * 45, 0]).flat() }))
  data.states = data.rounds.flatMap(({ start: t }) => data.players.map(({ id: p }) => ({ t, p, credits: 100 })))
  data.events = data.rounds.flatMap(({ start }) => [
    { t: 1600, kind: 'wall', p: 1, end: 11000, points: [[-980,450],[240,450],[1030,450]], times: [1600,6000,8000] },
    { t: 1700, kind: 'smoke', p: 1, end: 10000, at: [475,95,0], radius: 810, slot: 5 },
    { t: 1800, kind: 'smoke', p: 2, end: 10000, at: [475,95,0], radius: 805, slot: 5 },
    { t: 2500, kind: 'plant', p: 1, at: [475,95,0], site: 'A' },
    { t: 2800, kind: 'patch', active: true, p: 1, end: 8500, points: [[-570,-320],[120,-320],[120,80],[-570,80]] },
    { t: 3000, kind: 'ground', p: 2, end: 8100, at: [60,-210,0], radius: 390, slot: 4 },
    { t: 3800, kind: 'cells', p: 1, end: 8200, points: [[50,20],[50,40],[330,80]] },
    { t: 3900, kind: 'trap', p: 3, end: 11000, at: [500,-360,0], referenceRadius: 265 },
    { t: 5100, kind: 'defusing', p: 6, end: 9500 },
    { t: 5550, kind: 'ability', projectile: true, p: 1, end: 6440, slot: 4, at: [-1650,95,0],
      motion: [5550,-1650,95,0,5800,-640,95,0,6000,740,95,0,6200,1720,95,0] },
    { t: 5600, kind: 'kill', p: 4, target: 2, at: [465,90,0] },
    { t: 5980, kind: 'shot', p: 1, at: [-855,95,0], vector: [1,0,0], extraVectors: [[.8,.6,0],[.8,-.6,0]] },
    { t: 6000, kind: 'kill', p: 1, target: 5, at: [475,95,0] },
    { t: 9550, kind: 'defuse', p: 6 },
  ].map(e => {
    e.t += start
    if (e.end) e.end += start
    if (e.times) e.times = e.times.map(t => t + start)
    if (e.motion) for (let i = 0; i < e.motion.length; i += 4) e.motion[i] += start
    return e
  }))
  data.review = { revision: 1, wallPaths: [{ route: 'screen', p: 1, baseEvents: [0],
    pieces: [[[1600,-980,450,0],[6000,240,450,0],[8000,1030,450,0]]], active: [{ t: 2000, end: 10000 }] }] }
  return data
}
const packed = gzipSync(JSON.stringify(execute()))
const replay = new Replay(await parseBundle(new Blob([packed])))
assert.ok(replay.data.review?.wallPaths?.length)
assert.equal(replay.frame(6000).spike.status, 'defusing')

// Installed before the first render. No viewer-side debug API, persisted
// screenshot, clipboard data or replay payload is needed by these checks.
function coldProbe() {
  const probe = window.probe = { starts: [], allocations: 0, fields: 0, cancelled: 0, stale: 0, announcements: 0, frames: 0 }
  for (const name of ['Uint8Array','Uint32Array','Float32Array','Float64Array']) {
    window[name] = new Proxy(window[name], { construct(target, args) {
      if (args[0] === 480 * 480) {
        probe.allocations++
        if (name === 'Float32Array') probe.fields++
      }
      return Reflect.construct(target, args)
    } })
  }
}

function engineProbe(Engine) {
  const start = Engine.prototype.start
  Engine.prototype.start = function(filter, opts) {
    window.probe.starts.push([opts.playhead, opts.raster])
    const job = start.apply(this, arguments)
    if (!probe.replace) return job
    probe.replace = false
    let pending = true
    // Replace the source immediately after the first yielded slice. Any
    // subsequent call on this job would reuse the disposed source's grid.
    return {
      step(budget) {
        if (!pending) { probe.stale++; return job.step(budget) }
        pending = false
        queueMicrotask(() => document.getElementById('demo').click())
        return job.step(0)
      },
      cancel() { probe.cancelled++; job.cancel() },
    }
  }
}

function paintProbe(Labels) {
  const $ = id => document.getElementById(id)
  Object.assign(window, { $, go(time, kill = false) {
    const event = kill && board.replay.data.events.find(e => e.kind === 'kill' && e.t === time)
    transport.jump(time, event || undefined)
  }, frame: () => transport.frame(), view: () => board, panel: () => coaching.panel, refresh })
  new MutationObserver(() => probe.announcements++).observe($('inspect-status'), { childList: true, subtree: true })
  const draw = Board.prototype.draw
  Board.prototype.draw = function(...args) {
    if (transport.running) probe.frames++
    return draw.apply(this, args)
  }
  // Record a single explicit paint. Wrap native verbs only while probing.
  window.tickWidths = () => {
    const canvas = hud.timeline.bands, ctx = canvas.getContext('2d')
    const data = ctx.getImageData(0,0,canvas.width,canvas.height).data
    const widths = []
    let run = 0
    for (let k=0; k<data.length; k+=4) {
      if (data[k]===130 && data[k+1]===149 && data[k+2]===161 && data[k+3]===255) run++
      else if (run) { widths.push(run); run=0 }
    }
    return [...new Set(widths)]
  }
  window.paint = (surface = 'board', extra) => {
    const canvas = extra ? document.createElement('canvas') : surface === 'ticks' ? hud.timeline.bands : $(surface)
    const ctx = canvas.getContext('2d'), calls = [], labels = [], restore = []
    const wrap = (target, key, operation) => {
      const original = target[key]
      restore.push(() => target[key] = original)
      target[key] = function(...args) { return operation(original.apply(this, args), ...args) }
    }
    let path = []
    wrap(Labels.prototype, 'reserve', (ok, [x,y], w,h) => {
      if (ok) labels.push({ x,y,w,h })
      return ok
    })
    for (const k of ['beginPath','moveTo','lineTo','rect','arc','closePath','fill','stroke','fillRect','fillText']) {
      wrap(ctx, k, (value, ...args) => {
        if (k === 'beginPath') path = []
        else if (['stroke','fill','fillRect','fillText'].includes(k)) {
          const tint = k === 'stroke' ? ctx.strokeStyle : ctx.fillStyle
          calls.push({ k, args, path, width: ctx.lineWidth, dash: ctx.getLineDash(),
            tint: typeof tint === 'string' ? tint : 'gradient' })
        } else path.push([k, ...args])
        return value
      })
    }
    try {
      if (extra) extra(canvas)
      else if (surface === 'board') board.draw(frame(), performance.now())
      else hud.timeline.update(frame(), hud.timeline.measure())
    } finally { for (const f of restore.reverse()) f() }
    return { calls, labels }
  }
}

async function start(lang, temp) {
  const { server, base } = await viewerServer(packed, undefined, { serve(file, req, res) {
    if (!['main.js','coaching/index.js'].includes(file)) return
    const hooks = file === 'main.js'
      ? 'import { Labels as ProbeLabels } from "./labels.js"; (' + paintProbe + ')(ProbeLabels)'
      : '(' + engineProbe + ')(CoachingEngine)'
    res.end(readFileSync(join('dist', file), 'utf8') + '\n;' + hooks)
    return true
  } })
  let client
  const close = async () => { await client?.close(); server.close() }
  try {
    client = await chromium(join(temp, lang), { localOnly: true })
    return await ready(client, lang, base, close)
  } catch (error) {
    await close()
    throw error
  }
}

async function ready(client, lang, base, cleanup) {
  const { send, evaluate: js } = client
  const ui = controls(client)
  const errors = []
  client.on('Runtime.exceptionThrown', () => errors.push('page error'))
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Accessibility.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + coldProbe + ')()' })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await ui.resize(1280, 720)
  await send('Page.navigate', { url: base + '/?assets=off&lang=' + lang + '&bundle=sample.vrfview.json.gz' })
  await ui.check('window.view && $("map-name").textContent === "Practice grid" && view().evidence !== undefined')
  await ui.tick()
  return { ...ui, lang, js, send, tr: (key, ...args) => format(lang, key, ...args),
    async close() { await cleanup(); assert.deepEqual(errors, []) } }
}

async function checkFirstHeat({ js, check, click, tick }) {
  // The import is still pending when the second jump supersedes its playhead.
  await js('go(4100); $("heat").click(); go(24000)')
  await check('!!view().reviewGrid?.raster')
  assert.deepEqual(await js('probe.starts'), [[24000,true]])
  assert.deepEqual(await js('panel().snapshot.rounds'), [2])
  assert.ok(await js('probe.fields === 1 && $("review-panel").hidden'))
  await click('#heat')
  await js('go(6000)')
  await tick()
  assert.ok(await js('!view().reviewGrid && probe.starts.length === 1'))
}

async function checkWatch({ js, tick, click, key, check, send, tr }) {
  assert.ok(await js('view().reduceMotion && !$("assets").checked && !view().art.map'))
  await click('#play')
  await check('probe.frames >= 100', 30000)
  assert.ok(await js('!probe.starts.length && !probe.allocations && !probe.announcements && !panel()'))
  assert.ok(await js(`!performance.getEntriesByType("resource").some(r=>
    ["/coaching/index.js", "/board-inspect.js", "/heat.js"].some(name=>r.name.endsWith(name)))`))
  await js('$("inspect").focus()')
  await key('Enter')
  const t = await js('frame().t')
  await check('document.activeElement === $("inspect-list")')
  await tick()
  assert.equal(await js('frame().t'), t)
  assert.ok(await js('document.activeElement === $("inspect-list") && view().reticle !== undefined'))
  const { nodes } = await send('Accessibility.getFullAXTree')
  const named = (role, title) => nodes.find(n => n.role.value === role && n.name?.value === title)
  assert.equal(named('Canvas', tr('tactical'))?.description?.value, tr('inspectHelp'))
  assert.ok(named('button', tr('inspectMap')))
  assert.ok(named('listbox', tr('inspectList', 1, 1)))
  assert.ok(nodes.some(n => n.role.value === 'status' && n.properties.some(p => p.name === 'live' && p.value.value === 'polite')))
  const before = await js('view().camera.center')
  await key('ArrowRight')
  assert.notDeepEqual(await js('view().camera.center'), before)
  assert.equal(await js('frame().index'), 0)
  await key('Escape')
  assert.ok(await js('document.activeElement === $("inspect") && !view().reticle'))
  await key('ArrowRight')
  assert.equal(await js('frame().index'), 1)
  await key('ArrowLeft')
  const count = await js('probe.announcements')
  await click('#play')
  await check('probe.frames>115')
  await click('#play')
  assert.equal(await js('probe.announcements'), count)
  await click('#reset')
}

const stacked = `go(6000,true)
  view().focus(3)
  {
    const e=view().evidence
    e.selected=e.index.all.items.find(i=>i.trace)
    e.vertex=1
  }`

async function checkExecute({ js, tick, click }) {
  await click('#analyze')
  await js(stacked)
  await js(`{
    const s = view().sketch
    s.tool='pen'
    s.begin(0,[200,300]); s.move([360,480]); s.finish()
    s.tool='pan'
  }`)
  await tick()
  await tick()
  assert.ok(await js('view().evidence.replaces(frame().effects.find(e=>e.kind==="wall"))'))
  const { calls, labels } = await js('paint()')
  const text = value => c => c.k === 'fillText' && c.args[0] === value
  const stroke = (tint, w) => c => c.k === 'stroke' && c.tint === tint && Math.abs(c.width - w) < .01
  const meters = replay.engagement(replay.kills[0][1]).meters.toFixed(1) + ' m'
  const order = [c => c.k === 'fill' && c.tint === 'gradient', stroke('#8cffaa',1.5),
    c => c.k === 'stroke' && c.dash.join() === '7,5', stroke('gradient',1.3),
    stroke('#ff786e',2.5), text('A'), text('×'), c => c.k === 'fill' && c.tint === '#15212e',
    c => stroke('#ff786e',2.5)(c) && c.path[0]?.[3] === 20, stroke('#ffffff',1.75), text(meters), stroke('#ffce65',2.6)]
  let index = -1
  for (const find of order) {
    index = calls.findIndex((c, i) => i > index && find(c))
    assert.ok(index >= 0, 'Missing or reordered paint pass ' + order.indexOf(find))
  }
  assert.equal(index, calls.length - 1)
  assert.ok(await js('$("spotlight").textContent.includes(' + JSON.stringify(meters) + ')'))
  const paths = calls.filter(stroke('#8cffaa',1.5))
  assert.equal(paths.length, 1)
  assert.deepEqual(paths[0].path.map(p => p[0]), ['moveTo','lineTo'])
  assert.equal(calls.some(c => c.tint === '#e0fff5'), false)
  assert.equal(calls.filter(stroke('gradient',1.3)).length, 3)
  assert.equal(calls.filter(text('×')).length, 2)
  assert.equal(calls.filter(c => c.k === 'fill' && c.path.length > 20 &&
    c.path.every(([verb,,,w,h])=>verb==='rect' && w===1.5 && h===1.5)).length, 2)
  assert.ok(calls.some(c => stroke('#ff98d7',2)(c) && c.path.length === 12))
  assert.ok(calls.some(c => stroke('#ff98d7',1.5)(c) && c.dash.join() === '5,3'))
  assert.ok(labels.length >= 5)
  for (const [i, a] of labels.entries()) for (const b of labels.slice(i + 1)) {
    assert.ok(Math.abs(a.x - b.x) * 2 >= a.w + b.w + 4 || Math.abs(a.y - b.y) * 2 >= a.h + b.h + 4)
  }
  await js('window.saved = $("board").toDataURL(); go(8300)')
  await tick()
  await js(stacked)
  await tick()
  await tick()
  assert.ok(await js('saved === $("board").toDataURL()'), 'paused frame after round trip')
  await js('delete window.saved; view().evidence.vertex=2; refresh()')
  await tick()
  assert.ok(await js('!view().evidence.inspected'), 'no future path vertex')
  await js('view().evidence.paths=false; refresh()')
  await tick()
  assert.ok(await js('paint().calls.some(c=>c.tint==="#e0fff5")'), 'base wall returns with the trace hidden')
  await js('view().evidence.paths=true; view().evidence.vertex=1; refresh()')
  await tick()
}

async function checkHeat({ js, check, tick, click, select, key, tr }) {
  await click('#map-settings')
  await click('#review')
  await check('!$("review-export").disabled')
  assert.deepEqual(await js('probe.starts'), [[6000,false]])
  assert.ok(await js('view().reviewGrid && !view().reviewGrid.raster && !probe.fields'))
  await key('h')
  await check('!!view().reviewGrid?.raster')
  await tick()
  assert.equal(await js('$("heat-unit").textContent'),tr('relativeDensity'))
  for (const stop of ramp) assert.ok((await js('getComputedStyle($("heat-legend").querySelector("i")).backgroundImage')).includes(
    'rgb(' + stop.join(', ') + ')'))
  await select('#review-round','current')
  await select('#review-mode','coverage')
  await js('$("review-apply").click(); $("review-apply").click()')
  await check('view().reviewGrid?.mode==="coverage" && !!view().reviewGrid.raster')
  await tick()
  assert.ok(await js('probe.fields===1 && view().reviewGrid.observations>1 && view().reviewGrid.maxCount===1'))
  assert.equal(await js('$("heat-unit").textContent'), tr('roundsPerCell', 1))
  assert.equal(await js('$("heat-count").textContent'), tr('coverage'))
  assert.ok(await js(`(async()=>{
    const {computeCoachingSnapshot}=await import('./coaching/index.js')
    const a=panel().snapshot, b=computeCoachingSnapshot(view().replay,panel().filter,
      {playhead:frame().t, bounds:view().camera.bounds, mode:'coverage', raster:true})
    const same=(u,v)=>u.length===v.length && u.every((x,i)=>x===v[i])
    return same(a.grid.counts,b.grid.counts) && same(a.grid.firstTime,b.grid.firstTime) &&
      same(a.grid.raster.pixels,b.grid.raster.pixels) && JSON.stringify(a.exportObject)===JSON.stringify(b.exportObject)
  })()`))
  assert.ok(await js('go(3100); !view().reviewGrid && $("heat-legend").hidden'))
  await check('!!view().reviewGrid?.raster')
  await click('#close')
  await js(stacked)
  await tick()
}

async function checkInspect({ js, tick, key, send, tr }) {
  await js('$("inspect").focus()')
  await key('Enter')
  assert.equal(await js('$("inspect-list").length'), 32)
  assert.ok((await js('$("inspect-status").textContent')).includes(tr('pathButton')))
  await key('PageDown')
  assert.ok(await js('$("inspect-list").length <= 32 && !$("inspect-prev").disabled'))
  await key('PageUp')
  await key('ArrowDown')
  assert.ok((await js('$("inspect-status").textContent')).includes(tr('inspectLoss','')))
  const before = await js('probe.announcements')
  await key('ArrowDown')
  const count = tr('inspectRounds', 1)
  const first = tr('inspectFirstAt', tr('round', 1) + ' +' + preciseTime(1700))
  const status = await js('$("inspect-status").textContent')
  assert.ok(status.includes(count) && status.includes(first))
  assert.equal(await js('probe.announcements'), before + 1)
  assert.ok(await js('paint().calls.some(c=>c.tint==="#ffffff" && c.width===2 && c.path.length===12)'))
  const { nodes } = await send('Accessibility.getFullAXTree')
  assert.ok(nodes.some(n => n.role.value === 'option' && n.name?.value === status &&
    n.properties.some(p => p.name === 'selected' && p.value.value)))
  await key('Enter')
  assert.ok(await js('frame().t === 1700 && $("map-inspection").hidden && document.activeElement === $("inspect")'))
  await key('Enter')
  assert.ok(!(await js('$("inspect-list").textContent')).includes(tr('pathButton')))
  await js('$("inspect-close").focus()')
  await key('Tab')
  assert.ok(await js('$("map-inspection").hidden && document.activeElement === $("inspect")'))
  await js('go(6000,true)')
  await tick()
}

async function checkRoles({ js, tick, click, pointerClick, send, resize }) {
  if (await js('view().layers.heat')) await click('#heat')
  await click('[data-panel=layers]')
  await pointerClick('#side-contrast')
  await click('#close')
  assert.ok(await js('$("side-contrast").checked && !$("assets").checked'))
  const tints = ['#ffd45a','#71b8ff','#ecf1f6']
  const shapes = ['moveTo,lineTo,lineTo,closePath','arc','rect']
  const cue = (c, i) => c.k === 'fill' && c.tint === tints[i] && c.path.map(p => p[0]).join() === shapes[i]
  for (const i of [0,1,2]) {
    await js('go(' + (6000 + i * 18000) + ',true)')
    await tick()
    const role = ['attack','defend','unknown'][i]
    const marker = await js(`(()=>{
      const span=document.querySelector('.feed-item.chosen > span')
      const style=getComputedStyle(span,'::before')
      return [span.className,style.width,style.clipPath.startsWith('polygon'),style.borderRadius==='50%',
        document.documentElement.style.getPropertyValue('--side-'+span.className)]
    })()`)
    assert.deepEqual(marker,[role,'8px',i===0,i===1,tints[i]])
    const signatures = await js('paint("timeline").calls.filter(c=>c.k==="fill")')
    assert.ok(cue(signatures.at(-2), i))
    const { calls } = await js('paint()')
    assert.ok(calls.some(c => cue(c,i)))
    const png = await js(`(async()=>{
      const {paintFrame}=await import('./coaching/frame-export.js')
      const {calls}=paint('png', canvas=>paintFrame(canvas,view().camera,view().replay,frame(),{},false))
      return {labels:calls.some(c=>c.k==='fillText' && view().replay.data.players.some(p=>c.args[0].includes(p.label))),
        cues:calls.filter(c=>c.k==='fill').slice(-3)}
    })()`)
    assert.equal(png.labels, false)
    assert.ok(png.cues.every(cue))
    const images = []
    for (const type of ['none','deuteranopia','protanopia','achromatopsia']) {
      await send('Emulation.setEmulatedVisionDeficiency', { type })
      await tick()
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      assert.ok(data.length > 10000 && !images.includes(data))
      images.push(data)
      assert.ok(await js('!$("assets").checked && document.querySelector(".feed-item.chosen > .' + role + '")!==null'))
    }
  }
  await send('Emulation.setEmulatedVisionDeficiency', { type:'none' })
  await js('go(6000,true)')
  for (const dpr of [1.5,2,3,1]) {
    await resize(1280,720,dpr)
    // CDP need not dispatch a resolution media query when restoring the
    // native scale. Request a viewer paint without changing the viewport.
    await js('refresh()')
    await tick()
    assert.equal(await js('frame().t'),6000)
    assert.ok(await js('["board","timeline"].every(id=>$(id).width===Math.round($(id).getBoundingClientRect().width*devicePixelRatio))'))
    const widths = await js('tickWidths()')
    assert.equal(widths.length,1)
    assert.ok(dpr === 1.5 ? [1,2].includes(widths[0]) : widths[0] === dpr)
    assert.equal(await js('paint("ticks").calls.length'), 0)
  }
}

// Use real Sketch samples and production controls. A received annotation is
// intentionally present throughout. It may never end up in an outgoing code.
function sketch(strokes) {
  const s = view().sketch
  s.clear(0)
  for (const n of strokes) {
    s.tool = n <= 2 ? 'arrow' : 'pen'
    s.begin(0,[0,0])
    if (n === 1) s.move([8,0])
    else for (let i=1; i<n; i++) s.move([25*i,0])
    s.finish()
  }
  s.tool = 'pan'
  refresh()
}

async function checkInk({ js, tick, click, pointerClick, select, check, tr, lang }) {
  await click('#map-settings')
  await click('#review')
  await check('!$("review-export").disabled')
  await select('#review-page','output')
  await check('!!$("view-simplify")')
  await js(`view().sketch.showShared(0,[{tool:'circle',color:'#ffce65',points:[[0,0],[0,125]]}])`)
  assert.ok(await js('!$("view-ink").checked && !$("view-simplify").checked && !$("view-show").checked'))
  await pointerClick('#view-ink')
  for (const [lengths, rule] of [
    [Array(6).fill(2)], [Array(7).fill(2), 'inkStrokeLimit'], [[32]], [[33], 'inkPenLimit'],
    [[32,32]], [[32,31,2], 'inkTotalLimit'], [[1], 'inkCollapsed'], [[33], 'inkPenLimit'],
  ]) {
    await js('(' + sketch + ')(' + JSON.stringify(lengths) + ')')
    await tick()
    assert.equal(await js('$("view-create").matches(":disabled")'), !!rule)
    const message = await js('$("ink-usage").textContent')
    assert.ok(message.includes(tr('inkPrecision')) && message.includes('1,800'))
    if (rule) assert.ok(message.includes(tr(rule)))
    else {
      await pointerClick('#view-create')
      assert.ok(await js('!$("view-checked").hidden && !$("view-show").checked'))
      assert.deepEqual(await js('panel().output.preview.strokes.map(s=>s.points.length)'), lengths)
    }
  }
  assert.ok(await js('!$("view-simplify").checked && view().sketch.count(0)===1'))
  await pointerClick('#view-simplify')
  assert.ok((await js('$("ink-usage").textContent')).includes(tr('inkCopy')))
  await pointerClick('#view-create')
  assert.ok(await js(`(async()=>{
    const {parseView,encodeView}=await import('./coaching/view-code.js')
    const code=$("view-text").value, rounds=view().replay.data.rounds, decoded=parseView(code,rounds)
    const stroke=decoded.strokes[0]
    return decoded.strokes.length===1 && stroke.tool==='pen' && stroke.points.length===2 &&
      stroke.points[0][0]===0 && stroke.points[1][0]===800 && view().sketch.eligibility(0,0).total===33 &&
      view().sketch.hasShared && !$("view-show").checked && !$("view-diagram").hidden &&
      !/Player|bundle|label|name|https:/.test(code) && !view().replay.data.players.some(p=>code.includes(p.label)) &&
      encodeView(rounds,decoded.t,panel().filter,decoded.mode,decoded.strokes)===code
  })()`))
  await js('Object.defineProperty(navigator,"clipboard",{value:{writeText:async()=>{throw new Error("denied")}}})')
  await pointerClick('#view-copy')
  assert.ok(await js('document.activeElement===$("view-text") && $("view-text").selectionStart===0 && $("view-text").selectionEnd===$("view-text").value.length'))
  await js('$("view-text").value="#review=1&"+"0".repeat(1801)')
  await pointerClick('#view-preview')
  assert.ok(await js('$("view-checked").hidden && !!$("view-message").textContent'))
  await js('view().sketch.clear(0); view().sketch.removeShared(); refresh()')
  await tick()
  assert.ok(await js('!$("view-simplify").checked'))
  // The list was created lazily and is now hidden. Its name and the open
  // preflight must both follow language changes after monitor scale changes.
  for (const next of [lang === 'en' ? 'ko' : 'en', lang]) {
    await click('#language')
    await tick()
    assert.equal(await js('$("inspect-prev").getAttribute("aria-label")'), format(next, 'inspectEarlier'))
    assert.equal(await js('$("inspect-keys").textContent'), format(next, 'inspectKeys'))
    assert.equal(await js('$("round-actions").getAttribute("aria-label")'), format(next, 'roundMenu'))
    assert.ok((await js('$("ink-usage").textContent')).includes(format(next, 'inkPrecision')))
  }
  await click('#close')
}

const sizes = [[320,480,3],[568,320,2],[719,480,1],[720,480,1.5],[930,480,2],[931,480,1],
  [1280,719,1],[1280,720,1.5],[1920,1080,3]]

function layout(ids) {
  const issues = []
  for (const node of [document.documentElement, document.body, $('inspector'), $('round-menu'), $('map-inspection')]) {
    if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) issues.push(node.id || node.tagName)
  }
  for (const id of ids) {
    const node = $(id), r = node.getBoundingClientRect()
    const middle = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2)
    if (!node.contains(middle)) issues.push(id + ' covered')
    if (r.width<43.99 || r.height<43.99) issues.push(id + ' target')
    if (r.left < -.5 || r.right > innerWidth+.5 || r.top < -.5 || r.bottom > innerHeight+.5) issues.push(id + ' bounds')
  }
  return issues
}

async function checkLayouts({ js, tick, click, touch, point, key, select, resize, check, lang, tr }) {
  await js('go(24000,true);view().focus(3)')
  await click('#map-settings')
  await click('#review')
  await check('!$("review-export").disabled')
  await select('#review-mode','coverage')
  await click('#review-apply')
  await check('!!view().reviewGrid?.raster')
  await select('#review-page','fights')
  const menuIds = ['previous','next','next-kill','plant','utility','lead-in'].map(key=>'action-'+key)
  for (const [w,h,dpr] of sizes) {
    const title = [lang,w,h].join(' ')
    await resize(w,h,dpr)
    await js('go(24000,true); view().focus(3)')
    await check('!!view().reviewGrid?.raster')
    await tick()
    const narrow = w <= 1279 || h <= 600
    const verify = async ids => {
      const issues = await js('(' + layout + ')(' + JSON.stringify(ids) + ')')
      assert.deepEqual(issues, [], title + ' ' + issues.join(', '))
    }
    const header = narrow ? ['round-actions','close'] : ['close']
    await verify(['inspect','review-page',...header])
    assert.ok(await js('view().follow===3 && !$("spotlight").hidden && !$("following").hidden'))
    await js('$("inspect").focus()')
    await key('Enter')
    await verify(['inspect-prev','inspect-list','inspect-next','inspect-go','inspect-close'])
    assert.ok(await js('$("inspect-status").getBoundingClientRect().bottom <= innerHeight + .5'), title+' status')
    await key('Escape')
    assert.ok(await js('document.activeElement===$("inspect") && !$("review-panel").hidden'))
    if (!narrow) continue
    assert.equal(await js('$("round-actions").ariaLabel'),tr('roundMenu'))
    if (w === 320) await touch(...await point('#round-actions'))
    else { await js('$("round-actions").focus()'); await key('Enter') }
    assert.ok(await js('!$("round-menu").hidden && $("review-page").value==="fights" && !$("review-panel").hidden'))
    await verify([...header, 'inspect'])
    if (w === 320) assert.ok(await js('!$("spotlight").offsetHeight && !$("following").offsetHeight'))
    assert.ok(await js('$("round-scope").textContent && $("round-follow").textContent && $("round-roster").textContent.includes("/5")'))
    for (const id of menuIds) {
      await js('$("' + id + '").scrollIntoView({block:"nearest"})')
      await verify([id])
    }
    if (w === 320 || w === 931) {
      for (const [i, id] of menuIds.entries()) {
        await js('go(19500)')
        await tick()
        if (w === 320) await touch(...await point('#'+id))
        else { await js('$("' + id + '").focus()'); await key('Enter') }
        if (i === 5) {
          assert.ok(await js('frame().t>=18000 && frame().t<19500'))
          await click('#play')
        } else assert.equal(await js('frame().t'), [0,36000,23600,20500,19600][i], title+' '+id)
        assert.ok(await js('!$("round-menu").hidden && $("review-page").value==="fights" && !$("review-panel").hidden'))
      }
    }
    if (w === 320) await js('$("play").focus()')
    await key('Escape')
    assert.ok(await js('$("round-menu").hidden && document.activeElement===$("round-actions") && $("review-page").value==="fights"'), title+' Escape')
  }
}

async function checkReplacement({ js, tick, click, resize, check }) {
  await click('#close')
  await resize(1280,720)
  await js('window.oldBoard=view(); probe.replace=true; go(0)')
  await check('view()!==oldBoard')
  await tick()
  assert.ok(await js('!oldBoard.reviewGrid && !oldBoard.heatImage.width && !view().reviewGrid && !view().layers.heat'))
  assert.equal(await js('probe.cancelled'), 1)
  assert.equal(await js('probe.stale'), 0)
  await js('delete window.oldBoard')
}

// A cached underlay is safe only while identical to an ordinary complete
// repaint. Compare pixels and verify invalidation without a timing cutoff.
function penUnderlay() {
  const board = view(), { camera, canvas, sketch, evidence } = board
  const source = frame(), zoom = camera.zoom, vertex = evidence.vertex
  const hud = $('spotlight'), left = hud.style.left
  const paint = (f = source) => board.draw(f, performance.now())
  const full = f => {
    const cached = canvas.toDataURL()
    board.invalidate()
    paint(f)
    return cached === canvas.toDataURL()
  }
  const change = (apply, undo, f) => {
    const old = board.labels
    apply?.()
    paint(f)
    const updated = old !== board.labels && full(f)
    undo?.()
    paint()
    return updated
  }
  paint()
  const original = canvas.toDataURL(), tool = sketch.tool
  try {
    sketch.tool = 'pen'
    sketch.begin(source.index, [-1200, 350])
    sketch.move([100, -190])
    paint()
    const labels = board.labels, targets = board.targets
    sketch.move([130, 320])
    paint()
    return {
      reused: board.labels === labels && board.targets === targets,
      draft: original !== canvas.toDataURL() && full(),
      pan: change(() => camera.zoom *= 1.05, () => camera.zoom = zoom),
      overlay: change(() => hud.style.left = '23%', () => hud.style.left = left),
      evidence: change(() => evidence.vertex = 0, () => evidence.vertex = vertex),
      time: change(null, null, board.replay.frame(source.t + 100)),
      layers: change(() => board.layers.labels = !board.layers.labels, () => board.layers.labels = !board.layers.labels),
      released: (sketch.cancel(), paint(), original === canvas.toDataURL()),
    }
  } finally {
    sketch.cancel()
    sketch.tool = tool
    camera.zoom = zoom
    evidence.vertex = vertex
    hud.style.left = left
    paint()
  }
}

async function checkPen({ js, tick }) {
  await js('document.fonts.ready.then(()=>true)')
  await tick()
  const checks = await js('(' + penUnderlay + ')()')
  for (const [name, passed] of Object.entries(checks)) assert.equal(passed, true, 'paused pen ' + name)
}

function terrainRun() {
  const board = view(), { ctx, camera, canvas, background, terrain } = board
  const source = frame(), original = canvas.toDataURL()
  const draw = terrain.draw, blit = ctx.drawImage, orientation = camera.orientation, zoom = camera.zoom
  const offsets = [], paints = []
  terrain.draw = function() { paints.push(1); return draw.apply(this, arguments) }
  ctx.drawImage = function(image,x,y) {
    if (image === background) offsets.push([x,y])
    return blit.apply(this, arguments)
  }
  const move = (dx=0,dy=0) => {
    const players = source.players.map(p => p.id !== board.follow ? p :
      { ...p, pose: { ...p.pose, x: p.pose.x + dx, y: p.pose.y + dy } })
    board.draw({ ...source, players },performance.now(),true)
    return camera.matrix
  }
  try {
    const first = move(), next = move(12.125, 18.5)
    if (devicePixelRatio === 3) return !offsets.length && paints.length===2
    const extra = 4 * (background.width*background.height - canvas.width*canvas.height)
    if (!(extra > 0 && extra <= 8*1024*1024 && paints.length===1 && offsets.length===2)) return false
    const delta = (i, ratio) => Math.abs(offsets[1][i]-offsets[0][i] - (next[i+4]-first[i+4])*ratio)
    if (delta(0,canvas.width/camera.width)>1e-6 || delta(1,canvas.height/camera.height)>1e-6) return false
    for (const x of [0,canvas.width-1]) for (const y of [0,canvas.height-1]) {
      if (!ctx.getImageData(x,y,1,1).data.slice(0,3).some(v=>v>0)) return false
    }
    move(2800,-2500)
    camera.orientation={ ...orientation, rotation:90 }
    move(2800,-2500)
    camera.zoom *= 1.1
    move(2800,-2500)
    if (paints.length!==4) return false
  } finally {
    ctx.drawImage = blit
    terrain.draw = draw
    camera.orientation = orientation
    camera.zoom = zoom
    board.draw(source,performance.now())
  }
  return canvas.width===background.width && canvas.toDataURL()===original
}

async function checkBackdrop({ js, tick, resize }) {
  for (const dpr of [1.5,2,3,1]) {
    await resize(1280,720,dpr)
    await js('refresh()')
    await tick()
    assert.ok(await js('(' + terrainRun + ')()'), 'continuous follow and paused pixels at DPR ' + dpr)
    await checkPen({ js, tick })
  }
}

const temp = mkdtempSync(join(tmpdir(), 'render-check-'))
try {
  for (const lang of ['en','ko']) {
    const cold = await start(lang, join(temp,'direct'))
    try { await checkFirstHeat(cold) } finally { await cold.close() }
    const ui = await start(lang, temp)
    try {
      await checkWatch(ui)
      await checkExecute(ui)
      await checkBackdrop(ui)
      await checkHeat(ui)
      await checkInspect(ui)
      await checkRoles(ui)
      await checkInk(ui)
      await checkLayouts(ui)
      await checkReplacement(ui)
      console.log(lang, 'stacked execute, Watch/Heat, keyboard and AX tree, color vision, drawing, display scales and short layouts passed')
    } finally { await ui.close() }
  }
} finally { rmSync(temp, { recursive: true, force: true }) }
