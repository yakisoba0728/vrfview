import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { chromium, until } from './chrome.mjs'
import { viewerServer } from './browser-tools.mjs'
import { anonymous } from '../tests/direct-fixture.mjs'

/** Test-only controls. Never shipped or imported from the viewer. */
function observe() {
  const w = window.dropResults = { starts: 0, live: 0, ready: [], phases: [], parses: 0, dropped: 0, direct: 0 }
  const equal = (a,b) => a === b || a && b && typeof a === 'object' && typeof b === 'object' &&
    Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b,k) && equal(a[k],b[k]))
  window.Worker = class TestWorker extends Worker {
    constructor(url, options) {
      super(url, options)
      const raw = String(url).includes('/wasm-drop/')
      if (!raw) return
      this.running = true
      w.starts++
      w.live++
      this.addEventListener('message', ({ data }) => {
        if (data.type === 'ready') {
          w.ready.push(!!equal(data.bundle, window.expectedBundle))
          w.direct++
        }
        if (data.type === 'progress') w.phases.push([data.phase, data.done, data.total])
      })
    }
    postMessage(message, transfer) {
      if (message?.type === 'start' && (message.blob instanceof File || 'name' in message.blob)) w.exposed = true
      if (message?.type === 'parse') {
        w.parses++
        if (w.live !== 1) w.overlap = true
        if (w.holdParse) { w.dropped++; return }
      }
      super.postMessage(message, transfer)
    }
    terminate() {
      if (this.running) { this.running = false; w.live-- }
      super.terminate()
    }
  }
}

// CDP installs this in the test worker before its first instruction. Only a boolean
// leaves the worker. Compare the exact transfer before validation parses the JSON.
function compareNativeBytes(expected) {
  const post = MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage = function (message, ...args) {
    if (message?.type === 'json') {
      const bytes = new Uint8Array(message.bytes)
      globalThis.reportNativeParity(String(bytes.length === expected.length && bytes.every((b, i) => b === expected[i])))
    }
    return post.call(this, message, ...args)
  }
}

// Synchronous stub for ABI, timeout, privacy, trap and cancellation exercises.
function mockBinding(badVersion) {
  return `
    export const abi_version = () => ${badVersion ? 2 : 1}
    export default async function init({module_or_path: response}) {
      if (!(response instanceof Response) || (await response.arrayBuffer()).byteLength !== 1) throw Error()
      return {memory:new WebAssembly.Memory({initial:1, maximum:4096})}
    }
    export function convert_vrf_to_vrfview_json(size,read,progress,redact) {
      if (redact!==true) throw 13
      const code = read(0,1)[0]
      if (code === 2) throw 3
      if (code === 3) throw 10
      if (code === 4) throw Error('must never be displayed')
      if (code === 5) read(size,1)
      progress(1,0,size)
      if (code === 6) {
        const start=performance.now()
        while (performance.now() - start < 30000) {}
      }
      if (code === 7) progress(1,size+1,size)
      progress(1,size,size)
      progress(2,0,size)
      progress(2,size,size)
      progress(3,0,0)
      const bundle=${JSON.stringify(anonymous())}
      if (code === 8) bundle.provenance.redacted=false
      if (code === 9) return new Uint8Array([123,255,125])
      return new TextEncoder().encode(JSON.stringify(bundle))
    }
  `
}

const decoder = 'wasm-drop/decode-worker.js'
const validator = 'wasm-drop/validate-worker.js'
const binary = 'wasm/vrfkit_wasm_bg.wasm'
const moduleJS = 'wasm/vrfkit_wasm.js'
const facade = 'wasm-drop/binding.js'

export async function site(root = 'dist') {
  const requests = [], faults = []
  const state = { mode:'plain', requests, faults, prefix:'/', strict:false }
  function serve(file, req, res) {
    if (req.method !== 'GET' || !req.url.startsWith(state.prefix) || file !== 'index.html' && req.url.includes('?')) {
      faults.push('unexpected method or path')
    }
    requests.push(file)
    res.setHeader('X-Content-Type-Options','nosniff')
    if (state.strict && (file === decoder || file === validator)) {
      const wasm = file === decoder && state.mode !== 'deny'
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'" + (wasm ? " 'wasm-unsafe-eval'" : '') +
        "; connect-src " + (file === decoder ? "'self'" : "'none'") + "; object-src 'none'; base-uri 'none'")
    }
    if (file === 'probe.js') {
      res.end("fetch('https://example.invalid/').catch(()=>postMessage(1))")
      return true
    }
    if (file === 'waiting.js') {
      state.url = () => res.end('{}')
      return true
    }
    if (state.mode === 'plain' || state.mode === 'deny') return false
    if (file === facade) {
      res.end(state.mode === 'absent' ? 'export const installed=false' :
        "export {default,abi_version,convert_vrf_to_vrfview_json} from '../wasm/vrfkit_wasm.js'\nexport const installed=true")
      return true
    }
    if (file === moduleJS) {
      res.end(mockBinding(state.mode === 'abi'))
      return true
    }
    if (file === binary) {
      if (state.mode === 'mime') res.setHeader('Content-Type','text/html')
      const release = () => res.end(Buffer.alloc(1))
      if (state.mode === 'hold') state.release = release
      else release()
      return true
    }
  }
  const {server,base} = await viewerServer(undefined, undefined, {root,serve})
  server.on('request',(_,res) => { res.on('finish',() => { if (res.statusCode !== 200) faults.push('bad response') }) })
  function size() {
    let bytes=0, gzip=0, wasmBytes=0
    for (const file of requests) {
      const data=readFileSync(join(root,file))
      bytes+=data.length
      if (file===binary) wasmBytes+=data.length
      gzip+=gzipSync(data).length
    }
    return { requests:requests.length, bytes, gzip, wasmBytes }
  }
  return Object.assign(state, { server, base, size, rawCount: () => requests.filter(f=>/^wasm[-/]/.test(f)).length,
    binaryCount: () => requests.filter(f=>f===binary).length, bindingCount: () => requests.filter(f=>f===moduleJS).length })
}

