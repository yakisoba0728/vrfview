import type { Board } from '../board.js'
import { join } from '../descriptions.js'
import { number, t } from '../i18n.js'
import type { MessageKey } from '../i18n.js'
import { side } from '../model.js'
import type { ReplayEvent, Team } from '../model.js'
import { preciseTime } from '../time.js'
import { difference, rate } from './index.js'
import { tradeRows } from './trades.js'
import type { CoachingDigest, CoachingSnapshot, EconomyRound, Metric, Trade } from './index.js'

export { tradeRows }
export { rangeText } from './view-code.js'

const value = (n?: number) => n === undefined ? '–' : number(n)
const signed = (n: number) => (n > 0 ? '+' : '') + number(n)
type Child = Node | string
function element<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: Child[]) {
  const node = document.createElement(tag)
  node.append(...children)
  return node
}
function fragment(...children: Child[]) {
  const result = document.createDocumentFragment()
  result.append(...children)
  return result
}
const note = (s: string) => element('small', s)
function block(...children: Child[]) {
  const node = element('div', ...children)
  node.className = 'review-result'
  return node
}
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
    return block(element('strong', t(metricNames[key])), ...rows.filter(Boolean).map(s => note(s!)))
  })
  const observations = (key: MessageKey, row: CoachingSnapshot['firstBloods']) => {
    const details = join(t('missingPosition', number(row.missingPosition)), t('absentEvent', number(row.absentEvent)),
      t('reviewMissing', number(row.unknown)), t('reviewLocations', number(row.eventLocations)))
    return block(t(key) + ' · ', element('strong', number(row.observed)), note(details))
  }
  return fragment(note(t('reviewBasis')), ...metrics, observations('first', s.firstBloods),
    observations('firstloss', s.firstDeaths), observations('plants', s.plants))
}

export const pageSize = 16
export function pager(page: number, count: number, size = pageSize) {
  const total = Math.ceil(count / size)
  if (total <= 1) return ''
  const step = (delta: number, label: MessageKey, disabled: boolean) => {
    const button = element('button', delta < 0 ? '‹' : '›')
    button.dataset.page = String(delta)
    button.setAttribute('aria-label', t(label))
    button.disabled = disabled
    return button
  }
  const bar = element('div', step(-1, 'reviewPrevious', page === 0),
    element('span', t('reviewPageCount', page + 1, total)), step(1, 'reviewNext', page + 1 >= total))
  bar.className = 'pager'
  return bar
}

const reasons = { known: 'loadout', missingLive: 'noLive', incompleteRoster: 'reviewRoster',
  missingCatalog: 'missingPrices', incompleteLoadout: 'reviewIncomplete', unpricedOrIncomplete: 'reviewIncomplete',
  award: 'reviewAward' } as const
function equipment(board: Board, r: EconomyRound, code: Team) {
  const { equipment: eq, equipmentStatus, gap, heldPoints, streak, phaseStreak } = r[code]
  const role = side(code, board.replay.data.rounds[r.round - 1])
  const prices = eq ? join(t(eq.basis === 'inventory' ? 'reviewInventory' : 'equipped'),
    eq.buy ? t(eq.buy) : '–', number(eq.total)) : join('–', t(reasons[equipmentStatus]))
  const count = (s: typeof streak) => s ? t(s.outcome === 'win' ? 'winStreak' : 'lossStreak', number(s.length)) : '–'
  const heading = element('strong', join(t(code), t(role)))
  heading.className = role
  return block(heading, note(prices), note(join(t('equipmentGap'), gap === undefined ? '–' : signed(gap))),
    note(join(t('heldPoints'), value(heldPoints))), note(t('reviewStreak', count(streak))),
    note(t('reviewPhaseStreak', count(phaseStreak))))
}

function balances(board: Board, r: EconomyRound) {
  const members = r.members.map(({ p, credits, ult, ready, ageMs }) => {
    const at = (observation?: { t: number }) => observation && t('lastRecorded', preciseTime(observation.t))
    return block(element('strong', board.info.name(p)),
      note(join(t('credits'), value(credits?.value), at(credits))),
      note(join(t('heldPoints'), value(ult?.value), at(ult), ageMs !== undefined && t('reviewAge', number(ageMs)))),
      note(join(ready ? t(ready.value ? 'ultReady' : 'reviewNotReady') : t('ultReady') + ' · –', at(ready))))
  })
  return members.length ? element('details', element('summary', t('reviewBalance')), ...members) : ''
}

