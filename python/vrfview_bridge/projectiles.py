"""Known ability carriers and timed 3D tracks. Never infer a cast or hit from a flight."""

from __future__ import annotations

import struct
from collections import defaultdict
from itertools import pairwise
from math import dist, fsum

from .observations import class_name, item, xyz
from .source import INDICATOR_LOCATION, PROJECTILE_PATH, finite, timestamp

# Exact package and generated export, including historical variants. Inventory
# slots deliberately differ from folder names (e.g. Sova Q lives in Ability_4).
# Exclude gunfire, cosmetic copies, trajectory tests, spawners for submunitions
# and observer-only actors. A zone or pawn is a separate, independently timed root.
_PACKAGES = {
    "AggroBot/S0/Ability_4/Projectile_Aggrobot_C_ExplodeyPatch": 3,
    "AggroBot/S0/Ability_E/Projectile_Aggrobot_Zamboni_Rocket": 5,
    "AggroBot/S0/Ability_E/Projectile_E_Aggrobot_DiscTurret_PowerWave": 5,
    "AggroBot/S0/Ability_E/Projectile_E_Aggrobot_OrbSpawner": 5,
    "BountyHunter/S0/Ability_E/Projectile_E_BountyHunter_Divebomb": 5,
    "BountyHunter/S0/Ability_Q/Projectile_Q_BountyHunter_TetherGrenade_SphereExpansion": 4,
    "Breach/S0/Ability_4/Projectile_Breach_4_FusionBlast": 3,
    "Breach/S0/Ability_Q/Projectile_Breach_Q_ThroughWalls_Flash": 4,
    "Cable/S0/Ability_4/Projectile_Cable_4_NetToss": 5,
    "Cable/S0/Ability_4/Projectile_NetToss": 5,
    "Cable/S0/Ability_4/Projectile_NetToss_Underhand": 5,
    "Cable/S0/Ability_E/Projectile_CableJam_InAir": 3,
    "Cashew/S0/Ability_Q/Projectile_Cashew_Q_ShellShockGrenade": 4,
    "Cashew/S0/Ability_Q/Projectile_Cashew_Q_ShellShockGrenade_Bounce": 4,
    "Clay/S0/Ability_4/Projectile_Clay_4_ProjectilePrimary": 5,
    "Clay/S0/Ability_4/Projectile_Clay_4_ProjectileSecondary": 5,
    "Clay/S0/Ability_4/Projectile_Clay_4_Projectile_Primary": 5,
    "Clay/S0/Ability_4/Projectile_Clay_4_Projectile_Secondary": 5,
    "Clay/S0/Ability_Q/Projectile_Clay_Q_Satchel_Arming": 4,
    "Clay/S0/Ability_X/Projectile_Clay_X_Rocket": 9,
    "Deadeye/S0/Ability_4/Projectile_Deadeye_4_Trap_Dart": 3,
    "Grenadier/S0/Ability_4/Projectile_C_Grenadier_Flash": 4,
    "Grenadier/S0/Ability_4/Projectile_C_Grenadier_Flash_Underhand": 4,
    "Grenadier/S0/Ability_E/Projectile_Grenadier_E_SuppressionBlade": 5,
    "Grenadier/S0/Ability_Q/Projectile_Grenadier_Q_SemtexBasic": 3,
    "Guide/S0/Ability_E/Projectile_Guide_E_HawkFlash": 5,
    "Gumshoe/S0/Ability_4/Projectile_Gumshoe_4_CageTrap": 4,
    "Gumshoe/S0/Ability_E/Projectile_Gumshoe_E_CameraTrackingDart": 5,
    "Gumshoe/S0/Ability_Q/Projectile_Gumshoe_Q_CageTrap": 4,
    "Gumshoe/S0/Ability_Q/Projectile_Gumshoe_Q_CameraTrackingDart": 5,
    "Hunter/S0/Ability_4/AnimationUpdatePrototype/Projectile_Hunter_4_ExplosiveBolt_PrototypeBalance": 4,
    "Hunter/S0/Ability_4/Projectile_Hunter_4_ExplosiveBolt": 4,
    "Hunter/S0/Ability_Q/Projectile_Hunter_Q_RevealBolt": 5,
    "Iris/S0/Ability_4/Projectile_Thumper_Base": 3,
    "Iris/S0/Ability_4/Projectile_Thumper_Concuss": 3,
    "Iris/S0/Ability_4/Projectile_Thumper_Heal": 3,
    "Killjoy/S0/Ability_4/Projectile_Killjoy_4_RemoteBees_MultiDetonate": 3,
    "Mage/S0/Ability_4/Projectile_Mage_4_SplashGrenade": 3,
    "Mage/S0/Ability_E/Projectile_Mage_E_WorldSmoke": 5,
    "Mage/S0/Ability_Q/Projectile_Mage_Q_Wall": 4,
    "Nox/S0/Ability_4/Projectile_Nox_BarbedWire": 3,
    "Pandemic/S0/Ability_4/Projectile_Pandemic_4_SmokeGrenade": 4,
    "Pandemic/S0/Ability_E/Projectile_Pandemic_E_SmokeScreen_NoCollision": 5,
    "Pandemic/S0/Ability_Q/Projectile_Pandemic_Q_AcidGrenade": 3,
    "Paprika/S0/Ability_E/Projectile_Paprika_E_RedirectPull": 5,
    "Paprika/S0/Ability_E/Projectile_Paprika_E_RedirectPull_Underhand": 5,
    "Paprika/S0/Ability_Q/Projectile_Paprika_Q_RedirectFlash": 4,
    "Paprika/S0/Ability_Q/Projectile_Paprika_Q_RedirectFlash_Underhand": 4,
    "Paprika/S0/Ability_X/Projectile_Paprika_X_FullBendPop": 9,
    "Phoenix/S0/Ability_4/Production/Projectile_Phoenix_4_Molotov_Production": 4,
    "Phoenix/S0/Ability_E/Production/Projectile_Phoenix_E_FlareCurve_Production": 5,
    "Phoenix/S0/Ability_E/Production/Projectile_Phoenix_E_FlareCurve_Synced": 5,
    "Phoenix/S0/Ability_E/Production/Projectile_Phoenix_E_FlareCurve_Synced_Right": 5,
    "Phoenix/S0/Ability_Q/Production/Projectile_Phoenix_Q_FlameWall_Production": 3,
    "Phoenix/S0/Ability_Q/Production/Projectile_Phoenix_Q_FlameWall_ThroughWall": 3,
    "Pine/S0/Ability_E/Projectile_Pine_E_RadEaterSpawner": 5,
    "Pine/S0/Ability_Q/Projectile_Pine_Q_TrapGrenade": 4,
    "Pine/S0/Ability_Q/Projectile_Pine_Q_TrapGrenadeUnderhand": 4,
    "Sarge/S0/Ability_Molotov/Projectile_Sarge_Q_Molotov_Production": 4,
    "Sarge/S0/Ability_SpeedStim/Projectile_Sarge_E_SpeedStim": 3,
    "Sequoia/S0/Ability_Q/Projectile_Sequoia_Q_FragileMissile": 4,
    "Smonk/S0/Ability_Q/DebuffKnife/DecayLauncher/Projectile_Smonk_DecayNade": 4,
    "Sprinter/S0/Ability_4/Projectile_Neon_C_Tunnel": 3,
    "Sprinter/S0/Ability_Q/Projectile_Sprinter_4_GroundStrike": 4,
    "Stealth/S0/Ability_Q/Projectile_Stealth_Q_BounceFlash": 4,
    "Terra/S0/Ability_4/Projectile_Terra_C_TimeSlowGrenade": 3,
    "Thorne/S0/Ability_4/Projectile_Thorne_4_SlowFIeld_Production": 4,
    "Vampire/S0/Ability_4/Projectile_Vampire_4_NearsightAoE": 3,
    "Wraith/S0/Ability_4/Projectile_Wraith_4_Smoke": 5,
    "Wraith/S0/Ability_Q/Projectile_Wraith_Q_NearsightMissile": 4,
    "Wushu/S0/Ability_4/Projectile_Wushu_4_Smoke": 3,
}
PROJECTILE_SLOTS = {
    f"/Game/Characters/{package}.{package.rsplit('/', 1)[-1]}_C": slot for package, slot in _PACKAGES.items()
}