/** Include child targets. A worker blocked by its own response policy must still be released on teardown. */
export async function guard(directory, server) {
  const client = await chromium(directory, { localOnly:true })
  const {send, on, evaluate:js} = client, { faults, base } = server
  const workers = new Set()
  const control = { probe:false, blocked:0, started:0, nativeChecks:[] }
  const fault = label => { if (!control.probe) faults.push(label) }
  on('Runtime.bindingCalled', ({name,payload}) => {
    if (name === 'reportNativeParity') control.nativeChecks.push(payload === 'true')
  })
  on('Runtime.exceptionThrown', () => fault('uncaught error'))
  on('Runtime.consoleAPICalled', e => { if (e.type === 'error') fault('console error') })
  on('Log.entryAdded', e => { if (e.entry.level === 'error') fault('error log') })
  on('Network.webSocketCreated', () => fault('socket'))
  on('Network.requestWillBeSent', ({request},sid)=>{
    if (control.probe && sid && request.url.startsWith('https:')) control.blocked++
    if (/^https?:/.test(request.url) && (new URL(request.url).origin !== base || request.method !== 'GET')) fault('external request')
  })
  on('Fetch.requestPaused', ({requestId}, sid)=>{
    if (control.probe && sid) control.blocked++
    else fault('external interception')
    void send('Fetch.failRequest', {requestId,errorReason:'BlockedByClient'},sid).catch(()=>{})
  })
  async function monitor(sid, decoder) {
    await send('Network.enable',{},sid)
    await send('Network.setCacheDisabled',{cacheDisabled:true},sid)
    if (sid) await send('Network.setBlockedURLs',{urls:['https://*']},sid)
    else await send('Fetch.enable',{patterns:[{urlPattern:'https://*'}]})
    await send('Runtime.enable',{},sid)
    if (decoder && control.expectedBytes) {
      await send('Runtime.addBinding',{name:'reportNativeParity'},sid)
      const expression='('+compareNativeBytes.toString()+')('+JSON.stringify([...control.expectedBytes])+')'
      const {exceptionDetails}=await send('Runtime.evaluate',{expression},sid)
      if (exceptionDetails) fault('byte comparison could not be installed')
    }
    if (!sid) await send('Log.enable')
  }
  on('Target.attachedToTarget', ({ sessionId:sid, targetInfo:target })=>{
    if (target.type !== 'worker') faults.push('unexpected target')
    workers.add(sid)
    control.started++
    void monitor(sid,target.url.endsWith('/wasm-drop/decode-worker.js')).catch(error=>{
      if (workers.has(sid)) faults.push('worker observation ' + error.message.split(' · ')[0])
    }).then(()=>send('Runtime.runIfWaitingForDebugger', {}, sid)).catch(()=>{})
  })
  on('Target.detachedFromTarget',({sessionId})=>workers.delete(sessionId))
  try {
    await monitor()
    await send('Page.enable')
    await send('DOM.enable')
    await send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true})
    await send('Page.addScriptToEvaluateOnNewDocument',{source:'(' + observe.toString() + ')()'})
  } catch (error) {
    await client.close()
    throw error
  }
  async function settled() {
    await until(async () => workers.size === 0 && await js('dropResults.live===0'), 'worker termination')
    assert.deepEqual(faults,[])
    assert.ok(await js('!dropResults.exposed && !dropResults.overlap'))
  }
  async function negative() {
    control.probe = true
    try {
      await js(`new Promise(resolve=>{
        const w=new Worker('./probe.js',{type:'module'})
        w.onmessage=()=>{w.terminate();resolve(true)}
      })`)
      await settled()
      assert.equal(control.blocked,1,'the worker network guard must intercept a synthetic external request')
    } finally { control.probe = false }
  }
  return Object.assign(client,{ settled, negative, control })
}
