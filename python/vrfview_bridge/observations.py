from __future__ import annotations

import json
import math
import re
import struct
from typing import NamedTuple

from .lifetimes import ActorClasses, path_at
from .source import (
    BOMB_FIELDS,
    INDICATOR_LOCATION,
    PROJECTILE_PATH,
    WALL_RPCS,
    ExportError,
    finite,
    timestamp,
)
from .source import CLASSES as _CLASSES

CHECKSUMS = _CLASSES["checksums"]
ACTOR_ONLY = set(_CLASSES["actorOnly"])
RUNTIME_RADII = set(_CLASSES["runtimeRadii"])
SLOTS = {int(handle): row for handle, row in _CLASSES["slots"].items()}
AGENT_CODES = [row[2] if len(row) > 2 else row[0] for row in _CLASSES["agentNames"]]
AGENTS = {code.lower(): code for code in AGENT_CODES}
WEAPONS = _CLASSES["weapons"]
ABILITY_PACKAGES = {k.lower(): v for k, v in _CLASSES["abilities"].items()}
DAMAGE_TYPES = _CLASSES["damageTypes"]
PUBLIC_WEAPONS = set(WEAPONS.values()) | set(ABILITY_PACKAGES.values()) | {"Unarmed", "Bandit"}


def weapon(path):
    if not isinstance(path, str):
        return None
    parts = path.split("/")
    if "Equippables" in parts and len(parts) > 1:
        kind = parts[-2].lower()
        if kind == "bomb" and not parts[-1].startswith("BombEquippable"):
            return None
        return WEAPONS.get(kind)
    if "/Characters/" in path and "/Ability_" in path:
        key = parts[-1].split(".")[-1].lower().removesuffix("_c")
        return ABILITY_PACKAGES.get(key)
    return None


def armor_type(path):
    name = (path or "").rsplit("/", 1)[-1]
    return next((k for k in ("Heavy", "Light", "Plasma") if name.startswith(k + "ArmorItem")), None)


def damage_label(name, path, damage_type):
    key = (damage_type or "").split(".")[-1].rsplit("/", 1)[-1].removesuffix("_C")
    if key in DAMAGE_TYPES:
        return DAMAGE_TYPES[key]
    return name if name in PUBLIC_WEAPONS else weapon(path)


def agent(path):
    found = re.search(r"/Characters/([A-Za-z]{2,24})/", path or "")
    return AGENTS.get(found.group(1).lower()) if found else None


def item(**fields):
    return {key: value for key, value in fields.items() if value is not None}


def xyz(value, diag):
    if isinstance(value, str):
        try:
            value = [float(v) for v in value.strip("()").split(",")]
        except ValueError:
            diag["invalidVector"] += 1
            return None
    if isinstance(value, dict):
        value = [value.get(k) for k in "xyz"]
    if isinstance(value, (tuple, list)) and len(value) == 3 and all(v is not None for v in value):
        if all(finite(v) for v in value):
            return list(value)
        diag["nonFinite"] += sum(not finite(v) for v in value)
    return None


def fragment_key(row):
    return tuple(
        row.get(k)
        for k in (
            "actor_net_guid",
            "object_net_guid",
            "time_ms",
            "item_id",
            "physical_row_ordinal",
            "entry_index",
            "item_index",
        )
    )


def coords(row, prefix, diag):
    return xyz([row.get(prefix + "_" + axis) for axis in "xyz"], diag)


def class_name(path):
    return (path or "").rsplit("/", 1)[-1].split(".")[0].removesuffix("_C")


def placement(path):
    # Exact actor classes exclude projectile, attachment and manager lookalikes.
    row = _CLASSES["placements"].get(class_name(path))
    if row and (agent(path) or "").casefold() == row[0].casefold():
        # Only auxiliary ability ranges retain legacy estimates. The shared
        # placement tuples still support older browser projections.
        result = item(kind=row[1], slot=row[2])
        if row[1] == "ability":
            result["summon"] = True
            if len(row) > 3:
                result["referenceRadius"] = row[3]
        return result
    return None


