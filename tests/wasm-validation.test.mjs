import assert from 'node:assert/strict'
import test from 'node:test'
import { Replay } from '../dist/playback.js'
import { validate } from '../dist/model.js'
import classes from '../dist/classes.js'
import { labelFor } from '../dist/names.js'
import { details } from '../dist/details.js'
import { t, setLanguage } from '../dist/i18n.js'
import policy from '../dist/wasm-drop/policy.js'
import { parseDirect, validateDirect, validationWorker } from '../dist/wasm-drop/validate.js'
import { anonymous } from './direct-fixture.mjs'

const bytes = text => new TextEncoder().encode(text).buffer
const rejected = (change, code) => {
  const value = anonymous()
  change(value)
  assert.throws(() => validateDirect(value), reason => code === undefined || code === reason)
}

test('every native agent code has matching English and Korean labels in the bridge vocabulary', () => {
  const labels = new Map(classes.agentNames.map(([en,ko,code=en]) => [code.toLowerCase(), [en,ko]]))
  assert.equal(labels.size, policy.agents.length)
  for (const code of policy.agents) {
    assert.deepEqual(['en','ko'].map(lang => labelFor('agents',code,lang)), labels.get(code.toLowerCase()))
  }
})

test('all native diagnostic counters have a named entry in Korean and English replay details', () => {
  const data = anonymous()
  data.provenance.diagnostics = {
    ...Object.fromEntries(policy.keys.diagnostics.map(key => [key, 1])),
    ...data.provenance.diagnostics,
  }
  validateDirect(data)
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    const html = details(data.provenance, 0, false, 'direct-vrf').split('<pre>')[0]
    assert.ok(!html.includes(t('otherIssues')))
    for (const key of policy.keys.diagnostics.filter(key => key.includes('_'))) assert.ok(html.includes(t(key)))
  }
})

test('direct mode accepts every pinned build and catalog map while keeping exact native coverage', () => {
  const data = anonymous()
  for (const build of [null, ...policy.builds]) {
    data.provenance.build = build
    assert.equal(validateDirect(data), data)
  }
  for (const map of policy.maps) {
    data.map = map
    assert.deepEqual(parseDirect(bytes(JSON.stringify(data))), data)
  }
  const { counts, tables, layers } = data.provenance
  assert.equal(tables.movement, 4)
  assert.equal(counts.movement, 3)
  assert.deepEqual([layers.players, layers.movement, layers.kill, layers.ability], ['present', 'partial', 'empty', 'unavailable'])
})

test('unresolved resets interrupt playback between samples and beyond the final observation, cuts retain exact poses', () => {
  const replay = new Replay(validateDirect(anonymous()))
  assert.equal(replay.pose(1, 199).x, 0)
  assert.equal(replay.pose(1, 200), undefined)
  assert.equal(replay.pose(1, 299), undefined)
  assert.equal(replay.pose(1, 300).x, 8)
  assert.equal(replay.pose(1, 499).x, 8)
  assert.equal(replay.pose(1, 500).x, 15)
  assert.equal(replay.pose(1, 850), undefined)
  assert.equal(replay.pose(1, 4000), undefined)
})

test('the direct route alone labels partial coverage and lists corroborated corrections as observations once', () => {
  for (const lang of ['ko', 'en']) {
    setLanguage(lang)
    const { provenance } = anonymous()
    for (const hidden of [false, true]) {
      const html = details(provenance, 0, hidden, 'direct-vrf').split('<pre>')[0]
      for (const key of ['rawSource', 'rawScope', 'rawTools']) assert.ok(html.includes(t(key)))
      assert.ok(!details(provenance, 0, hidden).includes(t('rawScope')))
      if (!hidden) {
        for (const key of ['resetCorrections', 'previousLifeSamples', 'resetGaps']) assert.equal(html.split(t(key)).length, 2)
        assert.ok(html.indexOf(t('resetCorrections')) < html.indexOf(t('diagnostics')))
        assert.ok(html.indexOf(t('resetGaps')) > html.indexOf(t('diagnostics')))
      }
    }
  }
})

test('redacted output refuses extra fields, free text, labels, extraction reports and unknown vocabularies', () => {
  for (const mutate of [
    b => { b.players[0].label = 'Player 2' }, b => { b.players[0].role = 'unknown' },
    b => { b.players[0].agent = 'not-a-catalog-entry' }, b => { b.map.url = '/invalid' },
    b => { b.provenance.source = 'synthetic' }, b => { b.provenance.build += '-extra' },
    b => { b.provenance.projection = 'parquet' }, b => { b.provenance.sampleHz = 10 },
    b => { b.provenance.redacted = false }, b => { b.provenance.vrfkitVersion += '-dev' },
    b => { b.provenance.notes.push('untrusted') }, b => { b.provenance.extractors = {} },
    b => { b.provenance.diagnostics.constructor = 0 }, b => { b.provenance.tables.debug = 0 },
    b => { b.provenance.layers.future = 'empty' }, b => { b.provenance.manifest.future = 'text' },
    b => { b.provenance.counts.unknown = 0 }, b => { b.review = { revision: 1 } },
    b => { b.states.push({ p: 1, t: 1, weapon: 'unknown' }) }, b => { b.tracks[0].extra = [] },
    b => { b.rounds[0].result = 'unknown' }, b => { b.rounds[0].live = 1; b.rounds[0].loadouts = [
      { p: 1, primary: 'unknown', sidearm: null, armorType: null }] },
    b => { b.events.push({ kind: 'plant', t: 1, site: 'D' }) },
    b => { b.events.push({ kind: 'smoke', t: 1 }) },
    b => { b.events.push({ kind: 'ability', t: 1, effectAgent: 'Unknown' }) },
    b => { b.events.push({ kind: 'ability', t: 1, estimate: true }) },
  ]) rejected(mutate, 13)
  const flexible = anonymous()
  flexible.players[0].role = 'Optional'
  assert.equal(validate(flexible), flexible)
})

