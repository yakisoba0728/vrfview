"""Resolve replay-local identifiers, typed fields and actor lifetimes."""

from __future__ import annotations

import json
import math
import re
import struct
from collections import Counter

from .source import CLASSES as _CLASSES
from .source import WALL_RPCS, finite, timestamp

CHECKSUMS = _CLASSES["checksums"]
ACTOR_ONLY = set(_CLASSES["actorOnly"])
RUNTIME_RADII = set(_CLASSES["runtimeRadii"])
SLOTS = {int(handle): row for handle, row in _CLASSES["slots"].items()}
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
    return found.group(1) if found else None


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


def coords(row, prefix, diag):
    return xyz([row.get(prefix + "_" + axis) for axis in "xyz"], diag)


def class_name(path):
    return (path or "").rsplit("/", 1)[-1].split(".")[0].removesuffix("_C")


def placement(path):
    # Exact actor classes exclude projectile, attachment and manager lookalikes.
    row = _CLASSES["placements"].get(class_name(path))
    if row and (agent(path) or "").casefold() == row[0].casefold():
        result = item(kind=row[1], slot=row[2], referenceRadius=row[3] if len(row) > 3 else None)
        if row[1] == "ability":
            result["summon"] = True
        return result
    return None


def summon_slot(path):
    row = _CLASSES["summons"].get(class_name(path))
    return row[1] if row and (agent(path) or "").casefold() == row[0].casefold() else None


def identity(export, redact):
    roster = export.manifest.get("players") or []
    if not isinstance(roster, list) or not roster:
        raise ValueError("Export has no manifest players")
    players, states, pawns, subjects = [], {}, {}, {}
    conflicts = set()
    ambiguous_subjects = set()
    for entry in sorted(roster, key=lambda p: p["actor_net_guid"]):
        state = entry["actor_net_guid"]
        subject = entry.get("subject")
        if not timestamp(state) or not state or state in states:
            raise ValueError("Export repeats or omits a player state")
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
    # Resolve all lifetime claims before projecting fields. A contradiction
    # discovered later must also invalidate earlier damage and movement.
    for state, pawn in export.spawns(CHECKSUMS["SpawnedCharacter"]):
        if state not in states or not timestamp(pawn) or not pawn:
            continue
        if pawns.setdefault(pawn, states[state]) != states[state]:
            conflicts.add(pawn)
    for key in ambiguous_subjects:
        subjects.pop(key)
    for pawn in conflicts:
        pawns.pop(pawn, None)
    for pawn, player in pawns.items():
        row = players[player - 1]
        row["agent"] = agent(export.classes.get(pawn)) or row["agent"]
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


def _wall_point(export, row, name, member, value):
    leaf, fields, *_ = WALL_RPCS[name]
    path = export.classes.get(row["actor_net_guid"])
    if (
        not path
        or class_name(path) != leaf
        or not placement(path)
        or row.get("object_net_guid")
        or row.get("group_path") != path + "_ClassNetCache"
        or row.get("compatible_checksum") != fields.get(member)
        or row.get("bit_count") != 192
    ):
        return None
    if value is not None:
        return xyz(value, export.diag)
    # Only the exact actor RPC layouts above carry an untyped VectorDouble here.
    raw = row.get("raw_bits")
    if isinstance(raw, bytes) and len(raw) == 24:
        return xyz(struct.unpack("<3d", raw), export.diag)
    return None


