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
