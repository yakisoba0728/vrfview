import { record } from '../model.js'
import type { Bundle } from '../model.js'
import { Budget, Context } from './checks.js'
import { activeEffects, skillLineage, wallPaths } from './geometry.js'
import { gunRequests, transfers, weaponDrops, weaponPickups } from './items.js'
import { matchEnd, spikeClocks, timeouts, timerPauses, transitions, votes } from './match.js'
import { deathSpots, forecasts, lastSeen, projectileRuns } from './spatial.js'
import { orbPickups, ultSteps, ultUses } from './ultimate.js'
import { families } from './types.js'
import type { Family, Review, Warning } from './types.js'
export type * from './types.js'

// Fixed order resolves positional links only against already accepted, complete families.
const readers = { wallPaths, gunRequests, weaponDrops, weaponPickups, transfers, ultSteps, ultUses, orbPickups,
  skillLineage, activeEffects, transitions, votes, timeouts, timerPauses, matchEnd, spikeClocks,
  deathSpots, lastSeen, forecasts, projectileRuns } satisfies {
  [K in Family]: (context: Context, value: unknown) => NonNullable<Review[K]>
}
export { families }

const sampleCounts: Partial<Record<Family, string>> = {
  wallPaths: 'wallVertices', deathSpots: 'spottedTargets', forecasts: 'forecastPoints',
}

export function readReview(bundle: Bundle, input: unknown = bundle.review): { review?: Review, warnings: Warning[] } {
  if (input === undefined) return { warnings: [] }
  if (!record(input) || !Object.hasOwn(input, 'revision') || input.revision !== 1) {
    return { warnings: [{ reason: 'revision' }] }
  }
  const review: Review = { revision: 1 }, warnings: Warning[] = []
  const c = new Context(bundle, review)
  const { counts, layers } = bundle.provenance
  for (const family of families) {
    const samples = sampleCounts[family]
    if (!Object.hasOwn(input, family)) {
      if (counts[family] || samples && counts[samples] || layers[family] === 'present')
        warnings.push({ family, reason: 'coverage' })
      continue
    }
    const previous = c.budget
    c.budget = new Budget(previous.rows, previous.samples)
    c.lostLink = false
    try {
      const rows = readers[family](c, input[family])
      const count = Array.isArray(rows) ? rows.length : 1
      const layer = layers[family]
      if (counts[family] !== undefined && counts[family] !== count ||
          layer === 'present' && !count || layer === 'unavailable' || count && layer === 'empty' ||
          samples && counts[samples] !== undefined && counts[samples] !== previous.samples - c.budget.samples)
        warnings.push({ family, reason: 'coverage' })
      if (c.lostLink) warnings.push({ family, reason: 'link' })
      Object.assign(review, { [family]: rows })
    } catch (error) {
      c.budget = previous
      warnings.push({ family, reason: error instanceof RangeError ? 'limit' : 'invalid' })
    }
  }
  return { review, warnings }
}

/** Parse only after the portable core has succeeded. No raw extension or supplied warning is forwarded. */
export function withReview(bundle: Bundle): Bundle {
  if (!Object.hasOwn(bundle, 'review') && !Object.hasOwn(bundle, 'reviewWarnings')) return bundle
  const { review, warnings } = readReview(bundle)
  delete bundle.review
  delete bundle.reviewWarnings
  if (review) bundle.review = review
  if (warnings.length) bundle.reviewWarnings = warnings
  return bundle
}
