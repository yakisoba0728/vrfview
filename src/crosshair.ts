// Version-zero import defaults. Replay wire defaults differ from the importer's.
const palette = ['FFFFFF', '00FF00', '7FFF00', 'DFFF00', 'FFFF00', '00FFFF', 'FF00FF', 'FF0000']
type Fields = Record<string, string>
export type Crosshair = { code: string, primary: Fields, outline?: string }
const hex = /^[0-9a-f]{8}$/i
const flags = ['b', 'h', 'd', 'f', 's', 'm']
const lines = ['0', '1']
const bounds: Record<string, number> = { c: 8, t: 6, o: 1, z: 6, a: 1 }
for (const n of lines) {
  for (const k of 'bgmf') flags.push(n + k)
  for (const k of 'lv') bounds[n + k] = n === '0' ? 20 : 10
  for (const k of 'se') bounds[n + k] = 3
  bounds[n + 'o'] = n === '0' ? 20 : 40
  bounds[n + 'a'] = 1
  bounds[n + 't'] = 10
}
for (const key of flags) bounds[key] = 1

/** Preserve the entire validated profile for clipboard round trips, including ADS and scope. */
export function parseCrosshair(value: unknown): Crosshair | undefined {
  if (typeof value !== 'string' || value.length > 1024) return
  const code = value.trim(), parts = code.split(';')
  if (parts[0] !== '0') return
  const sections = ['', 'P', 'A', 'S']
  const fields: Fields[] = [{}, {}, {}, {}]
  let section = 0, primary = false
  for (let i = 1; i < parts.length;) {
    const key = parts[i++], index = sections.indexOf(key)
    if (index > section) {
      section = index
      if (index === 1) primary = true
      continue
    }
    const v = parts[i++], group = fields[section]
    if (!v || !/^[01]?[a-z]$/.test(key) || Object.hasOwn(group, key)) return
    if (section === 3 ? key === 't' : section && key === 'u') {
      if (!hex.test(v)) return
    } else {
      const limits: Record<string, number> = section === 0 ? { p: 1, c: 1, s: 1 } :
        section === 3 ? { c: 8, b: 1, d: 1, s: 4, o: 1 } : bounds
      if (!Object.hasOwn(limits, key) || !/^(?:\d{1,2}(?:\.\d{1,6})?|\.\d{1,6})$/.test(v) || +v > limits[key]) return
      const slider = section === 3 ? ['s', 'o'].includes(key) : section &&
        (key === 'o' || key === 'a' || /^[01][ase]$/.test(key))
      if (!slider && !Number.isInteger(+v)) return
      if ((section === 1 || section === 2) && (key === 'z' || key === 't') && +v < 1) return
    }
    group[key] = v
  }
  if (!primary && code !== '0') return
  for (const i of [1, 2, 3]) if (+fields[i].c === 8 && !fields[i][i === 3 ? 't' : 'u']) return
  return { code, primary: fields[1] }
}

