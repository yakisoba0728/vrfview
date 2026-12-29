"""Public spatial observations from isolated main-stream receipts, independent of core motion."""

from __future__ import annotations

from math import atan2, degrees, hypot

from .review_receipts import MAX_PIECE, MAX_SAMPLES, integer, require, rows
from .source import finite

# Conservative continuity ceiling, as for the bridge's existing projectile observations.
MAX_GAP_MS = 150


def _point(point):
    require(type(point) is list and len(point) == 3 and all(map(finite, point)))
    return point.copy()


def _player(c, row, t, packet):
    body = integer(row["body"])
    require(body > 0)
    if "player" in row:
        p = c.player(row["player"])
        if p and p == c.body(body) and c.life(body, t, packet) and c.life(row["player"], t, packet):
            return p
    c.lose("NoLink")
    return None


def _ordered(records):
    previous = stamp = packet = -1
    for row in records:
        index, t, at = integer(row["row"]), integer(row["t"]), integer(row["packet"])
        require(index > previous and t >= stamp and at >= packet)
        previous, stamp, packet = index, t, at
        yield row, t, at


def _receipts(c, name):
    data = c.reports[name]
    c.lose("Rejected", integer(data["refused"]))
    c.lose("NoLink", integer(data["unmatched"]))
    return rows(data["receipts"], c.remaining)


def alarms(c):
    records = _receipts(c, "combat_evidence")
    output, targets = [], 0
    for row, t, packet in _ordered(records):
        if not c.segment(t):
            c.lose("NoLink")
            continue
        item = {"t": t}
        if caller := _player(c, row, t, packet):
            item["caller"] = caller
        if "targets" in row:
            sightings = rows(row["targets"], 5)
            targets += len(sightings)
            require(sightings and targets <= c.spatial and len(records) + targets <= c.remaining)
            seen = set()
            item["targets"] = []
            for entry in sightings:
                require(entry["body"] not in seen)
                seen.add(entry["body"])
                target = {"at": _point(entry["at"])}
                if p := _player(c, entry, t, packet):
                    target["p"] = p
                item["targets"].append(target)
        output.append(item)
    return output


def snapshots(c):
    data = c.reports["last_seen"]
    require(data["build"] == c.build and data["mainOnly"] is True)
    records = _receipts(c, "last_seen")
    require(len(records) <= c.spatial)
    output = []
    for row, t, packet in _ordered(records):
        require(integer(row["facingRow"]) == row["row"] + 1)
        x, y, z = _point(row["facing"])
        require(abs(z) <= 0.0001 and abs(hypot(x, y) - 1) <= 0.0001)
        if not c.segment(t):
            c.lose("NoLink")
            continue
        yaw = degrees(atan2(y, x)) % 360
        # A tiny negative angle can round up to the excluded endpoint.
        item = {"t": t, "at": _point(row["at"]), "yaw": 0 if yaw == 360 else yaw}
        if p := _player(c, row, t, packet):
            item["p"] = p
        output.append(item)
    return output


def _generation(c, row, t, packet):
    life = c.life(row["actor"], t, packet)
    if (
        life
        and life.opening == integer(row["opening"])
        and life.row["channel_index"] == integer(row["channel"])
        and c.segment(t)
    ):
        return life.opening
    c.lose("NoLink")
    return None


def forecasts(c):
    records = _receipts(c, "projectile_contacts")
    output, objects, total = [], {}, 0
    for row, t, packet in _ordered(records):
        generation = _generation(c, row, t, packet)
        if generation is None:
            continue
        points = row["path"]
        require(type(points) is list and 1 <= len(points) <= MAX_PIECE)
        total += len(points)
        require(total <= c.spatial and len(records) + total <= c.remaining)
        path = []
        for offset, location, velocity in points:
            require(finite(offset) and (offset > path[-1]["elapsedSeconds"] if path else offset == 0))
            _point(velocity)
            path.append({"elapsedSeconds": offset, "at": _point(location)})
        ordinal = objects.setdefault(generation, len(objects) + 1)
        output.append({"t": t, "object": ordinal, "path": path})
    return output


def runs(c):
    data = c.reports["projectile_contacts"]
    c.lose("Rejected", integer(data["rejected"]))
    # Disjoint ordinals. A prediction alone never proves a measured flight.
    base = len(c.review.get("forecasts", ()))
    active, output = {}, []
    previous = stamp = packet = -1
    total = 0
    for row in rows(data["motion"], MAX_SAMPLES):
        actor, index = integer(row["actor"]), integer(row["row"])
        require(index > previous)
        previous = index
        prior = active.pop(actor, None)
        if "boundary" in row:
            require(row["boundary"] is True and row.keys() == {"actor", "row", "boundary"})
            continue
        t, at = integer(row["t"]), integer(row["packet"])
        require(t >= stamp and at >= packet)
        stamp, packet = t, at
        generation = _generation(c, row, t, at)
        if generation is None:
            continue
        total += 1
        require(total <= c.spatial)
        if (
            prior
            and prior[0] == generation
            and 0 < t - prior[1]["samples"][-1][0] <= MAX_GAP_MS
            and c.segment(prior[1]["t"]) is c.segment(t)
        ):
            run = prior[1]
        else:
            require(len(output) < c.remaining)
            run = {"t": t, "object": base + len(output) + 1, "samples": []}
            output.append(run)
        require(len(run["samples"]) < MAX_PIECE)
        run["samples"].append([t, *_point(row["at"])])
        if any(_point(row["velocity"])):
            active[actor] = generation, run
    return output
