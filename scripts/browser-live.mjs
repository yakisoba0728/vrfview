/** Live catalog checks. Only the fictional drill may be captured. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { cacheName } from '../dist/assets.js'
import { demo, DEMO_ROUND, DEMO_TIME } from '../dist/demo.js'
import { matchEconomy } from '../dist/economy.js'
import { format, locales } from '../dist/i18n.js'
import { validate } from '../dist/model.js'
import { eventSlot, labelFor, skillWeapon } from '../dist/names.js'
import { preciseTime, Replay, roundIndex } from '../dist/playback.js'
import { controls, viewerServer } from './browser-tools.mjs'
import { reviewChecks, verifyOverlays, verifySparse } from './review-checks.mjs'
import { expectsHead, requiredDemo, sparseBundle } from './scenarios.mjs'
import { chromium } from './chrome.mjs'
import { badgeDetails, ghostPoint, indexArtwork, inspectPaint, layoutIssues, observePaint } from './paint-probe.mjs'

const shots = process.env.VRFVIEW_SCREENSHOTS
const packed = process.env.VRFVIEW_REPLAY ? readFileSync(process.env.VRFVIEW_REPLAY) : undefined
const scenarios = packed && process.env.VRFVIEW_REPLAY_ONLY === '1' ? [] :
  [{ name: 'demo', replay: new Replay(demo('Bind')) }, { name: 'sparse', replay: new Replay(validate(sparseBundle)) }]
if (packed) {
  const bytes = packed[0] === 31 && packed[1] === 139 ? gunzipSync(packed) : packed
  scenarios.push({ name: 'replay', replay: new Replay(validate(JSON.parse(bytes.toString()))) })
} else console.log('Checking the Bind demo and sparse recording in Korean and English. Set VRFVIEW_REPLAY to include a packed match.')

function samples(replay, synthetic) {
  const { rounds, players, events } = replay.data
  const candidates = rounds.flatMap(r => [0, 1000, 3000, 5000, 8000, 11000].map(dt =>
    replay.frame(Math.min((r.live ?? r.start) + dt, r.end - 1))))
  const standing = f => f.players.filter(p => p.pose && p.deadAt === undefined).length
  const score = f => standing(f) * 100 + f.players.filter(p => p.weapon && p.armorType).length
  const roster = candidates.sort((a, b) => score(b) - score(a))[0]
  assert.equal(standing(roster), 10, 'A five-on-five replay with complete positions is required')
  const feature = synthetic ? replay.frame(rounds[DEMO_ROUND].start + DEMO_TIME) :
    events.filter(e => e.kind === 'kill' || e.kind === 'plant').map(e => replay.frame(e.t + 350))
      .filter(f => f.feed.some(e => e.weapon && expectsHead(e)))
      .sort((a, b) => {
        const rank = f => Number(f.phase === 'POST-PLANT') * 10 + f.feed.length + f.effects.length / 10
        return rank(b) - rank(a)
      })[0]
  assert.ok(feature, 'A feed with a weapon and headshot is required')
  const skills = new Map()
  for (const e of events) {
    if (e.targeting) continue
    if (!['smoke', 'wall', 'ground', 'trap', 'blind', 'ultimate', 'ability'].includes(e.kind)) continue
    const agent = e.effectAgent ?? players.find(p => p.id === e.p)?.agent
    if (!agent || (e.kind === 'blind' && !e.target && !e.effectAgent) || !eventSlot(e, agent)) continue
    if (!skills.has(e.kind)) skills.set(e.kind, [])
    skills.get(e.kind).push(e)
  }
  // Seek to the first visible example of every equipped weapon and shield tier.
  const weapons = new Set(), armor = new Set(), equipment = []
  const gun = w => w && !skillWeapon(w) && !['Spike', 'Defuser', 'Unarmed'].includes(labelFor('weapons', w))
  for (const state of replay.data.states) {
    if ((!gun(state.weapon) || weapons.has(state.weapon)) && (!state.armorType || armor.has(state.armorType))) continue
    const frame = replay.frame(state.t)
    const before = weapons.size + armor.size
    for (const p of frame.players) {
      if (gun(p.weapon)) weapons.add(p.weapon)
      if (p.armorType) armor.add(p.armorType)
    }
    if (weapons.size + armor.size > before) equipment.push(frame)
  }
  return { roster, feature, skills, equipment, weapons, armor }
}

function network(client, lang) {
  const errors = [], catalogs = new Set(), pngs = {}
  const { on } = client
  on('Runtime.exceptionThrown', () => errors.push('page exception'))
  on('Runtime.consoleAPICalled', e => { if (e.type === 'error') errors.push('console error') })
  on('Log.entryAdded', e => { if (e.entry.level === 'error') errors.push('browser error') })
  on('Network.loadingFailed', e => { if (!e.canceled) errors.push(e.errorText) })
  on('Network.requestWillBeSent', ({ request }) => {
    const u = new URL(request.url)
    if (u.protocol !== 'https:') return
    if (!['valorant-api.com', 'media.valorant-api.com'].includes(u.hostname) || request.method !== 'GET' ||
        request.postData || Object.entries(request.headers).some(([k, v]) => v && /^(referer|authorization|cookie)$/i.test(k))) {
      errors.push('unexpected remote request ' + request.method + ' ' + Object.keys(request.headers).join(','))
    }
  })
  on('Network.responseReceived', ({ response: r }) => {
    const u = new URL(r.url)
    if (u.protocol !== 'https:') return
    if (r.status !== 200 || r.fromDiskCache || r.fromServiceWorker) errors.push('expected live HTTP 200')
    if (u.hostname === 'valorant-api.com') {
      if (u.searchParams.get('language') !== locales[lang]) return
      if (u.pathname === '/v1/agents' && u.searchParams.get('isPlayableCharacter') !== 'true') errors.push('agent filter')
      catalogs.add(u.pathname.split('/').at(-1))
    } else {
      if (r.mimeType !== 'image/png') errors.push('expected PNG')
      const p = u.pathname
      const kind = p.endsWith('/minimapportrait.png') ? 'miniature' : p.includes('/abilities/ultimate/') ? 'ultimate' : p.includes('/abilities/') ? 'ability' :
        p.includes('/roles/') ? 'role' : p.startsWith('/weapons/') && p.endsWith('/killstreamicon.png') ? 'killStreamIcon' : p.split('/')[1]
      pngs[kind] = (pngs[kind] ?? 0) + 1
    }
  })
  return { errors, catalogs, pngs }
}

const invoke = (fn, ...args) => '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')'

async function verifyEconomy(js, replay, lang, seek) {
  const [weapons, gear] = await js(invoke(async (cacheName, locale) => {
    const cache = await caches.open(cacheName)
    const prices = async key => {
      const result = await cache.match('https://valorant-api.com/v1/' + key + '?language=' + locale)
      return (await result.json()).data
    }
    return Promise.all([prices('weapons'), prices('gear')])
  }, cacheName, locales[lang]))
  const values = matchEconomy(replay.data, weapons, gear), counts = { priced: 0, omitted: 0 }
  const amount = new Intl.NumberFormat(locales[lang])
  for (const [i, round] of replay.data.rounds.entries()) {
    await seek(replay.frame(round.live ?? round.start))
    const actual = await js(`['attack','defend'].map(key => {
      const node = document.getElementById(key + '-buy')
      if (node.hidden) return null
      return [node.querySelector('strong').textContent.trim(), node.querySelector('b').textContent.trim()]
    })`)
    const { Red, Blue } = values[i]
    const teams = round.attack === 'Blue' ? [Blue, Red] : [Red, Blue]
    const expected = teams.map(item => {
      if (!item) {
        counts.omitted++
        return Red || Blue ? ['—', '—'] : null
      }
      counts.priced++
      return [amount.format(item.total), item.buy ? format(lang, item.buy) : '—']
    })
    assert.ok(JSON.stringify(expected) === JSON.stringify(actual), 'Buy-end HUD inconsistent with observed slots or prices')
  }
  if (replay.data.rounds.some(r => r.loadouts?.length === replay.data.players.length)) {
    assert.ok(counts.priced > 0, 'Complete loadouts produced no team totals')
  }
  return counts
}

async function verify({ name, replay }, lang, base, client) {
  const synthetic = name === 'demo', fixture = name === 'sparse'
  const sparse = fixture || !synthetic && process.env.VRFVIEW_REPLAY_SPARSE === '1'
  if (synthetic) requiredDemo(replay.data)
  const playerCount = replay.data.players.length
  const { send, evaluate: js } = client
  const { check, tick, clickAt, pointerClick: click, resize, key, select, mouse, rect } = controls(client)
  const { errors, catalogs, pngs } = network(client, lang)
  const stage = async (label, delay = 60000) => {
    await check('["ready","fallback","partial"].includes(document.getElementById("asset-state")?.dataset.state)', delay)
    await tick()
    const status = await js('document.getElementById("asset-state").dataset.state')
    assert.equal(status, fixture ? 'partial' : 'ready', label)
    assert.deepEqual(errors, [])
  }
  const seek = async frame => {
    if (!await js(`document.querySelector('[data-round="${frame.index}"]').classList.contains("current")`)) {
      await click('[data-round="' + frame.index + '"]')
    }
    await js(`{ const s=document.getElementById("seek");s.value=${frame.t};s.dispatchEvent(new Event("input")) }`)
    await tick()
  }
  const pos = () => js('Number(document.getElementById("seek").value)')
  const layout = async () => assert.deepEqual(await js(invoke(layoutIssues)), [],
    'Layout ' + name + ' ' + lang + ' ' + await js('innerWidth + "×" + innerHeight'))
  let checked = 0
  const inspect = async () => {
    const result = await js(invoke(inspectPaint))
    for (const k of ['broken', 'unverified', 'untranslated', 'overlaps']) assert.equal(result[k], 0, k + ' images or labels')
    if (!fixture) assert.ok(result.map >= 512, 'Minimap must be painted at game resolution')
    checked += result.visible
    return result
  }
  const capture = async suffix => {
    if (!shots || !synthetic) return
    assert.ok(await js('!document.getElementById("save-demo").hidden && !new URL(location.href).searchParams.has("bundle")'))
    await mouse('mouseMoved', 3, 3)
    await tick()
    await layout()
    mkdirSync(shots, { recursive: true })
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(shots, 'bind-' + lang + suffix + '.png'), Buffer.from(data, 'base64'))
  }
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(domain + '.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: invoke(observePaint) })
  await resize(1500, 920)
  const query = '?assets=on&lang=' + lang + (synthetic ? '' : fixture ? '&bundle=sparse.vrfview.json' : '&bundle=sample.vrfview.json.gz')
  await send('Page.navigate', { url: base + '/' + query })
  await check('!document.body?.classList.contains("pending") && document.querySelectorAll(".player").length===' + playerCount, 120000)
  assert.equal(await js('document.getElementById("save-demo").hidden'), !synthetic)
  await stage('Cold load')
  assert.equal(await js('document.documentElement.lang'), lang)
  assert.equal(await js('document.getElementById("open").textContent'), format(lang, 'open'))
  assert.ok(await js('["inspector","tools","heat-legend","following"].every(id=>document.getElementById(id).hidden)'))
  assert.deepEqual([...catalogs].sort(), ['agents', 'currencies', 'equippables', 'gamemodes', 'gear', 'maps', 'weapons'])
  if (!sparse) for (const k of ['maps', 'miniature', 'role', 'gear', 'ability', 'ultimate', 'killStreamIcon']) {
    assert.ok(pngs[k] > 0, 'Missing download ' + k)
  }
  assert.ok(pngs.gamemodes || pngs.gamemodeequippables, 'Missing Spike marker')
  const agents = new Set(replay.data.players.filter(p => p.agent).map(p => labelFor('agents', p.agent)))
  assert.ok(pngs.gear >= 3 && (pngs.miniature ?? 0) >= agents.size && (pngs.ultimate ?? 0) >= agents.size)
  await check(`(async()=> (await (await caches.open("${cacheName}")).keys()).length >= ${catalogs.size + Object.values(pngs).reduce((a, b) => a + b, 0)})()`)
  await js(invoke(indexArtwork, cacheName, locales[lang]))
  const cold = await js('({bytes:paintQA.minimapBytes,item:paintQA.item,creds:paintQA.credits,account:paintQA.accountArt})')
  assert.ok((!agents.size || cold.bytes > 0) && !cold.account, 'Unexpected portrait or currency media')
  assert.equal(pngs.agents ?? 0, 0, 'Large portrait before player selection')
  assert.equal(!!pngs.gamemodeequippables, cold.item, 'Unexpected Spike item fallback')
  assert.equal(!!pngs.currencies, cold.creds, 'Unexpected credits image')
  if (synthetic) assert.ok(cold.bytes <= 80000, 'Initial demo portraits exceeded 80 kB')
  const initial = await inspect()
  if (!sparse || await js('!!paintQA.catalog && !!paintQA.map')) {
    assert.ok(initial.projected > 0, 'Projected callouts must appear before playback advances')
  }
  if (sparse) {
    const interaction = await verifySparse({ client, replay, seek, pos, inspect, layout, fixture })
    assert.deepEqual(errors, [])
    return { name, lang, cold, interaction, sparse: true, catalogs: catalogs.size, pngs,
      mapWidth: initial.map, projected: initial.projected, checkedImages: checked, broken: 0, errors: 0, checks: 'ok' }
  }
  const { roster, feature, skills, equipment, weapons, armor } = samples(replay, synthetic)
  if (synthetic) {
    assert.equal(await pos(), feature.t)
    assert.ok(initial.canvas.skill && initial.canvas.ultimate, 'Paused demo did not repaint when imagery arrived')
    await capture('')
  }
  await seek(roster)
  const team = await inspect()
  assert.equal(team.roster.portrait, 10)
  assert.equal(team.roster.role, 10)
  assert.equal(team.roster.ultimate, 10)
  assert.equal(team.roster.heldSkill ?? 0,
    roster.players.filter(p => p.equippedSlot || p.weapon && skillWeapon(p.weapon)).length)
  assert.equal(team.canvas.portrait, 10)
  assert.equal(team.miniatures, 10)
  assert.equal(!!team.roster.credits, cold.creds)
  assert.ok(team.roster.weapon && team.roster.gear, 'No weapon or armor on the roster')
  assert.ok(team.projected >= 3 && team.labels >= team.projected)
  await layout()
  let seen = team.equipment
  for (const frame of equipment) {
    await seek(frame)
    seen = (await inspect()).equipment
  }
  assert.equal(seen.gear, armor.size)
  assert.equal((seen.weapon ?? 0) + (seen.weaponFallback ?? 0), weapons.size)
  assert.equal(seen.portrait, pngs.miniature)
  assert.equal(seen.ultimate, pngs.ultimate)
  assert.equal(seen.role, pngs.role)
  await seek(feature)
  const highlight = await inspect()
  assert.ok(highlight.feed.weapon > 0 && highlight.icons.spike, 'Missing feed weapons or Spike')
  assert.ok(await js('document.querySelector(".kill-weapon b")?.textContent==="HS"'))
  for (const [w, h] of [[1381, 800], [1280, 720], [1152, 845], [1024, 768], [390, 844], [1500, 920]]) {
    await resize(w, h)
    await layout()
    if (w === 1280) await capture('-laptop')
  }
  const clickFeed = await js('Number(document.querySelector(".feed-item").dataset.time)')
  await click('.feed-item')
  assert.equal(await pos(), clickFeed)
  await seek(feature)
  await click('#help')
  assert.ok(await js('document.querySelector("dialog").open && document.querySelectorAll("#legend p").length>=6'))
  await inspect()
  await capture('-guide')
  await click('#agent-guide summary')
  const profiles = await js('Array.from(document.getElementById("guide-agent").options, o=>o.value)')
  assert.ok(profiles.length >= new Set(replay.data.players.map(p => p.agent)).size)
  for (const [index, key] of profiles.entries()) {
    await select('#guide-agent', key)
    const ok = await js(`(() => {
      const box = document.getElementById("agent-profile")
      return box.children.length >= 5 && box.querySelectorAll(".skill-image").length >= 4 &&
        !!box.querySelector(".role-image") && !!box.querySelector(".portrait-image") &&
        box.scrollWidth <= box.clientWidth + 1 && !/<[^>]*>/.test(box.innerText) &&
        ![...document.images].some(img => /<[^>]*>/.test(img.title))
    })()`)
    assert.ok(ok, 'Agent guide must fit and use plain text and localized artwork')
    await inspect()
    if (!index) await capture('-agent')
  }
  await resize(360, 690)
  assert.ok(await js('document.querySelector("#shortcuts").scrollWidth<=document.querySelector("#shortcuts").clientWidth+1'))
  await resize(1500, 920)
  await click('#agent-guide summary')
  await click('#equipment-guide summary')
  const inventory = await js('Array.from(document.getElementById("guide-equipment").options, o => o.value)')
  let firearms = 0, shields = 0
  for (const key of inventory) {
    await select('#guide-equipment', key)
    const result = await js(`(() => {
      const box = document.querySelector('#equipment-profile'), img = box.querySelector('img')
      const table = box.querySelector('table')
      return img?.complete && img.naturalWidth && img.alt === box.querySelector('strong')?.textContent &&
        box.scrollWidth <= box.clientWidth + 1 && (table?.tBodies[0].rows.length && table.rows[0].cells.length === 4 ? 'gun' :
          img.classList.contains('shield-image') && box.querySelector('p')?.textContent.trim() ? 'shield' : '')
    })()`)
    assert.ok(result, 'Missing equipment artwork, range or shield description')
    if (result === 'gun') {
      if (!firearms++) await capture('-equipment')
    } else shields++
  }
  assert.ok(firearms > 0 && shields === 3)
  await resize(320, 568)
  await select('#guide-equipment', inventory[0])
  assert.ok(await js('document.querySelector("#shortcuts").scrollWidth<=document.querySelector("#shortcuts").clientWidth+1'))
  await resize(1500, 920)
  await click('#equipment-guide summary')
  await click('#dismiss')
  await click('#draw')
  assert.ok(await js('!document.getElementById("tools").hidden && [...document.querySelectorAll("#tools button")].every(b=>b.title&&b.textContent.trim())'))
  await click('[data-tool="arrow"]')
  const board = await rect('#board')
  await mouse('mousePressed', board.left + board.width * 0.48, board.top + board.height * 0.65)
  await mouse('mouseMoved', board.left + board.width * 0.31, board.top + board.height * 0.65)
  await mouse('mouseReleased', board.left + board.width * 0.31, board.top + board.height * 0.65)
  await tick()
  assert.equal(await js('document.getElementById("undo").disabled'), false)
  await capture('-draw')
  await click('#undo')
  await key('Escape')
  assert.ok(await js('document.getElementById("tools").hidden'))
  await click('#heat')
  await click('#heat-settings')
  // The heat query runs in cancellable tasks, independent of UI paints.
  await check('!document.getElementById("heat-legend").hidden')
  assert.ok(await js('!document.getElementById("heat-panel").hidden && !document.getElementById("heat-legend").hidden'))
  await select('#measure', 'kills')
  await click('#heat-all')
  await check('!document.getElementById("heat-legend").hidden')
  await capture('-heatmap')
  await click('#close')
  await click('#heat')
  await click('[data-panel="layers"]')
  await capture('-display')
  await click('[data-layer="callouts"]')
  assert.equal((await inspect()).labels, 0)
  await click('[data-layer="callouts"]')
  assert.ok((await inspect()).labels > 0)
  await click('#close')
  await click('[data-panel="events"]')
  await click('[data-filter="kill"]')
  assert.ok((await inspect()).log.weapon)
  const logTime = await js('Number(document.querySelector(".log-row").dataset.time)')
  await click('.log-row')
  assert.equal(await pos(), logTime)
  await seek(feature)
  await click('[data-filter="utility"]')
  await capture('-events')
  const drawn = []
  for (const [kind, events] of skills) {
    for (const e of events.slice(0, 12)) {
      const frame = replay.frame(e.t + Math.min(400, Math.floor(((e.end ?? e.t + 750) - e.t) / 2)))
      await seek(frame)
      const found = await js(`[...document.querySelectorAll('.log-row[data-time="${e.t}"] .skill-image')].some(img=>
        paintQA.images.some(source=>source.src===img.src && ['skill','ultimate'].includes(paintQA.lookup(source)?.kind)))`)
      if (found) {
        const result = await inspect()
        assert.ok(result.log.skill || result.log.ultimate)
        if (kind === 'ultimate') assert.ok(result.canvas.ultimate, 'Missing ultimate on map')
        drawn.push(kind)
        break
      }
    }
    assert.ok(drawn.includes(kind), 'No matching map and event icon for ' + kind)
  }
  assert.ok(drawn.includes('ability') && drawn.includes('ultimate'))
  if (synthetic) assert.equal(drawn.length, 7)
  await click('#close')
  await click('[data-panel="map"]')
  await click('#data-panel summary')
  assert.ok(await js('document.querySelector("#data-panel[open] #provenance")?.textContent.trim()'))
  const reports = Object.keys(replay.data.provenance.extractors ?? {})
  if (reports.length) {
    await click('#extractor-status summary')
    assert.equal(await js('document.querySelectorAll("#extractor-status .metric").length'), reports.length)
    assert.ok(await js('document.querySelector("#extractor-status").innerText.includes(' + JSON.stringify(format(lang, 'reportTitle')) + ')'))
  }
  await layout()
  await click('#close')
  await click('[data-round="1"]')
  assert.equal(await pos(), replay.data.rounds[1].start)
  await click('#play')
  await check(`Number(document.getElementById("seek").value)>${replay.data.rounds[1].start + 100}`)
  await click('#play')
  const economy = await verifyEconomy(js, replay, lang, seek)
  const interaction = await reviewChecks({ client, replay, lang, synthetic, inspect, capture })
  const ghost = replay.killList.find(e => {
    if (!expectsHead(e) || !e.target || !e.weapon || !replay.engagement(e).to) return false
    const round = replay.data.rounds[roundIndex(replay.data.rounds, e.t)]
    return e.t + 2300 < round.end && replay.frame(e.t + 2300).players.find(p => p.id === e.target)?.death === e
  })
  assert.ok(ghost, 'No durable recorded death')
  const death = replay.frame(ghost.t + 2300)
  await seek(death)
  const xy = await js(invoke(ghostPoint, ghost.target, replay.engagement(ghost).to))
  assert.ok(xy, 'Death portrait must persist after the engagement flash')
  await mouse('mouseMoved', ...xy)
  await check('!document.getElementById("board-tip").hidden')
  const expected = preciseTime(ghost.t - death.round.start)
  const hint = await js('document.getElementById("board-tip").textContent')
  await clickAt(...xy)
  if (await js('!document.getElementById("player-choices").hidden')) {
    const entry = '#player-choices [data-kill="' + replay.killIndex.get(ghost) + '"]'
    assert.ok(await js(`document.querySelector(${JSON.stringify(entry)})?.title.includes("${expected}")`))
    await click(entry)
  } else {
    assert.ok(hint.includes(expected) && hint.includes(format(lang, 'headshot')) && hint.includes('→'))
  }
  assert.equal(await pos(), ghost.t)
  assert.ok(await js('!document.getElementById("spotlight").hidden'))
  await click('[data-panel="map"]')
  await click('#map-options summary')
  await select('#rotation', '90°')
  await click('#flip-x')
  await click('#flip-y')
  assert.ok((await inspect()).projected > 0)
  await click('#flip-y')
  await click('#flip-x')
  await select('#rotation', '0°')
  await click('#close')
  await click('#zoom-in')
  assert.ok((await inspect()).projected > 0)
  await click('#reset')
  await seek(synthetic ? feature : roster)
  await click('.player')
  assert.ok(await js('document.querySelector(".player.selected") && !document.getElementById("following").hidden'))
  try {
    await check('document.querySelector(".player.selected .portrait-image")?.naturalWidth >= 512', 20000)
  } catch (error) {
    const width = await js('document.querySelector(".player.selected .portrait-image")?.naturalWidth')
    assert.fail(JSON.stringify({ issue: error.message, portraitWidth: width, downloads: pngs.agents ?? 0, errors }))
  }
  assert.equal(pngs.agents, 1, 'One selected portrait should upgrade')
  await check('paintQA.images.some(img => img.naturalWidth === 64 && paintQA.lookup(img)?.miniature)')
  assert.ok(await js(invoke(badgeDetails)), 'Player inspector lacks the selected agent or statistics')
  await capture('-follow')
  await click('#heat')
  await resize(1024, 768)
  const heat = await rect('#heat-legend'), follow = await rect('#following')
  assert.ok(heat.bottom <= follow.top || heat.top >= follow.bottom || heat.right <= follow.left, 'Heat legend covers follow control')
  await resize(1500, 920)
  await click('#heat')
  await js(invoke(indexArtwork, cacheName, locales[lang]))
  await verifyOverlays({ client, replay, lang, synthetic, inspect })
  await seek(synthetic ? feature : roster)
  const saved = await pos(), other = lang === 'ko' ? 'en' : 'ko'
  await js('window.originalViewer = true')
  await click('#language')
  await stage('Language switch')
  assert.equal(await pos(), saved)
  assert.ok(await js('window.originalViewer && document.querySelector(".player.selected") && !document.getElementById("following").hidden'))
  assert.equal(await js('localStorage.getItem("vrfview:lang")'), other)
  assert.equal(await js('document.documentElement.lang'), other)
  assert.equal(await js('document.getElementById("open").textContent'), format(other, 'open'))
  await click('#following')
  assert.ok(await js('document.getElementById("following").hidden'))
  await js(invoke(indexArtwork, cacheName, locales[other]))
  const after = await inspect()
  assert.ok(after.projected > 0 && after.roster.portrait === 10)
  assert.deepEqual(errors, [])
  return { name, lang, cold, economy, interaction, agentProfiles: profiles.length, ghost: true, orientation: true, catalogs: catalogs.size, pngs, mapWidth: team.map, callouts: team.labels, projected: team.projected,
    portraitsOnBoard: team.canvas.portrait, roster: team.roster, feedWeapons: highlight.feed.weapon,
    distinctCardArt: seen, effects: drawn, checkedImages: checked, broken: 0, errors: 0, checks: 'ok' }
}

const work = mkdtempSync(join(tmpdir(), 'vrfview-live-'))
const { base, server } = await viewerServer(packed, sparseBundle)
try {
  for (const scenario of scenarios) for (const lang of ['ko', 'en']) {
    const client = await chromium(join(work, scenario.name + '-' + lang))
    try { console.log(JSON.stringify(await verify(scenario, lang, base, client))) }
    finally { await client.close() }
  }
} finally {
  server.close()
  rmSync(work, { recursive: true, force: true })
}
