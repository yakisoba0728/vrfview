import type { Round, Team } from './model.js'

export type RoundInfo = {
  score: Record<Team, number>
  divider?: 'halftime' | 'overtime' | 'switch'
  opener: boolean
}

/** Scores after each round. Identify extra time only after two equal, tied halves.
 * A switch on a partial recording is evidence of a side change alone. */
export function roundInfo(rounds: Round[]): RoundInfo[] {
  const score = { Red: 0, Blue: 0 }
  let complete = (rounds[0]?.sourceNumber ?? 0) <= 1
  let firstSwap: number | undefined, overtime = false
  return rounds.map((r, i) => {
    const last = rounds[i - 1]
    const swap = i > 0 && last.attack && r.attack && last.attack !== r.attack
    let divider: RoundInfo['divider']
    if (last?.sourceNumber !== undefined && r.sourceNumber !== undefined && r.sourceNumber !== last.sourceNumber + 1) complete = false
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
    if (!r.attack) complete = false
    return { score: { ...score }, divider, opener }
  })
}
