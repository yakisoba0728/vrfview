/** Foundry is an invented layout and a deterministic 26-round scenario.
 * The board is reconstructed from these paths just like an imported match. */
import { bindPosition, bindSite, bindWorld } from './bind.js'
import { KINDS, validate } from './model.js'
import type { ArmorType, Loadout, Player, Point, ReplayEvent, Round, State, Team, Track, Vec } from './model.js'

const identities = [
  ['Mica', 'Jett', 'Duelist'], ['Atlas', 'Sova', 'Initiator'], ['Rook', 'Clove', 'Controller'],
  ['Vale', 'Viper', 'Controller'], ['Pixel', 'Killjoy', 'Sentinel'],
  ['Onyx', 'Reyna', 'Duelist'], ['Echo', 'Omen', 'Controller'], ['Delta', 'Cypher', 'Sentinel'],
  ['Lumen', 'Skye', 'Initiator'], ['Finch', 'Sage', 'Sentinel'],
]
const weapons = ['Vandal', 'Phantom', 'Vandal', 'Operator', 'Spectre', 'Phantom', 'Vandal', 'Guardian', 'Phantom', 'Vandal']
const sites: Point[] = [[29, 38], [78, 43], [131, 40]]
const sides: Team[] = ['Red', 'Blue']
const world = ([x, y]: Point): Vec => [Math.round((50 - y) * 100), Math.round((x - 80) * 100),
  x > 100 && y < 44 ? 260 : x < 55 && y < 28 ? 180 : y > 80 ? -100 : 0]
export const DEMO_ROUND = 10
export const DEMO_TIME = 53850

// Each route has separate approach, contact and site positions. Additional
// lateral routes link them so that the full match explores the entire floor.
const attacks: Point[][] = [
  [[55, 86], [29, 86], [12, 69], [12, 55], [22, 55], [22, 45], [29, 38]],
  [[60, 80], [50, 70], [35, 70], [35, 58], [43, 50], [43, 38], [29, 38]],
  [[61, 87], [61, 71], [55, 65], [55, 50], [64, 50], [71, 43], [78, 43]],
  [[75, 78], [75, 66], [84, 66], [91, 59], [91, 52], [87, 52], [78, 43]],
  [[98, 86], [110, 74], [110, 56], [103, 56], [103, 43], [94, 43], [78, 43]],
  [[100, 86], [127, 86], [137, 76], [137, 62], [126, 62], [126, 45], [131, 40]],
  [[103, 80], [121, 80], [148, 64], [148, 54], [143, 54], [143, 40], [131, 40]],
]
const defense: Point[][] = [
  [[66, 12], [48, 12], [40, 20], [19, 20], [12, 27], [12, 38], [29, 38]],
  [[61, 12], [50, 23], [50, 32], [43, 32], [43, 38], [35, 38], [29, 38]],
  [[64, 12], [64, 24], [58, 30], [58, 38], [64, 38], [71, 38], [78, 43]],
  [[84, 17], [84, 26], [76, 26], [76, 35], [83, 35], [83, 43], [78, 43]],
  [[94, 12], [103, 21], [103, 30], [94, 30], [94, 37], [94, 43], [78, 43]],
  [[106, 12], [122, 12], [122, 25], [114, 33], [114, 40], [123, 40], [131, 40]],
  [[105, 12], [122, 12], [143, 23], [143, 32], [143, 40], [138, 40], [131, 40]],
]
const rotates: Point[][] = [
  [[43, 38], [43, 50], [55, 50], [55, 38], [64, 38], [78, 43]],
  [[94, 43], [103, 43], [114, 43], [114, 40], [123, 40], [131, 40]],
]

