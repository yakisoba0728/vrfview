import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayReader, bundleUrl } from '../dist/reader.js'
import { MiB, rawCandidate } from '../dist/file-format.js'
import { loadFiles } from '../dist/importers.js'
import { t, setLanguage } from '../dist/i18n.js'
import { anonymous } from './direct-fixture.mjs'

function feature(t, key, value) {
  const initial = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => {
    if (initial) Object.defineProperty(globalThis,key,initial)
    else delete globalThis[key]
  })
}

const tick = () => new Promise(resolve => setImmediate(resolve))
const raw = (size = 7, suffix = '.vrf') => ({
  name: 'input' + suffix, size,
  slice(start, end) {
    assert.deepEqual([start,end], [0,size])
    const part = new Blob()
    Object.defineProperty(part, 'size', { value: size })
    return part
  },
})

function setup(ctx, override) {
  let imports = 0, workers = 0, disposed = 0
  const starts = [], updates = [], loads = [], ready = [], errors = []
  feature(ctx,'Worker', class {})
  const loader = async () => {
    imports++
    if (override) return await override()
    return { job(opts) {
      return { start(blob) { starts.push({blob,opts}) }, dispose() { disposed++ } }
    } }
  }
  const reader = new ReplayReader({
    loading: step => loads.push(step), progress() {}, raw: state => updates.push(state),
    ready: (...value) => ready.push(value), fail: error => errors.push(error),
  }, () => { workers++; return { terminate(){},postMessage(){} } }, loader)
  ctx.after(() => reader.cancel())
  return { reader, starts, loads, updates, ready, errors, last: () => updates.at(-1),
    stats: () => ({imports, workers, disposed}) }
}

test('admission rejects compressed and mixed selections before import, and never routes raw input to the JSON parser', async ctx => {
  const f = setup(ctx), other = new File(['{}'],'bundle.json')
  for (const group of [[raw(), raw()],[other,raw()],[raw(),new File([],'image.png')],[raw(4,'.VRF.gZ')]]) {
    f.reader.read(group)
    assert.equal(f.last().text(), t('rawSelection'))
    await assert.rejects(loadFiles(group), reason => reason.notice?.key === 'filesError')
  }
  for (const n of [0,-1,0.5,NaN,Infinity,256 * MiB + 1]) {
    f.reader.read([raw(n)])
    assert.equal(f.last().text(), t('rawSize'))
  }
  assert.ok(!rawCandidate(undefined) && !rawCandidate('bundle.json.gz') && rawCandidate('x.VrF'))
  assert.deepEqual(f.stats(), {imports:0,workers:0,disposed:0})
  f.reader.read([other])
  assert.equal(f.stats().workers, 1)
  assert.equal(f.stats().imports, 0)
  assert.deepEqual(f.loads, ['reading'])
})

test('large file consent includes both endpoints, re-localizes, and never retains file names on worker input', async ctx => {
  const f = setup(ctx)
  for (const size of [1, 48 * MiB - 1, 48 * MiB, 48 * MiB + 1, 64 * MiB, 256 * MiB]) {
    const before = f.stats().imports
    f.reader.read([raw(size, '.VRF')])
    if (size >= 48 * MiB) {
      assert.equal(f.stats().imports, before)
      assert.equal(f.last().stage, 'confirm')
      for (const lang of ['ko','en']) {
        setLanguage(lang)
        assert.equal(f.last().text(), t('rawLarge', Math.ceil(size / MiB)))
      }
      await Promise.all([f.reader.confirm(), f.reader.confirm()])
    }
    await tick()
    assert.equal(f.stats().imports, before+1)
    assert.equal(f.last().stage, 'loading')
    const {blob,opts} = f.starts.at(-1)
    assert.equal(blob.size, size)
    assert.ok(blob instanceof Blob && !(blob instanceof File) && !('name' in blob))
    f.reader.cancel()
    assert.ok(opts.signal.aborted)
    assert.equal(f.last(), undefined)
  }
  assert.deepEqual(f.loads, [])
  assert.equal(f.stats().disposed, 6)
})

