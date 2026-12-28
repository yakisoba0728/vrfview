import assert from 'node:assert/strict'
import test from 'node:test'
import { parseBundle } from '../dist/importers.js'
import { validate } from '../dist/model.js'
import { Replay } from '../dist/playback.js'
import { families, readReview } from '../dist/review/index.js'
import { synthetic } from './fixtures/review.mjs'
import { Observations, Trace, balances } from '../dist/review/observations.js'
import { EvidenceLayer } from '../dist/review/overlay.js'
import { describe } from '../dist/review/view.js'
import { t } from '../dist/i18n.js'

const file = doc => new Blob([JSON.stringify(doc)])

test('every documented family round-trips as a fresh projection, leaving the v1 core and playback unchanged', async () => {
  const input=synthetic(), output=await parseBundle(file(input))
  assert.deepEqual(output,input)
  const { review, warnings }=readReview(validate(input))
  assert.deepEqual(warnings,[])
  for (const key of families) {
    assert.ok(review[key],key)
    assert.notEqual(review[key],input.review[key])
    assert.deepEqual(review[key],input.review[key])
  }
  const {review: extra,...core}=input
  assert.ok(extra)
  assert.deepEqual(await parseBundle(file(core)),core)
  const a=new Replay(core), b=new Replay(output)
  for (const t of [0,99,100,101,200,350,4900,5000,200,0]) assert.deepEqual(b.frame(t),a.frame(t))
})

test('unknown revisions and fields are discarded, supplied reader warnings cannot forge findings, bad core fails',async()=>{
  const doc=synthetic()
  doc.review.future={ arbitrary:'opaque' }
  doc.reviewWarnings=[{reason:'forged'}]
  const output=await parseBundle(file(doc))
  assert.ok(!('future' in output.review) && !('reviewWarnings' in output))
  doc.review.revision=2
  const ignored=await parseBundle(file(doc))
  assert.ok(!('review' in ignored))
  assert.deepEqual(ignored.reviewWarnings,[{reason:'revision'}])
  doc.events[0].kind='unknown'
  await assert.rejects(parseBundle(file(doc)),/Invalid vrfview/)
})

for (const [family,mutations] of Object.entries({
  wallPaths:[w=>w[0].pieces[0][1][0]=99,w=>w[0].baseEvents.push(0),w=>w[0].baseEvents=[2],
    w=>w[0].active[0].end=501,w=>w[0].pieces=[[]],w=>w[0].pieces[0][0][2]=NaN,w=>w[0].p=90],
  gunRequests:[g=>g[2].cancel=0,g=>g[2].gun='unrecognized',g=>g[2].p=2,g=>g[2].by=4,
    g=>g[2].make=1,g=>g[1].t=9,g=>g.push({...g[2]})],
  weaponDrops:[d=>d[0].p=200,d=>d[1].gun='Spike',d=>d[0].actor=100],
  weaponPickups:[p=>p[1].drop=0,p=>p[0].gun='Classic',p=>p[0].t=0],
  transfers:[s=>s[0].from=1,s=>s[0].pickup=1,s=>s[0].request=0,s=>s[0].to=3],
  ultSteps:[s=>s[1].held=10,s=>s[1].held=2,s=>s[1].acquired=1,s=>s[2].acquired=4,
    s=>s[2].t=100,s=>s[3].held=0,s=>s[0].acquired=0],
  ultUses:[u=>u[1].repeatOf=1,u=>u[1].p=2,u=>u[0].payload='opaque',u=>u[1].t++],
  orbPickups:[p=>p[0].at=[1,2],p=>p[0].p=0,p=>p[0].amount=1],
  skillLineage:[s=>s[0].event=1,s=>s[0].hops=3,s=>delete s[0].instigator,s=>s[0].t=299,s=>s[0].t=2700],
  activeEffects:[a=>a[0].end=2500,a=>a[0].event=10,a=>a[0].end=300,a=>a[0].t=299,a=>a[1].t=2700,
    a=>a[0].signal='screen',a=>a[0].signal='burrowed',a=>a[0].signal='draining',a=>Object.assign(a[1],{signal:'cloud',end:2800})],
  transitions:[t=>t[0].r=0,t=>t[1].t=101,t=>t[2].t=4899,t=>t.push({...t[3]})],
  votes:[v=>v[0].states[1].code=1,v=>v[0].states[0].t=1,v=>v[0].no=11,v=>v[0].thresholdMet=false,
    v=>v[1].thresholdMet=false,v=>v[0].stage=1],
  timeouts:[t=>t[0].vote=1,t=>t[0].end=20,t=>t[0].t=0],
  timerPauses:[p=>p[0].paused=1,p=>p[0].t=99],
  matchEnd:[m=>m.winner='Blue',m=>m.played.Red=0,m=>m.awards.push({t:5000,index:1,team:'Red'}),m=>m.vote=0],
  spikeClocks:[s=>s[0].t=199,s=>s[0].event=0,s=>s[0].unreadable=8,s=>s[0].increases=6,
    s=>delete s[0].terminalAt,s=>s[0].terminal='defused',s=>s[0].terminalAt=4999],
})) test('atomic quarantine · '+family,()=>{
  for(const mutation of mutations){
    const data=synthetic()
    mutation(data.review[family])
    const {review,warnings}=readReview(validate(data))
    assert.ok(!(family in review),String(mutation))
    assert.ok(warnings.some(w=>w.family===family && w.reason==='invalid'))
    assert.deepEqual(review[family==='orbPickups'?'ultUses':'orbPickups'],data.review[family==='orbPickups'?'ultUses':'orbPickups'])
  }
})

