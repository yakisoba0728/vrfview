import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { controls, viewerServer } from './browser-tools.mjs'
import { chromium } from './chrome.mjs'
import { workload } from './coaching-workload.mjs'

// This test-only trace wraps methods in the isolated browser, without any telemetry or viewer hooks.
async function measure() {
  const times = {}
  const wrap = (Class, method, key) => {
    const fn=Class.prototype[method]
    const samples=times[key]=[]
    Class.prototype[method]=function(...args) {
      const begin=performance.now()
      try { return fn.apply(this,args) }
      finally { samples.push(performance.now()-begin) }
    }
  }
  wrap((await import('./event-log.js')).EventLog,'update','log')
  wrap((await import('./board.js')).Board,'draw','draw')
  wrap((await import('./trails.js')).Trail,'draw','trail')
  wrap((await import('./terrain.js')).Terrain,'draw','terrain')
  wrap((await import('./playback.js')).Replay,'frame','frame')
  const wait=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
  const select=id=>document.getElementById(id)
  const jump=t=>{
    const seek=select('seek')
    seek.value=t
    seek.dispatchEvent(new Event('input'))
  }
  select('all-kills').click()
  await wait()
  const mode=select('event-filter')
  mode.value='combat'
  mode.dispatchEvent(new Event('change'))
  await wait()
  const log=select('log')
  const mounted=log.querySelectorAll('[data-entry]').length
  const samples=[]
  for(const t of [30200,40000,15000,51000,3100,38000,60500,2000,23500,8120]) {
    jump(t)
    await wait()
    const active=log.querySelector('[aria-current=true]')
    samples.push(active?Number(active.dataset.time):null)
  }
  const first=()=>Number(log.querySelector('[data-entry]').dataset.entry)
  const last=()=>Number(Array.from(log.querySelectorAll('[data-entry]')).at(-1).dataset.entry)
  const keyboard=(key,shiftKey=false)=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    {key,shiftKey,bubbles:true,cancelable:true}))
  const activeIndex=()=>Number(document.activeElement.dataset.entry)
  const tests={}
  log.scrollTop=log.scrollHeight
  await wait()
  tests.manual=select('current-event').getAttribute('aria-pressed')==='false' && last()===2449
  log.querySelector('[data-entry="2449"]').focus()
  keyboard('Home')
  await wait()
  tests.home=activeIndex()===0 && first()===0
  keyboard('End')
  await wait()
  tests.end=activeIndex()===2449
  const edge=first()
  log.querySelector('[data-entry]').focus({preventScroll:true})
  keyboard('Tab',true)
  await wait()
  tests.tab=activeIndex()===edge-1
  const chosen=document.activeElement
  const at=chosen.dataset.time
  chosen.click()
  await wait()
  tests.exact=select('seek').value===at && log.querySelector('[aria-current=true]')?.dataset.time===at
  select('language').click()
  await wait()
  tests.localized=log.querySelector('[aria-current=true]')?.dataset.time===at
  for (const ratio of [.1,.54,.97,.34,.83,0]) {
    log.scrollTop=ratio*(log.scrollHeight-log.clientHeight)
    await wait()
    const box=log.getBoundingClientRect()
    const visible=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)
    tests.scroll=(tests.scroll??true) && !!visible?.closest('[data-entry]') && log.scrollWidth<=log.clientWidth
  }
  jump(48122)
  await wait()
  tests.hold=first()===0
  select('current-event').click()
  await wait()
  const rect=log.querySelector('[aria-current=true]')?.getBoundingClientRect()
  const view=log.getBoundingClientRect()
  tests.now=!!rect && rect.y>=view.y-1 && rect.bottom<=view.bottom+1
  select('close').click()
  await wait()
  select('trail').value='99999'
  select('trail').dispatchEvent(new Event('change'))
  await wait()
  const before=times.draw.length
  document.querySelector('[data-player="1"]').click()
  select('play').click()
  for(let k=0;k<40;k++) await wait()
  select('play').click()
  await wait()
  tests.trails=times.trail.length>20
  return {mounted,samples,tests,followFrames:times.draw.length-before,times}
}

