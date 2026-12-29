import type { Team, Vec } from '../model.js'

/** Public v1 evidence only. All player references are bundle-local and all links are zero-based. */
export type Vertex = [t: number, x: number, y: number, z: number]
export type Window = { t: number, end?: number }
export type WallPath = {
  route: 'tunnel' | 'anchor' | 'flame' | 'screen'
  p?: number
  pieces: Vertex[][]
  active?: Window[]
  baseEvents?: number[]
}
export type RequestCall =
  | { t: number, p: number, op: 'make', gun?: string }
  | { t: number, p: number, op: 'cancel', make?: number }
  | { t: number, p: number, op: 'fulfill', gun?: string, by?: number, make?: number, cancel?: number,
      purchase: 'exact' | 'none' | 'ambiguous' | 'reused' | 'unresolved', registry?: 'verified' | 'partial' | 'unregistered' }
export type WeaponDrop = { t: number, p: number, gun: string, at?: Vec }
export type WeaponPickup = WeaponDrop & { drop?: number }
export type Transfer = { t: number, from: number, to: number, gun: string, request?: number, pickup?: number }
export type PointStep =
  | { t: number, p: number, held: number, acquired?: number, interrupted?: never }
  | { t: number, p: number, acquired: number, held?: number, interrupted?: never }
  | { t: number, p: number, interrupted: true, held?: never, acquired?: never }
export type Use = { t: number, p?: number, repeatOf?: number }
export type Pickup = { t: number, p: number, at?: Vec }
export type Lineage = { t: number, event: number, owner?: number, instigator?: number, hops?: 1 | 2 }
export type ActiveEffect = Window & { event: number, p?: number, signal?: 'screen' | 'cloud' | 'burrowed' }
export type Transition = { t: number, r: number, phase: 'reset' | 'buy' | 'live' | 'post' | 'switch' | 'result' }
export type Vote = {
  t: number, kind: 'timeout' | 'draw' | 'surrender', stage?: 1 | 2 | 3
  states: { t: number, code: 1 | 2 | 3 | 4 }[]
  team?: Team, yes?: number, no?: number, needed?: number, thresholdMet?: boolean
}
export type Timeout = { t: number, end: number, vote?: number }
export type PauseWrite = { t: number, paused: boolean }
export type MatchEnd = {
  t: number, basis: 'playedLeader' | 'surrenderAwards' | 'tiedWithoutWinner'
  played: { Red: number, Blue: number }, winner?: Team
  awards: { t: number, index: number, team: Team }[]
  vote?: number
}
export type PlantClock = {
  t: number, event: number, samples: number, unreadable: number, increases: number
  terminal?: 'defused' | 'exploded', terminalAt?: number
}
export type DeathSpot = { t: number, caller?: number, targets?: { at: Vec, p?: number }[] }
export type LastSeen = { t: number, at: Vec, p?: number, yaw: number }
export type Forecast = { t: number, object: number, path: { elapsedSeconds: number, at: Vec }[] }
export type ProjectileRun = { t: number, object: number, samples: Vertex[] }
export type Review = {
  revision: 1
  wallPaths?: WallPath[]
  gunRequests?: RequestCall[]
  weaponDrops?: WeaponDrop[]
  weaponPickups?: WeaponPickup[]
  transfers?: Transfer[]
  ultSteps?: PointStep[]
  ultUses?: Use[]
  orbPickups?: Pickup[]
  skillLineage?: Lineage[]
  activeEffects?: ActiveEffect[]
  transitions?: Transition[]
  votes?: Vote[]
  timeouts?: Timeout[]
  timerPauses?: PauseWrite[]
  matchEnd?: MatchEnd
  spikeClocks?: PlantClock[]
  deathSpots?: DeathSpot[]
  lastSeen?: LastSeen[]
  forecasts?: Forecast[]
  projectileRuns?: ProjectileRun[]
}
export type Family = Exclude<keyof Review, 'revision'>
export type Warning = { family?: Family, reason: 'revision' | 'invalid' | 'limit' | 'coverage' | 'link' }

/** Fixed order for the importer and inspector. Links only target earlier, accepted records. */
export const families = [
  'wallPaths', 'gunRequests', 'weaponDrops', 'weaponPickups', 'transfers', 'ultSteps', 'ultUses', 'orbPickups',
  'skillLineage', 'activeEffects', 'transitions', 'votes', 'timeouts', 'timerPauses', 'matchEnd', 'spikeClocks',
  'deathSpots', 'lastSeen', 'forecasts', 'projectileRuns',
] as const satisfies readonly Family[]
