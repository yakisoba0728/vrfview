type Placement = [agent: string, kind: 'ability' | 'ground' | 'smoke' | 'trap' | 'wall', slot: number | null, referenceRadius?: number]
type Slot = 'Grenade' | 'Ability1' | 'Ability2' | 'Ultimate'
type ReferenceClass = [agent: string, folders: string[], packageName: string, slot: Slot,
  kind: 'ground' | 'smoke' | 'trap' | 'wall' | 'section', exportName?: string]
type ReferenceRow = {
  classKey: string
  buildRange: [first: string, last: string]
  sourceKind: 'reference'
  source: string
  fieldSources?: Record<string, string>
  render: 'radius' | 'detail' | 'band' | 'segment'
  purpose: 'smoke' | 'fuelSmoke' | 'damage' | 'damageMax' | 'slow' | 'search' | 'detect' | 'trigger' |
    'thickness' | 'piece' | 'pathCap' | 'wallGap' | 'waveSpan' | 'armCap' | 'divide'
  radiusCm?: number
  innerRadiusCm?: number
  widthCm?: number
  lengthCm?: number
  minLengthCm?: number
  maxLengthCm?: number
  heightCm?: number
  separationCm?: number
  spanCm?: number
  partKey?: string
  windupMs?: number
  activeDurationMs?: number
  fadeMs?: number
  fadeRelation?: 'included' | 'after' | 'overlap'
  durationMs?: number
  durationBasis?: 'nominal' | 'inclusive'
}
declare const classes: {
  reference: {
    schemaVersion: 1
    revision: string
    reviewedOn: string
    status: 'reviewed'
    track: 'global'
    rules: 'pc-standard'
    builds: string[]
    apiAliases: Record<string, string>
    classKeys: Record<string, ReferenceClass>
    sources: Record<string, string>
    rows: ReferenceRow[]
  }
  agentNames: [english: string, korean: string, ...aliases: string[]][]
  mapLevels: string[]
  metrics: Record<string, string[]>
  metricChildren: Record<string, string[]>
  stateKeys: Exclude<keyof import('./model.js').State, 'p' | 't'>[]
  layerSources: Record<string, string[]>
  abilitySlots: [3 | 4 | 5 | 9, 'C' | 'Q' | 'E' | 'X', Slot][]
  sidearms: string[]
  dissipation: string[]
  timeline: Record<string, import('./model.js').Kind>
  assistTags: import('./model.js').AssistKind[]
  roundResults: string[]
  spikeOutcomes: string[]
  checksums: Record<string, number>
  actorOnly: string[]
  bombFields: string[]
  slots: Record<number, [key: 'primary' | 'sidearm' | 'C' | 'Q' | 'E' | 'X' | 'armorType', checksum: number]>
  weapons: Record<string, string>
  abilities: Record<string, string>
  damageTypes: Record<string, string>
  summons: Record<string, [agent: string, slot: 3 | 4 | 5 | 9]>
  runtimeRadii: string[]
  wallRpcs: Record<string, [actors: string[], fields: Record<string, number>, path?: 'centerline' | 'planned']>
  placements: Record<string, Placement>
}
export default classes
