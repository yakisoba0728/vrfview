import type { EvidencePanel } from './review/panel.js'
import { DeferredInspect, DeferredReview } from './coaching/lazy.js'
import { Art } from './assets.js'
import { Board } from './board.js'
import { BoardInput } from './board-input.js'
import type { Layer } from './board.js'
import { demo, DEMO_ROUND, DEMO_TIME } from './demo.js'
import { downloadDemo } from './download.js'
import { applyPreset, focusDrawingTool, initializeControls, Inspector, shortcutKey, translateControls, UtilityLayers } from './controls.js'
import type { Panel } from './controls.js'
import type { Tool } from './drawing.js'
import { Hud } from './hud.js'
import { active, button, el, input, select, setDisabled } from './ui.js'
import { errorNotice, initialLanguage, language, number, setLanguage, t as tr } from './i18n.js'
import type { InlineValue, MessageKey, Notice } from './i18n.js'
import { BundleHandoff, fileControls, ImportStrip } from './file-controls.js'
import { MapControls } from './map-controls.js'
import type { Origin } from './wasm-drop/types.js'
import { ReplayReader } from './reader.js'
import { BookmarkControls, Transport } from './transport.js'
import { roundEntry } from './time.js'
import { Replay } from './playback.js'
import type { Heat } from './playback.js'

const query = new URL(location.href).searchParams
const requested = query.get('bundle')
const canvas = el<HTMLCanvasElement>('board')
const inspector = new Inspector(refresh), dialog = el<HTMLDialogElement>('shortcuts')
let resumeAfterHelp: Transport | undefined
let reference: typeof import('./reference.js') | undefined
let board!: Board, hud: Hud, maps: MapControls
let transport: Transport, coaching: DeferredReview, evidence: EvidencePanel | undefined
let reviewUI: typeof import('./review/panel.js') | undefined
let pro: import('./pro.js').ProTools | undefined
async function togglePro(file?: File, preload = false) {
  const current = board
  try {
    const { ProTools } = await import('./pro.js')
    if (board !== current) return
    pro ??= new ProTools(board, transport, refresh, id => {
      if (board.follow !== id) follow(id)
    }, () => utility.edit('height', !board.layers.height), () => inspector.show())
    if (preload) refresh()
    else pro.toggle(file)
  } catch { message('unavailable') }
}
button('pro').onclick = () => void togglePro()
let generation = 0
let animation = 0, toastTimeout = 0
let imageryDirty = false
let pointer: BoardInput, utility: UtilityLayers, bookmarks: BookmarkControls
const assetKey = 'vrfview:runtime-imagery'
let assetsEnabled = query.getAll('assets').includes('on') && !query.getAll('assets').includes('off')
try { if (!query.has('assets')) assetsEnabled = localStorage.getItem(assetKey) === 'on' } catch { /* Optional browser store. */ }
let localOnly = false

setLanguage(initialLanguage(query))
const boardInspect = new DeferredInspect(refresh, follow, () => message('inspectUnavailable'))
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
  toast.classList.toggle('import-status', !el('raw-import').hidden && el('raw-message').textContent === toast.textContent)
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
    if (board.sketch.penActive) board.invalidate()
    const { art } = board
    el('asset-state').textContent = tr(art.status)
    el('asset-state').dataset.state = art.status
    maps.artworkChanged()
    if (dialog.open) reference?.guide(art)
    hud.invalidate()
  }
  const frame = transport.tick(now)
  pro?.watch(frame)
  coaching.watch(frame)
  bookmarks.watch(frame)
  evidence?.watch(frame)
  const timeline = hud.timeline.measure()
  board.draw(frame, now, transport.running)
  evidence?.painted()
  pointer.refreshHover()
  maps.annotate()
  hud.update(frame, timeline)
  boardInspect.watch(frame)
  canvas.classList.toggle('zoomed', board.camera.zoom > 1)
  const empty = !board.sketch.count(frame.index)
  setDisabled('undo', empty)
  setDisabled('clear', empty)
  if (transport.running || board.animating) refresh()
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
  if (!board.layers.wall || board.evidence?.paths === false) coaching.invalidateFrame()
  for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
    const layer = box.dataset.layer as Layer
    box.checked = board.layers[layer]
    box.disabled = !utility.available(layer)
    if (box.disabled) box.setAttribute('aria-description', tr('unavailable'))
    else box.removeAttribute('aria-description')
  }
  button('restore-layers').setAttribute('aria-disabled', String(!utility.canRestore))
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
function toggleHeat() {
  board.layers.heat = !board.layers.heat
  if (board.layers.heat) coaching.useQuick(false)
  syncLayers()
}

