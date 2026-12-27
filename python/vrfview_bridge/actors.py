from __future__ import annotations

import json
from bisect import bisect_right
from collections import defaultdict

from .lifetimes import ActorClasses, path_at
from .observations import class_name, coords, item, xyz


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
                self.motion[row["actor_net_guid"]][row["time_ms"]] = at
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

    def observe(self, guid, time, name, value):
        if name in ("Instigator", "Owner") and value:
            self.references[guid].append((time, name, value))
        elif name == "ReplicatedMovement" and isinstance(value, str):
            try:
                data = json.loads(value)
            except (ValueError, RecursionError):
                self.diag["unplacedMotion"] += 1
                return
            at = isinstance(data, dict) and xyz(data.get("location"), self.diag)
            if at:
                self.motion[guid][time] = at
            else:
                self.diag["unplacedMotion"] += 1

    def unique(self, guid, name, t, end):
        lifetime = self.current(guid, t)
        start = lifetime.start if lifetime else t
        if lifetime and lifetime.end is not None:
            end = min(end, lifetime.end) if end is not None else lifetime.end
        refs = {
            value
            for at, field, value in self.references.get(guid, ())
            if field == name and start <= at and (end is None or at < end)
        }
        return next(iter(refs)) if len(refs) == 1 else None

    def caster(self, guid, t, end, pawns):
        body = self.unique(guid, "Instigator", t, end)
        if body in pawns:
            return pawns[body]
        if class_name(self.path(body, t)) not in ("Smonk_PostDeath_PC", "Rift_TargetingForm_PC"):
            return None
        # Post-death Clove and Astra's targeting form have their own pawn.
        life = self.current(body, t)
        if not life:
            return None
        parent = self.unique(body, "Instigator", t, life.end)
        owner = self.unique(body, "Owner", t, life.end)
        return pawns.get(parent) if owner not in pawns or owner == parent else None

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
