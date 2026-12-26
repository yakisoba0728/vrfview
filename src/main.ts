import { Art } from './assets.js'
import { Board, defaultLayers } from './board.js'
import { BoardInput } from './board-input.js'
import type { Layer } from './board.js'
import { demo, DEMO_ROUND, DEMO_TIME } from './demo.js'
import { downloadDemo } from './download.js'
import { guide, initializeControls, Inspector, translateControls } from './controls.js'
import type { Panel } from './controls.js'
import type { Tool } from './drawing.js'
import { Hud } from './hud.js'
import { active, button, el, input, select } from './ui.js'
import { errorNotice, initialLanguage, language, number, setLanguage, t as tr, ViewerError } from './i18n.js'
import type { InlineValue, MessageKey, Notice } from './i18n.js'
import { bundleUrl } from './importers.js'
import { MapControls } from './map-controls.js'
import type { Bundle } from './model.js'
import { ReplayReader } from './reader.js'
import { Transport } from './transport.js'
import { Replay } from './playback.js'
import type { Heat } from './playback.js'

const query = new URL(location.href).searchParams
const canvas = el<HTMLCanvasElement>('board')
const inspector = new Inspector(refresh), dialog = el<HTMLDialogElement>('shortcuts')
let resumeAfterHelp: Transport | undefined
let board!: Board, hud: Hud, maps: MapControls
let transport: Transport
let animation = 0, toastTimeout = 0
let imageryDirty = false
let pointer: BoardInput
const assetKey = 'vrfview:runtime-imagery'
let assetsEnabled = query.get('assets') !== 'off'
try { if (!query.has('assets')) assetsEnabled = localStorage.getItem(assetKey) !== 'off' } catch { /* Optional browser store. */ }

setLanguage(initialLanguage(query))
initializeControls()
let notice: Notice | undefined
let demoMap: 'Foundry' | 'Bind' = query.get('demo') === 'foundry' ? 'Foundry' : 'Bind'

function message(key?: MessageKey, hold = false, ...values: InlineValue[]) {
  const toast = el('toast')
  clearTimeout(toastTimeout)
  notice = key ? { key, values } : undefined
  el('workspace').setAttribute('aria-busy', String(hold))
  toast.hidden = !key
  toast.textContent = key ? tr(key, ...values) : ''
  if (key && !hold) toastTimeout = window.setTimeout(() => { toast.hidden = true; notice = undefined }, 3800)
}

function error(reason: unknown) {
  const { key, values } = errorNotice(reason)
  message(key, false, ...values)
}

function refresh() {
  if (!animation) animation = requestAnimationFrame(render)
}
function render(now: number) {
  animation = 0
  if (imageryDirty) {
    imageryDirty = false
    const { art } = board
    el('asset-state').textContent = tr(art.status)
    el('asset-state').dataset.state = art.status
    maps.artworkChanged()
    if (dialog.open) guide(art)
    hud.invalidate()
  }
  const frame = transport.tick(now)
  board.draw(frame, now)
  maps.annotate()
  hud.update(frame)
  canvas.classList.toggle('zoomed', board.camera.zoom > 1)
  button('undo').disabled = button('clear').disabled = !board.sketch.count(frame.index)
  if (transport.running || board.animating) refresh()
}
const frame = () => transport.frame()
function setTool(tool: Tool) {
  pointer.cancel()
  board.sketch.tool = tool
  if (tool !== 'pan') { board.layers.drawings = true; syncLayers() }
  canvas.classList.toggle('draw', tool !== 'pan')
  for (const node of document.querySelectorAll<HTMLElement>('[data-tool]')) active(node, node.dataset.tool === tool)
  refresh()
}
function showStage() {
  // On small displays the roster sits below the map in the same scroll area.
  el('workspace').scrollTop = 0
}
function follow(id?: number) {
  pointer.hide()
  board.focus(board.follow === id ? undefined : id)
  if (board.follow) showStage()
  refresh()
}
function reset() { follow() }
function centerZoom(ratio: number) {
  board.zoom(ratio)
  refresh()
}
function syncLayers() {
  for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
    box.checked = board.layers[box.dataset.layer as Layer]
  }
  active(button('watch'), board.preset === 'watch')
  active(button('analyze'), board.preset === 'analyze')
  el('custom-preset').hidden = board.preset !== 'custom'
  active(button('heat'), board.layers.heat)
  select('trail').value = String(board.trail)
  select('heat-who').value = String(board.heat.who)
  select('measure').value = board.heat.mode
  input('heat-all').checked = board.heat.all
  board.invalidate()
  refresh()
}
function toggleHeat() { board.layers.heat = !board.layers.heat; syncLayers() }

