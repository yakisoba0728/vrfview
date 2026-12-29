import type { Board } from '../board.js'
import type { AssetRecord } from '../catalog.js'
import { download } from '../download.js'
import type { Hud } from '../hud.js'
import { number, t } from '../i18n.js'
import type { MessageKey } from '../i18n.js'
import type { Point, ReplayEvent } from '../model.js'
import type { Frame } from '../playback.js'
import type { Observation } from '../review/observations.js'
import type { Transport } from '../transport.js'
import { preciseTime } from '../time.js'
import type { TradeFilter } from './trades.js'
import { button, el, input, select, setText } from '../ui.js'
import { framePath, normalizeFilter, sameScope } from './filter.js'
import { heatLabels } from './strings.js'
import type { CoachingDigest, CoachingFilter, CoachingJob, CoachingSnapshot, HeatMode } from './index.js'
import type { Output } from './output.js'
import type { View } from './view-code.js'
import type { Imported } from './portable.js'

// The review engine, raster scratch and result renderers are optional until a review or heatmap is requested.
async function analysis(board: Board, current: () => boolean) {
  const [api, view] = await Promise.all([import('./index.js'), import('./view.js')])
  if (!current()) return
  return { api, view, engine: new api.CoachingEngine(board.replay) }
}

type UI = { refresh(): void, syncLayers(): void, current(): boolean, canApply(): boolean }
type Sample = { index: number, post: boolean, hide: boolean, t: number, running: boolean }

// One installation owns the engine, its borrowed grid and its DOM listeners.
export class CoachingPanel {
  private runtime?: Awaited<ReturnType<typeof analysis>>
  private updating = false
  private readonly events = new AbortController()
  private filter: CoachingFilter = {}
  private mode: HeatMode = 'first'
  private page = 0
  private contextRound?: number
  private loss?: { id: number, round?: number, top: number, page: number, returning: boolean }
  private quick = false
  private applied = false
  private dirty = false
  private timer = 0
  private continuation?: MessageChannel
  private job?: CoachingJob
  private snapshot?: CoachingSnapshot
  private prior?: Sample
  private weapons?: AssetRecord[]
  private gear?: AssetRecord[]
  private warning?: MessageKey
  private cell?: number
  private pendingCell?: Point
  private inspected?: ReplayEvent
  private request = 0
  private lastSeek = -Infinity
  private imported?: Imported
  private importing?: MessageKey
  private importId = 0
  private output?: Output
  private path?: { generation: number, time: number, item: Observation }
  private opening = false
  private shared?: number[]
  private viewHeat = false
  private readonly panel = el('review-panel')