// Supersede a query after it posts a continuation but before the next task runs.
// Count both ends of every real channel, including the cancelled job.
async function querySlices() {
  const { CoachingEngine } = await import('./coaching/index.js')
  const select = id => document.getElementById('review-' + id)
  const open = document.getElementById('review')
  if (select('panel').hidden) open.click()
  while (select('panel').inert) await new Promise(requestAnimationFrame)
  const apply = mode => {
    select('mode').value = mode
    select('apply').click()
  }
  const run = mode => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Coaching query did not settle')), 30000)
    const observer = new MutationObserver(() => {
      if (select('export').disabled) return
      clearTimeout(timeout)
      observer.disconnect()
      resolve()
    })
    observer.observe(select('export'), { attributes: true, attributeFilter: ['disabled'] })
    apply(mode)
  })
  const start = CoachingEngine.prototype.start, channel = window.MessageChannel
  const finished = [], live = new Set()
  let cancelled = 0, stale = 0, steps = 0, ports = 0, replace = true
  window.MessageChannel = class extends channel {
    constructor() {
      super()
      for (const port of [this.port1,this.port2]) {
        ports++
        live.add(port)
        const close = port.close.bind(port)
        port.close = () => { live.delete(port); close() }
      }
    }
  }
  CoachingEngine.prototype.start = function(...args) {
    const job = start.apply(this,args)
    let stopped = false
    return {
      cancel() { stopped = true; cancelled++; job.cancel() },
      step(budget) {
        steps++
        if (stopped) stale++
        const result = job.step(budget)
        if (result) finished.push(result.grid.mode)
        else if (replace) {
          replace = false
          queueMicrotask(() => apply('coverage'))
        }
        return result
      },
    }
  }
  try {
    await run('positions')
    const afterCancel = live.size
    await run('positions')
    const afterSuccess = live.size
    window.MessageChannel = undefined
    await run('firstloss')
    return { cancelled, stale, steps, ports, afterCancel, afterSuccess, finished }
  } finally {
    window.MessageChannel = channel
    CoachingEngine.prototype.start = start
  }
}

// Opt in with --frames. Use --root=... for a frozen pre-change build and
// --dpr=1 for a single scale. Only this isolated HTTP server injects wrappers.
function executeBundle() {
  const data = workload(true)
  const add = e => data.events.push(e)
  const end = 47000
  for (let j = 0; j < 4; j++) {
    const at = [400 * j - 750, 210 * j, 0]
    add({ kind: 'smoke', p: j + 1, t: 28700, at, end, slot: 5, radius: 670 })
    add({ kind: 'ground', p: j + 1, t: 28800, at, end, slot: 4, radius: 490 })
  }
  add({ kind: 'cells', t: 29000, p: 3, end, points: Array.from({ length: 72 }, (_, i) =>
    [300 * (i % 12) - 1400, 300 * Math.floor(i / 12) - 1200]) })
  add({ kind: 'patch', t: 29000, active: true, end, points: [[-800,-500],[900,-400],[550,660],[-600,530]] })
  for (let t = 29000; t < end; t += 130) {
    for (const x of [0, 22000]) add({ kind: 'shot', t, p: 1, vector: [1,0,0], at: [x,0,0],
      extraVectors: Array.from({ length: 14 }, (_, j) => [Math.cos(j / 60), Math.sin(j / 60), 0]) })
    for (let j = 0; j < 10; j++) add({ kind: 'ability', targeting: j % 3 ? 'single' : 'multi',
      t, p: 1 + j % 4, slot: 5, at: [j * 200 - 500, j * 500 - 1900, 0] })
  }
  data.events.sort((a, b) => a.t - b.t)
  return gzipSync(JSON.stringify(data))
}

