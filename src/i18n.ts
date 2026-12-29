import { evidenceMessages } from './review/strings.js'
import { coachingMessages } from './coaching/strings.js'
import type { AssistKind, Kind, ReplayEvent, Round } from './model.js'
import type { Frame } from './playback.js'

export type Language = 'en' | 'ko'
export const locales = { en: 'en-US', ko: 'ko-KR' } as const
export const preference = 'vrfview:lang'

export function chooseLanguage(query?: string | null, saved?: string | null, browser?: string): Language {
  if (query === 'ko' || query === 'en') return query
  if (saved === 'ko' || saved === 'en') return saved
  return browser?.toLowerCase().startsWith('ko') ? 'ko' : 'en'
}

export function initialLanguage(query: URLSearchParams) {
  let saved: string | null = null
  try { saved = localStorage.getItem(preference) } catch { /* Storage is optional. */ }
  return chooseLanguage(query.get('lang'), saved, navigator.language)
}

export let language: Language = 'en'
export function setLanguage(lang: Language, remember = false) {
  language = lang
  if (remember) {
    try { localStorage.setItem(preference, lang) } catch { /* Session only. */ }
  }
}

type Pair = readonly [en: string, ko: string]
export const eventNames = {
  kill: ['Kill', '킬'], revive: ['Revive', '부활'], damage: ['Hit', '피해'], shot: ['Shot', '사격'],
  smoke: ['Smoke', '연막'], ground: ['Area effect', '범위 스킬'], trap: ['Trap', '함정'], wall: ['Wall', '장벽'],
  patch: ['Ground effect', '지면 효과'], cells: ['Ground effect', '지면 효과'], blind: ['Blinded', '실명'],
  ability: ['Ability', '스킬 사용'], ultimate: ['Ultimate', '궁극기 사용'],
  carry: ['Spike picked up', '스파이크 획득'], drop: ['Spike dropped', '스파이크 떨어뜨림'],
  planting: ['Planting', '스파이크 설치 중'], plant: ['Spike planted', '스파이크 설치'],
  fuse: ['Spike timer', '스파이크 타이머'], progress: ['Defuse progress', '해체 진행도'],
  defusing: ['Defusing', '스파이크 해체 중'], defuse: ['Spike defused', '스파이크 해체'],
  explode: ['Spike detonated', '스파이크 폭발'], switch: ['Side switch', '공수 교대'],
} as const satisfies Record<Kind, Pair>

export const phases = {
  BUY: ['Buy phase', '구매 단계'], LIVE: ['Round in play', '라운드 진행 중'],
  'POST-PLANT': ['Spike planted', '스파이크 설치됨'], 'POST-ROUND': ['Round over', '라운드 종료'],
  REPLAY: ['Replay', '리플레이'],
} as const satisfies Record<Frame['phase'], Pair>

export const assistNames = {
  Smoke: ['Smoke', '연막'], Blind: ['Blind', '실명'], Reveal: ['Reveal', '위치 드러냄'],
  Heal: ['Heal', '회복'], Suppression: ['Suppression', '제압'], CombatBuff: ['Combat buff', '전투 강화'],
  Slow: ['Slow', '둔화'], Concussion: ['Concussion', '뇌진탕'], Resurrection: ['Resurrection', '부활'],
  Detain: ['Detain', '구속'], Decay: ['Decay', '부패'], Vulnerable: ['Vulnerable', '취약'],
} as const satisfies Record<AssistKind, Pair>

export const results = {
  elimination: ['Elimination', '전멸'], defuse: ['Defuse', '해체'], detonation: ['Detonation', '폭발'],
  detonate: ['Detonation', '폭발'],
  bomb_detonated: ['Detonation', '폭발'], time_expired: ['Time expired', '시간 초과'], surrendered: ['Surrender', '항복'],
} as const satisfies Record<string, Pair>

export const outcomes = {
  planted: ['Planted', '설치 완료'], cancelled: ['Cancelled', '취소'], superseded: ['New attempt', '다시 시도'],
  completed: ['Completed', '완료'], open_at_end: ['End unknown', '종료 시점 미상'], bomb_closed: ['Spike inactive', '스파이크 비활성화'],
} as const satisfies Record<NonNullable<ReplayEvent['outcome']>, Pair>

export const nativeDiagnostics = {
  ambiguousKillDamage: ['Kills with multiple matching hits', '피해 기록이 여러 건 일치하는 킬'],
  damageWithoutPlayer: ['Damage without a player', '플레이어를 알 수 없는 피해 기록'],
  invalidAction: ['Invalid Spike interactions', '잘못된 스파이크 상호작용'],
  invalidCastOffset: ['Invalid ability time offsets', '잘못된 스킬 사용 시간 차이'],
  invalidInventory: ['Invalid inventory updates', '잘못된 장비 변경 기록'],
  invalidPose: ['Invalid positions or angles', '잘못된 위치 또는 방향'],
  invalidReset: ['Invalid position resets', '잘못된 위치 초기화 기록'],
  invalidShield: ['Invalid shield readings', '잘못된 방어구 수치'],
  invalidTimer: ['Invalid Spike timers', '잘못된 스파이크 시간 기록'],
  missingBlindUpdates: ['Missing blind updates', '실명 기록 누락'],
  missingCastClock: ['Missing ability timing', '스킬 사용 시간 누락'],
  missingCastTransition: ['Missing phase changes for ability timing', '스킬 사용 시점 확인에 필요한 단계 전환 기록 누락'],
  missingLocationPlays: ['Missing shot location data', '사격 위치 정보 누락'],
  missingRoundPhases: ['Missing round phases', '라운드 단계 누락'],
  openBlind: ['Blinds with no recorded end', '종료 시점을 알 수 없는 실명'],
  parkedReset: ['Off-map resets excluded', '맵 밖으로 초기화된 위치 제외'],
  previousLifeSamples: ['Earlier movement omitted at a position reset', '위치 초기화 시점에 제외한 이전 이동 기록'],
  resetCorrections: ['Position resets confirmed by same-time movement', '같은 시각의 이동 기록으로 확인한 위치 초기화'],
  resetGaps: ['Position resets without a confirmed location', '위치를 확인할 수 없는 초기화 기록'],
  resetWithoutTrack: ['Position resets without movement', '이동 기록이 없는 위치 초기화'],
  unassignedBlind: ['Blinds without a confirmed player', '대상을 확인할 수 없는 실명'],
  unknownBlindClass: ['Unknown blind effects', '종류를 알 수 없는 실명 효과'],
  unknownReset: ['Unconfirmed position resets', '확인되지 않은 위치 초기화'],
  unknownRevive: ['Unconfirmed revivals', '확인되지 않은 부활'],
  unknownReviver: ['Unknown rescuers', '부활시킨 플레이어 미상'],
  unlabelledArmor: ['Unknown shield types', '방어구 종류 미상'],
  unlabelledItem: ['Unknown items', '종류를 알 수 없는 장비'],
  unresolvedDeathKiller: ['Kills without a confirmed attacker', '공격자를 확인할 수 없는 킬'],
  unresolvedDeathRoster: ['Death records outside the roster', '플레이어 명단과 일치하지 않는 사망 기록'],
  unresolvedDeathVictim: ['Unidentified deaths', '사망자 미상'],
  unresolvedVictim: ['Unidentified damage recipients', '피해를 받은 플레이어 미상'],
} as const satisfies Record<string, Pair>