  constructor(private board: Board, private hud: Hud, private transport: Transport, private generation: number,
              private ui: UI, private baseline?: CoachingDigest) {
    const { signal } = this.events
    const on = (id: string, type: string, action: (e: Event) => void) => el(id).addEventListener(type, action, { signal })
    select('review-page').value = 'scope'
    select('review-trade-filter').value = 'all'
    input('review-carry').checked = false
    for (const id of ['review-from', 'review-to']) {
      select(id).replaceChildren(...board.replay.data.rounds.map(r => new Option('R' + r.number, String(r.number))))
    }
    this.localize()
    this.reset()
    if (this.baseline) {
      // Reuse the digest's public scope, never a previous match's player number.
      const { team, side, individual } = this.baseline.scope
      select('review-team').value = team ?? 'all'
      select('review-side').value = side === 'defense' ? 'defend' : side ?? 'all'
      this.filter = { team, side, playerIds: individual ? [] : 'all' }
    }
    for (const field of ['round', 'from', 'to', 'team', 'side', 'player', 'mode']) {
      on('review-' + field, 'change', () => {
        el('review-range').hidden = select('review-round').value !== 'range'
        this.dirty = !sameScope(this.filter, this.mode, this.draft(), select('review-mode').value as HeatMode)
        this.scopeStatus()
      })
    }
    on('review-revert', 'click', () => { this.revert(); select('review-page').focus() })
    on('review-commit', 'click', () => { this.apply(); select('review-page').focus() })
    on('review-page', 'change', () => {
      this.resetContext()
      this.page = this.panel.scrollTop = 0
      this.content()
      this.ui.refresh()
    })
    on('review-trade-filter', 'change', () => { this.page = 0; this.content(); this.ui.refresh() })
    on('review-all-applied', 'click', () => {
      this.resetContext()
      this.content()
      select('review-page').focus()
    })
    for (const action of ['jump', 'lead']) on('loss-' + action, 'click', () => {
      if (!this.loss || this.loss.returning || el('loss-context').hidden) return
      const event = board.replay.killList[this.loss.id]
      transport.jump(event.t, event, action === 'lead')
      if (!el('loss-context').hidden) button('loss-return').focus({ preventScroll: true })
    })
    on('loss-return', 'click', () => {
      if (!this.loss || this.loss.returning) return
      this.loss.returning = true
      this.contextRound = this.loss.round
      this.page = this.loss.page
      select('review-page').value = 'fights'
      this.content()
    })
    on('review-clear', 'click', () => { this.reset(); this.apply() })
    on('review-apply', 'click', () => this.apply())
    on('review-panel', 'click', e => {
      if (!(e.target instanceof Element)) return
      const node = e.target.closest<HTMLButtonElement>('button')
      if (node?.hasAttribute('data-preroll')) button('lead-in').click()
      if (node?.dataset.buyFor !== undefined && this.snapshot) {
        const id = Number(node.dataset.buyFor)
        const row = this.snapshot.trades.losses.find(r => r.lossIndex === id)
        if (!row) return
        this.loss = { id, round: this.contextRound, page: this.page, top: this.panel.scrollTop, returning: false }
        this.contextRound = row.round
        this.page = 0
        select('review-page').value = 'economy'
        this.content()
        button('loss-jump').focus()
        return
      }
      if (!node?.dataset.page || !this.snapshot) return
      this.page += Number(node.dataset.page)
      this.content()
      const next = el('review-series').querySelector<HTMLButtonElement>('[data-page="' + node.dataset.page + '"]:enabled') ??
        el('review-series').querySelector<HTMLButtonElement>('[data-page]:enabled')
      next?.focus()
    })
    on('review-pin', 'click', () => {
      if (!this.snapshot || !this.canProduce()) return
      this.clearBaseline()
      this.baseline = this.runtime!.api.pinComparison(this.snapshot)
      this.content()
    })
    on('review-import', 'click', () => input('review-input').click())
    on('review-input', 'change', () => {
      const picker = input('review-input'), file = picker.files?.length === 1 && picker.files[0]
      picker.value = ''
      if (file && !this.board.hideResults) void this.compare(file)
    })
    on('review-unpin', 'click', () => { this.clearBaseline(); this.content() })
    on('review-export', 'click', () => {
      const snapshot = this.snapshot
      if (!snapshot || !this.canProduce()) return
      const json = JSON.stringify(snapshot.exportObject)
      download(new Blob([json], { type: 'application/json' }), 'review.json')
    })
    this.watch(transport.frame())
  }

  dispose(carry = false) {
    const next = carry && input('review-carry').checked ? this.baseline : undefined
    this.path = this.output = undefined
    this.events.abort()
    this.discard()
    this.runtime?.engine.clear()
    this.runtime = undefined
    this.clearBaseline()
    this.board.fightGuide = undefined
    el('review-fight').replaceChildren()
    return next
  }

  private async compare(file: File) {
    const id = ++this.importId
    this.importing = 'reviewReading'
    this.content()
    try {
      const module = await import('./portable.js')
      const baseline = await module.importComparison(file)
      if (id !== this.importId || !this.ui.current() || this.board.hideResults) return
      this.clearBaseline()
      this.imported = baseline
    } catch {
      if (id !== this.importId || !this.ui.current()) return
      this.importing = 'reviewFileError'
    }
    this.content()
  }

