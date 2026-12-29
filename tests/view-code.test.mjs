import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeView, parseView, rangeText } from '../dist/coaching/view-code.js'
import { paintFrame } from '../dist/coaching/frame-export.js'
import { Sketch, palette } from '../dist/drawing.js'
import { Camera, boundsOf } from '../dist/geometry.js'
import { Replay } from '../dist/playback.js'
import { validate } from '../dist/model.js'
import { Trace } from '../dist/review/observations.js'
import { synthetic } from './fixtures/review.mjs'
import { workload } from '../scripts/coaching-workload.mjs'

const rounds = Array.from({length:200}, (_,i)=>({number:i+1,start:i*10000,end:i*10000+10000}))
const view = '#review=1&r=3&ms=8400&rs=2-4.7&side=attack&hm=first'
const ink = '&ink=a0.4.9.16.9'
const stroke = {tool:'arrow',color:palette[0],points:[[100,225],[400,225]]}

test('view codes use display numbers, start-relative offsets and discrete quantized drawing tools',()=>{
  const v=parseView(view+ink,rounds)
  assert.equal(v.t,28400)
  assert.equal(v.round,3)
  assert.deepEqual(v.rounds,[2,3,4,7])
  assert.deepEqual(v.strokes,[stroke])
  assert.equal(encodeView(rounds,28400.7,{rounds:[7,3,4,3,2],side:'attack'},'first',[stroke]),view+ink)
  assert.equal(rangeText([1,3,5,6,7,10]),'1.3.5-7.10')
  const picked=encodeView(rounds,0,{team:'Blue',side:'defense',playerIds:[234]},'off')
  assert.equal(picked,'#review=1&r=1&ms=0&rs=all&side=defend&team=Blue&who=pick&hm=off')
  assert.equal(parseView(picked,rounds).pick,true)
  const final=rounds.at(-1).end
  assert.equal(parseView(encodeView(rounds,final,{rounds:'current'},'firstloss'),rounds).t,final)
  for(const m of ['first','firstloss','kills','deaths','coverage','placements','plants','positions','off']) {
    assert.equal(parseView(encodeView(rounds,345,{},m),rounds).mode,m)
  }
  for(const [i,tool] of ['arrow','pen','circle','ruler'].entries()) {
    const item = {tool,color:palette[i],points:[[-37,25],[74,-93]]}
    const [saved] = parseView(encodeView(rounds,345,{},'off',[item]),rounds).strokes
    assert.deepEqual(saved,{tool,color:palette[i],points:[[-25,25],[75,-100]]})
  }
})

test('reject every external, malformed or ambiguous view before mutating state',()=>{
  const invalid=[
    '', view+'#', view+'&r=2', view+'&review=1', view+'&bundle=local',view+'&assets=off',
    view+'&who=1',view+'&team=all',view+'&ink=',view+'&unknown',view+'\n',view+'&&ink=a0.1.2.3.4',
    view.replace('#review=1','#review=01'),view.replace('r=3','r=0'),view.replace('r=3','r=201'),
    view.replace('8400','-1'), view.replace('8400','1.5'),view.replace('8400','1e3'),
    view.replace('8400','10000'),view.replace('8400','9007199254740991'),view.replace('2-4.7','3-2'),
    view.replace('2-4.7','2-4.4'),view.replace('2-4.7','2-4.201'),view.replace('2-4.7','3..4'),
    view.replace('2-4.7','1-129'),view.replace('2-4.7',Array.from({length:33},(_,i)=>1+i*2).join('.')),
    view.replace('attack','defense'), view.replace('first','constructor'),view.replace('first','__proto__'),
    ...['x0.1.2.3.4','p4.1.2.3.4','a0.1.1.1.1','a0.1.2.3','a0.1.2.3.4.5.6','c1.1.1.1.1','r2.1.2.1.2',
      'p1.-32768.0.1.2','p1.0.32768.1.2','r1.2.3.4.5~','p0.2.4.2.4','p0.1.2.3.4&ink=p0.1.1.1.4',
      Array(7).fill('p1.0.1.2.3').join('~'),'p1'+'.0.1.2.3'.repeat(17),
      Array(3).fill('p1'+'.0.1.2.3'.repeat(11)).join('~')].map(text=>view+'&ink='+text),
    view.replace('attack','att%61ck'),view+'x'.repeat(1800),
  ]
  for(const [i,bad] of invalid.entries()) assert.throws(()=>parseView(bad,rounds),String(i))
  assert.throws(()=>encodeView(rounds,28400,{},'off',[{...stroke,points:[[0,1],[0,2]]}]))
  assert.equal(parseView(view.replace('2-4.7','1-128'),rounds).rounds.length,128)
})

