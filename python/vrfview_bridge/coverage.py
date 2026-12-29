from __future__ import annotations

from collections import Counter

from .observations import tag_table
from .source import CLASSES

INTERVALS = {"smoke", "ground", "wall", "trap", "blind", "patch", "cells", "planting", "defusing"}
RADIAL = {"smoke", "ground", "trap"}


def coverage(bundle, export, views, direct_resets=()):
    events = Counter()
    partial = set()
    for event in bundle["events"]:
        mode = event.get("targeting")
        if mode == "cursor":
            events["mapCursor"] += 1 + len(event.get("motion", ())) // 4
        elif mode:
            events["mapClicks"] += 1
        else:
            events["actorMotion"] += len(event.get("motion", ())) // 4
            if event.get("projectile"):
                events["projectiles"] += 1
                continue
            kind = "summon" if event.get("summon") else event["kind"]
            events[kind] += 1
            if kind == "kill" and event.get("target"):
                events["identifiedDeaths"] += 1
            if kind == "revive" and (not event.get("p") or not event.get("caster")):
                partial.add(kind)
            if (kind in INTERVALS and "end" not in event) or (kind in RADIAL and "radius" not in event):
                partial.add(kind)
    snapshots = Counter(
        k for s in bundle["states"] for k, v in s.items() if k not in ("p", "t") and v is not None
    )
    totals = {
        "movement": sum(len(t["samples"]) // 6 for t in bundle["tracks"]),
        "rounds": len(bundle["rounds"]),
        "players": len(bundle["players"]),
        "teams": sum(p["team"] is not None for p in bundle["players"]),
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
    if (
        export.diag.get("conflictingResults")
        or export.diag.get("rejectedResults")
        or any(
            r.get("live") is None or r.get("winner") and not (r.get("attack") and r.get("result"))
            for r in bundle["rounds"]
        )
    ):
        layers["rounds"] = "partial"
    for origin, names in CLASSES["layerSources"].items():
        missing = "empty" if origin in views or origin in export.tables else "unavailable"
        for name in names:
            totals[name] = events[name]
            layers[name] = "partial" if name in partial else "present" if events[name] else missing
    totals["identifiedDeaths"] = events["identifiedDeaths"]
    if events["projectiles"]:
        # Keep ability counts about casts. The viewer already localizes this
        # diagnostic separately and actorMotion includes each retained sample.
        export.diag["projectiles"] = events["projectiles"]
    if totals["identifiedDeaths"] < totals["kill"]:
        layers["kill"] = "partial"
    layers["identifiedDeaths"] = layers["kill"]
    for key in CLASSES["stateKeys"]:
        totals[key] = snapshots[key]
        layers[key] = "present" if snapshots[key] else "unavailable"
    if totals["armorType"]:
        bundle["provenance"]["notes"].append(
            "Armor ownership is independent of section life. A new item clears an older balance."
        )
    if not tag_table(export.manifest) and "firing" not in views and not totals["shot"]:
        layers["shot"] = "unavailable"
    if export.diag.get("offMapCursor") and totals["mapCursor"]:
        layers["mapCursor"] = "partial"
    if export.diag.get("unverifiedFragment"):
        layers["patch"] = "partial" if totals["patch"] else "unavailable"
    if any(events[key] for key in RADIAL):
        bundle["provenance"]["notes"].append(
            "Intervals follow observed activations or actor lifetimes. Reference radii are approximate."
        )
    bundle["provenance"].update(counts=totals, layers=layers)