  private clearBaseline() {
    this.importId++
    this.imported = this.importing = undefined
    this.baseline = undefined
    input('review-carry').checked = false
  }

  private async openOutput() {
    if (this.output || this.opening || this.events.signal.aborted) return
    this.opening = true
    try {
      const { Output } = await import('./output.js')
      if (this.ui.current() && !this.events.signal.aborted) {
        this.output = new Output(this.board, this.transport, {
          signal: this.events.signal, current: this.ui.current, allowed: this.ui.canApply, refresh: this.ui.refresh,
          canProduce: () => this.canProduce(),
          takePath: () => this.takePath(), hasPath: () => !!this.path,
          state: () => ({ filter: this.filter, mode: this.board.layers.heat ? this.mode : 'off', rounds: this.snapshot?.rounds }),
          restore: (view, id) => this.restore(view, id),
        })
        if (this.path) this.output.showPath()
      }
    } catch {
      if (this.ui.current()) setText('review-output', t('reviewFailed'))
    } finally { this.opening = false }
  }

  private restore(view: View, player?: number) {
    this.transport.jump(view.t)
    this.reset()
    const rounds = select('review-round')
    if (typeof view.rounds === 'string') rounds.value = view.rounds
    else {
      this.shared = [...view.rounds]
      const option = new Option('R' + view.rounds.join(', '), 'selection')
      rounds.add(option)
      rounds.value = 'selection'
    }
    select('review-side').value = view.side
    select('review-team').value = view.team || 'all'
    select('review-player').value = player ? String(player) : 'all'
    if (view.mode !== 'off') select('review-mode').value = view.mode
    this.apply(false, view.mode !== 'off')
    this.viewHeat = view.mode !== 'off'
  }

  private reset() {
    this.shared = undefined
    select('review-round').querySelector('option[value="selection"]')?.remove()
    for (const id of ['round', 'team', 'side', 'player']) select('review-' + id).value = 'all'
    select('review-from').selectedIndex = 0
    select('review-to').value = String(this.board.replay.data.rounds.length)
    select('review-mode').value = 'first'
    el('review-range').hidden = true
  }

  localize() {
    this.output?.localize()
    const who = select('review-player'), player = who.value, mode = select('review-mode'), chosen = mode.value
    who.replaceChildren(new Option(t('allPlayers'), 'all'), ...this.board.replay.data.players.map(p =>
      new Option(this.board.info.name(p.id), String(p.id))))
    who.value = player || 'all'
    mode.replaceChildren(...Object.entries(heatLabels).map(([value, key]) => new Option(t(key), value)))
    mode.value = chosen || 'first'
    this.content()
  }

  private resetContext() {
    this.loss = this.contextRound = undefined
    this.page = 0
  }

  open(trigger: string) {
    this.resetContext()
    const quick = trigger === 'round-buy' ? 'economy' : trigger === 'round-trades' ? 'fights' : undefined
    if (quick) {
      this.contextRound = this.transport.index + 1
      select('review-trade-filter').value = 'all'
    }
    if (trigger === 'heat-scope' && !this.applied && !this.dirty) this.useQuick()
    if (trigger === 'path-to-frame' && !this.dirty) {
      const frame = this.transport.frame(), item = this.board.evidence?.selected
      if (!this.transport.running && item && framePath(this.board, frame, item)) {
        this.path = { generation: this.generation, time: frame.t, item }
      }
    }
    select('review-page').value = quick ?? (this.path ? 'output' : 'scope')
    this.panel.scrollTop = 0
    this.watch(this.transport.frame())
    this.content()
    if (this.path) this.output?.showPath()
    if (quick) el('review-round-note').focus()
  }

  invalidateFrame() {
    this.path = undefined
    this.output?.release()
  }

