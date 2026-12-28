import assert from 'node:assert/strict'
import { DEMO_ROUND } from '../dist/demo.js'
import { format } from '../dist/i18n.js'
import { skillWeapon } from '../dist/names.js'
import { lastSeekTime, preciseTime, roundIndex, timeText } from '../dist/playback.js'
import { markerX, timelineTarget } from '../dist/timeline.js'
import { controls } from './browser-tools.mjs'
import { layoutIssues } from './paint-probe.mjs'
import { expectsHead, requiredDemo, sparseFrames } from './scenarios.mjs'

const events = '[data-panel="events"]', layers = '[data-panel="layers"]'
const sizes = [[1500, 920, 1], [1280, 720, 1.5], [1024, 768, 2], [390, 844, 3], [844, 390, 2], [750, 460, 1]]
const screenSizes = synthetic => synthetic ? [...sizes, [320, 480, 2], [568, 320, 2], [931, 480, 1]] : sizes
const pos = 'Number(document.getElementById("seek").value)'
const focused = selector => 'document.activeElement.matches(' + JSON.stringify(selector) + ')'

function samples(replay, synthetic) {
  const { rounds, events } = replay.data
  const expected = synthetic ? requiredDemo(replay.data) : undefined
  const i = synthetic ? DEMO_ROUND : rounds.findIndex((r, i) =>
    i + 1 < rounds.length && r.live !== undefined && replay.plants[i] && replay.firstHits[i] && replay.kills[i].length >= 3)
  assert.ok(i >= 0, 'Expected a round with a buy phase, hits, kills and a plant')
  const round = rounds[i], first = replay.kills[i][0], plant = replay.plants[i]
  const markers = replay.events[i].filter(e => e === replay.firstHits[i] ||
    ['kill', 'plant', 'defuse', 'explode', 'ultimate'].includes(e.kind))
  const attempt = expected?.attempt ?? events.find(e => e.kind === 'defusing' && e.end - e.t > 350 && e.active !== false &&
    replay.frame(e.t + 250).phase === 'POST-PLANT' && replay.frame(e.t + 250).spike?.seconds !== undefined)
  const abilities = new Map()
  for (const e of replay.killList) {
    const skill = skillWeapon(e.weapon ?? '')
    if (!skill || abilities.has(skill[2])) continue
    const { meters, damage } = replay.engagement(e)
    if (meters !== undefined && damage !== undefined) abilities.set(skill[2], e)
  }
  return { round, first, plant, hit: replay.firstHits[i], markers, i, attempt, expected, abilities: [...abilities.values()] }
}

