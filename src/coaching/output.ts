/** Lazy, user-triggered review outputs. A pending fragment never operates playback on its own. */
import type { Board } from '../board.js'
import { download } from '../download.js'
import { drawStroke } from '../drawing.js'
import { InkControls } from '../drawing-limits.js'
import type { Stroke } from '../drawing.js'
import { compose, distance, scaling, translation } from '../geometry.js'
import { localized, number, t } from '../i18n.js'
import { preciseTime } from '../time.js'
import type { Trace } from '../review/observations.js'
import type { Transport } from '../transport.js'
import { el, input, select, setText } from '../ui.js'
import type { CoachingFilter, HeatMode } from './index.js'
import { paintFrame } from './frame-export.js'
import { heatLabels } from './strings.js'
import { encodeView, maxCode, parseView, rangeText } from './view-code.js'
import type { View } from './view-code.js'

export const outputMessages = {
  code: ['View code', '보기 코드'],
  warning: ['Open the same replay separately and check the round. A code cannot verify the match. Anyone with the code can read its drawings.',
    '같은 리플레이를 따로 열고 라운드를 확인하세요. 코드로 같은 경기인지 확인할 수 없습니다. 코드를 받은 사람은 그림을 볼 수 있습니다.'],
  ink: ['Include my drawings for this round', '이번 라운드에 그린 내용 포함'],
  create: ['Preview current view', '현재 보기 미리 확인'],
  paste: ['Paste or edit a view code', '보기 코드 붙여넣기 또는 수정'],
  preview: ['Preview this code', '코드 미리 확인'],
  copy: ['Copy view code', '보기 코드 복사'],
  copied: ['Copied the view code.', '보기 코드를 복사했습니다.'],
  manual: ['Select and copy the code above.', '위 코드를 선택해 복사하세요.'],
  select: ['Choose a player in this replay.', '이 리플레이에서 플레이어를 선택하세요.'],
  apply: ['Apply view', '보기 적용'],
  showInk: ['Show shared drawings on the board', '지도에 공유받은 그림 표시'],
  remove: ['Remove shared drawings', '공유받은 그림 지우기'],
  invalid: ['This view does not fit the loaded replay.', '현재 리플레이에 이 보기를 적용할 수 없습니다.'],
  noFile: ['Open the same replay, then apply this view.', '같은 리플레이를 연 뒤 이 보기를 적용하세요.'],
  applied: ['View applied. Playback is paused.', '보기를 적용했습니다. 재생이 일시 정지되었습니다.'],
  noHeat: ['No observed cells for this selection. Heatmap off.', '이 범위에 관측된 칸이 없어 히트맵을 껐습니다.'],
  tooMuch: ['Drawing too large or too short at 25 cm precision. Try without drawings.',
    '그림이 너무 크거나 25cm 단위로 표시하기엔 너무 짧습니다. 그림을 빼고 시도하세요.'],
  strokes: ['Drawing preview · rounded to 25 cm', '그림 미리 보기 · 25cm 단위로 반올림'],
  photo: ['Tactical frame', '전술 화면'],
  caution: ['Only visible positions within the filter and the selected recorded path are drawn. No names, images or sketches. Positions can identify a match.',
    '필터에 맞는 화면 내 위치와 선택한 기록 경로만 표시합니다. 이름, 이미지, 그림은 제외합니다. 위치로 경기를 알아볼 수 있습니다.'],
  removePath: ['Remove path from frame', '전술 화면에서 경로 제거'],
  nextPath: ['Recorded path ready for one preview.', '다음 미리 보기에만 기록된 경로를 표시합니다.'],
  prepare: ['Preview paused frame', '일시 정지 화면 미리 보기'],
  save: ['Save frame · PNG', '화면 저장 · PNG'],
  absent: ['Choose a revealed round with current positions in view.', '결과가 공개되고 현재 위치가 보이는 라운드를 선택하세요.'],
  shown: ['Positions', '위치'],
  between: ['Interpolated', '보간 위치'],
  skipped: ['Unavailable or outside the view', '확인 불가 또는 화면 밖'],
  pathOmitted: ['Selected path omitted by the filter or point limit.', '필터 또는 지점 수 제한으로 선택한 경로를 제외했습니다.'],
  failed: ['Could not save this frame.', '화면을 저장하지 못했습니다.'],
} as const
type Word = keyof typeof outputMessages
const label = (word: Word) => localized(outputMessages[word])