test('cancel, supersession, stale dynamic imports and late worker success cannot install or replace the current job', async ctx => {
  const loader = Promise.withResolvers(), f = setup(ctx, () => loader.promise)
  f.reader.read([raw(48 * MiB)])
  f.reader.cancel()
  await f.reader.confirm()
  assert.equal(f.stats().imports, 0)
  f.reader.read([raw()])
  f.reader.read([new File(['{}'],'bundle.json.gz')])
  let started = false
  loader.resolve({job: () => {started = true}})
  await tick()
  assert.equal(started, false)
  assert.equal(f.stats().workers, 1)
  assert.deepEqual(f.ready, [])
  assert.deepEqual(f.errors, [])
})

test('only a current validated response installs the direct marker and subsequent JSON has a fresh route', async ctx => {
  const f = setup(ctx)
  f.reader.read([raw()])
  await tick()
  const first = f.starts[0].opts
  f.reader.read([raw()])
  await tick()
  const next = f.starts[1].opts, value = anonymous()
  assert.ok(next.id > first.id && first.signal.aborted)
  first.fail({stage:'error'})
  first.timeout()
  first.ready(value)
  next.ready(value)
  assert.deepEqual(f.ready, [])
  next.update({stage:'validate'})
  next.ready(value)
  next.ready(value)
  assert.deepEqual(f.ready, [[value,'direct-vrf']])
  assert.equal(f.stats().disposed, 2)
  assert.equal(f.last(), undefined)
})

test('the page owns the 30-second import watchdog even before the job module resolves', async ctx => {
  const jobs = new Map()
  ctx.mock.method(globalThis,'setTimeout',(fn, ms) => { jobs.set(ms,fn); return ms })
  ctx.mock.method(globalThis,'clearTimeout',n => { jobs.delete(n) })
  const lazy = Promise.withResolvers(), f = setup(ctx, () => lazy.promise)
  f.reader.read([raw(48 * MiB)])
  assert.equal(jobs.size, 0)
  void f.reader.confirm()
  assert.equal(jobs.size, 1)
  const stale = jobs.get(30000)
  stale()
  assert.equal(f.last().text(), t('rawTimeout'))
  assert.equal(f.last().cli, true)
  f.reader.read([raw(48 * MiB)])
  stale()
  lazy.reject(new Error('ignored'))
  await tick()
  assert.equal(f.last().stage, 'confirm')
  assert.equal(jobs.size, 0)
})

test('missing APIs, synchronous read failures and rejected optional modules produce fixed errors and allow recovery', async ctx => {
  const f = setup(ctx, () => Promise.reject(new TypeError('not shown')))
  f.reader.read([{...raw(), slice() { throw new Error('private') }}])
  assert.equal(f.last().text(), t('rawRead'))
  f.reader.read([raw()])
  await tick()
  assert.equal(f.last().text(), t('rawModule'))
  assert.equal(f.last().cli, true)
  feature(ctx,'WebAssembly',undefined)
  f.reader.read([raw()])
  assert.equal(f.last().text(), t('rawUnsupported'))
  assert.equal(f.stats().imports, 1)
  f.reader.read([new File(['{}'],'bundle.json')])
  assert.equal(f.stats().workers, 1)
})

test('URL routing rejects raw path suffixes before fetch while an opaque download is always synthetic JSON', async ctx => {
  const f = setup(ctx), base = 'https://example.invalid/viewer/'
  const fn = ctx.mock.method(globalThis,'fetch',async () => new Response('bytes'))
  for (const location of ['input.vrf','input.VRF.gz?x=1','input%2evrF#test','input%2Evrf%2Egz/','%2e%76rf']) {
    assert.throws(() => bundleUrl(location,base))
    await f.reader.open(location,base)
  }
  assert.equal(fn.mock.callCount(),0)
  await f.reader.open('opaque?value=.vrf',base)
  assert.equal(fn.mock.callCount(),1)
  assert.equal(f.stats().imports,0)
  assert.equal(f.stats().workers,1)
})

test('a local raw admission aborts even a response pending from an initial URL load', async ctx => {
  const f = setup(ctx), pending = Promise.withResolvers()
  let signal
  ctx.mock.method(globalThis, 'fetch', async (_,opts) => {signal=opts.signal;return pending.promise})
  const open = f.reader.open('ordinary.json','https://example.invalid/')
  f.reader.read([raw()])
  assert.equal(signal.aborted,true)
  pending.resolve(new Response('{}'))
  await open
  assert.equal(f.stats().workers,0)
  assert.equal(f.last().stage,'loading')
})