function layoutState() {
  const get = s => document.querySelector(s), box = s => get(s).getBoundingClientRect()
  const faults = []
  const on = s => get(s).checkVisibility({ visibilityProperty: true }), check = (ok, label) => { if (!ok) faults.push(label) }
  const board = box('#board'), panel = box('#inspector'), hud = box('footer')
  const overlap = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + 0.5 &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 0.5
  const stage = box('#stage')
  const overlays = ['#following', '#heat-legend', '#tools', '#zoom', '#spotlight', '#scale'].filter(on)
  for (const [i, id] of overlays.entries()) {
    const r = box(id)
    check(r.top >= stage.top - 1 && r.bottom <= stage.bottom + 1 && r.left >= stage.left - 1 && r.right <= stage.right + 1,
      id + ' outside stage')
    for (const next of overlays.slice(i + 1)) check(!overlap(r, box(next)), id + ' covers ' + next)
  }
  check(!overlap(board, panel), 'inspector covers board')
  const minimum = innerHeight <= 360 || innerWidth <= 320 ? 128 : 150
  check(board.top >= box('.rounds').bottom - 1 && board.bottom <= hud.top + 1 && board.height >= minimum, 'visible board')
  for (const id of ['attack-count', 'defend-count']) {
    check(on('#' + id) && get('#' + id).textContent.endsWith('/5'), 'team count')
  }
  for (const id of ['board', 'timeline']) {
    const canvas = get('#' + id), { width, height } = box('#' + id)
    check(canvas.width === Math.round(width * devicePixelRatio) && canvas.height === Math.round(height * devicePixelRatio), id + ' DPI')
  }
  const nav = ['#jump-controls', '#transport', '.dock', '.track-wrap'].filter(on).map(box)
  for (const [i, rect] of nav.entries()) {
    check(rect.top >= hud.top && rect.bottom <= innerHeight + 1 && rect.left >= 0 && rect.right <= innerWidth + 1, 'transport bounds')
    check(!nav.slice(i + 1).some(b => overlap(rect, b)), 'transport overlap')
  }
  if (innerWidth <= 930) {
    const controls = document.querySelectorAll('header button,.rounds button,footer button,footer select,#zoom button,#close,' +
      '#dismiss,#current-event,#event-round,#event-filter,#event-player,#seek,.compact-kill,.compact-score button,#tools button')
    for (const el of controls) {
      const r = el.getBoundingClientRect()
      if (r.width && (r.width < 43.99 || r.height < 43.99)) faults.push('touch target ' + (el.id || el.className))
    }
    if (innerWidth === 390 && !panel.width) {
      check(on('#compact') && box('#compact').bottom <= hud.top + 1 && get('#compact-spike').textContent &&
        get('.compact-kill') && on('.compact-kill'), 'compact match summary')
    }
  } else if (panel.width) {
    check(!on('.team.defend') && on('.team.attack'), 'right rail still occupies panel')
    check(Math.abs(panel.left - board.right) <= 1, 'inspector alignment')
  }
  if (on('#log')) {
    const active = get('#log .now')?.getBoundingClientRect(), log = box('#log')
    check(log.height >= (innerWidth <= 320 ? 60 : 88) && active && active.top >= log.top - 1 &&
      active.bottom <= log.bottom + 1, 'active event outside list')
  }
  return { faults, log: on('#log') ? get('#log').clientHeight : 0 }
}

async function verifyTimeline(ctx, w) {
  const { js, round, first, plant, markers, rect, mouse, clickAt, touch, check, tick, seek } = ctx
  const track = await rect('#seek'), y = Math.floor(track.top + track.height / 2)
  const pixel = e => markerX(e.t, round, track.width)
  for (const e of [first, plant]) {
    for (const dx of [0, 8, -8]) {
      const local = Math.max(1, Math.min(pixel(e) + dx, track.width - 1))
      const x = track.left + local
      // A narrow scrubber can put another event closer than the one we started from.
      const near = markers.reduce((a, b) => Math.abs(pixel(b) - local) < Math.abs(pixel(a) - local) ? b : a)
      if (!dx) assert.equal(near.t, e.t)
      await mouse('mouseMoved', x, y)
      const tip = await js('({t:Number(document.getElementById("tip").dataset.time),shown:!document.getElementById("tip").hidden,' +
        'text:document.getElementById("tip").textContent})')
      assert.ok(tip.shown && tip.text.includes(preciseTime(tip.t - round.start)), 'Missing ' + e.kind + ' preview at ' + w)
      assert.equal(tip.t, near.t, 'Wrong marker on hover at ' + w)
      await clickAt(x, y)
      assert.equal(await js(pos), tip.t, 'Marker differs from preview at ' + w)
    }
    if (w <= 930) {
      await touch(track.left + pixel(e), y)
      assert.equal(await js(pos), e.t, 'Touch did not land on the marker')
    }
  }
  // Moving onto a marker from another position is continuous scrubbing.
  const x = Math.round(track.left + pixel(first) + (pixel(first) < track.width / 2 ? 6 : -6))
  await mouse('mousePressed', x + (x - track.left < 41 ? 40 : -40), y)
  await mouse('mouseMoved', x, y)
  await tick()
  const target = timelineTarget(x - track.left, track.width, round, markers, false).time
  assert.equal(await js(pos), target)
  await mouse('mouseReleased', x, y)
  await tick()
  assert.equal(await js(pos), target)
  assert.notEqual(target, first.t)
  await seek(first.t)
  await check(pos + '===' + first.t)
}