function path(id: number, r: number, attack: boolean, site: number, retake: boolean): Point[] {
  const local = (id - 1) % 5
  const featured = r === DEMO_ROUND
  const lane = retake ? [1, 3, 5][site] : featured ? (attack ? [1, 2, 3, 4, 5] : [0, 1, 3, 4, 6])[local] :
    local === 1 ? [0, 2, 5][site] : (2 * local + r * 3 + Number(attack)) % 7
  const spawn: Point = [72 + local * 4, (attack ? 89 : 10) + (local % 2) * 2]
  const route = (attack ? attacks : defense)[lane]
  const points = [spawn, ...route]
  if (retake) {
    const location: Point = [sites[site][0] + 1.45, sites[site][1] + 1.1]
    return [...points, route[5], route[5], location, location, location, route[5]]
  }
  if (featured && (local !== 1 || !attack)) {
    const contact: Point[] = attack ? [[35, 59], [68, 46], [89, 63], [110, 58], [136, 62]] :
      [[14, 33], [49, 24], [80, 26], [103, 32], [143, 30]]
    points[5] = points[6] = points[7] = contact[local]
    return [...points, route[4], route[5], route[6], route[5], route[4], route[3]]
  }
  if (local === 1 && attack) {
    points[5] = route[5]
    points[6] = sites[site]
    points[7] = featured ? [61, 49] : route[5]
  }
  if (lane <= 1 && site === 1) return [...points, ...rotates[0]]
  if (lane >= 5 && site === 1) return [...points, ...rotates[1].slice().reverse()]
  if (lane > 1 && lane < 5 && site === 0) return [...points, ...rotates[0].slice().reverse()]
  if (lane > 1 && lane < 5 && site === 2) return [...points, ...rotates[1]]
  return [...points, route[5], route[4], route[3], route[4], route[5], route[6]]
}

const times = [0, 9400, 18400, 25500, 32800, 40500, 50000, 55300, 65000, 73000, 81000, 87500, 93500, 104000]
function at(route: Point[], ms: number, id: number, stationary = false): Vec {
  const j = Math.max(1, times.findIndex(t => t >= ms))
  const a = route[j - 1], b = route[j]
  const u = (ms - times[j - 1]) / (times[j] - times[j - 1])
  const move = u * u * (3 - 2 * u)
  const sway = stationary ? 0 : 0.6
  return world([a[0] + (b[0] - a[0]) * move + Math.sin(ms / 2900 + id) * sway,
    a[1] + (b[1] - a[1]) * move + Math.cos(ms / 1630 + id) * sway])
}