type Host = {
  signal: AbortSignal
  current(): boolean
  allowed(): boolean
  canProduce(): boolean
  takePath(): Trace | undefined
  hasPath(): boolean
  state(): { filter: CoachingFilter, mode: HeatMode | 'off', rounds?: number[] }
  restore(view: View, id?: number): void
  refresh(): void
}

function diagram(canvas: HTMLCanvasElement, strokes: Stroke[]) {
  const points = strokes.flatMap(s => {
    if (s.tool !== 'circle') return s.points
    const [[x, y], b] = s.points, r = distance([x, y], b)
    return [[x - r, y - r], [x + r, y + r]]
  })
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y
  const scale = Math.min(340 / w, 135 / h)
  canvas.width = 400
  canvas.height = 205
  const m = compose(translation(200 - w * scale / 2, 108 - h * scale / 2), compose(scaling(scale), translation(-x, -y)))
  const ctx = canvas.getContext('2d')!
  ctx.lineWidth = 3
  for (const stroke of strokes) drawStroke(ctx, m, stroke)
}

export class Output {
  private root = el('review-output')
  private text: HTMLTextAreaElement
  private preview?: View
  private checked = ''
  private image?: { at: number, matrix: string, path: boolean }
  private revision = 0
  private ink: InkControls

  constructor(private board: Board, private transport: Transport, private host: Host) {
    this.root.innerHTML = `<details open>
      <summary data-word="code"></summary><p data-word="warning"></p>
      <label class="line"><span data-word="ink"></span><input id="view-ink" type="checkbox"></label>
      <button class="wide" id="view-create" data-word="create"></button>
      <label for="view-text" data-word="paste"></label>
      <textarea id="view-text" spellcheck="false" rows="3" autocomplete="off" autocapitalize="off"></textarea>
      <button class="wide" id="view-preview" data-word="preview"></button>
      <div class="review-result" id="view-checked" hidden>
        <p id="view-fields"></p><canvas id="view-diagram" role="img" hidden></canvas>
        <button class="wide" id="view-copy" data-word="copy"></button>
        <label class="line" id="view-choice" hidden><span data-word="select"></span><select id="view-player"></select></label>
        <label class="line" id="view-drawings" hidden><span data-word="showInk"></span><input id="view-show" type="checkbox"></label>
        <button class="wide primary" id="view-apply" data-word="apply"></button>
      </div><button class="wide" id="view-remove" data-word="remove" hidden></button>
      <p id="view-message" role="status"></p>
      </details><details id="frame-options">
      <summary data-word="photo"></summary><p data-word="caution"></p>
      <small id="frame-path" data-word="nextPath" hidden></small>
      <button class="wide" id="frame-remove" data-word="removePath" hidden></button>
      <button class="wide" id="frame-preview" data-word="prepare"></button>
      <canvas id="frame-image" role="img" hidden width="0" height="0"></canvas>
      <p id="frame-message" role="status"></p><button class="wide" id="frame-save" data-word="save" hidden></button>
      </details>`
    this.text = el<HTMLTextAreaElement>('view-text')
    const { signal } = host
    this.ink = new InkControls(board.sketch, signal, time => {
      const { filter, mode } = host.state()
      return encodeView(board.replay.data.rounds, time, filter, mode).length
    }, () => { this.text.value = ''; this.clear() })
    this.ink.watch(transport.frame().t, transport.index)
    const on = (id: string, fn: () => void, event = 'click') => el(id).addEventListener(event, fn, { signal })
    on('view-create', () => this.create())
    on('view-text', () => this.clear(), 'input')
    on('view-ink', () => { this.text.value = ''; this.clear() }, 'change')
    on('view-preview', () => this.inspect())
    on('view-copy', () => this.copy())
    on('view-apply', () => this.apply())
    on('view-remove', () => {
      board.sketch.removeShared()
      el('view-remove').hidden = true
      host.refresh()
    })
    on('frame-remove', () => {
      host.takePath()
      this.release()
      el('frame-preview').focus()
    })
    on('frame-preview', () => this.frame())
    on('frame-save', () => this.save())
    on('frame-options', () => {
      if (!el<HTMLDetailsElement>('frame-options').open) { host.takePath(); this.release() }
    }, 'toggle')
    window.addEventListener('hashchange', () => this.pending(), { signal })
    signal.addEventListener('abort', () => { this.clear(); this.release(); this.root.replaceChildren() })
    this.localize()
    this.pending()
    this.syncScope()
  }

