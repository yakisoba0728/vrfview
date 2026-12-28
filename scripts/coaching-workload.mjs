/** Generated metadata, events and primary motion for repeatable, private performance checks. */
export function workload(dense) {
  const n = dense ? 10 : 2, m = dense ? 25 : 4, positions = dense ? 800 : 45
  const players = Array.from({length:n}, (_,i)=>({id:i+1,team:i%2?'Blue':'Red',agent:null,label:'Player '+(i+1)}))
  const tracks = players.map(({id:p})=>({p,samples:[],cuts:[],gaps:[]}))
  const events = [], states = [], rounds = []
  for (let i=0;i<m;i++) {
    const start=i*70000, live=start+1800, end=start+70000, post=end-3000
    const attack=i<12?'Red':'Blue', winner=i%2?'Blue':'Red'
    const loadouts=players.map(({id:p})=>({p,primary:null,sidearm:'Classic',armorType:null}))
    rounds.push({number:i+1,start,live,end,post,attack,winner,loadouts,result:'elimination'})
    for (const track of tracks) {
      const {p,samples}=track
      states.push({p,t:start,credits:800+i*50,ult:i%7,weapon:'Classic'})
      for (let j=0;j<positions;j++) {
        const t=start+Math.floor(j*66000/positions), angle=j/42+i*0.3+p
        samples.push(t,Math.round(6400*Math.sin(angle*1.2+p)),Math.round(5700*Math.cos(angle*1.7)),0,
          j%360-180,0)
        if (j%4===0) states.push({p,t,magazineAmmo:12-(j%13)})
        if (i>0 && !j) track.cuts.push(t)
      }
      if (!dense) track.gaps.push(start+18000)
    }
    const times=dense?2450:18
    for (let j=0;j<times;j++) {
      const t=live+Math.floor(j*62000/times),p=j%n+1
      events.push({t,p,kind:'shot',weapon:'Classic',ammo:6,at:[p*80,j%2700,0],vector:[1,0,0]})
    }
    for (let j=0;j<(dense?16:2);j++) {
      const t=live+j*1500,p=j%n+1,x=600*Math.sin(j),y=j*500-3500
      events.push({t,p,kind:'smoke',at:[x,y,0],radius:440,end:t+5000,
        motion:[t+1000,x+300,y+20,0,t+3000,x+365,y+200,0]})
      events.push({t:t+50,p,kind:'patch',active:true,
        points:[[x,y],[x+1500,y],[x+1400,y+2200],[x,y+1700]],end:t+6000})
    }
    events.push({t:live+36000,kind:'plant',p:attack==='Red'?1:2,at:[300,500,10],site:'A'})
    for (let j=0;j<(dense?8:1);j++) events.push({t:live+40000+1500*j,kind:'kill',p:j+1,target:j+2})
  }
  const sort=(a,b)=>a.t-b.t
  return {
    format:'vrfview',version:1,map:{name:'Training grid'},players,rounds,tracks,
    events:events.sort(sort),states:states.sort(sort),
    provenance:{source:'synthetic',build:null,vrfkitVersion:null,redacted:true,notes:[],counts:{},
      layers:{players:'present',movement:'present',kill:'present',plant:'present',loadouts:'present'},
      diagnostics:{},manifest:{}},
  }
}
