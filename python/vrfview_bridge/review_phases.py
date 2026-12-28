"""Validate recorded effect states against their physical receiver, then bind to core events."""

from __future__ import annotations

from collections import defaultdict

from .review_receipts import FAILURES, integer, require, rows
from .review_walls import PREFIX, ROUTES


def _builds(spec):
    return {PREFIX + release for release in spec.split()}


def _asset(path):
    return "/Game/Characters/" + path + "." + path.split("/")[-1] + "_C"


KINDS = {
    "screen": ("wall", next(path for path, rule in ROUTES.items() if rule[0] == "screen")),
    "cloud": ("smoke", _asset("Pandemic/S0/Ability_4/GameObject_Pandemic_4_SmokeZone")),
    "burrowed": ("trap", _asset("Killjoy/S0/Ability_Q/Pawn_Killjoy_Q_StealthAlarmbot")),
}
BUILDS = _builds(
    "11.06 11.07 11.08 11.09 11.10 11.11 12.00 12.01 12.02 12.03 12.04 12.05 12.06 12.07 "
    "12.08 12.09 12.10 12.11 13.00 13.01 13.02 13.04 13.05 13.06 13.08 13.09 13.10 13.11 china-13.11"
)
BURROWED = _builds("11.06 11.08 11.09 11.10 12.00 12.08 12.09 13.01 13.02 13.04 13.05 13.10 13.11")


def _stamp(role, row, on):
    t, packet, index = integer(row["t"]), integer(row["packet"]), integer(row["row"])
    if role == "screen":
        require(integer(row["component"]) > 0 and integer(row["pair"]) > index)
    if role == "cloud" and not on:
        require(integer(row["stop"]) > index)
    return t, packet, on, index


def _checked(c, report):
    require(c.build in BUILDS)
    c.lose("Rejected", integer(report["refused"]))
    c.lose("NoLink", integer(report["unmatched"]))
    result = defaultdict(list)
    writes = {}
    prior = -1
    for receipt in rows(report["receipts"]):
        actor, opening = integer(receipt["actor"]), integer(receipt["opening"])
        channel, role = integer(receipt["channel"]), receipt["signal"]
        require(role in KINDS)
        if role == "burrowed" and c.build not in BURROWED:
            c.lose("Unsupported")
            continue
        first = _stamp(role, receipt["start"], True)
        t, packet, _, index = first
        require(index > prior)
        prior = index
        last = None
        if receipt["end"] is not None:
            last = _stamp(role, receipt["end"], False)
            require(t < last[0] and packet <= last[1] and index < last[3])
            if role == "screen":
                require(receipt["start"]["pair"] < last[3])
                require(receipt["start"]["component"] == receipt["end"]["component"])
        round_, life = c.segment(t), c.life(actor, t, packet)
        if (
            not round_
            or not life
            or life.opening != opening
            or life.row.get("class_path") != KINDS[role][1]
            or life.row.get("channel_index") != channel
        ):
            c.lose("NoLink")
            continue
        if role == "screen":
            if opening not in writes:
                writes[opening] = set(c.bindings.values(life, "WallActivated")) if c.bindings else set()
            if first not in writes[opening] or last and last not in writes[opening]:
                c.lose("Conflict")
                continue
        window = {"signal": role, "t": t}
        if last and last[0] <= round_["end"] and c.life(actor, *last[:2]) is life:
            window["end"] = last[0]
        else:
            c.lose("NoLink")
        spans = result[actor, opening]
        if spans:
            require(spans[-1]["t"] < t)
            if "end" not in spans[-1]:
                # A censored start has no implied end at a later observation.
                spans.pop()
                c.lose("NoLink")
            elif spans[-1]["end"] > t:
                raise ValueError("Overlapping effect states")
        spans.append(window)
    return result


def collect_phases(c):
    """A rejected typed source cannot fall back to weaker, unpaired screen flags."""
    report = c.reports.get("effect_phases")
    status = c.provenance.get("extractors", {}).get("effect_phases", {}).get("status")
    if report is None and status in (None, "missing"):
        return
    c.loss.clear()
    try:
        require(report is not None and status in (None, "ok"))
        c.phases = _checked(c, report)
    except FAILURES:
        c.phases = {}
        c.lose()
    c.phase_loss = c.loss.copy()


def windows(c):
    if c.phases is None:
        return _screen_flags(c)
    c.loss.update(c.phase_loss)
    if not c.phases and any(c.phase_loss.values()):
        return None
    output = []
    for (actor, opening), signals in c.phases.items():
        for signal in signals:
            t, role = signal["t"], signal["signal"]
            kind, path = KINDS[role]
            matches = []
            for event, source in c.core.effects.placed.get(actor, ()):
                start = event["t"]
                if (
                    id(event) in c.events
                    and event["kind"] == kind
                    and path == source
                    and start <= t
                    and (role != "screen" or start == t)
                    and (event.get("end") is None or t < event["end"])
                    and (actor, start) not in c.core.effects.ambiguous
                    and c.segment(start) is c.segment(t)
                    and (life := c.life(actor, start))
                    and life.opening == opening
                ):
                    matches.append(event)
            if len(matches) != 1:
                c.lose("Ambiguous" if matches else "NoLink")
                continue
            event = matches[0]
            row = {"event": c.events[id(event)], **signal}
            if "end" in row and "end" in event and row["end"] > event["end"]:
                del row["end"]
                c.lose("Conflict")
            output.append(row)
    return sorted(output, key=lambda item: (item["t"], item["event"]))


def _screen_flags(c):
    output = []
    for path in c.review.get("wallPaths", ()):
        for active in path.get("active", ()):
            same = [i for i in path.get("baseEvents", ()) if c.data["events"][i]["t"] == active["t"]]
            if len(same) != 1:
                c.lose("NoLink")
                continue
            row = {"event": same[0], **active}
            if "end" not in active:
                c.lose("NoLink")
            output.append(row)
    # Wall writes describe only this screen route. Do not treat other actor lifetimes as activation.
    if not output:
        return None
    c.lose("Unsupported")
    return sorted(output, key=lambda item: (item["t"], item["event"]))