async function verifyActions(ctx) {
  const { js, key, click, select, check, seek, first, plant, hit, round, replay, i, markers } = ctx
  const go = async (control, target) => {
    if (control.startsWith('#')) await click(control)
    else { await js('document.getElementById("board").focus()'); await key(control) }
    assert.equal(await js(pos), target, control + ' must land on the observed millisecond')
  }
  for (const [names, target] of [[['#live', 'v'], round.live], [['#first-hit', 'f'], hit.t],
    [['#plant', 'p'], plant.t], [['#next-kill', 'k'], first.t]]) {
    for (const name of names) {
      await seek(round.start)
      await go(name, target)
    }
  }
  await go(',', markers.filter(m => m.t < first.t).at(-1)?.t ?? first.t)
  await seek(first.t - 1)
  await go('.', first.t)
  await select('#speeds', '8')
  for (const mode of ['#lead-in', 'b']) {
    await seek(round.start)
    await go('#next-kill', first.t)
    // Read the value synchronously with the first animation frame, before wall time advances.
    if (mode === 'b') await js('document.getElementById("board").focus()')
    const lead = await js(`new Promise(resolve => {
      ${mode === 'b' ? 'window.dispatchEvent(new KeyboardEvent("keydown", {key:"b"}))' : 'document.getElementById("lead-in").click()'}
      requestAnimationFrame(() => resolve(${pos}))
    })`)
    assert.equal(lead, Math.max(round.start, first.t - 3000))
    await check(pos + '===' + first.t)
    await check('!document.getElementById("spotlight").hidden')
  }
  await seek(replay.kills[i].at(-1).t)
  assert.ok(await js('document.getElementById("next-kill").disabled'))
  await seek(round.start)
  assert.ok(await js('document.getElementById("lead-in").disabled'))
  await select('#speeds', '1')
}

async function verifyKeyboard(ctx) {
  const { js, key, click, check, tick, seek, first, round, i, replay, lang } = ctx
  await seek(first.t)
  await js('document.getElementById("speeds").focus()')
  for (const [arrow, speed] of [['ArrowDown', '2'], ['ArrowUp', '1']]) {
    await key(arrow)
    assert.ok(await js(focused('#speeds')))
    assert.equal(await js('document.activeElement.value'), speed)
    assert.equal(await js(pos), first.t)
  }
  await key('Tab')
  assert.ok(await js(focused('#loop')))
  await click(layers)
  assert.ok(await js(focused('#close')))
  await key('Tab')
  assert.ok(await js(focused('#defaults')))
  for (const id of ['#skip-buy', '#hide-results']) {
    await js('document.querySelector("' + id + '").focus()')
    const before = await js(pos)
    for (const expected of [true, false]) {
      await key(' ')
      assert.equal(await js('document.querySelector("' + id + '").checked'), expected)
      assert.equal(await js(pos), before)
      if (id === '#hide-results') {
        assert.equal(await js('document.querySelector(".round.current").dataset.winner === ""'), expected)
      }
    }
  }
  await click('#analyze')
  assert.ok(await js('["cones","labels","shots","damage","health","targeting"].every(k=>document.querySelector("[data-layer="+k+"]").checked)'))
  await click('#watch')
  assert.ok(await js('["cones","labels","shots","damage","health","targeting"].every(k=>!document.querySelector("[data-layer="+k+"]").checked)'))
  await key('Escape')
  assert.ok(await js(focused(layers)))
  await key(' ')
  assert.ok(await js('!document.getElementById("layers-panel").hidden'))
  await key('Escape')
  await js('document.getElementById("seek").focus()')
  const end = round.end - Number(i < replay.data.rounds.length - 1)
  for (const [stroke, modifiers, time] of [['Home', 0, round.start], ['ArrowRight', 0, round.start + 1000],
    ['ArrowLeft', 8, round.start + 900], ['PageUp', 0, round.start + 5900], ['PageDown', 0, round.start + 900],
    ['End', 0, end], ['ArrowRight', 0, end]]) {
    await key(stroke, modifiers)
    assert.equal(await js(pos), time)
    assert.ok(await js('document.getElementById("seek").getAttribute("aria-valuetext")')
      .then(value => value.includes(preciseTime(time - round.start))))
  }
  await seek(first.t)
  await click('#play')
  await check(pos + '>' + first.t)
  await click('#help')
  const paused = await js(pos)
  await tick()
  await key('l')
  assert.equal(await js(pos), paused, 'Help must pause and suppress keyboard navigation')
  assert.equal(await js('document.getElementById("play").getAttribute("aria-label")'), format(lang, 'play'))
  await key('Escape')
  await check('!document.querySelector("dialog").open && ' + focused('#help'))
  await check(pos + '>' + paused)
  await click('#play')
  await click('#help')
  await click('#dismiss')
  assert.equal(await js('document.getElementById("play").getAttribute("aria-label")'), format(lang, 'play'))
  assert.ok(await js(focused('#help')))
}

