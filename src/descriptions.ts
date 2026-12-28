import { findGear, findWeapon } from './catalog.js'
import type { AssetRecord } from './catalog.js'
import type { Art, Skill } from './assets.js'
import { assistNames, localized, number, outcomeName, playerLabel, roundResult, t } from './i18n.js'
import { side } from './model.js'
import type { Player, ReplayEvent, Round, State } from './model.js'
import { byInventory, labelFor, skillWeapons, slotKeys } from './names.js'
import { objective, preciseTime, roundIndex, utility } from './playback.js'
import type { Replay } from './playback.js'
import { resolveSpecRadius } from './spec-radius.js'
import type { SpecRadius } from './spec-radius.js'
import type { KillTags } from './tactics.js'
import { escapeHTML as esc, image } from './ui.js'

export const join = (...parts: unknown[]) => parts.filter(Boolean).join(' · ')
const offlineSkills = new Map(skillWeapons.map(([agent, slot, en, ko]) =>
  [agent + '/' + slot, [en, ko] as [string, string]]))
export const headshot = (e: ReplayEvent) => e.hitRegion ? e.hitRegion === 'head' : e.head
export const hitDetails = (e: ReplayEvent) => join(
  headshot(e) ? t('headshot') : e.hitRegion === 'legs' ? t('legshot') : e.hitRegion === 'normal' && t('normalHit'),
  e.zoomed && t('zoomedHit'), e.wallbang && t('wallbang'))
export const lifeStatus = ({ temporary }: Pick<State, 'temporary'>) =>
  temporary && t(temporary === 'down' ? 'downed' : 'returned')

export function equipmentInfo(item?: AssetRecord) {
  const shop = item?.shopData, stats = item?.weaponStats
  return join(shop?.categoryText, shop && t('currentShop', number(shop.cost)), item?.description,
    stats?.fireRate && t('fireRate', number(stats.fireRate)), stats?.magazineSize && t('magazine', stats.magazineSize),
    stats?.reloadTimeSeconds && t('reloadTime', number(stats.reloadTimeSeconds)),
    stats?.wallPenetration && t(`wall${stats.wallPenetration}`))
}

export function roundCaption(r: Round) {
  const winner = side(r.winner, r)
  const result = winner === 'unknown' ? r.winner ? t('winner', t(r.winner)) : t('winnerUnknown') : t('winner', t(winner))
  return join(t('round', r.number), result + (r.result ? ' (' + roundResult(r) + ')' : ''))
}

export function skillHint(skill: Skill) {
  return join(skill.name, slotKeys[skill.slot], skill.description)
}

function radiusHint(size: SpecRadius, ground: boolean) {
  const meters = number(size.radius / 100)
  if (size.source === 'legacy') return t('referenceRadius', meters)
  if (size.source === 'reference') return localized([
    `Patch reference radius ${meters} m`, `패치 참고 반경 ${meters}m`,
  ])
  return ground ? localized([`Measured outer radius ${meters} m`, `실측 외곽 반경 ${meters}m`]) :
    localized([`Measured radius ${meters} m`, `실측 반경 ${meters}m`])
}

export function badgeText(tags?: KillTags, compact = false) {
  if (!tags) return []
  const items = []
  if (tags.first) items.push(t(compact ? 'firstShort' : 'firstBlood'))
  if (tags.trade) items.push(compact ? t('trade') : t('tradeDetail', (tags.trade / 1000).toFixed(3)))
  if (tags.multi) items.push(tags.multi === 'ace' ? t('ace') : compact ? tags.multi + 'K' : t('multikill', tags.multi))
  return items
}

export class Descriptions {
  readonly players: Map<number, Player>
  constructor(private view: { replay: Replay, art: Art }) {
    this.players = new Map(view.replay.data.players.map(p => [p.id, p]))
  }

  name(id?: number) {
    const player = id && this.players.get(id)
    return player ? playerLabel(player.label, this.view.replay.data.provenance.redacted) : t('unknown')
  }

