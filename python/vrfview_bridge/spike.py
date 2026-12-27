from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass

from .observations import FieldOrder, agent, class_name, coords, item, xyz
from .source import BOMB_FIELDS, CLASSES, finite, timestamp

OUTCOMES = set(CLASSES["spikeOutcomes"])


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


@dataclass
class Restart:
    key: tuple
    stop: int
    start: int | None = None
    who: int | None = None
    bomb: tuple | None = None
    progress: bool = False


class SpikeLog:
    def __init__(self, actors, views, players, pawns, plants=()):
        self.actors, self.diag = actors, actors.diag
        self.views, self.players, self.pawns = views, players, pawns
        self.calls = {"plant": [], "defuse": []}
        self.sites, self.attempts, self.owners = [], [], []
        self.open = {}
        self.bombs = defaultdict(list)
        self.pairs: dict[int, Restart | None] = {}
        self.last_tick = None
        self.plants = list(plants)
        self.timers = sorted(
            (
                life
                for lives in actors.lives.values()
                for life in lives
                if class_name(life.row.get("class_path")) == "TimedBomb"
            ),
            key=lambda life: (life.start, life.row.get("packet_id") or 0, life.opening),
        )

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
        elif name in ("BombDefuseStartRPC", "BombDefuseStopRPC", "BombDefuseCheckpointReachedRPC"):
            self._restart_call(t, key, name, order.packet, values.get("Defuser"))
        elif name == "Owner" and cls == "BombEquippable" and "spike_carrier" not in self.views:
            self.owners.append((t, self.actors.end(actor, t), value, None))
        elif name in BOMB_FIELDS:
            if not actor or (order.group and class_name(order.group) != "TimedBomb"):
                return
            if self.timers or actor in self.actors.lives:
                latest = next(
                    (timer for timer in reversed(self.timers) if timer.opened(t, order.packet)), None
                )
                if not life or latest is not life:
                    return
                plant = bisect_right(self.plants, t) - 1
                if plant > 0 and (
                    life.start < self.plants[plant] - 50 or life.start <= self.plants[plant - 1]
                ):
                    return
            bomb = actor, life.opening if life else None, life.end if life else None
            if "spike_interactions" not in self.views:
                if name in ("BombDefuseState", "CurrentDefuser", "CurrentDefuseSection"):
                    self.bombs[bomb].append((t, name, value if timestamp(value) else None, order.packet))
                if pair := self.pairs.get(t):
                    self._paired_write(pair, t, bomb, name, value, order.packet)
                self.last_tick = t
            if name == "PlantedAtSite":
                self.sites.append((t, site_name(value)))
            elif name == "CurrentDefuseSection":
                events.append(
                    {
                        "t": t,
                        "kind": "progress",
                        "section": value if timestamp(value) and value <= 2 else None,
                    }
                )
            elif name in ("TimeRemainingToExplode", "DefuseProgress"):
                seconds = value if finite(value) and value >= 0 else None
                events.append(
                    {"t": t, "kind": "fuse" if name.startswith("Time") else "progress", "seconds": seconds}
                )

    def _restart_call(self, t, key, name, packet, who):
        pair = self.pairs.get(t)
        if (
            name == "BombDefuseStopRPC"
            and all(key)
            and timestamp(packet)
            and self.last_tick != t
            and t not in self.pairs
        ):
            self.pairs[t] = Restart(key, packet)
        elif (
            name == "BombDefuseStartRPC"
            and pair
            and pair.key == key
            and pair.start is None
            and timestamp(packet)
            and packet >= pair.stop
            and timestamp(who)
            and who
        ):
            pair.start, pair.who = packet, who
        else:
            self.pairs[t] = None

    def _paired_write(self, pair, t, bomb, name, value, packet):
        if (
            pair.start is None
            or not timestamp(packet)
            or packet < pair.start
            or pair.bomb not in (None, bomb)
            or name not in ("TimeRemainingToExplode", "DefuseProgress")
        ):
            self.pairs[t] = None
            return
        pair.bomb = bomb
        if name == "DefuseProgress" and finite(value) and value >= 0:
            pair.progress = True

    def _close(self, key, t, outcome):
        event = self.open.pop(key, None)
        if event and event["t"] <= t:
            event.update(end=t, outcome=outcome)

    def _defuses(self):
        for t, pair in self.pairs.items():
            if pair and pair.progress:
                self.bombs[pair.bomb].append((t, "restart", pair.who, pair.start))
        for (actor, opening, end), writes in self.bombs.items():
            typed = any(name == "BombDefuseState" for _, name, _, _ in writes)
            key = ("defuse", actor, opening)
            section = candidate = active = completed = None
            for t, name, value, packet in sorted(writes, key=lambda row: row[0]):
                if name == "CurrentDefuseSection":
                    section = 1 if value == 1 else None
                    continue
                if name == "CurrentDefuser" and typed:
                    candidate = (packet, value) if value and packet is not None else None
                    attempt = active or (completed[1] if completed and completed[0] == packet else None)
                    if value and attempt and not attempt[1] and self._operator(value, t):
                        attempt[1] = value
                        candidate = None
                    continue
                if name == "restart":
                    if not active or active[0]["t"] >= t or active[1] != value:
                        continue
                    state, guid = 1, value
                elif typed:
                    state = value
                    guid = candidate[1] if candidate and candidate[0] == packet else None
                elif name == "CurrentDefuser":
                    state, guid = int(bool(value)), value
                else:
                    continue
                candidate = completed = None
                if state == 1:
                    self._close(key, t, "cancelled" if name == "restart" else "superseded")
                    event = self.open[key] = item(t=t, kind="defusing", section=section)
                    active = [event, guid]
                    self.attempts.append(active)
                elif state in (0, 2):
                    self._close(key, t, "completed" if state == 2 else "cancelled")
                    if state == 2 and packet is not None:
                        completed = (packet, active)
                    active = None
            if end is not None:
                self._close(key, end, "bomb_closed")

    def _operator(self, guid, t):
        if guid in self.pawns:
            return {"p": self.pawns[guid]}
        life = self.actors.current(guid, t)
        path = life and life.row.get("class_path")
        if class_name(path) != "Pawn_Aggrobot_SeekerNade" or agent(path) != "AggroBot":
            return {}
        player = self.actors.caster(guid, t, self.pawns)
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
        if report:
            if kind != ("proxy" if "viaProxy" in operator else "player"):
                operator = {}
            elif self.pawns.get(report["carrier_pawn_guid"]) != operator.get("p"):
                operator.pop("p", None)
        if not operator:
            if owner:
                self.diag["unresolvedCarrier"] += 1
            return None
        moving = {}
        if "viaProxy" in operator:
            close = self.actors.end(owner, t)
            if close is not None:
                end = min(end, close) if end is not None else close
            moving = self.actors.dropped(owner, t, end)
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