async function verifyLog(ctx) {
  const { js, click, key, select, seek, tick, i, round, first } = ctx
  await seek(round.end - 20)
  await click(events)
  await select('#event-filter', 'combat')
  assert.ok(await js('document.getElementById("log").scrollTop>1'), 'Long combat log should open at the current row')
  await js('document.getElementById("log").scrollTop=0')
  await tick()
  await seek(round.end - 100)
  assert.equal(await js('document.getElementById("current-event").getAttribute("aria-pressed")'), 'false')
  assert.equal(await js('document.getElementById("log").scrollTop'), 0)
  await click('#current-event')
  assert.ok(await js('document.getElementById("log").scrollTop>1'))
  await select('#event-filter', 'all')
  await select('#event-round', String(i ? i - 1 : i + 1))
  assert.equal(await js('document.getElementById("browsing").hidden'), false)
  await click('#current-event')
  assert.ok(await js('document.getElementById("browsing").hidden'))
  assert.equal(await js('Number(document.getElementById("event-round").value)'), i)
  assert.ok(await js('document.getElementById("next-kill").disabled'))
  await seek(first.t - 1)
  await click('#next-kill')
  assert.equal(await js(pos), first.t)
  await key('Escape')
  assert.ok(await js(focused(events)))
}

async function verifyClock({ seek, attempt, replay, round, js, lang, synthetic, capture }) {
  const moment = synthetic ? round.start + 55050 : replay.plants[round.number - 1].t + 60
  const later = replay.plants.find(e => e && replay.frame(e.t + 60).phase === 'POST-ROUND')
  const active = replay.plants.find(e => e && replay.frame(e.t + 60).phase === 'POST-PLANT')
  const moments = new Set([moment])
  if (active) moments.add(active.t + 60)
  if (later) moments.add(later.t + 60)
  if (attempt) moments.add(attempt.t + 250)
  for (const t of moments) {
    const frame = replay.frame(t), { spike, clock } = frame
    await seek(t)
    const result = await js(`(() => {
      const get = id => document.getElementById(id)
      return { clock: get('clock').textContent, note: get('objective-note')?.textContent, hint: get('clock').title,
        phase: get('phase').textContent, operator: get('operator')?.textContent, elapsed: get('elapsed').textContent,
        meter: !!get('fuse-meter') }
    })()`)
    assert.equal(result.elapsed, '+' + timeText(t - frame.round.start))
    if (frame.phase === 'POST-ROUND') {
      assert.equal(result.hint, format(lang, 'roundEndCountdown'))
      assert.equal(result.clock, timeText(Math.ceil(clock / 1000) * 1000))
      assert.ok(!result.meter)
      continue
    }
    if (spike.seconds === undefined) {
      assert.equal(result.clock, '+' + timeText(clock))
      assert.equal(result.hint, format(lang, 'afterPlant'))
      assert.equal(result.meter, false)
      continue
    }
    const tenths = Math.ceil(clock / 100)
    const value = (tenths / 10).toFixed(1)
    const defusing = spike.status === 'defusing'
    assert.equal(result.clock, timeText(tenths * 100) + '.' + tenths % 10)
    assert.equal(result.hint, format(lang, 'spikeCountdown'))
    assert.ok(result.note.includes(format(lang, defusing ? 'untilExplosion' : 'remaining', value)))
    assert.equal(result.meter, !!spike.duration)
    if (attempt && t === attempt.t + 250) {
      assert.ok(defusing && result.phase === format(lang, 'defusing'))
      assert.ok(result.operator.includes(format(lang, 'attemptTime', '0.3')))
      await capture('-defuse')
    } else if (synthetic && t === moment) assert.equal(result.clock, '0:40.0')
  }
}