test('two overtime switch writes straddling the live interval appear independently',()=>{
  const d=synthetic()
  d.rounds.push({number:2,start:5000,live:5100,post:9900,end:10000})
  d.review={revision:1,transitions:[
    {r:2,phase:'switch',t:5000},{r:2,phase:'live',t:5100},
    {r:2,phase:'post',t:9900},{r:2,phase:'switch',t:9901}]}
  const {review,warnings}=readReview(validate(d))
  assert.deepEqual(warnings,[])
  assert.deepEqual(review.transitions,d.review.transitions)
  const group=new Observations(d,review).groups.get('transitions')
  for(const [t,count] of [[4999,0],[5000,1],[9900,3],[9901,4],[5099,1]]) assert.equal(group.visible(t).count,count)
  assert.equal(d.rounds[1].attack,undefined)
})

test('duplicate, ambiguous or extra switch writes quarantine only transitions',()=>{
  for(const [r,live,post,signals] of [
    [1,100,4900,[0,4900]],[2,5100,9900,[5000,5000]],[2,5100,9900,[5001,5010]],
    [2,5100,9900,[5000,9899]],[2,5100,9900,[5101,9900]],[2,5100,9900,[9900,9901]],
    [2,5100,9900,[5000,9900,9901]],[2,undefined,9900,[5000,9900]],
    [2,5100,undefined,[5000,9900]],[2,6000,6000,[5000,9900]]]){
    const d=synthetic()
    if(r===2) d.rounds.push({number:2,start:5000,live,post,end:10000})
    d.review={revision:1,transitions:signals.map(t=>({r,t,phase:'switch'})),orbPickups:d.review.orbPickups}
    const {review,warnings}=readReview(validate(d))
    assert.deepEqual(warnings,[{family:'transitions',reason:'invalid'}])
    assert.equal(review.transitions,undefined)
    assert.deepEqual(review.orbPickups,d.review.orbPickups)
  }
})

test('quarantining a referenced family never shifts indices or fabricates links',()=>{
  const doc=synthetic()
  doc.review.gunRequests[0].p=0
  doc.review.votes[0].yes=-1
  doc.review.weaponDrops[0].gun="unknown"
  const {review,warnings}=readReview(validate(doc))
  assert.equal(review.transfers.length,1)
  assert.ok(!('request' in review.transfers[0]))
  assert.equal(review.timeouts.length,1)
  assert.ok(!('vote' in review.timeouts[0]))
  assert.ok(!('pickup' in review.transfers[0]))
  assert.ok(review.weaponPickups.every(p=>!('drop' in p)))
  assert.deepEqual(warnings.filter(w=>w.reason==='link').map(w=>w.family),['weaponPickups','transfers','timeouts'])
})

test('piece, spatial and row budgets refuse whole families and refund prior reservations',()=>{
  for(const geometry of [ [Array(8193).fill([100,0,0,0])],Array(33).fill(Array(8192).fill([100,0,0,0])) ]){
    const d=synthetic()
    d.review.wallPaths[0].pieces=geometry
    d.review.timerPauses=Array(65537).fill({t:0,paused:false})
    const {review,warnings}=readReview(validate(d))
    assert.ok(!review.wallPaths && !review.timerPauses)
    assert.equal(warnings.filter(w=>w.reason==='limit').length,2)
    assert.deepEqual(review.spikeClocks,d.review.spikeClocks)
  }
})