function openPanel(which: Panel, trigger: HTMLElement) {
  if (!el('tools').hidden) drawing(false)
  pointer.hide()
  if (maps.calibrating) { maps.cancel(false); syncLayers() }
  canvas.classList.remove('draw')
  inspector.show(which, trigger)
  if (which === 'events' && inspector.open) hud.log.filter(undefined, frame().index)
}
function drawing(show: boolean) {
  if (show && maps.calibrating) return
  if (show) { transport.play(false); inspector.show(); showStage() }
  el('tools').hidden = !show
  button('draw').setAttribute('aria-expanded', String(show))
  button('draw').classList.toggle('active', show)
  setTool(show ? 'pen' : 'pan')
}
function help() {
  resumeAfterHelp = transport.running ? transport : undefined
  pointer.hide()
  transport.play(false)
  guide(board.art)
  dialog.showModal()
}
function switchLanguage() {
  setLanguage(language === 'ko' ? 'en' : 'ko', true)
  if (query.has('lang')) {
    query.set('lang', language)
    history.replaceState(null, '', '?' + query + location.hash)
  }
  translateControls()
  hud.localize()
  maps.localize()
  button('play').setAttribute('aria-label', tr(transport.running ? 'pause' : 'play'))
  if (notice) el('toast').textContent = tr(notice.key, ...notice.values)
  el('tip').hidden = true
  pointer.hide()
  inspector.localize()
  loadAssets(document.body.classList.contains('pending'))
}
function loadAssets(defer = false) {
  el('legend').replaceChildren()
  board.art.dispose()
  const art = board.art = new Art()
  input('assets').checked = assetsEnabled
  const changed = () => {
    if (board.art !== art) return
    imageryDirty = true
    refresh()
  }
  if (assetsEnabled && !defer) void art.load(board.replay.data, changed)
  changed()
}

function install(data: Bundle, synthetic = false, deferImagery = false) {
  const next = new Board(canvas, new Replay(data))
  transport?.dispose()
  maps?.dispose()
  pointer?.dispose()
  board?.dispose()
  board = next
  const start = synthetic ? data.rounds[DEMO_ROUND].start + DEMO_TIME : data.rounds[0].live ?? data.rounds[0].start
  board.hideResults = input('hide-results').checked
  hud = new Hud(board)
  transport = new Transport(board, hud, { refresh, showStage, cancel: () => pointer.cancel(), blocked: () => maps?.calibrating || dialog.open }, start)
  maps = new MapControls(board, {
    refresh, message,
    begin: () => { inspector.show(); transport.play(false); drawing(false); canvas.classList.add('draw') },
    done: () => { canvas.classList.remove('draw'); inspector.show('map', button('map-settings')); syncLayers() },
  })
  pointer = new BoardInput(board, maps, transport, { refresh, follow })
  showStage()
  inspector.show()
  button('save-demo').hidden = !synthetic
  syncLayers()
  drawing(false)
  loadAssets(deferImagery)
  const initialURL = document.body.classList.contains('pending')
  if (!deferImagery) document.body.classList.remove('pending')
  if (!synthetic) {
    const partial = ['valplay', 'jsonl'].includes(data.provenance.source)
    if (partial) message('partialLoaded')
    else if (initialURL) message()
    else message('loaded', false, data.players.length, data.rounds.length)
  }
}

function showAfterLoadError() {
  if (document.body.classList.contains('pending')) {
    document.body.classList.remove('pending')
    loadAssets()
  }
}

const reader = new ReplayReader({
  ready: bundle => install(bundle),
  progress: rows => message('readingRows', true, number(rows)),
  fail: notice => { showAfterLoadError(); message(notice.key, false, ...notice.values) },
})

function readReplay(files: File[]) {
  transport.play(false)
  message('reading', true)
  reader.read(files)
}

function openFiles(files: File[]) {
  if (!files.length) return
  if (files.length === 1 && /\.(svg|png|webp)$/i.test(files[0].name)) {
    void maps.open(files[0]).then(syncLayers).catch(error)
  } else readReplay(files)
}