async function verifyTargeting({ replay, js, lang, seek, inspect, click, key, select, capture, expected }) {
  const choices = replay.data.events.filter(e => e.targeting === 'multi')
  const target = expected?.target ?? choices.find(e => e.points?.length > 1) ?? choices[0]
  if (!target) return false
  await seek(target.t)
  await click(layers)
  await click('#analyze')
  await key('Escape')
  await click(events)
  await select('#event-filter', 'utility')
  const label = format(lang, 'aimMulti', target.points?.length ?? 1)
  const row = await js(`[...document.querySelectorAll('.log-row[data-time="${target.t}"]')]
    .find(b=>b.textContent.includes(${JSON.stringify(label)}))?.dataset.entry`)
  assert.ok(row, 'Confirmed location missing from the utility log')
  assert.ok(!await js(`document.querySelector('#log').textContent.includes(${JSON.stringify(format(lang, 'aimPreview'))})`))
  await click('.log-row[data-entry="' + row + '"]')
  assert.equal(await js(pos), target.t)
  assert.ok(await js(`document.querySelector("#spotlight").title.includes(${JSON.stringify(format(lang, 'clickNote'))})`))
  if (await js('!!window.paintQA')) {
    const points = await js(`paintQA.marks.filter(m=>m.width===15 &&
      m.source.src===document.querySelector('#spotlight .skill-image')?.src).length`)
    assert.ok(points >= (target.points?.length ?? 1), 'Missing selected target artwork')
  }
  await inspect()
  await capture('-targeting')
  await select('#event-filter', 'all')
  await key('Escape')
  await click(layers)
  await click('#watch')
  await key('Escape')
  return true
}

async function verifyObservations({ replay, js, lang, seek, inspect, expected }) {
  const { states, events } = replay.data
  const reload = expected?.reload ?? states.find(s => s.reloading && replay.frame(s.t).players.some(p =>
    p.id === s.p && p.deadAt === undefined && p.reloading && p.magazineAmmo != null))
  const half = expected?.half ?? events.find(e => e.section === 1 && replay.frame(e.t).phase === 'POST-PLANT' &&
    replay.frame(e.t).spike?.section === 1)
  const proxy = expected?.proxy ?? events.find(e => e.kind === 'carry' && e.viaProxy && replay.frame(e.t).spike?.carrierProxy)
  if (half) {
    await seek(half.t)
    assert.equal(await js('document.querySelector("#objective strong small")?.textContent'), format(lang, 'halfDefused'))
    await inspect()
    await seek(replay.frame(half.t).round.start)
    assert.equal(await js('!!document.querySelector("#objective strong small")'), false)
  }
  if (proxy) {
    await seek(proxy.t)
    assert.ok((await js('document.querySelector("#objective-note")?.textContent'))?.includes(format(lang, 'wingman')))
    assert.equal(await js('!!document.querySelector(".player .spike-image, .player .carrying")'), false)
    await inspect()
    if (expected) {
      await seek(44099)
      assert.deepEqual(await js('[...document.querySelectorAll(".player .carrying")].map(n => n.closest(".player").dataset.player)'), ['2'])
      assert.ok(!(await js('document.querySelector("#objective-note").textContent')).includes(format(lang, 'wingman')))
      await inspect()
    }
  }
  if (reload) {
    const card = '.player[data-player="' + reload.p + '"]'
    for (const t of [reload.t, Math.max(reload.t - 1, replay.frame(reload.t).round.start)]) {
      await seek(t)
      const player = replay.frame(t).players.find(p => p.id === reload.p)
      const { magazineAmmo, reserveAmmo, reloading, deadAt } = player
      if (expected) assert.deepEqual([magazineAmmo, reserveAmmo, !!reloading, deadAt], [11, 45, t === 26500, undefined])
      const ammo = deadAt !== undefined || magazineAmmo == null && reserveAmmo == null ? '' :
        (magazineAmmo ?? '–') + (reserveAmmo == null ? '' : '/' + reserveAmmo)
      const label = selector => js('document.querySelector(' + JSON.stringify(card + ' ' + selector) + ')?.textContent ?? ""')
      assert.equal(await label('.ammo'), ammo)
      assert.equal(await label('.gun-name.loading'), deadAt === undefined && reloading ? format(lang, 'reloading') : '')
      await inspect()
    }
  }
  return { reload: !!reload, half: !!half, proxy: !!proxy }
}