test('wire shape, resets and native row counters are checked independently of portable validation', () => {
  for (const mutate of [
    b => { b.version++ }, b => { b.rounds[0].live = 5001 },
    b => { b.tracks[0].samples[1] = NaN }, b => { b.tracks[0].samples.pop() },
    b => { b.tracks[0].gaps[0] = 500 }, b => { b.tracks[0].gaps.reverse() },
    b => { b.tracks[0].cuts[0] = 305 }, b => { b.tracks[0].p++ },
    b => { b.provenance.manifest.packets = '0' }, b => { b.provenance.tables.movement = -1 },
    b => { b.provenance.diagnostics.resetGaps++ }, b => { delete b.provenance.tables },
    b => { b.provenance.counts.kill++ }, b => { b.provenance.counts.players++ },
    b => { b.provenance.counts.rounds++ }, b => { b.provenance.counts.movement++ },
    b => { b.provenance.counts.loadouts++ }, b => { b.provenance.counts.identifiedDeaths++ },
    b => { delete b.provenance.layers.players }, b => { b.events.push({ kind: 'kill', t: 10, target: 1 }) },
  ]) rejected(mutate)
})

test('known zeroes, null clears, held ability and native per-state counters agree', () => {
  const v = anonymous()
  v.states = [{t:0,p:1,ult:0},{t:1,p:1,weapon:null,equippedSlot:5},{t:2,p:1,armor:null},{t:3,p:1,reloading:false}]
  Object.assign(v.provenance.counts,{ult:1,equippedSlot:1,reloading:1})
  assert.equal(validateDirect(v),v)
  v.provenance.counts.armor++
  assert.throws(()=>validateDirect(v))
  rejected(b=>{b.states=[{p:1,t:20,hp:0,ult:0}];Object.assign(b.provenance.counts,{hp:1,ult:1})})
  rejected(b=>{b.states=[{p:1,t:20,credits:5.5}];b.provenance.counts.credits=1})
})

test('collection budgets are checked before visiting large, possibly malformed rows', () => {
  for (const mutate of [
    b => { b.players.length = 65 }, b => { b.rounds.length = 257 }, b => { b.tracks.length = 2 },
    b => { b.tracks[0].samples.length = 384001 * 6 }, b => { b.tracks[0].cuts.length = 3 },
    b => { b.tracks[0].gaps.length = 4097 }, b => { b.rounds[0].loadouts = Array(16385) },
    b => { b.states.length = 128001 }, b => { b.events.length = 131073 },
  ]) rejected(mutate, 10)
})

test('validator refuses invalid UTF-8, JSON, BOM, compression, detached buffers and framing changes', () => {
  const json = JSON.stringify(anonymous())
  for (const data of [bytes(''), bytes('{'), bytes('{,}'), bytes('\ufeff' + json), bytes(json + '\n'),
    new Uint8Array([31, 139]).buffer, new Uint8Array([123, 255, 125]).buffer]) assert.throws(() => parseDirect(data))
  const moved = bytes(json)
  const transfer = structuredClone(moved, { transfer: [moved] })
  assert.throws(() => parseDirect(moved))
  assert.deepEqual(parseDirect(transfer), anonymous())
})

test('B holds the detached payload until authorized to parse and guards the exact length and job envelope', async () => {
  for (const scenario of ['valid', 'wrong job', 'length', 'early parse', 'typed', 'untrusted', 'corrupt']) {
    const id = 1, replies = []
    const host = { postMessage: data => replies.push(data) }
    const { port1, port2 } = new MessageChannel()
    validationWorker(host)
    const send = (type, extra) => host.onmessage({ data: { type, id, ...extra } })
    const body = anonymous()
    if (scenario === 'untrusted') body.provenance.redacted = false
    const data = bytes(scenario === 'corrupt' ? '{}' : JSON.stringify(body))
    send('accept', { port: port2, length: data.byteLength + Number(scenario === 'length') })
    if (scenario === 'early parse') send('parse')
    port1.postMessage({ type: 'json', id: id + Number(scenario === 'wrong job'),
      bytes: scenario === 'typed' ? new Uint8Array(data) : data }, [data])
    assert.equal(data.byteLength, 0)
    for (let i = 0; i < 100 && !replies.length; i++) await new Promise(resolve => setTimeout(resolve, 3))
    port1.close()
    if (['valid', 'untrusted', 'corrupt'].includes(scenario)) {
      assert.deepEqual(replies, [{ id, type: 'received' }])
      send('parse')
      assert.deepEqual(replies[1], scenario === 'valid' ? { type: 'ready', id, bundle: body } :
        { type: 'fail', id, code: scenario === 'untrusted' ? 13 : 'invalid' })
    } else assert.deepEqual(replies, [{ id, type: 'fail', code: 'worker' }])
    const count = replies.length
    send('parse')
    assert.equal(replies.length, count)
  }
})