MAX_MOTION = 512


def _deviation(a, b, c):
    """Squared error at b's own clock, so a reversal on a straight line also counts."""
    u = (b[0] - a[0]) / (c[0] - a[0])
    # Equal turns must stay tied regardless of axis order. Python 3.12
    # changed float sum(), which could otherwise change the selected sample.
    return fsum((b[k] - (a[k] + (c[k] - a[k]) * u)) ** 2 for k in (1, 2, 3))


def _segment(points, first, last, kept):
    # Split at the largest 3D error until the original observations are
    # within 3 cm of the timed line. The 100 ms window also bounds recursion.
    if last > first + 1:
        error, pivot = max(
            (_deviation(points[first], points[i], points[last]), i) for i in range(first + 1, last)
        )
        if error > 3**2:
            _segment(points, first, pivot, kept)
            _segment(points, pivot, last, kept)
            return
    kept.append(points[last])


def compact_motion(start, at, motion):
    """Keep actual samples, preserving the launch, turns, and final changed position."""
    points = [(start, *at)] if at else []
    for i in range(0, len(motion), 4):
        t, x, y, z = motion[i : i + 4]
        if not points or points[-1][1:] != (x, y, z):
            points.append((t, x, y, z))
    if not points:
        return []
    # Sparse replication already fits the budget. A close pair amid 100 ms
    # updates may straddle a turn, even with less than 3 cm of timed error.
    if len(points) <= MAX_MOTION and points[-1][0] - points[0][0] >= 40 * (len(points) - 1):
        return [v for point in points[1 if at else 0 :] for v in point]
    kept = [points[0]]
    first = 0
    while first < len(points) - 1:
        last = first + 1
        while last + 1 < len(points) and points[last + 1][0] - points[first][0] <= 100:
            last += 1
        _segment(points, first, last, kept)
        first = last
    if len(kept) > MAX_MOTION:
        # A very long track gets a fixed budget. Choose the strongest turn in
        # each span instead of truncating the tail or blindly taking every Nth.
        result = [kept[0]]
        for j in range(MAX_MOTION - 2):
            lo = 1 + j * (len(kept) - 2) // (MAX_MOTION - 2)
            hi = 1 + (j + 1) * (len(kept) - 2) // (MAX_MOTION - 2)
            best = max(range(lo, hi), key=lambda k: _deviation(kept[k - 1], kept[k], kept[k + 1]))
            result.append(kept[best])
        kept = [*result, kept[-1]]
    # Removing a very small excursion can leave identical endpoints.
    samples = [] if at else list(kept[0])
    for previous, point in pairwise(kept):
        if point[1:] != previous[1:]:
            samples.extend(point)
    return samples


