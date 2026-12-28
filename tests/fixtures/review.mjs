/** Fully synthetic v1 evidence for reader, raster and Chromium tests. */
export function synthetic() {
  const players = [1,2,3,4].map(id => ({id, label:'Player ' + id, team:id < 3 ? 'Red' : 'Blue', agent:null}))
  return {
    format:'vrfview', version:1, map:{name:'Grid'}, players,
    rounds:[{ number:1, start:0, live:100, post:4900, end:5000, winner:'Red', attack:'Red', result:'elimination' }],
    tracks: players.map(({id:p})=>({p, samples:[0,p*100,20,10,0,0]})),
    events: [{ t:100, kind:'wall', p:1, at:[0,0,0] }, { t:200, kind:'plant', p:1, at:[20,50,1] },
      { t:300, kind:'smoke', end:2700, p:2, at:[0,0,0], radius:100 },{ t:4900, kind:'explode' }],
    states:[{t:0,p:1,ult:0},{t:100,p:1,ult:3},{t:200,p:1,ult:2}],
    provenance:{source:'synthetic',build:null,vrfkitVersion:null,redacted:true,notes:[],layers:{},counts:{},
      manifest:{},diagnostics:{}},
    review: {
      revision:1,
      wallPaths:[{route:'screen',p:1,baseEvents:[0],pieces:[[[100,0,0,0],[110,5,5,2]],[[220,9,0,3]]],
        active:[{t:150,end:500},{t:500}]}],
      gunRequests:[{t:0,p:1,op:'make',gun:'Vandal'},{t:10,p:1,op:'cancel',make:0},
        {t:10,p:1,op:'fulfill',by:2,make:0,cancel:1,gun:'Vandal',purchase:'exact',registry:'verified'}],
      weaponDrops:[{t:11,p:2,gun:'Vandal'},{t:45,p:1,gun:'Vandal',at:[1,2,3]}],
      weaponPickups:[{t:12,p:1,gun:'Vandal',drop:0},{t:50,p:1,gun:'Vandal',drop:1}],
      transfers:[{t:12,from:2,to:1,gun:'Vandal',request:2,pickup:0}],
      ultSteps:[{t:0,p:1,held:0},{t:100,p:1,held:3,acquired:5},{t:200,p:1,held:2,acquired:6},
        {t:500,p:1,interrupted:true},{t:700,p:1,acquired:2}],
      ultUses:[{t:195,p:1},{t:195,p:1,repeatOf:0},{t:201}],
      orbPickups:[{t:195,p:2,at:[250,100,50]}],
      skillLineage:[{t:300,event:2,instigator:2,owner:1,hops:2}],
      activeEffects:[{t:300,end:2300,event:2,p:2,signal:'cloud'},{t:2400,event:2,p:2}],
      transitions:[{t:0,r:1,phase:'buy'},{t:100,r:1,phase:'live'},{t:4900,r:1,phase:'post'},
        {t:5000,r:1,phase:'result'}],
      votes:[{t:0,kind:'timeout',team:'Red',states:[{t:0,code:1},{t:20,code:3}],yes:4,no:0,needed:4,thresholdMet:true},
        {t:20,kind:'draw',stage:1,states:[{t:20,code:2}],needed:0}],
      timeouts:[{t:20,end:45,vote:0}],timerPauses:[{t:20,paused:true},{t:45,paused:false}],
      matchEnd:{t:5000,basis:'playedLeader',played:{Red:1,Blue:0},winner:'Red',awards:[]},
      spikeClocks:[{t:200,event:1,samples:7,unreadable:1,increases:1,terminal:'exploded',terminalAt:4900}],
    },
  }
}