  private takePath() {
    const path = this.path
    this.path = undefined
    if (!path || !this.ui.current() || path.generation !== this.generation || this.transport.running) return
    const frame = this.transport.frame()
    return path.time === frame.t ? framePath(this.board, frame, path.item) : undefined
  }

  /** Map the original quick selector onto the same scheduled query and spoiler gate. */
  useQuick(force = true) {
    if (!force && this.applied) return
    if (this.dirty) { this.ui.syncLayers(); return }
    const { all, who, mode } = this.board.heat
    this.reset()
    select('review-round').value = all ? 'all' : 'current'
    if (typeof who === 'number') select('review-player').value = String(who)
    else select('review-side').value = who
    select('review-mode').value = mode
    this.apply(true)
  }

  private draft(): CoachingFilter {
    const rounds = select('review-round').value
    const from = Number(select('review-from').value), to = Number(select('review-to').value)
    const p = Number(select('review-player').value)
    return {
      rounds: rounds === 'selection' ? this.shared ?? [] : rounds === 'all' || rounds === 'current' ? rounds :
        this.board.replay.data.rounds.slice(Math.min(from, to) - 1, Math.max(from, to)).map(r => r.number),
      side: select('review-side').value as CoachingFilter['side'],
      team: select('review-team').value as CoachingFilter['team'], playerIds: p ? [p] : 'all',
    }
  }

  private revert() {
    const { team, side, playerIds, rounds } = normalizeFilter(this.filter)
    select('review-team').value = team ?? 'all'
    select('review-side').value = side === 'defense' ? 'defend' : side ?? 'all'
    select('review-player').value = playerIds === 'all' || !playerIds.length ? 'all' : String(playerIds[0])
    select('review-mode').value = this.mode
    const choice = select('review-round')
    if (typeof rounds === 'string') choice.value = rounds
    else if (this.filter.rounds === this.shared) choice.value = 'selection'
    else {
      choice.value = 'range'
      select('review-from').value = String(rounds[0])
      select('review-to').value = String(rounds.at(-1))
    }
    el('review-range').hidden = choice.value !== 'range'
    this.dirty = false
    this.scopeStatus()
  }

  private canProduce() {
    return !!this.snapshot && this.ui.current() && this.prior?.hide === this.board.hideResults &&
      !this.dirty && this.filter.playerIds?.length !== 0
  }

  private scopeStatus() {
    if (this.dirty) this.invalidateFrame()
    el('review-pending').hidden = !this.dirty
    const rounds = this.filter.rounds ?? 'all'
    const range = rounds === 'all' ? t('reviewAllRounds') : rounds === 'current' ?
      t('currentRound') + ' R' + (this.transport.index + 1) :
      'R' + (this.runtime?.view.rangeText(rounds) ?? rounds.join('.')).replaceAll('-', '–').replaceAll('.', ', R')
    setText('review-applied', t('reviewApplied', range, t(heatLabels[this.mode])))
    button('review-export').disabled = button('review-pin').disabled = !this.canProduce()
    this.output?.syncScope()
  }

  private apply(quick = false, heat = true) {
    this.invalidateFrame()
    this.viewHeat = this.dirty = false
    this.filter = this.draft()
    this.mode = select('review-mode').value as HeatMode
    this.resetContext()
    this.applied = true
    this.quick = quick
    this.board.layers.heat = heat
    this.schedule(this.transport.frame().t)
    this.ui.syncLayers()
  }

  defaults() {
    this.resetContext()
    select('review-trade-filter').value = 'all'
    this.invalidateFrame()
    this.reset()
    this.filter = {}
    this.mode = 'first'
    this.dirty = this.quick = this.applied = this.viewHeat = false
    this.clearBaseline()
    this.changed()
  }

