import { record, STRIDE, timestamp, validate } from '../model.js'
import type { Bundle } from '../model.js'
import policy from './policy.js'
import { exactBuffer, isMessage, validId, validLength } from './protocol.js'
import type { Failure, Host } from './types.js'

function requireShape(ok: unknown): asserts ok {
  if (!ok) throw 'invalid'
}

function privateOutput(ok: unknown): asserts ok {
  if (!ok) throw 13
}

function budget(n: number, limit: number) {
  if (n > limit) throw 10
}

function allowed(v: unknown, key: keyof typeof policy.keys) {
  requireShape(record(v))
  for (const field of Object.keys(v)) privateOutput(policy.keys[key].includes(field))
}

/** Bound collection work before the portable validator visits the individual rows. */
function preflight(value: unknown) {
  const { limits } = policy
  requireShape(record(value) && Array.isArray(value.players) && Array.isArray(value.rounds) &&
    Array.isArray(value.tracks) && Array.isArray(value.states) && Array.isArray(value.events))
  budget(value.players.length, limits.players)
  budget(value.rounds.length, limits.rounds)
  budget(value.tracks.length, value.players.length)
  budget(value.states.length, limits.states)
  budget(value.events.length, limits.events)
  let samples = 0, gaps = 0, loadouts = 0
  for (const track of value.tracks) {
    requireShape(record(track) && Array.isArray(track.samples) && track.samples.length > 0 &&
      track.samples.length % STRIDE === 0)
    const size = track.samples.length / STRIDE
    budget(samples += size, limits.samples)
    if (track.cuts !== undefined) {
      requireShape(Array.isArray(track.cuts))
      budget(track.cuts.length, size - 1)
    }
    if (track.gaps !== undefined) {
      requireShape(Array.isArray(track.gaps))
      budget(gaps += track.gaps.length, limits.gaps)
    }
  }
  for (const round of value.rounds) {
    requireShape(record(round))
    if (round.loadouts !== undefined) {
      requireShape(Array.isArray(round.loadouts))
      budget(loadouts += round.loadouts.length, limits.loadouts)
    }
  }
  return { samples, gaps, loadouts }
}

