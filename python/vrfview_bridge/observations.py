"""Resolve replay-local identifiers, typed fields and actor lifetimes."""

from __future__ import annotations

import json
import re
from collections import Counter

from .source import finite, timestamp

WEAPONS = {
    "ak": "Vandal",
    "carbine": "Phantom",
    "burst": "Bulldog",
    "battlerifle": "Warden",
    "dmr": "Guardian",
    "mp5": "Spectre",
    "vector": "Stinger",
    "leversniper": "Marshal",
    "boltsniper": "Operator",
    "doublesniper": "Outlaw",
    "pumpshotgun": "Bucky",
    "autoshotgun": "Judge",
    "lmg": "Ares",
    "hmg": "Odin",
    "revolver": "Sheriff",
    "luger": "Ghost",
    "slim": "Shorty",
    "autopistol": "Frenzy",
    "compact": "Compact Pistol",
    "basepistol": "Classic",
    "melee": "Melee",
    "bomb": "Spike",
}


# Observed equippable or damage-causer packages. Class letters alone can
# differ from the public hotkeys (notably FRAG/ment and Shock Bolt).
ABILITY_PACKAGES = {
    "Gun_Deadeye_Q_Pistol": "Headhunter",
    "Gun_Deadeye_X_Giantslayer_Prototype_FireRatePrototype": "Tour de Force",
    "Ability_Cashew_E_Airstrike": "Guided Salvo",
    "GameObject_Cashew_E_Explosion": "Guided Salvo",
    "GameObject_Cashew_Q_ShellShockGrenade": "Special Delivery",
    "Ability_Cashew_X_Airstrike": "Armageddon",
    "Gun_Sprinter_X_HeavyLightningGun_Production": "Overdrive",
    "Ability_Grenadier_Q_BasicSemtex": "FRAG/ment",
    "Ability_Wushu_X_Dagger_Production": "Blade Storm",
    "Ability_Clay_4_ClusterGrenade": "Paint Shells",
    "Projectile_Clay_4_Projectile_Secondary": "Paint Shells",
    "Ability_Clay_X_RocketLauncher": "Showstopper",
    "Ability_Hunter_X_LaserMulti": "Hunter's Fury",
    "GameObject_Hunter_4_ExplosiveBolt_Explosion": "Shock Bolt",
    "Ability_Phoenix_4_Molotov_Production": "Hot Hands",
    "Ability_Aggrobot_C_ExplodeyPatch": "Mosh Pit",
    "GameObject_Phoenix_Q_FlameWallManager_Production": "Blaze",
    "Ability_Sarge_Q_Molotov_Production": "Incendiary",
    "Ability_Sarge_X_OrbitalStrike": "Orbital Strike",
    "Ability_Killjoy_4_RemoteBees_MultiDetonate": "Nanoswarm",
    "GameObject_Killjoy_4_BeeSwarm_Damage": "Nanoswarm",
    "Ability_Killjoy_E_TurretAttack": "Turret",
    "Ability_Pandemic_Q_AcidGrenade": "Snake Bite",
    "Ability_Pandemic_4_SmokeGrenade": "Poison Cloud",
    "Ability_Pandemic_X_SmokeSite_New": "Viper's Pit",
    "Projectile_Clay_4_ProjectileSecondary": "Paint Shells",
    "Pawn_Clay_E_Boomba": "Boom Bot",
    "Ability_Clay_Q_Satchel": "Blast Pack",
    "GameObject_Hunter_4_ExplosiveBolt_Explosion_PrototypeBalance": "Shock Bolt",
    "Ability_Nox_BarbedWire": "Razorvine",
    "Ability_Gumshoe_4_TripWire": "Trapwire",
    "Ability_Gumshoe_E_TripWire": "Trapwire",
    "Ability_Breach_4_FusionBlast": "Aftershock",
    "GameObject_Smonk_Q_DecayExplosion": "Meddle",
    "GameObject_Q_BountyHunter_Tether_SphereExpansion": "Seize",
    "Ability_BountyHunter_X_WaveForm": "Nightfall",
    "Pawn_Guide_Q_PossessableScout": "Trailblazer",
    "Ability_Cable_X_FishingHook": "Annihilation",
}
PUBLIC_WEAPONS = set(WEAPONS.values()) | set(ABILITY_PACKAGES.values()) | {"Unarmed", "Bandit"}
DAMAGE_TYPES = {
    "DmgType_ObjectiveBombPlantExplosion": "Spike",
    "DmgType_Smonk_X_SelfDamage": "Not Dead Yet",
    "DmgType_FallDamage": "Fall damage",
}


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
        key = parts[-1].split(".")[-1].removesuffix("_C")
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


