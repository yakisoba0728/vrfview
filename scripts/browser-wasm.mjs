import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'
import { until } from './chrome.mjs'
import { anonymous } from '../tests/direct-fixture.mjs'
import { oversizedHeader, syntheticReplay } from '../tests/fixtures/vrf.mjs'
import { format, setLanguage } from '../dist/i18n.js'
import { failure } from '../dist/wasm-drop/messages.js'
import { installed } from '../dist/wasm-drop/binding.js'

const fixtures = process.env.VRFKIT_SYNTH_DIR
assert.equal(installed, process.env.VRFVIEW_WASM_DISABLE !== '1', 'expected decoder build mode')
if (fixtures) assert.ok(installed, 'Build with the checked browser package before running the native fixture gate')
const work = mkdtempSync(join(tmpdir(),'viewer-import-'))
const MiB = 1024*1024
let serial = 0
function sample(suffix, bytes, size) {
  const path = join(work,'generated-' + (++serial) + suffix)
  writeFileSync(path,bytes)
  if (size !== undefined) truncateSync(path,size)
  return path
}
const raw = (n = 1, suffix = '.vrf', size) => sample(suffix,Buffer.from([n,0,1,2,3,4]),size)
const ordinary = anonymous()
ordinary.map = {name:'Practice grid'}
const json = sample('.json', JSON.stringify(ordinary))
const packed = sample('.json.gz',gzipSync(JSON.stringify(ordinary)))
const source = 'document.getElementById("source")'
const panel = 'document.getElementById("raw-import")'
const status = 'document.getElementById("raw-status").textContent'
const busy = 'document.getElementById("workspace").ariaBusy==="true"'
const quiet = panel + '.hidden && !(' + busy + ')'
const error = panel + '.dataset.stage==="error" && !' + panel + '.hidden && !(' + busy + ')'
const openGrid = 'document.getElementById("map-name")?.textContent==="Practice grid"'
const viewports = [[320,480],[931,480],[1500,920]]
const overlayHidden = 'document.getElementById("drop").hidden && !document.getElementById("drop").matches(":popover-open")'
function overlayVisible(hint) {
  const el=document.getElementById('drop'), r=el.getBoundingClientRect()
  return !el.hidden && el.matches(':popover-open') && el.innerText.includes(hint) &&
    el.innerText.includes('.vrf') && el.innerText.includes('256 MiB') &&
    r.width>innerWidth*.9 && r.height>innerHeight*.9 && el.scrollWidth<=r.width && el.scrollHeight<=r.height
}
function dragEvent(selector,type,files=true) {
  const dataTransfer=new DataTransfer()
  if (files) dataTransfer.items.add(new File(['synthetic'],'synthetic.vrf'))
  else dataTransfer.setData('text/plain','text')
  const e=new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true})
  document.querySelector(selector).dispatchEvent(e)
  return e.defaultPrevented
}
function layout() {
  const box = id => document.getElementById(id).getBoundingClientRect()
  const root = box('raw-import'), play = box('play'), head = box('open')
  if (root.x<0 || root.right>innerWidth || root.y<head.bottom || root.bottom>play.y) return false
  const nodes = document.querySelectorAll('#raw-import button:not([hidden]),#open,#play')
  return [...nodes].every(el=>{
    const b=el.getBoundingClientRect()
    return b.width>0 && b.height>0 && el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
  }) && document.getElementById('raw-import').scrollWidth<=root.width+1
}
function previous() {
  return ['map-name','source','seek','undo','tools'].map(id=>{
    const e=document.getElementById(id)
    return [e.textContent,e.value,e.disabled,e.hidden]
  }).concat(document.querySelector('[data-layer=grid]').checked)
}
async function session(lang,prefix,index) {
  const host=await site()
  host.prefix=prefix
  host.strict=index===1
  let client
  try {
    client=await guard(join(work,'profile-'+index),host)
    const {check,tick,key,click,pointerClick,resize,file,mouse,rect,seek}=controls(client)
    const {send,evaluate:js,settled}=client
    const choose = (...files)=>file('#file',files)
    const visible='('+overlayVisible.toString()+')('+JSON.stringify(format(lang,'dropFiles'))+')'
    const drag=(...args)=>js('('+dragEvent.toString()+')(...'+JSON.stringify(args)+')')
    const nativeDrag=async (type,selector,files)=>{
      const r=await rect(selector)
      await send('Input.dispatchDragEvent',{type,x:r.x+r.width/2,y:r.y+r.height/2,
        data:{items:[],files,dragOperationsMask:1}})
    }
    const dropOn=selector=>async (...files)=>{
      const requests=host.rawCount(),started=client.control.started
      await nativeDrag('dragEnter',selector,files)
      await nativeDrag('dragOver',selector,files)
      assert.ok(await js(visible),'drop affordance over '+selector)
      assert.equal(host.rawCount(),requests,'drag hover cannot load the decoder')
      assert.equal(client.control.started,started,'drag hover cannot start a worker')
      await nativeDrag('drop',selector,files)
      assert.ok(await js(overlayHidden))
    }
    const drop=dropOn('#board')
    const expectError=async (label,cli=false)=>{
      await check(error)
      assert.equal(await js(status),label)
      assert.equal(await js('!document.getElementById("raw-fallback").hidden'),cli)
      assert.ok(await js('document.getElementById("raw-cancel").hidden && document.getElementById("raw-progress").hidden'))
      assert.equal(await js('document.getElementById("file").value'),'')
      await settled()
    }
    const label=key=>format(lang,key)
    const issue=code=>{setLanguage(lang);return failure(code).text()}
    const start = host.base+prefix+'?lang='+lang+(index?'&assets=off':'')
    const navigate=async url=>{
      await send('Page.navigate',{url})
      await check('document.readyState==="complete" && !!document.querySelector("#map-name")?.textContent')
      await tick()
    }
    await resize(1500,920)
    await navigate(start)
    const picker=await js('document.getElementById("file").accept.split(",")')
    for (const suffix of ['.vrf','.json','.gz']) assert.ok(picker.includes(suffix))
    assert.equal(await js('document.getElementById("assets").checked'),false)
    assert.ok(await js('document.getElementById("drop-hint").innerText.includes(".vrf") && document.getElementById("drop-hint").offsetWidth>0'))
    assert.equal(await drag('#board','dragenter',false),false)
    assert.ok(await js(overlayHidden))
    for (const [w,h] of viewports) {
      await resize(w,h)
      assert.ok(await drag('body','dragover'))
      assert.ok(await js(visible))
      assert.ok(await drag('#board','dragenter'))
      assert.ok(await drag('#open','dragenter'))
      await drag('#board','dragleave')
      assert.ok(await js(visible),'nested target change')
      await drag('#open','dragleave')
      assert.ok(await js(overlayHidden))
    }
    for (const cancel of ['dragend','blur','Escape']) {
      await drag('#play','dragenter')
      assert.ok(await js(visible))
      if (cancel==='Escape') await key(cancel)
      else if (cancel==='blur') await js('window.dispatchEvent(new Event("blur"))')
      else await drag('#play',cancel)
      assert.ok(await js(overlayHidden),cancel)
    }
    await js('window.addEventListener("dragenter",e=>{dropResults.effect=e.dataTransfer.dropEffect},{once:true})')
    const idle=[raw()]
    await nativeDrag('dragEnter','#board',idle)
    assert.equal(await js('dropResults.effect'),'copy')
    await nativeDrag('dragOver','#play',idle)
    assert.ok(await js(visible))
    await nativeDrag('dragCancel','#play',idle)
    await check(overlayHidden,4000)
    const cold = {...host.size(),decoderRequests:host.rawCount(),workers:client.control.started}
    assert.equal(cold.decoderRequests,0)
    assert.equal(cold.wasmBytes,0)
    assert.equal(cold.workers,0)
    assert.ok(cold.requests <= 71 && cold.bytes <= 629005 && cold.gzip <= 195036,'cold viewer budget')
    if (index===0) await client.negative()
    for (const path of [json,packed]) {
      await choose(path)
      await check(openGrid+' && '+quiet)
      await settled()
      assert.ok(await js('document.getElementById("drop-hint").hidden'))
      assert.equal(host.rawCount(),0)
      assert.equal(await js('dropResults.starts'),0)
    }
    await click('#demo')
    await check(source+'.classList.contains("demo")')
    const corrupt = raw(2), small = raw(), large = raw(1,'.VRF',48*MiB)
    await choose(small,packed)
    await expectError(label('rawSelection'))
    await drop(raw(1,'.vrf.gz'))
    await expectError(label('rawSelection'))
    await drop(small,raw(1,'.VRF'))
    await expectError(label('rawSelection'))
    for (const n of [0,256*MiB+1]) {
      await dropOn('#raw-import')(raw(1,'.vrf',n))
      await expectError(label('rawSize'),n>0)
    }
    await key('Escape')
    await check(quiet)
    for (const [width,height] of viewports) {
      await resize(width,height)
      await js('document.getElementById("open").focus()')
      await choose(large)
      await check(panel + '.dataset.stage==="confirm" && ' + busy)
      assert.equal(await js('document.activeElement.id'),'raw-cancel')
      assert.equal(await js(status),format(lang,'rawLarge',48))
      assert.ok(await js('('+layout.toString()+')()'),'consent layout '+width)
      await pointerClick('#language')
      assert.equal(await js(status),format(lang==='ko'?'en':'ko','rawLarge',48))
      await pointerClick('#language')
      await pointerClick('#raw-cancel')
      await check(quiet)
      assert.equal(await js('document.activeElement.id'),'open')
      assert.equal(host.rawCount(),0)
    }
    await choose(raw(1,'.vrf',256*MiB))
    await check(panel+'.dataset.stage==="confirm"')
    await click('#help')
    await key('Escape')
    assert.ok(await js('!document.getElementById("shortcuts").open && !'+panel+'.hidden'))
    await key('Escape')
    await check(quiet)
    assert.equal(host.rawCount(),0)
    await choose(large)
    await choose(packed)
    await check(openGrid+' && '+quiet)
    await settled()
    assert.equal(host.rawCount(),0)

    await js('document.querySelector("[data-layer=grid]").click()')
    await seek(.42)
    await pointerClick('#draw')
    const board=await rect('#board')
    const x=board.x+board.width/2,y=board.y+board.height/2
    await mouse('mousePressed',x,y)
    await mouse('mouseMoved',x+45,y+14)
    await mouse('mouseReleased',x+45,y+14)
    await check('!document.getElementById("undo").disabled')
    const before=await js('('+previous.toString()+')()')
    const unchanged=async()=>{
      await settled()
      assert.deepEqual(await js('('+previous.toString()+')()'),before)
      assert.equal(await js('document.getElementById("file").value'),'')
      assert.ok(await js('!document.body.innerText.includes("generated-") && !document.body.innerText.includes("must never")'))
    }
    host.mode=installed?'absent':'plain'
    await choose(raw(1,'.vrf',1))
    await expectError(issue(3))
    await choose(sample('.vrf',gzipSync('wrapper')))
    await expectError(label('rawSelection'))
    assert.equal(host.requests.filter(k=>k==='wasm-drop/binding.js').length,0)
    await choose(small)
    await expectError(label('rawModule'),true)
    assert.equal(host.binaryCount(),0)
    assert.equal(host.bindingCount(),0)
    assert.ok(await js('document.querySelector("#raw-fallback code").textContent.includes("vrfkit vrfview")'))
    await click('#language')
    assert.equal(await js(status),format(lang==='ko'?'en':'ko','rawModule'))
    await click('#language')
    for (const [w,h] of viewports) {
      await resize(w,h)
      assert.ok(await js('('+layout.toString()+')()'),'decoder unavailable layout '+w)
    }
    await pointerClick('#raw-dismiss')
    await unchanged()

    for (const mode of ['mime','abi']) {
      host.mode=mode
      await choose(small)
      await expectError(label('rawModule'),true)
      await unchanged()
    }
    host.mode='mock'
    for (const [code,expected,cli] of [[2,3,false],[3,10,true],[4,'trap',true],[5,2,false],[7,14,true],[8,13,false],[9,15,false]]) {
      await choose(code===2?corrupt:raw(code))
      await expectError(issue(expected),cli)
      await unchanged()
    }
    await key('Escape')
    await check(quiet)
    host.mode='hold'
    await choose(small)
    await until(()=>!!host.release,'decoder response')
    await pointerClick('#raw-cancel')
    host.release()
    host.release=undefined
    await check(quiet)
    await unchanged()
    host.mode='mock'
    await js('dropResults.holdParse=true')
    await choose(small)
    await check('dropResults.dropped===1 && dropResults.live===1')
    await key('Escape')
    await js('dropResults.holdParse=false')
    await unchanged()
    const held=raw(6)
    const synchronous=async ()=>{
      await choose(held)
      await check('!document.getElementById("raw-progress").hidden && document.getElementById("raw-progress").value===0 && '+
        'document.getElementById("raw-progress").hasAttribute("value") && '+busy)
    }
    for (let i=0;i<3;i++) {
      await synchronous()
      if (!i) {
        await click('#language')
        assert.ok((await js(status)).includes('0%'))
        await click('#language')
      }
      const t=performance.now()
      if (i%2) await key('Escape')
      else await pointerClick('#raw-cancel')
      await check(quiet)
      assert.ok(performance.now()-t<4000,'cancel must not wait for synchronous execution')
      await unchanged()
    }
    assert.equal(await js('dropResults.ready.length'),0)
    await synchronous()
    await choose(json)
    await check(quiet+' && document.getElementById("undo").disabled')
    await settled()
    await synchronous()
    await click('#demo')
    await check(quiet+' && '+source+'.classList.contains("demo")')
    await settled()

    async function success(path,golden,delivery) {
      await js('window.expectedBundle='+JSON.stringify(golden)+';dropResults.phases=[]')
      const count=await js('dropResults.ready.length')
      const binding=host.bindingCount(),binary=host.binaryCount()
      await delivery(path)
      if (path===large) {
        await check(panel+'.dataset.stage==="confirm"')
        await pointerClick('#raw-continue')
      }
      await check('dropResults.ready.length>' + count + ' || ('+error+')')
      await settled()
      assert.equal(await js('dropResults.ready.length'),count+1)
      assert.equal(await js('dropResults.ready.at(-1)'),true,'native parity')
      assert.equal(host.bindingCount(),binding+1)
      assert.equal(host.binaryCount(),binary+1)
      assert.equal(await js(quiet),true)
      assert.equal(await js(source+'.textContent'),label('partialReplay'))
      assert.ok((await js('document.getElementById("provenance").textContent')).includes(label('rawScope')))
      assert.ok(await js('!document.getElementById("play").disabled && !document.getElementById("seek").disabled'))
      const phases=await js('dropResults.phases')
      for (const phase of [1,2]) {
        const pass=phases.filter(x=>x[0]===phase)
        assert.equal(pass[0][1],0)
        assert.ok(pass.at(-1)[1]===pass.at(-1)[2] && pass[0][2]>0)
      }
      assert.deepEqual(phases.at(-1),[3,0,0])
    }
    async function collect() {
      await send('HeapProfiler.collectGarbage')
      const {usedSize,backingStorageSize} = await send('Runtime.getHeapUsage')
      return Math.ceil((usedSize + (backingStorageSize??0))/1024)
    }
    await success(large,anonymous(),choose)
    await success(small,anonymous(),choose)
    const warm=await collect()
    for(let i=0;i<3;i++) {
      await synchronous()
      await key('Escape')
      await check(quiet)
      await settled()
      await success(small,anonymous(),choose)
    }
    const retained=await collect()
    assert.ok(retained<warm+4*1024,'unexpected retained buffers across repeated imports')
    await success(raw(1,'.VRF'),anonymous(),dropOn('#play'))
    if (installed) {
      host.mode='plain'
      // Retry a real corrupt recording immediately with a valid one.
      await drop(corrupt)
      await expectError(issue(3))
      assert.equal(await js(source+'.textContent'),label('partialReplay'))
      const pairs=['plain','stored']
      if (fixtures && existsSync(join(fixtures,'at-limit.json'))) pairs.push('at-limit')
      for (const pair of pairs) {
        const bytes=fixtures?readFileSync(join(fixtures,pair+'.bin')):syntheticReplay(pair==='stored')
        const baseline=readFileSync(fixtures?join(fixtures,pair+'.json'):'tests/fixtures/wasm-native.json')
        // The native CLI appends one LF after the serialized bundle.
        const expected=baseline.at(-1)===10?baseline.subarray(0,-1):baseline
        const golden=JSON.parse(expected)
        const rows=pair==='at-limit'?8192:4
        assert.deepEqual([golden.players.length,golden.tracks[0].samples[0],golden.provenance.tables.movement,
          golden.provenance.counts.movement,golden.provenance.diagnostics.duplicateTimes],[1,1250,rows,1,rows-1])
        client.control.expectedBytes=expected
        const count=client.control.nativeChecks.length
        const overHelp=pair==='stored' && host.strict
        if (overHelp) await click('#help')
        const delivery=pair==='plain'?choose:overHelp?dropOn('#shortcuts'):drop
        await success(sample(pair==='stored'?'.VRF':'.vrf',bytes),golden,delivery)
        assert.ok(await js('!document.getElementById("shortcuts").open'))
        client.control.expectedBytes=undefined
        assert.deepEqual(client.control.nativeChecks.slice(count),[true],'native bytes before transfer')
        const initial=await js('document.getElementById("seek").valueAsNumber')
        await click('#play')
        await check('document.getElementById("seek").valueAsNumber>'+initial)
        await click('#play')
      }
      // A format violation takes priority over the lower browser memory budget.
      for (const [size,code] of [[MiB+1,10],[16*MiB+1,3]]) {
        await drop(sample('.vrf',oversizedHeader(size)))
        await expectError(issue(code),code===10)
        await key('Escape')
        assert.equal(await js(source+'.textContent'),label('partialReplay'))
      }
      if (fixtures && existsSync(join(fixtures,'order-limit.bin'))) {
        await drop(sample('.vrf',readFileSync(join(fixtures,'order-limit.bin'))))
        await expectError(issue(11),true)
        await key('Escape')
        assert.equal(await js(source+'.textContent'),label('partialReplay'))
      }
      if (host.strict) {
        host.mode='deny'
        await choose(small)
        await expectError(label('rawModule'),true)
        await key('Escape')
        host.mode='plain'
      }
      const href=await js('document.querySelector("a[data-i18n=rawNotices]").href')
      assert.equal(href,host.base+prefix+'licenses/vrfkit/THIRD-PARTY-NOTICES.md')
      const notices=await js('fetch('+JSON.stringify(href)+').then(async r=>r.ok && r.text())')
      assert.ok(notices===readFileSync('dist/licenses/vrfkit/THIRD-PARTY-NOTICES.md','utf8'),'complete decoder notices')
    }
    await click('#language')
    assert.ok((await js('document.getElementById("provenance").textContent')).includes(format(lang==='ko'?'en':'ko','rawScope')))
    await js('window.dispatchEvent(new Event("online"))')
    await click('#language')
    const privateStorage = () => js(`(async()=>{
      const dbs=await indexedDB.databases()
      if(dbs.some(db=>db.name!=='vrfview-local-maps'))return false
      if(dbs.length && !await new Promise(resolve=>{
        const request=indexedDB.open('vrfview-local-maps')
        request.onsuccess=()=>{
          const db=request.result, count=db.transaction('maps').objectStore('maps').count()
          count.onsuccess=()=>{resolve(count.result===0);db.close()}
        }
      }))return false
      return Object.keys(localStorage).every(k=>k==='vrfview:lang'&&['ko','en'].includes(localStorage[k])) &&
        !sessionStorage.length && !(await caches.keys()).length && !(await navigator.serviceWorker.getRegistrations()).length
    })()`)
    assert.ok(await privateStorage(),'no file bytes or metadata stored during playback')
    await choose(packed)
    await check(openGrid+' && '+quiet)
    await settled()
    assert.ok(!(await js('document.getElementById("provenance").textContent')).includes(label('rawScope')))
    assert.ok(await privateStorage(),'no file bytes or metadata stored after switching replays')
    // The first local admission aborts a pending URL. Cancel must reveal the initial demo.
    host.mode='mock'
    await navigate(start+'&bundle=waiting.js')
    await until(()=>!!host.url,'initial bundle request')
    await check('document.body.classList.contains("pending")')
    await synchronous()
    host.url()
    host.url=undefined
    await key('Escape')
    await check(quiet+' && !document.body.classList.contains("pending") && '+source+'.classList.contains("demo")')
    await settled()
    await navigate(start+'&bundle=example.vrf')
    await check('!document.body.classList.contains("pending") && '+error)
    assert.equal(await js(panel+'.dataset.source'),'bundle')
    assert.equal(await js(status),label('urlError'))
    assert.equal(await js('document.getElementById("toast").textContent'),label('urlError'))
    await key('Escape')
    await check(quiet)

    // The pending initial bundle defers the demo's imagery. Replacing it with
    // a direct import must also defer imagery despite an explicit opt-in.
    await navigate(host.base+prefix+'?lang='+lang+'&assets=on&bundle=waiting.js')
    await until(()=>!!host.url,'initial bundle with artwork enabled')
    await check('document.body.classList.contains("pending") && document.getElementById("assets").checked')
    await success(small,anonymous(),dropOn('#open'))
    host.url()
    host.url=undefined
    await click('#language')
    await js('window.dispatchEvent(new Event("online"))')
    await tick()
    assert.ok(await js('!document.getElementById("assets").checked && !document.body.classList.contains("pending")'))
    await settled()
    assert.deepEqual(host.faults,[])
    console.log(lang, 'local imports, 3 layouts, cancellation, retries, coverage and privacy passed',
      {cold,workerTargets:client.control.started,fixtureParity:client.control.nativeChecks.length,
        warmKiB:warm,retainedKiB:retained})
  } finally {
    host.release?.()
    host.url?.()
    await client?.close()
    host.server.close()
  }
}

try {
  await session('ko','/vrfview/',0)
  await session('en','/',1)
} finally { rmSync(work,{recursive:true,force:true}) }