export const messages = {
  ...eventNames,
  ...coachingMessages,
  ...evidenceMessages,
  ...nativeDiagnostics,
  open: ['Open replay', '리플레이 열기'],
  openHint: ['Open one .vrf file, a replay bundle or exported tables. Drawings clear when the new replay opens.', '.vrf 파일 하나, 리플레이 번들 또는 내보낸 표를 엽니다. 새 리플레이가 열리면 기존 그림이 지워집니다.'],
  rawReading: ['.vrf detected. Reading on this device…', '.vrf 파일을 확인했습니다. 이 기기에서 읽는 중입니다…'],
  rawLarge: ['This file is about {0} MiB. Opening it may use several hundred MiB of memory. Continue?', '파일 크기는 약 {0} MiB입니다. 열 때 메모리를 수백 MiB 사용할 수 있습니다. 계속할까요?'],
  rawContinue: ['Continue', '계속'],
  rawCancelled: ['Import canceled. The current replay is unchanged.', '불러오기를 취소했습니다. 기존 리플레이는 그대로입니다.'],
  rawLoaded: ['.vrf opened with partial coverage. See More → Replay details.', '.vrf 파일에서 일부 기록을 불러왔습니다. 설정·정보 → 데이터 정보에서 기록 범위를 확인하세요.'],
  rawSource: ['vrfkit · In-browser import', 'vrfkit · 브라우저에서 직접 열기'],
  rawScope: ['Direct import uses the main replay stream and skips checkpoints. Some equipment changes may be missing. Smoke, wall, ground and trap areas and map targeting are unavailable.', '직접 열기는 리플레이의 주 데이터만 사용하며 체크포인트를 건너뜁니다. 일부 장비 변경 기록이 빠질 수 있습니다. 연막, 장벽, 지면 효과, 함정의 범위와 맵 지정 정보는 표시되지 않습니다.'],
  rawTools: ['A local export with checkpoints and trusted vrfview-pack --tools reports may add details. Coverage depends on the recording.', '체크포인트를 포함해 내보낸 뒤 신뢰할 수 있는 도구로 vrfview-pack --tools 분석을 실행하면 기록에 따라 더 많은 정보를 볼 수 있습니다.'],
  rawPrivacy: ['Your file stays on this device. Names are replaced with player numbers. Play patterns may still be recognizable.', '파일은 이 기기에만 남습니다. 이름 대신 플레이어 번호를 표시합니다. 플레이 방식으로 누군지 짐작할 수는 있습니다.'],
  rawArt: ['Online artwork can reveal which images you request. Open with ?assets=off for local playback without external requests.', '온라인 이미지를 사용하면 어떤 이미지를 요청했는지 외부에 알려질 수 있습니다. 외부 요청 없이 재생하려면 ?assets=off로 여세요.'],
  rawSelection: ['Open one original .vrf file at a time. Unpack any .gz wrapper first.', '원본 .vrf 파일을 하나씩 여세요. .gz로 압축했다면 먼저 압축을 풀어 주세요.'],
  rawSize: ['Choose a nonempty .vrf file no larger than 64 MiB.', '내용이 있고 크기가 64 MiB 이하인 .vrf 파일을 선택하세요.'],
  rawRead: ['The file could not be read. Select the local file again.', '파일을 읽을 수 없습니다. 기기에 있는 파일을 다시 선택하세요.'],
  rawUnsupported: ['This browser lacks WebAssembly or another feature needed to open .vrf files.', '이 브라우저는 WebAssembly 또는 .vrf 파일을 여는 데 필요한 기능을 지원하지 않습니다.'],
  rawModule: ['The local decoder could not load. Check the viewer installation and browser policy.', '로컬 디코더를 불러올 수 없습니다. 뷰어 설치 상태와 브라우저 정책을 확인하세요.'],
  rawTimeout: ['Opening the replay took too long. Import stopped.', '리플레이를 여는 데 시간이 너무 오래 걸려 불러오기를 중단했습니다.'],
  rawCLI: ['With vrfkit installed, convert locally in a terminal. Open the JSON file here if conversion succeeds.', 'vrfkit을 설치한 뒤 터미널에서 로컬 파일을 변환하세요. 변환에 성공하면 생성된 JSON 파일을 여기에서 여세요.'],
  rawNotices: ['Decoder notices', '디코더 저작권 고지'],
  demo: ['Demo', '데모'], demoHint: ['Start the fictional Bind drill', '바인드 연습 데모 시작'],
  language: ['Switch to Korean', '영어로 전환'], help: ['Help', '도움말'], helpHint: ['Map guide and keyboard shortcuts (?)', '지도 읽는 법과 단축키 (?)'],
  scoreboard: ['Round and score', '라운드와 점수'], attack: ['Attack', '공격'], defend: ['Defense', '수비'],
  roundElapsed: ['Time since the round started', '라운드 시작 후 경과 시간'],
  liveElapsed: ['Time since the live phase began', '전투 시작 후 경과 시간'],
  roundDuration: ['Round duration', '라운드 길이'], matchElapsed: ['Time since match start', '경기 시작 후 경과 시간'],
  viewRoster: ['View players', '플레이어 목록 보기'],
  buyCountdown: ['Time left to buy', '남은 구매 시간'], roundEndCountdown: ['Time left before the round ends', '라운드가 끝날 때까지 남은 시간'],
  afterPlant: ['Time since the Spike was planted', '스파이크 설치 후 경과 시간'],
  spikeCountdown: ['Time until the Spike detonates', '스파이크 폭발까지 남은 시간'],
  attackers: ['Attackers', '공격팀'], defenders: ['Defenders', '수비팀'], Red: ['Red team', '레드 팀'], Blue: ['Blue team', '블루 팀'],
  alive: ['{0} of {1} alive', '{1}명 중 {0}명 생존'], activeTracks: ['{0} paths', '경로 {0}개'],
  aliveUnknown: ['Alive count unknown', '생존 인원 미확인'], identifiedDeaths: ['Deaths with known victims', '사망자가 확인된 기록'],
  rounds: ['Rounds', '라운드'], round: ['Round {0}', '{0}라운드'], overtime: ['OT', '연장'],
  winner: ['{0} wins', '{0} 승리'], resultUnknown: ['Result unavailable', '결과 정보 없음'],
  winnerUnknown: ['Winner unknown', '승리 팀 미상'], jumpRound: ['Click to go to this round', '클릭하여 이동'],
  halftime: ['Halftime', '공수 교대'], halfLabel: ['Half', '후반전'],
  scoreAfter: ['Red {0}–{1} Blue', '레드 {0}–{1} 블루'],
  roundLength: ['Duration {0}', '진행 시간 {0}'], roundBegin: ['Round {0} begins', '{0}라운드 시작'],
  hideResults: ['Hide future round winners', '이후 라운드 승리 팀 숨기기'],
  skipBuy: ['Skip buy phases', '구매 단계 건너뛰기'],
  skipBuyHint: ['Begin each new round at the end of buying during playback.', '연속 재생 중 다음 라운드의 구매 단계가 끝난 시점으로 이동합니다.'],
  hideResultsHint: ['Hide winners and round summaries until each round ends.', '라운드가 끝날 때까지 승리 팀과 라운드 요약을 숨깁니다.'],
  firstBlood: ['First Blood', '퍼스트 블러드'], firstShort: ['First', '선취킬'],
  trade: ['Trade', '트레이드'], tradeDetail: ['Trade in {0}s', '{0}초 만에 트레이드'],
  multikill: ['{0} kills this round', '이번 라운드 {0}킬'], ace: ['ACE', '에이스'],
  clutch: ['Clutch · 1v{0}', '클러치 · 1대{0}'], won: ['Won', '승리'], lost: ['Lost', '패배'],
  roundKills: ['Round · {0} kills', '이번 라운드 · {0}킬'], roundDamage: ['{0} damage', '피해 {0}'],
  deathLocation: ['Death location · {0}', '사망 위치 · {0}'], noPosition: ['Position unavailable', '위치 정보 없음'],
  inspectDeath: ['Click to replay this death', '클릭하여 사망 장면 보기'],
  selectPlayer: ['Choose a player', '플레이어 선택'], distance: ['Separation · {0} m', '두 플레이어 사이 거리 · {0} m'],
  selectedEvent: ['Selected event', '선택한 이벤트'], hitDamage: ['Lethal hit · {0} damage', '마지막 타격 · 피해 {0}'],
  loadout: ['Loadout', '장비 가치'],
  equipped: ['Equipped', '장착 장비'], pistol: ['Pistol', '권총'], eco: ['Eco', '에코'],
  half: ['Half', '하프바이'], full: ['Full', '풀바이'], buyType: ['Buy type', '구매 유형'],
  inventoryHelp: ['Primary, sidearm and shield at buy end, valued at current shop prices. Abilities are excluded.', '구매 단계 종료 시 주 무기·보조 무기·방어구를 현재 상점 가격으로 합산합니다. 스킬은 제외합니다.'],
  equippedHelp: ['Only the equipped gun and shield were recorded at buy end. Other slots are unknown.', '구매 단계 종료 시 장착한 총기와 방어구만 기록되었습니다. 다른 슬롯은 알 수 없습니다.'],
  buyHelp: ['Pistol and Eco have no primary weapons. Full requires a primary and shield for everyone, averaging at least a Vandal and light shield. Other mixed buys are Half.', '권총과 에코는 주 무기가 없는 경우입니다. 모두 주 무기와 방어구가 있고 평균 가치가 밴달과 경형 방어구의 합 이상이면 풀바이, 그 외 혼합 구매는 하프바이입니다.'],
  currentShop: ['Current shop · {0} credits', '현재 상점 가격 · {0} 크레드'],
  fireRate: ['{0} rounds/s', '초당 {0}발'], magazine: ['{0}-round magazine', '탄창 {0}발'],
  reloadTime: ['{0} s reload', '재장전 {0}초'],
  wallLow: ['Low wall penetration', '벽 관통력 낮음'], wallMedium: ['Medium wall penetration', '벽 관통력 보통'],
  wallHigh: ['High wall penetration', '벽 관통력 높음'],
  agentGuide: ['Agents in this replay', '이 리플레이의 요원'], passive: ['Passive', '기본 지속 효과'],
  equipmentGuide: ['Weapons and shields', '무기와 방어구'],
  rangeColumn: ['Range', '거리'], headColumn: ['Head', '머리'], bodyColumn: ['Body', '몸통'], legsColumn: ['Legs', '다리'],
  damageRanges: ['Base damage by range', '거리별 기본 피해량'],
  perPellet: ['Damage per pellet · {0} pellets per shot', '산탄 한 발당 피해량 · 한 번에 {0}발 발사'],
  guideVersion: ['Abilities and equipment use current catalog data. Older builds may differ.',
    '스킬과 장비 정보는 현재 카탈로그 기준이며, 이전 버전과 다를 수 있습니다.'],
  spikeEmblem: ['Spike · Standard mode emblem', '스파이크 · 기본 모드 문양'],
  previous: ['Previous round (←)', '이전 라운드 (←)'], next: ['Next round (→)', '다음 라운드 (→)'],
  replay: ['Replay', '리플레이'], partialReplay: ['Partial replay', '일부 기록'], player: ['Player {0}', '플레이어 {0}'],
  track: ['Path {0}', '이동 경로 {0}'], tracks: ['Movement paths', '이동 경로'], paths: ['Paths', '경로'], unknown: ['Unknown', '알 수 없음'],
  followHint: ['Click to follow {0}', '클릭하여 {0} 추적'], unfollow: ['Stop following', '추적 해제'],
  following: ['Following {0}', '{0} 추적 중'], release: ['Stop', '해제'],
  kills: ['Kills', '킬'], deaths: ['Deaths', '데스'], kda: ['Kills / deaths / assists', '킬 / 데스 / 어시스트'],
  credits: ['Credits', '크레드'], hp: ['Health', '체력'], armor: ['Armor', '방어구'], armorType: ['Armor type', '방어구 종류'],
  overheal: ['Overheal', '초과 회복'], regenPool: ['Regen reserve', '남은 재생량'],
  noShield: ['No shield equipped', '방어구 미장착'],
  equippedSlot: ['Equipped ability', '장착한 스킬'],
  magazineAmmo: ['Loaded rounds', '장전된 탄약'], reserveAmmo: ['Reserve ammo', '예비 탄약'],
  reloading: ['Reloading', '재장전 중'],
  summon: ['Deployed ability', '설치물·소환물'],
  respawnPoses: ['Respawn positions', '부활 위치'], aim: ['Yaw {0}° · Pitch {1}°', '수평각 {0}° · 수직각 {1}°'],
  noArmorBalance: ['Remaining armor unknown', '남은 방어구 수치 미상'], noWeapon: ['Weapon unknown', '무기 정보 없음'],
  weapon: ['Weapon', '무기'], eliminated: ['Eliminated', '사망'], ult: ['Ultimate points', '궁극기 포인트'],
  ultActive: ['Active', '사용 중'], ultReady: ['Ready', '준비 완료'], assists: ['Assists', '어시스트'],
  temporary: ['Temporary life changes', '일시적 생명 상태 변화'], downed: ['Downed', '쓰러짐'], returned: ['Return', '귀환'],
  mapClicks: ['Confirmed map clicks', '전술 지도 클릭'], mapCursor: ['Map cursor samples', '전술 지도 커서 기록'],
  aimPreview: ['Map cursor', '전술 지도 커서'], aimSingle: ['Point selected', '지점 선택'],
  aimMulti: ['Targets confirmed · {0}', '지점 {0}곳 확정'],
  aimNote: ['The cursor shows where the player aimed.', '커서는 플레이어가 조준한 위치를 보여 줍니다.'],
  clickNote: ['A map click records a selected point. The effect can appear later.', '전술 지도에서 선택한 지점입니다. 실제 효과는 나중에 나타날 수 있습니다.'],
  unplacedTarget: ['Unverified targeting records', '확인되지 않은 조준 기록'],
  rejectedWallPoint: ['Unverified wall points', '확인되지 않은 벽 좌표'],
  unverifiedFragment: ['Unverified ground fragments', '확인되지 않은 지면 조각'],
  unorderedResetSamples: ['Movement omitted at resets with unknown packet order', '패킷 순서를 몰라 리스폰 시점에 제외한 이동 기록'],
  offMapCursor: ['Excluded cursor positions', '제외한 커서 위치'],
  objective: ['Spike', '스파이크'], noSpike: ['No Spike activity yet', '아직 스파이크 기록이 없습니다'],
  spikeUnknown: ['Spike data unavailable', '스파이크 정보 없음'], untilExplosion: ['Detonation in {0}s', '폭발까지 {0}초'],
  unknownDuration: ['End time unknown', '종료 시각 미상'], planterActive: ['Planting · {0}', '설치 중 · {0}'],
  attemptTime: ['Attempt +{0}s', '시도 후 {0}초'],
  halfDefused: ['Half defused', '절반 해체됨'], wingman: ['Wingman', '지원봇'],
  carried: ['Carrying the Spike', '스파이크 운반 중'], dropped: ['Spike on the ground', '스파이크 떨어짐'],
  planted: ['Spike planted', '스파이크 설치됨'], defused: ['Spike defused', '스파이크 해체됨'], exploded: ['Spike detonated', '스파이크 폭발'],
  site: ['{0} Site', '{0} 지점'], remaining: ['{0}s left', '{0}초 남음'], planter: ['Planted by {0}', '설치한 플레이어 · {0}'],
  defuser: ['Defuser · {0}', '해체한 플레이어 · {0}'], defuserActive: ['Defusing · {0}', '해체 중 · {0}'],
  feed: ['Kill feed', '킬 피드'], allKills: ['Round kills', '이 라운드 킬'], feedHint: ['View all kills this round', '이번 라운드의 모든 킬 보기'],
  seekKill: ['Click to jump to this kill', '클릭하면 해당 킬 시점으로 이동'], noKills: ['No kills yet', '아직 킬이 없습니다'],
  headshot: ['Headshot', '헤드샷'], wallbang: ['Wall penetration', '벽 관통'], lethal: ['Lethal', '처치로 이어진 피해'],
  normalHit: ['Normal hit', '일반 적중'], legshot: ['Leg hit', '다리 적중'], zoomedHit: ['Zoomed shot', '조준 사격'],
  damageAmount: ['{0} damage', '피해 {0}'], ammo: ['{0} rounds left', '남은 탄약 {0}발'], burst: ['Burst index {0}', '연사 인덱스 {0}'],
  projectiles: ['{0} projectiles', '투사체 {0}개'],
  oneProjectile: ['1 projectile', '투사체 1개'],
  observedDirections: ['Recorded directions · {0}', '기록된 발사 방향 {0}개'],
  incompleteShots: ['Shots with incomplete or conflicting directions', '발사 방향 기록이 불완전하거나 일치하지 않는 사격'],
  damageTaken: ['{0} taken', '받은 피해 {0}'], killCredit: ['Kill credited to {0}', '{0}의 킬로 기록'],
  postPlantKill: ['Post-plant kill', '설치 후 킬'], assistedBy: ['Assisted by {0}', '어시스트 {0}'],
  unverifiedClutches: ['Rounds with no reliable last-survivor data', '마지막 생존자를 판단할 수 없는 라운드'],
  verifiedKillCredit: ['Kill credits resolved from contacts', '피해 기록으로 확인한 킬 귀속'],
  referenceRadius: ['Approx. radius {0} m', '추정 반경 {0}m'], measuredRadius: ['Radius {0} m', '반경 {0}m'],
  outerRadius: ['Outer radius {0} m', '외곽 반경 {0}m'],
  emptyPatch: ['Empty ground effect', '적용 영역이 없는 지면 효과'],
  wallCenter: ['Tunnel centerline only', '통로 중심선만 표시'],
  wallPlanned: ['Planned mesh arm', '장벽망 전개 예정 경로'],
  rangeNote: ['Range excludes sight and terrain checks.', '시야와 지형에 따른 차단은 반영하지 않습니다.'],
  duration: ['Observed for {0}s', '관측 시간 {0}초'], initialBlind: ['Initial blind duration {0}s', '최초 실명 시간 {0}초'],
  missingEnd: ['End not recorded', '종료 시점 미기록'], fading: ['Fade begins at {0}', '{0}부터 사라짐'],
  segmentCount: ['{0} barrier segments', '장벽 조각 {0}개'], endpointLine: ['Two recorded anchors', '양 끝 위치 기록됨'],
  defuseStop: ['Defuse stopped', '해체 중단'], seconds: ['{0}s', '{0}초'], radius: ['Radius {0}', '반경 {0}'],
  tactical: ['Tactical map', '전술 지도'], board: ['Click a player to follow. Drag to pan, scroll to zoom and double-click to reset.', '플레이어를 클릭하면 추적합니다. 드래그로 이동하고 휠로 확대하거나 축소하세요. 더블 클릭하면 전체 지도로 돌아갑니다.'],
  camera: ['Map view', '지도 보기'], zoomIn: ['Zoom in', '확대'], zoomOut: ['Zoom out', '축소'], reset: ['Fit map (R)', '지도 전체 보기 (R)'],
  attackSpawn: ['Attacker spawn', '공격팀 시작 지점'], defendSpawn: ['Defender spawn', '수비팀 시작 지점'],
  transport: ['Playback controls', '재생 제어'], play: ['Play', '재생'], pause: ['Pause', '일시정지'],
  playHint: ['Play or pause (Space)', '재생 또는 일시정지 (Space)'],
  back5: ['−5s', '−5초'], forward5: ['+5s', '+5초'],
  back: ['Back 5 seconds (J)', '5초 뒤로 (J)'], forward: ['Forward 5 seconds (L)', '5초 앞으로 (L)'],
  speed: ['Playback speed', '재생 속도'], loop: ['Repeat this round', '이번 라운드 반복'],
  jumpLive: ['Live', '전투 시작'], jumpLiveHint: ['Jump to the start of live play (V)', '전투가 시작된 시점으로 이동 (V)'],
  noLive: ['Live start time unavailable', '전투 시작 시간 정보 없음'],
  noHit: ['No recorded opponent hit or kill this round', '기록된 적 피해나 킬이 없는 라운드입니다'],
  noPlant: ['No recorded plant this round', '스파이크 설치 기록이 없는 라운드입니다'],
  noNextKill: ['No more kills in this round', '이 라운드에 남은 킬이 없습니다'],
  firstKill: ['First kill', '첫 킬'], firstKillHint: ['First recorded kill this round (F)', '이번 라운드에서 처음으로 기록된 킬 시점으로 이동 (F)'],
  liveShort: ['Live', '전투'], hitShort: ['Hit', '첫 피해'], plantShort: ['Plant', '설치'],
  killShort: ['Kill', '다음 킬'], leadShort: ['−3s', '−3초'],
  firstHit: ['First hit', '첫 피해'], firstHitHint: ['First recorded damage to an opponent this round (F)', '이번 라운드에서 처음으로 적에게 피해를 준 시점으로 이동 (F)'],
  jumpPlant: ['Plant', '스파이크 설치'], jumpPlantHint: ['Jump to the Spike plant this round (P)', '이번 라운드의 스파이크 설치 시점으로 이동 (P)'],
  nextKill: ['Next kill', '다음 킬'], nextKillHint: ['Jump to the next kill (K)', '다음 킬 시점으로 이동 (K)'],
  leadIn: ['3s before', '3초 전부터'], leadInHint: ['Replay the preceding three seconds (B)', '선택한 시점의 3초 전부터 재생 (B)'],
  quickJumps: ['Jump to action', '주요 장면으로 이동'], currentEvent: ['Now', '현재로'],
  currentEventHint: ['Return to the current event and follow playback', '현재 이벤트로 돌아가 재생 위치 따라가기'],
  eventFilter: ['Filter by event', '이벤트 필터'], browsing: ['Viewing R{0} · Playing R{1}', '{0}라운드 탐색 중 · 현재 {1}라운드'],
  eventPlayer: ['Filter by player', '플레이어별 필터'], allPlayers: ['All players', '모든 플레이어'], allOption: ['All', '전체'], keyShort: ['Key', '주요'],
  nextMarker: ['Previous or next marker', '이전 또는 다음 표식'],
  customPreset: ['Custom', '사용자 설정'],
  spectator: ['Watch', '관전'], spectatorHint: ['Show names, view cones and damage only for the player you follow.', '추적 중인 플레이어만 이름, 시야 방향, 피해를 표시합니다.'],
  analyst: ['Analyze', '분석'], analystHint: ['Show combat details, health and weapon labels.', '교전 세부 정보와 체력, 무기 이름을 표시합니다.'],
  seek: ['Seek in this round', '이번 라운드에서 재생 위치 이동'], jumpEvent: ['Click to jump to this event', '클릭하여 해당 시점으로 이동'],
  draw: ['Draw', '그리기'], drawHint: ['Show or hide drawing tools', '그리기 도구 열기 또는 닫기'],
  pan: ['Move', '이동'], panHint: ['Drag to move the map or click to follow a player', '드래그로 지도를 이동하거나 플레이어를 클릭해 추적하세요'],
  pen: ['Pen', '펜'], penHint: ['Draw freely on this round', '이번 라운드 지도 위에 자유롭게 그리세요'],
  arrow: ['Arrow', '화살표'], arrowHint: ['Drag from start to end to show a route', '출발점에서 도착점까지 드래그해 이동 경로를 표시하세요'],
  circle: ['Circle', '원 그리기'], circleHint: ['Drag from the center to measure a smoke radius', '중심에서 바깥쪽으로 드래그해 연막 반경을 재세요'],
  ruler: ['Measure', '거리 측정'], rulerHint: ['Measure distance and angle between two points', '두 지점 사이의 거리와 각도를 재세요'],
  undo: ['Undo', '실행 취소'], undoHint: ['Undo the last drawing (Ctrl or ⌘ + Z)', '마지막 그리기 취소 (Ctrl 또는 ⌘ + Z)'],
  clear: ['Clear', '지우기'], clearHint: ['Clear drawings for this round', '이번 라운드의 그림 모두 지우기'],
  heat: ['Heatmap', '히트맵'], heatHint: ['Toggle heatmap (H)', '히트맵 켜기 또는 끄기 (H)'],
  heatSettings: ['Heatmap settings', '히트맵 설정'], measure: ['Measure', '측정 기준'], heatWho: ['Players', '대상'],
  positions: ['Player positions', '플레이어 위치'], both: ['Both teams', '양 팀'], allRounds: ['All rounds', '전체 라운드'],
  match: ['Match', '전체 경기'], samples: ['{0} samples', '위치 기록 {0}개'], killCount: ['{0} kills', '{0}킬'],
  deathCount: ['{0} deaths', '{0}데스'], low: ['Low', '낮음'], high: ['High', '높음'],
  heatGuide: ['Warmer colors mark more samples within the current selection. Each cell is 1.9 m wide. Position counts depend on the recording rate.', '선택한 범위에서 색이 따뜻할수록 기록이 많습니다. 한 칸의 너비는 1.9m이며 위치 기록 수는 저장 간격에 따라 달라집니다.'],
  events: ['Events', '킬·이벤트'], eventsHint: ['Find and replay a kill, ability or Spike event', '킬, 스킬 사용, 스파이크 설치 시점으로 이동'],
  key: ['Highlights', '주요 장면'], combat: ['Combat', '교전'], utility: ['Abilities', '스킬'], eventRound: ['Choose a round', '라운드 선택'],
  logHelp: ['Select an event to jump to that moment.', '이벤트를 누르면 해당 시점으로 이동합니다.'],
  noEvents: ['No matching events this round.', '이번 라운드에 해당하는 이벤트가 없습니다.'],
  display: ['Display', '표시 설정'], displayHint: ['Choose what appears on the map', '지도에 표시할 항목 선택'],
  defaults: ['Reset', '기본값'], defaultHint: ['Restore default display settings', '표시 설정을 기본값으로 되돌리기'],
  map: ['Map', '지도'], players: ['Players', '플레이어'], skills: ['Abilities and combat', '스킬·전투'],
  trail: ['Movement trails', '이동 경로'], trailHint: ['How much recent movement to show', '최근 이동 경로를 표시할 시간'],
  none: ['Off', '끄기'], fullRound: ['Entire round', '라운드 전체'],
  more: ['More', '설정·정보'], moreHint: ['Map images, replay details and credits', '맵 이미지, 리플레이 정보, 저작권 안내'],
  panel: ['Replay tools', '리플레이 도구'], close: ['Close', '닫기'], cancel: ['Cancel', '취소'],
  assetTitle: ['Game artwork', '게임 이미지'], assetToggle: ['Load from valorant-api.com', 'valorant-api.com에서 불러오기'],
  assetHelp: ['Your replay stays on this device. The provider can see which public maps and agents are requested. Cached imagery refreshes after 24 hours when online.', '리플레이는 이 기기에서만 처리합니다. 제공 업체는 요청한 맵과 요원을 알 수 있습니다. 캐시한 이미지는 온라인 상태에서 24시간 후 갱신합니다.'],
  off: ['Images off', '이미지 꺼짐'], loading: ['Loading images…', '이미지를 불러오는 중…'], ready: ['Images ready', '이미지 불러오기 완료'],
  partial: ['Some images unavailable', '일부 이미지를 불러오지 못했습니다'], fallback: ['Game artwork unavailable', '게임 이미지를 불러올 수 없습니다'],
  mapSource: ['Current map', '현재 지도'], local: ['Local map', '내 맵 이미지'], minimap: ['Game minimap', '게임 미니맵'],
  inferred: ['Estimated from movement', '이동 경로로 추정한 지도'], world: ['Positions only', '위치만 표시'],
  gameAlignmentHint: ['This minimap has no automatic alignment. Pick two matching locations to align it on this device.', '이 미니맵은 자동으로 맞출 수 없습니다. 지도와 이미지에서 같은 두 지점을 선택하면 이 기기에 맞춤 설정이 저장됩니다.'],
  alignGame: ['Align game minimap', '게임 미니맵 맞추기'], resetGame: ['Reset alignment', '맞춤 설정 초기화'],
  alignmentStorage: ['Could not save the alignment change on this device.', '이 기기에 변경된 맞춤 설정을 저장할 수 없습니다.'],
  orientation: ['Map orientation', '지도 방향'], rotation: ['Rotate map', '지도 회전'], flipX: ['Flip left/right', '좌우 반전'], flipY: ['Flip up/down', '상하 반전'],
  imageTitle: ['Custom map image', '내 맵 이미지'], imageOpen: ['Open PNG, SVG or WebP', 'PNG, SVG, WebP 열기'],
  imageGuide: ['Drop an image onto the map to replace the minimap. It is saved for this map on this device.', '지도 위에 이미지를 놓으면 미니맵을 교체합니다. 이 기기에 해당 맵용으로 저장됩니다.'],
  opacity: ['Opacity', '불투명도'], imageRotate: ['Rotate image 90°', '이미지 90° 회전'],
  align: ['Align map image', '맵 이미지 맞춤'], anchors: ['Reference points', '기준점'], manual: ['Pick on map', '지도에서 선택'],
  alignStart: ['Start alignment', '맞춤 시작'], alignHint: ['Choose two points on the map, then select the same points on the image in order.', '지도에서 두 지점을 고른 다음 이미지에서 같은 지점을 순서대로 선택하세요.'],
  importCal: ['Import JSON', 'JSON 불러오기'], saveCal: ['Export JSON', 'JSON 내보내기'], removeMap: ['Remove saved image', '저장된 이미지 삭제'],
  imagePoint: ['On the image, select {0}', '이미지에서 {0} 선택'], point: ['point {0}', '{0}번 지점'],
  boardPoint: ['Select point {0} of 2 on the map', '지도에서 {0}번째 지점을 선택하세요 (총 2개)'],
  data: ['Replay details', '데이터 정보'], dataTitle: ['Data source and coverage', '데이터 출처 및 범위'],
  reportTitle: ['Extractor results', '데이터 추출 결과'], reportReady: ['Loaded', '불러옴'],
  reportMissing: ['Tool missing', '도구 없음'], reportCheckpoints: ['Checkpoints needed', '체크포인트 필요'],
  reportRejected: ['Extraction failed', '추출 실패'], reportInvalid: ['Invalid data', '잘못된 데이터'],
  reportVersion: ['Unsupported version', '지원하지 않는 버전'],
  reportEngagements: ['Engagements', '교전'], reportAbilities: ['Ability casts', '스킬 사용'],
  reportTargeting: ['Map targeting', '전술 지도 조준'], reportLives: ['Life changes', '생존 상태 변화'],
  reportCarrier: ['Spike carriers', '스파이크 운반자'], reportAttempts: ['Plant and defuse attempts', '설치·해체 시도'],
  reportEffects: ['Active effects', '활성화된 스킬 효과'], reportArmor: ['Shield ownership', '방어구 보유 기록'],
  reportDamage: ['Damage events', '피해 기록'], reportFiring: ['Gunfire and ammo', '사격과 탄약'],
  reportBlinds: ['Blinds', '실명 효과'], reportGround: ['Ground effects', '지면 효과'],
  reportCells: ['Effect cells', '효과 범위 격자'], reportGeometry: ['Ground radii', '지면 효과 반경'],
  saveDemo: ['Download this demo', '현재 데모 내려받기'], foundry: ['Open the Foundry demo', '파운드리 데모 열기'],
  about: ['About vrfview', 'vrfview 정보'], license: ['Viewer code © 2026 vrfview contributors, Apache-2.0. Runtime game art from valorant-api.com belongs to Riot Games and is outside the code license.', '뷰어 코드 © 2026 vrfview 기여자, Apache-2.0. valorant-api.com에서 불러오는 게임 이미지는 Riot Games 소유이며 코드 라이선스에서 제외됩니다.'],
  notice: ['vrfview is an independent fan project using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.', 'vrfview는 Riot Games 소유의 자료를 사용하는 독립 팬 프로젝트입니다. Riot Games는 이 프로젝트를 보증하거나 후원하지 않습니다.'],
  legal: ['Riot Games’ Legal Jibber Jabber policy', 'Riot Games 법적 고지(Legal Jibber Jabber)'],
  codeLicense: ['Apache-2.0 license', 'Apache-2.0 라이선스'], projectNotice: ['Project notices', '저작권 고지'],
  loadouts: ['Buy-end loadouts', '구매 종료 시점 장비'], invalidTime: ['Invalid timestamps', '유효하지 않은 시점'],
  invalidPhaseOrder: ['Out-of-order round phases', '라운드 단계 순서 오류'],
  duplicateBoundaries: ['Duplicate round starts', '중복된 라운드 시작 기록'],
  ambiguousRounds: ['Rounds with conflicting numbers', '라운드 번호가 충돌한 구간'],
  conflictingResults: ['Conflicting round results excluded', '서로 일치하지 않아 제외한 라운드 결과'],
  rejectedResults: ['Round results excluded after verification failed', '검증에 실패해 제외한 라운드 결과'],
  ambiguousCastClock: ['Casts with two possible times', '시점을 하나로 확정할 수 없는 스킬 사용'],
  sparseCastArrays: ['Cast updates without array size', '목록 크기가 없는 스킬 사용 기록'],
  invalidCastArrays: ['Inconsistent cast updates', '형식이 맞지 않는 스킬 사용 기록'],
  invalidInterval: ['Invalid effect times', '스킬 지속 시간 오류'], invalidVector: ['Invalid coordinates', '좌표 오류'],
  malformedEffects: ['Incomplete effects', '불완전한 스킬 기록'], noEffectPosition: ['Effects without locations', '위치가 없는 스킬'],
  preRoundEvent: ['Events before round start', '라운드 시작 전 이벤트'], unplacedAttempts: ['Unmatched interactions', '연결되지 않은 상호작용'],
  unplacedMotion: ['Unmatched movement', '연결되지 않은 이동 기록'], unverifiedLayout: ['Unrecognized events', '형식을 확인할 수 없는 이벤트'],
  legacyDeathLayout: ['Deaths in legacy format', '이전 형식의 사망 기록'],
  ambiguousShotOrigin: ['Shots with uncertain origins', '발사 위치가 불확실한 사격'],
  unverifiedContacts: ['Unverified opening contacts', '확인되지 않은 첫 교전'],
  simultaneousLife: ['Same-tick deaths and revivals with inferred order', '같은 시각의 사망과 부활 순서 추정'],
  unverifiedField: ['Unrecognized field layouts', '형식을 확인할 수 없는 데이터 필드'],
  missingArmor: ['Missing shield values', '방어구 수치 누락'], shooterUnknown: ['Unidentified shooters', '사수 미상'],
  carrierUnknown: ['Unidentified Spike carriers', '스파이크 운반자 미상'], otherIssues: ['See original counters for other records.', '그 밖의 기록은 원본 통계에서 확인하세요.'],
  invalidNumbers: ['Invalid values', '잘못된 값'], duplicateTimes: ['Repeated timestamps', '중복된 시점'],
  parking: ['Off-map samples excluded', '맵 밖의 기록 제외'], unattributed: ['Unidentified player records', '플레이어를 알 수 없는 기록'],
  agentConflict: ['Conflicting agent records', '요원 기록 불일치'],
  ambiguous: ['Conflicting player records', '플레이어 기록 불일치'], teamConflict: ['Conflicting team records', '팀 기록 불일치'],
  unmatched: ['Kills without confirmed damage', '피해 기록을 확인할 수 없는 킬'], defaultSite: ['Default plant sites', '기본값으로 표시한 설치 지점'],
  siteConflict: ['Conflicting plant sites', '설치 지점 불일치'], unknownSite: ['Unknown plant sites', '알 수 없는 설치 지점'],
  ultimateMarkers: ['Server ultimate marks', '서버 궁극기 표시 횟수'], filtered: ['Excluded characters', '제외한 캐릭터'],
  skipped: ['Skipped movement records', '건너뛴 이동 기록'], unplaced: ['Unmatched ability casts', '연결되지 않은 스킬 기록'],
  unplacedArmor: ['Unmatched shield records', '연결되지 않은 방어구 기록'], noRounds: ['No round boundaries', '라운드 구분 없음'],
  source: ['Source', '출처'], build: ['Game version', '게임 버전'], identity: ['Player labels', '플레이어 이름'],
  directNative: ['vrfkit · Native export', 'vrfkit · 자체 내보내기'],
  directParquet: ['vrfkit · Direct Parquet', 'vrfkit · Parquet 직접 변환'],
  enrichedParquet: ['vrfkit · Parquet with reports', 'vrfkit · Parquet 및 추가 분석'],
  directJSONL: ['vrfkit JSONL · Browser import', 'vrfkit JSONL · 브라우저에서 변환'],
  directValplay: ['Valplay · Browser import', 'Valplay · 브라우저에서 변환'],
  pairedValplay: ['Valplay with JSONL fields', 'Valplay 및 JSONL 필드'],
  otherSource: ['Other replay bundle', '기타 리플레이 파일'],
  readinessLayer: ['Ultimate readiness', '궁극기 준비 여부'],
  recordedProjectiles: ['Recorded projectiles', '기록된 투사체'],
  unplayedAwards: ['Rounds awarded without play', '경기 없이 부여된 라운드'],
  estimatedCastTime: ['Estimated ability times', '스킬 사용 시점 추정'],
  moreLayers: ['Other layers in original metadata', '원본 메타데이터의 기타 항목'],
  unreported: ['Not reported', '보고되지 않음'],
  coverageGuide: ['No events means the source was checked. Unavailable means the source or decoder was missing. Not reported means the file gives no status.', '기록 없음은 확인된 이벤트가 없다는 뜻입니다. 정보 없음은 원본 데이터나 변환 도구가 없는 경우입니다. 보고되지 않음은 파일에 해당 항목의 상태가 없는 경우입니다.'],
  chinaBuild: ['{0} (China)', '{0} (중국)'],
  anonymous: ['Anonymous', '익명'], private: ['Original labels', '원본 이름'], movement: ['Movement', '이동 기록'],
  originalTimes: ['Source timestamps', '원본 기록 시점'], teams: ['Teams', '팀'], actorMotion: ['Moving objects', '오브젝트 이동'],
  synthetic: ['Fictional drill', '가상 연습 경기'], syntheticHelp: ['All players, movements and events in this demo are fictional.', '이 데모의 플레이어, 이동 경로, 이벤트는 모두 가상입니다.'],
  dataGuide: ['Without a map image, movement traces suggest the layout. Dashed circles mark an estimated radius or location only. A dash on a player card means the value is unknown.', '맵 이미지가 없으면 이동 경로로 지형을 추정합니다. 점선 원은 추정 반경이나 위치만 표시합니다. 플레이어 카드의 대시는 값을 알 수 없다는 뜻입니다.'],
  layers: ['Recorded data', '기록된 항목'], diagnostics: ['Data quality', '데이터 품질'], raw: ['Original metadata and counters', '원본 메타데이터와 통계'],
  present: ['Recorded', '기록 있음'], empty: ['No events', '기록 없음'], unavailable: ['Unavailable', '정보 없음'],
  limited: ['Partial', '일부 기록'], noProblems: ['No issues reported', '보고된 문제 없음'],
  touchHelp: ['Tap Play. Choose a round or tap a player to follow them. Use + and − to zoom, then Fit map to reset.', '재생을 누르세요. 라운드를 고르거나 플레이어를 눌러 추적할 수 있습니다. +와 −로 확대·축소하고 전체 보기로 돌아갈 수 있습니다.'],
  guide: ['Read the map', '지도 읽는 법'], gettingStarted: ['Press Space to play. Pick a round or click a player to follow their view.', 'Space를 눌러 재생하세요. 원하는 라운드를 고르거나 플레이어를 클릭해 추적할 수 있습니다.'],
  legendTeams: ['Coral marks attackers, teal marks defenders. The number on a card is its follow key.', '산호색은 공격팀, 청록색은 수비팀입니다. 카드의 숫자 키로 추적할 수 있습니다.'],
  legendCone: ['The cone shows aim direction. It does not account for walls.', '부채꼴은 바라보는 방향입니다. 벽에 가려지는 범위는 반영하지 않습니다.'],
  legendSmoke: ['An arc shows time left. Dashed areas use reference sizes. A small hollow ring marks a position with unknown radius.', '원호는 남은 시간을 나타냅니다. 점선 영역은 추정 범위이며, 반경을 모르면 작은 원으로 위치만 표시합니다.'],
  legendSpike: ['Gold counts down to detonation. Teal shows recorded defuse progress. A dashed ring marks an attempt with unknown progress.', '금색 원은 폭발까지 남은 시간, 청록색 원은 기록된 해체 진행률입니다. 진행률을 알 수 없으면 점선으로 표시합니다.'],
  legendKill: ['Click a faded portrait or a kill to replay the engagement. HS means headshot.', '흐린 초상화나 킬을 누르면 교전 장면으로 이동합니다. HS는 헤드샷입니다.'],
  legendBadges: ['First marks the opening kill. A trade eliminates a teammate’s killer within 5 seconds. 1vX marks the last survivor.', '선취킬은 첫 처치입니다. 아군을 처치한 적을 5초 안에 잡으면 트레이드, 마지막 생존자는 1대다로 표시합니다.'],
  legendBuy: ['Loadout is the value of recorded equipment at current prices. A dash means incomplete evidence.', '장비 가치는 기록된 장비의 현재 상점 가격 합계입니다. 기록이 부족하면 대시로 표시합니다.'],
  legendCombat: ['Yellow streaks show shot direction. A white halo indicates blindness.', '짧은 노란 선은 발사 방향, 플레이어 주변의 흰빛은 실명 상태를 나타냅니다.'],
  legendStats: ['Cards show health, shields, credits and kills / deaths / assists. A dash means unknown.', '카드에는 체력, 방어구, 크레드와 킬 / 데스 / 어시스트가 표시됩니다. 대시는 기록이 없다는 뜻입니다.'],
  shortcuts: ['Keyboard shortcuts', '단축키'], shortcutPlay: ['Play or pause', '재생 또는 일시정지'],
  shortcutStep: ['Step one position sample', '이전·다음 위치 기록'], shortcutJump: ['Jump 5 seconds', '5초 이동'],
  shortcutRound: ['Previous or next round', '이전 또는 다음 라운드'], shortcutFollow: ['Follow a player', '플레이어 추적'],
  shortcutReset: ['Fit map', '지도 전체 보기'], shortcutHeat: ['Toggle heatmap', '히트맵 켜기 또는 끄기'],
  shortcutUndo: ['Undo drawing', '그리기 실행 취소'], shortcutClose: ['Close or cancel', '닫기 또는 취소'],
  shortcutHelp: ['Show help', '도움말 열기'], cameraGuide: ['Drag to pan, scroll to zoom and double-click to reset.', '드래그로 이동하고 휠로 확대하거나 축소하세요. 더블 클릭하면 전체 지도로 돌아갑니다.'],
  dropFiles: ['Drop a .vrf file, replay files or a map image here', '.vrf 파일, 리플레이 파일 또는 맵 이미지를 여기에 놓으세요'],
  reading: ['Reading replay on this device…', '이 기기에서 리플레이를 읽는 중…'],
  readingRows: ['Reading {0} rows…', '{0}개 행을 읽는 중…'], opening: ['Opening replay…', '리플레이를 여는 중…'],
  loaded: ['Replay loaded · Players {0} · Rounds {1}', '리플레이 불러오기 완료 · {0}명 · {1}라운드'],
  partialLoaded: ['Partial import. See More → Replay details for data coverage.', '일부 기록만 불러왔습니다. 설정·정보 → 데이터 정보에서 기록 범위를 확인하세요.'],
  imageLoaded: ['Image opened. Choose More → Custom map image → Start alignment.', '이미지를 열었습니다. 설정·정보 → 내 맵 이미지 → 맞춤 시작을 선택하세요.'],
  storageError: ['Storage unavailable. The image will only last for this session.', '저장할 수 없어 현재 세션에서만 이미지를 사용합니다.'],
  mapUnknown: ['Map name unknown. Alignment only lasts for this session.', '맵 이름이 없어 현재 세션에서만 맞춤 설정을 사용합니다.'],
  multipleMaps: ['Multiple maps · automatic alignment off', '여러 맵이 감지되어 자동 맞춤을 껐습니다'],
  aligned: ['Alignment applied.', '맵 이미지 맞춤 설정을 적용했습니다.'], alignedSaved: ['Map image aligned.', '맵 이미지를 맞췄습니다.'],
  pointError: ['Choose two different points on each surface.', '지도와 이미지에서 각각 서로 다른 두 지점을 선택하세요.'],
  error: ['Could not read this file. Check the file type and try again.', '파일을 읽을 수 없습니다. 파일 형식을 확인하고 다시 시도하세요.'],
  serverError: ['Replay unavailable on this server ({0}).', '이 서버에서 리플레이를 찾을 수 없습니다 ({0}).'],
  workerError: ['Unable to open replay. Check the file type and available memory.', '리플레이를 열 수 없습니다. 파일 형식과 남은 메모리를 확인하세요.'],
  bundleError: ['Invalid vrfview v1 bundle. Check the file or export it again.', '올바른 vrfview v1 리플레이가 아닙니다. 파일을 확인하거나 다시 내보내세요.'],
  imageError: ['Choose a valid PNG, SVG or WebP image.', '올바른 PNG, SVG 또는 WebP 이미지를 선택하세요.'],
  noImage: ['Open a local image before importing alignment.', '맞춤 설정을 불러오기 전에 내 맵 이미지를 여세요.'],
  alignmentError: ['Invalid map alignment. Check the JSON file and both reference points.', '맵 이미지를 맞출 수 없습니다. JSON 파일과 두 기준점을 확인하세요.'],
  gzipError: ['This browser cannot open gzip files.', '이 브라우저에서는 gzip 파일을 열 수 없습니다.'],
  fileReadError: ['Cannot access this file. Choose it again from a local folder.', '파일에 접근할 수 없습니다. 이 기기에 저장된 파일을 다시 선택하세요.'],
  jsonError: ['Cannot read replay JSON. Check the file and gzip stream.', '리플레이 JSON을 읽을 수 없습니다. 파일과 압축 상태를 확인하세요.'],
  invalidLine: ['Invalid JSON at line {0}.', '{0}번째 줄의 JSON 형식이 올바르지 않습니다.'],
  objectLine: ['Expected an object at line {0}.', '{0}번째 줄에 JSON 객체가 필요합니다.'],
  emptyTable: ['The replay table is empty.', '리플레이 표에 기록이 없습니다.'],
  movementError: ['Include movement with time, character, position, yaw and pitch.', '시간, 캐릭터, 위치, 시선 방향이 포함된 이동 기록이 필요합니다.'],
  filesError: ['Select one .vrf file, one replay bundle or a set of tables.', '.vrf 파일 하나, 리플레이 번들 하나 또는 표 파일 묶음을 선택하세요.'],
  manifestError: ['Expected a manifest object.', '매니페스트는 JSON 객체여야 합니다.'],
  ndjsonError: ['Select events.ndjson and movement.ndjson together.', 'events.ndjson과 movement.ndjson을 함께 선택하세요.'],
  schemaError: ['Expected a vrfkit.parquet-jsonl v1 schema header.', 'vrfkit.parquet-jsonl v1 형식의 헤더가 필요합니다.'],
  rowError: ['Invalid JSONL row format.', 'JSONL 행 형식이 올바르지 않습니다.'],
  countError: ['JSONL row count does not match its header.', 'JSONL 행 개수가 헤더에 적힌 값과 다릅니다.'],
  registryError: ['Use net_guids.jsonl and the valplay manifest from the same export.', '같은 내보내기에서 생성한 net_guids.jsonl과 valplay의 manifest.json을 선택하세요.'],
  fieldCompanionError: ['Select full fields.jsonl and net_guids.jsonl tables from the same export as the Valplay files.', 'Valplay 파일과 같은 내보내기에서 모든 열을 포함한 fields.jsonl과 net_guids.jsonl을 선택하세요.'],
  urlError: ['Use a replay URL on this server.', '이 서버에 있는 리플레이 주소를 사용하세요.'],
  // R9 coaching-ux
  chooseMapTarget: ['Choose a map action', '지도에서 할 작업 선택'],
  firstInCell: ['First record in cell', '이 칸의 첫 기록'],
  chooseAnother: ['Choose another file', '다른 파일 선택'],
  lastStep: ['Last step · {0}', '마지막 단계 · {0}'],
  singleKeys: ['Enable single-key shortcuts', '단일 키 단축키 사용'],
  shortcutSpeed: ['Slower / faster', '재생 속도 낮추기 / 높이기'],
  recordedHere: ['Observed', '관측됨'],
  noRecordsHere: ['No records', '기록 없음'],
  utilityAreas: ['Measured areas', '실측 범위'],
  openEnriched: ['Open enriched bundle', '추가 분석 번들 열기'],
  enrichedGuide: ['Direct imports and native CLI exports use the main stream. For additional reports, use a checkpoint / Parquet export with trusted tools (--tools). Add --review for optional evidence. Some reports may be missing.',
    '직접 열기와 기본 CLI 내보내기는 주 데이터만 사용합니다. 추가 보고서가 필요하면 체크포인트가 포함된 Parquet 내보내기와 신뢰할 수 있는 도구(--tools)를 사용하세요. 선택 증거를 포함하려면 --review를 추가하세요. 일부 보고서는 없을 수 있습니다.'],
  artEnabled: ['Online game artwork is on.', '온라인 게임 이미지 사용 중입니다.'],
  artDisabled: ['Online game artwork is off.', '온라인 게임 이미지가 꺼져 있습니다.'],
  switchWarning: ['Opening the new file clears all drawings and bookmarks. Players are never matched between files.',
    '새 파일을 열면 모든 그림과 북마크가 지워집니다. 파일 간에 플레이어를 연결하지 않습니다.'],
  verifyRound: ['Check the match yourself. The viewer cannot verify a match from the round or time.',
    '같은 경기인지 직접 확인하세요. 라운드나 시간만으로 같은 경기인지 확인할 수 없습니다.'],
  resumeHere: ['Resume at R{0} + {1}', '{0}라운드 + {1}에서 계속'],
  startFile: ['Open at start', '처음부터 열기'],
  invalidResume: ['This round or offset is outside the new recording.', '이 라운드 또는 시점이 새 기록의 범위를 벗어납니다.'],
  pickBundle: ['Choose local bundle', '로컬 번들 선택'],
  checking: ['Checking replay data…', '리플레이 데이터 확인 중…'],
  chooseAgain: ['Choose again', '다시 선택'],
} as const satisfies Record<string, Pair>