def summon_slot(path):
    row = _CLASSES["summons"].get(class_name(path))
    return row[1] if row and (agent(path) or "").casefold() == row[0].casefold() else None


def identity(export, redact):
    roster = export.manifest.get("players") or []
    if not isinstance(roster, list) or not roster:
        raise ExportError("Export has no manifest players")
    players, states, pawns, subjects = [], {}, {}, {}
    conflicts = set()
    ambiguous_subjects = set()
    for entry in sorted(roster, key=lambda p: p["actor_net_guid"]):
        state = entry["actor_net_guid"]
        subject = entry.get("subject")
        if not timestamp(state) or not state or state in states:
            raise ExportError("Export repeats or omits a player state")
        player = len(players) + 1
        states[state] = player
        if not isinstance(subject, str) or not 0 < len(subject) <= 256:
            subject = None
        if subject:
            if subject in subjects:
                ambiguous_subjects.add(subject)
            subjects[subject] = player
        label = f"Player {player}" if redact or not subject else subject
        row = {"id": player, "label": label, "team": None, "agent": None}
        for pawn in [*(entry.get("character_net_guids") or ()), entry.get("character_net_guid")]:
            if timestamp(pawn) and pawn:
                if pawn in pawns and pawns[pawn] != player:
                    conflicts.add(pawn)
                pawns[pawn] = player
        players.append(row)
    # Late ownership conflicts also invalidate earlier damage and motion.
    for state, pawn in export.spawns(CHECKSUMS["SpawnedCharacter"]):
        if state not in states or not timestamp(pawn) or not pawn:
            continue
        if pawns.setdefault(pawn, states[state]) != states[state]:
            conflicts.add(pawn)
    for key in ambiguous_subjects:
        subjects.pop(key)
    for pawn in conflicts:
        pawns.pop(pawn, None)
    # One roster entry can own several bodies. The encounter order cannot resolve
    # conflicting agent classes and must not determine the portrait or skill attribution.
    agents = {}
    for pawn, player in pawns.items():
        if code := agent(export.classes.get(pawn)):
            agents.setdefault(player, set()).add(code)
    for player, choices in agents.items():
        if len(choices) == 1:
            players[player - 1]["agent"] = next(iter(choices))
        else:
            export.diag["ambiguousAgents"] += 1
    export.diag["ambiguousPawns"] += len(conflicts)
    return players, states, pawns, subjects


def team_code(row, value):
    if row.get("group_path") != "/Script/ShooterGame.BombTeamComponent":
        return None
    if row.get("compatible_checksum") not in (None, 965928656):
        return None
    if value is None and row.get("bit_count") == 8 and row.get("raw_bits") in (b"\0", b"\1"):
        value = row["raw_bits"][0]
    return {0: "Red", 1: "Blue"}.get(value) if type(value) is int else None


SCREEN = "GameObject_Pandemic_E_SmokeScreenManager"


def _wall_point(export, row, name, member, value):
    leaves, fields, *_ = WALL_RPCS[name]
    actor, t = row["actor_net_guid"], row["time_ms"]
    if isinstance(export.classes, ActorClasses):
        life = export.classes.current(actor, t, row.get("packet_id"))
        if not life or life.end == t:
            return None
    path = path_at(export.classes, actor, t)
    leaf = class_name(path)
    if (
        not path
        or leaf not in leaves
        or not (leaf == SCREEN and agent(path) == "Pandemic" or placement(path))
        or row.get("object_net_guid")
        or row.get("group_path") != path + "_ClassNetCache"
        or member not in fields
        or row.get("compatible_checksum") != fields[member]
        or row.get("bit_count") != 192
    ):
        return None
    typed = xyz(value, export.diag)
    raw = row.get("raw_bits")
    if raw is None:
        return typed
    if not isinstance(raw, bytes) or len(raw) != 24:
        return None
    encoded = xyz(struct.unpack("<3d", raw), export.diag)
    return encoded if value is None or typed == encoded else None


