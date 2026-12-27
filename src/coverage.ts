import { KINDS, STRIDE } from './model.js'
import type { Bundle, Status } from './model.js'

export const layerKeys = ['players', 'teams', 'rounds', 'movement', 'respawnPoses', 'loadouts',
  'credits', 'hp', 'overheal', 'temporary', 'armor', 'armorType', 'regenPool', 'weapon', 'equippedSlot',
  'magazineAmmo', 'reserveAmmo', 'reloading', 'ult', 'ultReady', 'assists', 'identifiedDeaths', ...KINDS,
  'summon', 'actorMotion', 'mapClicks', 'mapCursor'] as const

type Observations = Pick<Bundle, 'players' | 'rounds' | 'tracks' | 'events' | 'states'>

export function coverage({ players, rounds, tracks, events, states }: Observations, demo = false) {
  const counts: Record<string, number> = Object.fromEntries(layerKeys.map(key => [key, 0]))
  counts.players = players.length
  counts.teams = players.filter(p => p.team !== null).length
  counts.rounds = rounds.length
  counts.movement = tracks.reduce((n, tr) => n + tr.samples.length / STRIDE, 0)
  counts.loadouts = rounds.reduce((n, r) => n + (r.loadouts?.length ?? 0), 0)
  for (const e of events) {
    if (e.targeting === 'cursor') counts.mapCursor += 1 + (e.motion?.length ?? 0) / 4
    else if (e.targeting) counts.mapClicks++
    else {
      counts[e.summon ? 'summon' : e.kind]++
      if (e.motion) counts.actorMotion += e.motion.length / 4
    }
    if (e.kind === 'kill' && e.target) counts.identifiedDeaths++
  }
  for (const s of states) for (const [k, value] of Object.entries(s)) {
    if (Object.hasOwn(counts, k) && value != null) counts[k]++
  }
  const layers: Record<string, Status> = {}
  for (const key of layerKeys) {
    layers[key] = demo ? counts[key] ? 'present' : 'empty' : counts[key] ? 'partial' : 'unavailable'
  }
  layers.movement = tracks.length === players.length ? 'present' : 'partial'
  if (counts.teams === players.length) layers.teams = 'present'
  return { counts, layers }
}