test('a path cannot cross a gap and a score award is an unplayed result',()=>{
  const d=synthetic()
  d.rounds.push({number:2,start:6000,end:6100,scoreAward:true,winner:'Blue'})
  d.review.wallPaths[0].pieces[1][0][0]=6000
  d.review.matchEnd={t:6100,basis:'surrenderAwards',winner:'Blue',played:{Red:1,Blue:0},
    awards:[{t:6100,index:1,team:'Blue'},{t:6100,index:2,team:'Blue'}]}
  let result=readReview(validate(d))
  assert.deepEqual(result.review.matchEnd,d.review.matchEnd)
  assert.ok(!result.review.wallPaths)
  d.review.matchEnd.awards.forEach(a=>a.index+=10)
  assert.ok(!readReview(validate(d)).review.matchEnd)
  d.review.matchEnd.awards[0].index=1
  d.review.matchEnd.awards[1].index=1
  result=readReview(validate(d))
  assert.ok(!result.review.matchEnd)
})

test('an extra plant in a round invalidates the clock link without fabricating a second terminal',()=>{
  const d=synthetic()
  d.events.splice(3,0,{kind:'plant',t:400})
  const result=readReview(validate(d))
  assert.ok(!result.review.spikeClocks)
  assert.deepEqual(result.warnings,[{family:'spikeClocks',reason:'invalid'}])
  assert.deepEqual(result.review.matchEnd,d.review.matchEnd)
})

test('trace prefixes respect repeated points, split predecessors, half-open activation and reverse seeks',()=>{
  const trace=new Trace({route:'screen',pieces:[[[1100,1,2,0],[1150,3,4,0],[1150,3,4,0]],[[1200,6,7,0],[1200,7,7,2]]],
    active:[{t:1200,end:1500},{t:1600,end:1700},{t:1750}]})
  assert.deepEqual([1099,1100,1149,1150,1200,1100].map(t=>trace.count(t)),[0,1,1,3,5,1])
  assert.deepEqual([1199,1200,1499,1500,1600,1700,1750,1999].map(t=>trace.active(t)),
    [false,true,true,false,true,false,false,false])
  for(const [n,cap,expected] of [[1,1,[false]],[3,9,[false,true,false]],[5,9,[false,true,false,false,true]],[5,1,[false]]]){
    const joins=[]
    assert.equal(trace.visit(n,cap,(_,line)=>joins.push(line)),expected.length)
    assert.deepEqual(joins,expected)
  }
  assert.deepEqual(trace.vertex(3),[1200,6,7,0])
})

test('first write accounting never assumes a starting zero, a use or a point cost',()=>{
  const rows=balances(synthetic().review.ultSteps)
  assert.deepEqual(rows.map(r=>r?.gain),[undefined,undefined,1,undefined,undefined])
  assert.deepEqual(rows.map(r=>r?.removed),[undefined,undefined,2,undefined,undefined])
  assert.equal(rows[0].held,0)
  assert.equal(rows[4].held,undefined)
})

test('screen, smoke loop and burrowed state observations require corresponding core kinds and bounded times',()=>{
  const doc = synthetic()
  doc.events.push({ t:4901, kind:'trap', end:4999 })
  doc.review.activeEffects = [
    { t:110, event:0, signal:'screen' },
    { t:300, event:2, signal:'cloud', end:2700 },
    { t:4902, event:4, signal:'burrowed', end:4999 },
  ]
  assert.deepEqual(readReview(validate(doc)).warnings,[])
  const observed = new Observations(doc,doc.review).groups.get('activeEffects').items
  const board = { replay:{data:doc} }
  for (const [i,key] of ['effectScreen','effectCloud','effectBurrowed'].entries()) {
    assert.ok(describe(board,observed[i],observed[i].t).includes(t(key)))
    assert.ok(describe(board,observed[i],observed[i].t).includes(t('endUnknown')))
  }
  doc.review.activeEffects[2].end = 5000
  const bad=readReview(validate(doc))
  assert.deepEqual(bad.warnings,[{family:'activeEffects',reason:'invalid'}])
  assert.equal(bad.review.activeEffects,undefined)
  assert.ok(bad.review.wallPaths)
})

