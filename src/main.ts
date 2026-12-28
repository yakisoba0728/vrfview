import { Art } from './assets.js'
import { Board, defaultLayers } from './board.js'
import { BoardInput } from './board-input.js'
import type { Layer } from './board.js'
import { demo, DEMO_ROUND, DEMO_TIME } from './demo.js'
import { downloadDemo } from './download.js'
import { initializeControls, Inspector, translateControls } from './controls.js'
import type { Panel } from './controls.js'
import type { Tool } from './drawing.js'
import { Hud } from './hud.js'
import { active, button, el, input, select, setDisabled } from './ui.js'
import { errorNotice, initialLanguage, language, number, setLanguage, t as tr } from './i18n.js'
import type { InlineValue, MessageKey, Notice } from './i18n.js'
import { fileControls } from './file-controls.js'
import { MapControls } from './map-controls.js'
import type { Bundle } from './model.js'
import { ReplayReader } from './reader.js'
import { clearGuide, guide } from './reference.js'
import { Transport } from './transport.js'
import { roundEntry } from './time.js'
import { Replay } from './playback.js'
import type { Heat } from './playback.js'
import type { Viewer3D } from './view3d/index.js'
import type { MapSelection } from './view3d/map-loader.js'

const query = new URL(location.href).searchParams
const requested = query.get('bundle')
const canvas = el<HTMLCanvasElement>('board')
const inspector = new Inspector(refresh), dialog = el<HTMLDialogElement>('shortcuts')
let resumeAfterHelp: Transport | undefined
let board!: Board, hud: Hud, maps: MapControls
let transport: Transport
let animation = 0, toastTimeout = 0
let imageryDirty = false
let pointer: BoardInput
let viewer: Viewer3D | undefined
let map3d: MapSelection | null | undefined
let want3d = query.get('view') === '3d', viewRequest = 0
const assetKey = 'vrfview:runtime-imagery'
let assetsEnabled = query.get('assets') !== 'off'
try { if (!query.has('assets')) assetsEnabled = localStorage.getItem(assetKey) !== 'off' } catch { /* Optional browser store. */ }

setLanguage(initialLanguage(query))
initializeControls()
let notice: Notice | undefined
const workspace = el('workspace')
let demoMap: 'Foundry' | 'Bind' = query.get('demo') === 'foundry' ? 'Foundry' : 'Bind'

function message(key?: MessageKey, hold = false, ...values: InlineValue[]) {
  if (!hold && workspace.ariaBusy === 'true') return
  const toast = el('toast')
  clearTimeout(toastTimeout)
  notice = key ? { key, values } : undefined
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

function viewState(show: boolean) {
  document.body.classList.toggle('in-3d', show)
  el('view3d').hidden = !show
  canvas.hidden = show
  active(button('view-2d'), !show)
  active(button('view-3d'), show)
  if (!show) { board.resize(); board.invalidate(); maps.resize() }
  refresh()
}

function viewFailed(reason: unknown) {
  void switchView(false)
  const notice = errorNotice(reason)
  message(notice.key === 'error' ? 'view3dFailed' : notice.key, false, ...notice.values)
}

async function switchView(show: boolean, files?: File[]) {
  const request = ++viewRequest
  want3d = show
  const value = show ? '3d' : '2d'
  if (query.get('view') !== value) {
    query.set('view', value)
    history.replaceState(null, '', '?' + query + location.hash)
  }
  if (!show) {
    if (viewer) map3d = viewer.dispose()
    viewer = undefined
    viewState(false)
    return
  }
  if (viewer) { if (files) viewer.open(files); return }
  try {
    const { Viewer3D } = await import('./view3d/index.js')
    if (request !== viewRequest) return
    pointer.cancel()
    pointer.hide()
    if (maps.calibrating) { maps.cancel(false); syncLayers() }
    if (!el('tools').hidden) drawing(false)
    inspector.show()
    viewer = new Viewer3D(board, { refresh, message, fail: viewFailed })
    viewState(true)
    showStage()
    const pack = query.get('maps3d')
    // Local map packs stay on the viewer origin even when external imagery is off.
    viewer.start(pack === 'off' ? null : pack ?? '', map3d, files, query.get('cal'))
  } catch (reason) { if (request === viewRequest) viewFailed(reason) }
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
  const timeline = hud.timeline.measure()
  if (!viewer) {
    board.draw(frame, now)
    pointer.refreshHover()
    maps.annotate()
    canvas.classList.toggle('zoomed', board.camera.zoom > 1)
    const empty = !board.sketch.count(frame.index)
    setDisabled('undo', empty)
    setDisabled('clear', empty)
  }
  // The 3D label layout reserves the current follow and event cards.
  hud.update(frame, timeline)
  if (viewer) {
    try { viewer.draw(frame, now) } catch (reason) { viewFailed(reason) }
  }
  if (transport.running || (viewer ? viewer.animating : board.animating)) refresh()
}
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
  workspace.scrollTop = 0
}
function follow(id?: number) {
  pointer.hide()
  const target = board.follow === id ? undefined : id
  if (viewer) viewer.focus(target)
  else board.focus(target)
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
  if (which === 'events' && inspector.open) hud.log.filter(undefined, transport.index)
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
  viewer?.cancel()
  el<HTMLDetailsElement>('help3d').open = !!viewer
  transport.play(false)
  guide(board.art, board.info.players.get(board.follow ?? 0)?.agent)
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
  transport.localize()
  viewer?.localize()
  if (notice) el('toast').textContent = tr(notice.key, ...notice.values)
  el('tip').hidden = true
  pointer.hide()
  inspector.localize()
  loadAssets(document.body.classList.contains('pending'))
}
function loadAssets(defer = false) {
  clearGuide()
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
  viewRequest++
  map3d = undefined
  if (viewer) { viewer.dispose(); viewer = undefined; viewState(false); next.resize() }
  transport?.dispose()
  maps?.dispose()
  pointer?.dispose()
  board?.dispose()
  board = next
  const start = synthetic ? data.rounds[DEMO_ROUND].start + DEMO_TIME : roundEntry(data.rounds[0])
  board.hideResults = input('hide-results').checked
  hud = new Hud(board)
  transport = new Transport(board, hud, {
    refresh, showStage, cancel: () => { pointer.cancel(); viewer?.seek() },
    blocked: () => maps?.calibrating || dialog.open,
  }, start)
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
  if (!deferImagery && want3d) void switchView(true)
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
    if (want3d) void switchView(true)
  }
}

