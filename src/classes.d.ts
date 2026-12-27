type Placement = [agent: string, kind: 'ability' | 'ground' | 'smoke' | 'trap' | 'wall', slot: number | null, referenceRadius?: number]
declare const classes: {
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
