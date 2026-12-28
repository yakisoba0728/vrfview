import type { Board } from '../board.js'
import { join } from '../descriptions.js'
import { number, t } from '../i18n.js'
import type { MessageKey } from '../i18n.js'
import { side } from '../model.js'
import type { ReplayEvent, Team } from '../model.js'
import { preciseTime } from '../time.js'
import { escapeHTML as esc } from '../ui.js'
import { difference, rate } from './index.js'
import type { CoachingDigest, CoachingSnapshot, EconomyRound, Metric, Trade } from './index.js'

const value = (n?: number) => n === undefined ? '–' : number(n)
const signed = (n: number) => (n > 0 ? '+' : '') + number(n)
const note = (s: string) => '<small>' + esc(s) + '</small>'
const block = (s: string) => '<div class="review-result">' + s + '</div>'
const metricNames = { wins: 'reviewTeamWins', openings: 'reviewOpenings', attackPlants: 'reviewTeamPlants',
  tradeReplies: 'reviewReplies' } as const

function fraction(m: Metric) {
  const share = rate(m)
  return join(share === undefined ? '–' : t('reviewRate', number(m.observed), number(m.eligible),
    number(Math.round(share * 1000) / 10)), t('reviewMissing', number(m.unknown)))
}

export function summary(s: CoachingSnapshot, a?: CoachingDigest) {
  const b = s.exportObject
  const keys = Object.keys(metricNames) as (keyof typeof metricNames)[]
  const metrics = keys.map(key => {
    const delta = a && difference(a, b, key)
    const rows = [a && 'A · ' + fraction(a.metrics[key]), (a ? 'B · ' : '') + fraction(b.metrics[key]),
      a && (delta === undefined ? t('incomparable') : t('reviewDelta', signed(Math.round(delta * 10) / 10)))]
    return block('<strong>' + t(metricNames[key]) + '</strong>' + rows.filter(Boolean).map(s => note(s!)).join(''))
  })
  const observations = (key: MessageKey, row: CoachingSnapshot['firstBloods']) => {
    const details = join(t('missingPosition', number(row.missingPosition)), t('absentEvent', number(row.absentEvent)),
      t('reviewMissing', number(row.unknown)), t('reviewLocations', number(row.eventLocations)))
    return block(t(key) + ' · <strong>' + number(row.observed) + '</strong>' + note(details))
  }
  return note(t('reviewBasis')) + metrics.join('') + observations('first', s.firstBloods) +
    observations('firstloss', s.firstDeaths) + observations('plants', s.plants)
}

export const pageSize = 16
export function pager(page: number, count: number, size = pageSize) {
  const total = Math.ceil(count / size)
  if (total <= 1) return ''
  return `<div class="pager"><button data-page="-1" aria-label="${t('reviewPrevious')}" ${page ? '' : 'disabled'}>‹</button>
    <span>${t('reviewPageCount', page + 1, total)}</span>
    <button data-page="1" aria-label="${t('reviewNext')}" ${page + 1 < total ? '' : 'disabled'}>›</button></div>`
}

const reasons = { known: 'loadout', missingLive: 'noLive', incompleteRoster: 'reviewRoster',
  missingCatalog: 'missingPrices', incompleteLoadout: 'reviewIncomplete', unpricedOrIncomplete: 'reviewIncomplete',
  award: 'reviewAward' } as const
function equipment(board: Board, r: EconomyRound, code: Team) {
  const { equipment: eq, equipmentStatus, gap, heldPoints, streak, phaseStreak } = r[code]
  const role = side(code, board.replay.data.rounds[r.round - 1])
  const prices = eq ? join(t(eq.basis === 'inventory' ? 'reviewInventory' : 'equipped'),
    eq.buy ? t(eq.buy) : '–', number(eq.total)) : t(reasons[equipmentStatus])
  const count = (s: typeof streak) => s ? t(s.outcome === 'win' ? 'winStreak' : 'lossStreak', number(s.length)) : '–'
  return block(`<strong class="${role}">${join(t(code), t(role))}</strong>` +
    note(prices) + note(join(t('equipmentGap'), gap === undefined ? '–' : signed(gap))) +
    note(join(t('heldPoints'), value(heldPoints))) + note(t('reviewStreak', count(streak))) +
    note(t('reviewPhaseStreak', count(phaseStreak))))
}

function balances(board: Board, r: EconomyRound) {
  const members = r.members.map(({ p, credits, ult, ready, ageMs }) => {
    const at = (observation?: { t: number }) => observation && t('lastRecorded', preciseTime(observation.t))
    return block('<strong>' + esc(board.info.name(p)) + '</strong>' +
      note(join(t('credits'), value(credits?.value), at(credits))) +
      note(join(t('heldPoints'), value(ult?.value), at(ult), ageMs !== undefined && t('reviewAge', number(ageMs)))) +
      note(join(ready ? t(ready.value ? 'ultReady' : 'reviewNotReady') : t('ultReady') + ' · –', at(ready))))
  }).join('')
  return members && '<details><summary>' + t('reviewBalance') + '</summary>' + members + '</details>'
}

