import { gltfPoint } from '../calibration/spatial.js'
import type { Vec } from '../model.js'
import type { Frame, PlayerFrame } from '../playback.js'

/** Height above the feet. Standard replay tracks store the capsule origin about a metre up. */
export function playerPoint(p: PlayerFrame, heightM: number, originCm = 100): Vec | undefined {
  const at = p.deathPosition ?? (p.pose && [p.pose.x, p.pose.y, p.pose.z])
  return at ? gltfPoint([at[0], at[1], at[2] - originCm + heightM * 100]) : undefined
}

export function spikePoint(frame: Frame, originCm = 100) {
  const spike = frame.spike
  if (!spike) return
  if (spike.at) return gltfPoint(spike.at)
  if (spike.status !== 'carried' && spike.status !== 'planting' || spike.carrierProxy || spike.planterProxy) return
  const player = frame.players.find(p => p.id === (spike.planter ?? spike.carrier))
  return player && player.deadAt === undefined ? playerPoint(player, 0, originCm) : undefined
}
