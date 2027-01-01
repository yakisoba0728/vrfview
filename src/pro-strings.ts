import { localized } from './i18n.js'

const messages = {
  sight: ['Vision Cones', '시야각'],
  scope: ['Show vision for', '시야 표시 대상'],
  selected: ['Selected', '선택한 플레이어'],
  selectHint: ['Select a player on the map or scoreboard.', '지도나 스코어보드에서 플레이어를 선택하세요.'],
  attack: ['Attack', '공격'], defend: ['Defense', '수비'], all: ['All Alive', '생존자 전체'],
  sightHint: ['Approximate 103° view clipped by recorded smoke and walls. Map terrain is excluded.',
    '약 103°의 시야에 기록된 연막과 장벽을 반영합니다. 지도 지형은 제외됩니다.'],
  rings: ['Sound Rings', '사운드 링'],
  ringsHint: ['Estimated sound ranges and spike pulses. No audio analysis.',
    '소리 범위와 스파이크 신호를 추정해 표시합니다. 오디오는 분석하지 않습니다.'],
  height: ['Elevation', '높낮이'], heightHint: ['Height relative to map median', '맵 높이 중앙값 기준 고도'],
  score: ['Scoreboard', '스코어보드'], scoreHint: ['Match totals at the playhead', '재생 시점까지의 경기 누적 기록'],
  player: ['Player', '플레이어'], alive: ['Alive', '생존'], unknown: ['Unknown', '미확인'],
  kda: ['Kills / deaths / assists', '킬 / 사망 / 어시스트'],
  adr: ['Damage per round including this round', '현재 라운드를 포함한 라운드당 피해량'],
  fb: ['First bloods', '선취 킬'], pd: ['Plants / defuses', '설치 / 해체'],
  hits: ['VALORANT HS% · head hits / hits with recorded region', '발로란트 HS% · 헤드샷 명중 / 부위가 기록된 명중'],
  kills: ['CS2 HS% · headshot kills / kills', 'CS2 HS% · 헤드샷 킬 / 전체 킬'],
  gear: ['Weapon / shield', '무기 / 보호막'],
  vod: ['VOD Sync', 'VOD 동기화'], pick: ['Open local video', '로컬 영상 열기'],
  local: ['Drop an MP4 or WebM here. Video stays on this device.', 'MP4 또는 WebM을 놓으세요. 영상은 이 기기에서만 재생됩니다.'],
  calibrate: ['Seek both views to the same moment, then sync.', '지도와 영상을 같은 시점으로 맞춘 후 동기화하세요.'],
  sync: ['Sync to Playhead', '재생 시점에 동기화'], unlock: ['Unlock', '동기화 해제'],
  locked: ['Locked', '동기화됨'], clear: ['Clear video', '영상 닫기'],
  error: ['Cannot play this file. Choose a supported MP4 or WebM.', '재생할 수 없습니다. 지원되는 MP4 또는 WebM을 선택하세요.'],
  outside: ['Outside video range', '영상 범위 밖'], nudge: ['Adjust offset', '시간차 조절'],
  blocked: ['Press play in the video to resume.', '영상의 재생 버튼을 눌러 계속하세요.'],
  seconds: ['s', '초'],
} as const

export type ProKey = keyof typeof messages
export const label = (key: ProKey) => localized(messages[key])