test('imported sketches are independent of committed, draft and previous-round drawing state',()=>{
  const sketch=new Sketch()
  sketch.tool='arrow'
  sketch.begin(0,[100,225]);sketch.move([400,225]);sketch.finish()
  sketch.begin(0,[0,0]);sketch.move([50,25])
  sketch.showShared(0,[stroke])
  assert.equal(sketch.hasShared,true)
  const active=sketch.snapshot(0)
  assert.deepEqual(active,[stroke])
  active[0].points[0][0]=0
  assert.deepEqual(sketch.snapshot(0),[stroke])
  assert.deepEqual(sketch.snapshot(1),[])
  sketch.removeShared()
  assert.equal(sketch.hasShared,false)
  assert.equal(sketch.count(0),1)
  sketch.cancel()
  for (let i=0;i<6;i++){sketch.begin(0,[1,2]);sketch.move([100,200]);sketch.finish()}
  assert.throws(()=>sketch.snapshot(0))
})

test('clean frame drawing accepts no image API and reveals no names, labels, map data or future motion',()=>{
  const data=workload(false)
  for(const p of data.players) p.label='Private label'
  const replay=new Replay(validate(data)), camera=new Camera(boundsOf(replay))
  camera.width=1024;camera.height=512
  const captions=[]
  const ctx=new Proxy({fillText(s){captions.push(s)}},{get(target,key){
    if (['drawImage','getImageData','putImageData','createPattern'].includes(key))throw new Error('image access')
    return target[key]??(()=>{})
  }})
  const canvas={getContext:()=>ctx}
  const at=t=>replay.frame(t)
  const stats=paintFrame(canvas,camera,replay,at(0),{},false)
  assert.equal(stats.count,2)
  assert.ok(canvas.width<=1600&&canvas.height<=900)
  assert.equal(paintFrame(canvas,camera,replay,at(0),{playerIds:[1]},false).count,1)
  assert.equal(paintFrame(canvas,camera,replay,at(0),{playerIds:[]},false),undefined)
  for(const s of captions)assert.doesNotMatch(s,/Private|Training|Grid\s+grid/i)
  const dense=workload(false)
  for (const track of dense.tracks) track.samples.splice(6,0,100,track.samples[1]+24,track.samples[2],0,0,0)
  const live=new Replay(validate(dense))
  assert.equal(paintFrame(canvas,camera,live,live.frame(50),{},false).interpolated,2)
  assert.equal(paintFrame(canvas,camera,live,live.frame(50),{},true),undefined)
})

test('tactical frames limit measured paths to the playhead and the selected player, team and side',()=>{
  const data=synthetic()
  for(const track of data.tracks) for(const t of [100,110,220]) track.samples.push(t,...track.samples.slice(1,6))
  const replay=new Replay(validate(data)), camera=new Camera(boundsOf(replay))
  camera.width=1024;camera.height=512
  const ctx=new Proxy({},{get:()=>()=>{}})
  const canvas={getContext:()=>ctx}
  const wall=data.review.wallPaths[0], trace=new Trace(wall)
  const render=(filter,t=220,path=trace)=>paintFrame(canvas,camera,replay,replay.frame(t),filter,false,path).path
  assert.equal(render({},100),1)
  assert.equal(render({},110),2)
  assert.equal(render({playerIds:[1],team:'Red',side:'attack'}),3)
  for(const filter of [{playerIds:[2]},{team:'Blue'},{side:'defend'}]) assert.equal(render(filter),0)
  const unknown=new Trace({...wall,p:undefined})
  assert.equal(render({},220,unknown),3)
  assert.equal(render({team:'Red'},220,unknown),0)
  const dense=n=>new Trace({...wall,pieces:[Array.from({length:n},(_,i)=>[100,i,0,0])]})
  assert.equal(render({},220,dense(2048)),2048)
  assert.equal(render({},220,dense(2049)),0)
})
