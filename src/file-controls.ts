import { recordingLine } from './details.js'
import { rawCandidate } from './file-format.js'
import type { Round } from './model.js'
import type { Preview } from './reader.js'
import { Replay } from './playback.js'
import { inRound, preciseTime } from './time.js'
import type { Transport } from './transport.js'
import type { Status } from './wasm-drop/types.js'
import { language, t } from './i18n.js'
import { button, el, input, setText } from './ui.js'

type FileHandlers = {
  replay: (files: File[]) => void
  video: (file: File) => void
  image: (file: File) => Promise<void>
  calibration: (file: File) => Promise<void>
  error: (reason: unknown) => void
}

export function fileControls(handlers: FileHandlers) {
  function open(files: File[], source = '') {
    if (!files.length) return
    const [file] = files
    if (source === 'cal-file') void handlers.calibration(file).catch(handlers.error)
    else if (source === 'image-file' || files.length === 1 && /\.(svg|png|webp)$/i.test(file.name)) {
      void handlers.image(file).catch(handlers.error)
    } else if (!source && files.length === 1 && /\.(mp4|webm)$/i.test(file.name)) handlers.video(file)
    else handlers.replay(files)
  }

  for (const [trigger, id] of [['open', 'file'], ['map-open', 'image-file'], ['cal-open', 'cal-file']]) {
    const picker = input(id)
    button(trigger).onclick = () => picker.click()
    picker.onchange = () => {
      const files = Array.from(picker.files ?? [])
      picker.value = ''
      open(files, id)
    }
  }

  const drop = el('drop')
  // Native file drags hide filenames until drop. Track the latest target so
  // leaving a child after entering its sibling cannot flicker the overlay.
  let hovered: EventTarget | null = null
  let expiry = 0
  function clear() {
    clearTimeout(expiry)
    hovered = null
    if (drop.hidden) return
    drop.hidePopover?.()
    drop.hidden = true
  }
  function hover(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    hovered = e.target
    // A canceled OS drag can stop sending dragover without a final leave or end.
    clearTimeout(expiry)
    expiry = window.setTimeout(clear, 1500)
    if (!drop.hidden) return
    drop.hidden = false
    drop.showPopover?.()
  }
  window.addEventListener('dragenter', hover, true)
  window.addEventListener('dragover', hover, true)
  window.addEventListener('dragleave', e => {
    if (e.relatedTarget instanceof Node && document.contains(e.relatedTarget)) return
    if (e.target === hovered || e.target === window || e.target === document) clear()
  }, true)
  window.addEventListener('dragend', clear, true)
  window.addEventListener('blur', clear)
  window.addEventListener('pagehide', clear)
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear() })
  window.addEventListener('keydown', e => {
    if (!drop.hidden && e.key === 'Escape') {
      e.preventDefault()
      clear()
    }
  }, true)
  window.addEventListener('drop', e => {
    e.preventDefault()
    clear()
    open(Array.from(e.dataTransfer?.files ?? []))
  }, true)
}

type StripState = Omit<Status, 'stage'> & {
  stage: Status['stage'] | 'opening' | 'reading' | 'checking'
  bundle?: boolean
  retry?: () => void
}

export class ImportStrip {
  private panel = el('raw-import')
  private progress = el<HTMLProgressElement>('raw-progress')
  private cancel = button('raw-cancel')
  private proceed = button('raw-continue')
  private dismiss = button('raw-dismiss')
  private retry = button('raw-retry')
  private state?: StripState
  private announced = ''
  private opener?: HTMLElement

  constructor(confirm: () => void, close: (cancelled: boolean) => void) {
    this.proceed.onclick = () => confirm()
    this.retry.onclick = () => this.state?.retry ? this.state.retry() : input('file').click()
    this.dismiss.onclick = this.cancel.onclick = () => close(this.state?.stage !== 'error')
  }

  escape() {
    if (!this.state) return false
    if (this.state.stage === 'error') this.dismiss.click()
    else this.cancel.click()
    return true
  }