class FieldOrder(NamedTuple):
    ordinal: int | None = None
    packet: int | None = None
    channel: int | None = None
    group: str | None = None

    def precedes(self, other):
        if self.packet is not None and other.packet is not None and self.packet != other.packet:
            return self.packet < other.packet
        return self.ordinal is None or other.ordinal is None or self.ordinal <= other.ordinal


UNKNOWN_ORDER = FieldOrder()


def cast_capacity(row):
    """The parent follows its sparse children and starts with a packed array length."""
    raw, bits = row.get("raw_bits"), row.get("bit_count")
    if row.get("compatible_checksum") not in (None, 576266545):
        return -1
    if raw is None:
        return 0 if bits == 16 and row.get("value_i64") == 0 else None
    if (
        not timestamp(bits)
        or bits < 16
        or len(raw) != (bits + 7) // 8
        or row.get("handle") not in (None, 2)
        or row.get("group_path")
        and not row["group_path"].endswith(".Comp_AbilityStatisticsReplicator_C")
    ):
        return -1
    size = raw[0] >> 1
    if raw[0] & 1:
        if bits < 24 or raw[1] & 1 or raw[1] == 0:
            return -1
        size += (raw[1] >> 1) << 7
    if size > 4096 or (not size and (bits != 16 or raw[1])):
        return -1
    return size


def event_groups(export, inventory, views=(), projectiles=None):
    """Group adjacent selected RPC parameters. A repeated parameter starts a new call."""
    key = None
    ordinal = None
    payload = {}

    def call():
        return key[0], key[2], key[3], key[-1], payload, FieldOrder(ordinal, key[1], key[4], key[5])

    for row, value in export.fields(views):
        field = row["field_name"]
        if field in (PROJECTILE_PATH, INDICATOR_LOCATION):
            if projectiles is not None:
                projectiles.observe(row, value)
            continue
        if field in ACTOR_ONLY and row.get("object_net_guid"):
            continue
        if field == "RuntimeRadius" and (
            row.get("group_path") != "/Script/ShooterGame.AbilityRadiusComponent"
            or row.get("compatible_checksum") is None
            or export.registry.get(row.get("object_net_guid")) != ("AbilityRadius", row["actor_net_guid"])
        ):
            continue
        if field in ("CurrentState", "AuthResourceAmount"):
            name, outer = export.registry.get(row.get("object_net_guid"), (None, None))
            amount = field == "AuthResourceAmount"
            if name not in (("MagazineAmmo", "ReserveAmmo") if amount else ("EquippableStateMachine",)):
                continue
            group = row.get("group_path")
            layout = "/Script/ShooterGame." + (
                "AmmoComponent" if amount else "EquippableStateMachineComponent"
            )
            if (
                outer != row["actor_net_guid"]
                or (group and group != layout)
                or (
                    row.get("compatible_checksum") is None
                    and (group or not weapon(path_at(export.classes, outer, row["time_ms"], item=True)))
                )
            ):
                export.diag["unverifiedFieldLayout"] += 1
                continue
        check = field
        if field.startswith("MulticastReceivePlayerTemporaryDeathEvent"):
            check = field.replace("_Point.", ".").replace("_Base.", ".")
        if check in CHECKSUMS and row.get("compatible_checksum") not in (None, CHECKSUMS[check]):
            if field != "SpawnedCharacter":  # Already counted while building the roster.
                export.diag["unverifiedFieldLayout"] += 1
            if field not in BOMB_FIELDS:
                continue
            value = None
        if field in ("ItemSlots", "Contents"):
            if payload:
                yield call()
                payload = {}
            inventory.observe(row, value)
            continue
        actor = row["actor_net_guid"]
        name, _, member = field.partition(".")
        group = row.get("group_path")
        damage = name.startswith("MulticastNotifyDamage_")
        if damage and group and group != "/Script/ShooterGame.DamageableComponent_ClassNetCache":
            export.diag["unverifiedFieldLayout"] += 1
            continue
        current = (
            row["time_ms"],
            row.get("packet_id"),
            actor,
            row.get("object_net_guid"),
            row.get("channel_index"),
            group,
            name,
        )
        if name.startswith("AbilityCastsThisRound"):
            member = member.split("_", 1)[0]
        gap = (
            (damage or name == "BombPlantedRPC")
            and ordinal is not None
            and row.get("physical_row_ordinal") != ordinal + 1
        )
        if payload and (key != current or member in payload or gap):
            yield call()
            payload = {}
        if field == "241":
            value = team_code(row, value)
        elif name in WALL_RPCS:
            value = _wall_point(export, row, name, member, value)
            if not value:
                export.diag["rejectedWallPoint"] += 1
        elif field == "AbilityCastsThisRound":
            value = cast_capacity(row)
        key = current
        ordinal = row.get("physical_row_ordinal")
        payload[member] = value
    if payload:
        yield call()


