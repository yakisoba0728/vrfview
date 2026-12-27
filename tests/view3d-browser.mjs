/** Optional offline integration test. Only generated geometry and the built-in demo are served. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { controls, viewerServer } from '../scripts/browser-tools.mjs'
import { chromium } from '../scripts/chrome.mjs'
import { Fixture } from './view3d-fixtures.mjs'

const work = mkdtempSync(join(tmpdir(), 'vrfview-3d-'))
const { server, base } = await viewerServer()
const errors = [], requests = []
let client
try {
  const f = new Fixture()
  f.json.materials = [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.5, 0.8, 0.6, 1] } },
    { alphaMode: 'BLEND', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.5, 0.2, 0.1, 0.5] } },
    { doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.05, 0.2, 0.3, 1] } }]
  f.add([-50, 0, -75, -50, 0, 75, 50, 0, 75, 50, 0, -75], new Uint16Array([0, 1, 2, 2, 3, 0]),
    [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]).material = 0
  f.add([0, 0, -5, 0, 3, 0, 0, 0, 5]).material = 1
  f.add([-30, 0, -30, 0, 0, 30, 30, 0, -30]).material = 2
  const bytes = Buffer.from(f.encode())
  const fileName = 'generated.glb', glb = join(work, fileName), manifest = join(work, 'maps-manifest.json')
  const bad = join(work, 'truncated.glb')
  writeFileSync(glb, bytes)
  writeFileSync(bad, bytes.subarray(0, 19))
  writeFileSync(manifest, JSON.stringify({ maps: [{ mapCode: 'Foundry', displayName: 'Foundry', file: fileName,
    bytes: bytes.length, triangles: 4, sha256: createHash('sha256').update(bytes).digest('hex') }] }))

  const { send, on, evaluate: js } = client = await chromium(join(work, 'profile'), { webgl: true })
  const { check, tick, pointerClick, click, file, resize, seek, key } = controls(client)
  on('Runtime.exceptionThrown', e => errors.push(e.exceptionDetails.exception?.description ?? 'page error'))
  on('Runtime.consoleAPICalled', e => { if (e.type === 'error') errors.push('console error') })
  on('Log.entryAdded', ({ entry }) => { if (entry.level === 'error') errors.push(entry.text) })
  on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url)
    if (url.origin === base) requests.push(url.pathname)
    else if (/^https?:$/.test(url.protocol)) errors.push('external request')
  })
  for (const domain of ['Page', 'DOM', 'Network', 'Runtime', 'Log']) await send(domain + '.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.byId = id => document.getElementById(id)
    window.contexts = window.draws = 0
    window.glErrors = []
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(kind,...args) {
      if (kind !== 'webgl2') return get.call(this,kind,...args)
      contexts++
      if (window.unsupported) return null
      const gl = window.gl = get.call(this,kind,...args)
      if (gl && !gl.observed) {
        gl.observed = true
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
  await send('Page.navigate', { url: base + '/vrfview/?demo=foundry&assets=off&view=2d&lang=en' })
  await check('window.byId && byId("map-name")?.textContent === "Foundry"')
  assert.equal(await js('contexts'), 0)
  assert.equal(requests.some(p => p.includes('/view3d/') || p.includes('/maps-3d/')), false)
  const time = () => js('byId("seek").value')
  const initial = await time()
  const mode = name => check('byId("view3d").dataset.camera === "' + name + '"')
  await pointerClick('#view-3d')
  await check('draws > 0')
  await mode('orbit')
  assert.equal(await time(), initial)
  assert.equal(await js('byId("model3d").textContent'), 'Elevation grid')
  await check('performance.getEntriesByType("resource").some(e => e.name.endsWith("/maps-3d/maps-manifest.json"))')
  await file('#file3d', [manifest, glb])
  await check('byId("model3d").textContent === "generated.glb"')
  await tick()
  assert.ok(await js('gl.getParameter(gl.POLYGON_OFFSET_UNITS) > 0'))
  assert.equal(await js('gl.isEnabled(gl.POLYGON_OFFSET_FILL)'), false, 'Only opaque map draws may apply depth bias')
  await file('#file3d', [bad])
  await check('byId("status3d").textContent.includes("GLB")')
  assert.equal(await js('byId("model3d").textContent'), fileName)
  await pointerClick('#language')
  assert.match(await js('byId("status3d").textContent'), /파일/)
  await pointerClick('#clear3d')
  assert.equal(await js('byId("model3d").textContent'), '고도 격자')
  await file('#file3d', [glb])
  await check('byId("model3d").classList.contains("loaded")')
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
  await seek(0.75)
  const later = Number(await time())
  await seek(0.35)
  assert.ok(Number(await time()) < later)
  for (const id of ['sights3d', 'labels3d']) {
    await pointerClick('#' + id)
    assert.equal(await js('byId("' + id + '").ariaPressed'), 'false')
  }
  await resize(320, 700, 2)
  assert.ok(await js('byId("toolbar3d").scrollWidth <= byId("toolbar3d").clientWidth'))
  assert.ok(await js('byId("overlay3d").width === Math.round(byId("scene3d").getBoundingClientRect().width * 2)'))
  await resize(1280, 800)
  assert.equal(await js('gl.getError()'), 0)
  await js('window.loss = gl.getExtension("WEBGL_lose_context"); loss.loseContext()')
  await check('byId("status3d").textContent.includes("2D")')
  await js('window.beforeRestore = draws; loss.restoreContext()')
  await check('draws > beforeRestore && byId("status3d").hidden')
  assert.equal(await js('gl.getError()'), 0)
  assert.deepEqual(await js('glErrors'), [])
  assert.equal(await js('byId("model3d").textContent'), fileName)
  const paused = await time()
  await pointerClick('#view-2d')
  await check('byId("view3d").hidden && !byId("board").hidden')
  assert.equal(await time(), paused)
  await js('window.unsupported = true')
  await pointerClick('#view-3d')
  await check('byId("toast").textContent.includes("WebGL 2") && byId("view3d").hidden')
  assert.deepEqual(errors, [])
  console.log('Offline 3D passed. Lazy start, generated GLB, KO/EN, cameras, seeks, context recovery and 2D fallback.')
} finally {
  await client?.close()
  server.close()
  rmSync(work, { force: true, recursive: true, maxRetries: 3 })
}