export const displayOptions = {
  image: [['Minimap image', '미니맵 이미지'], ['Use the game map or your saved image.', '게임 지도 또는 저장한 맵 이미지를 표시합니다.']],
  callouts: [['Map callouts', '지역 이름'], ['Show the in-game names of areas and sites.', '게임에서 쓰는 지역과 지점 이름을 표시합니다.']],
  corridors: [['Estimated map', '추정 지도'], ['Use player paths when no image is available.', '이미지가 없을 때 이동 경로로 지도를 그립니다.']],
  markers: [['Sites and spawns', '설치 지점과 시작 위치'], ['Mark observed locations on estimated maps.', '추정 지도에 기록된 지점과 시작 위치를 표시합니다.']],
  grid: [['Grid', '격자'], ['Add a distance grid behind the map.', '지도 배경에 거리 격자를 표시합니다.']],
  drawings: [['Drawings', '그림'], ['Show notes drawn in the current round.', '이번 라운드에 그린 내용을 표시합니다.']],
  players: [['Players', '플레이어'], ['Show team rings and portraits.', '팀 색상과 요원 초상화를 표시합니다.']],
  labels: [['Agent names', '요원 이름'], ['Label players when there is room.', '공간이 있을 때 플레이어 옆에 이름을 표시합니다.']],
  cones: [['View direction', '시야 방향'], ['Show where each player is looking.', '플레이어가 바라보는 방향을 표시합니다.']],
  health: [['Health and armor', '체력과 방어구'], ['Draw status rings around players.', '플레이어 주위에 남은 수치를 표시합니다.']],
  guns: [['Weapon names', '무기 이름'], ['Label the equipped weapon on the map.', '현재 장착한 무기를 지도에 표시합니다.']],
  height: [['Elevation arrows', '높낮이 화살표'], ['Compare height to the middle of the map.', '지도의 중간 높이와 비교해 표시합니다.']],
  dead: [['Death locations', '사망 지점'], ['Keep a marker where each player died.', '플레이어가 사망한 위치를 남깁니다.']],
  smoke: [['Smokes', '연막'], ['Show smoke areas and remaining time.', '연막 범위와 남은 시간을 표시합니다.']],
  wall: [['Walls', '장벽'], ['Trace walls as they appear.', '장벽이 펼쳐지는 경로를 표시합니다.']],
  ground: [['Area effects', '범위 스킬'], ['Show active areas such as fire or slows.', '화염이나 둔화 효과가 적용된 범위를 표시합니다.']],
  cells: [['Ground coverage', '지면 효과 범위'], ['Show detailed patches where recorded.', '기록이 있을 때 세부 범위를 표시합니다.']],
  trap: [['Traps', '함정'], ['Show deployed traps.', '설치한 함정을 표시합니다.']],
  blind: [['Flashes', '섬광'], ['Highlight players while blinded.', '실명 상태인 플레이어를 강조합니다.']],
  ability: [['Ability icons', '스킬 아이콘'], ['Identify casts, active abilities and ultimates.', '사용한 스킬과 활성화된 궁극기를 표시합니다.']],
  targeting: [['Map targeting', '전술 지도 조준'], ['Follow the cursor and see selected points for smokes and ultimates.', '연막과 궁극기를 조준할 때 커서와 선택한 지점을 표시합니다.']],
  summon: [['Deployables and drones', '설치물과 드론'], ['Track teleport anchors, bots, scouts, cameras and decoys.', '순간이동 앵커, 봇, 정찰 드론, 카메라와 분신의 위치를 표시합니다.']],
  shots: [['Shots', '사격'], ['Show recorded shot directions and pellet spread.', '기록된 발사 방향과 산탄이 퍼지는 범위를 표시합니다.']],
  damage: [['Damage', '피해량'], ['Show damage numbers on hit.', '적중 시 피해량을 표시합니다.']],
  kills: [['Kill lines', '킬 연결선'], ['Connect the killer and victim briefly.', '처치한 플레이어와 사망 위치를 잠시 잇습니다.']],
  spike: [['Spike and timer', '스파이크와 타이머'], ['Show the carrier, plant and countdown.', '운반자, 설치 위치, 남은 시간을 표시합니다.']],
} as const satisfies Record<string, [Pair, Pair]>

