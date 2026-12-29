import { localized, t } from '../i18n.js'
import type { Failure, Phase, Status } from './types.js'

export const rawMessages = {
  loading: ['Loading the local replay decoder…', '이 기기에서 사용할 리플레이 디코더를 불러오는 중입니다…'],
  decode: ['Preparing the two passes…', '두 단계의 분석을 준비하는 중입니다…'],
  evidence: ['Pass 1 of 2 · Round data · {0}%', '1/2단계 · 라운드 정보 · {0}%'],
  motion: ['Pass 2 of 2 · Movement · {0}%', '2/2단계 · 이동 기록 · {0}%'],
  build: ['Assembling the replay…', '리플레이 구성 중…'],
  handoff: ['Transferring the replay for checks…', '검증을 위해 리플레이 전송 중…'],
  validate: ['Validating the replay…', '리플레이 검증 중…'],
  3: ['The .vrf file is incomplete or has an invalid format.', '.vrf 파일의 내용이 일부 없거나 형식이 올바르지 않습니다.'],
  4: ['This replay version is unsupported.', '이 버전의 리플레이는 지원하지 않습니다.'],
  5: ['Encrypted replays are unsupported.', '암호화된 리플레이는 지원하지 않습니다.'],
  6: ['The replay data could not be decoded consistently.', '리플레이 기록이 서로 맞지 않거나 해석할 수 없습니다.'],
  7: ['Player records could not be matched.', '플레이어 기록을 연결할 수 없습니다.'],
  8: ['No usable player movement was found.', '재생할 수 있는 플레이어 이동 기록이 없습니다.'],
  9: ['Replay times or round boundaries are inconsistent.', '리플레이 시간이나 라운드 구간이 서로 맞지 않습니다.'],
  10: ['This replay exceeds the browser import limits for memory or data volume.', '이 리플레이는 브라우저에서 처리할 수 있는 메모리 또는 데이터 한도를 넘습니다.'],
  11: ['Too many movement updates arrived out of order for browser import.', '시간 순서가 뒤바뀐 이동 기록이 너무 많아 브라우저에서 열 수 없습니다.'],
  12: ['The converted replay exceeds the 32 MiB browser limit.', '변환된 리플레이가 브라우저의 32 MiB 한도를 넘습니다.'],
  13: ['Player privacy checks failed. The replay was not opened.', '플레이어 정보 보호 검사를 통과하지 못해 리플레이를 열지 않았습니다.'],
  14: ['The replay worker stopped. Try opening the file again.', '리플레이 처리 작업이 중단되었습니다. 파일을 다시 열어 보세요.'],
  15: ['The converted replay failed validation.', '변환된 리플레이가 유효성 검사를 통과하지 못했습니다.'],
  trap: ['The decoder stopped unexpectedly. The replay was not opened.', '디코더가 예기치 않게 중단되어 리플레이를 열지 못했습니다.'],
} as const

export function failure(code: Failure): Status {
  const text = () => {
    switch (code) {
      case 1: return t('rawSize')
      case 2: return t('rawRead')
      case 'gzip': return t('rawSelection')
      case 'unsupported': return t('rawUnsupported')
      case 'module': return t('rawModule')
      case 'worker': return localized(rawMessages[14])
      case 'invalid': return localized(rawMessages[15])
      default: return localized(rawMessages[code])
    }
  }
  return { stage: 'error', text, cli: [1, 10, 11, 12, 14, 'module', 'unsupported', 'trap', 'worker'].includes(code) }
}

export function progress(phase: Phase, done: number, total: number): Status {
  if (phase === 3) return { stage: 'decode', phase, text: () => localized(rawMessages.build) }
  const percent = Math.floor(100 * done / total)
  return { stage: 'decode', phase, percent, text: () =>
    localized(phase === 1 ? rawMessages.evidence : rawMessages.motion).replace('{0}', String(percent)) }
}
