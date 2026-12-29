/** Production smoke test. Network requests for game imagery are intercepted locally. */
import assert from 'node:assert/strict'
import { controls, viewerServer } from './browser-tools.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import { cacheName } from '../dist/assets.js'
import { demo } from '../dist/demo.js'
import { Replay } from '../dist/playback.js'
import { reviewChecks, verifyOverlays } from './review-checks.mjs'
import { chromium, until } from './chrome.mjs'

const work = mkdtempSync(join(tmpdir(), 'vrfview-browser-'))
const shots = process.env.VRFVIEW_SCREENSHOTS
const sample = demo()
sample.map = { name: 'Test grid', url: '/Game/Maps/Test/Test' }
sample.provenance.source = 'fixture'
const packed = gzipSync(JSON.stringify(sample))
const { server, base } = await viewerServer(packed)
const errors = [], assetURLs = []
let client
try {
  const { send, on, evaluate: js } = client = await chromium(join(work, 'profile'))
  const { check, tick, click, select, resize, key, file, mouse, clickAt, rect, seek } = controls(client)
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
    assert.match(await js('document.getElementById("source").textContent'), /Demo/)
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
      const ko = url.searchParams.get('language') === 'ko-KR'
      const entries = {
        '/v1/maps': [{ displayName: ko ? '시험 지도' : 'Test grid', mapUrl: '/Game/Maps/Test/Test', displayIcon: media + '/maps/test/displayicon.png',
          listViewIcon: media + '/maps/test/listviewicon.png',
          callouts: [{ regionName: ko ? '지점' : 'Site', superRegionName: 'A', location: { x: 1400, y: 1800 } }],
          xMultiplier: 0.00006, yMultiplier: -0.00006, xScalarToAdd: 0.5, yScalarToAdd: 0.5 },
          { displayName: ko ? '연습장' : 'Practice', mapUrl: '/Game/Maps/Practice/Practice',
            displayIcon: media + '/maps/practice/displayicon.png',
            xMultiplier: 0, yMultiplier: 0, xScalarToAdd: 0, yScalarToAdd: 0 }],
        '/v1/agents': [{ displayName: ko ? '제트' : 'Jett', developerName: 'Wushu', displayIcon: media + '/agents/test/displayicon.png',
          minimapPortrait: media + '/agents/test/minimapportrait.png',
          role: { displayName: ko ? '타격대' : 'Duelist', displayIcon: media + '/agents/roles/test/displayicon.png' },
          abilities: [{ slot: 'Ultimate', displayName: ko ? '칼날 폭풍' : 'Blade Storm',
            displayIcon: media + '/agents/test/abilities/ultimate/displayicon.png' }] },
          ...sample.players.slice(1).map(p => ({ displayName: p.agent,
            minimapPortrait: media + '/agents/other/minimapportrait.png' }))],
        '/v1/weapons': [{ displayName: ko ? '밴달' : 'Vandal', killStreamIcon: media + '/weapons/test/killstreamicon.png' }],
        '/v1/gear': [{ displayName: ko ? '중형 방어구' : 'Heavy Armor', displayIcon: media + '/gear/test/displayicon.png' }],
        '/v1/currencies': [{ displayName: ko ? '크레드' : 'Creds', displayIcon: media + '/currencies/test/displayicon.png' }],
        '/v1/gamemodes/equippables': [{ displayName: ko ? '스파이크' : 'Spike',
          killStreamIcon: media + '/gamemodeequippables/test/killstreamicon.png' }],
        '/v1/gamemodes': [{ displayName: ko ? '기본' : 'Standard', assetPath: 'GameModes/Bomb/BombGameMode_PrimaryAsset',
          displayIcon: media + '/gamemodes/test/displayicon.png' }],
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
  await send('Page.navigate', { url: base + '/vrfview/?lang=en&assets=off&bundle=sample.vrfview.json.gz' })
  await check('document.getElementById("map-name")?.textContent==="Test grid" && document.getElementById("workspace").ariaBusy==="false"')
  for (const file of ['LICENSE', 'NOTICE.md']) {
    const link = await js(`document.querySelector('a[href="./${file}"]').href`)
    assert.equal(link, base + '/vrfview/' + file)
    assert.equal(await js(`fetch("${link}").then(r => r.text())`), readFileSync(file, 'utf8'))
  }
  assert.ok(await js(`(async () => {
    const gzip = await (await fetch('./sample.vrfview.json.gz')).blob()
    const json = await new Response(gzip.stream().pipeThrough(new DecompressionStream('gzip'))).text()
    const worker = new Worker('./import-worker.js', { type: 'module' })
    const read = (content, name) => new Promise((done, fail) => {
      const reject = () => { clearTimeout(timer); fail(new Error('Worker failed on ' + name)) }
      const timer = setTimeout(reject, 8000)
      worker.onmessage = ({ data }) => { if (data.progress === undefined) { clearTimeout(timer); done(data) } }
      worker.onerror = worker.onmessageerror = reject
      worker.postMessage([new File([content], name)])
    })
    const equal = doc => doc?.tracks.every(tr => tr.samples instanceof Float64Array) &&
      JSON.stringify(doc, (_, v) => v instanceof Float64Array ? [...v] : v) === json
    try {
      for (const [data, name] of [[json, 'same.json'], [gzip, 'same.json.gz']]) {
        if (!equal((await read(data, name)).bundle)) return false
      }
      const rejected = await read(gzip.slice(0, gzip.size - 8), 'incomplete.json.gz')
      if (rejected.error?.key !== 'jsonError' || 'bundle' in rejected) return false
      if (!equal((await read(gzip, 'recovery.json.gz')).bundle)) return false
    } finally { worker.terminate() }
    const choose = (id, file) => {
      const transfer = new DataTransfer(), picker = document.getElementById(id)
      transfer.items.add(file)
      picker.files = transfer.files
      picker.dispatchEvent(new Event('change'))
    }
    choose('file', new File([json], 'same.json'))
    const toast = document.getElementById('toast')
    const message = toast.textContent
    choose('image-file', new File(['{}'], 'unsupported.json'))
    await Promise.resolve()
    return document.getElementById('workspace').ariaBusy === 'true' && !toast.hidden && message === toast.textContent
  })()`))
  await check('document.getElementById("workspace").ariaBusy==="false" && document.getElementById("save-demo").hidden')
  assert.equal(assetURLs.length, 0)
  const userAgent = await js('navigator.userAgent')
  await send('Network.setUserAgentOverride', { userAgent, acceptLanguage: 'ko-KR,ko' })
  await send('Page.navigate', { url: base + '/?assets=on&assets=off' })
  await check('document.getElementById("map-name")?.textContent==="바인드" && document.documentElement.lang==="ko"')
  await click('.player')
  await click('[data-panel="layers"]')
  await click('[data-layer="callouts"]')
  await click('#language')
  assert.equal(await js('document.getElementById("panel-title").textContent'), 'Display')
  assert.equal(await js('document.querySelector("[data-layer=callouts]").checked'), false)
  assert.match(await js('document.getElementById("following").textContent'), /Following Mica/)
  assert.equal(await js('document.getElementById("map-name").textContent'), 'Bind')
  assert.equal(await js('document.getElementById("asset-state").dataset.state'), 'off')
  await js('window.beforeLanguageReload=true')
  await send('Page.reload')
  await check('!window.beforeLanguageReload && document.getElementById("map-name")?.textContent==="Bind" && document.documentElement.lang==="en"')
  await click('#language')
  assert.equal(await js('localStorage.getItem("vrfview:lang")'), 'ko')
  await send('Network.setUserAgentOverride', { userAgent, acceptLanguage: 'en-US,en' })
  await send('Page.navigate', { url: base + '/?assets=off&lang=en&demo=foundry' })
  await check('document.querySelectorAll(".player").length===10 && document.getElementById("map-name")?.textContent==="Foundry"')
  await js('localStorage.removeItem("vrfview:lang")')
  await tick()
  assert.equal(await js('document.querySelectorAll(".round").length'), 26)
  assert.equal(await js('document.getElementById("phase").textContent'), 'Spike planted')
  assert.equal(await js('document.getElementById("clock").title'), 'Time until the Spike detonates')
  assert.equal(assetURLs.length, 0)
  const initial = await pixels()
  assert.ok(initial.variance > 180)
  await capture('foundry')
  assert.ok(await js('!performance.getEntriesByType("resource").some(r=>r.name.endsWith("/reference.js"))'))
  await click('#help')
  assert.ok(await js('document.querySelector("#shortcuts").open'))
  await check('document.querySelectorAll("#legend p").length >= 6 && document.querySelector("#legend").ariaBusy === "false"')
  await click('#dismiss')
  await click('#draw')
  assert.ok(await js('[...document.querySelectorAll("button:not([hidden])")].every(b=>b.title || b.hidden)'))
  await click('#draw')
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
  await check('document.getElementById("tip").textContent.includes("Spike planted")')
  await mouse('mouseMoved', 3, 3)
  await resize(1280, 720)
  assert.equal(await js('document.documentElement.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight'), true)
  await capture('foundry-laptop')
  await resize(1500, 920)
  const heatReady = () => check('!document.getElementById("heat-legend").hidden && !!document.getElementById("heat-count").textContent')
  await click('#heat')
  await heatReady()
  assert.notEqual((await pixels()).digest, initial.digest)
  await click('#heat-settings')
  await click('#heat-all')
  await heatReady()
  await capture('foundry-heatmap')
  await select('#measure', 'deaths')
  await select('#heat-who', 'attack')
  await heatReady()
  assert.match(await js('document.getElementById("heat-count").textContent'), /Attack · Match · [0-9]+ deaths/)
  await select('#measure', 'kills')
  await select('#heat-who', '1')
  await heatReady()
  assert.match(await js('document.getElementById("heat-count").textContent'), /Mica · Match · [0-9]+ kills/)
  await click('#heat-all')
  await heatReady()
  assert.match(await js('document.getElementById("heat-count").textContent'), /Mica · R11/)
  await click('#close')
  await key('h')
  await click('#draw')
  const stroke = async (tool, points) => {
    await click('[data-tool="' + tool + '"]')
    const [start, ...rest] = points.map(([x, y]) => [stage.left + stage.width * (x < 0.25 ? x + 0.1 : x), stage.top + stage.height * y])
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
  await click('#draw')
  assert.equal((await pixels()).digest, initial.digest)
  await click('.dock [data-panel="map"]')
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
  assert.equal(await js('document.activeElement.dataset.panel'), 'map')
  await js('document.getElementById("board").focus()')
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
  await select('#speeds', '8')
  await click('#loop')
  await seek(0.995)
  await key(' ')
  await check('Number(document.getElementById("seek").value)<Number(document.getElementById("seek").min)+12000')
  await key(' ')
  assert.equal(await js('document.getElementById("round-number").textContent'), 'R4')
  await select('#speeds', '1')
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
  await click('#draw')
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
  await click('#draw')
  const image = join(work, 'local.svg')
  writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><path fill="#316794" d="M0 0h640v420H0z"/><circle cx="125" cy="92" r="38" fill="pink"/></svg>')
  await file('#image-file', [image])
  await check('document.getElementById("map-mode").textContent.includes("Local")')
  await click('.dock [data-panel="map"]')
  await click('#map-options summary')
  await click('#custom-map summary')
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
  await check('document.getElementById("toast").textContent.includes("Alignment applied")')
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
    const {restoreMap}=await import('/local-map.js')
    const {image, transform}=await restoreMap('Foundry')
    URL.revokeObjectURL(image.src)
    return {changed,mean:delta/data.length,transform}
  })()`)
  assert.deepEqual(restored.transform, JSON.parse(readFileSync(saved)).affine)
  // SVG rasterization can vary slightly between repaints on different Chrome versions.
  assert.ok(restored.mean < 0.05, 'Calibration pixel mismatch ' + JSON.stringify(restored))
  await click('#close')
  await js('window.wasOpenBeforeReload=true')
  await send('Page.reload')
  await check('!window.wasOpenBeforeReload && document.getElementById("map-mode")?.textContent.includes("Local")')
  await click('.dock [data-panel="map"]')
  await click('#custom-map summary')
  await click('#map-remove')
  await tick()
  assert.match(await js('document.getElementById("map-mode").textContent'), /Estimated/)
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
  const beforeCalibration = await js('document.getElementById("seek").value')
  await click('#forward')
  assert.equal(await js('document.getElementById("seek").value'), beforeCalibration)
  await key('Escape')
  assert.equal(await js('document.getElementById("calibration").hidden'), true)
  assert.equal(await js('document.activeElement.id'), 'close')
  await key('Escape')
  assert.equal(await js('document.activeElement.id'), 'map-settings')
  await click('#map-settings')
  await click('#start-cal')
  await click('.dock [data-panel="map"]')
  await click('#map-remove')
  assert.equal(await js('document.getElementById("calibration").hidden'), true)
  await click('#close')
  assert.equal(assetURLs.length, 0)
  await send('Page.navigate', { url: base + '/?bundle=sample.vrfview.json.gz&assets=on' })
  await check('document.getElementById("map-name")?.textContent==="Test grid" && document.getElementById("asset-state")?.dataset.state==="ready"')
  assert.equal(await js('document.getElementById("save-demo").hidden'), true)
  // Pistol rounds only use sidearms. The mock weapon is a rifle.
  await click('[data-round="1"]')
  await check('document.getElementById("map-mode")?.textContent==="Game minimap" && document.querySelector(".badge img") && document.querySelector(".weapon-image")!==null')
  assert.ok(assetURLs.some(url => url.includes('/v1/agents?isPlayableCharacter=true')))
  assert.ok(assetURLs.some(url => url.includes('/weapons/test/killstreamicon.png')))
  await check('document.querySelector(".role-image") && document.querySelector(".ult-image") && document.querySelector(".gear-image")!==null')
  assert.ok(assetURLs.some(url => url.includes('/gamemodeequippables/test/killstreamicon.png')))
  assert.ok(!assetURLs.some(url => url.includes('/gamemodes/test/displayicon.png')))
  assert.ok(assetURLs.some(url => url.includes('/currencies/test/displayicon.png')))
  assert.ok(assetURLs.some(url => url.endsWith('/agents/test/minimapportrait.png')))
  const large = () => assetURLs.filter(url => url.endsWith('/agents/test/displayicon.png')).length
  assert.equal(large(), 0)
  await click('.player')
  await until(() => large() === 1, 'selected portrait')
  await click('#following')
  const originalTime = await position()
  const mediaCount = () => assetURLs.filter(u => u.includes('media.valorant-api.com')).length
  const cacheCount = `(async()=>{const c=await caches.open("${cacheName}");return (await c.keys()).length})()`
  await check(`(async()=>await ${cacheCount} >= ${7 + mediaCount()})()`)
  const images = mediaCount()
  await click('#language')
  await check('document.documentElement.lang==="ko" && document.getElementById("asset-state").dataset.state==="ready"')
  assert.equal(await position(), originalTime)
  assert.equal(await js('document.getElementById("map-name").textContent'), '시험 지도')
  assert.equal(await js('document.querySelector(".role-image").alt'), '타격대')
  assert.equal(await js('document.querySelector(".ult-image").alt'), '칼날 폭풍')
  assert.equal(await js('document.querySelector(".weapon-image").alt'), '밴달')
  assert.equal(await js('document.querySelector(".gear-image").alt'), '중형 방어구')
  assert.equal(mediaCount(), images, 'PNG cache should be shared between catalogue languages')
  assert.equal(assetURLs.filter(u => u.includes('language=ko-KR')).length, 7)
  assert.equal(await js('localStorage.getItem("vrfview:lang")'), 'ko')
  await click('#language')
  await check('document.documentElement.lang==="en" && document.getElementById("asset-state").dataset.state==="ready"')
  assert.equal(await js('document.getElementById("map-name").textContent'), 'Test grid')
  await check(`(async()=>await ${cacheCount}===${14 + images})()`)
  const cached = await js(cacheCount)
  await click('.dock [data-panel="map"]')
  await click('#assets')
  await check('document.getElementById("map-mode").textContent.includes("Estimated")&&!document.querySelector(".badge img")')
  const assetOverride = () => js('new URL(location.href).searchParams.getAll("assets")')
  assert.deepEqual(await assetOverride(), ['off'])
  assert.equal(await js('new URL(location.href).searchParams.get("bundle")'), 'sample.vrfview.json.gz')
  const requests = assetURLs.length
  const offline = value => send('Network.emulateNetworkConditions', { offline: value, latency: 0,
    downloadThroughput: -1, uploadThroughput: -1 })
  await offline(true)
  await check('navigator.onLine===false')
  await click('#assets')
  assert.deepEqual(await assetOverride(), ['on'])
  await check('document.getElementById("map-mode").textContent==="Game minimap" && document.getElementById("asset-state").textContent.includes("ready")')
  assert.equal(assetURLs.length, requests)
  await click('#assets')
  await js(`caches.delete("${cacheName}")`)
  await click('#assets')
  await check('document.getElementById("asset-state").dataset.state==="fallback"')
  await check('document.getElementById("map-mode").textContent.includes("Estimated") && !document.querySelector(".badge img")')
  assert.ok((await pixels()).variance > 180)
  assert.equal(assetURLs.length, requests)
  await click('#assets')
  await offline(false)
  await check('navigator.onLine===true')
  await click('#close')
  // Some Team Deathmatch maps need a manual fit that survives a language change.
  const practice = join(work, 'practice.vrfview.json.gz')
  writeFileSync(practice, gzipSync(JSON.stringify({ ...sample, map: { name: 'Practice', url: '/Game/Maps/Practice/Practice' } })))
  await file('#file', [practice])
  await check('document.getElementById("map-name").textContent==="Practice"')
  await click('.dock [data-panel="map"]')
  await click('#assets')
  await check('!document.getElementById("game-alignment").hidden && document.getElementById("asset-state").dataset.state==="ready"')
  assert.match(await js('document.getElementById("map-mode").textContent'), /Estimated/)
  assert.ok(await js('[...document.querySelectorAll(".armor")].some(el=>el.textContent.includes("Armor"))'))
  assert.equal(await js('document.getElementById("clock").title'), 'Time since the live phase began')
  assert.equal(await js('document.getElementById("elapsed").title'), 'Time since the round started')
  await click('#align-game')
  for (const selector of ['#board', '#cal-image']) {
    const q = await rect(selector)
    await clickAt(q.left + 0.32 * q.width, q.top + 0.31 * q.height)
    await clickAt(q.left + 0.76 * q.width, q.top + 0.63 * q.height)
  }
  await check('document.getElementById("map-mode").textContent==="Game minimap"')
  const fit = 'localStorage.getItem("vrfview:alignment:https://media.valorant-api.com/maps/practice/displayicon.png")'
  const matrix = JSON.parse(await js(fit))
  assert.ok(matrix.length === 6 && matrix.every(Number.isFinite))
  await click('#language')
  await check('document.getElementById("map-mode").textContent==="게임 미니맵" && !document.getElementById("reset-game").hidden')
  assert.equal(await js('document.getElementById("align-game").textContent'), '게임 미니맵 맞추기')
  await click('#reset-game')
  assert.equal(await js(fit), null)
  await click('#align-game')
  await click('#language')
  await check('document.getElementById("asset-state").dataset.state==="ready" && document.getElementById("calibration").hidden')
  assert.match(await js('document.getElementById("map-mode").textContent'), /Estimated/)
  await click('#assets')
  await click('#close')
  const local = join(work, 'packed.vrfview.json.gz')
  writeFileSync(local, packed)
  await click('#demo')
  // Supersede a real worker while it is decompressing an earlier file.
  await file('#file', [exported])
  await file('#file', [local])
  await check('document.getElementById("map-name").textContent==="Test grid" && document.getElementById("workspace").ariaBusy==="false"')
  const unsupported = join(work, 'unsupported.json')
  writeFileSync(unsupported, JSON.stringify({ format: 'vrfview', version: 7 }))
  await file('#image-file', [unsupported])
  await check('document.getElementById("toast").textContent.includes("PNG, SVG or WebP")')
  assert.ok(await js(`(() => {
    const files = new DataTransfer()
    files.items.add(new File(['{}'], 'sample.json'))
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: files }))
    if (document.getElementById('drop').hidden) return false
    window.dispatchEvent(new DragEvent('dragend', { dataTransfer: files }))
    return document.getElementById('drop').hidden
  })()`))
  await file('#file', [unsupported])
  await check('document.getElementById("toast").textContent.includes("Invalid vrfview")')
  assert.equal(await js('document.getElementById("map-name").textContent'), 'Test grid')
  await file('#file', [exported])
  await check('document.getElementById("map-name").textContent==="Foundry" && document.getElementById("round-number").textContent==="R1"')
  const interaction = {}
  for (const lang of ['ko', 'en']) {
    await send('Page.navigate', { url: base + '/?assets=on&lang=' + lang + '&bundle=sample.vrfview.json.gz' })
    await check(`document.documentElement.lang==="${lang}" && !document.body?.classList.contains("pending") &&
      document.getElementById("asset-state")?.dataset.state==="ready"`)
    const input = { client, replay: new Replay(sample), lang, synthetic: true }
    interaction[lang] = await reviewChecks(input)
    await key('4')
    await verifyOverlays(input)
    const shield = join(work, 'shield.json')
    const start = sample.rounds[0].start
    writeFileSync(shield, JSON.stringify({ ...sample, map: { name: 'Shield test' }, events: [],
      states: [{ p: 1, t: start + 100, armor: 0 }, { p: 1, t: start + 200, armorType: null, armor: 0 },
        { p: 1, t: start + 300, armorType: 'Plasma', armor: 9, regenPool: 31, hp: 100, overheal: 20 },
        { p: 1, t: start + 400, armor: 25, regenPool: 0, overheal: 0 },
        { p: 1, t: start + 500, armorType: null, armor: 0 }] }))
    await file('#file', [shield])
    await check('document.getElementById("map-name").textContent==="Shield test"')
    await js('window.shieldCard = document.querySelector(\'.player[data-player="1"]\')')
    for (const offset of [100, 200, 100, 300, 400, 500, 400, 300, 200]) {
      await js(`{const s=document.getElementById("seek");s.value=${start + offset};s.dispatchEvent(new Event("input"))}`)
      await tick()
      const [title, value, bonus] = await js(`(() => {
        const card = window.shieldCard, row = card.querySelector('.armor')
        return [card.isConnected && row.title, row.textContent.trim(), card.querySelector('.vitals em')?.textContent ?? '']
      })()`)
      assert.equal(bonus, offset === 300 ? '+20' : '')
      if (offset === 300 || offset === 400) {
        assert.ok(title.includes((lang === 'ko' ? '남은 재생량 ' : 'Regen reserve ') + (offset === 300 ? 31 : 0)))
        assert.ok(value.endsWith(offset === 300 ? '9' : '25'))
      } else assert.equal(title, (lang === 'ko' ? ['방어구', '방어구 미장착'] : ['Armor', 'No shield equipped'])[offset === 100 ? 0 : 1])
    }
  }
  // Optional local-only packer smoke. No screenshots after the synthetic section.
  const inputs = JSON.parse(process.env.VRFVIEW_SMOKE_INPUTS || '[]')
  for (const files of inputs) {
    await click('#demo')
    await file('#file', files)
    await check('document.getElementById("save-demo").hidden || (!document.getElementById("toast").hidden && document.getElementById("workspace").ariaBusy==="false")', 120000)
    assert.ok(await js('document.getElementById("save-demo").hidden'), 'Could not import a supplied local replay')
    await tick()
    assert.ok((await pixels()).variance > 50)
    assert.ok(await js('document.querySelectorAll(".round").length>1 && document.querySelectorAll(".player").length>=10'))
    await seek(0.66)
    assert.ok((await pixels()).variance > 50)
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ consoleAndPageErrors: errors.length, variance: [initial.variance, early.variance, late.variance],
    fps, interaction, demoGzipBytes: fileBytes.length, mockCacheEntries: cached, localInputSets: inputs.length, checks: 'ok' }))
} finally {
  if (client) await client.close()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