const reader = new ReplayReader({
  loading: step => { transport.play(false); workspace.ariaBusy = 'true'; message(step, true) },
  ready: bundle => { workspace.ariaBusy = 'false'; install(bundle) },
  progress: rows => message('readingRows', true, number(rows)),
  fail: notice => { workspace.ariaBusy = 'false'; showAfterLoadError(); message(notice.key, false, ...notice.values) },
})

fileControls({
  replay: files => {
    // A drop with only 3D sidecars has no GLB or manifest for fileControls to identify.
    if (files.every(f => /^(?:map-calibration|ability-specs)\.json$/i.test(f.name))) void switchView(true, files)
    else reader.read(files)
  },
  map3d: files => void switchView(true, files),
  image: file => { if (want3d) void switchView(false); return maps.open(file).then(syncLayers) },
  calibration: file => maps.import(file),
  error,
})

function showDemo(map: typeof demoMap) {
  reader.cancel()
  workspace.ariaBusy = 'false'
  message()
  demoMap = map
  install(demo(demoMap), true)
}
button('demo').onclick = () => showDemo('Bind')
button('foundry').onclick = () => showDemo('Foundry')
button('language').onclick = switchLanguage
button('view-2d').onclick = () => void switchView(false)
button('view-3d').onclick = () => void switchView(true)
button('save-demo').onclick = async () => {
  const save = button('save-demo')
  save.disabled = true
  try { await downloadDemo(demoMap) } catch (reason) { error(reason) }
  finally { save.disabled = false }
}
button('zoom-in').onclick = () => centerZoom(1.25)
button('zoom-out').onclick = () => centerZoom(0.8)
button('reset').onclick = reset
button('following').onclick = reset
button('undo').onclick = () => { board.sketch.undo(transport.index); refresh() }
button('clear').onclick = () => { board.sketch.clear(transport.index); refresh() }
button('help').onclick = help
button('draw').onclick = () => drawing(el('tools').hidden)
button('all-kills').onclick = () => { openPanel('events', button('all-kills')); hud.log.filter('kill', transport.index) }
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
button('current-event').onclick = () => { hud.log.filter(undefined, transport.index); refresh() }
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
  if (detail) Object.assign(board.layers, { guns: true, health: true, labels: true, shots: true, damage: true, cones: true, cells: true, targeting: true })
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
  if (e.repeat && /^(?:Escape|\?|h|\d)$/i.test(e.key)) return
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
  if (viewer?.keydown(e)) return
  if (e.key === ' ') {
    if (e.target instanceof Element && e.target.closest('button, a, summary')) return
    e.preventDefault()
    if (!e.repeat) transport.play(!transport.running)
    return
  }
  const key = e.key.toLowerCase()
  if (key === 'arrowleft' || key === 'arrowright') {
    transport.round(transport.index + (key === 'arrowleft' ? -1 : 1))
  } else if (key === 'j' || key === 'l') transport.skip(key === 'j' ? -5000 : 5000)
  else if (key === 'v') button('live').click()
  else if (key === 'k') button('next-kill').click()
  else if (key === 'p') button('plant').click()
  else if (key === 'f') button('first-hit').click()
  else if (key === 'b') button('lead-in').click()
  else if (key === ',' || key === '.') transport.marker(key === ',' ? -1 : 1)
  else if (key === '[' || key === ']') transport.step(key === '[' ? -1 : 1)
  else if (key === 'r') reset()
  else if (key === 'h' && !viewer) toggleHeat()
  else if (/^\d$/.test(key)) {
    const id = hud.roster.hotkeys[(Number(key) + 9) % 10]
    if (id) follow(id)
  } else return
  e.preventDefault()
}

// A URL-selected match should not trigger any requests for the demo's portraits.
document.body.classList.toggle('pending', !!requested)
install(demo(demoMap), true, !!requested)
document.addEventListener('visibilitychange', () => transport.resumeClock())
window.addEventListener('online', () => {
  if (assetsEnabled && ['fallback', 'partial'].includes(board.art.status)) loadAssets()
})
new ResizeObserver(() => { board.resize(); maps.resize(); refresh() }).observe(canvas)
// HUD layout can change after painting, including on a paused frame.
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
if (requested) void reader.open(requested, location.href)