async function frameBudget(scenario) {
  const warm = 60, frames = 300
  const playing = !['paused ink', 'rapid reverse scrub'].includes(scenario)
  const $ = id => document.getElementById(id)
  const next = () => new Promise(resolve => requestAnimationFrame(resolve))
  const seek = t => {
    $('seek').value = t
    $('seek').dispatchEvent(new Event('input'))
  }
  transport.play(false)
  if (!$('tools').hidden) $('draw').click()
  $('reset').click()
  $('watch').click()
  if (scenario !== 'Watch') $('analyze').click()
  board.sketch.clear(0)
  seek(32100)
  if (scenario === 'full-trail follow') {
    $('trail').value = '99999'
    $('trail').dispatchEvent(new Event('change'))
    document.querySelector('[data-player="1"]').click()
  }
  if (scenario === 'paused ink') {
    $('draw').click()
    board.sketch.begin(0, [-1200,0])
  }
  const speed = $('speeds')
  speed.value = '1'
  speed.dispatchEvent(new Event('change'))
  speed.focus({ preventScroll: true })
  await next()
  await next()
  const cpu = [], interval = [], input = [], tasks = []
  let presses = 0, changes = 0
  const key = e => { if (e.isTrusted) presses++ }
  const change = () => changes++
  speed.addEventListener('keydown', key)
  speed.addEventListener('change', change)
  const long = new PerformanceObserver(entries => tasks.push(...entries.getEntries()))
  long.observe({ type: 'longtask' })
  const timing = new PerformanceObserver(entries => {
    for (const e of entries.getEntries()) if (e.name === 'keydown') input.push(e.duration)
  })
  timing.observe({ type: 'event', durationThreshold: 16 })
  const original = render
  let previous, begin, end, origin, index = 0
  const update = () => {
    if (scenario === 'rapid reverse scrub') seek(46500 - 42 * index)
    if (scenario === 'paused ink') board.sketch.move([-1200 + 9 * index, Math.sin(index / 18) * 800])
    refresh()
  }
  await new Promise(resolve => {
    render = now => {
      // The last playing render has already queued its successor.
      if (index === warm + frames) return original(now)
      // Keep the replay trajectory comparable even if one build misses
      // frames under load. Scheduling and all measurements use real time.
      origin ??= now
      const playheadClock = origin + index * (1000 / 60)
      const t = performance.now()
      original(playheadClock)
      const duration = performance.now() - t
      if (index >= warm) {
        begin ??= t
        cpu.push(duration)
        interval.push(t - previous)
        // Real keyboard input and presentation timings for the same speed
        // change in every scenario. Avoid timing synthetic DOM dispatches.
        if ((index - warm) % 10 === 0) window.budgetInput(String(index % 20))
      }
      previous = t
      if (++index === warm + frames) {
        end = performance.now()
        render = original
        resolve()
      } else if (!playing) update()
    }
    // A resize or query completion may already have queued the previous
    // function. Replace that callback too, even when paused.
    if (animation) cancelAnimationFrame(animation)
    animation = 0
    if (playing) transport.play(true)
    else update()
  })
  transport.play(false)
  const finalTime = transport.frame().t
  if (playing && !(finalTime > 32100 && finalTime < 47000)) throw new Error('Left the execute')
  if (scenario === 'full-trail follow' && (board.follow !== 1 || board.trail !== 99999)) throw new Error('Follow inactive')
  if (scenario === 'paused ink' && (!board.layers.drawings || board.sketch.draft?.points.length !== warm + frames))
    throw new Error('Pen draft inactive')
  if (scenario === 'rapid reverse scrub' && finalTime !== 46500 - 42 * (warm + frames - 1)) throw new Error('Scrub inactive')
  board.sketch.cancel()
  await next()
  await next()
  await next()
  speed.removeEventListener('keydown', key)
  speed.removeEventListener('change', change)
  long.disconnect()
  timing.disconnect()
  const p95 = a => a.sort((a,b) => a - b)[Math.ceil(a.length * .95) - 1]
  // Event Timing omits durations below 16 ms. Rank the measured durations
  // with the censored samples below them, never report a made-up duration.
  while (input.length < presses) input.push(0)
  const round = x => Math.round(x * 1000) / 1000
  return { cpu: round(p95(cpu)), interval: round(p95(interval)), input: p95(input) || '<16',
    longTasks: tasks.filter(e => e.startTime >= begin && e.startTime < end).length,
    frames: cpu.length, presses, changes }
}

