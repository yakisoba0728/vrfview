/** Production smoke test. Network requests for game imagery are intercepted locally. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import { demo } from '../dist/demo.js'
import { chromium, until } from './chrome.mjs'

const work = mkdtempSync(join(tmpdir(), 'vrfview-browser-'))
const shots = process.env.VRFVIEW_SCREENSHOTS
const sample = demo()
sample.map = { name: 'Test grid', url: '/Game/Maps/Test/Test' }
sample.provenance.source = 'fixture'
const packed = gzipSync(JSON.stringify(sample))
const server = createServer((req, res) => {
  const path = req.url.split('?')[0]
  if (path === '/sample.vrfview.json.gz') {
    res.setHeader('Content-Type', 'application/gzip')
    res.end(packed)
  } else {
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (!/^[a-z-]+\.(?:html|js|css)$/.test(file)) { res.writeHead(404); res.end(); return }
    const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[file.split('.')[1]]
    res.setHeader('Content-Type', mime)
    res.end(readFileSync(join('dist', file)))
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
const errors = [], assetURLs = []
let client
try {
  const { send, on, evaluate: js } = client = await chromium(join(work, 'profile'))
  const check = (expr, timeout) => until(() => js(expr), expr, timeout)
  const tick = () => js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
  const node = selector => `document.querySelector(${JSON.stringify(selector)})`
  const click = async selector => { await js(node(selector) + '.click()'); await tick() }
  const select = async (selector, value) => {
    await js(`{const s=${node(selector)};s.value=${JSON.stringify(value)};s.dispatchEvent(new Event("change"))}`)
    await tick()
  }
  const resize = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await tick()
  }
  const key = async key => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key })
    await tick()
  }
  const file = async (selector, files) => {
    const root = await send('DOM.getDocument')
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.root.nodeId, selector })
    await send('DOM.setFileInputFiles', { nodeId, files })
  }
  const mouse = async (type, x, y) => {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
  }
  const clickAt = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await tick() }
  const rect = selector => js(`${node(selector)}.getBoundingClientRect().toJSON()`)
  const seek = async fraction => {
    await js(`{const s=document.getElementById('seek');s.value=Number(s.min)+(Number(s.max)-Number(s.min))*${fraction};s.dispatchEvent(new Event('input'))}`)
    await tick()
  }
  const pixels = () => js(`(()=>{
    const c=document.getElementById('board'), data=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    let total=0, sum=0, n=0, digest=0
    for(let i=0;i<data.length;i+=116) {
      const v=(data[i]+data[i+1]+data[i+2])/3
      sum+=v; total+=v*v; n++; digest=(Math.imul(digest,31)+data[i])|0
    }
    return {variance:Math.round(total/n-(sum/n)**2),digest}
  })()`)
  const capture = async name => {
    if (!shots) return
    assert.equal(await js('document.getElementById("map-name").textContent'), 'Foundry')
    assert.match(await js('document.getElementById("source").textContent'), /Synthetic/)
    mkdirSync(shots, { recursive: true })
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'))
  }
  on('Runtime.exceptionThrown', e => errors.push(e.exceptionDetails.exception?.description ?? 'uncaught page error'))
  on('Runtime.consoleAPICalled', e => { if (e.type === 'error') errors.push('console.error') })
  on('Log.entryAdded', e => { if (e.entry.level === 'error') errors.push(e.entry.text) })
  on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url)
    if (request.method !== 'GET' || request.headers.Referer || request.postData) errors.push('Unexpected asset request data')
    assetURLs.push(url.href)
    const media = 'https://media.valorant-api.com'
    let data
    if (url.origin === 'https://valorant-api.com') {
      const entries = {
        '/v1/maps': [{ displayName: 'Test grid', mapUrl: '/Game/Maps/Test/Test', displayIcon: media + '/maps/test/displayicon.png',
          xMultiplier: 0.00006, yMultiplier: -0.00006, xScalarToAdd: 0.5, yScalarToAdd: 0.5 }],
        '/v1/agents': [{ displayName: 'Jett', developerName: 'Wushu', displayIcon: media + '/agents/test/displayicon.png' }],
        '/v1/weapons': [{ displayName: 'Vandal', killStreamIcon: media + '/weapons/test/killstreamicon.png' }],
      }
      data = JSON.stringify({ data: entries[url.pathname] ?? [] })
    } else if (url.origin === media) {
      // An original geometric test card, independent of third-party art.
      data = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><path d="M0 0H100V100H0Z" fill="#186070"/><circle cx="50" cy="50" r="16" fill="white"/></svg>'
    } else errors.push('Unexpected network origin')
    void send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [
      { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Date', value: new Date().toUTCString() },
      { name: 'Content-Type', value: url.origin === media ? 'image/svg+xml' : 'application/json' },
    ], body: Buffer.from(data ?? '').toString('base64') }).catch(err => errors.push(err.message))
  })
  for (const domain of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(domain + '.enable')
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] })
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: work })
  await resize(1500, 920)
  await send('Page.navigate', { url: base + '/?assets=off' })
  await check('document.querySelectorAll(".player").length===10')
  await tick()
  assert.equal(await js('document.querySelectorAll(".round").length'), 26)
  assert.equal(await js('document.getElementById("phase").textContent'), 'POST-PLANT')
  assert.equal(assetURLs.length, 0)
  const initial = await pixels()
  assert.ok(initial.variance > 180)
  await capture('foundry')
  const stage = await rect('#board')
  const center = [stage.left + stage.width / 2, stage.top + stage.height / 2]
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: center[0], y: center[1], deltaX: 0, deltaY: -200 })
  await check('document.getElementById("coordinates").textContent.includes("cm")')
  await tick()
  assert.notEqual((await pixels()).digest, initial.digest)
  await mouse('mousePressed', ...center)
  await mouse('mouseMoved', center[0] + 30, center[1] + 40)
  await mouse('mouseReleased', center[0] + 30, center[1] + 40)
  await key('r')
  assert.equal((await pixels()).digest, initial.digest)
  const track = await rect('#seek')
  await mouse('mouseMoved', track.left + track.width * 50000 / 101000, track.top + track.height / 2)
  await check('document.getElementById("tip").textContent.includes("Planted")')
  await mouse('mouseMoved', 3, 3)
  await resize(1280, 720)
  assert.equal(await js('document.documentElement.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight'), true)
  await capture('foundry-laptop')
  await resize(1500, 920)
  await click('#heat')
  assert.notEqual((await pixels()).digest, initial.digest)
  await click('.dock [data-panel="layers"]')
  await click('#heat-all')
  await capture('foundry-heatmap')
  await select('#measure', 'deaths')
  await select('#heat-who', 'attack')
  assert.match(await js('document.getElementById("heat-count").textContent'), /Attack · Match · [0-9]+ deaths/)
  await select('#measure', 'kills')
  await select('#heat-who', '1')
  assert.match(await js('document.getElementById("heat-count").textContent'), /Mica · Match · [0-9]+ kills/)
  await click('#heat-all')
  assert.match(await js('document.getElementById("heat-count").textContent'), /Mica · R11/)
  await click('#close')
  await key('h')
  const stroke = async (tool, points) => {
    await click('[data-tool="' + tool + '"]')
    const [start, ...rest] = points.map(([x, y]) => [stage.left + stage.width * x, stage.top + stage.height * y])
    await mouse('mousePressed', ...start)
    for (const p of rest) await mouse('mouseMoved', ...p)
    await mouse('mouseReleased', ...rest.at(-1))
    await tick()
  }
  await stroke('arrow', [[0.2, 0.83], [0.092, 0.68]])
  await stroke('pen', [[0.092, 0.64], [0.09, 0.61], [0.091, 0.55], [0.128, 0.517], [0.154, 0.487], [0.166, 0.449]])
  await stroke('circle', [[0.18, 0.385], [0.14, 0.405]])
  await stroke('ruler', [[0.78, 0.795], [0.845, 0.721]])
  await mouse('mouseMoved', 3, 3)
  await capture('foundry-coaching')
  assert.notEqual((await pixels()).digest, initial.digest)
  await click('#clear')
  await click('[data-tool="pan"]')
  assert.equal((await pixels()).digest, initial.digest)
  await click('#data-button')
  await click('#save-demo')
  const exported = join(work, 'Foundry.vrfview.json.gz')
  await until(() => existsSync(exported), 'demo bundle download')
  const fileBytes = readFileSync(exported)
  assert.ok(gunzipSync(fileBytes).toString() === JSON.stringify(demo()), 'demo download changed the match')
  await click('#close')
  await click('[data-round="3"]')
  assert.equal(await js('document.getElementById("round-number").textContent'), 'R4')
  const early = await pixels()
  await seek(0.48)
  const late = await pixels()
  assert.notEqual(early.digest, late.digest)
  assert.ok(early.variance > 180 && late.variance > 180)
  const position = () => js('Number(document.getElementById("seek").value)')
  const before = await position()
  await key(' ')
  await check(`Number(document.getElementById("seek").value)>${before + 250}`)
  const fps = await js(`new Promise(resolve=>{
    const times=[];function draw(t){times.push(t);if(times.length<46)requestAnimationFrame(draw);
    else resolve(Math.round(45000/(times.at(-1)-times[0])))}requestAnimationFrame(draw)
  })`)
  await key(' ')
  const paused = await position()
  await key(']')
  assert.ok(await position() > paused)
  const stepped = await position()
  await key('l')
  assert.equal(await position(), stepped + 5000)
  await key('j')
  assert.equal(await position(), stepped)
  await click('[data-speed="8"]')
  await click('#loop')
  await seek(0.995)
  await key(' ')
  await check('Number(document.getElementById("seek").value)<Number(document.getElementById("seek").min)+12000')
  await key(' ')
  assert.equal(await js('document.getElementById("round-number").textContent'), 'R4')
  await click('[data-speed="1"]')
  await click('#loop')
  await key('1')
  assert.equal(await js('document.getElementById("following").hidden'), false)
  await key('r')
  await key('?')
  assert.equal(await js('document.querySelector("dialog").open'), true)
  await click('#dismiss')
  await click('.dock [data-panel="events"]')
  await click('[data-filter="combat"]')
  assert.match(await js('document.querySelector("#log time").textContent'), /^\d+:\d{2}\.\d{3}$/)
  assert.match(await js('document.getElementById("log").textContent'), /damage/)
  assert.match(await js('document.getElementById("log").textContent'), /Shot/)
  await click('#log [data-time]:nth-child(3)')
  assert.equal(await position(), await js('Number(document.querySelector("#log .now").dataset.time)'))
  await mouse('mouseMoved', 3, 3)
  await capture('foundry-combat')
  await resize(1280, 720)
  assert.ok(await js('["filters","events-panel","log"].every(id=>{const e=document.getElementById(id);return e.scrollWidth<=e.clientWidth})'))
  await resize(1500, 920)
  await click('[data-filter="kill"]')
  await click('#log [data-time]')
  assert.equal(await position(), await js('Number(document.querySelector("#log [data-time]").dataset.time)'))
  await click('#close')
  await click('[data-tool="arrow"]')
  const size = await rect('#board')
  await mouse('mousePressed', size.left + 110, size.top + 90)
  await mouse('mouseMoved', size.left + 225, size.top + 190)
  await mouse('mouseReleased', size.left + 225, size.top + 190)
  await tick()
  assert.equal(await js('document.getElementById("undo").disabled'), false)
  await click('[data-round="4"]')
  assert.equal(await js('document.getElementById("undo").disabled'), true)
  await click('[data-round="3"]')
  assert.equal(await js('document.getElementById("undo").disabled'), false)
  await click('#undo')
  await click('[data-tool="pan"]')
  const image = join(work, 'local.svg')
  writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><path fill="#316794" d="M0 0h640v420H0z"/><circle cx="125" cy="92" r="38" fill="pink"/></svg>')
  await file('#image-file', [image])
  await check('document.getElementById("map-mode").textContent.includes("Local")')
  await click('.dock [data-panel="map"]')
  const custom = await pixels()
  await select('#rotation', '90°')
  await click('#flip-x')
  await click('#flip-y')
  assert.notEqual((await pixels()).digest, custom.digest)
  await select('#rotation', '0°')
  await click('#flip-x')
  await click('#flip-y')
  await click('#start-cal')
  for (const selector of ['#board', '#cal-image']) {
    const q = await rect(selector)
    await clickAt(q.left + 0.32 * q.width, q.top + 0.31 * q.height)
    await clickAt(q.left + 0.76 * q.width, q.top + 0.63 * q.height)
  }
  assert.equal(await js('document.getElementById("calibration").hidden'), true)
  assert.notEqual((await pixels()).digest, custom.digest)
  await click('#cal-save')
  const saved = join(work, 'map-calibration.json')
  await until(() => existsSync(saved), 'calibration JSON download')
  assert.ok(JSON.parse(readFileSync(saved)).affine.every(Number.isFinite))
  const calibrated = await pixels()
  await js(`{const c=document.getElementById('board');window.calibratedPixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;true}`)
  await click('#image-rotate')
  await click('#image-y')
  assert.notEqual((await pixels()).digest, calibrated.digest)
  await file('#cal-file', [saved])
  await check('document.getElementById("toast").textContent.includes("Calibration applied")')
  await tick()
  const restored = await js(`(async()=>{
    const c=document.getElementById('board')
    const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    let changed=0,delta=0
    for(let i=0;i<data.length;i++) {
      const difference=Math.abs(window.calibratedPixels[i]-data[i])
      if (difference) changed++
      delta+=difference
    }
    delete window.calibratedPixels
    const {restoreMap}=await import('/assets.js')
    return {changed,mean:delta/data.length,transform:(await restoreMap("Foundry")).transform}
  })()`)
  assert.deepEqual(restored.transform, JSON.parse(readFileSync(saved)).affine)
  // SVG rasterization can vary slightly between repaints on different Chrome versions.
  assert.ok(restored.mean < 0.05, 'Calibration pixel mismatch ' + JSON.stringify(restored))
  await click('#close')
  await js('window.wasOpenBeforeReload=true')
  await send('Page.reload')
  await check('!window.wasOpenBeforeReload && document.getElementById("map-mode")?.textContent.includes("Local")')
  await click('.dock [data-panel="map"]')
  await click('#map-remove')
  await tick()
  assert.match(await js('document.getElementById("map-mode").textContent'), /Inferred/)
  // Browser-encoded PNG from a synthetic test swatch, delivered via the drop handler.
  await js(`(async()=>{
    const swatch=document.createElement('canvas'), paint=swatch.getContext('2d')
    paint.fillStyle='#d98032';paint.fillRect(0,0,300,150)
    const png=await new Promise(done=>swatch.toBlob(done,'image/png'))
    const transfer=new DataTransfer()
    transfer.items.add(new File([png],'swatch.png',{type:'image/png'}))
    document.getElementById('board').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}))
  })()`)
  await check('document.getElementById("map-mode").textContent.includes("Local")')
  const png = await pixels()
  await js(`{const s=document.getElementById('opacity');s.value=28;s.dispatchEvent(new Event('input'));s.dispatchEvent(new Event('change'))}`)
  await tick()
  assert.notEqual((await pixels()).digest, png.digest)
  await select('#anchors', await js('document.getElementById("anchors").options[1].value'))
  await click('#start-cal')
  assert.equal(await js('document.getElementById("cal-image").hidden'), false)
  await key('Escape')
  assert.equal(await js('document.getElementById("calibration").hidden'), true)
  await click('#start-cal')
  await click('.dock [data-panel="map"]')
  await click('#map-remove')
  assert.equal(await js('document.getElementById("calibration").hidden'), true)
  await click('#close')
  await send('Page.navigate', { url: base + '/?bundle=sample.vrfview.json.gz' })
  await check('document.getElementById("map-name")?.textContent==="Test grid"')
  assert.equal(await js('document.getElementById("save-demo").hidden'), true)
  // Pistol rounds only use sidearms. The mock weapon is a rifle.
  await click('[data-round="1"]')
  await check('document.getElementById("map-mode")?.textContent==="Minimap" && document.querySelector(".badge img") && document.querySelector(".weapon-image")!==null')
  assert.ok(assetURLs.some(url => url.includes('/v1/agents?isPlayableCharacter=true')))
  assert.ok(assetURLs.some(url => url.includes('/weapons/test/killstreamicon.png')))
  const cacheCount = '(async()=>{const c=await caches.open("vrfview-imagery-v1");return (await c.keys()).length})()'
  await check(`(async()=>await ${cacheCount}>=6)()`)
  const cached = await js(cacheCount)
  await click('.dock [data-panel="map"]')
  await click('#assets')
  await check('document.getElementById("map-mode").textContent.includes("Inferred")&&!document.querySelector(".badge img")')
  const requests = assetURLs.length
  const offline = value => send('Network.emulateNetworkConditions', { offline: value, latency: 0,
    downloadThroughput: -1, uploadThroughput: -1 })
  await offline(true)
  await check('navigator.onLine===false')
  await click('#assets')
  await check('document.getElementById("map-mode").textContent==="Minimap" && document.getElementById("asset-state").textContent.includes("ready")')
  assert.equal(assetURLs.length, requests)
  await click('#assets')
  await js('caches.delete("vrfview-imagery-v1")')
  await click('#assets')
  await check('document.getElementById("asset-state").textContent.includes("Vector fallback")')
  await check('document.getElementById("map-mode").textContent.includes("Inferred") && !document.querySelector(".badge img")')
  assert.ok((await pixels()).variance > 180)
  assert.equal(assetURLs.length, requests)
  await click('#assets')
  await offline(false)
  await check('navigator.onLine===true')
  await click('#close')
  const local = join(work, 'packed.vrfview.json.gz')
  writeFileSync(local, packed)
  await click('#demo')
  await file('#file', [local])
  await check('document.getElementById("map-name").textContent==="Test grid"')
  const unsupported = join(work, 'unsupported.json')
  writeFileSync(unsupported, JSON.stringify({ format: 'vrfview', version: 7 }))
  await file('#file', [unsupported])
  await check('document.getElementById("toast").textContent.includes("Invalid vrfview")')
  assert.equal(await js('document.getElementById("map-name").textContent'), 'Test grid')
  await file('#file', [exported])
  await check('document.getElementById("map-name").textContent==="Foundry" && document.getElementById("round-number").textContent==="R1"')
  // Optional local-only packer smoke. No screenshots after the synthetic section.
  const inputs = JSON.parse(process.env.VRFVIEW_SMOKE_INPUTS || '[]')
  for (const files of inputs) {
    await click('#demo')
    await file('#file', files)
    await check('!document.getElementById("source").textContent.includes("Synthetic")', 120000)
    await tick()
    assert.ok((await pixels()).variance > 50)
    assert.ok(await js('document.querySelectorAll(".round").length>1 && document.querySelectorAll(".player").length>=10'))
    await seek(0.66)
    assert.ok((await pixels()).variance > 50)
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ consoleAndPageErrors: errors.length, variance: [initial.variance, early.variance, late.variance],
    fps, demoGzipBytes: fileBytes.length, mockCacheEntries: cached, localInputSets: inputs.length, checks: 'ok' }))
} finally {
  if (client) await client.close()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