  operator(id?: number, proxy?: ReplayEvent['viaProxy']) {
    return proxy ? t('wingman') + (id ? ' (' + this.name(id) + ')' : '') : this.name(id)
  }

  weaponHint(weapon: string) {
    const { art } = this.view
    const skill = art.weaponSkills.get(weapon)
    if (skill) return skillHint(skill)
    return join(art.weapon(weapon), equipmentInfo(findWeapon(art.weaponCatalog, weapon)))
  }

  shieldHint(armor: string) {
    const { art } = this.view
    return join(art.armor(armor), equipmentInfo(findGear(art.gearCatalog, armor)))
  }

  equipped({ agent, equippedSlot, weapon }: Pick<Player, 'agent'> & Partial<State>) {
    const { art } = this.view
    const slot = equippedSlot && byInventory[equippedSlot]
    const skill = (agent && slot && art.abilities.get(agent)?.get(slot)) || (weapon && art.weaponSkills.get(weapon))
    const name = skill && skill.name || (weapon ? art.weapon(weapon) : slot ? join(t('ability'), slotKeys[slot]) : undefined)
    return {
      name,
      image: skill ? skill.image : weapon ? art.weapons.get(weapon) : undefined,
      type: skill ? 'skill' : 'weapon',
      hint: skill ? skillHint(skill) : weapon ? this.weaponHint(weapon) : name ?? t('noWeapon'),
    }
  }

  skill(e: ReplayEvent) {
    return this.view.art.skill(e, this.players.get(e.caster ?? e.p ?? 0)?.agent)
  }

  spike() {
    const { art } = this.view
    return image(art.spike, 'spike', t('objective'), t(art.spikeItem ? 'objective' : 'spikeEmblem'))
  }

  icon(e: ReplayEvent) {
    const { art } = this.view
    const skill = this.skill(e)
    if (skill) return image(skill.image, 'skill', skill.name, skillHint(skill))
    if (e.weapon) return image(art.weapons.get(e.weapon), 'weapon', art.weapon(e.weapon), this.weaponHint(e.weapon))
    return objective.has(e.kind) ? this.spike() : ''
  }

  tags(e: ReplayEvent) {
    const { replay } = this.view
    return replay.analysis[roundIndex(replay.data.rounds, e.t)].kills.get(e)
  }

  badges(e: ReplayEvent) {
    const tags = this.tags(e)
    const hints = badgeText(tags)
    return badgeText(tags, true).map((label, i) =>
      `<b class="moment-badge" title="${esc(hints[i])}">${esc(label)}</b>`).join('')
  }

