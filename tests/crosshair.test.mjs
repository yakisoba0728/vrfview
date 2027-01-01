import test from 'node:test'
import assert from 'node:assert/strict'
import { crosshairRects, crosshairSVG, encodeCrosshair, parseCrosshair } from '../dist/crosshair.js'
import { parseBundle } from '../dist/importers.js'
import { lastAt } from '../dist/time.js'
import { synthetic } from './fixtures/review.mjs'

const cyan = '0;P;c;5;h;0;0l;4;0o;2;0a;1;0f;0;1b;0'
const primary = {
  color: '00FFFFFF', has_outline: false,
  inner_lines: { show_lines: true, line_length: 4, line_thickness: 2, opacity: 1, line_offset: 2, show_shooting_error: false },
  outer_lines: { show_lines: false },
}

test('U2 settings encode only whitelisted fields and reproduce the primary cross', () => {
  assert.equal(encodeCrosshair({ profile_name: 'ignored;A;c;9', primary }), cyan)
  const profile = parseCrosshair(' ' + cyan + '\n')
  assert.equal(profile.code, cyan)
  assert.deepEqual(crosshairRects(profile), [
    [-6, -1, 4, 2, 1], [2, -1, 4, 2, 1], [-1, -6, 2, 4, 1], [-1, 2, 2, 4, 1],
  ])
  const svg = crosshairSVG(profile)
  assert.match(svg, /fill="#00FFFF"/)
  assert.doesNotMatch(svg, /<path/)
  assert.equal(svg.match(/<rect /g).length, 4)
})

test('import defaults, asymmetric axes, odd pixel snap, zero sizes and square outline', () => {
  assert.deepEqual(crosshairRects(parseCrosshair('0')).filter((_, i) => !(i % 4)),
    [[-9, -1, 6, 2, .8], [-12, -1, 2, 2, .35]])
  const p = parseCrosshair('0;P;d;1;z;3;a;0.4;0t;1;0l;0;0g;1;0v;3;1t;0')
  assert.deepEqual(crosshairRects(p), [[0, -6, 1, 3, .8], [0, 3, 1, 3, .8], [-1, -1, 3, 3, .4]])
  assert.match(crosshairSVG(p), /M-2 -2h5v5h-5ZM-1 -1h3v3h-3Z/)
  assert.deepEqual(crosshairRects(parseCrosshair(encodeCrosshair({ ...primary, hide_crosshair: true }))), [])
})

test('advanced settings keep separate ADS, scope, custom RGBA and scaled sliders', () => {
  const code = encodeCrosshair({
    use_advanced_options: true, use_custom_crosshair_on_all_primary: true,
    primary: { ...primary, use_custom_color: true, color_custom: '0001DAFF', has_outline: true,
      outline_thickness: 2, outline_opacity: .5, display_center_dot: true, center_dot_size: 3,
      center_dot_opacity: .56789, fix_min_error_across_weapons: true,
      inner_lines: { ...primary.inner_lines, allow_vert_scaling: true, line_length_vertical: 1,
        show_movement_error: true, movement_error_scale: 2.1, show_shooting_error: true, firing_error_scale: .5554 } },
    ads: primary, sniper: { use_custom_center_dot_color: true, center_dot_color_custom: '000000FF',
      display_center_dot: true, center_dot_size: .31, center_dot_opacity: 1 },
  })
  assert.equal(code, '0;p;0;c;1;s;1;P;c;8;u;0001DAFF;b;1;t;2;d;1;z;3;a;0.568;m;1;' +
    '0l;4;0v;1;0g;1;0o;2;0a;1;0m;1;0s;2.1;0e;0.555;1b;0;' +
    'A;c;5;h;0;0l;4;0o;2;0a;1;0f;0;1b;0;S;c;8;t;000000FF;b;1;s;0.31;o;1')
  assert.equal(parseCrosshair(code).code, code)
  assert.equal(encodeCrosshair(parseCrosshair(code)), code)
  assert.match(crosshairSVG(parseCrosshair(code)), /fill="#0001DAFF"/)
})

test('malformed, excessive and non-numeric values never reach SVG or clipboard', () => {
  for (const bad of [null, {}, 0, '', '1;P;c;1', '0;A;c;5', '0;P;h', '0;P;c;8', '0;P;c;1;c;2',
    '0;P;c;8;u;<script>', '0;P;c;1;0t;NaN', '0;P;d;-1', '0;P;0a;1.1', '0;P;0l;3.5',
    '0;P;0o;21', '0;P;0f;2', '0;P;1t;11', '0;P;foo;1', '0;P;c;5;A;P', '0;P;' + 'x'.repeat(1024)])
    assert.equal(parseCrosshair(bad), undefined, String(bad))
  assert.equal(encodeCrosshair({ profile_name: 'ignored' }), undefined)
  assert.equal(encodeCrosshair({ inner_lines: { opacity: '<script>' } }), undefined)
})

test('portable and timed review imports sanitize data, reject forged previews and respect seeks', async () => {
  const bundle = synthetic()
  bundle.players[0].crosshair = { settings: { primary, profile_name: 'discard' } }
  bundle.players[1].share_code = cyan
  bundle.players[2].crosshairUpdates = [{ t: 0, code: 'discard' }]
  bundle.players[3].player_slot = 0
  bundle.review.crosshairs = { updates: [
    { time_ms: 300, p: 1, share_code: '0;P;c;6' }, { t: 200, p: 1, share_code: '0;P;c;7' },
    { time_ms: 350, player_slot: 0, settings: { primary } }, { p: 2, share_code: 'discard' },
    { time_ms: 50, player_slot: 3, share_code: cyan },
  ] }
  const result = await parseBundle(new Blob([JSON.stringify(bundle)]))
  const [a, b, c, d] = result.players.map(p => p.crosshairUpdates)
  assert.equal(lastAt(a, 300).code, '0;P;c;6')
  assert.equal(lastAt(a, 299).code, '0;P;c;7')
  assert.equal(lastAt(a, 0).code, cyan)
  assert.equal(b[0].code, cyan)
  assert.equal(c, undefined)
  assert.equal(lastAt(d, 349), undefined)
  assert.equal(lastAt(d, 350).code, cyan)
  assert.doesNotMatch(JSON.stringify(result), /discard|profile_name/)
})