// Separate untimed activity counts so the observers never affect the CPU samples.
async function activity() {
  const { Labels } = await import('./labels.js')
  const ctx = CanvasRenderingContext2D.prototype
  const { createLinearGradient, fillRect } = ctx
  const reserve = Labels.prototype.reserve
  const counters = { gradients: 0, offscreen: 0, ticks: 0, rejected: 0, probes: 0 }
  const frame = board.replay.frame(33500)
  const n = frame.effects.length
  frame.effects = frame.effects.map(e => ({ ...e, get targeting() { counters.probes++; return e.targeting } }))
  try {
    ctx.createLinearGradient = function(x,y,u,v) {
      if (this.canvas === board.canvas) {
        counters.gradients++
        const { width, height } = board.camera
        if (Math.max(x,u) < -2 || Math.max(y,v) < -2 || Math.min(x,u) > width + 2 || Math.min(y,v) > height + 2)
          counters.offscreen++
      }
      return createLinearGradient.call(this,x,y,u,v)
    }
    ctx.fillRect = function(...args) {
      if (this.fillStyle === '#8295a1') counters.ticks++
      return fillRect.apply(this,args)
    }
    Labels.prototype.reserve = function(...args) {
      const ok = reserve.apply(this,args)
      if (!ok) counters.rejected++
      return ok
    }
    board.draw(frame, performance.now())
    hud.timeline.update(frame, hud.timeline.measure())
    return { effects: n, ...counters }
  } finally {
    ctx.createLinearGradient = createLinearGradient
    ctx.fillRect = fillRect
    Labels.prototype.reserve = reserve
  }
}

