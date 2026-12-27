import type { Round, Team } from './model.js'

export type RoundInfo = {
  score: Record<Team, number>
  divider?: 'halftime' | 'overtime' | 'switch'
  opener: boolean
}

export const scoreOnly = (r: Round) => r.scoreAward || r.result === 'surrendered' || r.hasPlayedResult === false

/** Overtime requires two complete, equally long halves with a tied score. */
export function roundInfo(rounds: Round[]): RoundInfo[] {
  const score = { Red: 0, Blue: 0 }
  const base = rounds[0]?.sourceBase ?? 0
  let complete = true
  let firstSwap: number | undefined, overtime = false
  return rounds.map((r, i) => {
    const last = rounds[i - 1]
    const swap = i > 0 && last.attack && r.attack && last.attack !== r.attack
    let divider: RoundInfo['divider']
    if (r.sourceNumber !== i + base || last && last.end !== r.start) complete = false
    if (!complete) overtime = false
    if (swap && !overtime) {
      if (complete && firstSwap === undefined) {
        firstSwap = i
        divider = 'halftime'
      } else if (complete && firstSwap && i === firstSwap * 2 && score.Red === score.Blue && score.Red + score.Blue === i) {
        overtime = true
        divider = 'overtime'
      } else {
        complete = false
        divider = 'switch'
      }
    }
    const opener = i === 0 && complete || divider === 'halftime'
    if (r.winner) score[r.winner]++
    if (!r.attack || !r.winner || scoreOnly(r)) complete = false
    return { score: { ...score }, divider, opener }
  })
}
