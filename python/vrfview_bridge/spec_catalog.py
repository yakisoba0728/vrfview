"""Exact actor identities and offline public comparisons. No replay-supplied catalog.

An identity is independent of patch or mode. A comparison requires both, plus
the reviewed phase (the row's purpose). No comparison is replay evidence.
"""

from __future__ import annotations

import re
from math import dist, isclose
from types import MappingProxyType

from .source import CLASSES, MAX_SAFE, finite

_PREFIX = "++Ares-Core+release-"
_SLOTS = {name: slot for slot, _, name in CLASSES["abilitySlots"]}
_PURPOSES = {
    "smoke": {"smoke", "fuelSmoke"},
    "ground": {"damage", "damageMax", "slow"},
    "trap": {"search", "detect", "trigger"},
    "wall": {"thickness", "piece", "pathCap", "wallGap", "waveSpan", "armCap", "divide"},
}
_FIELDS = {
    "radiusCm",
    "innerRadiusCm",
    "widthCm",
    "lengthCm",
    "minLengthCm",
    "maxLengthCm",
    "heightCm",
    "separationCm",
    "spanCm",
    "windupMs",
    "activeDurationMs",
    "fadeMs",
    "durationMs",
}
_METADATA = {
    "classKey",
    "buildRange",
    "sourceKind",
    "source",
    "fieldSources",
    "render",
    "purpose",
    "partKey",
    "durationBasis",
    "fadeRelation",
}


def _require(condition):
    if not condition:
        raise ValueError("Invalid local reference catalog")


def _validate(row, kind, sources):
    purpose = row["purpose"]
    _require(purpose in _PURPOSES[kind] and row["sourceKind"] == "reference")
    _require(row["source"] in sources and row.keys() <= _METADATA | _FIELDS)
    fields = row.keys() & _FIELDS
    _require(fields)
    if purpose == "fuelSmoke":
        _require(fields == {"radiusCm"})
    if "radiusCm" in fields:
        _require(purpose in {"smoke", "fuelSmoke", "damage", "search", "detect", "damageMax"})
    if "widthCm" in fields:
        _require(purpose in {"thickness", "piece"})
    if purpose == "trigger":
        _require(fields == {"windupMs"})
    for field in fields:
        value = row[field]
        minimum = 0 if field in ("windupMs", "fadeMs") else 1
        _require(type(value) is int and minimum <= value <= MAX_SAFE)
    for field, source in row.get("fieldSources", {}).items():
        _require(field in fields and source in sources)
    if "innerRadiusCm" in fields:
        _require(row["innerRadiusCm"] < row.get("radiusCm", 0))
    if "minLengthCm" in fields:
        _require(row["minLengthCm"] <= row.get("maxLengthCm", 0))
    if "durationMs" in fields or "durationBasis" in row:
        _require("durationMs" in fields and row.get("durationBasis") in ("nominal", "inclusive"))
    if "fadeMs" in fields or "fadeRelation" in row:
        _require("fadeMs" in fields and row.get("fadeRelation") in ("included", "after", "overlap"))
        if row["fadeRelation"] == "included":
            _require(row["fadeMs"] <= row.get("durationMs", -1))
    # A maximum (notably Mosh Pit) can never become a drawable circle.
    draw = "detail"
    if "radiusCm" in fields and purpose in {"smoke", "fuelSmoke", "damage", "search", "detect"}:
        draw = "radius"
    if purpose == "thickness":
        _require({"widthCm", "minLengthCm", "maxLengthCm"} <= fields)
        draw = "band"
    if purpose == "piece":
        _require(row.get("partKey") == "piece" and {"lengthCm", "widthCm"} <= fields)
        draw = "segment"
    _require(row["render"] == draw and ("partKey" in row) == (draw == "segment"))