async function budgetSource(root) {
  const directory = mkdtempSync(join(tmpdir(), 'viewer-frames-'))
  const { server, base } = await viewerServer(executeBundle(), undefined, { root, serve(file, req, res) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    if (file !== 'main.js') return false
    res.end(readFileSync(join(root, file), 'utf8') + '\nwindow.frameBudget = ' + frameBudget.toString() +
      '\nwindow.activity = ' + activity.toString())
    return true
  } })
  let client
  async function close() {
    await client?.close()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  }
  try {
    client = await chromium(join(directory, 'profile'), { localOnly: true })
    const { check, resize } = controls(client)
    const { send, evaluate: js } = client
    const faults = []
    client.on('Runtime.exceptionThrown', () => faults.push('uncaught'))
    let complete
    client.on('Runtime.bindingCalled', async ({ name, payload }) => {
      if (name === 'budgetComplete') return complete?.(JSON.parse(payload))
      if (name !== 'budgetInput') return
      const down = payload !== '0'
      const key = down ? 'ArrowDown' : 'ArrowUp'
      const params = { key, code: key, windowsVirtualKeyCode: down ? 40 : 38 }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...params })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
    })
    await send('Runtime.enable')
    await send('Runtime.addBinding', { name: 'budgetInput' })
    await send('Runtime.addBinding', { name: 'budgetComplete' })
    await send('Page.navigate', { url: base + '/vrfview/?lang=en&assets=off&bundle=sample.vrfview.json.gz' })
    await check('document.getElementById("map-name")?.textContent==="Training grid" && !!window.frameBudget', 60000)
    return {
      browser: (await send('Browser.getVersion')).product, isolated: await js('crossOriginIsolated'),
      async scale(dpr) {
        await resize(1280,720,dpr)
        // A CDP-only scale override can leave the CSS viewport unchanged and
        // skip the window and resolution notifications. Require both backings.
        await js('window.dispatchEvent(new Event("resize"))')
        await check('devicePixelRatio===' + dpr + ' && ["board","timeline"].every(id => {' +
          'const c=document.getElementById(id), r=c.getBoundingClientRect();' +
          'return c.width===Math.round(r.width*devicePixelRatio) && c.height===Math.round(r.height*devicePixelRatio)})')
      },
      async sample(scenario) {
        // A slow software-rendered DPR 3 trial can outlive the 30 s CDP
        // response deadline. Await one completion binding without polling.
        const done = Promise.withResolvers()
        complete = done.resolve
        const timer = setTimeout(() => done.reject(new Error('Timed out in ' + scenario)), 120000)
        let sample
        try {
          await js('void window.frameBudget(' + JSON.stringify(scenario) + ').then(' +
            'x=>budgetComplete(JSON.stringify(x)),e=>budgetComplete(JSON.stringify({error:String(e)})))')
          sample = await done.promise
        } finally {
          clearTimeout(timer)
          complete = undefined
        }
        if (sample.error) throw new Error(sample.error)
        assert.equal(sample.frames, 300)
        assert.equal(sample.presses, 30)
        assert.equal(sample.changes, 30)
        assert.deepEqual(faults, [])
        return sample
      },
      activity: () => js('window.activity()'),
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

// Optional --baseline=... interleaves trials on two isolated, otherwise idle
// browsers. Neither page plays while the other is measured. Reverse the
// first build on alternate runs and scenarios to limit time-of-run bias.
async function budget(root, scales, only, baseline) {
  const pages = []
  try {
    if (baseline) pages.push(await budgetSource(baseline))
    pages.push(await budgetSource(root))
    const { browser, isolated } = pages[0]
    assert.ok(pages.every(page => page.browser === browser && page.isolated === isolated))
    console.log(JSON.stringify({ browser, isolated }))
    const order = pages.map((_,i) => i)
    for (const dpr of scales) {
      for (const page of pages) await page.scale(dpr)
      for (const scenario of ['Watch','Analyze stacked','full-trail follow','paused ink','rapid reverse scrub']) {
        if (only && scenario !== only) continue
        const samples = pages.map(() => [])
        for (let run = 0; run < 3; run++) {
          for (const i of order) samples[i].push(await pages[i].sample(scenario))
          order.reverse()
        }
        for (const [i,runs] of samples.entries()) {
          const median = key => runs.map(r => r[key]).sort((a,b) => (parseFloat(a) || 0) - (parseFloat(b) || 0))[1]
          const activity = scenario === 'Analyze stacked' ? await pages[i].activity() : undefined
          const build = baseline ? i ? 'candidate' : 'baseline' : undefined
          console.log(JSON.stringify({ build, dpr, scenario, cpu: median('cpu'), interval: median('interval'),
            input: median('input'), longTasks: median('longTasks'), runs, activity }))
        }
      }
    }
  } finally {
    for (const page of pages) await page.close()
  }
}

if (process.argv.includes('--frames')) {
  const get = key => process.argv.find(arg => arg.startsWith('--' + key + '='))?.split('=')[1]
  await budget(get('root') ?? 'dist', get('dpr') ? [Number(get('dpr'))] : [1,1.5,2,3], get('scenario'), get('baseline'))
} else await regression()

async function regression() {
  const directory=mkdtempSync(join(tmpdir(),'viewer-perf-'))
  const data=workload(true)
  const {server,base}=await viewerServer(gzipSync(JSON.stringify(data)))
  let client
  try {
    client=await chromium(join(directory,'profile'),{localOnly:true})
    const { send,evaluate:js }=client
    const {check,resize}=controls(client)
    const faults=[]
    client.on('Runtime.exceptionThrown',()=>faults.push('uncaught'))
    client.on('Runtime.consoleAPICalled',e=>{if(e.type==='error')faults.push('console')})
    client.on('Network.requestWillBeSent',e=>{if(/^https?:/.test(e.request.url)&&new URL(e.request.url).origin!==base) faults.push('external')})
    for(const domain of ['Page','Runtime','Network']) await send(domain+'.enable')
    await resize(1500,920)
    await send('Page.navigate',{url:base+'/vrfview/?lang=ko&assets=off&bundle=sample.vrfview.json.gz'})
    await check('document.getElementById("map-name")?.textContent==="Training grid" && document.getElementById("workspace").ariaBusy==="false"',60000)
    const {times,mounted,samples,tests,followFrames}=await js('('+measure.toString()+')()')
    const stats={}
    for(const [key,values] of Object.entries(times)) {
      values.sort((a,b)=>a-b)
      stats[key]=[values.length,...[values[Math.floor(values.length*.95)],values.at(-1)].map(n=>Math.round(n*100)/100)]
    }
    const slices=await js('('+querySlices.toString()+')()')
    console.log(JSON.stringify({mounted,samples,tests,followFrames,stats,slices}))
    assert.deepEqual(slices.finished,['coverage','positions','firstloss'])
    assert.equal(slices.cancelled,1)
    assert.equal(slices.stale + slices.afterCancel + slices.afterSuccess,0)
    assert.equal(slices.ports,6)
    assert.ok(slices.steps>4)
    assert.ok(mounted<=64)
    for(const [key,pass] of Object.entries(tests)) assert.ok(pass,key)
    assert.deepEqual(faults,[])
    assert.deepEqual(samples,[30193,39986,14984,50995,3090,37987,60484,1977,23487,8101])
    assert.ok(followFrames>20)
  } finally {
    await client?.close()
    server.close()
    rmSync(directory,{recursive:true,force:true})
  }
}
