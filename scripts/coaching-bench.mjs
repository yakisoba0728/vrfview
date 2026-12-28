import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setImmediate as yieldTask } from 'node:timers/promises'
import { workload } from './coaching-workload.mjs'
import { validate } from '../dist/model.js'
import { CoachingEngine } from '../dist/coaching/index.js'
import { Replay } from '../dist/playback.js'
import { boundsOf } from '../dist/geometry.js'

const modes = ['first','firstloss','kills','deaths','plants','placements','coverage','positions']
const cpu = process.threadCpuUsage ? () => {
  const {user,system}=process.threadCpuUsage()
  return (user+system)/1000
} : undefined
const round = n => Math.round(n*1000)/1000
const stats = a => {
  if (!a.length) return
  const sorted=[...a].sort((a,b)=>a-b)
  return {count:a.length,mean:round(a.reduce((x,y)=>x+y)/a.length),p95:round(sorted[Math.floor(sorted.length*.95)]),
    max:round(sorted.at(-1)),over4:a.filter(t=>t>4).length}
}

for (const dense of [false,true]) {
  const data=validate(workload(dense))
  const start=performance.now(), replay=new Replay(data), prepareMs=round(performance.now()-start)
  const bounds=boundsOf(replay)
  let expected=0
  replay.forEachPosition(()=>expected++)
  const steps=[],thread=[],hits=[],positionTime=[], digest=createHash('sha256')
  const engine=new CoachingEngine(replay)
  assert.ok(engine.scratchBytes<=4*1024*1024)
  const total=data.tracks.reduce((n,t)=>n+t.samples.length/6,0)
  for (let i=0;i<3;i++) {
    for (const mode of modes) {
      const options={mode,bounds,raster:true,generation:i}
      const job=engine.start({},options)
      let result, time=0
      do {
        await yieldTask()
        const begin=performance.now(),before=cpu?.()
        result=job.step(.75)
        const duration=performance.now()-begin
        if (before!==undefined) thread.push(cpu()-before)
        steps.push(duration)
        time+=duration
      } while (!result)
      if (mode==='positions') {
        assert.equal(result.grid.observations,expected)
        positionTime.push(round(time))
      }
      assert.ok(Math.max(result.grid.raster.width,result.grid.raster.height)<=480)
      digest.update(result.grid.raster.pixels).update(JSON.stringify(result.exportObject))
      for (let j=0;j<40;j++) {
        const begin=performance.now()
        const reused=engine.start({},options).step()
        hits.push(performance.now()-begin)
        assert.equal(result,reused)
      }
    }
  }
  const stale=engine.start({}, {bounds,raster:true,mode:'positions',hideWinners:true,playhead:data.rounds.at(-1).post})
  stale.step(0)
  const fresh=engine.start({}, {bounds,raster:true,mode:'positions',hideWinners:true,playhead:0})
  assert.throws(()=>stale.step(),{name:'AbortError'})
  let rewind
  do { rewind=fresh.step() } while(!rewind)
  assert.deepEqual(rewind.rounds,[])
  // Match the original full-kernel rasters and aggregate exports over all three generations.
  const checksum=digest.digest('hex')
  assert.equal(checksum,dense?'5296cd62416dcd57dd9dd734fa46662baed014c04b4a11d496360a2dbe17972e':
    '2ac7eba9ae668742970a9226f57521338bd489f9b001cf8c2ff6574f846b20e3')
  console.log(JSON.stringify({fixture:dense?'dense':'sparse',positions:total,events:data.events.length,states:data.states.length,
    prepareMs,scratchBytes:engine.scratchBytes,digest:checksum,positionTime,wall:stats(steps),thread:stats(thread),hits:stats(hits)}))
}
