"""Measured transforms only. Neither old estimated paths nor actor close times prove deployment."""

from __future__ import annotations

from math import hypot

from .review_receipts import MAX_PIECE, MAX_SAMPLES, integer, require, rows
from .source import finite

PREFIX = "++Ares-Core+release-"


def _route(package, name, function, versions):
    path = f"/Game/Characters/{package}.{package.rsplit('/', 1)[-1]}_C"
    return path, (name, "MulticastAdd" + function, {PREFIX + v for v in versions.split()})


# The four measured transform declarations in the schema-1 wall tool have different build coverage.
ROUTES = dict(
    (
        _route(
            "Sprinter/S0/Ability_4/GameObject_Sprinter_4_Tunnel",
            "tunnel",
            "TunnelPoint",
            "11.07 12.01 12.02 12.03 12.05 12.06 12.07 13.01 13.02 13.04 13.05 13.06 13.08 13.10 13.11 china-13.11",
        ),
        _route(
            "Mage/S0/Ability_Q/GameObject_Mage_Q_WallManager",
            "anchor",
            "Anchor",
            "12.00 13.01 13.02 13.04 13.05 13.10 13.11 china-13.11",
        ),
        _route(
            "Phoenix/S0/Ability_Q/Production/GameObject_Phoenix_Q_FlameWallManager_Production",
            "flame",
            "SmokeScreenPoint",
            "11.07 11.08 11.09 11.10 11.11 12.00 12.01 12.02 12.03 12.04 12.05 12.08 "
            "12.09 13.01 13.02 13.04 13.05 13.06 13.08 13.09 13.10 13.11 china-13.11",
        ),
        _route(
            "Pandemic/S0/Ability_E/GameObject_Pandemic_E_SmokeScreenManager",
            "screen",
            "SmokeScreenPoint",
            "11.09 12.00 12.06 12.09 13.01 13.02 13.04 13.05 13.10 13.11 china-13.11",
        ),
    )
)


def vector(value):
    require(type(value) is list and len(value) == 3 and all(finite(x) for x in value))
    return value


def _vertex(row, route, function):
    first, last = integer(row["first_row_ordinal"]), integer(row["last_row_ordinal"])
    require(last - first == (5 if route == "screen" else 2) and row["function"] == function)
    rotation = vector(row["rotation_xyz"])
    require(rotation[:2] == [0, 0] and hypot(*rotation) <= 1 and vector(row["scale"]) == [1, 1, 1])
    if route == "screen":
        tail = row["projectile"]
        require(type(tail["class_confirmed"]) is bool and finite(tail["valve_distance"]))
        integer(tail["net_guid"])
        vector(tail["location"])
    else:
        require(row["projectile"] is None)
    return [integer(row["time_ms"]), *vector(row["translation"])]


def _activation(c, actor, life, start, round_):
    if c.phases is not None:
        result = []
        for span in c.phases.get((actor, life.opening), ()):
            if span["signal"] == "screen" and span["t"] >= start and c.segment(span["t"]) is round_:
                result.append({k: v for k, v in span.items() if k != "signal"})
        if not result and c.bindings and c.bindings.values(life, "WallActivated"):
            c.lose("NoLink")
        return result
    on = None
    intervals = []
    if not c.bindings:
        c.lose("NoLink")
        return []
    for t, _, enabled, _ in c.bindings.values(life, "WallActivated"):
        if t < start or not life.contains(t) or c.segment(t) is not round_:
            continue
        if enabled is True and on is None:
            on = t
        elif enabled is False and on is not None:
            if t <= on:
                c.lose("Conflict")
                return []
            intervals.append({"t": on, "end": t})
            on = None
    if on is not None:
        intervals.append({"t": on})
    return intervals


def paths(c):
    data = c.reports["wall_paths"]
    if not any(c.build in rule[2] for rule in ROUTES.values()):
        c.lose("Unsupported")
        return None
    points = rows(data["points"], MAX_SAMPLES)
    rejected = rows(data["rejected"], MAX_SAMPLES)
    c.lose(n=len(rejected))
    by_life, previous, actors = {}, {}, set()
    ordinal = -1
    for row in points:
        first, last = integer(row["first_row_ordinal"]), integer(row["last_row_ordinal"])
        require(ordinal < first <= last)
        ordinal = last
        guid, packet = integer(row["actor_net_guid"]), integer(row["packet_id"])
        actors.add(guid)
        path = row["class_path"]
        if path not in ROUTES or c.build not in ROUTES[path][2]:
            previous.pop(guid, None)
            c.lose("Unsupported")
            continue
        route, function, _ = ROUTES[path]
        point = _vertex(row, route, function)
        t = point[0]
        round_, life = c.segment(t), c.life(guid, t, packet)
        if (
            not round_
            or not life
            or life.row.get("class_path") != path
            or (life.row.get("channel_index") != integer(row["channel_index"]))
        ):
            previous.pop(guid, None)
            c.lose("NoLink")
            continue
        key = (guid, life.opening, round_["number"])
        if key not in by_life:
            by_life[key] = ({"route": route, "pieces": []}, life, round_)
        deployment = by_life[key][0]
        link = row["previous_row_ordinal"]
        prior = previous.get(guid)
        if prior:
            require(prior[2] <= t and prior[3] <= packet)
        if link is not None:
            require(integer(link) < first)
        if not prior or prior[:2] != (key, link):
            if link is not None:
                c.lose("NoLink")
            deployment["pieces"].append([])
        piece = deployment["pieces"][-1]
        require(len(piece) < MAX_PIECE)
        piece.append(point)
        previous[guid] = (key, first, t, packet)
    require(integer(data["counts"]["actors"]) == len(actors))
    output, claimed = [], set()
    for (guid, _, _), (row, life, round_) in by_life.items():
        start = row["pieces"][0][0][0]
        links = []
        for event, path in c.core.effects.placed.get(guid, ()):
            i = c.events.get(id(event))
            if (
                i is not None
                and event["kind"] == "wall"
                and path == life.row["class_path"]
                and c.segment(event["t"]) is round_
                and c.life(guid, event["t"]) is life
            ):
                require(i not in claimed)
                claimed.add(i)
                links.append(i)
        if links:
            row["baseEvents"] = sorted(links)
        if row["route"] == "screen" and (active := _activation(c, guid, life, start, round_)):
            row["active"] = active
        output.append(row)
    return sorted(output, key=lambda row: row["pieces"][0][0][0])