async function verifySpotlight(ctx) {
  const { js, seek, click, first, abilities, capture, replay, lang, inspect } = ctx
  for (const e of new Set([first, ...abilities, ...(ctx.expected?.hits ?? [])])) {
    const entry = '[data-kill="' + replay.killIndex.get(e) + '"]'
    await seek(e.t + 1)
    await click('.feed-item' + entry)
    assert.equal(await js(pos), e.t)
    const engagement = replay.engagement(e)
    const detail = await js('document.getElementById("spotlight").textContent')
    assert.ok(detail.includes(preciseTime(e.t - replay.data.rounds[roundIndex(replay.data.rounds, e.t)].start)))
    if (engagement.meters !== undefined) assert.ok(detail.includes(engagement.meters.toFixed(1) + ' m'))
    if (engagement.damage !== undefined) assert.ok(detail.includes(format(lang, 'damageAmount', Math.round(engagement.damage))))
    const badge = await js('document.querySelector(".feed-item.chosen .kill-weapon b")?.title ?? ""')
    assert.equal(badge, expectsHead(e) ? format(lang, 'headshot') : '')
    for (const [key, expected] of [['headshot', expectsHead(e)], ['normalHit', e.hitRegion === 'normal'],
      ['legshot', e.hitRegion === 'legs'], ['zoomedHit', e.zoomed === true]]) {
      assert.equal(detail.includes(format(lang, key)), expected, key)
    }
    const src = await js('document.querySelector("#spotlight img")?.src')
    if (abilities.includes(e)) {
      assert.ok(await js(`(() => {
        const icon = document.querySelector('#spotlight .skill-image')
        const feed = document.querySelector('.feed-item.chosen .skill-image')
        if (!icon || !feed || icon.src !== feed.src || !icon.title.includes(icon.alt)) return false
        const qa = window.paintQA
        return !qa || (icon.title.length > icon.alt.length + 6 && qa.images.some(img=>img.src === icon.src) &&
          ['skill', 'ultimate'].includes(qa.lookup(icon)?.kind))
      })()`), 'The same localized ability image must appear in the spotlight, feed and map')
    }
    await click(events)
    await click('[data-filter="kill"]')
    await click('.log-row[data-time="' + e.t + '"]')
    assert.equal(await js(pos), e.t)
    assert.equal(await js('document.querySelector("#log .now img")?.src'), src)
    assert.equal(await js('document.querySelector("#spotlight img")?.src'), src)
    await inspect()
    if (e === abilities[0]) await capture('-ability-kill')
    await click('[data-filter="all"]')
    await click('#close')
  }
}

