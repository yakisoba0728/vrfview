/** Cross-language lookup keys for bundle labels. The live catalogue always wins.
 * No media paths or IDs are derived from these strings. */
import type { ReplayEvent } from './model.js'

export const normalize = (name?: string) => name?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') ?? ''

type Names = [english: string, korean: string, ...aliases: string[]]

function index(rows: Names[]) {
  const map = new Map<string, Names>()
  for (const row of rows) for (const name of row) map.set(normalize(name), row)
  return map
}

const labels = {
  maps: index([
    ['Bind', '바인드', 'Duality'], ['Ascent', '어센트'], ['Haven', '헤이븐', 'Triad'],
    ['Split', '스플릿', 'Bonsai'], ['Fracture', '프랙처', 'Canyon'], ['Breeze', '브리즈', 'Foxtrot'],
    ['Lotus', '로터스', 'Jam'], ['Icebox', '아이스박스', 'Port'], ['Pearl', '펄', 'Pitt'],
    ['Sunset', '선셋', 'Juliett'], ['Abyss', '어비스', 'Infinity'], ['Corrode', '코로드', 'Rook'],
    ['Summit', '서밋', 'Plummet'], ['District', '디스트릭트', 'HURM_Alley'], ['Kasbah', '카즈바', 'HURM_Bowl'],
    ['Drift', '드리프트', 'HURM_Helix'], ['Glitch', '글리치', 'HURM_HighTide'], ['Piazza', '피아자', 'HURM_Yard'],
    ['Gauntlet', '건틀릿', 'AbilityDraft'], ['Basic Training', '기초 훈련', 'NPEV2'],
    ['Skirmish A', '난투 A'], ['Skirmish B', '난투 B'], ['Skirmish C', '난투 C'],
    ['Skirmish D', '난투 D'], ['Skirmish E', '난투 E'],
    ['The Range', '사격장', 'Range', 'RangeV2'], ['Foundry', '파운드리'], ['Unknown map', '맵 정보 없음'],
  ]),
  agents: index([
    ['Gekko', '게코', 'AggroBot'], ['Fade', '페이드', 'BountyHunter'], ['Breach', '브리치'],
    ['Deadlock', '데드록', 'Cable'], ['Tejo', '테호', 'Cashew'], ['Raze', '레이즈', 'Clay'],
    ['Chamber', '체임버', 'Deadeye'], ['KAY/O', '케이/오', 'Grenadier'], ['Skye', '스카이', 'Guide'],
    ['Cypher', '사이퍼', 'Gumshoe'], ['Sova', '소바', 'Hunter'], ['Miks', '믹스', 'Iris'],
    ['Killjoy', '킬조이'], ['Harbor', '하버', 'Mage'], ['Vyse', '바이스', 'Nox'],
    ['Viper', '바이퍼', 'Pandemic'], ['Hush', '허시', 'Paprika'], ['Phoenix', '피닉스'],
    ['Veto', '비토', 'Pine'], ['Astra', '아스트라', 'Rift'], ['Brimstone', '브림스톤', 'Sarge'],
    ['Iso', '아이소', 'Sequoia'], ['Clove', '클로브', 'Smonk'], ['Neon', '네온', 'Sprinter'],
    ['Yoru', '요루', 'Stealth'], ['Waylay', '웨이레이', 'Terra'], ['Sage', '세이지', 'Thorne'],
    ['Reyna', '레이나', 'Vampire'], ['Omen', '오멘', 'Wraith'], ['Jett', '제트', 'Wushu'],
  ]),
  roles: index([
    ['Duelist', '타격대'], ['Sentinel', '감시자'], ['Initiator', '척후대'], ['Controller', '전략가'],
  ]),
  weapons: index([
    ['Vandal', '밴달', 'AK'], ['Phantom', '팬텀', 'Carbine'], ['Bulldog', '불독', 'Burst'],
    ['Warden', '워든', 'BattleRifle'], ['Guardian', '가디언', 'DMR'], ['Spectre', '스펙터', 'MP5'],
    ['Stinger', '스팅어', 'Vector'], ['Marshal', '마샬', 'Leversniper'], ['Operator', '오퍼레이터', 'Boltsniper'],
    ['Outlaw', '아웃로', 'Doublesniper'], ['Bucky', '버키', 'PumpShotgun'], ['Judge', '저지', 'AutoShotgun'],
    ['Ares', '아레스', 'LMG'], ['Odin', '오딘', 'HMG'], ['Sheriff', '셰리프', 'Revolver'],
    ['Ghost', '고스트', 'Luger'], ['Shorty', '쇼티', 'Slim'], ['Frenzy', '프렌지', 'AutoPistol'],
    ['Bandit', '밴딧', 'Compact', 'Compact Pistol'], ['Classic', '클래식', 'BasePistol'],
    ['Melee', '근접 무기', 'Knife'], ['Spike', '스파이크', 'Bomb'],
    ['Unarmed', '비무장'], ['Defuser', '해체 도구'], ['Fall damage', '낙하 피해'],
  ]),
  gear: index([
    ['Heavy Armor', '중형 방어구', 'Heavy', 'Heavy Shields'], ['Light Armor', '경형 방어구', 'Light', 'Light Shields'],
    ['Regen Shield', '재생 보호막', 'Plasma', 'PlasmaArmor', 'Regen', '재생 방어구'],
  ]),
}