export type MessageKey = keyof typeof messages
export type InlineValue = number | string
export type Notice = { key: MessageKey, values: InlineValue[] }
export const localized = (pair: Pair, lang = language) => pair[lang === 'ko' ? 1 : 0]
export const format = (lang: Language, key: MessageKey, ...values: InlineValue[]) =>
  localized(messages[key], lang).replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)] ?? ''))
export const t = (key: MessageKey, ...values: InlineValue[]) => format(language, key, ...values)
export const number = (value: number) => value.toLocaleString(locales[language])
export const phaseName = (phase: Frame['phase']) => localized(phases[phase])
export const outcomeName = (outcome: NonNullable<ReplayEvent['outcome']>) => localized(outcomes[outcome])
export function roundResult(round: Round) {
  const key = round.result
  return key && Object.hasOwn(results, key) ? localized(results[key as keyof typeof results]) : t('resultUnknown')
}
export function playerLabel(label: string, redacted: boolean) {
  const generated = redacted && /^(Player|Actor) (\d+)$/.exec(label)
  return generated ? t(generated[1] === 'Player' ? 'player' : 'track', generated[2]) : label
}

/** Send message keys through the worker so a language change during an import is honored. */
export class ViewerError extends Error {
  readonly notice: Notice
  constructor(key: MessageKey, ...values: InlineValue[]) {
    super(format('en', key, ...values))
    this.notice = { key, values }
  }
}
export function errorNotice(reason: unknown): Notice {
  if (reason instanceof ViewerError) return reason.notice
  if (reason instanceof DOMException && reason.name === 'NotReadableError') return { key: 'fileReadError', values: [] }
  if (reason instanceof Error && reason.message.startsWith('Invalid vrfview v1 bundle')) return { key: 'bundleError', values: [] }
  return { key: 'error', values: [] }
}

export function translatePage() {
  document.documentElement.lang = language
  for (const [attr, target] of [['data-i18n', 'text'], ['data-title', 'title'], ['data-label', 'aria-label']] as const) {
    for (const node of document.querySelectorAll<HTMLElement>('[' + attr + ']')) {
      const key = node.getAttribute(attr) as MessageKey
      if (target === 'text') node.textContent = t(key)
      else {
        node.setAttribute(target, t(key))
        if (target === 'title' && node.matches('button') && !node.textContent?.trim() && !node.hasAttribute('data-label')) {
          node.setAttribute('aria-label', t(key))
        }
      }
    }
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-i18n]:not([data-title]), button:not([data-title]):has(> span[data-i18n])')) {
    button.title = button.textContent?.trim() ?? ''
  }
}