  syncScope() {
    const blocked = !this.host.canProduce()
    for (const id of ['view-create', 'view-copy', 'frame-preview']) el<HTMLButtonElement>(id).disabled = blocked
    if (blocked) this.release()
  }

  private pending() {
    this.clear()
    this.text.value = ''
    if (!location.hash.startsWith('#review=')) return
    try {
      if (location.hash.length > maxCode) throw new TypeError()
      parseView(location.hash, this.board.replay.data.rounds)
      this.text.value = location.hash
      this.message('noFile')
    } catch { this.message('invalid') }
  }

  localize() {
    this.root.querySelectorAll<HTMLElement>('[data-word]').forEach(e => { e.textContent = label(e.dataset.word as Word) })
    const who = select('view-player'), value = who.value
    who.replaceChildren(new Option('–', ''), ...this.board.replay.data.players.map(p =>
      new Option(this.board.info.name(p.id), String(p.id))))
    who.value = value
    this.clear()
    this.release()
    el('view-remove').hidden = !this.board.sketch.hasShared
  }

  private message(key: Word) { setText('view-message', label(key)) }

  private clear() {
    this.revision++
    this.preview = undefined
    this.checked = ''
    el('view-checked').hidden = true
    const canvas = el<HTMLCanvasElement>('view-diagram')
    canvas.width = canvas.height = 0
    canvas.hidden = true
    input('view-show').checked = false
    select('view-player').value = ''
    setText('view-fields', '')
    setText('view-message', '')
  }

  private create() {
    if (!this.host.canProduce()) return
    this.transport.play(false)
    const { replay } = this.board, { filter, mode } = this.host.state()
    this.clear()
    const ink = input('view-ink').checked
    try {
      this.text.value = encodeView(replay.data.rounds, this.transport.frame().t, filter, mode,
        ink ? this.ink.snapshot(this.transport.index) : [])
      this.inspect()
    } catch { this.text.value = ''; this.message(ink ? 'tooMuch' : 'invalid') }
  }

  private inspect() {
    this.clear()
    try {
      const v = parseView(this.text.value, this.board.replay.data.rounds)
      const heat = v.mode === 'off' ? '' : t(heatLabels[v.mode])
      setText('view-fields', ['R' + v.round, '+' + preciseTime(v.offset), t('rounds') + ' ' +
        (v.rounds === 'all' ? t('reviewAllRounds') : v.rounds === 'current' ? t('currentRound') : rangeText(v.rounds)),
        v.side !== 'all' && t(v.side), v.team && t(v.team), heat].filter(Boolean).join(' · '))
      el('view-choice').hidden = !v.pick
      el('view-drawings').hidden = el('view-diagram').hidden = !v.strokes.length
      if (v.strokes.length) {
        const canvas = el<HTMLCanvasElement>('view-diagram')
        diagram(canvas, v.strokes)
        canvas.setAttribute('aria-label', label('strokes') + ' · ' + v.strokes.length)
      }
      this.checked = this.text.value
      this.preview = v
      el('view-checked').hidden = false
    } catch { this.message('invalid') }
  }