  describe(e: ReplayEvent) {
    const who = this.name(e.p), art = this.view.art
    const skill = this.skill(e)
    const weapon = e.weapon ? art.weapon(e.weapon) : skill?.name
    if (e.kind === 'kill' || e.kind === 'damage') {
      const hit = e.kind === 'damage' && e.amount !== undefined ? t('damageAmount', number(e.amount)) : t(e.kind)
      const assists = e.assists?.map(a => this.name(a.p) + (a.kind ? ' (' + localized(assistNames[a.kind]) + ')' : ''))
      return join(hit, who + ' → ' + this.name(e.target), weapon, hitDetails(e), e.lethal && t('lethal'),
        e.taken !== undefined && e.taken !== e.amount && t('damageTaken', number(e.taken)),
        e.credit && t('killCredit', this.name(e.credit)), e.postPlant && t('postPlantKill'),
        assists?.length && t('assistedBy', assists.join(', ')))
    }
    if (e.kind === 'shot') {
      const observed = e.vector ? 1 + (e.extraVectors?.length ?? 0) : 0
      return join(t('shot'), who, weapon, e.projectileCount === 1 ? t('oneProjectile') :
        e.projectileCount !== undefined && t('projectiles', e.projectileCount),
        observed !== e.projectileCount && (observed > 0 || e.projectileCount !== undefined) && t('observedDirections', observed),
        e.burst !== undefined && t('burst', e.burst), e.ammo !== undefined && t('ammo', e.ammo))
    }
    if (e.kind === 'defusing' && e.active === false) return t('defuseStop')
    if (objective.has(e.kind)) {
      return join(t(e.kind), e.site && t('site', e.site), (e.p || e.viaProxy) && this.operator(e.p, e.viaProxy),
        e.section === 1 && t('halfDefused'), e.outcome && outcomeName(e.outcome))
    }
    if (e.kind === 'revive' && e.caster) {
      return join(t('revive'), skill?.name, e.caster === e.p ? who : this.name(e.caster) + ' → ' + who)
    }
    const mover = e.motion && !e.targeting
    const family = e.p && (mover || !skill && e.slot === undefined && utility.has(e.kind) && e.kind !== 'blind')
      ? this.players.get(e.p)?.agent : undefined
    const actor = e.kind === 'blind' && e.target ? who + ' → ' + this.name(e.target) :
      e.p ? join(who, family && art.agent(family)) : e.effectAgent && art.agent(e.effectAgent)
    const action = e.projectile ? localized(['Projectile flight', '투사체 궤적']) :
      e.emptyPatch ? t('emptyPatch') : e.targeting === 'cursor' ? t('aimPreview') : e.targeting === 'single' ? t('aimSingle') :
      e.targeting === 'multi' ? t('aimMulti', e.points?.length ?? 1) : t(e.summon ? 'summon' : e.kind)
    const key = e.slot !== undefined && byInventory[e.slot]
    const agent = e.effectAgent ?? family
    const offline = !skill && mover && agent && key && offlineSkills.get(labelFor('agents', agent) + '/' + key)
    const ability = skill ? skill.name + ' (' + slotKeys[skill.slot] + ')' :
      key && (offline ? localized(offline) + ' (' + slotKeys[key] + ')' : slotKeys[key])
    return join(skill?.name === action ? '' : action, ability, e.site && t('site', e.site), actor, e.outcome && outcomeName(e.outcome))
  }

  detail(e: ReplayEvent) {
    const { replay } = this.view
    const r = replay.data.rounds[roundIndex(replay.data.rounds, e.t)]
    const skill = this.skill(e)
    const kill = e.kind === 'kill' && replay.engagement(e)
    const caster = e.kind === 'blind' && !e.target ? undefined : e.p
    const team = side(this.players.get(caster ?? 0)?.team, r)
    const size = resolveSpecRadius(e, replay.data, this.players.get(caster ?? 0)?.agent)
    const effect = (utility.has(e.kind) || e.summon || e.projectile) && join(
      team !== 'unknown' && t(team), e.end !== undefined ? t('duration', number((e.end - e.t) / 1000)) : t('missingEnd'),
      e.projectile && e.estimate && localized(['Predicted flight path', '예상 비행 경로']),
      e.kind === 'blind' && e.seconds != null && t('initialBlind', number(e.seconds)),
      e.fadeAt !== undefined && t('fading', preciseTime(e.fadeAt - r.start)),
      size && radiusHint(size, e.kind === 'ground'),
      e.summon && size && t('rangeNote'),
      e.wallPath && t(e.wallPath === 'planned' ? 'wallPlanned' : 'wallCenter'),
      e.segments && t('segmentCount', e.segments.length), e.kind === 'trap' && e.points?.length === 2 && t('endpointLine'),
    )
    return join(preciseTime(e.t - r.start), this.describe(e), ...badgeText(kill && kill.tags || undefined),
      kill && kill.meters !== undefined && t('distance', kill.meters.toFixed(1)),
      kill && kill.damage !== undefined && t('hitDamage', Math.round(kill.damage)), effect,
      e.targeting && t(e.targeting === 'cursor' ? 'aimNote' : 'clickNote'), skill?.description)
  }
}
