import assert from 'node:assert/strict'
import test from 'node:test'
import { job } from '../dist/wasm-drop/job.js'
import { anonymous } from './direct-fixture.mjs'

const id = 83, blob = new Blob(['0123456789'])
const required = [[1,0,10],[1,10,10],[2,0,10],[2,10,10],[3,0,0]]
function fixture(fault) {
  const controller = new AbortController(), workers = [], events = [], timers = new Map(), ports = []
  let done = 0, fail = 0, timeout = 0, serial = 0
  const spawn = name => {
    if (fault === 'new' + name) throw new Error('constructor')
    const worker = {
      terminated: 0,
      posts: [],
      terminate() { this.terminated++; events.push('stop ' + name) },
      postMessage(data, moved) {
        if (fault === data.type) throw new Error('post')
        events.push(data.type)
        this.posts.push({data,moved})
      },
      send(type, fields = {}) { this.onmessage({ data: { id, type, ...fields } }) },
    }
    workers.push(worker)
    return worker
  }
  const io = {
    decode: () => spawn('A'), validate: () => spawn('B'),
    channel() {
      if (fault === 'channel') throw new Error()
      const pair = Array.from({ length: 2 }, () => ({ closed: 0, close() { this.closed++ } }))
      ports.push(...pair)
      return { port1: pair[0], port2: pair[1] }
    },
    after(fn, ms) { timers.set(++serial, {fn,ms}); return serial },
    clear(n) { timers.delete(n) },
  }
  const active = job({ id, signal: controller.signal, update: x => events.push(x.stage),
    ready: () => { done++ }, fail: () => { fail++ }, timeout: () => { timeout++ },
  }, io)
  function start() { active.start(blob) }
  function decode() { start(); workers[0].send('loaded') }
  function prepared() {
    for (const [phase, done, total] of required) workers[0].send('progress', { phase, done, total })
  }
  function handoff() { decode(); prepared(); workers[0].send('prepared', { length: 123 }) }
  function validate() { handoff(); workers[1].send('received') }
  function check(success = 0, errors = 0, timeouts = 0) {
    assert.deepEqual([done,fail,timeout], [success,errors,timeouts])
    assert.equal(timers.size, 0)
    for (const w of workers) {
      assert.equal(w.terminated, 1)
      for (const k of ['onmessage', 'onmessageerror', 'onerror']) assert.equal(w[k], null)
    }
  }
  return { active, start, decode, handoff, validate, prepared, controller, check, workers, events, timers, ports }
}

test('each worker has a single lifetime, only the channel receives transferable bytes and A retires before B parses', () => {
  const f = fixture()
  f.handoff()
  const [a,b] = f.workers, [port1,port2] = f.ports
  assert.deepEqual(a.posts, [{data:{id,type:'start',blob},moved:undefined},
    {data:{id,type:'send',port:port1},moved:[port1]}])
  assert.deepEqual(b.posts, [{data:{id,type:'accept',port:port2,length:123},moved:[port2]}])
  assert.equal(a.terminated, 0)
  const stale = a.onmessage, staleError = a.onerror
  b.send('received')
  assert.equal(a.terminated, 1)
  assert.deepEqual(f.events.slice(-3), ['stop A','validate','parse'])
  stale({ data:{id,type:'fail',code:'trap'} })
  let prevented = false
  staleError({preventDefault() { prevented = true }})
  assert.ok(prevented)
  const queued = b.onmessage
  b.send('ready',{bundle:anonymous()})
  queued({data:{id,type:'ready',bundle:anonymous()}})
  f.controller.abort()
  f.active.dispose()
  f.check(1)
})

test('abort before and during each phase clears timers, both workers and every queued callback silently', () => {
  for (const state of [null, 'start', 'decode','handoff','validate']) {
    const f = fixture()
    if (state) f[state]()
    const queued = f.workers.flatMap(w => [w.onmessage,w.onerror,w.onmessageerror]).filter(Boolean)
    const alarms = [...f.timers.values()]
    f.controller.abort()
    for (const fn of queued) fn({data:{id,type:'ready',bundle:anonymous()},preventDefault(){}})
    for (const {fn} of alarms) fn()
    f.active.start(blob)
    f.active.dispose()
    f.check()
  }
})

test('stage timers have fixed deadlines independent of progress and cannot fire after replacement', () => {
  for (const [stage,ms] of [['decode',180000],['handoff',10000],['validate',60000]]) {
    const f = fixture()
    f[stage]()
    assert.equal(f.timers.size, 1)
    const [[key, timer]] = f.timers
    assert.equal(timer.ms, ms)
    if (stage === 'decode') {
      f.prepared()
      assert.equal(f.timers.get(key), timer)
    }
    timer.fn()
    timer.fn()
    f.check(0,0,1)
  }
  const f = fixture()
  f.handoff()
  const before = [...f.timers.values()][0]
  f.workers[1].send('received')
  before.fn()
  f.workers[1].send('ready',{bundle:anonymous()})
  f.check(1)
})

test('constructor, channel and post failures settle once and close every accessible port', () => {
  for (const fault of ['newA','start','newB','channel','send','accept','parse']) {
    const f = fixture(fault)
    if (['newA','start'].includes(fault)) f.start()
    else if (fault === 'parse') f.validate()
    else f.handoff()
    f.check(0,1)
    if (['accept','send'].includes(fault)) assert.deepEqual(f.ports.map(p => p.closed), [1,1])
  }
  for (const event of ['onmessageerror','onerror']) for (const index of [0,1]) {
    const f = fixture()
    f.handoff()
    const queued = f.workers[index][event]
    queued({preventDefault(){}})
    queued({preventDefault(){}})
    f.check(0,1)
  }
})

test('malformed, stale, over-budget or out-of-stage envelopes never publish a result', () => {
  for (const [at, messages] of [
    ['start', [{type:'loaded',id:5}, {type:'loaded',bytes:[]}, {type:'fail',code:'secret'},
      {type:'fail',code:0}, {type:'fail',code:16}, {type:'fail',code:1.1}, {type:'ready',bundle:anonymous()}]],
    ['decode', [{type:'loaded'}, {type:'progress',phase:1,done:0,total:9},
      {type:'progress',phase:1,done:0.1,total:10}, {type:'progress',phase:1,done:11,total:10},
      {type:'progress',phase:1,done:0,total:10,id:NaN}, {type:'progress',phase:2,done:0,total:10},
      {type:'prepared',length:1}]],
    ['handoff', [{type:'ready',bundle:anonymous()},{type:'received',early:true}]],
    ['validate', [{type:'received'}, {type:'ready',bundle:{}}, {type:'ready',bundle:anonymous(),text:'forbidden'}]],
  ]) for (const message of messages) {
    const f = fixture()
    f[at]()
    f.workers.at(-1).onmessage({data:{id,...message}})
    f.check(0,1)
  }
  for (const length of [0,33554433,-1,1.1,undefined]) {
    const f = fixture()
    f.decode()
    f.prepared()
    f.workers[0].send('prepared',{length})
    f.check(0,1)
  }
})
