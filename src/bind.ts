/** Fictional drill waypoints on Bind, authored independently of any recording.
 * The public minimap scale only converts the drill's coordinates to Unreal cm.
 * The renderer still obtains its image and calibration at runtime. */
import type { Point, Vec } from './model.js'

export function bindWorld([u, v]: Point): Vec {
  return [Math.round((v / 1024 - 0.967566) / -0.000059), Math.round((u / 1024 - 0.576941) / 0.000059), 0]
}

const plant: Point[] = [[721, 369], [315, 266]]
export const bindSite = (site: number) => bindWorld(plant[site])

const fountain: Point[] = [[573, 870], [494, 768], [472, 681], [318, 677], [243, 646]]
const short: Point[] = [[559, 865], [498, 790], [473, 695], [464, 614], [391, 607], [403, 543]]
const lobby: Point[] = [[624, 865], [744, 760], [743, 641]]
const tower: Point[] = [[556, 185], [610, 212], [700, 212], [693, 245], [680, 278]]
const hall: Point[] = [[496, 182], [451, 210], [347, 210]]
const long: Point[] = [...fountain, [198, 588], [198, 459], [247, 424], [299, 394], [268, 365]]
const showers: Point[] = [...lobby, [775, 620], [844, 609], [846, 473], [829, 424], [776, 400]]
const elbow: Point[] = [...hall, [221, 208], [219, 267], [170, 276], [167, 332]]

// Lanes are indexed by tactical position. The roster rotates through them each round.
const attacks: Point[][][] = [
  [
    [...short, [408, 455], [337, 448]],
    [...showers, [778, 359], [744, 372], plant[0]],
    [...lobby, [704, 572], [699, 539], [642, 536], [625, 463]],
    [...fountain, [188, 518]],
    [...lobby, [793, 636], [846, 616], [846, 491]],
  ],
  [
    [...short, [410, 457], [336, 446], [332, 390]],
    [...long, [277, 334], [327, 326], [332, 267], plant[1]],
    [...long.slice(0, -2), [256, 434]],
    [...showers.slice(0, -2)],
    [...lobby, [699, 568], [699, 530], [627, 535], [624, 446]],
  ],
]
const defenses: Point[][][] = [
  [
    [...tower, [688, 317], [725, 316]],
    [...tower, [609, 330], [612, 377]],
    [...tower, [788, 274]],
    [...hall, [321, 250], [344, 312]],
    [...elbow, [189, 313]],
  ],
  [
    [...elbow, [231, 335]],
    [...hall.slice(0, -1), [363, 210]],
    [...hall, [272, 207]],
    [...tower, [735, 278]],
    [...tower, [681, 345], [626, 365]],
  ],
]

/** Walk each polyline at constant speed, stopping at the site during interactions. */
function walk(route: Point[], progress: number): Point {
  const lengths = route.slice(1).map(([x, y], i) => Math.hypot(x - route[i][0], y - route[i][1]))
  let left = lengths.reduce((a, b) => a + b, 0) * Math.max(0, Math.min(1, progress))
  for (const [i, length] of lengths.entries()) {
    if (left <= length && length) {
      const [x, y] = route[i], [u, v] = route[i + 1]
      return [x + (u - x) * left / length, y + (v - y) * left / length]
    }
    left -= length
  }
  return route.at(-1)!
}

export function bindPosition(id: number, attack: boolean, site: number, ms: number, retake: boolean) {
  const seat = (id - 1) % 5
  const lane = (attack ? attacks : defenses)[site][seat]
  const start: Point = attack ? [563 + seat * 20, 923 + (seat % 2) * 13] : [498 + seat * 17, 97 + (seat % 2) * 26]
  const route = [start, ...lane]
  const end = lane.at(-1)!
  if (attack && seat === 1) {
    if (ms < 45800) return bindWorld(walk(route, ms / 45800))
    if (ms <= 50200) return bindWorld(end)
    const retreat: Point[] = site ? [end, [331, 265], [330, 320], [294, 350], [233, 363]] :
      [end, [740, 384], [782, 395], [826, 426], [851, 483]]
    return bindWorld(walk(retreat, (ms - 50200) / 8100))
  }
  if (retake && ms >= 57000) {
    const defuse: Point[] = site ? [end, [326, 211], [326, 272]] :
      [end, [776, 309], [741, 333], [730, 367]]
    return bindWorld(walk(defuse, (ms - 57000) / 23700))
  }
  const progress = ms < 49000 ? ms / 49000 : 1 - Math.max(0, ms - 56500) / 180000
  return bindWorld(walk(route, progress))
}