function openPanel(which: Panel, trigger: HTMLElement) {
  if (notice && ['loaded', 'rawLoaded', 'partialLoaded'].includes(notice.key)) message()
  if (!el('tools').hidden) drawing(false)
  pointer.hide()
  if (maps.calibrating) { maps.cancel(false); syncLayers() }
  canvas.classList.remove('draw')
  pro?.closePanel()
  inspector.show(which, trigger)
  if (which === 'review' && inspector.open) coaching.open(trigger.id)
  if (which === 'events' && inspector.open) hud.log.filter(undefined, transport.index)
}
function drawing(show: boolean, moveFocus = false) {
  if (show && maps.calibrating) return
  if (show) { transport.play(false); inspector.show(); showStage() }
  el('tools').hidden = !show
  button('draw').setAttribute('aria-expanded', String(show))
  button('draw').classList.toggle('active', show)
  setTool(show ? 'pen' : 'pan')
  if (moveFocus) {
    if (show) focusDrawingTool()
    else button('draw').focus({ preventScroll: true })
  }
}
async function help() {
  resumeAfterHelp = transport.running ? transport : undefined
  pointer.hide()
  transport.play(false)
  dialog.showModal()
  const legend = el('legend')
  legend.ariaBusy = 'true'
  try {
    reference ??= await import('./reference.js')
    if (dialog.open) reference.guide(board.art, board.info.players.get(board.follow ?? 0)?.agent)
  } catch {
    legend.textContent = tr('unavailable')
  } finally {
    legend.ariaBusy = 'false'
  }
}
function updateOverride(key: 'lang' | 'assets', value: string) {
  if (!query.has(key)) return true
  const next = new URL(location.href)
  next.searchParams.set(key, value)
  try { history.replaceState(history.state, '', next) } catch { return false }
  query.set(key, value)
  return true
}
function switchLanguage() {
  setLanguage(language === 'ko' ? 'en' : 'ko', true)
  updateOverride('lang', language)
  translateControls()
  strip.localize()
  hud.localize()
  pro?.localize()
  coaching.localize()
  evidence?.localize()
  maps.localize()
  transport.localize()
  bookmarks.localize()
  syncLayers()
  if (notice) el('toast').textContent = tr(notice.key, ...notice.values)
  el('tip').hidden = true
  inspector.localize()
  loadAssets(document.body.classList.contains('pending'))
  // Recheck the backing size on relabel. A display scale change can leave the CSS size unchanged.
  resize()
}
function loadAssets(defer = false) {
  reference?.clearGuide()
  board.art.dispose()
  const art = board.art = new Art()
  input('assets').checked = assetsEnabled && !localOnly
  const changed = () => {
    if (board.art !== art) return
    coaching.catalogs()
    imageryDirty = true
    refresh()
  }
  if (assetsEnabled && !localOnly && !defer) void art.load(board.replay.data, changed)
  changed()
}