def _index(catalog):
    _require(type(catalog["schemaVersion"]) is int and catalog["schemaVersion"] == 1)
    _require(catalog["status"] == "reviewed")
    _require(catalog["track"] == "global" and catalog["rules"] == "pc-standard")
    builds = catalog["builds"]
    _require(sorted(set(builds)) == builds and all(re.fullmatch(r"[0-9]{2}\.[0-9]{2}", b) for b in builds))
    paths, bindings, rows = {}, {}, {}
    packages = set()
    for key, binding in catalog["classKeys"].items():
        agent, folders, package, slot, kind, *export = binding
        _require(re.fullmatch("[a-z][A-Za-z0-9]{0,23}", key) and len(export) <= 1)
        _require(kind in _PURPOSES if key != "piece" else kind == "section")
        _require(slot in _SLOTS and isinstance(folders, list) and folders)
        _require(all(re.fullmatch("[A-Za-z0-9_]+", s) for s in (agent, *folders, package, *export)))
        base = "/".join(("/Game/Characters", agent, "S0", *folders, package))
        path = base + "." + (export[0] if export else package) + "_C"
        _require(base not in packages and len(path) <= 512)
        if key not in {"screen", "piece"}:
            _require(CLASSES["placements"].get(package, [])[:3] == [agent, kind, _SLOTS[slot]])
        packages.add(base)
        paths[path] = key
        bindings[key] = (agent, _SLOTS[slot], kind)
    for row in catalog["rows"]:
        key = row["classKey"]
        _require(key in bindings and key != "piece" and row.get("partKey", key) in bindings)
        _validate(row, bindings[key][2], catalog["sources"])
        first, last = map(builds.index, row["buildRange"])
        _require(first <= last)
        data = dict(row, buildRange=tuple(row["buildRange"]))
        if "fieldSources" in data:
            data["fieldSources"] = MappingProxyType(dict(data["fieldSources"]))
        frozen = MappingProxyType(data)
        for build in builds[first : last + 1]:
            _require((key, build) not in rows)
            rows[key, build] = frozen
    _require(set(bindings) == {key for key, _ in rows} | {"piece"})
    return tuple(map(MappingProxyType, (paths, bindings, rows)))


_PATHS, _BINDINGS, _ROWS = _index(CLASSES["reference"])


def class_key(class_path: str) -> str | None:
    """Match a complete exported class, including component-only identities."""
    if isinstance(class_path, str) and len(class_path) <= 512:
        return _PATHS.get(class_path)
    return None


def matches_event(key, event, caster_agent=None):
    if not isinstance(key, str) or len(key) > 24 or key == "piece" or key not in _BINDINGS:
        return False
    agent, slot, kind = _BINDINGS[key]
    return (
        event.get("kind") == kind
        and type(event.get("slot")) is int
        and event["slot"] == slot
        and event.get("effectAgent", agent) == agent
        and (caster_agent == agent or caster_agent is None and "p" not in event)
    )


def resolve_spec(identity: str, build: str, *, region: str, ruleset: str, phase: str):
    """Look up a class path or stable token within the explicitly selected baseline."""
    if region != "global" or ruleset != "pc-standard" or not isinstance(build, str) or len(build) > 32:
        return None
    if not isinstance(identity, str) or len(identity) > 512:
        return None
    key = class_key(identity) or identity
    row = _ROWS.get((key, build.removeprefix(_PREFIX)))
    return row if row and row["purpose"] == phase else None


def _span(points):
    if not isinstance(points, list) or len(points) != 2:
        return 0
    if not all(isinstance(pt, list) and len(pt) == 2 and all(finite(x) for x in pt) for pt in points):
        return 0
    return dist(*points)


def resolve_event(event, build, *, region, ruleset, phase, caster_agent=None):
    """Compare a keyed root only. Leave observed dimensions and all clocks untouched."""
    key = event.get("specKey")
    if "emptyPatch" in event or not matches_event(key, event, caster_agent):
        return None
    row = resolve_spec(key, build, region=region, ruleset=ruleset, phase=phase)
    if not row or "radiusCm" in row and ("radius" in event or "points" in event):
        return None
    if row["render"] == "band" and not row["minLengthCm"] <= _span(event.get("points")) <= row["maxLengthCm"]:
        return None
    if row["render"] == "segment":
        parts = event.get("segments")
        if not isinstance(parts, list) or not parts or len(parts) > 4 or event.get("estimate") is not True:
            return None
        if not all(
            isinstance(part, dict) and isclose(_span(part.get("points")), row["lengthCm"]) for part in parts
        ):
            return None
    return row