def event_groups(export, inventory, views=()):
    """Group adjacent selected RPC parameters. A repeated parameter starts a new call."""
    key = None
    ordinal = None
    payload = {}
    for row, value in export.fields(views):
        field = row["field_name"]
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
            if outer != row["actor_net_guid"] or name not in (
                "EquippableStateMachine",
                "MagazineAmmo",
                "ReserveAmmo",
            ):
                continue
        check = field
        if field.startswith("MulticastReceivePlayerTemporaryDeathEvent"):
            check = field.replace("_Point.", ".").replace("_Base.", ".")
        if check in CHECKSUMS and row.get("compatible_checksum") not in (None, CHECKSUMS[check]):
            export.diag["unverifiedFieldLayout"] += 1
            continue
        if field in ("ItemSlots", "Contents"):
            inventory.observe(row, value)
            continue
        actor = row["actor_net_guid"]
        name, _, member = field.partition(".")
        current = (row["time_ms"], row.get("packet_id"), actor, row.get("object_net_guid"), name)
        if name.startswith("AbilityCastsThisRound"):
            member = member.split("_", 1)[0]
        if payload and (key != current or member in payload):
            yield key[0], key[2], key[3], key[-1], payload, ordinal
            payload = {}
        if field == "241":
            value = team_code(row, value)
        elif name in WALL_RPCS:
            value = _wall_point(export, row, name, member, value)
        elif field == "AbilityCastsThisRound":
            value = row.get("bit_count") == 16
        key = current
        ordinal = row.get("physical_row_ordinal")
        payload[member] = value
    if payload:
        yield key[0], key[2], key[3], key[-1], payload, ordinal


def reset_pose(export, t, values, pawns, actors):
    actor = values.get("ShooterCharacter")
    if actor not in pawns or not actors.current(actor, t):
        return
    rotation, at, scale = (xyz(values.get(k), export.diag) for k in ("249", "Translation", "Scale3D"))
    if not at or not rotation or rotation[:2] != [0, 0] or abs(rotation[2]) > 1 or scale != [1, 1, 1]:
        return
    yaw = math.degrees(2 * math.asin(rotation[2])) % 360
    return {"time_ms": t, "body": actor, "at": at, "yaw": yaw % 360}


def snapshot_fields(export, player, actor, t, payload, ordinal, shields):
    for key, section in payload.items():
        if not key.endswith(".ChangedComponent") or not section:
            continue
        result = payload.get(key.removesuffix("ChangedComponent") + "LifeResult")
        if not finite(result):
            continue
        name, owner = export.registry.get(section, (None, None))
        if name != "AttachedDamageSection" and owner and owner != actor:
            continue
        if name == "HealthDamageSection":
            yield {"t": t, "p": player, "hp": result}
        elif name in ("OverhealDamageSection", "DamageSection_Vampire_Q_BloodArmor"):
            yield {"t": t, "p": player, "overheal": result}
        elif name == "AttachedDamageSection" and "ArmorItem" in export.classes.get(owner, ""):
            shields.append(
                {
                    "time_ms": t,
                    "physical_row_ordinal": ordinal,
                    "balance": result,
                    "player": player,
                    "item_net_guid": owner,
                    "section_net_guid": section,
                }
            )


class ShieldReadings:
    def __init__(self, export):
        self.sections = {}
        self.classes = export.classes
        self.entries = []
        for component, (name, item) in export.registry.items():
            if name == "AttachedDamageSection" and self.sections.setdefault(item, component) != component:
                self.sections[item] = None

    def observe(self, t, item, component, name, values, ordinal):
        section = self.sections.get(item)
        kind = armor_type(self.classes.get(item))
        if not section or not kind:
            return
        row = {
            "item_net_guid": item,
            "section_net_guid": section,
            "time_ms": t,
            "physical_row_ordinal": ordinal,
        }
        if name == "CurrentRegenPool" and kind == "Plasma":
            row["pool"] = values.get("")
        elif name == "MulticastNotifySetLife" and section == component and values.get("bNewAlive") is True:
            row["life"] = values.get("NewLife")
        else:
            return
        self.entries.append(row)


