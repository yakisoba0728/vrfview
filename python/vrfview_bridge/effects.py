"""Join actor motion to placed effects and dropped pickups by observed lifetime."""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict

from .observations import agent, coords, item, utility, xyz

FAMILY = {"smoke": "smoke", "trap": "trap", "slow": "ground", "damage_zone": "ground", "wall": "wall"}


class Effects:
    def __init__(self, source, views):
        self.diag = source.diag
        self.classes = source.classes
        self.references = defaultdict(list)
        self.placed = defaultdict(list)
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

    def observe(self, guid, time, name, value):
        if name in ("Instigator", "Owner") and value:
            self.references[guid].append((time, name, value))

    def hint(self, guid, event, pawns, players, path=None):
        """Keep only a public codename and an unambiguous roster index, never an actor ID."""
        source = path or self.classes.get(guid, "")
        name = agent(source)
        if not name:
            return
        start, end = event["t"], event.get("end")
        refs = [
            (field, value)
            for t, field, value in self.references.get(guid, ())
            if start <= t and (end is None or t < end)
        ]
        bodies = {value for field, value in refs if field == "Instigator"}
        p = pawns.get(next(iter(bodies))) if len(bodies) == 1 else None
        if p and players[p - 1]["agent"] == name:
            event["p"] = p
        elif any(player["agent"] == name for player in players):
            event["effectAgent"] = name
        # Both Cyber Cage and Trapwire arrive in the trap family. Only the former uses Q.
        if name == "Gumshoe" and event["kind"] == "trap" and "cage" in source.rsplit("/", 1)[-1].lower():
            event["slot"] = 4
        # Chamber's slow field can come from either a trap or an ultimate kill.
        # Never disambiguate it using the letter in the field's class name.
        if name == "Deadeye" and event["kind"] == "ground":
            owners = {self.classes.get(value, "") for field, value in refs if field == "Owner"}
            if len(owners) == 1:
                owner = owners.pop().rsplit("/", 1)[-1]
                if owner.startswith("Gun_Deadeye_X_Giantslayer"):
                    event["slot"] = 9
                elif owner.startswith("GameObject_Deadeye_E_Trap"):
                    event["slot"] = 3

    def attribute(self, pawns, players):
        for guid, entries in self.placed.items():
            for event, path in entries:
                self.hint(guid, event, pawns, players, path)

    def inherit(self, guid, t):
        """Carry the parent zone's attribution across all updates of its geometry."""
        matches = [
            event
            for event, _ in self.placed.get(guid, ())
            if event["t"] <= t and ("end" not in event or t < event["end"])
        ]
        if len(matches) != 1:
            return {}
        return {k: matches[0][k] for k in ("p", "effectAgent", "slot") if k in matches[0]}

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
        self.placed[guid].append((event, row.get("class_path")))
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
                self.placed[guid].append((event, None))
                self.walls[guid].append(event)
            event.setdefault("points", []).append(pt[:2])
            event.setdefault("times", []).append(t)
