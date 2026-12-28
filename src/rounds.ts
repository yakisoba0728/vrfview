import type { Round, Team } from './model.js'

export type RoundInfo = {
  score: Record<Team, number>
  divider?: 'halftime' | 'overtime' | 'switch'
  opener: boolean
  confirmedAt?: number
}

export const scoreOnly = (r: Round) => r.scoreAward || r.result === 'surrendered' || r.hasPlayedResult === false

/** Overtime requires two complete, equally long halves with a tied score. */
export function roundInfo(rounds: Round[], resets?: ReadonlySet<number>): RoundInfo[] {
  const score = { Red: 0, Blue: 0 }
  const base = rounds[0]?.sourceBase ?? 0
  let complete = true
  let firstSwap: number | undefined, overtime = false
  const info: RoundInfo[] = []
  for (const [i, r] of rounds.entries()) {
    const last = rounds[i - 1]
    const swap = i > 0 && last.attack && r.attack && last.attack !== r.attack
    let divider: RoundInfo['divider']
    if (r.sourceNumber !== i + base || last && last.end !== r.start || scoreOnly(r) || overtime && !swap) complete = false
    if (!complete) overtime = false
    if (swap && !overtime) {
      if (complete && i > 1 && firstSwap === undefined) {
        firstSwap = i
        divider = resets?.has(r.start) ? 'halftime' : 'switch'
      } else if (complete && firstSwap && i === firstSwap * 2 && score.Red === score.Blue && score.Red + score.Blue === i) {
        overtime = true
        divider = 'overtime'
        // A later tied pair of halves can corroborate the first switch only once revealed.
        const half = info[firstSwap]
        if (!half.opener) Object.assign(half, { divider: 'halftime', opener: true, confirmedAt: i })
      } else {
        complete = false
        divider = 'switch'
      }
    }
    const opener = i === 0 && complete || divider === 'halftime'
    if (r.winner) score[r.winner]++
    if (!r.attack || !r.winner) complete = false
    info.push({ score: { ...score }, divider, opener })
  }
  return info
}