def utility(path):
    """Only placed actors. Projectiles and persistent ability items are not zones."""
    leaf = path.rsplit("/", 1)[-1].lower()
    if not leaf.startswith(("zone_", "gameobject_", "patch_", "pawn_")):
        return None
    if any(k in leaf for k in ("smoke", "darkcover", "nebula", "dome")) and "screen" not in leaf:
        return "smoke"
    if any(k in leaf for k in ("wall", "barrier", "toxicscreen", "smokescreen")):
        return "wall"
    if any(k in leaf for k in ("tripwire", "trap", "alarmbot", "cage")):
        return "trap"
    if leaf.startswith("patch_") or any(k in leaf for k in ("molly", "molotov", "nanoswarm", "slowfield")):
        return "ground"
    return None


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
    for state, pawn in export.spawns():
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


def event_groups(export, inventory):
    """Group adjacent selected RPC parameters. A repeated parameter starts a new call."""
    key = None
    payload = {}
    for row, value in export.fields():
        field = row["field_name"]
        if field in ("Owner", "Instigator") and row.get("object_net_guid"):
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
            yield key[0], key[2], key[-1], payload
            payload = {}
        if field == "241":
            value = team_code(row, value)
        key = current
        payload[member] = value
    if payload:
        yield key[0], key[2], key[-1], payload


def snapshot_fields(export, player, t, payload):
    for key, section in payload.items():
        if not key.endswith(".ChangedComponent") or not section:
            continue
        result = payload.get(key.removesuffix("ChangedComponent") + "LifeResult")
        if not finite(result):
            continue
        name, owner = export.registry.get(section, (None, None))
        if name == "HealthDamageSection":
            yield {"t": t, "p": player, "hp": result}
        elif name in ("OverhealDamageSection", "DamageSection_Vampire_Q_BloodArmor"):
            yield {"t": t, "p": player, "overheal": result}
        elif name == "AttachedDamageSection" and "ArmorItem" in export.classes.get(owner, ""):
            yield {"t": t, "p": player, "armor": result}


def armor_changes(entries, pawns, diag, shields=()):
    """A typed inventory slot takes precedence over the item's last known owner."""
    owners, inventory, pools, sections = {}, {}, {}, {}
    bound = set()
    for row in entries:
        if actor := row.get("item_net_guid"):
            section = row["section_net_guid"]
            if sections.setdefault(actor, section) != section:
                sections[actor] = None
    for row in sorted([*shields, *entries], key=lambda row: row["time_ms"]):
        t = row["time_ms"]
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
            if previous and finite(life) and inventory.get(previous) == section:
                yield {"p": previous, "t": t, "armor": life}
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
            change = {"p": player, "t": t, "armorType": kind, "armor": None}
            if kind == "Plasma" and section in pools:
                change["regenPool"] = pools[section]
            yield change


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


def coverage(bundle, export, views):
    events = Counter(e["kind"] for e in bundle["events"])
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
        "ultimate": "fields",
        "patch": "ground_volumes",
        "cells": "cellular_patches",
    }
    layers = {key: "present" for key in totals}
    if len(bundle["tracks"]) < totals["players"]:
        layers["movement"] = "partial"
    totals["loadouts"] = sum(len(r.get("loadouts", ())) for r in bundle["rounds"])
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
        "overheal",
        "armor",
        "armorType",
        "regenPool",
        "credits",
        "weapon",
        "equippedSlot",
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
    totals["actorMotion"] = sum(len(e.get("motion", [])) // 4 for e in bundle["events"])
    layers["actorMotion"] = (
        "present" if totals["actorMotion"] else "empty" if "actor_tracks" in views else "unavailable"
    )
    if any(events[key] for key in ("smoke", "ground", "trap")):
        bundle["provenance"]["notes"].append(
            "Effect lifetimes follow actor opens and closes. Dashed symbols have no recorded radius."
        )
    bundle["provenance"].update(counts=totals, layers=layers)