test('outcome clocks, linked votes, transfers and unknown counts obey the reveal boundary',()=>{
  const d=synthetic()
  d.review.votes.push({t:400,kind:'surrender',states:[{t:400,code:1},{t:500,code:3}],yes:5,no:0,needed:5,thresholdMet:true})
  d.review.matchEnd={t:4850,basis:'surrenderAwards',played:{Red:1,Blue:0},winner:'Blue',vote:2,
    awards:[{t:4850,index:1,team:'Blue'},{t:4850,index:2,team:'Blue'}]}
  const {review,warnings}=readReview(validate(d))
  assert.deepEqual(warnings,[])
  const index=new Observations(d,review)
  const seen=(group,time)=>{const {items,count}=index.groups.get(group).visible(time);return items.slice(0,count)}
  assert.equal(seen('spikeClocks',4899).length,0)
  assert.equal(seen('spikeClocks',4900).length,1)
  assert.equal(seen('matchEnd',4899).length,0)
  assert.equal(seen('matchEnd',4900).length,1)
  assert.equal(seen('votes',4899).at(-1).summary,false)
  assert.equal(seen('votes',4900).at(-1).summary,true)
  const board={replay:{data:d},info:{name:String},art:{weapon:String}}
  const order=seen('gunRequests',10).at(-1)
  assert.ok(describe(board,order,10).includes(t('receiptUnknown')))
  assert.ok(describe(board,order,12).includes(t('receiptVerified')))
  assert.ok(describe(board,seen('weaponPickups',55).at(-1),55).includes(t('selfPickup')))
  assert.ok(describe(board,seen('votes',20).at(-1),20).includes('0'))
  assert.ok(describe(board,seen('activeEffects',300)[0],300).includes(t('endUnknown')))
  assert.ok(!describe(board,seen('activeEffects',300)[0],2300).includes(t('endUnknown')))
})

test('a later receiving slot reveals the correct pickup and transfer, including after a rewind', () => {
  const data = synthetic()
  const [handoff, recovery] = data.review.weaponPickups
  data.review.weaponPickups = [recovery, { ...handoff, t: 80 }]
  data.review.transfers[0] = { ...data.review.transfers[0], t: 80, pickup: 1 }
  const { review, warnings } = readReview(validate(data))
  assert.deepEqual(warnings, [])
  const index = new Observations(data, review)
  const board = { replay: { data }, info: { name: String }, art: { weapon: String } }
  for (const tick of [79, 80, 50, 80]) {
    const pickups = index.groups.get('weaponPickups').visible(tick)
    const transfers = index.groups.get('transfers').visible(tick)
    assert.equal(pickups.count, tick === 80 ? 2 : 1)
    assert.equal(transfers.count, tick === 80 ? 1 : 0)
    assert.ok(describe(board, pickups.items[0], tick).includes(t('selfPickup')))
    const order = index.groups.get('gunRequests').visible(tick).items[2]
    assert.ok(describe(board, order, tick).includes(t(tick === 80 ? 'receiptVerified' : 'receiptUnknown')))
  }
})

test('wall paint suppresses only a displayed duplicate and bounds strokes and timeline marks',()=>{
  const d=synthetic(), lines=[], dots=[], ticks=[]
  d.review.timerPauses=Array.from({length:4000},(_,t)=>({t,paused:!!(t%2)}))
  const layer=new EvidenceLayer(new Observations(d,d.review))
  const board={ctx:{save(){},restore(){},beginPath(){},moveTo(){},lineTo(...x){lines.push(x)},stroke(){},
    arc(...x){dots.push(x)},fill(){},measureText:()=>({width:25}),fillRect(...x){ticks.push(x)}},
    hotspots:[],layers:{wall:true},labels:{reserve:()=>false}}
  const paint=t=>{
    lines.length=dots.length=0
    layer.draw(board,{t,index:0},[1,0,0,1,0,0])
    return [lines.length,dots.length,layer.replaces(d.events[0])]
  }
  layer.points=false
  assert.deepEqual(paint(99),[0,0,false])
  assert.deepEqual(paint(100),[0,1,true])
  assert.deepEqual(paint(110),[1,2,true])
  assert.deepEqual(paint(220),[1,3,true])
  assert.deepEqual(paint(100),[0,1,true])
  layer.paused=false
  assert.deepEqual(paint(300),[1,3,true])
  assert.deepEqual(paint(500),[0,0,false])
  layer.paused=true
  layer.paths=false
  assert.deepEqual(paint(300),[0,0,false])
  layer.timeline(board.ctx,{index:0,t:23},32,x=>x,true)
  assert.ok(ticks.length && ticks.every(([x])=>x<=23))
  ticks.length=0
  layer.timeline(board.ctx,{index:0,t:3999},32,x=>x,false)
  assert.equal(ticks.length,64)
})
