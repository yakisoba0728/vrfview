/** Optional offline integration test. Only generated geometry and the built-in demo are served. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { controls } from '../scripts/browser-tools.mjs'
import { chromium } from '../scripts/chrome.mjs'
import { Fixture } from './view3d-fixtures.mjs'

function mapMetadata() {
  const sites = ['A', 'B', 'C'].map((site, i) => {
    const y = (i - 1) * 5100
    const cornersUeCm = []
    for (const x of [600, 1800]) for (const b of [y - 500, y + 500]) for (const z of [0, 250]) cornersUeCm.push([x, b, z])
    const box = { min: cornersUeCm[0], max: cornersUeCm.at(-1) }
    return { actor: 'Pad', site, positionUeCm: [1200, y, 0], plantBoundsCm: box,
      plantZones: [{ name: 'zone', cornersUeCm, ueBoundsCm: box }] }
  })
  return JSON.stringify({ maps: [{ mapCode: 'Foundry', displayName: 'Foundry', minimap: null, sites,
    ueBoundsCm: { min: [-5000, -7500, -100], max: [5000, 7500, 1500] }, spawns: [], spawnRooms: [],
    barriers: [{ name: 'Gate', positionUeCm: [-500, 0, 120], pitchYawRollDeg: [0, 0, 0], scale: [1, 1, 1], meshBoundsCm: null }],
    floorZBoundariesCm: null, derivedLayerSamplesCm: [[0, 0, 0, 300, 150], [500, 0, 0, 300, 150]] }] })
}

function abilityMetadata() {
  const dir = '/Game/Characters/Fixture/A/'
  return JSON.stringify({ units: { distance: 'cm', time: 'ms' }, slotDirectories: { Fixture: { Ability1: dir } },
    tuning: [], abilities: [{ agentCode: 'Fixture', slot: 'Ability1', category: 'smoke', exactClassPath: dir + 'Zone.Zone_C',
      radiusCm: 420, innerRadiusCm: null, widthCm: null, lengthCm: null, heightCm: null, thicknessCm: null,
      activeDurationMs: null, windupMs: null, fadeMs: null, sources: { radiusCm: 'fixture' }, additionalMeasurements: [] }] })
}

function layoutIssues() {
  const issues = []
  const get = id => document.getElementById(id)
  const stage = get('stage').getBoundingClientRect()
  const overlaps = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + 0.5 &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 0.5
  function inspect(nodes, container, touch) {
    const visible = nodes.filter(n => n.getBoundingClientRect().width)
    for (const [i, node] of visible.entries()) {
      const a = node.getBoundingClientRect()
      if (a.left < container.left - 1 || a.right > container.right + 1 || a.top < container.top - 1 ||
          a.bottom > container.bottom + 1) issues.push(node.id + ' outside container')
      if (touch && innerWidth <= 930 && (a.width < 44 || a.height < 44)) issues.push(node.id + ' touch size')
      if (node.scrollWidth > node.clientWidth + 1) issues.push(node.id + ' horizontal overflow')
      for (const next of visible.slice(i + 1)) {
        if (overlaps(a, next.getBoundingClientRect())) issues.push(node.id + ' covers ' + next.id)
      }
    }
  }
  inspect(['toolbar3d', 'maps3d', 'hint3d', 'status3d', 'following', 'spotlight'].map(get), stage, false)
  for (const root of ['toolbar3d', 'maps3d']) {
    const box = get(root)
    if (!box.offsetWidth) issues.push(root + ' hidden')
    inspect([...box.querySelectorAll('button,select,#model3d')], box.getBoundingClientRect(), root === 'toolbar3d')
  }
  return issues
}

// Camera and display groups use the stage width. A desktop stage between
// roster panels can be much narrower than the viewport itself.
function sweepWidth(check, max) {
  const stage = document.getElementById('stage'), toolbar = document.getElementById('toolbar3d')
  const original = stage.style.width
  const issues = []
  try {
    for (let w = 320; w <= max; w++) {
      stage.style.width = w + 'px'
      for (const settings of w <= 650 ? [true, false] : [false]) {
        toolbar.classList.toggle('settings', settings)
        const failures = check()
        if (failures.length) issues.push([w, settings, ...failures])
        if (issues.length >= 4) return issues
      }
    }
  } finally {
    toolbar.classList.remove('settings')
    stage.style.width = original
  }
  return issues
}

const work = mkdtempSync(join(tmpdir(), 'vrfview-3d-'))
// The shared 2D server intentionally does not expose calibration or tactical modules.
const fixtures = new Map()
const server = createServer((req, res) => {
  const path = req.url.split('?')[0].replace(/^\/vrfview\//, '') || 'index.html'
  let bytes = fixtures.get(path)
  if (!bytes && /^(?:(?:calibration|tactical3d|view3d)\/)?[a-z0-9-]+\.(?:js|css|html)$|^maps-3d\/maps-manifest\.json$/.test(path)) {
    if (existsSync(join('dist', path))) bytes = readFileSync(join('dist', path))
  }
  if (!bytes) { res.writeHead(404); res.end(); return }
  const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', json: 'application/json', glb: 'model/gltf-binary' }
  res.setHeader('Content-Type', types[path.split('.').at(-1)])
  res.end(bytes)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
const errors = [], requests = []
let client
try {
  const f = new Fixture()
  f.json.materials = [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.5, 0.8, 0.6, 1] } },
    { alphaMode: 'BLEND', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.5, 0.2, 0.1, 0.5] } },
    { doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.05, 0.2, 0.3, 1] } }]
  f.add([-50, 0, -75, -50, 0, 75, 50, 0, 75, 50, 0, -75], new Uint16Array([0, 1, 2, 2, 3, 0]),
    [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]).material = 0
  f.add([0, 0, -5, 0, 20, 0, 0, 0, 5]).material = 1
  f.add([-30, 0, -30, 0, 0, 30, 30, 0, -30]).material = 2
  const bytes = Buffer.from(f.encode())
  const fileName = 'generated.glb', glb = join(work, fileName), manifest = join(work, 'maps-manifest.json')
  const bad = join(work, 'truncated.glb')
  writeFileSync(glb, bytes)
  writeFileSync(bad, bytes.subarray(0, 19))
  writeFileSync(manifest, JSON.stringify({ maps: [{ mapCode: 'Foundry', displayName: 'Foundry', file: fileName,
    bytes: bytes.length, triangles: 4, sha256: createHash('sha256').update(bytes).digest('hex') }] }))

  const calibration = join(work, 'map-calibration.json'), specs = join(work, 'ability-specs.json')
  writeFileSync(calibration, mapMetadata())
  writeFileSync(specs, abilityMetadata())
  fixtures.set('pack/maps-3d/maps-manifest.json', readFileSync(manifest))
  fixtures.set('pack/maps-3d/generated.glb', bytes)
  fixtures.set('pack/metadata/map-calibration.json', mapMetadata())
  fixtures.set('pack/metadata/ability-specs.json', abilityMetadata())

  const { send, on, evaluate: js } = client = await chromium(join(work, 'profile'), { webgl: true })
  const { check, tick, pointerClick, click, file, resize, seek, key, select, mouse, rect } = controls(client)
  const layout = async label => assert.deepEqual(await js('(' + layoutIssues + ')()'), [], label)
  on('Runtime.exceptionThrown', e => errors.push(e.exceptionDetails.exception?.description ?? 'page error'))
  on('Runtime.consoleAPICalled', e => { if (e.type === 'error') errors.push('console error') })
  on('Log.entryAdded', ({ entry }) => { if (entry.level === 'error') errors.push(entry.text) })
  on('Network.responseReceived', ({ response }) => {
    if (response.status >= 400) errors.push('HTTP ' + response.status + ' ' + new URL(response.url).pathname)
  })
  on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url)
    if (url.origin === base) requests.push(url.pathname)
    else if (/^https?:$/.test(url.protocol)) errors.push('external request')
  })
  for (const domain of ['Page', 'DOM', 'Network', 'Runtime', 'Log']) await send(domain + '.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.byId = id => document.getElementById(id)
    window.contexts = window.draws = window.staticUploads = 0
    window.glErrors = []
    window.liveHandles = new Set()
    window.batches = { solid: 0, transparent: 0, maps: 0 }
    window.ceilings = []
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(kind,...args) {
      if (kind !== 'webgl2') return get.call(this,kind,...args)
      contexts++
      if (window.unsupported) return null
      const gl = window.gl = get.call(this,kind,...args)
      if (gl && !gl.observed) {
        gl.observed = true
        for (const type of ['Buffer','Texture','Program','Shader','VertexArray','Framebuffer']) {
          const create = gl['create' + type].bind(gl), remove = gl['delete' + type].bind(gl)
          gl['create' + type] = (...args) => {
            const obj = create(...args)
            if (obj) liveHandles.add(obj)
            return obj
          }
          gl['delete' + type] = obj => { liveHandles.delete(obj); remove(obj) }
        }
        let mesh = false
        const upload = gl.bufferData.bind(gl), elements = gl.drawElements.bind(gl), vector = gl.uniform2fv.bind(gl)
        gl.uniform2fv = (location, data) => { ceilings.push(data[1]); vector(location, data) }
        gl.bufferData = (...args) => {
          if (args[2] === gl.STATIC_DRAW) staticUploads++
          if (args[0] === gl.ELEMENT_ARRAY_BUFFER && args[2] === gl.STREAM_DRAW) mesh = true
          upload(...args)
        }
        gl.drawElements = (...args) => {
          if (mesh) {
            const opaque = gl.getParameter(gl.DEPTH_WRITEMASK)
            if (!gl.isEnabled(gl.DEPTH_TEST) || gl.isEnabled(gl.CULL_FACE) || gl.isEnabled(gl.BLEND) === opaque ||
                args[0] !== gl.TRIANGLES || args[2] !== gl.UNSIGNED_INT || args[3] !== 0) glErrors.push('batch state')
            batches[opaque ? 'solid' : 'transparent']++
            mesh = false
          } else batches.maps++
          elements(...args)
        }
        const instanced = gl.drawArraysInstanced.bind(gl), error = gl.getError.bind(gl)
        gl.drawArraysInstanced = (...args) => { draws++; instanced(...args) }
        gl.getError = () => {
          const code = error()
          if (code && code !== gl.CONTEXT_LOST_WEBGL) glErrors.push(code)
          return code
        }
      }
      return gl
    }
  ` })
  await resize(1366, 850)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await send('Page.navigate', { url: base + '/vrfview/?demo=foundry&assets=off&view=2d&lang=en' })
  await check('window.byId && byId("map-name")?.textContent === "Foundry"')
  assert.equal(await js('contexts'), 0)
  assert.equal(requests.some(p => /\/(view3d|maps-3d|tactical3d|calibration|metadata)\//.test(p)), false)
  const time = () => js('byId("seek").value')
  const initial = await time()
  const mode = name => check('byId("view3d").dataset.camera === "' + name + '"')
  await pointerClick('#view-3d')
  await check('draws > 0')
  await mode('orbit')
  assert.equal(await time(), initial)
  assert.equal(await js('byId("model3d").textContent'), 'Elevation grid')
  await check('performance.getEntriesByType("resource").some(e => e.name.endsWith("/maps-3d/maps-manifest.json"))')
  assert.equal(requests.some(path => path.includes('/metadata/')), false, 'Empty pack must not probe metadata')
  await js(`import('./tactical3d/index.js').then(({Tactical3DLayer}) => {
    const proto = Tactical3DLayer.prototype, build = proto.buildTacticalFrame
    window.stats = { frames: 0, overlaps: 0, labels: 0, truncated: 0, tracked: 0 }
    proto.buildTacticalFrame = function(frame, options) {
      const g = build.call(this, frame, options)
      const used = [...(options.reserved ?? [])]
      for (const l of g.labels) {
        if (used.some(r => Math.abs(l.x-r.x)*2 < l.w+r.w && Math.abs(l.y-r.y)*2 < l.h+r.h)) stats.overlaps++
        if (l.x-l.w/2<0 || l.y-l.h/2<0 || l.x+l.w/2>g.view.width || l.y+l.h/2>g.view.height) stats.overlaps++
        used.push(l)
      }
      stats.labels += g.labels.length
      stats.frames++
      stats.truncated += +g.truncated
      if (options.previous && options.previous.timeMs < frame.t) stats.tracked++
      window.last = { beacons:g.beacons.length, clip:g.clipY, opacity:g.barrierOpacity, focus:g.director.focus,
        labels:g.labels.length, floor:typeof this.config.floorAt === 'function', view:g.view.matrix, inside:!!g.insideSmoke,
        selfBadge:g.labels.some(l => l.data.type==='player' && l.data.id===options.pov),
        calibrated:!!this.config.specs, triangles:(g.opaque.indices.length+g.translucent.indices.length)/3 }
      return g
    }
  })`)
  await key('d')
  await mode('director')
  assert.equal(await js('byId("director3d").ariaPressed'), 'true')
  assert.equal(await js('last.focus'), 'post-plant')
  const shot = await js('last.view')
  await click('#play')
  await check('stats.tracked >= 2')
  await click('#play')
  await seek(0.2)
  await js(`{ const s=byId('seek'); s.value=${initial}; s.dispatchEvent(new Event('input')) }`)
  await tick()
  assert.deepEqual(await js('last.view'), shot, 'A seek must clear the director transition')
  await key('d')
  await mode('orbit')
  assert.deepEqual(await js('last.view'), shot, 'Manual handoff must retain the current shot')
  await pointerClick('#director3d')
  const stage = await rect('#scene3d')
  const x = stage.left + stage.width / 2, y = stage.top + stage.height / 2
  await mouse('mousePressed', x, y)
  await mouse('mouseMoved', x + 40, y + 20)
  await mouse('mouseReleased', x + 40, y + 20)
  await mode('orbit')
  await tick()
  assert.notDeepEqual(await js('last.view'), shot)
  await key('d')
  await key('g')
  await mode('free')
  await key('d')
  await mode('free')
  await key('o')
  assert.equal(await js('byId("floor-choice3d").hidden'), true)
  assert.deepEqual(await js('[...byId("preset3d").options].map(o=>o.value)'), ['', 'overview', 'A', 'B', 'C'])
  await file('#file3d', [manifest, glb, calibration, specs])
  await check('byId("model3d").textContent === "generated.glb"')
  await tick()
  assert.ok(await js('gl.getParameter(gl.POLYGON_OFFSET_UNITS) > 0'))
  assert.equal(await js('gl.isEnabled(gl.POLYGON_OFFSET_FILL)'), false, 'Only opaque map draws may apply depth bias')
  await check('last?.beacons === 3 && last.calibrated && last.floor')
  assert.equal(await js('byId("floor-choice3d").hidden'), false)
  assert.equal(await js('byId("cut3d").hidden'), false)
  for (const id of ['A', 'B', 'C', 'overview']) {
    await select('#preset3d', id)
    assert.equal(await js('byId("preset3d").value'), id)
    await mode('orbit')
  }
  await seek(0.02)
  assert.equal(await js('last.opacity'), 1)
  const zones = await js('last.triangles')
  await pointerClick('#volumes3d')
  assert.equal(await js('byId("volumes3d").ariaPressed'), 'false')
  assert.ok(await js('last.beacons === 0 && last.opacity === 0 && last.triangles < ' + zones))
  await pointerClick('#volumes3d')
  assert.equal(await js('last.beacons'), 3)
  const handles = await js('liveHandles.size')
  const fitted = await js('ceilings.at(-1)'), uploads = await js('staticUploads')
  await select('#floor3d', '0')
  assert.equal(await js('last.clip'), 1.5)
  assert.equal(await js('ceilings.at(-1)'), 1.5)
  await select('#floor3d', '')
  assert.equal(await js('ceilings.at(-1)'), fitted)
  assert.equal(await js('staticUploads'), uploads, 'A floor change must preserve static mesh buffers')
  await select('#floor3d', '0')
  await pointerClick('#cut3d')
  assert.ok(await js('ceilings.at(-1) > 1e10 && byId("floor3d").value === ""'))
  await pointerClick('#cut3d')
  assert.equal(await js('ceilings.at(-1)'), fitted)
  assert.equal(await js('liveHandles.size'), handles)
  await js(`{ const s=byId('seek'); s.value=${initial}; s.dispatchEvent(new Event('input')) }`)
  await tick()
  assert.equal(await js('last.opacity'), 0)
  assert.ok(await js('batches.solid > 0 && batches.transparent > 0 && batches.maps > 0'))
  assert.ok(await js('!gl.isEnabled(gl.CULL_FACE) && !gl.isEnabled(gl.BLEND) && gl.getParameter(gl.DEPTH_WRITEMASK)'))
  await file('#file3d', [bad])
  await check('byId("status3d").textContent.includes("GLB")')
  assert.equal(await js('byId("model3d").textContent'), fileName)
  await pointerClick('#language')
  assert.match(await js('byId("status3d").textContent'), /파일/)
  await pointerClick('#clear3d')
  assert.equal(await js('byId("model3d").textContent'), '고도 격자')
  await check('last.beacons === 0 && byId("floor-choice3d").hidden')
  await file('#file3d', [glb])
  await check('byId("model3d").classList.contains("loaded")')
  await file('#file3d', [specs, calibration])
  await check('last.beacons === 3 && last.calibrated && !byId("floor-choice3d").hidden')
  await key('g')
  await mode('free')
  await key(' ')
  await tick()
  assert.equal(await time(), initial, 'Space must only move the free camera')
  await key('o')
  await mode('orbit')
  await click('.player[data-player="1"]')
  await key('i')
  await mode('pov')
  await key('t')
  assert.equal(await js('byId("shoulder3d").ariaPressed'), 'true')
  await click('#reset3d')
  // Foundry round 11 places agent 7 inside a full smoke sphere at 63.35 s.
  await js('{ const s=byId("seek"); s.value=Number(s.min)+63350; s.dispatchEvent(new Event("input")) }')
  await tick()
  await click('.player[data-player="7"]')
  await key('i')
  await mode('pov')
  await check('last.inside && !last.selfBadge')
  const wash = () => js('byId("overlay3d").getContext("2d").getImageData(0,0,1,1).data[3]')
  const opacity = await wash()
  assert.ok(opacity > 0 && opacity < 100, 'Inside smoke should tint the POV without covering it')
  await click('#reset3d')
  assert.equal(await wash(), 0)
  await seek(0.75)
  const later = Number(await time())
  await seek(0.35)
  assert.ok(Number(await time()) < later)
  const viewports = [[1500, 920], [1366, 850], [1280, 720], [1024, 768], [931, 480], [930, 480],
    [881, 600], [844, 390], [651, 520], [650, 500], [568, 320], [480, 620], [390, 844], [381, 640], [320, 480]]
  for (const lang of ['ko', 'en']) {
    if (lang === 'en') await pointerClick('#language')
    assert.equal(await js('document.documentElement.lang'), lang)
    for (const [w, h] of viewports) {
      await resize(w, h)
      await layout(lang + ' ' + w + 'x' + h)
      if (w === 1500 || w === 930) {
        assert.deepEqual(await js('(' + sweepWidth + ')(' + layoutIssues + ',' + w + ')'), [], lang + ' at ' + w)
      }
      if (await js('byId("settings3d").offsetWidth > 0')) {
        await pointerClick('#settings3d')
        await layout(lang + ' display ' + w + 'x' + h)
        assert.ok(await js('byId("volumes3d").offsetWidth > 0 && byId("floor3d").offsetWidth > 0'))
        await pointerClick('#settings3d')
      }
    }
  }
  await resize(1366, 850)
  for (const id of ['sights3d', 'labels3d']) {
    await pointerClick('#' + id)
    assert.equal(await js('byId("' + id + '").ariaPressed'), 'false')
  }
  assert.equal(await js('last.labels'), 0)
  await pointerClick('#labels3d')
  await select('#floor3d', '0')
  await resize(320, 700, 2)
  assert.ok(await js('byId("toolbar3d").scrollWidth <= byId("toolbar3d").clientWidth'))
  assert.ok(await js('byId("overlay3d").width === Math.round(byId("scene3d").getBoundingClientRect().width * 2)'))
  await resize(1280, 800)
  assert.equal(await js('gl.getError()'), 0)
  await js('window.loss = gl.getExtension("WEBGL_lose_context"); loss.loseContext()')
  await check('byId("status3d").textContent.includes("2D")')
  assert.equal(await js('liveHandles.size'), 0, 'Context loss must release every managed handle')
  await js('window.beforeRestore = draws; loss.restoreContext()')
  await check('draws > beforeRestore && byId("status3d").hidden')
  assert.equal(await js('gl.getError()'), 0)
  assert.deepEqual(await js('glErrors'), [])
  assert.equal(await js('byId("model3d").textContent'), fileName)
  assert.equal(await js('ceilings.at(-1)'), 1.5)
  assert.equal(await js('byId("floor3d").value'), '0')
  assert.ok(await js('stats.labels > 0 && !stats.overlaps && !stats.truncated'))
  const counts = await js('stats')
  const paused = await time()
  await pointerClick('#view-2d')
  await check('byId("view3d").hidden && !byId("board").hidden')
  assert.equal(await time(), paused)
  assert.equal(await js('liveHandles.size'), 0, 'Returning to 2D must release all resources')
  await pointerClick('#view-3d')
  await check('!byId("floor-choice3d").hidden && last.beacons === 3 && last.calibrated')
  assert.equal(await time(), paused)
  await pointerClick('#view-2d')
  await js(`{
    window.last = null
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([${JSON.stringify(mapMetadata())}], 'map-calibration.json'))
    window.dispatchEvent(new DragEvent('drop', {dataTransfer}))
  }`)
  await check('!byId("view3d").hidden && last?.floor && last.beacons === 3 && last.calibrated')
  assert.equal(await js('byId("model3d").textContent'), fileName, 'A drop in 2D must retain the selected model')
  // The calibrated layer is in UE coordinates. A custom transform must
  // leave manual controls, picking and the matrix-aware scene available.
  await key('d')
  await mode('director')
  await js(`{
    const dataTransfer = new DataTransfer()
    const transformFromUeCm = [[.01,0,0,1],[0,0,.01,0],[0,-.01,0,0],[0,0,0,1]]
    const maps = [{ mapCode:'Foundry', displayName:'Foundry', file:'generated.glb', transformFromUeCm }]
    dataTransfer.items.add(new File([JSON.stringify({maps})], 'maps-manifest.json'))
    window.dispatchEvent(new DragEvent('drop', {dataTransfer}))
  }`)
  await check('byId("director3d").hidden && byId("status3d").hidden && byId("model3d").classList.contains("loaded")')
  await mode('orbit')
  assert.ok(await js('byId("floor-choice3d").hidden && byId("preset-choice3d").hidden'))
  await key('g')
  await mode('free')
  assert.equal(await js('gl.getError()'), 0)
  assert.deepEqual(await js('glErrors'), [])
  assert.equal(requests.some(path => path.includes('/metadata/')), false, 'Local files may not start metadata requests')
  await pointerClick('#view-2d')
  await js('window.unsupported = true')
  await pointerClick('#view-3d')
  await check('byId("toast").textContent.includes("WebGL 2") && byId("view3d").hidden')
  const local = base + '/vrfview/?demo=foundry&view=3d&lang=en&assets=off'
  await send('Page.navigate', { url: local + '&maps3d=off&cal=./pack/metadata/map-calibration.json' })
  await check('!window.unsupported && draws > 0 && byId("model3d").title.includes("Map calibration")')
  assert.equal(await js('byId("floor-choice3d").hidden'), true, 'Slicing requires architecture')
  assert.deepEqual(requests.filter(p => p.includes('/metadata/')), ['/vrfview/pack/metadata/map-calibration.json'])
  await send('Page.navigate', { url: local + '&maps3d=./pack/maps-3d&cal=off' })
  await check('draws > 0 && byId("model3d").classList.contains("loaded") && byId("status3d").hidden')
  assert.equal(await js('byId("floor-choice3d").hidden'), true)
  assert.equal(requests.filter(p => p.includes('/metadata/')).length, 1)
  const beforePack = requests.length
  await send('Page.navigate', { url: local + '&maps3d=./pack/maps-3d' })
  await check('!window.unsupported && draws > 0 && !byId("floor-choice3d").hidden && byId("model3d").title.includes("Ability dimensions")')
  assert.deepEqual(requests.slice(beforePack).filter(p => p.includes('/metadata/')).sort(),
    ['/vrfview/pack/metadata/ability-specs.json', '/vrfview/pack/metadata/map-calibration.json'])
  assert.equal(await js('gl.getError()'), 0)
  assert.deepEqual(await js('glErrors'), [])
  assert.deepEqual(errors, [])
  console.log('Offline 3D passed. Lazy start, generated GLB, sidecars, director, presets, zones, floor slice, seeks, context recovery and 2D fallback.')
  console.log({ viewports: viewports.length, stageWidths: 1500 - 320 + 1, languages: 2, ...counts, errors: errors.length })
} finally {
  await client?.close()
  server.close()
  rmSync(work, { force: true, recursive: true, maxRetries: 3 })
}
