type Placement = [agent: string, kind: 'ability' | 'ground' | 'smoke' | 'trap' | 'wall', slot: number | null, referenceRadius?: number]
declare const classes: {
  agentNames: [english: string, korean: string, ...aliases: string[]][]
  mapLevels: string[]
  metrics: Record<string, string[]>
  metricChildren: Record<string, string[]>
  stateKeys: Exclude<keyof import('./model.js').State, 'p' | 't'>[]
  layerSources: Record<string, string[]>
  abilitySlots: [3 | 4 | 5 | 9, 'C' | 'Q' | 'E' | 'X', 'Grenade' | 'Ability1' | 'Ability2' | 'Ultimate'][]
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
