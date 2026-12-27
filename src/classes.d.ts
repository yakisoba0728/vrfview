type Placement = [agent: string, kind: 'ground' | 'smoke' | 'trap' | 'wall', slot: number | null, referenceRadius?: number]
declare const classes: {
  weapons: Record<string, string>
  abilities: Record<string, string>
  damageTypes: Record<string, string>
  summons: Record<string, [agent: string, slot: 3 | 4 | 5 | 9]>
  placements: Record<string, Placement>
}
export default classes