function showDemo(map: typeof demoMap) {
  reader.cancel()
  message()
  demoMap = map
  install(demo(demoMap), true)
}
button('demo').onclick = () => showDemo('Bind')
button('foundry').onclick = () => showDemo('Foundry')
button('language').onclick = switchLanguage
button('save-demo').onclick = async () => {
  const save = button('save-demo')
  save.disabled = true
  try { await downloadDemo(demoMap) } catch (reason) { error(reason) }
  finally { save.disabled = false }
}
button('open').onclick = () => input('file').click()
button('map-open').onclick = () => input('image-file').click()
button('cal-open').onclick = () => input('cal-file').click()
for (const id of ['file', 'image-file', 'cal-file']) {
  input(id).onchange = () => {
    const files = Array.from(input(id).files ?? [])
    if (id === 'cal-file' && files[0]) void maps.import(files[0]).catch(error)
    else openFiles(files)
    input(id).value = ''
  }
}
let drag = 0
window.addEventListener('dragenter', e => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  drag++
  el('drop').hidden = false
})
window.addEventListener('dragover', e => e.preventDefault())
window.addEventListener('dragleave', () => { drag = Math.max(0, drag - 1); if (!drag) el('drop').hidden = true })
window.addEventListener('drop', e => {
  e.preventDefault()
  drag = 0
  el('drop').hidden = true
  openFiles(Array.from(e.dataTransfer?.files ?? []))
})

button('zoom-in').onclick = () => centerZoom(1.25)
button('zoom-out').onclick = () => centerZoom(0.8)
button('reset').onclick = reset
button('following').onclick = reset
button('undo').onclick = () => { board.sketch.undo(frame().index); refresh() }
button('clear').onclick = () => { board.sketch.clear(frame().index); refresh() }
button('help').onclick = help
button('draw').onclick = () => drawing(el('tools').hidden)
button('all-kills').onclick = () => { openPanel('events', button('all-kills')); hud.log.filter('kill', frame().index) }
for (const side of ['attack', 'defend']) {
  button('compact-' + side).onclick = () => {
    const group = el(side + '-players')
    group.parentElement!.scrollIntoView({ block: 'start' })
    group.querySelector('button')?.focus({ preventScroll: true })
  }
}
button('dismiss').onclick = () => dialog.close()
dialog.onclose = () => {
  if (transport === resumeAfterHelp) transport.play(true)
  resumeAfterHelp = undefined
}
input('hide-results').onchange = () => { board.hideResults = input('hide-results').checked; hud.invalidate(); refresh() }
button('current-event').onclick = () => { hud.log.filter(undefined, frame().index); refresh() }
button('close').onclick = () => inspector.close()
button('heat').onclick = toggleHeat
input('assets').onchange = () => {
  assetsEnabled = input('assets').checked
  try { localStorage.setItem(assetKey, assetsEnabled ? 'on' : 'off') } catch { /* session-only */ }
  loadAssets()
}
function preset(detail = false) {
  board.preset = detail ? 'analyze' : 'watch'
  board.layers = defaultLayers()
  if (detail) Object.assign(board.layers, { guns: true, health: true, labels: true, shots: true, damage: true, cones: true, cells: true })
  board.trail = detail ? 3 : 0
  board.heat = { mode: 'positions', who: 'all', all: false }
  syncLayers()
}
button('watch').onclick = () => preset()
button('analyze').onclick = () => preset(true)
button('defaults').onclick = () => {
  board.hideResults = input('hide-results').checked = input('skip-buy').checked = false
  hud.invalidate()
  preset()
}
select('trail').onchange = () => { board.preset = 'custom'; board.trail = Number(select('trail').value); syncLayers() }
for (const id of ['measure', 'heat-who', 'heat-all']) {
  el(id).onchange = () => {
    const who = select('heat-who').value
    board.heat = { mode: select('measure').value as Heat['mode'], who: Number(who) || who as Heat['who'], all: input('heat-all').checked }
    board.layers.heat = true
    syncLayers()
  }
}
for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
  box.onchange = () => {
    if (box.dataset.layer !== 'heat') board.preset = 'custom'
    board.layers[box.dataset.layer as Layer] = box.checked
    syncLayers()
  }
}
select('event-filter').onchange = () => {
  hud.log.filter(select('event-filter').value, Number(select('event-round').value))
  refresh()
}
select('event-player').onchange = select('event-round').onchange = () => {
  const filter = document.querySelector<HTMLElement>('[data-filter].active')?.dataset.filter
  hud.log.filter(filter ?? 'all', Number(select('event-round').value))
  refresh()
}

