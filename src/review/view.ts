import type { Board } from '../board.js'
import { join } from '../descriptions.js'
import { eventNames, localized, number, phaseName, t } from '../i18n.js'
import type { Bundle } from '../model.js'
import { preciseTime } from '../time.js'
import { sampleCount } from './observations.js'
import type { Group, Observation } from './observations.js'
import type { Warning } from './types.js'

export function warning(w: Warning) {
  return join(w.family && t(w.family), t(({ invalid: 'reviewInvalid', revision: 'reviewVersion',
    limit: 'reviewLimit', coverage: 'evidenceCoverage', link: 'evidenceLink' } as const)[w.reason]))
}

export function familyCoverage(data: Bundle, group: Group | 'all') {
  if (group === 'all' || group === 'ultFlags' || group === 'ultPhases') return ''
  const rows = data.review?.[group]
  const status = data.reviewWarnings?.some(w => w.family === group) ? 'partial' :
    data.provenance.layers[group] ?? (rows === undefined ? 'unavailable' :
      Array.isArray(rows) && !rows.length ? 'empty' : 'present')
  return join(t(group), t(status === 'partial' ? 'limited' : status))
}

const tally = (n?: number) => n === undefined ? t('unknown') : number(n)
const link = (time: number | undefined) => time !== undefined && t('jumpLinked', preciseTime(time))