def reset_pose(export, t, values, pawns, actors, packet):
    actor = values.get("ShooterCharacter")
    if actor not in pawns or not actors.current(actor, t, packet):
        return
    rotation, at, scale = (xyz(values.get(k), export.diag) for k in ("249", "Translation", "Scale3D"))
    if not at or not rotation or rotation[:2] != [0, 0] or abs(rotation[2]) > 1 or scale != [1, 1, 1]:
        return
    yaw = math.degrees(2 * math.asin(rotation[2])) % 360
    return {"time_ms": t, "body": actor, "at": at, "yaw": yaw % 360, "packet": packet}


def tag_table(manifest):
    exports = manifest.get("net_field_export_groups")
    if not isinstance(exports, list):
        return {}
    groups = [g for g in exports if isinstance(g, dict) and g.get("path") == "NetworkGameplayTagNodeIndex"]
    if len(groups) != 1:
        return {}
    fields = groups[0].get("fields", [])
    if not isinstance(fields, list):
        return {}
    tags = {
        f["handle"]: f["name"]
        for f in fields
        if isinstance(f, dict) and timestamp(f.get("handle")) and isinstance(f.get("name"), str)
    }
    return tags if len(tags) == len(fields) else {}


def quantity(value):
    return value if finite(value) else None


def shot_directions(vectors, count, diag):
    count = int(count) if finite(count) and count >= 0 and int(count) == count else None
    rays = [v for value in vectors[:15] if (v := xyz(value, diag))]
    if any(v is not None for v in vectors[len(rays) :]) or count is not None and count != len(rays):
        diag["incompleteShots"] += 1
    return item(projectileCount=count, vector=rays[0] if rays else None, extraVectors=rays[1:] or None)


def firing_event(t, p, at, firing, diag):
    return item(
        t=t,
        p=p,
        kind="shot",
        at=xyz(at, diag),
        weapon=weapon(firing["weapon_class"]),
        ammo=quantity(firing.get("ammo_remaining")),
        burst=quantity(firing.get("burst_shot_number")),
        **shot_directions(firing.get("attack_vectors") or [], firing.get("projectile_count"), diag),
    )


def shot(export, t, raw, tags, states):
    values = {}
    try:
        for key in ("ObjectValues", "VectorValues", "FloatValues"):
            for pair in json.loads(raw.get(key) or "[]"):
                name = tags.get(pair.get("tag"))
                if name:
                    values[name] = pair.get("value")
    except (TypeError, ValueError, AttributeError):
        export.diag["malformedEffects"] += 1
        return None
    p = states.get(values.get("FiringState.FiringPlayerState"))
    if not p:
        return None
    instance = export.registry.get(values.get("FiringState.FiringState"), (None, None))[1]
    firing = {
        "weapon_class": path_at(export.classes, instance, t, item=True),
        "ammo_remaining": values.get("FiringState.AmmoRemaining"),
        "burst_shot_number": values.get("FiringState.BurstShotNumber"),
        "attack_vectors": [values.get(f"FiringState.AttackVector.{i}") for i in range(1, 16)],
        "projectile_count": values.get("FiringState.NumProjectiles"),
    }
    return firing_event(t, p, raw.get("248"), firing, export.diag)
