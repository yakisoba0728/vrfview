import assert from 'node:assert/strict'
import test from 'node:test'
import { localMapUrl, downloadMap } from '../dist/view3d/local.js'
import { MapLoader } from '../dist/view3d/map-loader.js'
import { manifestLimit } from '../dist/view3d/manifest.js'
import { triangle } from './view3d-fixtures.mjs'

const base = 'https://example.invalid/vrfview/?bundle=local&view=3d#x'
const entry = { mapCode: 'Duality', displayName: 'Bind', file: 'a/small.glb' }
const sidecar = new File([JSON.stringify({ maps: [entry] })], 'maps-manifest.json')
const small = new File([triangle().encode()], 'small.glb')
const other = new File([triangle().encode()], 'other.glb')

test('pack URLs retain subpath hosting, discard the replay query and stay inside the fixed directory', () => {
  assert.equal(localMapUrl(base).href, 'https://example.invalid/vrfview/maps-3d/maps-manifest.json')
  assert.equal(localMapUrl(base, entry.file).href, 'https://example.invalid/vrfview/maps-3d/a/small.glb')
  assert.equal(localMapUrl(base, entry.file, '/packs').href, 'https://example.invalid/packs/a/small.glb')
  for (const directory of ['https://elsewhere.invalid/', '//elsewhere.invalid', 'javascript:void(0)', '/x?param', '/x#tag']) {
    assert.throws(() => localMapUrl(base, undefined, directory))
  }
  for (const invalid of ['//elsewhere/a.glb', '/b.glb', 'a/./b.glb', '../other.glb', '%2e%2e/a.glb']) {
    assert.throws(() => localMapUrl(base, invalid))
  }
  assert.throws(() => localMapUrl('file:///test/index.html'))
})

test('same-origin downloader rejects excessive advertised or streamed data, never follows redirects', async t => {
  globalThis.location = { href: base }
  t.after(() => { delete globalThis.location })
  const signal = new AbortController().signal
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('ok', { headers: { 'content-length': manifestLimit + 1 } }))
  await assert.rejects(downloadMap(signal), /large/)
  const [, options] = request.mock.calls[0].arguments
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.referrerPolicy, 'no-referrer')
  request.mock.mockImplementation(async () => new Response(new Uint8Array(manifestLimit + 1)))
  await assert.rejects(downloadMap(signal), /large/)
})

test('optional discovery ignores missing packs, reports malformed manifests and handles stale selections', async t => {
  globalThis.location = { href: base }
  globalThis.Worker = class {
    postMessage() { this.onmessage({ data: { scene: { triangles: 1 } } }) }
    terminate() {}
  }
  t.after(() => { delete globalThis.location; delete globalThis.Worker })
  const events = []
  const loader = new MapLoader({ name: 'Bind' }, map => events.push(map?.file.name), s => events.push(s?.key))
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }))
  await loader.discover()
  request.mock.mockImplementation(async () => Response.json({ maps: [] }))
  await loader.discover()
  assert.deepEqual(events, [])
  request.mock.mockImplementation(async () => new Response('{'))
  await loader.discover()
  assert.deepEqual(events, ['map3dManifest'])
  const before = request.mock.callCount()
  await loader.discover('https://elsewhere.invalid/models/')
  assert.equal(request.mock.callCount(), before)
  assert.equal(events.at(-1), 'map3dManifest')
  const pending = Promise.withResolvers()
  request.mock.mockImplementation(async url => url.pathname.endsWith('.glb') ? pending.promise : new Response(sidecar))
  const discovery = loader.discover()
  await new Promise(resolve => setImmediate(resolve))
  await loader.open([other])
  pending.resolve(new Response(small))
  await discovery
  assert.equal(loader.current.file, other)
  assert.ok(!events.includes('small.glb'))
  request.mock.mockImplementation(async url => new Response(url.pathname.endsWith('.glb') ? small : sidecar))
  await loader.discover('/different')
  assert.equal(loader.current.file.name, 'small.glb')
  assert.equal(request.mock.calls.at(-1).arguments[0].pathname, '/different/a/small.glb')
})

test('clear, supersession and validation failures keep late replies out of the current map', async t => {
  const workers = [], installed = [], statuses = []
  globalThis.Worker = class {
    constructor() { workers.push(this) }
    postMessage(source) { this.source = source }
    terminate() { this.terminated = true }
    deliver(scene) { this.onmessage({ data: { scene } }) }
  }
  t.after(() => { delete globalThis.Worker })
  const step = () => new Promise(resolve => setImmediate(resolve))
  const loader = new MapLoader({ name: 'Bind' }, map => installed.push(map), s => statuses.push(s?.key))
  await loader.open([sidecar])
  assert.equal(statuses.at(-1), 'map3dChoose')
  assert.equal(workers.length, 0)
  await loader.open([other])
  assert.equal(statuses.at(-1), 'map3dMismatch')
  const start = loader.open([small])
  await step()
  assert.equal(workers[0].source.entry.mapCode, 'Duality')
  const next = loader.open([small, sidecar, other])
  await start
  await step()
  assert.ok(workers[0].terminated)
  workers[0].deliver({})
  assert.equal(installed.length, 0)
  workers[1].deliver({ triangles: 1 })
  await next
  assert.equal(loader.current.file, small)
  assert.ok(workers[1].terminated)
  await loader.open([new File(['{'], 'maps-manifest.json')])
  assert.equal(statuses.at(-1), 'map3dManifest')
  assert.equal(loader.current.file, small)
  const retry = loader.open([other])
  await step()
  loader.clear()
  await retry
  workers[2].deliver({})
  assert.ok(workers[2].terminated)
  assert.equal(loader.current, undefined)
  assert.equal(installed.length, 2)
  assert.equal(installed.at(-1), undefined)
})