def armor_changes(entries, pawns, diag, shields=(), balances=()):
    """A typed inventory slot takes precedence over the item's last known owner."""
    owners, inventory, pools, sections = {}, {}, {}, {}
    pending, depleted = {}, {}
    bound = set()
    for row in (*entries, *balances):
        if actor := row.get("item_net_guid"):
            section = row["section_net_guid"]
            if sections.setdefault(actor, section) != section:
                sections[actor] = None

    # A set_life may precede damage, or follow a section report in the same millisecond.
    def order(row):
        return row["time_ms"], row.get("physical_row_ordinal") or 0

    for row in sorted([*shields, *entries, *balances], key=order):
        t = row["time_ms"]
        if "balance" in row:
            p = row["player"]
            if p not in bound or inventory.get(p) in (
                row["section_net_guid"],
                ("slot", row["item_net_guid"]),
            ):
                section = row["section_net_guid"]
                depleted[section] = (t, p) if row["balance"] == 0 else None
                yield {"p": p, "t": t, "armor": row["balance"]}
            else:
                diag["unplacedArmorLife"] += 1
            continue
        player = pawns.get(row.get("character_net_guid"))
        if "slot" in row:
            bound.add(player)
            actor = row["slot"]
            if not actor:
                inventory.pop(player, None)
                yield {"p": player, "t": t, "armorType": None, "armor": 0 if actor == 0 else None}
                continue
            section = sections.get(actor) or ("slot", actor)
        else:
            section = row["section_net_guid"]
            if player in bound:
                continue
        if not section:
            diag["missingArmorSection"] += 1
            continue
        previous = owners.get(section)
        if "pool" in row:
            pool = row["pool"]
            if finite(pool) and pool >= 0:
                pools[section] = pool
                if previous and inventory.get(previous) == section:
                    yield {"p": previous, "t": t, "regenPool": pool}
            continue
        if "life" in row:
            life = row["life"]
            if previous and inventory.get(previous) == section:
                # An omitted value cannot supersede a measured zero for this section in the same tick.
                if life is None and depleted.get(section) == (t, previous):
                    continue
                depleted.pop(section, None)
                yield {"p": previous, "t": t, "armor": life if finite(life) else None}
                if not finite(life):
                    diag["unplacedArmorLife"] += 1
            elif finite(life):
                pending[t, section] = life
            else:
                diag["unplacedArmorLife"] += 1
            continue
        if player == previous and (not player or inventory.get(player) == section):
            continue
        if previous and inventory.get(previous) == section:
            inventory.pop(previous)
            yield {"p": previous, "t": t, "armorType": None, "armor": None}
        owners[section] = player
        if player:
            inventory[player] = section
            kind = armor_type(row["item_class"])
            # Some purchases write life just before the slot in the same tick.
            change = {"p": player, "t": t, "armorType": kind, "armor": pending.pop((t, section), None)}
            if kind == "Plasma" and section in pools:
                change["regenPool"] = pools[section]
            yield change
    diag["unplacedArmorLife"] += len(pending)


def tag_table(manifest):
    groups = [
        g
        for g in manifest.get("net_field_export_groups", []) or []
        if g.get("path") == "NetworkGameplayTagNodeIndex"
    ]
    if len(groups) != 1:
        return {}
    fields = groups[0].get("fields", [])
    tags = {f["handle"]: f.get("name") for f in fields}
    return tags if len(tags) == len(fields) else {}


def quantity(value):
    return value if finite(value) else None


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
    return item(
        t=t,
        kind="shot",
        p=p,
        at=xyz(raw.get("248"), export.diag),
        vector=xyz(values.get("FiringState.AttackVector.1"), export.diag),
        weapon=weapon(export.classes.get(instance)),
        ammo=quantity(values.get("FiringState.AmmoRemaining")),
        burst=quantity(values.get("FiringState.BurstShotNumber")),
    )