export function describe(board: Board, item: Observation, through: number) {
  if (through < item.reveal) return ''
  const { review: reviewData, events, rounds } = board.replay.data
  const review = reviewData!
  const who = (id?: number) => board.info.name(id)
  const weapon = (gun?: string) => gun === undefined ? t('unknown') : board.art.weapon(gun)
  const vote = (i?: number) => {
    const entry = i === undefined ? undefined : review.votes?.[i]
    return entry && t('recordedVote', preciseTime(entry.t))
  }
  const end = item.end === undefined || item.end > through ? t('endUnknown') : t('evidenceEnd', preciseTime(item.end))
  const event = (index: number) => events[index].t <= through &&
    join(localized(eventNames[events[index].kind]), t('eventRef', number(index + 1)))
  switch (item.family) {
    case 'wallPaths': {
      const { p, route } = item.row
      const kind = t(({ tunnel: 'routeTunnel', flame: 'routeFlame', screen: 'routeScreen', anchor: 'routeAnchor' } as const)[route])
      if (item.child !== undefined) return join(kind, p && who(p), t('activeFlag'), end)
      return join(kind, p && who(p), t('pathMeasure', number(item.trace!.count(through))), t('pathEvidence'))
    }
    case 'gunRequests': {
      const r = item.row, round = rounds[item.round]
      const phase = round.live === undefined ? t('phaseUnknown') : r.t < round.live ? t('beforeLive') : undefined
      if (r.op === 'make') return join(t('requestMake', who(r.p), weapon(r.gun)), phase)
      const made = r.make === undefined ? t('requestUnpaired') : link(review.gunRequests?.[r.make].t)
      if (r.op === 'cancel') return join(who(r.p), t('requestCancel'), phase, made)
      return join(r.purchase === 'exact' ? t('boughtFor', who(r.by), weapon(r.gun), who(r.p)) :
        join(who(r.p), t('requestFulfill', who(r.by)), weapon(r.gun), t('purchaseUnknown')),
        phase, made, t(item.receiptAt !== undefined && item.receiptAt <= through ? 'receiptVerified' : 'receiptUnknown'))
    }
    case 'weaponDrops': return join(who(item.row.p), weapon(item.row.gun))
    case 'weaponPickups': {
      const { p, gun, drop } = item.row
      const prior = drop === undefined ? undefined : review.weaponDrops?.[drop]
      return join(who(p), weapon(gun), prior?.p === p && t('selfPickup'), link(prior?.t))
    }
    case 'transfers': {
      const { from, to, gun, request, pickup } = item.row
      const receipt = pickup === undefined ? undefined : review.weaponPickups?.[pickup]
      return join(who(from) + ' → ' + who(to), weapon(gun),
        receipt && receipt.t <= through && t('pickupConfirmedAt', preciseTime(receipt.t)),
        request !== undefined && link(review.gunRequests?.[request].t))
    }
    case 'ultSteps': {
      const { p, interrupted, held, acquired } = item.row, c = item.change
      if (interrupted || !c) return join(who(p), t('balanceBreak'))
      return join(who(p), c.gain === undefined ? held !== undefined && t('heldWrite', number(held)) :
        t('ultBalance', tally(c.held), number(c.gain), tally(c.removed)), acquired !== undefined && t('acquisition', number(acquired)))
    }
    case 'ultUses': return join(item.row.p ? who(item.row.p) : t('unattributedUse'), item.row.repeatOf !== undefined && t('repeatMarker'))
    case 'ultFlags': return join(who(item.row.p), t('activeFlag'), end)
    case 'ultPhases': return join(who(item.row.p), t('castEstimate'))
    case 'orbPickups': return who(item.row.p)
    case 'skillLineage': {
      const { owner, instigator, hops } = item.row
      return join(event(item.row.event), owner && t('skillOwner', who(owner)), instigator && t('skillInstigator', who(instigator), tally(hops)))
    }
    case 'activeEffects': {
      const { signal, p } = item.row
      const label = signal && t(({ screen: 'effectScreen', cloud: 'effectCloud', burrowed: 'effectBurrowed' } as const)[signal])
      return join(event(item.row.event), label, p && who(p), end)
    }
    case 'transitions': {
      const { phase } = item.row
      if (phase === 'buy') return phaseName('BUY')
      if (phase === 'live') return phaseName('LIVE')
      if (phase === 'post') return phaseName('POST-ROUND')
      return t(({ reset: 'phaseReset', result: 'phaseResult', switch: 'phaseSwitch' } as const)[phase])
    }
    case 'votes': {
      const { states, kind, stage, team, yes, no, needed, thresholdMet } = item.row
      const vote = stage ? t('voteStage', number(stage)) : t(({ draw: 'voteDraw', timeout: 'voteTimeout', surrender: 'voteSurrender' } as const)[kind])
      const state = join(vote, t('voteState', number(states[item.child!].code)), item.decision && t('voteDecision'))
      if (!item.summary) return state
      return join(state, team && t(team), yes === undefined && no === undefined && needed === undefined ? t('voteNoTotal') :
        t('voteTally', tally(yes), tally(no), tally(needed)), t(thresholdMet === undefined ? 'voteUnknown' : thresholdMet ? 'thresholdMet' : 'thresholdMiss'))
    }
    case 'timeouts': return join(end, vote(item.row.vote))
    case 'timerPauses': return t(item.row.paused ? 'timerStopped' : 'timerRunning')
    case 'matchEnd': {
      const { winner, played, awards } = item.row
      return join(winner ? t('winner', t(winner)) : t('resultTie'), t('playedScore', number(played.Red), number(played.Blue)),
        !!awards.length && t('awardNote', number(awards.length)), vote(item.row.vote))
    }
    case 'spikeClocks': {
      const { terminal, samples, unreadable, increases } = item.row
      const outcome = terminal ? join(localized(eventNames[terminal === 'defused' ? 'defuse' : 'explode']),
        preciseTime(item.row.terminalAt!)) : t('terminalUnknown')
      return join(t('timerAudit', number(samples), number(unreadable), number(increases)), outcome)
    }
    case 'deathSpots': {
      const { caller, targets } = item.row
      return join(t('alarmCaller', who(caller)), targets ?
        t('alarmTarget', targets.map(target => who(target.p)).join(', ')) : t('noTargets'))
    }
    case 'lastSeen': return join(who(item.row.p), t('facingAngle', String(item.row.yaw)))
    case 'forecasts': return join(t('flightObject', number(item.row.object)), t('plannedPoints', number(item.row.path.length)))
    case 'projectileRuns': return join(t('flightObject', number(item.row.object)),
      t('pathMeasure', number(sampleCount(item.row.samples, through))))
  }
}
