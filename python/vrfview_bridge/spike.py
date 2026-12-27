from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
from typing import NamedTuple

from .observations import UNKNOWN_ORDER, FieldOrder, agent, class_name, coords, item, xyz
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


class Source(NamedTuple):
    guid: int | None
    t: int
    order: FieldOrder


@dataclass
class Restart:
    key: tuple
    stop: int
    start: int | None = None
    source: Source | None = None
    bomb: tuple | None = None
    progress: bool = False


class SpikeLog:
    def __init__(self, actors, views, players, pawns, plants=()):
        self.actors, self.diag = actors, actors.diag
        self.views, self.players, self.pawns = views, players, pawns
        self.calls = {"plant": [], "defuse": []}
        self.sites, self.attempts, self.owners = [], [], []
        self.carrier_orders, self.planter_orders = {}, {}
        self.defusers = defaultdict(list)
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
                (t, values.get("BombPlanter"), xyz(values.get("PlantLocation"), self.diag), complete, order)
            )
            self._close(key, t, "planted")
        elif name == "BombDefusedRPC":
            self.calls["defuse"].append((t, values.get("DefusingCharacter"), None, False, order))
        elif name == "BombPlantStartRPC":
            guid = values.get("Planter")
            if "spike_interactions" in self.views:
                self.planter_orders[t, guid] = order
                return
            self._close(key, t, "superseded")
            event = self.open[key] = {"kind": "planting", "t": t}
            self.attempts.append((event, Source(guid, t, order)))
        elif name == "BombPlantCancelRPC":
            self._close(key, t, "cancelled")
        elif name in ("BombDefuseStartRPC", "BombDefuseStopRPC", "BombDefuseCheckpointReachedRPC"):
            self._restart_call(t, key, name, order, values.get("Defuser"))
        elif name == "Owner" and cls == "BombEquippable":
            if "spike_carrier" in self.views:
                self.carrier_orders[t, actor, value] = order
            else:
                self.owners.append((t, life.end, value, None, order))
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
                    self.bombs[bomb].append((t, name, value if timestamp(value) else None, order))
                if pair := self.pairs.get(t):
                    self._paired_write(pair, t, bomb, name, value, order.packet)
                self.last_tick = t
            elif name == "CurrentDefuser" and timestamp(value) and value:
                self.defusers[actor].append(Source(value, t, order))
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

    def _restart_call(self, t, key, name, order, who):
        packet = order.packet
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
            pair.start, pair.source = packet, Source(who, t, order)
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
                self.bombs[pair.bomb].append((t, "restart", pair.source.guid, pair.source.order))
        for (actor, opening, end), writes in self.bombs.items():
            typed = any(name == "BombDefuseState" for _, name, _, _ in writes)
            key = ("defuse", actor, opening)
            section = candidate = active = completed = None
            for t, name, value, order in sorted(writes, key=lambda row: row[0]):
                packet = order.packet
                if name == "CurrentDefuseSection":
                    section = 1 if value == 1 else None
                    continue
                if name == "CurrentDefuser" and typed:
                    known = Source(value, t, order) if value and self._operator(value, t, order) else None
                    candidate = known if packet is not None else None
                    attempt = active or (completed[1] if completed and completed[0] == packet else None)
                    if known and attempt and not attempt[1]:
                        attempt[1] = known
                        candidate = None
                    continue
                if name == "restart":
                    if not active or active[0]["t"] >= t or not active[1] or active[1].guid != value:
                        continue
                    state, source = 1, Source(value, t, order)
                elif typed:
                    state = value
                    source = candidate if candidate and candidate.order.packet == packet else None
                elif name == "CurrentDefuser":
                    state, source = int(bool(value)), Source(value, t, order)
                else:
                    continue
                candidate = completed = None
                if state == 1:
                    self._close(key, t, "cancelled" if name == "restart" else "superseded")
                    event = self.open[key] = item(t=t, kind="defusing", section=section)
                    active = [event, source]
                    self.attempts.append(active)
                elif state in (0, 2):
                    self._close(key, t, "completed" if state == 2 else "cancelled")
                    if state == 2 and packet is not None:
                        completed = (packet, active)
                    active = None
            if end is not None:
                self._close(key, end, "bomb_closed")

    def _operator(self, guid, t, order=UNKNOWN_ORDER):
        if guid in self.pawns:
            return {"p": self.pawns[guid]}
        life = self.actors.current(guid, t, order.packet)
        path = life and life.row.get("class_path")
        if class_name(path) != "Pawn_Aggrobot_SeekerNade" or agent(path) != "AggroBot":
            return {}
        player = self.actors.caster(guid, t, self.pawns, order)
        if player and self.players[player - 1]["agent"] != "AggroBot":
            player = None
        return item(p=player, viaProxy="Wingman")

    def _carrier(self, t, end, owner, report, order):
        kind = report and report["holder_kind"]
        life = self.actors.current(owner, t, order.packet)
        # A new pickup can open later that tick. This establishes only a drop, never a player.
        lives = self.actors.lives.get(owner, ())
        pickup = self.actors.current(owner, t) if len(lives) == 1 and lives[0].start == t else life
        loose = class_name(pickup and pickup.row.get("class_path")) in {
            "EquippableGroundPickup",
            "EquippablePickupProjectile",
            "GroundPickup",
            "PickupProjectile",
        }
        if kind == "loose" or not report and loose:
            return item(t=t, end=end, kind="drop", **self.actors.dropped(owner, t, end))
        operator = self._operator(owner, t, order)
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
            close = life.end
            if close is not None:
                end = min(end, close) if end is not None else close
                if end <= t:
                    return None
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
            guid = row["planter_net_guid" if plant else "defuser_net_guid"]
            order = FieldOrder(packet=row.get("start_packet_id"))
            if plant:
                source = Source(guid, start, self.planter_orders.get((start, guid), order))
            else:
                source = next(
                    (
                        ref
                        for ref in self.defusers[row.get("bomb_net_guid")]
                        if ref.guid == guid
                        and start <= ref.t
                        and (end is None or ref.t <= end)
                        and (ref.t > start or order.precedes(ref.order))
                    ),
                    Source(guid, start, order),
                )
            self.attempts.append((event, source))
        for event, source in self.attempts:
            if source:
                event.update(self._operator(*source))
            events.append(event)
        for row in self.views.get("spike_carrier", ()):
            t, owner = row["from_ms"], row["owner_net_guid"]
            order = self.carrier_orders.get((t, row.get("bomb_net_guid"), owner), FieldOrder())
            self.owners.append((t, row["to_ms"], owner, row, order))
        owners = sorted(self.owners, key=lambda v: v[0])
        for i, (t, end, owner, report, order) in enumerate(owners):
            # A handoff can be superseded within the same tick, including a Wingman pickup.
            if i + 1 < len(owners):
                following = owners[i + 1][0]
                end = following if end is None else min(end, following)
            if end is not None and end <= t:
                continue
            if carrier := self._carrier(t, end, owner, report, order):
                events.append(carrier)

    def annotate(self, event, segment, checked, *, final=False):
        kind, t = event["kind"], event["t"]
        if kind not in self.calls:
            return
        start, end = segment["start"], segment["end"] + final
        calls = [call for call in self.calls[kind] if start <= call[0] < end]
        near = [call for call in calls if abs(call[0] - t) <= 50]
        time, guid, at, complete, order = (
            near[0]
            if len(near) == 1
            else calls[0]
            if len(calls) == 1
            else (t, None, None, False, FieldOrder())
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
        event.update(self._operator(guid, time, order))
