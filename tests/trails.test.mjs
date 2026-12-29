import assert from 'node:assert/strict'
import test from 'node:test'
import { Trail } from '../dist/trails.js'
import { continuous } from '../dist/motion.js'
import { apply } from '../dist/geometry.js'

const identity = [1, 0, 0, 1, 0, 0]
const line = (n, point = i => [i, 0]) =>
  Float64Array.from(Array.from({ length: n }, (_, i) => [i * 80, ...point(i), 0, 0, 0]).flat())

function trace(trail, start, end, { matrix = identity, ratio = 1, full = true } = {}) {
  const path = []
  trail.draw({
    moveTo(x, y) { path.push(['M', x, y]) },
    lineTo(x, y) { path.push(['L', x, y]) },
  }, matrix, start, end, ratio, full)
  return path
}

test('completed full-round sections compact while the live tail and short trails stay exact', () => {
  const data = line(20000), trail = new Trail(data)
  const shown = trace(trail, 0, 19999 * 80)
  assert.ok(shown.length < 400)
  assert.deepEqual(shown.at(-1), ['L', 19999, 0])
  assert.deepEqual(trace(trail, 0, 68 * 80 + 25), [
    ['M', 0, 0], ['L', 64, 0], ['L', 65, 0], ['L', 66, 0], ['L', 67, 0], ['L', 68, 0],
  ])
  assert.equal(trace(trail, 0, 68 * 80, { full: false }).length, 69)
  assert.deepEqual(trace(trail, 65 * 80 + .1, 68 * 80), [['M', 66, 0], ['L', 67, 0], ['L', 68, 0]])
  assert.deepEqual(trace(trail, 9, 10), [])
})

test('movement gaps and teleports always start separate sections, including at cache boundaries', () => {
  const data = line(450, i => [i, (i >= 64 ? 1700 : 0) + (i >= 129 ? 1600 : 0)])
  for (let i = 192; i < 450; i++) data[i * 6] += 1600
  data[321 * 6 + 3] = 2000 // vertical cut even when both screen positions are adjacent
  const trail = new Trail(data)
  for (const end of [40000, 19999, 5130, 38700, 38800, 40000]) {
    const expected = []
    for (let i = 0; i < data.length && data[i] <= end; i += 6) {
      if (!i || !continuous(data, i - 6, i)) expected.push(data[i + 1])
    }
    const actual = trace(trail, 0, end).filter(([op]) => op === 'M').map(([, x]) => x)
    assert.deepEqual(actual, expected)
  }
})

test('subpixel simplification never cuts a turn or reuses a coarser zoom after scale, ratio or origin changes', () => {
  const data = line(129, i => [i, i === 36 ? .14 : 0])
  const trail = new Trail(data)
  const base = trace(trail, 0, 11000)
  assert.deepEqual(base, [['M', 0, 0], ['L', 64, 0], ['L', 128, 0]])
  assert.ok(trace(trail, 0, 11000, { ratio: 2 }).some(([, x]) => x === 36))
  const matrix = [0, -4, -4, 0, 270, 340]
  const rotated = trace(trail, 0, 11000, { matrix })
  assert.ok(rotated.some(([, , y]) => y === 340 - 4 * 36))
  assert.deepEqual(rotated.at(-1).slice(1), apply(matrix, 128, 0))
  assert.deepEqual(trace(trail, 0, 11000), base)
  const backtrack = new Trail(line(65, i => [i === 19 ? 17 : i, 0]))
  assert.ok(trace(backtrack, 0, 5200).some(([, x], i, list) => i && x < list[i - 1][1]))
  const loop = new Trail(line(65, i => [i === 64 ? 0 : i, 0]))
  assert.ok(trace(loop, 0, 5200).some(([, x]) => x === 63))
})

test('cached and fresh paths coincide after arbitrary seeks and do not consult future samples', () => {
  const data = line(1600, i => [i, Math.sin(i / 9) * 33 + Math.cos(i / 3)])
  const trail = new Trail(data)
  for (const [from, to] of [[0, 1450], [0, 74], [0, 1080], [350, 1499], [450, 1200], [450, 1201], [0, 1]]) {
    const fresh = new Trail(data.slice(0, (to + 1) * 6))
    const options = { matrix: [.02, 0, 0, .02, 70, 92], ratio: 3 }
    const path = trace(trail, from * 80, to * 80, options)
    assert.deepEqual(path, trace(fresh, from * 80, to * 80, options))
    for (let i = 1; i < path.length; i++) {
      const [, x, y] = path[i - 1], [, u, v] = path[i]
      for (let k = Math.round((x - 70) / .02) + 1; k < Math.round((u - 70) / .02); k++) {
        const [px, py] = apply(options.matrix, k, data[k * 6 + 2])
        const delta = Math.abs((u - x) * (py - y) - (v - y) * (px - x)) / Math.hypot(u - x, v - y)
        assert.ok(delta * options.ratio <= .250001)
      }
    }
  }
})
