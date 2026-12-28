import { loadAbilitySpecs } from '../calibration/ability-specs.js'
import type { AbilitySpecs } from '../calibration/ability-specs.js'
import { loadMapCalibration } from '../calibration/map-calibration.js'
import type { MapCalibrationPack } from '../calibration/map-calibration.js'
import type { CalibrationSource } from '../calibration/read.js'

export type Sidecars = { calibration?: MapCalibrationPack, specs?: AbilitySpecs }
export type Sources = { calibration?: CalibrationSource, specs?: CalibrationSource }

/** Reject each document independently. A bad replacement must not invalidate
 * either the active GLB or the last usable measurements. */
export async function readSidecars(sources: Sources, current: Sidecars = {}) {
  const [map, abilities] = await Promise.allSettled([
    loadMapCalibration(sources.calibration), loadAbilitySpecs(sources.specs),
  ])
  const calibration = map.status === 'fulfilled' ? map.value : undefined
  const specs = abilities.status === 'fulfilled' ? abilities.value : undefined
  return {
    sidecars: { calibration: calibration ?? current.calibration, specs: specs ?? current.specs },
    invalid: map.status === 'rejected' || abilities.status === 'rejected',
  }
}
