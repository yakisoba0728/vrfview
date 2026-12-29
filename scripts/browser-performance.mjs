import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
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