MOVEMENT = "/Script/ShooterGame.PrecalculatedProjectileMovementComponent"
GRENADE = "/Game/Abilities/GrenadeExplodeIndicator.GrenadeExplodeIndicator_C"
CURVES = {"Projectile_Phoenix_E_FlareCurve_Synced", "Projectile_Phoenix_E_FlareCurve_Synced_Right"}
DECLARATIONS = {
    MOVEMENT + "_ClassNetCache": [("MulticastSetPath", 2336552129)],
    MOVEMENT + ":MulticastSetPath": [
        ("NetworkedProjectilePath", 2930105559),
        ("Timestamp", 428236735),
        ("248", 3297288707),
        ("Velocity", 3164680651),
    ],
    GRENADE + "_ClassNetCache": [("MulticastTriggerExplodeIndicator", 370073493)],
    GRENADE + ":MulticastTriggerExplodeIndicator": [("IndicatorLocation", 2537364069)],
}


def _declarations(manifest):
    groups = manifest.get("net_field_export_groups")
    if not isinstance(groups, list):
        return set()
    seen, valid = set(), set()
    for group in groups:
        name = group.get("path") if isinstance(group, dict) else None
        if not isinstance(name, str) or name not in DECLARATIONS:
            continue
        fields = group.get("fields")
        expected = DECLARATIONS[name]
        if name in seen:
            valid.discard(name)
        elif (
            isinstance(fields, list)
            and len(fields) == len(expected)
            and all(
                isinstance(f, dict)
                and f.get("handle") == i
                and (f.get("name"), f.get("compatible_checksum")) == expected[i]
                for i, f in enumerate(fields)
            )
        ):
            valid.add(name)
        seen.add(name)
    return valid