  /** Clear immediately on a seek, including multiple input events before the next paint. */
  seek(time: number) {
    this.invalidateFrame()
    this.pendingCell = undefined
    const rewind = time < this.lastSeek
    this.lastSeek = time
    this.inspected = this.board.fightGuide = undefined
    el('review-fight').replaceChildren()
    if (rewind || this.prior && (this.board.hideResults && this.prior.post ||
      (this.board.hideResults || this.filter.rounds === 'current') && this.prior.index !== this.transport.index)) {
      if (rewind) this.clearBaseline()
      this.discard()
      this.prior = undefined
    }
  }

  changed() {
    this.invalidateFrame()
    if (this.board.hideResults && !this.prior?.hide) this.clearBaseline()
    this.prior = undefined
    this.watch(this.transport.frame())
  }

  catalogs() {
    const { gearCatalog, weaponCatalog } = this.board.art
    if (this.weapons !== weaponCatalog && (this.weapons?.length || weaponCatalog.length) ||
        this.gear !== gearCatalog && (this.gear?.length || gearCatalog.length)) this.changed()
  }

  /** Only boundary detection runs during playback. No scan, raster or query in the frame callback. */
  watch({ t: time, index, phase }: Frame) {
    if (this.path && (this.path.time !== time || this.transport.running || this.panel.hidden ||
        !this.board.layers.wall || !this.board.evidence?.paths)) this.invalidateFrame()
    this.output?.watch(time)
    const post = phase === 'POST-ROUND', running = this.transport.running, hide = this.board.hideResults
    const p = this.prior, rewind = p && time < p.t
    this.lastSeek = time
    this.prior = { t: time, index, post, running, hide }
    if (rewind || p && hide && !p.hide) this.clearBaseline()
    const stale = !p || rewind || hide !== p.hide || (hide || this.filter.rounds === 'current') && p.index !== index ||
      hide && (post !== p.post || post && !running && (p.running || time !== p.t))
    const heat = this.board.layers.heat
    if (!this.panel.hidden || heat) {
      if (stale || !this.updating && !this.warning && (!this.snapshot || heat && !this.snapshot.grid.raster)) this.schedule(time)
    } else if (stale && (this.snapshot || this.updating || this.warning)) this.discard()
    if (this.board.selectedEvent !== this.inspected) this.showFight()
    if (this.panel.hidden && this.board.fightGuide) this.showFight(true)
  }

  private finishSlices() {
    if (!this.continuation) return
    this.continuation.port1.onmessage = null
    this.continuation.port1.close()
    this.continuation.port2.close()
    this.continuation = undefined
  }

  private discard() {
    this.output?.release()
    this.request++
    this.updating = false
    clearTimeout(this.timer)
    this.finishSlices()
    this.job?.cancel()
    this.job = this.snapshot = this.warning = this.cell = undefined
    this.pendingCell = undefined
    this.board.setReview()
    this.hud.setReview()
    this.content()
  }