export type DemoMap = 'Foundry' | 'Bind'
export function demo(map: DemoMap = 'Foundry') {
  const bind = map === 'Bind'
  const players: Player[] = identities.map(([label, agent, role], i) =>
    ({ id: i + 1, label, agent, role, team: sides[Math.floor(i / 5)] }))
  const tracks: Track[] = players.map(p => ({ p: p.id, samples: [] }))
  const rounds: Round[] = [], events: ReplayEvent[] = [], states: State[] = []
  const assists = Array(11).fill(0) as number[]
  const winners = 'RRBRBBRRBRRBBRBBRBRBRBBR' + 'RR'
  let start = 0
  for (let r = 0; r < winners.length; r++) {
    // Rotate assignments within each team so different players take entry
    // and support routes. Stats stay attached to players through side swaps.
    const seat = (slot: number) => 1 + (slot > 5 ? 5 : 0) + (slot - 1 + r * (slot > 5 ? 2 : 1)) % 5
    const openingAssists = assists.slice()
    const attack = r < 12 || r === 24 ? 'Red' : 'Blue'
    const winner = winners[r] === 'R' ? 'Red' : 'Blue'
    const a = attack === 'Red' ? 0 : 5, d = 5 - a
    const site = bind ? (r + 1) % 2 : r % 3
    const target = bind ? bindSite(site) : world(sites[site])
    const result = winner === attack ? r % 2 === 0 ? 'detonation' : 'elimination' :
      r % 3 === 0 ? 'time_expired' : r % 2 === 0 ? 'elimination' : 'defuse'
    const plant = result === 'detonation' || result === 'defuse' || (result === 'elimination' && r % 3 === 0)
    const post = result === 'detonation' ? 95000 : result === 'defuse' ? 90100 : 93100
    const end = start + post + 6000
    const loadouts: Loadout[] = []
    rounds.push({ number: r + 1, loadouts, start, live: start + 18500, post: start + post, end, attack, winner, result })
    const routes = players.map(p => path(p.id, r, p.team === attack, site, result === 'defuse' && p.id === d + 3))
    const position = (id: number, ms: number) => {
      if (id === a + 2 && r % 3 === 2 && ms >= 29000 && ms < 40500) {
        ms = 29000 + Math.max(0, ms - 32500) * 11500 / 8000
      }
      if (bind) return bindPosition(id, players[id - 1].team === attack, site, ms, result === 'defuse' && id === d + 3)
      // Reach the site before starting the plant and hold through completion.
      if (plant && id === a + 2 && ms >= 40500 && ms <= 50000) {
        ms = Math.min(50000, 40500 + (ms - 40500) * 9500 / 5400)
      }
      const stationary = (plant && id === a + 2 && Math.abs(ms - 50000) <= 300) ||
        (result === 'defuse' && id === d + 3 && ms >= 81000 && ms <= 90500)
      return at(routes[id - 1], ms, id, stationary)
    }
    const add = (ms: number, kind: ReplayEvent['kind'], fields: Omit<ReplayEvent, 't' | 'kind'> = {}) => {
      if (fields.p) fields.p = seat(fields.p)
      if (fields.target) fields.target = seat(fields.target)
      events.push({ ...fields, kind, t: start + ms })
    }
    const sidearmOnly = (id: number) => r === 0 || r === 12 || r === 2 && id <= 5 || r === 7 && id > 8
    const gun = (id: number) => sidearmOnly(id) ? id % 2 ? 'Ghost' : 'Classic' : weapons[(id + 9 + r) % 10]
    const armor = (id: number) => sidearmOnly(id) ? 0 : id % 3 ? 50 : 25
    if (r === 12 || r >= 24) add(0, 'switch')
    add(1000, 'carry', { p: a + 2 })
    if (r % 3 === 2) {
      add(29000, 'drop', { p: a + 2, at: position(a + 2, 29000) })
      add(32500, 'carry', { p: a + 2 })
    }
    if (plant) {
      add(46000, 'planting', { p: a + 2, end: start + 50000, outcome: 'planted' })
      add(50000, 'plant', { p: a + 2, at: target, site: 'ABC'[site], seconds: 45 })
      for (let t = 55000; t < post; t += 5000) add(t, 'fuse', { seconds: (95000 - t) / 1000 })
    }
    const losses = new Map<number, { at: number, until?: number }>()
    function burst(t: number, shooter: number, victim: number, fatal: boolean) {
      const from = position(shooter, t), hit = position(victim, t)
      const length = Math.max(1, Math.hypot(from[0] - hit[0], from[1] - hit[1]))
      const vector = hit.map((v, i) => (v - from[i]) / length) as Vec
      const blades = r === DEMO_ROUND && t === 77700
      const weapon = blades ? 'Blade Storm' : gun(shooter)
      if (!blades) for (let n = 0; n < 4; n++) {
        const ms = t - 290 + n * 92
        const ammo = !r && shooter === d + 2 ? 14 - n : undefined
        add(ms, 'shot', { p: shooter, at: from, vector, weapon, burst: n, ammo })
        if (ammo !== undefined) states.push({ p: seat(shooter), t: start + ms, magazineAmmo: ammo })
      }
      const amount = blades ? 150 : fatal ? 156 : 36
      add(t, 'damage', { p: shooter, target: victim, amount, at: hit, weapon, lethal: fatal })
      if (fatal) {
        losses.set(victim, { at: t })
        add(t, 'kill', { p: shooter, target: victim, at: hit, weapon, head: shooter === a + 2 || victim % 2 === 1 })
        const helper = shooter === a + 2 ? a + 3 : shooter === d + 3 ? d + 2 : undefined
        if (helper) states.push({ p: seat(helper), t: start + t, assists: ++assists[seat(helper)] })
      }
      const absorbed = Math.min(armor(victim), amount * 2 / 3)
      states.push({ p: seat(victim), t: start + t, hp: fatal ? 0 : 100 - amount + absorbed, armor: fatal ? 0 : armor(victim) - absorbed })
    }
    burst(26000, d + 2, a + 1, false)
    burst(34200, d + 3, a + 4, true)
    if (r === 0) {
      const p = seat(d + 2)
      states.push({ p, t: start + 20000, magazineAmmo: 15, reserveAmmo: 45 },
        { p, t: start + 26500, reloading: true },
        { p, t: start + 28000, reloading: false, magazineAmmo: 15, reserveAmmo: 41 })
      add(39900, 'revive', { p: a + 4 })
      states.push({ t: start + 39900, p: seat(a + 4), hp: 100, armor: 0 })
      losses.get(a + 4)!.until = 39900
    }
    burst(46600, a + 1, d + 2, false)
    burst(53300, a + 2, d + 1, true)
    burst(53920, d + 3, a + 3, false)
    burst(59300, a + 3, d + 5, true)
    burst(r === DEMO_ROUND ? 74000 : 68600, d + 2, a + 5, true)
    if (winner === attack) {
      burst(77700, a + 1, d + 2, true)
      burst(85600, a + 2, d + 4, true)
      if (result === 'elimination') burst(post - 380, a + 3, d + 3, true)
    } else {
      burst(73500, d + 3, a + 3, true)
      burst(81000, d + 4, a + 1, true)
      if (result === 'elimination') burst(post - 280, d + 2, a + 2, true)
    }
    // Ability owners refer to stable roster identities, independent of lane rotation.
    const caster = (id: number) => players.find(p => seat(p.id) === id)!.id
    const point = (foundry: Point, atA: Point, atB: Point) => bind ? bindWorld(site ? atB : atA) : world(foundry)
    for (const [t, at, player, duration] of [
      [20200, point([61, 47], [689, 530], [220, 557]), 3, 14500],
      [40200, point([121, 41], [847, 445], [174, 443]), 7, 18300],
      [47600, point([41, 38], [660, 385], [162, 271]), 3, 15800],
      [51500, point([91, 48], [724, 217], [417, 463]), 7, 15500],
      [73500, point([78, 39], [707, 381], [317, 342]), 3, 12500],
    ] as [number, Vec, number, number][]) {
      if (r === DEMO_ROUND && t === 47600) {
        const p = caster(player)
        add(t - 1300, 'ability', { p, targeting: 'cursor', at: [at[0] - 460, at[1], at[2]], slot: 5,
          motion: [start + t - 1100, at[0] - 230, at[1], at[2], start + t - 900, ...at], end: start + t - 800 })
        add(t - 800, 'ability', { p, targeting: 'single', at, slot: 5 })
        add(t - 550, 'ability', { p, targeting: 'multi', at, slot: 5 })
      }
      add(t, 'smoke', { p: caster(player), at, end: start + t + duration, radius: 540, slot: 5 })
    }
    add(40500, 'trap', { p: caster(8), at: point([142, 53], [719, 616], [844, 605]), end: start + 79000, radius: 195, slot: 3 })
    const wall = [[110, 49], [116, 44], [123, 44]] as Point[]
    const barrier = site ? [[418, 217], [457, 217], [478, 191]] : [[604, 494], [637, 494], [655, 512]]
    add(45500, 'wall', { p: caster(10), slot: 3, points: wall.map((p, i) =>
      (bind ? bindWorld(barrier[i] as Point) : world(p)).slice(0, 2) as Point),
      times: [45500, 45800, 46100].map(t => start + t), end: start + 62000 })
    add(49800, 'ground', { p: caster(5), slot: 3, at: point([54, 65], [731, 532], [232, 595]), end: start + 57800, radius: 415 })
    add(54300, 'blind', { p: caster(9), slot: 5, target: a + 3, end: start + 56200 })
    const shape = (points: Point[]) => points.map(([x, y]): Point => [target[0] + x, target[1] + y])
    add(63700, 'cells', { p: caster(10), slot: 4, points: shape([[-450, 120], [-390, 120], [-510, 140]]), end: start + 71800 })
    add(71600, 'patch', { p: caster(5), slot: 3, points: shape([[40, 105], [230, 75], [250, 80], [90, 350], [51, 320]]),
      active: true, end: start + 79700 })
    add(27400, 'ability', { slot: 4, p: a + 2, at: position(a + 2, 27400) })
    add(75100, 'ultimate', { p: d + 3, end: start + 79800 })
    if (r === DEMO_ROUND) {
      add(52000, 'ultimate', { p: caster(1), end: start + 79800 })
      states.push({ p: 1, t: start + 52000, ult: 0, ultReady: false })
    }
    if (result === 'detonation') add(95000, 'explode', { at: target })
    if (result === 'defuse') {
      add(83100, 'defusing', { p: d + 3, active: true, end: start + 90100, outcome: 'completed', seconds: 0 })
      for (let t = 83600; t < 90100; t += 500) add(t, 'progress', {
        seconds: (t - 83100) / 1000, section: t === 86600 ? 1 : undefined,
      })
      add(90100, 'defuse', { p: d + 3, at: target })
    }
    for (const p of players) {
      const id = p.id, samples = tracks[seat(id) - 1].samples
      const armorType: ArmorType | null = armor(id) ? id % 3 ? 'Heavy' : id === 6 ? 'Light' : 'Plasma' : null
      loadouts.push({ p: seat(id), primary: sidearmOnly(id) ? null : gun(id),
        sidearm: sidearmOnly(id) ? gun(id) : 'Classic', armorType })
      states.push({ t: start, p: seat(id), hp: 100, armor: armor(id), armorType,
        weapon: gun(id), credits: 200 + ((id * 11 + r * 7) % 40) * 100,
        ult: (id * 3 + r) % 8, ultReady: (id * 3 + r) % 8 === 7, assists: openingAssists[seat(id)] })
      const death = losses.get(id)
      for (let ms = 0; ms < end - start; ms += 150) {
        if (death && ms > death.at && ms < (death.until ?? Infinity)) continue
        const [x, y, z] = position(id, ms)
        const aim = bind ? target : world(p.team === attack ? sites[id === a + 1 ? 0 : id === a + 5 ? 2 : site] :
          [id === d + 1 || id === d + 2 ? 35 : id === d + 5 ? 136 : 74, 62])
        const yaw = Math.atan2(aim[1] - y, aim[0] - x) * 180 / Math.PI + Math.sin(ms / 900 + id) * 11
        samples.push(start + ms, x, y, z, Math.round((yaw + 360) % 360), 0)
      }
    }
    start = end
  }
  const counts: Record<string, number> = {
    players: players.length, teams: players.length, rounds: rounds.length, loadouts: players.length * rounds.length,
    movement: tracks.reduce((n, tr) => n + tr.samples.length / 6, 0),
  }
  for (const s of states) for (const key of Object.keys(s)) {
    if (key !== 't' && key !== 'p') counts[key] = (counts[key] ?? 0) + 1
  }
  for (const e of events) {
    const key = e.targeting === 'cursor' ? 'mapCursor' : e.targeting ? 'mapClicks' : e.kind
    counts[key] = (counts[key] ?? 0) + 1 + (e.targeting === 'cursor' ? (e.motion?.length ?? 0) / 4 : 0)
  }
  return validate({ format: 'vrfview', version: 1, map: bind ? { name: 'Bind', url: '/Game/Maps/Duality/Duality' } : { name: 'Foundry' }, players, rounds, tracks,
    events: events.sort((a, b) => a.t - b.t), states: states.sort((a, b) => a.t - b.t),
    provenance: {
      source: 'synthetic', redacted: true, vrfkitVersion: null, build: 'Demo 1.0',
      notes: ['Generated locally. Callsigns, movement and events are fictional.',
        'Two regulation halves and two overtime rounds.'],
      counts, diagnostics: { nonFinite: 0 }, manifest: { duration_ms: start },
      layers: Object.fromEntries([...KINDS, 'movement', 'teams', 'players', 'rounds', 'loadouts', 'credits', 'weapon', 'armor', 'armorType', 'hp', 'ult', 'assists', 'mapCursor', 'mapClicks']
        .map(k => [k, KINDS.includes(k as ReplayEvent['kind']) && !counts[k] ? 'empty' : 'present'])),
    } })
}
