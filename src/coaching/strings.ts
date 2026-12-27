import type { Language } from '../i18n.js'
import type { CoachingSnapshot } from './index.js'
import type { HeatMode } from './heat.js'

export const coachingMessages = {
  review: ['Review', '경기 분석'],
  chooseRounds: ['Choose rounds', '라운드 선택'],
  currentRound: ['Current round', '현재 라운드'],
  reviewAllRounds: ['All rounds', '전체 라운드'],
  clearFilters: ['Clear filters', '필터 초기화'],
  applyFilters: ['Apply filters', '필터 적용'],
  eligibleRounds: ['{0} of {1} eligible rounds', '집계 가능한 라운드 {1}개 중 {0}개'],
  partialTeams: ['Some team assignments are unknown.', '일부 플레이어의 소속 팀을 알 수 없습니다.'],
  omittedRounds: ['{0} rounds omitted due to missing records', '기록이 부족한 라운드 {0}개 제외'],
  completeRounds: ['{0} rounds selected · Complete records for {1}', '{0}개 라운드 선택 · 기록이 완전한 라운드 {1}개'],
  selectedRounds: ['{0} rounds selected', '{0}개 라운드 선택'],
  pinComparison: ['Pin as A', '비교 기준 A로 설정'],
  compareMatch: ['Compare with another match', '다른 경기와 비교'],
  clearComparison: ['Clear comparison', '비교 기준 지우기'],
  noMatchingRounds: ['No rounds match these filters.', '조건에 맞는 라운드가 없습니다.'],
  incomparable: ['Different measurement methods · Difference unavailable', '집계 기준이 달라 차이를 표시할 수 없습니다.'],
  reviewAttack: ['Attack', '공격'],
  reviewDefense: ['Defense', '수비'],
  first: ['Opening kill locations', '선취킬 위치'],
  firstloss: ['Opening death locations', '첫 사망 위치'],
  shooterPosition: ['Shooter position', '사격한 플레이어의 위치'],
  victimPosition: ['Victim position', '사망한 플레이어의 위치'],
  eventLocation: ['Event location · Player position unavailable', '이벤트 발생 위치 · 플레이어 위치 미상'],
  plants: ['Spike plant locations', '스파이크 설치 위치'],
  placements: ['Utility placements', '스킬 전개 위치'],
  coverage: ['Recorded coverage', '기록된 효과 범위'],
  coveredCell: ['{0} rounds covered this cell', '이 칸에 효과가 기록된 라운드 {0}개'],
  density: ['Colors show density within this selection.', '색은 선택한 범위 안에서의 상대적인 밀도를 나타냅니다.'],
  areaUnknown: ['Only locations were recorded. The area is unknown.', '위치만 기록되어 효과 범위를 알 수 없습니다.'],
  offGrid: ['Some locations fall outside the grid.', '격자 밖에 있는 일부 위치는 표시되지 않습니다.'],
  missingPosition: ['Missing positions · {0}', '위치 미상 · {0}개'],
  absentEvent: ['Rounds without an event · {0}', '이벤트가 없는 라운드 · {0}개'],
  missingGeometry: ['Missing geometry · {0}', '효과 범위 미상 · {0}개'],
  reviewPositions: ['Recorded positions', '기록된 위치'],
  reviewKills: ['Kill locations', '처치 위치'],
  reviewDeaths: ['Death locations', '사망 위치'],
  reviewObservations: ['Recorded observations · {0}', '관측 기록 · {0}개'],
  economyReview: ['Economy and streaks', '경제 상황과 연승·연패'],
  equipmentGap: ['Equipment value gap', '장비 가치 차이'],
  currentPrices: ['Estimated at current shop prices', '현재 상점 가격 기준 추정치'],
  missingPrices: ['Prices unavailable · Showing recorded credits', '가격 정보가 없어 기록된 크레드만 표시합니다.'],
  winStreak: ['{0} wins in a row', '{0}연승'],
  lossStreak: ['{0} losses in a row', '{0}연패'],
  heldPoints: ['Points held at buy end', '구매 단계 종료 시 보유 포인트'],
  lastRecorded: ['Last recorded at {0}', '마지막 기록 시점 {0}'],
  useTimeUnknown: ['Use time unknown', '사용 시점 미상'],
  fightReview: ['Review this fight', '이 교전 분석'],
  facingDirection: ['Facing direction', '바라보는 방향'],
  sightlineGuide: ['Sightline guide · Cover is unknown', '시선 안내선 · 엄폐물은 반영되지 않습니다.'],
  visibilityUnknown: ['Actual visibility is unknown.', '실제로 상대가 보였는지는 알 수 없습니다.'],
  betweenPositions: ['Between recorded positions', '두 지점 사이의 위치를 보간해 표시'],
  tradeWindow: ['Trade window · 5 seconds', '트레이드 기준 시간 · 5초'],
  replyAfter: ['Reply after {0} ms', '{0}밀리초 후 트레이드'],
  tradeDerived: ['Derived from kill times', '처치 시각을 바탕으로 계산'],
  noReply: ['No confirmed reply', '확인된 트레이드 없음'],
  missingObservationWindow: ['Incomplete observation window', '관측 시간이 부족합니다.'],
} as const satisfies Record<string, readonly [string, string]>

export type CoachingKey = keyof typeof coachingMessages
export function coachingText(lang: Language, key: CoachingKey, ...values: (string | number)[]) {
  return coachingMessages[key][lang === 'ko' ? 1 : 0].replace(/\{(\d+)\}/g, (_, i) => String(values[i] ?? ''))
}

const labels: Record<HeatMode, CoachingKey> = { positions: 'reviewPositions', kills: 'reviewKills',
  deaths: 'reviewDeaths', first: 'first', firstloss: 'firstloss', plants: 'plants', placements: 'placements', coverage: 'coverage' }

export function coachingCaption(lang: Language, { scope }: CoachingSnapshot) {
  const side = scope.side && coachingText(lang, scope.side === 'attack' ? 'reviewAttack' : 'reviewDefense')
  return [side, scope.selected ? coachingText(lang, 'selectedRounds', scope.selected) : coachingText(lang, 'noMatchingRounds'),
    scope.unknown && coachingText(lang, 'omittedRounds', scope.unknown),
    scope.partial && coachingText(lang, 'partialTeams')].filter(Boolean).join(' · ')
}

export function coachingAria(lang: Language, snapshot: CoachingSnapshot) {
  const { grid } = snapshot
  const t = (key: CoachingKey, n?: number) => coachingText(lang, key, n?.toLocaleString(lang) ?? '')
  return [coachingCaption(lang, snapshot), t(labels[grid.mode]), t('reviewObservations', grid.observations),
    grid.missingPosition && t('missingPosition', grid.missingPosition),
    grid.missingGeometry && t('missingGeometry', grid.missingGeometry), grid.offGrid && t('offGrid'),
    grid.eventLocations && t('eventLocation'), grid.interpolated && t('betweenPositions'),
    grid.mode !== 'coverage' && t('density')].filter(Boolean).join(' · ')
}
