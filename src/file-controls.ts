import type { Status } from './wasm-drop/types.js'
import { language, t } from './i18n.js'
import { button, el, input, setText } from './ui.js'

type FileHandlers = {
  replay: (files: File[]) => void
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
    } else handlers.replay(files)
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

  let depth = 0
  const drop = el('drop')
  function clear() {
    depth = 0
    drop.hidden = true
  }
  window.addEventListener('dragenter', e => {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    depth++
    drop.hidden = false
  })
  window.addEventListener('dragover', e => e.preventDefault())
  window.addEventListener('dragleave', () => {
    if (depth > 0) depth--
    if (!depth) drop.hidden = true
  })
  window.addEventListener('dragend', clear)
  window.addEventListener('blur', clear)
  window.addEventListener('drop', e => {
    e.preventDefault()
    clear()
    open(Array.from(e.dataTransfer?.files ?? []))
  })
}

export class ImportStrip {
  private panel = el('raw-import')
  private progress = el<HTMLProgressElement>('raw-progress')
  private cancel = button('raw-cancel')
  private proceed = button('raw-continue')
  private dismiss = button('raw-dismiss')
  private retry = button('raw-retry')
  private state?: Status
  private announced = ''
  private opener?: HTMLElement

  constructor(confirm: () => void, close: (cancelled: boolean) => void) {
    this.proceed.onclick = () => confirm()
    this.retry.onclick = () => input('file').click()
    this.dismiss.onclick = this.cancel.onclick = () => close(this.state?.stage !== 'error')
  }

  escape() {
    if (!this.state) return false
    if (this.state.stage === 'error') this.dismiss.click()
    else this.cancel.click()
    return true
  }

  show(state?: Status) {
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
    el('raw-privacy').hidden = error
    el('raw-fallback').hidden = !state.cli
    this.proceed.hidden = !prompt
    this.cancel.hidden = error
    this.dismiss.hidden = this.retry.hidden = !error
    if (opening && error) this.retry.focus({ preventScroll: true })
    if (opening && prompt || focused && document.activeElement === this.proceed && !prompt) {
      this.cancel.focus({ preventScroll: true })
    }
  }

  localize() { if (this.state) this.show(this.state) }
}