async function verifyRounds(ctx) {
  const { click, js, seek, mouse, point, check, i, round, replay, select, lang, key } = ctx
  await seek(round.start)
  await mouse('mouseMoved', ...await point('.round.current'))
  await check('!document.getElementById("round-tip").hidden')
  const title = await js('document.getElementById("round-tip").textContent')
  const { score } = replay.rounds[i]
  for (const text of [format(lang, 'roundLength', timeText(round.end - round.start)),
    format(lang, 'killCount', replay.kills[i].length), format(lang, 'scoreAfter', score.Red, score.Blue)]) {
    assert.ok(title.includes(text), 'Round summary is missing a measurement')
  }
  await click('#next')
  assert.equal(await js(pos), replay.data.rounds[i + 1].start)
  await click('#previous')
  assert.equal(await js(pos), round.start)
  await click(layers)
  await click('#skip-buy')
  await key('Escape')
  await select('#speeds', '8')
  await seek(round.end - 80)
  await click('#play')
  const next = replay.data.rounds[i + 1]
  await check('!document.getElementById("round-banner").hidden')
  await click('#play')
  const after = await js(pos)
  assert.ok(after >= (next.live ?? next.start) && after < next.end)
  assert.equal(await js('document.getElementById("round-number").textContent'), 'R' + next.number)
  await select('#speeds', '1')
  await click(layers)
  await click('#skip-buy')
  await key('Escape')
}

async function measureLayout({ tick, js, lang, inspect }, w, h, view) {
  await tick()
  const state = await js('(' + layoutState + ')()')
  const errors = [...state.faults, ...await js('(' + layoutIssues + ')()')]
  assert.deepEqual(errors, [], lang + ' ' + w + '×' + h + ' ' + view)
  await inspect()
  return state
}

// Run after selecting a player, so cold-load checks can verify deferred portraits first.
export async function verifyOverlays({ client, replay, lang, synthetic, inspect = async () => {} }) {
  const js = client.evaluate
  const { check, resize, pointerClick: click, tick } = controls(client)
  const { i, first } = samples(replay, synthetic)
  await click('[data-round="' + i + '"]')
  await click('#heat')
  await click('#next-kill')
  assert.equal(await js(pos), first.t)
  await check('!document.getElementById("heat-legend").hidden')
  assert.ok(await js('["following","heat-legend","spotlight"].every(id => !document.getElementById(id).hidden)'))
  for (const [w, h, dpr] of screenSizes(synthetic)) {
    await resize(w, h, dpr)
    await click(events)
    await measureLayout({ tick, js, lang, inspect }, w, h, 'tracked kill with heat and events')
    await click('#close')
    await click('#draw')
    await measureLayout({ tick, js, lang, inspect }, w, h, 'tracked kill with heat and drawing')
    await click('#draw')
  }
  await resize(1500, 920)
  await click('#heat')
}

async function verifyLayouts(ctx) {
  const { resize, seek, click, js, capture, key, first, round } = ctx
  const logHeights = []
  for (const [w, h, dpr] of screenSizes(ctx.synthetic)) {
    await resize(w, h, dpr)
    await seek(ctx.synthetic ? round.start + 53850 : Math.min(round.end - 1, Math.max(first.t + 200, ctx.plant.t + 200)))
    const measure = async view => {
      const state = await measureLayout(ctx, w, h, view)
      if (view === 'events') logHeights.push(state.log)
    }
    await measure('watch')
    if ([390, 844, 1024].includes(w)) await capture('-' + w)
    if (w === 390) {
      await click('#compact-defend')
      assert.ok(await js('document.getElementById("workspace").scrollTop>0 && document.activeElement.matches(".player")'))
      await click('#next')
      assert.equal(await js('document.getElementById("workspace").scrollTop'), 0)
      await click('#previous')
    }
    await verifyTimeline(ctx, w)
    await seek(ctx.synthetic ? round.start + 53850 : Math.min(round.end - 1, ctx.plant.t + 200))
    for (const panel of ['events', 'layers', 'heat', 'map']) {
      const control = '[data-panel="' + panel + '"]'
      await click(control)
      await measure(panel)
      if (panel === 'events' && w <= 930) await capture('-' + w + '-events')
      await key('Escape')
      assert.ok(await js(focused(control)))
    }
  }
  await resize(1500, 920)
  return logHeights
}

