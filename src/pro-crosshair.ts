import type { Board } from './board.js'
import { crosshairSVG, parseCrosshair } from './crosshair.js'
import type { Crosshair } from './crosshair.js'
import { lastAt } from './time.js'
import { label } from './pro-strings.js'
import type { ProKey } from './pro-strings.js'
import { active, button, el, input, setText } from './ui.js'

export const drawer = `
  <section id="crosshair-panel" hidden>
    <h2><span data-pro="crosshair"></span>
      <span class="aim-zoom"><button aria-pressed="true" class="active" data-size="1">1×</button>
        <button aria-pressed="false" data-size="2">2×</button>
        <button aria-pressed="false" data-size="4">4×</button></span>
    </h2>
    <div id="crosshair-preview"></div>
    <label for="crosshair-code" data-pro="share"></label>
    <input id="crosshair-code" type="text" maxlength="1024" placeholder="0;P;…" autocomplete="off"
      spellcheck="false" autocapitalize="off" aria-describedby="crosshair-status">
    <div class="crosshair-actions">
      <button id="crosshair-copy" class="primary" data-pro="copyCode" disabled></button>
      <button id="crosshair-restore" data-pro="restoreCode"></button>
    </div>
    <p id="crosshair-status" role="status"></p>
    <p data-pro="staticAim"></p>
  </section>`

export class CrosshairPreview {
  private card = document.createElement('button')
  private field = input('crosshair-code')
  private selected?: Crosshair
  private id?: number
  private profile?: Crosshair
  private status: ProKey = 'pasteCode'
  private manual = false

  constructor(private board: Board, private open: () => void) {
    this.card.id = 'player-crosshair'
    this.card.className = 'floating'
    this.card.hidden = true
    this.card.innerHTML = '<span></span><small></small><b data-pro="copyCode"></b>'
    el('stage').append(this.card)
    board.overlays.push(this.card)
    const zoom = el('crosshair-panel').querySelectorAll<HTMLButtonElement>('[data-size]')
    for (const option of zoom) option.onclick = () => {
      for (const node of zoom) active(node, node === option)
      el('crosshair-preview').style.setProperty('--magnification', option.dataset.size!)
    }
    this.card.onclick = () => void this.copy(true)
    this.field.oninput = () => {
      this.manual = true
      this.preview(parseCrosshair(this.field.value))
    }
    this.field.onkeydown = e => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      button('crosshair').click()
      button('crosshair').focus()
    }
    button('crosshair-copy').onclick = () => void this.copy(false)
    button('crosshair-restore').onclick = () => this.restore()
    this.restore()
  }

  private async copy(card: boolean) {
    const value = card ? this.selected : this.profile
    if (!value) return
    try {
      await navigator.clipboard.writeText(value.code)
      if (!this.field.isConnected) return
      if (card && this.selected === value) this.card.lastElementChild!.textContent = label('copied')
      if (this.profile === value) this.message('copied')
    } catch {
      if (!this.field.isConnected) return
      if (card && this.selected === value) { this.open(); this.restore() }
      if (this.profile !== value) return
      this.field.select()
      this.message('manualCopy')
    }
  }

  private message(key: ProKey) {
    this.status = key
    setText('crosshair-status', label(key))
  }

  private preview(profile?: Crosshair) {
    this.profile = profile
    el('crosshair-preview').innerHTML = profile ? crosshairSVG(profile) : ''
    button('crosshair-copy').disabled = !profile
    const invalid = !profile && !!this.field.value
    this.field.setAttribute('aria-invalid', String(invalid))
    this.message(invalid ? 'badCode' : !profile ? 'pasteCode' : this.manual ? 'pasted' : 'playerCode')
  }

  private restore() {
    this.manual = false
    this.field.value = this.selected?.code ?? ''
    this.preview(this.selected)
    this.localize()
  }

  localize() {
    this.message(this.status)
    setText('crosshair-restore', label(this.selected ? 'restoreCode' : 'clearCode'))
    const name = this.id ? this.board.info.name(this.id) : ''
    this.card.querySelector('small')!.textContent = name
    this.card.title = name + ' · ' + label('crosshair') + ' · ' + label('copyCode')
  }

  watch(t: number) {
    const id = this.board.follow
    const updates = id && this.board.info.players.get(id)?.crosshairUpdates
    const profile = updates ? lastAt(updates, t) : undefined
    if (id === this.id && profile === this.selected) return
    const changed = this.id !== id
    this.id = id
    this.selected = profile
    this.card.hidden = !profile
    this.card.firstElementChild!.innerHTML = profile ? crosshairSVG(profile) : ''
    this.card.lastElementChild!.textContent = label('copyCode')
    if (changed || !this.manual) this.restore()
    else this.localize()
  }

  dispose() { this.card.remove() }
}
