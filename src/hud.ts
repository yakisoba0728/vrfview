import type { Origin } from './wasm-drop/types.js'
import { coachingAria, coachingCaption, heatLabels } from './coaching/strings.js'
import type { CoachingSnapshot } from './coaching/index.js'
import type { Board } from './board.js'
import { hitDetails, join } from './descriptions.js'
import { details, recordingLine } from './details.js'
import { EventLog } from './event-log.js'
import { clamp, scaleBar } from './geometry.js'
import { language, number, phaseName, t } from './i18n.js'
import type { ReplayEvent } from './model.js'
import { labelFor } from './names.js'
import { preciseTime } from './playback.js'
import type { Frame } from './playback.js'
import { Roster } from './roster.js'
import { RoundStrip } from './round-strip.js'
import { frameClock, Timeline } from './timeline.js'
import { button, el, escapeHTML as esc, image, select, setText } from './ui.js'

export class Hud {
  readonly roster: Roster
  readonly timeline: Timeline
  readonly log: EventLog
  readonly strip: RoundStrip
  private lastRound = -1
  private lastPost = false
  private objectiveKey = ''
  private spotlightEvent?: ReplayEvent
  private preview = ''
  private scale = 0
  private scaleWidth = 0
  private review?: CoachingSnapshot
  private reviewPlayer?: number
  private quick = false

  constructor(private board: Board, private origin?: Origin) {
    this.roster = new Roster(board)
    this.log = new EventLog(board)
    this.timeline = new Timeline(board)
    this.strip = new RoundStrip(board)
    this.localize()
  }

  localize() {
    const { data } = this.board.replay, p = data.provenance
    const partial = this.origin === 'direct-vrf' || ['valplay', 'jsonl'].includes(p.source)
    setText('source', partial ? t('partialReplay') : p.source === 'synthetic' ? t('demo') : p.build?.split('-').at(-1) ?? '')
    el('source').classList.toggle('demo', p.source === 'synthetic')
    this.strip.build()
    this.log.localize()
    this.timeline.localize()
    select('heat-who').replaceChildren(new Option(t('both'), 'all'), new Option(t('attack'), 'attack'),
      new Option(t('defend'), 'defend'), ...data.players.map(p => new Option(this.board.info.name(p.id), String(p.id))))
    select('heat-who').value = String(this.board.heat.who)
    this.provenance()
    this.invalidate()
  }

  provenance() {
    const { data, lives } = this.board.replay
    this.reviewText()
    el('provenance').innerHTML = details(data.provenance, lives.simultaneous, this.board.hideResults, this.origin)
  }

  invalidate() {
    this.objectiveKey = ''
    this.spotlightEvent = undefined
    this.roster.invalidate()
    this.log.invalidate()
    this.strip.invalidate()
  }

  private objective(frame: Frame, remaining?: string) {
    const s = frame.spike
    const { layers } = this.board.replay.data.provenance
    const unknown = layers.plant === 'unavailable' && layers.carry === 'unavailable'
    const heading = s ? t(s.status) : t(unknown ? 'spikeUnknown' : 'noSpike')
    const detail = s?.status === 'carried' && (s.carrier || s.carrierProxy) ? this.board.info.operator(s.carrier, s.carrierProxy) : s?.site ? t('site', s.site) : ''
    const counting = !!remaining && (s?.status === 'planted' || s?.status === 'defusing')
    const note = counting ? join(detail, t(s?.status === 'defusing' ? 'untilExplosion' : 'remaining', remaining)) : detail
    const attempt = s?.attemptStart === undefined ? '' : s.attemptEnd === undefined ? t('unknownDuration') :
      t('attemptTime', ((frame.t - s.attemptStart) / 1000).toFixed(1))
    const actor = s?.defuser || s?.defuserProxy ? t(s.status === 'defusing' ? 'defuserActive' : 'defuser',
      this.board.info.operator(s.defuser, s.defuserProxy)) :
      s?.planter || s?.planterProxy ? t(s.status === 'planting' ? 'planterActive' : 'planter', this.board.info.operator(s.planter, s.planterProxy)) : ''
    const duration = counting ? s?.duration : undefined
    const checkpoint = s?.section === 1 && frame.phase === 'POST-PLANT' ? t('halfDefused') : ''
    const key = [heading, Boolean(note), actor, !!attempt, duration, checkpoint].join()
    if (key !== this.objectiveKey) {
      this.objectiveKey = key
      el('objective').innerHTML = `<strong>${this.board.info.spike()}${esc(heading)}${checkpoint ? '<small>' + esc(checkpoint) + '</small>' : ''}</strong>${note ? '<span id="objective-note"></span>' : ''}
        ${duration ? '<div class="fuse"><i id="fuse-meter"></i></div>' : ''}${actor || attempt ? '<span class="operator" id="operator"></span>' : ''}`
    }
    if (actor || attempt) setText('operator', join(actor, attempt))
    if (note) setText('objective-note', note)
    if (duration) el('fuse-meter').style.width = clamp(frame.clock / (duration * 10), 0, 100) + '%'
    setText('compact-spike', join(heading, s?.site, checkpoint && '½'))
    el('compact-spike').title = join(heading, note, actor, checkpoint, attempt)
  }