export type Group = keyof typeof labels
export function labelFor(group: Group, name: string, lang: 'ko' | 'en' = 'en') {
  if (group === 'agents') name = name.match(/\/Characters\/([a-z]+)\//i)?.[1] ?? name.replace(/_PC(?:_C)?$/i, '')
  return labels[group].get(normalize(name))?.[lang === 'ko' ? 1 : 0] ?? name
}

export const slots = ['Grenade', 'Ability1', 'Ability2', 'Ultimate'] as const
export type AbilitySlot = typeof slots[number]
export const slotKeys: Record<AbilitySlot, string> = { Grenade: 'C', Ability1: 'Q', Ability2: 'E', Ultimate: 'X' }
export const byInventory: Record<number, AbilitySlot> = { 3: 'Grenade', 4: 'Ability1', 5: 'Ability2', 9: 'Ultimate' }

// Only assign a placed effect to a skill when its kind and agent are sufficient.
// In particular, Chamber's slow can come from two different abilities.
const effects: Record<string, Partial<Record<ReplayEvent['kind'], AbilitySlot>>> = {
  Jett: { smoke: 'Grenade' },
  Hush: { blind: 'Ability1' },
  Miks: { smoke: 'Ability2' },
  Clove: { smoke: 'Ability2', ground: 'Ability1' },
  Omen: { smoke: 'Ability2', blind: 'Ability1' },
  Brimstone: { smoke: 'Ability2', ground: 'Ability1' },
  Astra: { smoke: 'Ability2', wall: 'Ultimate' },
  Viper: { smoke: 'Ability1', wall: 'Ability2', ground: 'Grenade' },
  Harbor: { smoke: 'Ability2', wall: 'Ability1' },
  Cypher: { smoke: 'Ability1', trap: 'Grenade' },
  Sage: { wall: 'Grenade', ground: 'Ability1' },
  Neon: { wall: 'Grenade' },
  Chamber: { trap: 'Grenade' },
  Killjoy: { ground: 'Grenade', trap: 'Ability1' },
  Phoenix: { ground: 'Ability1', wall: 'Grenade', blind: 'Ability2' },
  Skye: { blind: 'Ability2' },
  Reyna: { blind: 'Grenade' },
  Vyse: { ground: 'Grenade', wall: 'Ability1', blind: 'Ability2' },
  Deadlock: { wall: 'Grenade', trap: 'Ability1' },
  'KAY/O': { ground: 'Grenade', blind: 'Ability1' },
  Breach: { blind: 'Ability1' },
  Gekko: { ground: 'Grenade', blind: 'Ability2' },
  Iso: { wall: 'Grenade' },
}

export function eventSlot(event: ReplayEvent, agent: string): AbilitySlot | undefined {
  if (event.kind === 'ultimate') return 'Ultimate'
  if (event.kind === 'revive' && event.caster && ['Sage', 'Clove'].includes(labelFor('agents', agent))) return 'Ultimate'
  if (event.slot !== undefined) return byInventory[event.slot]
  const kind = event.kind === 'patch' || event.kind === 'cells' ? 'ground' : event.kind
  return effects[labelFor('agents', agent)]?.[kind]
}

// Damage reports can use an ability name in the weapon field.
export const skillWeapons: [string, AbilitySlot, string, string][] = [
  ['Chamber', 'Ability1', 'Headhunter', '헤드헌터'], ['Chamber', 'Ultimate', 'Tour De Force', '역작'],
  ['Sova', 'Ultimate', "Hunter's Fury", '사냥꾼의 분노'], ['Sova', 'Ability1', 'Shock Bolt', '충격 화살'],
  ['Phoenix', 'Ability1', 'Hot Hands', '뜨거운 손'], ['Gekko', 'Grenade', 'Mosh Pit', '폭파봇 지옥'],
  ['Tejo', 'Ability2', 'Guided Salvo', '유도 일제 사격'], ['Tejo', 'Ability1', 'Special Delivery', '특별 배송'],
  ['Tejo', 'Ultimate', 'Armageddon', '아마겟돈'], ['Neon', 'Ultimate', 'Overdrive', '오버드라이브'],
  ['KAY/O', 'Grenade', 'FRAG/ment', '파편/탄'], ['Jett', 'Ultimate', 'Blade Storm', '칼날 폭풍'],
  ['Raze', 'Grenade', 'Boom Bot', '폭발 봇'], ['Raze', 'Ability1', 'Blast Pack', '폭발 팩'],
  ['Killjoy', 'Grenade', 'Nanoswarm', '나노스웜'], ['Killjoy', 'Ability2', 'Turret', '포탑'],
  ['Brimstone', 'Ability1', 'Incendiary', '소이탄'], ['Brimstone', 'Ultimate', 'Orbital Strike', '궤도 일격'],
  ['Viper', 'Grenade', 'Snake Bite', '뱀 이빨'], ['Phoenix', 'Grenade', 'Blaze', '불길'],
  ['Breach', 'Grenade', 'Aftershock', '여진'], ['Deadlock', 'Ultimate', 'Annihilation', '소멸'],
  ['Cypher', 'Grenade', 'Trapwire', '함정'], ['Vyse', 'Grenade', 'Razorvine', '면도날 덩굴'],
  ['Skye', 'Ability1', 'Trailblazer', '정찰자'],
  ['Clove', 'Ultimate', 'Not Dead Yet', '아직 안 죽었어'], ['Clove', 'Ability1', 'Meddle', '간섭'],
  ['Viper', 'Ability1', 'Poison Cloud', '독성 연기'], ['Viper', 'Ultimate', "Viper's Pit", '독사의 구덩이'],
  ['Fade', 'Ability1', 'Seize', '포박'], ['Fade', 'Ultimate', 'Nightfall', '황혼'],
  ['Raze', 'Ability2', 'Paint Shells', '페인트탄'], ['Raze', 'Ultimate', 'Showstopper', '대미 장식'],
]

const damageSkills = new Map(skillWeapons.flatMap(skill =>
  [skill[2], skill[3]].map(name => [normalize(name), skill] as const)))

export function skillWeapon(name: string) {
  return damageSkills.get(normalize(name))
}
