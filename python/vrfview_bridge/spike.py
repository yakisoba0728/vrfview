"""Spike ownership, interaction windows and observed bomb properties."""

from __future__ import annotations

from itertools import pairwise

from .observations import agent, class_name, coords, item, xyz
from .source import finite, timestamp

OUTCOMES = {"planted", "cancelled", "superseded", "open_at_end", "completed", "bomb_closed"}


def site_name(n):
    return "ABC"[n] if type(n) is int and 0 <= n < 3 else None


def observed_site(reports, decoded, diag):
    """Only a decoded plant may omit the default site enum."""
    names = {name for name in reports if name is not None}
    if len(names) > 1:
        diag["conflictingPlantSite"] += 1
        return None
    if names:
        return names.pop()
    if not reports and decoded:
        diag["omittedPlantSite"] += 1
        return "A"
    diag["unknownPlantSite"] += 1
    return None


class SpikeLog:
    def __init__(self, actors, views, players, pawns):
        self.actors, self.diag = actors, actors.diag
        self.views, self.players, self.pawns = views, players, pawns
        self.calls = {"plant": [], "defuse": []}
        self.sites, self.attempts, self.owners = [], [], []
        self.open = {}

    def observe(self, t, actor, component, name, values, events):
        value = values.get("")
        cls = class_name(self.actors.classes.get(actor))
        key = actor, component
        if name == "BombPlantedRPC":
            if "" in values or "PlantSite" in values:
                self.sites.append((t, site_name(values.get("PlantSite"))))
            self.calls["plant"].append(
                (t, values.get("BombPlanter"), xyz(values.get("PlantLocation"), self.diag))
            )
            self._close(key, t, "planted")
        elif name == "BombDefusedRPC":
            self.calls["defuse"].append((t, values.get("DefusingCharacter"), None))
        elif name == "BombPlantStartRPC" and "spike_interactions" not in self.views:
            self._close(key, t, "superseded")
            event = self.open[key] = {"kind": "planting", "t": t}
            self.attempts.append((event, values.get("Planter")))
        elif name == "BombPlantCancelRPC":
            self._close(key, t, "cancelled")
        elif name == "Owner" and cls == "BombEquippable" and "spike_carrier" not in self.views:
            self.owners.append((t, self.actors.end(actor, t), value, None))
        elif cls == "TimedBomb":
            if name == "PlantedAtSite":
                self.sites.append((t, site_name(value)))
            elif name == "CurrentDefuser" and timestamp(value) and "spike_interactions" not in self.views:
                self.attempts.append(({"t": t, "kind": "defusing", "active": bool(value)}, value))
            elif name == "CurrentDefuseSection" and type(value) is int and value in (1, 2):
                events.append({"t": t, "kind": "progress", "section": value})
            elif name in ("TimeRemainingToExplode", "DefuseProgress") and finite(value) and value >= 0:
                events.append(
                    {"t": t, "kind": "fuse" if name.startswith("Time") else "progress", "seconds": value}
                )

    def _close(self, key, t, outcome):
        event = self.open.pop(key, None)
        if event and event["t"] <= t:
            event.update(end=t, outcome=outcome)

    def _operator(self, guid, t):
        if guid in self.pawns:
            return {"p": self.pawns[guid]}
        life = self.actors.current(guid, t)
        path = life and life.row.get("class_path")
        if class_name(path) != "Pawn_Aggrobot_SeekerNade" or agent(path) != "AggroBot":
            return {}
        # Do not credit an Instigator first written after the interaction.
        player = self.actors.caster(guid, t, t + 1, self.pawns)
        if player and self.players[player - 1]["agent"] != "AggroBot":
            player = None
        return item(p=player, viaProxy="Wingman")

    def _carrier(self, t, end, owner, report):
        kind = report and report["holder_kind"]
        loose = class_name(self.actors.classes.get(owner)) in {
            "EquippableGroundPickup",
            "EquippablePickupProjectile",
            "GroundPickup",
            "PickupProjectile",
        }
        if kind == "loose" or not report and loose:
            return item(t=t, end=end, kind="drop", **self.actors.dropped(owner, t, end))
        operator = self._operator(owner, t)
        if report and (
            kind not in ("player", "proxy")
            or self.pawns.get(report["carrier_pawn_guid"]) != operator.get("p")
        ):
            operator = {}
        if not operator:
            if owner:
                self.diag["unresolvedCarrier"] += 1
            return {"t": t}
        moving = self.actors.dropped(owner, t, end) if "viaProxy" in operator else {}
        return item(t=t, end=end, kind="carry", **operator, **moving)

    def enrich(self, events):
        for row in self.views.get("spike_interactions", ()):
            start, end = row["start_time_ms"], row["end_time_ms"]
            if not timestamp(start) or (end is not None and (not timestamp(end) or end < start)):
                self.diag["unplacedAttempts"] += 1
                continue
            plant = row["kind"] == "plant"
            outcome = row["outcome"]
            section = row.get("section_at_start")
            event = item(
                t=start,
                end=end,
                kind="planting" if plant else "defusing",
                section=1 if not plant and type(section) is int and section == 1 else None,
                outcome=outcome if outcome in OUTCOMES else None,
            )
            self.attempts.append((event, row["planter_net_guid" if plant else "defuser_net_guid"]))
        for event, guid in self.attempts:
            event.update(self._operator(guid, event["t"]))
            events.append(event)
        for row in self.views.get("spike_carrier", ()):
            self.owners.append((row["from_ms"], row["to_ms"], row["owner_net_guid"], row))
        carriers = [self._carrier(*owner) for owner in sorted(self.owners, key=lambda v: v[0])]
        for a, b in pairwise(carriers):
            a["end"] = min(a.get("end", b["t"]), b["t"])
        events.extend(e for e in carriers if e.get("kind") and e.get("end") != e["t"])

    def annotate(self, event, segment, checked):
        kind, t = event["kind"], event["t"]
        if kind not in self.calls:
            return
        start, end = segment["start"], segment["end"]
        calls = [(time, guid, at) for time, guid, at in self.calls[kind] if start <= time < end]
        near = [call for call in calls if abs(call[0] - t) <= 50]
        time, guid, at = near[0] if len(near) == 1 else calls[0] if len(calls) == 1 else (t, None, None)
        if kind == "plant":
            if checked and checked["plant_ms"] == t:
                at = coords(checked, "plant", self.diag) or at
                guid = checked["planter_guid"] or guid
                site = site_name(checked["plant_site"])
            else:
                reports = [site for ms, site in self.sites if start <= ms < end]
                site = observed_site(reports, at is not None and bool(guid), self.diag)
            event.update(item(at=at, site=site))
        elif checked:
            guid = checked["defuser_guid"] or guid
        event.update(self._operator(guid, time))