function table(title: MessageKey, rows: HTMLTableRowElement[]) {
  return rows.length ? element('table', element('caption', t(title)), element('tbody', ...rows)) : note(t('reviewNoRecords'))
}
function tableRow(heading: Child, ...body: Child[]) {
  const th = element('th', heading)
  th.scope = 'row'
  return element('tr', th, element('td', ...body))
}

export function economy(board: Board, series: EconomyRound[], page: number) {
  const rows = series.slice(page * pageSize, (page + 1) * pageSize).map(r => {
    const { start, live } = board.replay.data.rounds[r.round - 1]
    const reset = r.reset ? t(r.reset === 'confirmed' ? 'switch' : r.reset) : ''
    const first = r.team ?? 'Red'
    const jump = element('button', 'R' + r.round)
    jump.dataset.time = String(live ?? start)
    jump.setAttribute('aria-label', t('round', r.round))
    return tableRow(fragment(jump, reset ? note(reset) : ''), equipment(board, r, first),
      equipment(board, r, first === 'Red' ? 'Blue' : 'Red'), r.expired ? note(t('reviewExpired')) : '', balances(board, r))
  })
  return fragment(pager(page, series.length), note(t('reviewObservationsNote')),
    note(t(board.art.weaponCatalog.length ? 'currentPrices' : 'missingPrices')), table('economyReview', rows))
}

function killJump(board: Board, row: Trade, reply: boolean) {
  const { replay, info } = board
  const time = reply ? row.replyAt : row.lossAt, killer = reply ? row.responder : row.killer
  const victim = reply ? row.killer : row.victim
  if (time === undefined || killer === undefined) return ''
  const name = info.name(killer) + ' → ' + info.name(victim)
  const label = join(preciseTime(time - replay.data.rounds[row.round - 1].start), name)
  const index = reply ? row.replyIndex : row.lossIndex
  if (index === undefined || !replay.killList[index]) return note(label)
  const button = element('button', label)
  button.dataset.time = String(time)
  button.dataset.kill = String(index)
  return button
}

export function trades(board: Board, data: CoachingSnapshot['trades'], visible: ReturnType<typeof tradeRows>, page: number) {
  const start = page * pageSize, end = start + pageSize
  const rows = visible.losses.slice(start, end).map(row => {
    const reply = row.status === 'reply' ? fragment(note(join(t('replyAfter', number(row.delayMs!)),
      t(row.source === 'reported' ? 'reviewReported' : 'tradeDerived'))), killJump(board, row, true)) :
      note(t(row.status))
    const context = element('button', t('lossBuy', row.round))
    context.dataset.buyFor = String(row.lossIndex)
    context.setAttribute('aria-label', join(context.textContent,
      preciseTime(row.lossAt - board.replay.data.rounds[row.round - 1].start), t('lossNumber', row.lossIndex + 1)))
    return tableRow('R' + row.round, killJump(board, row, false), reply,
      row.status === 'reply' && !row.eligible ? note(t('missingObservationWindow')) : '', context)
  })
  const offset = visible.losses.length
  for (const row of visible.reports.slice(Math.max(0, start - offset), Math.max(0, end - offset))) {
    rows.push(tableRow('R' + row.round, note(t('reviewUnknownLink')),
      note(join(board.info.name(row.responder), t('replyAfter', number(row.delayMs))))))
  }
  return fragment(pager(page, visible.count), note(t('tradeTotals')), note(t('reviewRepliesObserved', number(data.replies))),
    note(fraction(data.rate)), note(t('reviewWindowHelp')), table('tradeWindow', rows))
}

export function fightDetails(board: Board, e: ReplayEvent, f: Trade['fight']) {
  const details = (p: number, read: typeof f.from, offset?: number, fallback = false) => {
    const where = !read ? t(fallback ? 'eventLocation' : 'noPosition') :
      t(read.source === 'sample' ? 'reviewSample' : read.source === 'held' ? 'reviewLast' : 'betweenPositions')
    const angles = join(read?.yaw !== undefined && t('reviewYaw', number(Math.round((read.yaw % 360 + 360) % 360) % 360)),
      offset !== undefined && t('reviewBearing', signed(Math.round(offset * 10) / 10)))
    return fragment(element('strong', board.info.name(p)), note(join(where, read && t('reviewAge', number(read.ageMs)), angles)))
  }
  const lead = element('button', t('leadIn'))
  lead.className = 'wide'
  lead.dataset.preroll = ''
  return block(details(e.p!, f.from, f.killerOffset), details(e.target!, f.to, f.victimOffset, !!f.eventLocation),
    note(join(f.meters !== undefined && t('distance', number(Math.round(f.meters * 10) / 10)), t('sightlineGuide'),
      t('visibilityUnknown'))), lead)
}
