from __future__ import annotations

import json
from bisect import bisect_right
from collections import defaultdict

from .lifetimes import ActorClasses, path_at
from .observations import UNKNOWN_ORDER, FieldOrder, agent, class_name, coords, item, xyz
from .source import timestamp


class Actors:
    def __init__(self, source, tracks):
        self.diag = source.diag
        self.classes = source.classes
        self.history = self.classes if isinstance(self.classes, ActorClasses) else ActorClasses(source.actors)
        self.lives = self.history.lives
        self.references = defaultdict(list)
        self.motion = defaultdict(dict)
        for row in tracks:
            if row["source"] != "ReplicatedMovement":
                continue
            at = xyz([row[axis] for axis in "xyz"], self.diag)
            if at:
                self._track(
                    row["actor_net_guid"],
                    row["time_ms"],
                    at,
                    FieldOrder(packet=row.get("packet_id")),
                    row.get("class_name"),
                )
            else:
                self.diag["unplacedMotion"] += 1
        self.times = {guid: sorted(data) for guid, data in self.motion.items()}

    def current(self, guid, t, packet=None):
        return self.history.current(guid, t, packet)

    def path(self, guid, t):
        return path_at(self.history, guid, t)

    def end(self, guid, t):
        life = self.current(guid, t)
        return life.end if life else None

    def observe(self, guid, time, name, value, order=UNKNOWN_ORDER):
        if name in ("Instigator", "Owner", "PlayerState", "SpawnedCharacter") and timestamp(value):
            self.references[guid].append((time, name, value, order))
        elif name == "ReplicatedMovement" and isinstance(value, str):
            try:
                data = json.loads(value)
            except (ValueError, RecursionError):
                self.diag["unplacedMotion"] += 1
                return
            at = isinstance(data, dict) and xyz(data.get("location"), self.diag)
            if at:
                self._track(guid, time, at, order)
            else:
                self.diag["unplacedMotion"] += 1

    def _track(self, guid, time, at, order, leaf=None):
        if not timestamp(time):
            self.diag["invalidTime"] += 1
            return
        # Keep the last write at a clock, without carrying an old packet
        # through a same-millisecond actor reopen.
        life = self.current(guid, time)
        if life:
            path = life.row.get("class_path")
            if (
                not life.contains(time, order.packet)
                or order.channel is not None
                and life.row.get("channel_index") not in (None, order.channel)
                or path
                and order.group
                and order.group != path
                or path
                and leaf
                and path.rsplit(".", 1)[-1] != leaf
            ):
                self.diag["unplacedMotion"] += 1
                return
        self.motion[guid][time] = at

    def binding(self, guid, name, t, order=UNKNOWN_ORDER):
        life = self.current(guid, t, order.packet)
        if not life and guid in self.lives:
            return None
        latest, previous, result = -1, FieldOrder(), None
        for at, field, value, observed in self.references.get(guid, ()):
            if field != name or at > t or (at == t and not observed.precedes(order)):
                continue
            if life and not life.contains(at, observed.packet):
                continue
            if at > latest or (at == latest and previous.precedes(observed)):
                latest, previous, result = at, observed, value
        return result

    def caster(self, guid, t, pawns, order=UNKNOWN_ORDER):
        body = self.binding(guid, "Instigator", t, order)
        if body in pawns:
            return pawns[body]
        if class_name(path_at(self.history, body, t, packet=order.packet)) not in (
            "Smonk_PostDeath_PC",
            "Rift_TargetingForm_PC",
        ):
            return None
        parent = self.binding(body, "Instigator", t, order)
        owner = self.binding(body, "Owner", t, order)
        return pawns.get(parent) if owner not in pawns or owner == parent else None

    def cast_owner(self, guid, t, pawns, states):
        path = self.path(guid, t)
        if class_name(path) not in ("Smonk_PostDeath_PC", "Rift_TargetingForm_PC"):
            return pawns.get(guid)
        body = self.binding(guid, "Instigator", t)
        state = self.binding(guid, "PlayerState", t)
        owner = self.binding(guid, "Owner", t)
        if (
            not owner
            or not class_name(path).startswith(f"{agent(path)}_")
            or owner == guid
            or owner in pawns
            or owner in states
            or body not in pawns
            or states.get(state) != pawns[body]
            or not self.current(state, t)
            or class_name(self.path(state, t)) not in ("BombPlayerState", "Swiftplay_EoRCredits_PlayerState")
            or class_name(self.path(body, t)) != f"{agent(path)}_PC"
            or self.binding(body, "PlayerState", t) != state
            or self.binding(state, "SpawnedCharacter", t) != body
            or self.binding(body, "Owner", t) != owner
            or self.binding(state, "Owner", t) != owner
        ):
            return None
        return pawns[body]

    def moving(self, guid, start, end, at=None):
        times = self.times.get(guid)
        if not times:
            return item(at=at)
        data = self.motion[guid]
        life = self.current(guid, start)
        first = life.start if life else start
        i = bisect_right(times, start)
        if i and times[i - 1] >= first:
            at = data[times[i - 1]]
        motion = []
        for t in times[i:]:
            if end is not None and t >= end or life and not life.contains(t):
                break
            motion.extend([t, *data[t]])
        return item(at=at, motion=motion or None)

    def dropped(self, guid, start, end):
        life = self.current(guid, start)
        at = coords(life.row, "spawn", self.diag) if life else None
        return self.moving(guid, start, end, at)