document.addEventListener('click', event => {
  const node = event.target instanceof Element && event.target.closest('button')
  if (!node) return
  const d = node.dataset
  if (d.panel) openPanel(d.panel as Panel, node)
  if (d.round) transport.round(Number(d.round))
  if (d.time) {
    const event = d.kill !== undefined ? board.replay.killList[Number(d.kill)] :
      d.entry !== undefined ? hud.log.event(Number(d.entry)) : undefined
    transport.jump(Number(d.time), event)
  }
  if (d.player) follow(Number(d.player))
  if (d.tool) setTool(d.tool as Tool)
  if (d.filter) { hud.log.filter(d.filter, Number(select('event-round').value)); refresh() }
})

window.onkeydown = e => {
  if (dialog.open || e.defaultPrevented || e.isComposing) return
  if (e.key === 'Escape') {
    if (pointer.dismiss()) return
    if (maps.calibrating) maps.cancel()
    else if (inspector.open) inspector.close()
    else if (!el('tools').hidden) drawing(false)
    else reset()
    return
  }
  if (maps.calibrating || e.altKey) return
  if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('select, textarea, input, dialog'))) return
  if (e.key === '?' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); help(); return }
  if (e.metaKey || e.ctrlKey) {
    if (!e.shiftKey && e.key.toLowerCase() === 'z' && !el('tools').hidden && !button('undo').disabled) { e.preventDefault(); button('undo').click() }
    return
  }
  if (e.key === ' ') {
    if (e.target instanceof Element && e.target.closest('button, a, summary')) return
    e.preventDefault()
    if (!e.repeat) transport.play(!transport.running)
    return
  }
  const key = e.key.toLowerCase()
  if (key === 'arrowleft' || key === 'arrowright') {
    transport.round(frame().index + (key === 'arrowleft' ? -1 : 1))
  } else if (key === 'j' || key === 'l') transport.skip(key === 'j' ? -5000 : 5000)
  else if (key === 'v') button('live').click()
  else if (key === 'k') button('next-kill').click()
  else if (key === 'p') button('plant').click()
  else if (key === 'f') button('first-hit').click()
  else if (key === 'b') button('lead-in').click()
  else if (key === ',' || key === '.') transport.marker(key === ',' ? -1 : 1)
  else if (key === '[' || key === ']') transport.step(key === '[' ? -1 : 1)
  else if (key === 'r') reset()
  else if (key === 'h') toggleHeat()
  else if (/^\d$/.test(key)) {
    const id = hud.roster.hotkeys[(Number(key) + 9) % 10]
    if (id) follow(id)
  } else return
  e.preventDefault()
}

// A URL-selected match should not trigger any requests for the demo's portraits.
document.body.classList.toggle('pending', !!query.get('bundle'))
install(demo(demoMap), true, !!query.get('bundle'))
document.addEventListener('visibilitychange', () => transport.resumeClock())
window.addEventListener('online', () => {
  if (assetsEnabled && ['fallback', 'partial'].includes(board.art.status)) loadAssets()
})
new ResizeObserver(() => { board.resize(); maps.resize(); refresh() }).observe(canvas)
// The HUD measures the current frame after drawing. Repaint its newly occupied
// areas once even if the user pauses exactly when a panel or callout appears.
const overlays = new ResizeObserver(refresh)
for (const node of board.overlays) overlays.observe(node)
// Moving between displays can change the backing resolution without a CSS resize.
function trackResolution() {
  const query = matchMedia('(resolution: ' + devicePixelRatio + 'dppx)')
  query.addEventListener('change', () => { trackResolution(); resize() }, { once: true })
}
function resize() {
  pointer.hide()
  board.resize()
  maps.resize()
  hud.strip.reveal()
  hud.log.resize()
  refresh()
}
trackResolution()
window.addEventListener('resize', resize)
if (query.get('bundle')) {
  try {
    const address = bundleUrl(query.get('bundle')!, location.href)
    message('opening', true)
    const signal = reader.begin()
    void fetch(address, { redirect: 'error', signal }).then(async response => {
      if (!response.ok) throw new ViewerError('serverError', response.status)
      const blob = await response.blob()
      if (!signal.aborted) readReplay([new File([blob], 'replay.vrfview.json')])
    }).catch(reason => {
      if (!signal.aborted) { showAfterLoadError(); error(reason) }
    })
  } catch (reason) { showAfterLoadError(); error(reason) }
}