  private scoreboard(frame: Frame) {
    const { round, score, phase, spike } = frame, clock = frameClock(frame)
    const hasTeams = frame.players.every(p => p.team)
    const attack = round.attack ?? 'Red'
    setText('attack-score', hasTeams ? String(score[attack]).padStart(2, '0') : '–')
    setText('defend-score', hasTeams ? String(score[attack === 'Red' ? 'Blue' : 'Red']).padStart(2, '0') : '–')
    const attempt = phase !== 'POST-ROUND' && (spike?.status === 'planting' || spike?.status === 'defusing')
    const action = spike && (attempt || spike.status === 'exploded' || spike.status === 'defused') ? t(spike.status) : phaseName(phase)
    setText('phase', action)
    setText('clock', clock.text)
    const node = el('clock')
    node.title = t(clock.hint)
    node.setAttribute('aria-label', join(node.title, clock.text))
    node.parentElement!.classList.toggle('post', phase === 'POST-PLANT')
    this.objective(frame, clock.remaining)
  }

  setReview(snapshot?: CoachingSnapshot, player?: number, quick = false) {
    this.review = snapshot
    this.reviewPlayer = player
    this.quick = quick
    this.reviewText()
  }

  private reviewText() {
    const snapshot = this.review, legend = el('heat-legend')
    const coverage = recordingLine(this.board.replay.data, this.origin, snapshot, this.board.hideResults)
    for (const id of ['review-recording', 'display-recording']) setText(id, coverage)
    const scope = snapshot && join(snapshot.scope.team && t(snapshot.scope.team),
      this.reviewPlayer !== undefined && this.board.info.name(this.reviewPlayer))
    legend.classList.toggle('review', !!snapshot && !this.quick)
    setText('review-caption', snapshot ? join(scope, coachingCaption(language, snapshot),
      this.board.hideResults && t('reviewSpoilers')) : '')
    if (!snapshot) {
      legend.hidden = true
      legend.removeAttribute('aria-label')
      setText('heat-count', '')
      setText('review-legend', '')
      return
    }
    const { grid } = snapshot, summary = join(scope, coachingAria(language, snapshot))
    legend.setAttribute('aria-label', summary)
    if (!this.quick) setText('heat-count', join(t(heatLabels[grid.mode]), number(grid.observations)))
    setText('review-legend', join(summary, grid.offGrid && t('reviewOffGrid', number(grid.offGrid)),
      grid.eventLocations && t('reviewLocations', number(grid.eventLocations))))
  }

  private map(frame: Frame) {
    const { camera, art, layers, heat } = this.board
    const mapName = art.mapName ?? labelFor('maps', this.board.replay.data.map.name, language)
    if (el('map-name').textContent !== mapName) {
      setText('map-name', mapName)
      document.title = mapName + ' · vrfview'
    }
    const preview = image(art.preview, 'preview', mapName)
    if (preview !== this.preview || !preview && el('map-preview').childElementCount) {
      el('map-preview').innerHTML = this.preview = preview
    }
    const map = layers.image && (this.board.custom ? t('local') : art.map ? t('minimap') : '')
    setText('map-mode', map || t(layers.corridors ? 'inferred' : 'world'))
    el('heat-legend').hidden = !layers.heat || !this.review
    if (layers.heat && this.quick && this.review) {
      const count = t(heat.mode === 'positions' ? 'samples' : heat.mode === 'kills' ? 'killCount' : 'deathCount', number(this.review.grid.observations))
      const scope = heat.all ? t('match') : 'R' + frame.round.number
      const who = typeof heat.who === 'number' ? this.board.info.name(heat.who) : heat.who === 'all' ? '' : t(heat.who)
      setText('heat-count', join(who, scope, count))
    }
    if (this.scale !== camera.scale || this.scaleWidth !== camera.width) {
      this.scale = camera.scale
      this.scaleWidth = camera.width
      const { pixels, metres } = scaleBar(this.scale, this.scaleWidth)
      const bar = el('scale')
      bar.querySelector('span')!.style.width = pixels.toFixed(1) + 'px'
      bar.querySelector('b')!.textContent = metres + ' m'
    }
  }

  private spotlight(frame: Frame) {
    const { selectedEvent: e, replay, info, art } = this.board, node = el('spotlight')
    if (!e || e.t !== frame.t) {
      if (!node.hidden) { node.hidden = true; node.replaceChildren() }
      this.spotlightEvent = undefined
      return
    }
    if (this.spotlightEvent === e) return
    this.spotlightEvent = e
    const kill = e.kind === 'kill' ? replay.engagement(e) : undefined
    const title = join(preciseTime(e.t - frame.round.start), kill ? info.name(e.p) + ' → ' + info.name(e.target) : info.describe(e))
    const facts = kill && join(e.weapon ? art.weapon(e.weapon) : info.skill(e)?.name, hitDetails(e),
      kill.meters !== undefined && kill.meters.toFixed(1) + ' m',
      kill.damage !== undefined && t('damageAmount', Math.round(kill.damage)))
    node.innerHTML = `${info.icon(e)}<span><strong>${esc(title)}</strong>
      ${facts ? '<span>' + esc(facts) + '</span>' : ''}</span>${info.badges(e)}`
    node.title = info.detail(e)
    node.hidden = false
  }

  update(frame: Frame, timeline: DOMRect) {
    const changed = frame.index !== this.lastRound
    if (changed) {
      this.lastRound = frame.index
      setText('round-number', 'R' + frame.round.number)
    }
    const post = frame.phase === 'POST-ROUND'
    if (this.board.hideResults && this.lastPost !== post) this.log.invalidate()
    this.lastPost = post
    this.scoreboard(frame)
    this.map(frame)
    this.strip.update(frame)
    this.roster.update(frame)
    this.log.update(frame, changed)
    this.timeline.update(frame, timeline)
    this.spotlight(frame)
    button('next-kill').classList.toggle('active', this.board.selectedEvent?.kind === 'kill')
  }
}
