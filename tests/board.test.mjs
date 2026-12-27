import test from 'node:test'
import assert from 'node:assert/strict'
import { Board, defaultLayers, nearby } from '../dist/board.js'
import { callouts } from '../dist/callouts.js'
import { apply, Camera } from '../dist/geometry.js'
import { effect } from '../dist/effects.js'
import { Labels } from '../dist/labels.js'
import { combat, drawSpike } from '../dist/markers.js'

const m = [1, 0, 0, 1, 0, 0]
const site = { superRegionName: 'A', regionName: 'Site', location: { x: 290, y: 190 } }
const scene = () => {
  const paint = []
  const ctx = new Proxy({
    measureText: value => ({ width: value.length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
  }, { get: (ctx, key) => ctx[key] ?? ((...args) => { paint.push([key, ...args]) }) })
  const camera = new Camera({ minX: 0, maxX: 500, minY: 0, maxY: 500 })
  camera.width = camera.height = 500
  return { camera, paint, ctx, layers: defaultLayers(), labels: new Labels(500, 500), hotspots: [],
    art: { callouts: [site], spike: {} } }
}

test('overlapping tooltip targets use the nearest marker and break ties in paint order', () => {
  const board = { pick: () => [], info: { detail: e => e.name }, hotspots: [
    { q: [34, 60], title: 'Callout' }, { q: [40, 60], title: 'Smoke' }, { q: [40, 60], event: { name: 'Spike' } },
  ] }
  const hover = x => Board.prototype.tooltip.call(board, [x, 60])
  assert.equal(hover(35), 'Callout')
  assert.equal(hover(40), 'Spike')
  assert.equal(hover(56), '')
})

test('nearby portraits are selectable in stable order, including coincident death locations', () => {
  const hit = (p, x, death) => ({ p, q: [x, 50], radius: 18, death })
  const targets = [hit(1, 40, {}), hit(4, 40), hit(2, 40), hit(5, 50), hit(3, 120)]
  const picks = (q, selected) => nearby(targets, q, selected).map(h => h.p)
  assert.deepEqual(picks([40, 50]), [2, 4, 1, 5])
  assert.deepEqual(picks([42, 50], 1), [1, 2, 4, 5])
  assert.deepEqual(picks([49, 50], 4), [5, 4, 2, 1])
  assert.deepEqual(picks([120, 69]), [])
})

test('map labels project exactly through camera rotation and both reflections, yielding to players', () => {
  for (const rotation of [0, 90, 180, 270]) {
    for (const flipX of [false, true]) for (const flipY of [false, true]) {
      const a = scene()
      a.camera.orientation = { rotation, flipX, flipY }
      const matrix = a.camera.matrix
      const q = apply(matrix, site.location.x, site.location.y)
      callouts(a, matrix)
      assert.deepEqual(a.hotspots[0].q, q)
      assert.equal(a.hotspots[0].title, 'A Site')
      const b = scene()
      b.labels.block(...q, 42)
      callouts(b, matrix)
      assert.deepEqual(b.hotspots[0].q, q)
      assert.notDeepEqual(b.hotspots[1].q, q)
      assert.deepEqual(b.paint.find(([k]) => k === 'moveTo').slice(1), q)
    }
  }
})

test('zoom reveals more minor locations while reserving named sites', () => {
  const count = zoom => {
    const b = scene()
    b.camera.zoom = zoom
    b.art.callouts.push(...Array.from({ length: 12 }, (_, i) =>
      ({ regionName: 'Lane ' + i, location: { x: 70 + i % 4 * 115, y: 60 + Math.floor(i / 4) * 130 } })))
    callouts(b, m)
    const labels = b.paint.filter(([k]) => k === 'fillText')
    assert.equal(labels[0][1], 'A Site')
    return labels.length
  }
  assert.ok(count(3) > count(1))
})

test('the Spike and defuser stay distinct and unmeasured attempts use a dashed ring', () => {
  const armed = { status: 'defusing', at: [240, 260, 10], duration: 45, attemptStart: 1000, attemptEnd: 1900 }
  const draw = spike => {
    const b = scene()
    b.labels.block(240, 260, 42)
    drawSpike(b, { phase: 'POST-PLANT', spike, clock: 15000, t: 1450 }, m)
    const marker = b.paint.find(([k]) => k === 'drawImage')
    assert.equal(marker[1], b.art.spike)
    assert.ok(Math.hypot(marker[2] + 10 - 240, marker[3] + 10 - 260) >= 42)
    assert.deepEqual(b.paint.find(([k]) => k === 'moveTo').slice(1), [240, 260])
    if (spike.status === 'defusing' && spike.progress === undefined) {
      assert.ok(b.paint.some(([k, a]) => k === 'setLineDash' && a[0] === 3))
    }
    return b.paint.find(([k, , , r]) => k === 'arc' && r === 21)
  }
  assert.equal(draw(armed), undefined)
  const measured = draw({ ...armed, progress: 1.75 })
  assert.equal(measured[5] - measured[4], Math.PI / 2)
  const half = draw({ ...armed, status: 'planted', section: 1 })
  assert.equal(half[5] - half[4], Math.PI)
  assert.equal(draw({ ...armed, attemptEnd: undefined }), undefined)
})

test('Wingman carries the Spike on its own track using the official skill when available', () => {
  const b = scene(), image = {}
  b.art.abilities = new Map([['AggroBot', new Map([['Ability1', { image }]])]])
  const spike = { status: 'carried', at: [150, 240, 20], carrierProxy: 'Wingman' }
  drawSpike(b, { phase: 'LIVE', spike, t: 5000 }, m)
  assert.ok(b.paint.some(([k, img, x, y]) => k === 'drawImage' && img === image && x === 140 && y === 230))
})

test('a single trigger pull draws every recorded ray through the same rotated view', () => {
  const b = scene()
  b.layers.shots = true
  const shot = { kind: 'shot', t: 80, at: [50, 70, 6], vector: [1, 0, 0], extraVectors: [[0.8, 0.6, 0], [0.8, -0.6, 0]] }
  combat(b, { ...shot, at: undefined, p: 1 }, { t: 100 }, m)
  assert.ok(!b.paint.some(([k]) => k === 'moveTo'))
  combat(b, shot, { t: 100 }, [0, -0.1, 0.1, 0, 200, 350])
  assert.deepEqual(b.paint.filter(([k]) => k === 'moveTo'), Array(3).fill(['moveTo', 207, 345]))
  assert.deepEqual(b.paint.filter(([k]) => k === 'lineTo').map(([, x, y]) => [Math.round(x), Math.round(y)]),
    [[207, 185], [303, 217], [111, 217]])
})

test('ability kills use the resolved skill on the map, with distance only while spotlighted', () => {
  const e = { t: 800, kind: 'kill', weapon: 'Blade Storm', p: 1, target: 2 }
  const frame = { t: 800, round: { attack: 'Red' }, players: [{ id: 2, death: e }] }
  const picture = {}
  const draw = (selected, enabled) => {
    const b = scene()
    b.spotlight = selected ? e : undefined
    b.layers.ability = enabled
    b.info = { players: new Map([[1, { team: 'Red' }]]), skill: () => ({ image: picture }), detail: () => 'Details' }
    b.replay = { engagement: () => ({ from: [40, 200, 0], to: [420, 200, 0], meters: 3.8 }) }
    combat(b, e, frame, m)
    assert.ok(b.paint.some(([key, x, y]) => key === 'lineTo' && x === 420 && y === 200))
    assert.equal(b.paint.some(([key, image]) => key === 'drawImage' && image === picture), enabled)
    assert.equal(b.paint.some(([key, value]) => key === 'fillText' && value === '3.8 m'), selected)
  }
  draw(true, true)
  draw(false, true)
  draw(true, false)
})

test('a selected skill kill finds room beyond a cluster of overlapping agents', () => {
  const b = scene(), event = { kind: 'kill', t: 800, p: 1, target: 2, weapon: 'Shock Bolt' }
  const picture = {}
  b.spotlight = event
  b.labels.block(250, 231, 150, 150)
  b.info = { players: new Map([[1, { team: 'Red' }]]), skill: () => ({ image: picture }), detail: () => 'Details' }
  b.replay = { engagement: () => ({ from: [220, 250, 0], to: [280, 250, 0], meters: 0.6 }) }
  combat(b, event, { t: 800, round: { attack: 'Red' }, players: [{ id: 2, death: event }] }, m)
  assert.ok(b.paint.some(([key, image]) => key === 'drawImage' && image === picture))
  assert.ok(b.paint.some(([key, x, y]) => key === 'moveTo' && x === 250 && y === 250))
  assert.equal(b.hotspots[0].title, 'Details')
})

test('touch expands small player hit targets without moving the portrait', () => {
  const target = { p: 1, q: [200, 80], radius: 16 }
  assert.deepEqual(nearby([target], [220, 80]), [])
  assert.deepEqual(nearby([target], [222, 80], undefined, true), [target])
  assert.deepEqual(nearby([target], [223, 80], undefined, true), [])
})

test('reduced motion suppresses the pulse without hiding the countdown ring', () => {
  const b = scene()
  b.reduceMotion = true
  drawSpike(b, { phase: 'POST-PLANT', clock: 20000, t: 600,
    spike: { status: 'planted', at: [100, 90, 0], duration: 40, seconds: 20 } }, m)
  const rings = b.paint.filter(([key]) => key === 'arc')
  assert.ok(rings.every(([, , , r]) => r <= 16))
  assert.ok(rings.some(a => a[5] - a[4] === Math.PI))
})

test('a verified empty patch has no area, locator or hover target', () => {
  const b = scene()
  effect(b, { t: 900, kind: 'ground', emptyPatch: true, at: [10, 20, 0] }, { t: 1050, players: [] }, m)
  assert.equal(b.paint.length, 0)
  assert.equal(b.hotspots.length, 0)
})

test('an unknown smoke, trap or area radius gets a hollow locator', () => {
  for (const kind of ['smoke', 'ground', 'trap']) {
    const b = scene()
    b.layers.ability = false
    effect(b, { t: 900, kind, at: [200, 180, 0] }, { t: 1050, players: [] }, m)
    assert.ok(b.paint.some(([key]) => key === 'setLineDash'))
    assert.ok(b.paint.some(([key]) => key === 'stroke'))
    assert.ok(!b.paint.some(([key]) => key === 'fill'))
  }
})

test('reference sizes follow the camera scale and carry an inspectable dashed outline', () => {
  for (const zoom of [1, 2]) {
    const b = scene()
    b.camera.zoom = zoom
    b.layers.ability = false
    const area = { t: 100, end: 1000, kind: 'ground', at: [120, 80, 0], referenceRadius: 125 }
    effect(b, area, { t: 350, players: [] }, m)
    assert.ok(b.paint.some(([k, dash]) => k === 'setLineDash' && dash.length))
    assert.ok(b.paint.some(([k, , , radius]) => k === 'arc' && radius === b.camera.scale * 125))
    assert.equal(b.hotspots[0].event, area)
  }
})

test('measured ground radii take precedence over class estimates without a dashed outline', () => {
  const b = scene()
  b.layers.ability = false
  const area = { t: 100, end: 1000, kind: 'ground', at: [120, 80, 0], radius: 415, referenceRadius: 450 }
  effect(b, area, { t: 350, players: [] }, m)
  assert.ok(!b.paint.some(([k, dash]) => k === 'setLineDash' && dash.length))
  assert.ok(b.paint.some(([k, , , radius]) => k === 'arc' && radius === b.camera.scale * 415))
})

test('an anchor range follows the measured size and the deployables toggle', () => {
  const b = scene()
  const frame = { t: 200, round: { attack: 'Red' }, players: [{ id: 1, team: 'Blue' }] }
  const anchor = { t: 100, end: 1400, kind: 'ability', slot: 5, p: 1, at: [40, 80, 5], radius: 1800, summon: true }
  b.layers.ability = false
  b.layers.summon = false
  effect(b, anchor, frame, m)
  assert.equal(b.paint.length, 0)
  b.layers.summon = true
  effect(b, anchor, frame, m)
  assert.ok(b.paint.some(([k, , , radius]) => k === 'arc' && radius === b.camera.scale * 1800))
  assert.equal(b.hotspots[0].event, anchor)
})

test('a broken barrier leaves a gap and a trap line joins measured endpoints only', () => {
  const b = scene()
  b.layers.ability = false
  const wall = { kind: 'wall', t: 100, end: 1000, segments: [
    { t: 100, end: 300, points: [[35, 25], [80, 25]] },
    { t: 110, end: 900, points: [[80, 25], [125, 25]] },
  ] }
  effect(b, wall, { t: 300, players: [] }, m)
  assert.ok(!b.paint.some(([k, x]) => k === 'moveTo' && x === 35))
  assert.ok(b.paint.some(([k, x]) => k === 'lineTo' && x === 125))
  const wire = { kind: 'trap', t: 100, at: [10, 80, 0], points: [[10, 80], [75, 170]] }
  effect(b, wire, { t: 300, players: [] }, m)
  assert.ok(b.paint.some(([k, x, y]) => k === 'lineTo' && x === 75 && y === 170))
})

test('a plant observed after elimination remains visible without a live pulse or attempt arc', () => {
  const b = scene()
  const spike = { status: 'planted', at: [200, 180, 0], duration: 45 }
  drawSpike(b, { phase: 'POST-ROUND', clock: 2100, t: 7400, spike }, m)
  assert.ok(b.paint.some(([key, image]) => key === 'drawImage' && image === b.art.spike))
  assert.equal(b.paint.filter(([key]) => key === 'arc').length, 1)
})

test('map targeting holds observed cursor motion and replaces the selection with both confirmed points', () => {
  const board = scene()
  const art = {}
  board.art.skill = () => ({ image: art, slot: 'Grenade' })
  const base = { p: 1, kind: 'ability', slot: 5, at: [32, 65, 0] }
  const cursor = { ...base, targeting: 'cursor', t: 100, end: 450, motion: [200, 85, 95, 0, 400, 105, 80, 0] }
  const click = { ...base, targeting: 'single', t: 460 }
  const confirmed = { ...base, targeting: 'multi', t: 480, points: [[32, 65], [51, 103]] }
  const state = (t, effects) => ({ t, effects, round: { attack: 'Red' }, players: [{ id: 1, team: 'Red' }] })
  effect(board, cursor, state(300, [cursor]), m)
  assert.equal(board.paint.length, 0)
  board.layers.targeting = true
  board.art.map = { transform: [0.012, 0, 0, 0.01, 0, 0] }
  effect(board, cursor, state(300, [cursor]), m)
  assert.equal(board.hotspots.length, 0)
  board.art.map = { transform: [0.01, 0, 0, 0.01, 0, 0] }
  effect(board, cursor, state(300, [cursor]), m)
  assert.deepEqual(board.hotspots[0].q, [85, 95])
  assert.ok(board.paint.some(([key, dash]) => key === 'setLineDash' && dash.length > 0))
  for (const e of [click, confirmed]) effect(board, e, state(490, [click, confirmed]), m)
  assert.deepEqual(board.hotspots.slice(1).map(h => h.q), confirmed.points)
  assert.equal(board.paint.filter(([key, img]) => key === 'drawImage' && img === art).length, 3)
})

test('the first screen vertex cannot be painted or hovered in advance, including legacy start positions', () => {
  const wall = { kind: 'wall', t: 100, end: 300, points: [[50, 70]], times: [150] }
  for (const t of [130, 150, 149]) for (const at of [undefined, [50, 70, 0]]) {
    const b = scene()
    b.layers.ability = false
    effect(b, { ...wall, at }, { t, players: [] }, m)
    assert.equal(b.hotspots.length, Number(t === 150))
    assert.equal(b.paint.length > 0, t === 150)
  }
})

test('only the matching Wingman at a drawable Spike position can displace a summon marker', () => {
  const at = [40, 80, 0]
  for (const [effectAgent, p, carrier, location, hidden] of [
    ['Guide', undefined, undefined, at, false], ['AggroBot', undefined, undefined, at, false],
    ['AggroBot', 1, 1, undefined, false], ['AggroBot', 1, 1, [80, 40, 0], false], ['AggroBot', 1, 1, at, true],
  ]) {
    const b = scene()
    b.layers.ability = false
    effect(b, { t: 100, kind: 'ability', slot: 4, p, at, effectAgent, summon: true },
      { t: 150, players: [], spike: { carrierProxy: 'Wingman', carrier, at: location } }, m)
    assert.equal(b.hotspots.length, hidden ? 0 : 1)
  }
})