  show(state?: StripState) {
    const focused = this.panel.contains(document.activeElement)
    if (!state) {
      this.panel.hidden = true
      this.state = undefined
      this.announced = ''
      if (focused) {
        const opener = this.opener
        const target = opener?.isConnected && opener.getClientRects().length ? opener : button('open')
        target.focus({ preventScroll: true })
      }
      this.opener = undefined
      return
    }
    const opening = !this.state
    if (opening && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      this.opener = document.activeElement
    }
    this.state = state
    this.panel.hidden = false
    this.panel.dataset.stage = state.stage
    this.panel.dataset.source = state.bundle ? 'bundle' : 'direct'
    this.retry.title = t(state.bundle ? 'chooseAgain' : 'chooseAnother')
    setText('raw-retry', this.retry.title)
    const error = state.stage === 'error', prompt = state.stage === 'confirm'
    const label = state.text()
    setText('raw-message', label)
    const milestone = [language, state.stage, state.phase, Math.floor((state.percent ?? 0) / 10)].join('/')
    if (this.announced !== milestone) {
      this.announced = milestone
      setText('raw-status', label)
    }
    setText('raw-last-step', state.lastStep ? t('lastStep', state.lastStep()) : '')
    el('raw-last-step').hidden = !state.lastStep
    this.progress.hidden = prompt || error
    if (state.percent === undefined) this.progress.removeAttribute('value')
    else this.progress.value = state.percent
    el('raw-privacy').hidden = error || !!state.bundle
    el('raw-fallback').hidden = !state.cli
    this.proceed.hidden = !prompt
    this.cancel.hidden = error
    this.dismiss.hidden = this.retry.hidden = !error
    if (opening && error) this.retry.focus({ preventScroll: true })
    if (opening && (prompt || state.bundle && !error) || focused && document.activeElement === this.proceed && !prompt) {
      this.cancel.focus({ preventScroll: true })
    }
  }

  localize() { if (this.state) this.show(this.state) }
}

type Moment = { round: number, offset: number }
export function resumeTime(rounds: Round[], { round, offset }: Moment) {
  const index = round - 1, start = rounds[index]?.start
  if (start === undefined || !Number.isSafeInteger(offset) || offset < 0) return
  const time = start + offset
  return Number.isSafeInteger(time) && inRound(rounds, index, time) ? time : undefined
}

type SwitchHost = {
  transport(): Transport
  read(file: File, preview: Preview): void
  install(replay: Replay, time: number): void
}

/** Keep the old installation (including its ink) until an explicit choice after validation. */
export class BundleHandoff {
  private dialog = el<HTMLDialogElement>('handoff')
  private candidate?: Replay
  private moment?: Moment

  constructor(private host: SwitchHost) {
    for (const entry of document.querySelectorAll<HTMLButtonElement>('[data-enriched]')) {
      entry.onclick = () => {
        if (el('workspace').ariaBusy === 'true') return
        const transport = host.transport()
        transport.play(false)
        const { round, t } = transport.frame()
        this.moment = { round: round.number, offset: Math.floor(t - round.start) }
        this.show()
      }
    }
    const picker = input('enriched-file')
    button('handoff-pick').onclick = () => picker.click()
    picker.onchange = () => {
      const file = picker.files?.[0]
      picker.value = ''
      if (!file || !this.dialog.open || this.candidate || !this.moment) return
      if (rawCandidate(file.name) || !/\.(json|gz)$/i.test(file.name)) {
        el('handoff-source').hidden = false
        setText('handoff-source', t('filesError'))
        return
      }
      const point = this.moment
      this.close()
      host.read(file, {
        show: data => {
          const candidate = new Replay(data)
          this.moment = point
          this.candidate = candidate
          this.show()
        },
        retry: () => {
          this.moment = point
          this.show()
          picker.click()
        },
      })
    }
    button('handoff-start').onclick = () => this.accept(false)
    button('handoff-resume').onclick = () => this.accept(true)
    button('handoff-cancel').onclick = this.dialog.oncancel = () => this.close()
  }

  get open() { return this.dialog.open }

  close() {
    this.candidate = this.moment = undefined
    this.dialog.close()
    setText('handoff-source', '')
    setText('handoff-offset', '')
    setText('handoff-resume', '')
  }

  private show() {
    const data = this.candidate?.data, point = this.moment!
    const available = !data || resumeTime(data.rounds, point) !== undefined
    setText('handoff-art', t(input('assets').checked ? 'artEnabled' : 'artDisabled'))
    el('handoff-guide').hidden = !!data
    el('handoff-source').hidden = button('handoff-start').hidden = !data
    setText('handoff-source', data ? recordingLine(data, undefined, undefined, input('hide-results').checked) : '')
    const cue = t('resumeHere', point.round, preciseTime(point.offset))
    setText('handoff-offset', available ? data ? '' : cue : t('invalidResume'))
    setText('handoff-resume', cue)
    button('handoff-resume').hidden = !data || !available
    button('handoff-pick').hidden = !!data
    this.dialog.showModal()
    el('handoff-copy').scrollTop = 0
  }

  private accept(resume: boolean) {
    const replay = this.candidate
    if (!replay || !this.moment || !this.dialog.open) return
    const time = resume ? resumeTime(replay.data.rounds, this.moment) : replay.data.rounds[0].start
    if (time === undefined) return
    this.close()
    this.host.install(replay, time)
    el('board').focus({ preventScroll: true })
  }
}