/** The normal portable format intentionally permits more metadata than direct, redacted conversion. */
export function validateDirect(value: unknown): Bundle {
  const { samples, gaps, loadouts } = preflight(value)
  const data = validate(value)
  const { players, tracks, events, states, rounds, map, provenance: p } = data
  allowed(data, 'bundle')
  allowed(map, 'map')
  privateOutput(policy.maps.some(m => m.name === map.name && m.url === map.url))
  allowed(p, 'provenance')
  privateOutput(p.source === 'vrfkit' && p.projection === 'native' && p.redacted && p.sampleHz === 12 &&
    p.vrfkitVersion === policy.vrfkitVersion && (p.build === null || policy.builds.includes(p.build)) &&
    p.notes.length === policy.notes.length && p.notes.every((n, i) => n === policy.notes[i]))
  for (const key of ['counts', 'layers', 'tables', 'diagnostics', 'manifest'] as const) {
    const record = p[key]
    allowed(record, key)
    if (key !== 'layers') requireShape(Object.values(record!).every(timestamp))
    if (key !== 'diagnostics') for (const name of policy.keys[key]) {
      if (key !== 'manifest' || name !== 'duration_ms') requireShape(Object.hasOwn(record!, name))
    }
  }
  let teams = 0
  for (const [i, player] of players.entries()) {
    allowed(player, 'player')
    privateOutput(player.id === i + 1 && player.label === 'Player ' + player.id &&
      (player.agent === null || policy.agents.includes(player.agent)))
    if (player.team !== null) teams++
  }
  for (const track of tracks) {
    allowed(track, 'track')
    const { cuts = [], gaps = [] } = track
    let at = 0
    for (const gap of gaps) {
      while (at < cuts.length && cuts[at] < gap) at++
      requireShape(cuts[at] !== gap)
    }
  }
  const gun = (v?: string | null) => v == null || policy.weapons.includes(v)
  for (const r of rounds) {
    allowed(r, 'round')
    privateOutput(r.result === undefined || policy.results.includes(r.result))
    for (const item of r.loadouts ?? []) {
      allowed(item, 'loadout')
      privateOutput(gun(item.primary) && gun(item.sidearm))
    }
  }
  const counts: Record<string, number> = {
    players: players.length, teams, rounds: rounds.length, movement: samples, loadouts, identifiedDeaths: 0,
  }
  for (const kind of policy.eventKinds) counts[kind] = 0
  for (const e of events) {
    allowed(e, 'event')
    privateOutput(policy.eventKinds.includes(e.kind) && gun(e.weapon) &&
      (e.effectAgent === undefined || policy.agents.includes(e.effectAgent)) &&
      (e.site === undefined || policy.sites.includes(e.site)))
    for (const value of [e.projectileCount, e.ammo, e.burst, e.slot]) {
      requireShape(value === undefined || timestamp(value) && value <= 255)
    }
    requireShape(e.seconds !== null)
    counts[e.kind]++
    if (e.kind === 'kill' && e.target !== undefined) counts.identifiedDeaths++
  }
  // Native state rows hold one field, except equipped ability and weapon which travel as a pair.
  // Nullable clears preserve the last-known/unknown distinction and do not add to the observed counts.
  for (const key of policy.keys.state) if (key !== 't' && key !== 'p') counts[key] = 0
  for (const s of states) {
    allowed(s, 'state')
    privateOutput(gun(s.weapon))
    const fields = Object.keys(s)
    requireShape(s.regenPool !== null && (s.equippedSlot !== undefined ?
      fields.length === 4 && Object.hasOwn(s, 'weapon') : fields.length === 3))
    for (const value of [s.credits, s.ult, s.assists]) {
      requireShape(value === undefined || Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)
    }
    for (const key of fields) {
      if (key !== 't' && key !== 'p' && s[key as keyof typeof s] !== null) counts[key]++
    }
  }
  for (const [key, n] of Object.entries(counts)) requireShape(p.counts[key] === n)
  requireShape((p.diagnostics.resetGaps ?? 0) === gaps)
  return data
}

export function parseDirect(buffer: ArrayBuffer) {
  if (!validLength(buffer.byteLength) || !exactBuffer(buffer, buffer.byteLength)) throw 'invalid'
  const bytes = new Uint8Array(buffer)
  // ABI 1 writes a single compact object. BOM, wrappers and trailing newlines are outside this framing.
  if (bytes[0] !== 123 || bytes.at(-1) !== 125) throw 'invalid'
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
  return validateDirect(value)
}

export function validationWorker(host: Host) {
  let id = 0, done = false, port: MessagePort | undefined, input: ArrayBuffer | undefined
  const close = () => {
    if (!port) return
    port.onmessage = port.onmessageerror = null
    port.close()
    port = undefined
  }
  const fail = (code: Failure = 'worker') => {
    if (done) return
    done = true
    close()
    input = undefined
    try { host.postMessage({ id, type: 'fail', code }) } catch { /* Page watchdog. */ }
  }
  host.onmessageerror = () => fail()
  host.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (done) return
    if (!id && data && typeof data === 'object' && 'id' in data && validId(data.id)) {
      id = data.id
      if (!isMessage(data, id, 'accept', 'port', 'length') || !(data.port instanceof MessagePort) ||
        !validLength(data.length)) return fail()
      const { length } = data
      port = data.port
      port.onmessageerror = () => fail()
      port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!port || done) return
        close()
        if (!isMessage(data, id, 'json', 'bytes') || !exactBuffer(data.bytes, length)) return fail()
        input = data.bytes
        try { host.postMessage({ id, type: 'received' }) } catch { fail() }
      }
      try { port.start() } catch { fail() }
      return
    }
    if (!input || !isMessage(data, id, 'parse')) return fail()
    let bundle: Bundle
    try { bundle = parseDirect(input) }
    catch (reason) { return fail(reason === 10 || reason === 13 ? reason : 'invalid') }
    finally { input = undefined }
    try {
      host.postMessage({ id, type: 'ready', bundle })
      done = true
    } catch { fail() }
  }
}
