/** Data generated from the same checked-in catalog that the optional package must match. */
declare const policy: {
  vrfkitVersion: string
  maps: { name: string, url?: string }[]
  notes: string[]
  builds: string[]
  agents: string[]
  weapons: string[]
  results: string[]
  eventKinds: string[]
  sites: string[]
  keys: Record<'bundle' | 'map' | 'player' | 'round' | 'loadout' | 'track' | 'state' | 'event' |
    'provenance' | 'tables' | 'manifest' | 'layers' | 'counts' | 'diagnostics', string[]>
  limits: Record<'players' | 'rounds' | 'states' | 'events' | 'samples' | 'gaps' | 'loadouts', number>
}
export default policy