function table(title: MessageKey, rows: string[]) {
  return rows.length ? '<table><caption>' + t(title) + '</caption><tbody>' + rows.join('') + '</tbody></table>' :
    note(t('reviewNoRecords'))
}

export function economy(board: Board, s: CoachingSnapshot, page: number) {
  const rows = s.economy.slice(page * pageSize, (page + 1) * pageSize).map(r => {
    const { start, live } = board.replay.data.rounds[r.round - 1]
    const reset = r.reset ? t(r.reset === 'confirmed' ? 'switch' : r.reset) : ''
    const first = r.team ?? 'Red'
    return `<tr><th scope="row"><button data-time="${live ?? start}" aria-label="${t('round', r.round)}">R${r.round}</button>
      ${reset && note(reset)}</th><td>${equipment(board, r, first)}${equipment(board, r, first === 'Red' ? 'Blue' : 'Red')}
      ${r.expired ? note(t('reviewExpired')) : ''}${balances(board, r)}</td></tr>`
  })
  return pager(page, s.economy.length) + note(t('reviewObservationsNote')) +
    note(t(board.art.weaponCatalog.length ? 'currentPrices' : 'missingPrices')) + table('economyReview', rows)
}

function killJump(board: Board, row: Trade, reply: boolean) {
  const { replay, info } = board
  const time = reply ? row.replyAt : row.lossAt, killer = reply ? row.responder : row.killer
  const victim = reply ? row.killer : row.victim
  if (time === undefined || killer === undefined) return ''
  const name = info.name(killer) + ' → ' + info.name(victim)
  const label = join(preciseTime(time - replay.data.rounds[row.round - 1].start), name)
  const event = replay.kills[row.round - 1].find(e =>
    e.t === time && e.p === killer && e.target === victim && replay.lives.credited.has(e))
  if (!event) return note(label)
  return `<button data-time="${time}" data-kill="${replay.killIndex.get(event)}">${esc(label)}</button>`
}

export function trades(board: Board, { trades: data }: CoachingSnapshot, page: number) {
  const start = page * pageSize, end = start + pageSize
  const rows = data.losses.slice(start, end).map(row => {
    const reply = row.status === 'reply' ? note(join(t('replyAfter', number(row.delayMs!)),
      t(row.source === 'reported' ? 'reviewReported' : 'tradeDerived'))) + killJump(board, row, true) :
      note(t(row.status))
    return `<tr><th scope="row">R${row.round}</th><td>${killJump(board, row, false)}${reply}
      ${row.status === 'reply' && !row.eligible ? note(t('missingObservationWindow')) : ''}</td></tr>`
  })
  const offset = data.losses.length
  for (const row of data.reportedWithoutLink.slice(Math.max(0, start - offset), Math.max(0, end - offset))) {
    rows.push(`<tr><th scope="row">R${row.round}</th><td>${note(t('reviewUnknownLink'))}
      ${note(join(board.info.name(row.responder), t('replyAfter', number(row.delayMs))))}</td></tr>`)
  }
  return pager(page, offset + data.reportedWithoutLink.length) +
    note(t('reviewRepliesObserved', number(data.replies))) + note(fraction(data.rate)) +
    note(t('reviewWindowHelp')) + table('tradeWindow', rows)
}

export function fightDetails(board: Board, e: ReplayEvent, f: Trade['fight']) {
  const details = (p: number, read: typeof f.from, offset?: number, fallback = false) => {
    const where = !read ? t(fallback ? 'eventLocation' : 'noPosition') :
      t(read.source === 'sample' ? 'reviewSample' : read.source === 'held' ? 'reviewLast' : 'betweenPositions')
    const angles = join(read?.yaw !== undefined && t('reviewYaw', number(Math.round((read.yaw % 360 + 360) % 360) % 360)),
      offset !== undefined && t('reviewBearing', signed(Math.round(offset * 10) / 10)))
    return '<strong>' + esc(board.info.name(p)) + '</strong>' +
      note(join(where, read && t('reviewAge', number(read.ageMs)), angles))
  }
  return block(details(e.p!, f.from, f.killerOffset) + details(e.target!, f.to, f.victimOffset, !!f.eventLocation) +
    note(join(f.meters !== undefined && t('distance', number(Math.round(f.meters * 10) / 10)), t('sightlineGuide'),
      t('visibilityUnknown'))) + '<button class="wide" data-preroll>' + t('leadIn') + '</button>')
}