  private schedule(playhead: number) {
    this.discard()
    this.updating = true
    const request = this.request, { board, generation } = this
    const current = () => this.request === request && this.ui.current() && !this.events.signal.aborted
    const failed = (error: unknown) => {
      if (!current()) return
      this.discard()
      this.warning = error instanceof RangeError ? 'reviewBounds' : 'reviewFailed'
      this.content()
      this.ui.refresh()
    }
    const weapons = this.weapons = board.art.weaponCatalog, gear = this.gear = board.art.gearCatalog
    const step = () => {
      if (!current() || !this.runtime) return
      try {
        this.job ??= this.runtime.engine.start(this.filter, { playhead, hideWinners: board.hideResults, generation,
          weapons, gear, bounds: board.camera.bounds, mode: this.mode, raster: board.layers.heat })
        const result = this.job.step(0.75)
        if (!result) {
          // A chain of nested timers incurs a 4 ms delay on every subsequent slice.
          // Queue one ordinary task at a time so input and paints can still run.
          if (typeof MessageChannel !== 'function') this.timer = window.setTimeout(step, 0)
          else {
            if (!this.continuation) {
              this.continuation = new MessageChannel()
              this.continuation.port1.onmessage = step
            }
            this.continuation.port2.postMessage(null)
          }
          return
        }
        this.finishSlices()
        this.job = undefined
        const a = this.baseline?.scope, b = result.scope
        if (a && (a.team !== b.team || a.side !== b.side || a.individual !== b.individual)) this.clearBaseline()
        this.updating = false
        this.snapshot = result
        if (this.pendingCell) {
          const hit = this.runtime.api.inspectCell(result.grid, ...this.pendingCell)
          this.cell = hit?.t === undefined ? undefined : hit.count
          this.pendingCell = undefined
        }
        if (this.viewHeat && !result.grid.observations) {
          board.layers.heat = false
          this.ui.syncLayers()
          this.output?.heatOff()
        }
        this.viewHeat = false
        board.setReview(result.grid)
        const ids = this.filter.playerIds
        this.hud.setReview(result, ids && ids !== 'all' ? ids[0] : undefined, this.quick)
        this.content()
      } catch (error) { failed(error); return }
      this.ui.refresh()
    }
    this.timer = window.setTimeout(() => {
      if (!current()) return
      if (this.runtime) { step(); return }
      void analysis(board, current).then(runtime => {
        if (!runtime || !current()) return
        this.runtime = runtime
        step()
      }, failed)
    }, 0)
  }

  /** Borrowed grid storage can be reused even when the new query looks identical. */
  inspect(world: Point) {
    const request = this.request
    const lookup = () => {
      const grid = this.board.reviewGrid
      if (request !== this.request || !this.ui.current() || !grid || grid !== this.snapshot?.grid ||
          !this.applied || !this.board.layers.heat) return
      return this.runtime?.api.inspectCell(grid, ...world)
    }
    const time = lookup()?.t
    if (time === undefined) return
    return {
      valid: () => !this.transport.running && lookup()?.t === time,
      activate: () => {
        if (this.transport.running) return
        const cell = lookup()
        if (cell?.t !== time) return
        this.transport.jump(time)
        if (this.snapshot) { this.cell = cell.count; this.cellText() }
        else {
          // A rewind discarded the borrowed grid. Carry just the point into the new query.
          this.watch(this.transport.frame())
          this.pendingCell = world
        }
      },
    }
  }

  private cellText() {
    setText('review-cell', this.cell === undefined ? '' :
      t(this.mode === 'coverage' ? 'coveredCell' : 'reviewCell', number(this.cell)))
  }

  private showFight(force = false) {
    const e = this.board.selectedEvent
    if (!force && e === this.inspected) return
    this.inspected = e
    this.board.fightGuide = undefined
    const node = el('review-fight'), series = el('review-series')
    node.replaceChildren()
    if (series.contains(node)) series.before(node)
    if (e?.kind !== 'kill' || !e.p || !e.target || !this.board.replay.lives.credited.has(e) ||
        !this.runtime || this.panel.hidden || series.hidden || select('review-page').value !== 'fights') return
    const id = this.board.replay.killIndex.get(e)
    if (id === undefined || !this.snapshot) return
    // A selected event can outlive its applied round, side or player scope. Keep off-page details
    // only in the full list, and only when the event is still an included loss or reply.
    if (!series.querySelector('[data-kill="' + id + '"]') &&
        (select('review-trade-filter').value !== 'all' || !this.snapshot.trades.losses.some(row =>
          (!this.contextRound || row.round === this.contextRound) && (row.lossIndex === id || row.replyIndex === id)))) return
    const f = this.runtime.api.fight(this.board.replay, e, this.board.hideResults ? e.t : Infinity)
    this.board.fightGuide = { event: e, fight: f }
    // Keep details after the selected row's actions so returning does not push the link off screen.
    series.querySelector('[data-buy-for="' + id + '"]')?.after(node)
    node.replaceChildren(this.runtime.view.fightDetails(this.board, e, f))
  }