export async function verifySparse({ client, replay, seek, pos, inspect, layout, fixture }) {
  const js = client.evaluate
  const { resize, pointerClick: click } = controls(client)
  const { players, rounds } = replay.data
  let seeks = 0, mapped = 0
  for (const [i, round] of rounds.entries()) {
    await seek(replay.frame(round.start))
    const jumps = fixture ? [['first-hit', !i], ['plant', false], ['next-kill', !i]] :
      [['first-hit', replay.firstAction(i)], ['plant', replay.plants[i]], ['next-kill', replay.nextInRound(round.start)]]
    for (const [key, event] of jumps) {
      assert.equal(await js(`document.getElementById("${key}").disabled`), !event, key)
    }
    const end = lastSeekTime(rounds, i)
    const times = new Set([round.start, Math.floor((round.start + end) / 2), end])
    if (fixture) for (const t of sparseFrames.keys()) if (t >= round.start && t <= end) times.add(t)
    if (round.live !== undefined && round.live <= end) times.add(round.live)
    for (const e of replay.events[i]) if (['kill', 'plant', 'defuse', 'explode', 'ultimate'].includes(e.kind)) times.add(e.t)
    for (const t of times) {
      await seek(replay.frame(t))
      assert.equal(await pos(), t)
      const sample = await inspect()
      if (fixture) {
        assert.ok(sparseFrames.has(t), 'Unspecified sparse frame')
        const marks = await js(`[...document.querySelectorAll('.player[data-player]')].map(row => {
          const img = row.querySelector('.portrait-image')
          return [Number(row.dataset.player), !!img, !!img && paintQA.images.some(x => x.src === img.src)]
        }).sort((a, b) => a[0] - b[0])`)
        assert.deepEqual(marks, [[1, true, sparseFrames.get(t).includes(1)], [2, false, false], [3, true, false]])
        assert.equal(sample.map, 0)
        assert.equal(sample.canvas.portrait ?? 0, sparseFrames.get(t).length)
      } else assert.equal(sample.roster.portrait ?? 0, players.filter(p => p.agent).length)
      mapped = Math.max(mapped, sample.canvas.portrait ?? 0)
      seeks++
    }
  }
  if (fixture) assert.equal(mapped, 1)
  else if (players.some(p => p.agent && replay.tracks.has(p.id))) assert.ok(mapped, 'No recorded agent drawn')
  await click('#heat')
  for (const [width, height, scale] of screenSizes(false)) {
    await resize(width, height, scale)
    await layout()
    await click(events)
    await layout()
    await inspect()
    await click('#close')
  }
  return { seeks, rounds: rounds.length, players: players.length, portraitsOnBoard: mapped }
}

export async function reviewChecks({ client, replay, lang, synthetic, inspect = async () => {}, capture = async () => {} }) {
  const { evaluate: js } = client
  const ui = controls(client), { pointerClick: click, tick } = ui
  const seek = async t => {
    const i = roundIndex(replay.data.rounds, t)
    if (!await js(`document.querySelector('.round.current').dataset.round==="${i}"`)) await click('[data-round="' + i + '"]')
    await js(`{const s=document.getElementById("seek");s.value=${t};s.dispatchEvent(new Event("input"))}`)
    await tick()
    assert.equal(await js(pos), t)
  }
  const ctx = { ...ui, ...samples(replay, synthetic), synthetic, inspect, capture, replay, js, click, seek, lang }
  await ui.resize(1500, 920)
  await verifyActions(ctx)
  await verifyKeyboard(ctx)
  await verifyLog(ctx)
  await verifyClock(ctx)
  const observations = await verifyObservations(ctx)
  observations.targeting = await verifyTargeting(ctx)
  if (synthetic) assert.deepEqual(observations, { reload: true, half: true, proxy: true, targeting: true })
  await verifyRounds(ctx)
  await verifySpotlight(ctx)
  const logHeights = await verifyLayouts(ctx)
  return { exactSeeks: true, logHeights, defuse: !!ctx.attempt, abilityKills: ctx.abilities.length, observations }
}