  private async copy() {
    if (!this.preview || this.text.value !== this.checked || !this.host.canProduce()) return
    const key = this.revision
    try {
      await navigator.clipboard.writeText(this.checked)
      if (key === this.revision) this.message('copied')
    } catch {
      if (key !== this.revision) return
      this.text.select()
      this.message('manual')
    }
  }

  private apply() {
    const v = this.preview, chosen = Number(select('view-player').value)
    if (!v || this.text.value !== this.checked || !this.host.current()) return
    if (!this.host.allowed()) { this.message('noFile'); return }
    if (v.pick && !this.board.info.players.has(chosen)) { this.message('select'); return }
    if (v.strokes.length && input('view-show').checked) {
      this.board.sketch.showShared(v.round - 1, v.strokes)
      el('view-remove').hidden = false
      this.board.layers.drawings = true
    }
    this.host.restore(v, v.pick ? chosen : undefined)
    this.message('applied')
  }

  heatOff() { this.message('noHeat') }

  showPath() {
    el<HTMLDetailsElement>('frame-options').open = true
    el('frame-path').hidden = el('frame-remove').hidden = false
    const preview = el<HTMLButtonElement>('frame-preview')
    if (preview.disabled) el('frame-remove').focus()
    else preview.focus()
  }

  release() {
    const canvas = el<HTMLCanvasElement>('frame-image')
    this.image = undefined
    if (canvas.width) canvas.width = canvas.height = 0
    canvas.hidden = el('frame-save').hidden = true
    el('frame-path').hidden = el('frame-remove').hidden = !this.host.hasPath()
    canvas.removeAttribute('aria-label')
    el<HTMLButtonElement>('frame-save').disabled = false
    setText('frame-message', '')
  }

  watch(t: number) {
    this.ink.watch(t, this.transport.index)
    if (this.image && (this.transport.running || this.image.at !== t || this.root.hidden ||
        this.image.path && (!this.board.layers.wall || !this.board.evidence?.paths) ||
        el('review-panel').hidden || this.image.matrix !== this.board.camera.matrix.join(','))) this.release()
  }

  private frame() {
    if (!this.host.canProduce()) return
    const trace = this.host.takePath()
    this.release()
    this.transport.play(false)
    const frame = this.transport.frame(), { filter, rounds } = this.host.state()
    const { replay, camera, hideResults } = this.board
    const canvas = el<HTMLCanvasElement>('frame-image')
    const result = rounds?.includes(frame.round.number) &&
      paintFrame(canvas, camera, replay, frame, filter, hideResults, trace)
    if (!result) { setText('frame-message', label('absent')); return }
    const path = result.path ? t('pathButton') + ' · ' + t('pathMeasure', number(result.path)) :
      trace ? label('pathOmitted') : ''
    const description = [label('shown') + ' ' + result.count, label('between') + ' ' + result.interpolated,
      label('skipped') + ' ' + result.missing, path].filter(Boolean).join(' · ')
    this.image = { at: frame.t, matrix: camera.matrix.join(','), path: !!result.path }
    el('frame-remove').hidden = !result.path
    setText('frame-message', description)
    canvas.setAttribute('aria-label', description)
    canvas.hidden = el('frame-save').hidden = false
  }

  private save() {
    this.watch(this.transport.frame().t)
    const image = this.image, canvas = el<HTMLCanvasElement>('frame-image')
    if (!image || !this.host.canProduce()) return
    const save = el<HTMLButtonElement>('frame-save')
    const fail = () => { save.disabled = false; setText('frame-message', label('failed')) }
    save.disabled = true
    setText('frame-message', '')
    try {
      canvas.toBlob(blob => {
        if (image !== this.image || !this.host.canProduce()) return
        this.watch(this.transport.frame().t)
        if (image !== this.image) return
        if (!blob) { fail(); return }
        try { download(blob, 'review-frame.png'); this.release() } catch { fail() }
      }, 'image/png')
    } catch { fail() }
  }
}
