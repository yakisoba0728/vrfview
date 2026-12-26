"""Join actor motion to placed effects and dropped pickups by observed lifetime."""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict

from .observations import coords, item, utility, xyz

FAMILY = {"smoke": "smoke", "trap": "trap", "slow": "ground", "damage_zone": "ground", "wall": "wall"}


class Effects:
    def __init__(self, source, views):
        self.diag = source.diag
        self.spawns = defaultdict(list)
        self.motion = defaultdict(dict)
        self.ends = {}
        self.zones = []
        self.walls = defaultdict(list)
        for row in views.get("actor_tracks", ()):
            if row["source"] != "ReplicatedMovement":
                continue
            at = xyz([row[axis] for axis in "xyz"], self.diag)
            if at:
                self.motion[row["actor_net_guid"]][row["time_ms"]] = at
            else:
                self.diag["unplacedMotion"] += 1
        self.times = {guid: sorted(data) for guid, data in self.motion.items()}
        self._actors(source.actors, "active_effects" not in views)
        for row in views.get("active_effects", ()):
            kind = FAMILY.get(row["effect_type"])
            # Count the resulting placed area, never its precursor projectile.
            if not kind or row["actor_kind"] not in ("zone", "patch", "game_object", "pawn"):
                continue
            self._zone(row["actor_net_guid"], row, kind, row["open_ms"], row["close_ms"])

    def _actors(self, actors, direct):
        opened = {}
        for row in actors:
            guid, t = row["actor_net_guid"], row["time_ms"]
            if row["event"] == "close":
                self.ends[guid] = t
                entry = opened.pop(guid, None)
                if entry:
                    spawn, kind = entry
                    self._zone(guid, spawn, kind, spawn["time_ms"], t)
            elif row["event"] == "open":
                path = row.get("class_path") or ""
                if "GroundPickup" in path or "PickupProjectile" in path:
                    at = coords(row, "spawn", self.diag)
                    if at:
                        self.spawns[guid].append((t, at))
                if direct and guid not in opened:
                    kind = utility(path)
                    if kind:
                        opened[guid] = (row, kind)
        for guid, (row, kind) in opened.items():
            self._zone(guid, row, kind, row["time_ms"], None)

    def moving(self, guid, start, end, at=None):
        """Flat t,x,y,z samples. Include the last observation before pickup ownership."""
        times = self.times.get(guid)
        if not times:
            return item(at=at)
        data = self.motion[guid]
        i = bisect_right(times, start)
        if i and (at is None or times[i - 1] == start):
            at = data[times[i - 1]]
        motion = []
        for t in times[i:]:
            if end is not None and t >= end:
                break
            motion.extend([t, *data[t]])
        return item(at=at, motion=motion or None)

    def dropped(self, guid, start, end):
        rows = self.spawns.get(guid, ())
        at = next((pt for t, pt in reversed(rows) if t <= start), None)
        return self.moving(guid, start, end, at)

    def _zone(self, guid, row, kind, start, end):
        if end is not None and end < start:
            self.diag["invalidEffectInterval"] += 1
            return
        pose = self.moving(guid, start, end, coords(row, "spawn", self.diag))
        if not pose:
            self.diag["noEffectPosition"] += 1
            return
        event = item(t=start, kind=kind, end=end, **pose)
        self.zones.append(event)
        if kind == "wall":
            self.walls[guid].append(event)

    def wall(self, guid, samples):
        """Align emitted vertices to their wall manager without duplicating the actor."""
        for t, pt in samples:
            event = next(
                (e for e in self.walls[guid] if e["t"] <= t and ("end" not in e or t <= e["end"])),
                None,
            )
            if not event:
                end = self.ends.get(guid)
                event = item(t=t, kind="wall", at=pt, end=end if end is not None and end >= t else None)
                self.zones.append(event)
                self.walls[guid].append(event)
            event.setdefault("points", []).append(pt[:2])
            event.setdefault("times", []).append(t)