# This one reviewed layout is a complete, dense array of 16 points. All
# handles and widths are byte-aligned packed integers. Reject partial deltas.
_POINT = struct.Struct("<3sf3s3d3s3dB")


def _curve(raw, start):
    if len(raw) != 2 + 16 * _POINT.size or raw[0] != 32 or raw[-1] != 0:
        return None
    points = []
    for i, row in enumerate(_POINT.iter_unpack(raw[1:-1])):
        head, seconds, position, x, y, z, velocity, vx, vy, vz, end = row
        if (
            head != bytes([2 * (i + 1), 4, 64])
            or position != b"\x06\x81\x02"
            or velocity != b"\x08\x81\x02"
            or end
            or not all(finite(v) for v in (seconds, x, y, z, vx, vy, vz))
        ):
            return None
        t = start + round(1000 * seconds)
        if not timestamp(t) or (not i and seconds != 0) or (i and t <= points[-1][0]):
            return None
        points.append((t, x, y, z))
    return points


class ProjectileFields:
    """Optional, class-scoped supplements to ordinary ReplicatedMovement."""

    def __init__(self, source, history):
        self.source = source
        self.history = history
        self.declarations = _declarations(getattr(source, "manifest", {}))
        self.curves = {}
        self.indicators = defaultdict(list)

    def observe(self, row, value):
        guid, t = row["actor_net_guid"], row["time_ms"]
        life = self.history.current(guid, t, row.get("packet_id"))
        raw, group = row.get("raw_bits"), row.get("group_path")
        if (
            not life
            or life.row.get("class_path") not in PROJECTILE_SLOTS
            or row.get("channel_index") != life.row.get("channel_index")
            or row.get("handle") != 0
            or group not in self.declarations
            or not isinstance(raw, bytes)
            or row.get("bit_count") != 8 * len(raw)
        ):
            return
        component, outer = self.source.registry.get(row.get("object_net_guid"), (None, None))
        if outer != guid:
            return
        key = life.opening
        if (
            row["field_name"] == PROJECTILE_PATH
            and class_name(life.row["class_path"]) in CURVES
            and component == "PrecalculatedProjectileMovement"
            and group == MOVEMENT + "_ClassNetCache"
            and MOVEMENT + ":MulticastSetPath" in self.declarations
            and row.get("compatible_checksum") == 2930105559
        ):
            # A changed or ambiguous plan must not be backdated to launch.
            self.curves[key] = _curve(raw, t) if key not in self.curves and t == life.start else None
        elif (
            row["field_name"] == INDICATOR_LOCATION
            and component in ("GrenadeExplodeIndicator", "GrenadeExplodeIndicator_Destroy")
            and group == GRENADE + "_ClassNetCache"
            and GRENADE + ":MulticastTriggerExplodeIndicator" in self.declarations
            and row.get("compatible_checksum") == 2537364069
            and len(raw) == 24
        ):
            point = xyz(struct.unpack("<3d", raw), self.source.diag)
            if point and any(point) and (value is None or xyz(value, self.source.diag) == point):
                self.indicators[key].append((t, *point))

    def flight(self, life, pose):
        start, end, at = life.start, life.end, pose.get("at")
        if end is None or end <= start or not at:
            return None
        motion = pose.get("motion", [])
        reported = self.indicators.get(life.opening, ())
        terminal = reported[0] if len(reported) == 1 and reported[0][0] > start else None
        curve = self.curves.get(life.opening)
        estimated = False
        if not motion and curve and terminal and dist(curve[0][1:], at) <= 2:
            # Phoenix sends a plan at launch, not later positions. Keep it
            # explicitly estimated, stopping at the actual effect indication.
            predicted = [point for point in curve[1:] if point[0] < terminal[0]]
            if predicted and terminal[0] - predicted[-1][0] <= 150:
                motion = [v for point in predicted for v in point]
                estimated = True
        # A named effect location can finish a nearby track. Never substitute
        # bounce cues, a collision count or a predicted clock for a landing.
        if terminal and 0 < terminal[0] - (motion[-4] if motion else start) <= 150:
            motion.extend(terminal)
        motion = compact_motion(start, at, motion)
        if not motion:
            return None
        return item(
            kind="ability",
            projectile=True,
            slot=PROJECTILE_SLOTS[life.row["class_path"]],
            t=start,
            end=end,
            at=at,
            motion=motion,
            estimate=estimated or None,
        )
