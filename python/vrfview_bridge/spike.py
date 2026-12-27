from __future__ import annotations

from collections import defaultdict

from .observations import FieldOrder, agent, class_name, coords, item, xyz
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
        self.bombs = defaultdict(list)

    def observe(self, t, actor, component, name, values, events, order=None):
        order = order or FieldOrder()
        value = values.get("")
        life = self.actors.current(actor, t, order.packet)
        cls = class_name(life.row.get("class_path")) if life else None
        key = actor, component
        if name == "BombPlantedRPC":
            if "" in values or "PlantSite" in values:
                self.sites.append((t, site_name(values.get("PlantSite"))))
            complete = bool(
                actor
                and component
                and timestamp(order.packet)
                and timestamp(order.channel)
                and order.ordinal is not None
                and list(values) == ["PlantLocation", "BombPlanter"]
                and (not order.group or order.group.endswith("Comp_BombEvents_C_ClassNetCache"))
            )
            self.calls["plant"].append(
                (t, values.get("BombPlanter"), xyz(values.get("PlantLocation"), self.diag), complete)
            )
            self._close(key, t, "planted")
        elif name == "BombDefusedRPC":
            self.calls["defuse"].append((t, values.get("DefusingCharacter"), None, False))
        elif name == "BombPlantStartRPC" and "spike_interactions" not in self.views:
            self._close(key, t, "superseded")
            event = self.open[key] = {"kind": "planting", "t": t}
            self.attempts.append((event, values.get("Planter")))
        elif name == "BombPlantCancelRPC":
            self._close(key, t, "cancelled")
        elif name == "Owner" and cls == "BombEquippable" and "spike_carrier" not in self.views:
            self.owners.append((t, self.actors.end(actor, t), value, None))
        elif cls == "TimedBomb":
            if (
                "spike_interactions" not in self.views
                and name in ("BombDefuseState", "CurrentDefuser", "CurrentDefuseSection")
                and timestamp(value)
            ):
                life = self.actors.current(actor, t)
                self.bombs[actor, life.start if life else None].append((t, name, value))
            if name == "PlantedAtSite":
                self.sites.append((t, site_name(value)))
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

    def _defuses(self):
        for (actor, start), writes in self.bombs.items():
            typed = any(name == "BombDefuseState" and value in (0, 1, 2) for _, name, value in writes)
            # CurrentDefuser can follow the start in the same update.
            operators = defaultdict(set)
            for t, name, value in writes:
                if name == "CurrentDefuser" and value:
                    operators[t].add(value)
            key = ("defuse", actor, start)
            section = None
            for t, name, value in writes:
                if name == "CurrentDefuseSection":
                    section = 1 if value == 1 else None
                    continue
                if typed and name != "BombDefuseState":
                    continue
                state = value if typed else int(bool(value))
                if state == 1:
                    self._close(key, t, "superseded")
                    event = self.open[key] = item(t=t, kind="defusing", section=section)
                    guid = next(iter(operators[t])) if len(operators[t]) == 1 else None
                    self.attempts.append((event, guid))
                elif state in (0, 2):
                    self._close(key, t, "completed" if state == 2 else "cancelled")
            end = self.actors.end(actor, start) if start is not None else None
            if end is not None:
                self._close(key, end, "bomb_closed")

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
        loose = class_name(self.actors.path(owner, t)) in {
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
            return None
        moving = self.actors.dropped(owner, t, end) if "viaProxy" in operator else {}
        return item(t=t, end=end, kind="carry", **operator, **moving)

    def enrich(self, events):
        if "spike_interactions" not in self.views:
            self._defuses()
            for event in self.open.values():
                event.update(outcome="open_at_end")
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
        owners = sorted(self.owners, key=lambda v: v[0])
        for i, (t, end, owner, report) in enumerate(owners):
            # A handoff can be superseded within the same tick, including a Wingman pickup.
            if i + 1 < len(owners):
                following = owners[i + 1][0]
                end = following if end is None else min(end, following)
            if end is not None and end <= t:
                continue
            if carrier := self._carrier(t, end, owner, report):
                events.append(carrier)

    def annotate(self, event, segment, checked, *, final=False):
        kind, t = event["kind"], event["t"]
        if kind not in self.calls:
            return
        start, end = segment["start"], segment["end"] + final
        calls = [call for call in self.calls[kind] if start <= call[0] < end]
        near = [call for call in calls if abs(call[0] - t) <= 50]
        time, guid, at, complete = (
            near[0] if len(near) == 1 else calls[0] if len(calls) == 1 else (t, None, None, False)
        )
        if kind == "plant":
            reports = [site for ms, site in self.sites if start <= ms < end]
            default = len(calls) == 1 and complete and at is not None and timestamp(guid) and guid > 0
            if checked and checked["plant_ms"] == t:
                at = coords(checked, "plant", self.diag) or at
                guid = checked["planter_guid"] or guid
                reported = site_name(checked["plant_site"])
                if reported and (reported != "A" or reports):
                    reports.append(reported)
            site = observed_site(reports, default, self.diag)
            event.update(item(at=at, site=site))
        elif checked:
            guid = checked["defuser_guid"] or guid
        event.update(self._operator(guid, time))