type Row = Record<string, unknown>
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
function rgba(v: unknown) {
  if (typeof v !== 'string' || v.length > 9) return
  const s = v.replace(/^#/, '').toUpperCase()
  return hex.test(s) ? s : /^[A-F0-9]{6}$/.test(s) ? s + 'FF' : undefined
}

/** Only fixed settings keys may reach the code. Never forward profile names or opaque metadata. */
export function encodeCrosshair(input: unknown): string | undefined {
  if (!row(input)) return
  if (row(input.primary) && typeof input.code === 'string') return parseCrosshair(input.code)?.code
  const settings = row(input.settings) ? input.settings : input
  const primary = row(settings.primary) ? settings.primary : settings
  if (!['color', 'color_custom', 'has_outline', 'display_center_dot', 'inner_lines', 'outer_lines',
    'hide_crosshair'].some(key => Object.hasOwn(primary, key))) return
  const tokens = ['0']
  let valid = true
  const pair = (key: string, value: unknown, fallback?: number) => {
    if (value === undefined) return
    const n = typeof value === 'boolean' ? +value : value
    if (typeof n !== 'number' || !Number.isFinite(n)) { valid = false; return }
    const rounded = Math.round(n * 1000) / 1000
    if (rounded !== fallback) tokens.push(key, String(rounded))
  }
  // Decoded settings use floats even for integral game controls.
  const pixels = (key: string, value: unknown, fallback: number) => {
    const low = key === 'z' || key === 't' ? 1 : 0
    pair(key, typeof value === 'number' && Number.isFinite(value) ?
      Math.min(bounds[key], Math.max(low, Math.round(value))) : value, fallback)
  }
  function color(p: Row, scope = false) {
    const custom = scope ? p.use_custom_center_dot_color : p.use_custom_color
    const preset = scope ? p.center_dot_color : p.color
    const v = custom ? (scope ? p.center_dot_color_custom : p.color_custom) : preset
    if (typeof v === 'number') { pair('c', v); return }
    const rgb = rgba(v ?? 'FFFFFFFF')
    if (!rgb) { valid = false; return }
    const index = palette.indexOf(rgb.slice(0, 6))
    if (!custom && index >= 0 && rgb.endsWith('FF')) {
      pair('c', index)
      const saved = rgba(scope ? p.center_dot_color_custom : p.color_custom)
      if (saved && saved !== 'FFFFFFFF') tokens.push(scope ? 't' : 'u', saved)
    } else tokens.push('c', '8', scope ? 't' : 'u', rgb, 'b', '1')
  }
  function profile(p: Row, name: 'P' | 'A') {
    tokens.push(name)
    color(p)
    pair('h', p.has_outline, 1)
    if (p.has_outline !== false) {
      pixels('t', p.outline_thickness, 1)
      pair('o', p.outline_opacity, .5)
    }
    if (p.display_center_dot && !p.hide_crosshair) {
      pair('d', 1)
      pixels('z', p.center_dot_size, 2)
      pair('a', p.center_dot_opacity, 1)
    }
    if (name === 'P') {
      pair('f', p.fade_crosshair_with_firing_error, 1)
      pair('s', p.show_spectated_player_crosshair, 1)
    }
    pair('m', p.fix_min_error_across_weapons, 0)
    for (const n of lines) {
      const outer = n === '1', l = outer ? p.outer_lines : p.inner_lines
      if (p.hide_crosshair || !row(l) || l.show_lines === false) { pair(n + 'b', 0); continue }
      pixels(n + 't', l.line_thickness ?? l.thickness, 2)
      pixels(n + 'l', l.line_length ?? l.length, outer ? 2 : 6)
      if (l.allow_vert_scaling) {
        pixels(n + 'v', l.line_length_vertical, outer ? 2 : 6)
        pair(n + 'g', 1)
      }
      pixels(n + 'o', l.line_offset ?? l.offset, outer ? 10 : 3)
      pair(n + 'a', l.opacity, outer ? .35 : .8)
      pair(n + 'm', l.show_movement_error, +outer)
      pair(n + 'f', l.show_shooting_error, 1)
      if (l.show_movement_error) pair(n + 's', l.movement_error_scale, 1)
      if (l.show_shooting_error) pair(n + 'e', l.firing_error_scale, 1)
    }
  }
  const ads = settings.use_advanced_options && !settings.use_primary_crosshair_for_ads && row(settings.ads)
  if (ads) pair('p', 0)
  pair('c', settings.use_custom_crosshair_on_all_primary, 0)
  pair('s', settings.use_advanced_options, 0)
  profile(primary, 'P')
  if (ads) profile(settings.ads as Row, 'A')
  const s = settings.sniper
  if (settings.use_advanced_options && row(s)) {
    tokens.push('S')
    if (!s.display_center_dot) pair('d', 0)
    else {
      color(s, true)
      pair('s', s.center_dot_size, 1)
      pair('o', s.center_dot_opacity, .75)
    }
  }
  return valid ? parseCrosshair(tokens.join(';'))?.code : undefined
}

export function playerCrosshair(player: Row) {
  const data = player.crosshair
  const settings = row(data) && row(data.settings) ? data.settings : data
  const primary = row(settings) && row(settings.primary) ? settings.primary : settings
  const result = parseCrosshair(player.share_code) ?? parseCrosshair(row(data) ? data.share_code : data)
    ?? parseCrosshair(encodeCrosshair(settings))
  if (result && row(primary)) result.outline = rgba(primary.outline_color)
  return result
}

type Rect = [x: number, y: number, w: number, h: number, opacity: number]
export function crosshairRects({ primary: p }: Crosshair) {
  const rects: Rect[] = []
  for (const n of lines) {
    const outer = n === '1', get = (k: string, d: number) => Number(p[n + k] ?? d)
    const size = get('t', 2), start = Math.ceil(-size / 2) || 0
    if (!get('b', 1) || !size) continue
    const x = get('l', outer ? 2 : 6), y = get('g', 0) ? get('v', outer ? 2 : 6) : x
    const gap = get('o', outer ? 10 : 3), alpha = get('a', outer ? .35 : .8)
    if (x) rects.push([-gap - x, start, x, size, alpha], [gap, start, x, size, alpha])
    if (y) rects.push([start, -gap - y, size, y, alpha], [start, gap, size, y, alpha])
  }
  if (+p.d) {
    const size = Number(p.z ?? 2), start = Math.ceil(-size / 2) || 0
    rects.push([start, start, size, size, Number(p.a ?? 1)])
  }
  return rects
}

/** Rects use integer pixel edges. A single outline group prevents double-dark corners. */
export function crosshairSVG(profile: Crosshair, thumbnail = false) {
  const { primary: p, outline } = profile, rects = crosshairRects(profile)
  const color = +p.c === 8 ? p.u : palette[Number(p.c ?? 0)]
  const pad = Number(p.h ?? 1) ? Number(p.t ?? 1) : 0
  const extent = Math.max(thumbnail ? 14 : 32, ...rects.map(([x, y, w, h]) => Math.max(x + w, y + h) + pad + 1))
  const box = (x: number, y: number, w: number, h: number) => 'M' + x + ' ' + y + 'h' + w + 'v' + h + 'h-' + w + 'Z'
  const edges = pad ? rects.map(([x, y, w, h]) =>
    '<path fill-rule="evenodd" d="' + box(x - pad, y - pad, w + pad * 2, h + pad * 2) + box(x, y, w, h) + '"/>').join('') : ''
  const marks = rects.map(([x, y, w, h, a]) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" opacity="${a}"/>`).join('')
  return `<svg aria-hidden="true" shape-rendering="crispEdges" viewBox="-${extent} -${extent} ${extent * 2} ${extent * 2}" width="${extent * 2}" height="${extent * 2}"><g fill="#${outline ?? '000000'}" opacity="${Number(p.o ?? .5)}">${edges}</g><g fill="#${color}">${marks}</g></svg>`
}