  private content() {
    const page = select('review-page').value, s = this.snapshot
    const series = el('review-series'), metrics = el('review-metrics')
    el('review-scope').hidden = page !== 'scope'
    el('review-source').hidden = page !== 'scope' && page !== 'output'
    el('review-output').hidden = page !== 'output'
    el('review-bookmarks').hidden = page !== 'bookmarks'
    if (page === 'output') void this.openOutput()
    else this.invalidateFrame()
    el('review-summary').hidden = page !== 'summary' || !s
    const round = this.contextRound
    const linked = this.loss && !this.loss.returning
    const outside = !!(round && s && !s.rounds.includes(round))
    const hidden = this.board.hideResults && !!round && (round > this.transport.index + 1 ||
      round === this.transport.index + 1 && this.transport.frame().phase !== 'POST-ROUND')
    el('review-context').hidden = !round
    el('review-all-applied').hidden = !!linked && !outside && !hidden
    el('loss-context').hidden = !linked || outside || hidden
    const cue = linked && this.loss ? this.board.replay.killList[this.loss.id] : undefined
    setText('review-round-note', !round ? '' : hidden ? t('hiddenContext') : outside ? t('beyondScope', round) :
      t('round', round) + (cue ? ' · ' + preciseTime(cue.t - this.board.replay.data.rounds[round - 1].start) : ''))
    el('review-fight').hidden = page !== 'fights' || outside || hidden
    el('review-losses').hidden = page !== 'fights' || outside || hidden
    series.hidden = !s || outside || hidden || page !== 'economy' && page !== 'fights'
    const fight = el('review-fight')
    if (series.contains(fight)) series.before(fight)
    series.replaceChildren()
    metrics.replaceChildren()
    this.scopeStatus()
    input('review-carry').disabled = !s || !this.baseline
    button('review-unpin').disabled = !s || !(this.baseline || this.imported || this.importing)
    button('review-import').disabled = !s || this.board.hideResults
    const imported = el('review-imported')
    imported.textContent = s && page === 'summary' && !this.board.hideResults
      ? this.importing ? t(this.importing) : this.imported?.describe(this.board.replay.data, s, false) ?? '' : ''
    imported.hidden = !imported.textContent
    this.cellText()
    if (!s || !this.runtime) {
      this.showFight(true)
      setText('review-caption', t(this.warning ?? 'reviewBuilding'))
      return
    }
    const { economy, pageSize, summary, tradeRows, trades } = this.runtime.view
    if (this.baseline?.scope.individual && this.filter.playerIds?.length === 0) {
      setText('review-caption', t('reviewPickNew'))
      button('review-export').disabled = button('review-pin').disabled = true
      return
    }
    if (page === 'summary') metrics.replaceChildren(summary(s, this.baseline))
    const clampPage = (count: number) => Math.max(0, Math.min(this.page, Math.ceil(count / pageSize) - 1))
    const back = this.loss?.returning ? this.loss : undefined
    if (!series.hidden && page === 'economy') {
      const buys = round ? s.economy.filter(row => row.round === round) : s.economy
      this.page = clampPage(buys.length)
      series.replaceChildren(economy(this.board, buys, this.page))
    } else if (!series.hidden && page === 'fights') {
      const rows = tradeRows(s.trades, select('review-trade-filter').value as TradeFilter, round)
      const position = back ? rows.losses.findIndex(row => row.lossIndex === back.id) : -1
      this.page = position < 0 ? clampPage(rows.count) : Math.floor(position / pageSize)
      series.replaceChildren(trades(this.board, s.trades, rows, this.page))
    }
    this.showFight(true)
    if (back) {
      this.loss = undefined
      const target = series.querySelector<HTMLButtonElement>('[data-buy-for="' + back.id + '"]')
      if (target) {
        target.focus({ preventScroll: true })
        this.panel.scrollTop = back.top
      } else {
        setText('review-caption', t('lossUnavailable'))
        select('review-page').focus()
      }
    }
  }
}
