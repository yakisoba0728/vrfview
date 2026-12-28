import assert from 'node:assert/strict'
import test from 'node:test'
import { parseComparison, importComparison, portableDelta, Imported } from '../dist/coaching/portable.js'
import { CoachingEngine, difference, pinComparison } from '../dist/coaching/index.js'
import { withReview } from '../dist/review/index.js'
import { validate } from '../dist/model.js'

const bytes = s => new TextEncoder().encode(s)
const doc = () => ({ schema:'vrfkit.compare',version:1,definitions:1,profile:'match_report_v1',build:'13.11',
  scope:{role:'attack',perspective:'role_population'},metrics:{win:{observed:3,eligible:6,unknown:0}} })
const parse = input => parseComparison(bytes(JSON.stringify(input)))
function scene() {
  const rounds=Array.from({length:5},(_,i)=>({number:i+1,sourceNumber:i,start:i*1000,end:(i+1)*1000,
    live:i*1000+10,post:i*1000+990,attack:'Red',winner:i===4?'Blue':'Red',result:'elimination',
    hasPlayedResult:true, scoreAward:false}))
  return withReview(validate({format:'vrfview',version:1,map:{name:'Grid'},rounds,
    players:[{id:1,team:'Red',agent:null,label:'Player 1'},{id:2,team:'Blue',agent:null,label:'Player 2'}],
    tracks:[{p:1,samples:[0,1,2,0,5,0]}],events:[],states:[],
    provenance:{source:'vrfkit',projection:'enriched',build:'++Ares-Core+release-13.11',redacted:true,
      vrfkitVersion:null,manifest:{},notes:[],diagnostics:{},counts:{transitions:10},layers:{transitions:'present'},
      extractors:{rounds:{status:'ok'},match_observations:{status:'ok'}}},
    review:{revision:1,transitions:rounds.flatMap(r=>[
      {t:r.start,r:r.number,phase:'buy'},{t:r.post,r:r.number,phase:'result'}])}}))
}

test('portable comparison accepts one anonymous v1 role and projects just its registered counts',async()=>{
  const input=doc(), clean=parse(input)
  assert.deepEqual(clean,{role:'attack',selectedTeam:false,build:'13.11',profile:'match_report_v1',metrics:input.metrics})
  for(const role of ['attack','defense']) {
    const value=doc()
    value.build='china-13.11'
    value.scope={role,perspective:'selected_team'}
    const keys=role==='attack'?['win','plant','post_plant']:['win','retake','half']
    value.metrics=Object.fromEntries(keys.map(k=>[k,{observed:0,eligible:0,unknown:1}]))
    assert.deepEqual(parse(value).metrics,value.metrics)
  }
  const raw=JSON.stringify(input).padEnd(16384)
  assert.ok(await importComparison(new Blob([raw])) instanceof Imported)
  await assert.rejects(importComparison(new Blob([raw,' '])))
  await assert.rejects(importComparison(new Blob([new Uint8Array([31,139])])))
  await assert.rejects(importComparison(new Blob([new Uint8Array([255])])))
  await assert.rejects(importComparison(new Blob(['\ufeff',raw.trim()])))
})

test('foreign schemas, fields, malformed counts and duplicate keys fail before use',()=>{
  for(const mutate of [
    d=>d.schema='vrfkit.aggregate',d=>d.version=2,d=>delete d.definitions,d=>d.definitions=true,
    d=>d.profile='other',d=>d.build='13.03',d=>d.build='china-13.10',d=>d.team='Red',
    d=>d.scope.side='all',d=>d.scope.role='both',d=>d.scope.perspective='unit',d=>d.metrics={},
    d=>d.metrics.retake=d.metrics.win,d=>d.metrics.win.unit='round',d=>d.metrics.win.eligible=2,
    d=>d.metrics.win.observed=-1,d=>d.metrics.win.unknown=2**53,d=>d.metrics.win.unknown=Number.MAX_SAFE_INTEGER,
    d=>d.metrics.win.eligible=3.5,d=>d.metrics.win.observed=true,d=>d.metrics.win.observed=null,
  ]) { const input=doc();mutate(input);assert.throws(()=>parse(input)) }
  const text=JSON.stringify(doc())
  for (const substitute of ['"observed":3,"observed":3','"observed":3e0','"observed":3.0000000000000001',
    '"observed":-0','"obse\\u0072ved":3']) {
    assert.throws(()=>parseComparison(bytes(text.replace('"observed":3',substitute))))
  }
})

test('B minus A uses confirmed role wins only, with no disclosure while hidden',()=>{
  const a=parse(doc()), bundle=scene()
  const engine=new CoachingEngine(bundle)
  const b=engine.compute({side:'attack'})
  assert.deepEqual(b.wins,{observed:4,eligible:5,unknown:0})
  assert.equal(Math.round(portableDelta(a,bundle,b,false)),30)
  assert.equal(portableDelta(a,bundle,b,true),undefined)
  assert.equal(new Imported(a).describe(bundle,b,true),'')
  for(const key of ['eligible','observed']) {
    const corrupt=structuredClone(b.wins)
    corrupt[key]--
    assert.equal(portableDelta(a,bundle,{...b,wins:corrupt},false),undefined)
  }
  for (const replace of [
    {profile:'gameplay_v1'},{role:'defense'},{build:'china-13.11'},{selectedTeam:true},
    {metrics:{}},{metrics:{win:{observed:0,eligible:0,unknown:0}}},{metrics:{win:{...a.metrics.win,unknown:1}}},
  ]) assert.equal(portableDelta({...a,...replace},bundle,b,false),undefined)
  for(const changes of [{individual:true},{partial:1},{unknown:1},{team:'Red'},{side:undefined}]) {
    assert.equal(portableDelta(a,bundle,{...b,scope:{...b.scope,...changes}},false),undefined)
  }
  for(const change of [
    d=>d.review.transitions.pop(),d=>d.rounds[2].hasPlayedResult=false,d=>d.rounds[4].sourceNumber=2,
    d=>d.rounds[0].result='unknown',d=>d.provenance.layers.transitions='partial',
    d=>d.reviewWarnings=[{reason:'coverage',family:'transitions'}],d=>d.provenance.projection='native',
    d=>d.provenance.extractors.rounds.status='rejected',
  ]) {
    const other=structuredClone(bundle)
    change(other)
    assert.equal(portableDelta(a,other,b,false),undefined)
  }
})

test('side switches with no recorded squad cannot silently narrow a role population',()=>{
  const bundle=scene()
  bundle.players.pop()
  bundle.rounds[4].attack='Blue'
  const engine=new CoachingEngine(bundle), a=parse(doc())
  const prior=engine.compute({side:'attack'}, {hideWinners:true,playhead:3990})
  assert.equal(prior.scope.unknown,0)
  const asTeam=engine.compute({side:'attack',team:'Red'})
  assert.equal(asTeam.scope.unknown,0)
  assert.equal(portableDelta({...a,selectedTeam:true},bundle,asTeam,false),50)
  const individual=engine.compute({side:'attack',playerIds:[1]})
  assert.equal(individual.scope.unknown,0)
  const all=engine.compute({side:'attack'})
  assert.deepEqual(all.rounds,[1,2,3,4])
  assert.equal(all.scope.unknown,1)
  assert.equal(all.exportObject.scope.unknown,1)
  assert.equal(portableDelta(a,bundle,all,false),undefined)
  assert.equal(difference(pinComparison(prior),pinComparison(all),'wins'),undefined)
})