function install(replay: Replay, synthetic = false, deferImagery = false, origin?: Origin) {
  // Finish all data-dependent preparation before changing the shared canvas or the active controls.
  const { data } = replay
  const next = new Board(canvas, replay, reviewUI?.evidenceLayer(data))
  handoff.close()
  const carry = coaching?.dispose(!synthetic)
  const installed = ++generation
  evidence?.dispose()
  pro?.dispose()
  pro = undefined
  transport?.dispose()
  maps?.dispose()
  pointer?.dispose()
  board?.dispose()
  board = next
  // A prior artwork preference must never cause a request for a newly dropped recording.
  localOnly = origin === 'direct-vrf'
  board.resize()
  const start = synthetic ? data.rounds[DEMO_ROUND].start + DEMO_TIME : roundEntry(data.rounds[0])
  board.hideResults = input('hide-results').checked
  hud = new Hud(board, origin)
  transport = new Transport(board, hud, {
    refresh, showStage, message, cancel: () => pointer.cancel(), blocked: () => maps?.calibrating || dialog.open || handoff.open,
    seek: time => { coaching.seek(time); evidence?.clear() },
    playing: () => { coaching.invalidateFrame(); evidence?.clear() },
  }, start)
  bookmarks = new BookmarkControls(board, transport, message)
  utility = new UtilityLayers(board, syncLayers, () => message('layerUnavailable'))
  boardInspect.install(board, transport)
  evidence = reviewUI && new reviewUI.EvidencePanel(board, transport, refresh, () => { utility.custom(); syncLayers() })
  maps = new MapControls(board, {
    refresh, message,
    begin: () => { inspector.show(); transport.play(false); drawing(false); canvas.classList.add('draw') },
    done: () => { canvas.classList.remove('draw'); inspector.show('map', button('map-settings')); syncLayers() },
  })
  coaching = new DeferredReview(board, hud, transport, installed, {
    refresh, syncLayers, current: () => installed === generation && board === next,
    canApply: () => !synthetic && !maps.calibrating && !dialog.open && !handoff.open &&
      el('workspace').ariaBusy !== 'true' && el('raw-import').hidden,
  }, carry)
  pointer = new BoardInput(board, maps, transport, { refresh, follow, inspect: world => coaching.inspect(world) })
  if (data.players.some(p => p.crosshairUpdates?.length)) void togglePro(undefined, true)
  showStage()
  inspector.show()
  button('save-demo').hidden = !synthetic
  el('drop-hint').hidden = !synthetic
  preset()
  drawing(false)
  loadAssets(deferImagery)
  const initialURL = document.body.classList.contains('pending')
  if (!deferImagery) document.body.classList.remove('pending')
  if (!synthetic) {
    const partial = ['valplay', 'jsonl'].includes(data.provenance.source)
    if (origin === 'direct-vrf') message('rawLoaded')
    else if (partial) message('partialLoaded')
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

const strip = new ImportStrip(() => void reader.confirm(), cancelled => {
  reader.cancel()
  showAfterLoadError()
  message(cancelled ? 'rawCancelled' : undefined)
})
const reader = new ReplayReader({
  prepareReview: async () => { reviewUI ??= await import('./review/panel.js') },
  raw: state => {
    strip.show(state)
    workspace.ariaBusy = String(!!state && state.stage !== 'error')
    if (state?.stage === 'error') showAfterLoadError()
    if (state && notice) message(undefined, true)
  },
  loading: step => {
    transport.play(false)
    workspace.ariaBusy = 'true'
    strip.show({ bundle: true, stage: step, text: () => tr(step) })
    message(step, true)
  },
  ready: (bundle, origin) => { workspace.ariaBusy = 'false'; install(new Replay(bundle), false, false, origin) },
  progress: rows => strip.show({ bundle: true, stage: 'reading', text: () => tr('readingRows', number(rows)) }),
  fail: ({ key, values }, retry) => {
    workspace.ariaBusy = 'false'
    showAfterLoadError()
    strip.show({ bundle: true, stage: 'error', text: () => tr(key, ...values), retry })
    message(key, false, ...values)
  },
})

// R9 coaching-ux · manual, local round/offset handoff with no match or player inference.
const handoff = new BundleHandoff({
  transport: () => transport,
  read: (file, preview) => reader.read([file], {
    show: data => { workspace.ariaBusy = 'false'; message(); preview.show(data) },
    retry: preview.retry,
  }),
  install: (replay, time) => { install(replay); transport.jump(time) },
})

fileControls({
  video: file => void togglePro(file),
  replay: files => {
    dialog.close()
    handoff.close()
    el('event-jumps').hidePopover?.()
    reader.read(files)
  },
  image: file => maps.open(file).then(syncLayers),
  calibration: file => maps.import(file),
  error,
})

function showDemo(map: typeof demoMap) {
  reader.cancel()
  workspace.ariaBusy = 'false'
  message()
  demoMap = map
  install(new Replay(demo(demoMap)), true)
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
button('zoom-in').onclick = () => centerZoom(1.25)
button('zoom-out').onclick = () => centerZoom(0.8)
button('reset').onclick = reset
button('following').onclick = reset
for (const action of ['undo', 'clear'] as const) button(action).onclick = () => {
  board.sketch[action](transport.index)
  if (!board.sketch.count(transport.index) && document.activeElement === button(action)) focusDrawingTool()
  refresh()
}
button('help').onclick = help
button('draw').onclick = e => drawing(el('tools').hidden, e.detail === 0)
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
input('hide-results').onchange = () => {
  board.hideResults = input('hide-results').checked
  evidence?.clear()
  evidence?.issues()
  coaching.changed()
  hud.provenance()
  hud.invalidate()
  refresh()
}
button('current-event').onclick = () => { hud.log.filter(undefined, transport.index); refresh() }
button('close').onclick = () => inspector.close()
button('heat').onclick = toggleHeat
input('assets').onchange = () => {
  const toggle = input('assets'), mode = toggle.checked ? 'on' : 'off'
  // Never start a remote request while an explicit offline override is still in the URL.
  assetsEnabled = updateOverride('assets', mode) && toggle.checked
  localOnly = false
  toggle.checked = assetsEnabled
  try { localStorage.setItem(assetKey, assetsEnabled ? 'on' : 'off') } catch { /* session-only */ }
  loadAssets()
}
// R9 coaching-ux · use the same display presets on install and subsequent switches.
function preset(detail = false) {
  utility.clear()
  evidence?.clear()
  const show = applyPreset(board, detail ? 'analyze' : 'watch')
  evidence?.preset(show)
  syncLayers()
}
button('watch').onclick = () => preset()
button('analyze').onclick = () => preset(true)
button('defaults').onclick = () => {
  board.hideResults = input('hide-results').checked = input('skip-buy').checked = false
  evidence?.issues()
  hud.provenance()
  hud.invalidate()
  board.heat = { mode: 'positions', who: 'all', all: false }
  board.layers.heat = false
  coaching.defaults()
  preset()
}
button('restore-layers').onclick = () => utility.restore()
select('trail').onchange = () => { utility.custom(); board.trail = Number(select('trail').value); syncLayers() }
for (const id of ['measure', 'heat-who', 'heat-all']) {
  el(id).onchange = () => {
    const who = select('heat-who').value
    board.heat = { mode: select('measure').value as Heat['mode'], who: Number(who) || who as Heat['who'], all: input('heat-all').checked }
    coaching.useQuick()
  }
}
for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
  box.onchange = () => {
    if (box.dataset.layer !== 'heat') return utility.edit(box.dataset.layer as Layer, box.checked)
    board.layers.heat = box.checked
    if (box.checked) coaching.useQuick(false)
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
  if (dialog.open || handoff.open || e.defaultPrevented || e.isComposing || el('event-jumps').matches(':popover-open')) return
  const key = shortcutKey(e)
  if (e.repeat && /^(?:escape|\?|[hsgwtm]|\d)$/.test(key)) return
  if (e.key === 'Escape') {
    if (strip.escape()) { e.preventDefault(); return }
    if (pointer.dismiss()) return
    if (maps.calibrating) maps.cancel()
    else if (inspector.open) inspector.close()
    else if (!el('tools').hidden) drawing(false, true)
    else reset()
    return
  }
  if (maps.calibrating || e.altKey) return
  if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('select, textarea, input, dialog, video'))) return
  if (e.metaKey || e.ctrlKey) {
    if (!e.shiftKey && e.key.toLowerCase() === 'z' && !el('tools').hidden && !button('undo').disabled) { e.preventDefault(); button('undo').click() }
    return
  }
  if (!input('single-keys').checked) return
  if (key === '?') { e.preventDefault(); help(); return }
  if (key === ' ') {
    if (e.target instanceof Element && e.target.closest('button, a, summary')) return
    e.preventDefault()
    if (!e.repeat) transport.play(!transport.running)
    return
  }
  if (key === 'arrowleft' || key === 'arrowright') {
    e.preventDefault()
    transport.round(transport.index + (key === 'arrowleft' ? -1 : 1))
    if (e.target instanceof Element && e.target.closest('#strip')) {
      el('strip').querySelector<HTMLElement>('[data-round="' + transport.index + '"]')?.focus({ preventScroll: true })
    }
  } else if (key === '-' || key === '=') transport.speedStep(key === '-' ? -1 : 1)
  else if (key === 'j' || key === 'l') transport.skip(key === 'j' ? -5000 : 5000)
  else if (key === 'v') button('live').click()
  else if (key === 'k') button('next-kill').click()
  else if (key === 'p' && e.shiftKey) transport.navigate('plant', 1)
  else if (key === 'p') button('plant').click()
  else if (key === 'u') transport.navigate('utility', e.shiftKey ? -1 : 1)
  else if (key === 'f') button('first-hit').click()
  else if (key === 'm') button('bookmark-toggle').click()
  else if (key === 'b') button('lead-in').click()
  else if (key === ',' || key === '.') transport.navigate('marker', key === ',' ? -1 : 1)
  else if (key === '[' || key === ']') transport.step(key === '[' ? -1 : 1)
  else if (key === 'r') reset()
  else if (key === 'h') toggleHeat()
  else if (key === 's' || key === 'w' || key === 'g' || key === 't') utility.toggle(key)
  else if (/^\d$/.test(key)) {
    const id = hud.roster.hotkeys[(Number(key) + 9) % 10]
    if (id) follow(id)
  } else return
  e.preventDefault()
}

// A URL-selected match should not trigger any requests for the demo's portraits.
document.body.classList.toggle('pending', !!requested)
install(new Replay(demo(demoMap)), true, !!requested)
document.addEventListener('visibilitychange', () => transport.resumeClock())
window.addEventListener('pagehide', () => { handoff.close(); reader.cancel() })
window.addEventListener('pageshow', e => { if (e.persisted) showAfterLoadError() })
window.addEventListener('online', () => {
  if (assetsEnabled && !localOnly && ['fallback', 'partial'].includes(board.art.status)) loadAssets()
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
