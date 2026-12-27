from __future__ import annotations

from collections import Counter

from .observations import tag_table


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
    if export.diag.get("ambiguousPawns"):
        layers["players"] = "partial"
    totals["loadouts"] = sum(len(r.get("loadouts", ())) for r in bundle["rounds"])
    totals["respawnPoses"], layers["respawnPoses"] = 0, "unavailable"
    if "lives" in views or direct_resets:
        totals["respawnPoses"] = sum(bool(row.get("projected")) for row in views.get("lives", direct_resets))
        layers["respawnPoses"] = (
            "partial" if "lives" not in views else "present" if totals["respawnPoses"] else "empty"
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
    if any(r.get("live") is None for r in bundle["rounds"]):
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
    totals["identifiedDeaths"] = sum(e["kind"] == "kill" and bool(e.get("target")) for e in bundle["events"])
    if totals["identifiedDeaths"] < totals["kill"]:
        layers["kill"] = "partial"
    layers["identifiedDeaths"] = layers["kill"]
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
        "ultReady",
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
    if export.diag.get("unverifiedFragment"):
        layers["patch"] = "partial" if totals["patch"] else "unavailable"
    layers["actorMotion"] = (
        "present" if totals["actorMotion"] else "empty" if "actor_tracks" in views else "unavailable"
    )
    if any(events[key] for key in ("smoke", "ground", "trap")):
        bundle["provenance"]["notes"].append(
            "Intervals follow observed activations or actor lifetimes. Reference radii are approximate."
        )
    bundle["provenance"].update(counts=totals, layers=layers)