def coverage(bundle, export, views, direct_resets=()):
    events = Counter()
    for event in bundle["events"]:
        mode = event.get("targeting")
        if mode == "cursor":
            events["mapCursor"] += 1 + len(event.get("motion", ())) // 4
        elif mode:
            events["mapClicks"] += 1
        else:
            events["summon" if event.get("summon") else event["kind"]] += 1
    snapshots = Counter(
        k for s in bundle["states"] for k, v in s.items() if k not in ("p", "t") and v is not None
    )
    totals = {
        "movement": sum(len(t["samples"]) // 6 for t in bundle["tracks"]),
        "rounds": len(bundle["rounds"]),
        "players": len(bundle["players"]),
        "teams": sum(p["team"] is not None for p in bundle["players"]),
    }
    sources = {
        "kill": "events",
        "damage": "fields",
        "smoke": "actors",
        "ground": "actors",
        "trap": "actors",
        "wall": "actors",
        "blind": "blinds",
        "shot": "fields",
        "plant": "events",
        "planting": "fields",
        "defuse": "events",
        "explode": "events",
        "carry": "fields",
        "drop": "fields",
        "defusing": "fields",
        "fuse": "fields",
        "progress": "fields",
        "switch": "events",
        "revive": "fields",
        "ability": "fields",
        "summon": "movement",
        "mapCursor": "map_targeting",
        "mapClicks": "map_targeting",
        "ultimate": "fields",
        "patch": "ground_volumes",
        "cells": "cellular_patches",
    }
    layers = {key: "present" for key in totals}
    if len(bundle["tracks"]) < totals["players"]:
        layers["movement"] = "partial"
    totals["loadouts"] = sum(len(r.get("loadouts", ())) for r in bundle["rounds"])
    if "lives" in views or direct_resets:
        totals["respawnPoses"] = sum(bool(row.get("projected")) for row in views.get("lives", direct_resets))
        layers["respawnPoses"] = (
            "partial" if direct_resets else "present" if totals["respawnPoses"] else "empty"
        )
    layers["loadouts"] = (
        "present"
        if totals["loadouts"] == totals["players"] * totals["rounds"]
        else "partial"
        if totals["loadouts"]
        else "unavailable"
    )
    if totals["teams"] < totals["players"]:
        layers["teams"] = "partial" if totals["teams"] else "unavailable"
    if not any(r.get("live") is not None for r in bundle["rounds"]):
        layers["rounds"] = "partial"
    for name, origin in sources.items():
        totals[name] = events[name]
        layers[name] = (
            "present"
            if events[name]
            else "empty"
            if origin in views or origin in export.tables
            else "unavailable"
        )
    for key in (
        "hp",
        "temporary",
        "overheal",
        "armor",
        "armorType",
        "regenPool",
        "credits",
        "weapon",
        "equippedSlot",
        "magazineAmmo",
        "reserveAmmo",
        "reloading",
        "ult",
        "assists",
    ):
        totals[key] = snapshots[key]
        layers[key] = "present" if snapshots[key] else "unavailable"
    if totals["armorType"]:
        bundle["provenance"]["notes"].append(
            "Armor ownership is independent of section life. A new item clears an older balance."
        )
    if not tag_table(export.manifest) and "firing" not in views and not totals["shot"]:
        layers["shot"] = "unavailable"
    for key in ("smoke", "ground", "wall", "trap", "blind", "patch", "cells", "planting", "defusing"):
        if events[key] and any(
            e["kind"] == key
            and ("end" not in e or (key in ("smoke", "ground", "trap") and "radius" not in e))
            for e in bundle["events"]
        ):
            layers[key] = "partial"
    totals["actorMotion"] = sum(
        len(e.get("motion", [])) // 4 for e in bundle["events"] if not e.get("targeting")
    )
    if export.diag.get("offMapCursor") and totals["mapCursor"]:
        layers["mapCursor"] = "partial"
    layers["actorMotion"] = (
        "present" if totals["actorMotion"] else "empty" if "actor_tracks" in views else "unavailable"
    )
    if any(events[key] for key in ("smoke", "ground", "trap")):
        bundle["provenance"]["notes"].append(
            "Intervals follow observed activations or actor lifetimes. Reference radii are approximate."
        )
    bundle["provenance"].update(counts=totals, layers=layers)
