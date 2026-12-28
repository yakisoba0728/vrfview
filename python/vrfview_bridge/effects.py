from __future__ import annotations

from bisect import bisect_left
from collections import defaultdict
from math import cos, dist, radians, sin

from .actors import Actors
from .observations import (
    RUNTIME_RADII,
    SCREEN,
    UNKNOWN_ORDER,
    agent,
    class_name,
    coords,
    fragment_key,
    item,
    placement,
    summon_slot,
)
from .projectiles import PROJECTILE_SLOTS, ProjectileFields, compact_motion
from .source import CLASSES, WALL_RPCS, finite
from .spec_catalog import class_key, matches_event

MEASURED_PATCHES = frozenset(CLASSES["measuredPatchClasses"])

FAMILY = {"smoke": "smoke", "trap": "trap", "slow": "ground", "damage_zone": "ground", "wall": "wall"}
BARRIER = "GameObject_Thorne_E_Wall_Fortifying"
SECTION = "GameObject_Thorne_E_Wall_Segment_Fortifying"
TRIPWIRES = {"GameObject_Gumshoe_4_TripWire", "GameObject_Gumshoe_E_TripWire"}


class Effects(Actors):
    def __init__(self, source, views):
        super().__init__(source, views.get("actor_tracks", ()))
        self.placed = defaultdict(list)
        self.projectiles = ProjectileFields(source, self.history)
        self.flying = []
        self.pending = []
        self.zones = []
        self.toggles = defaultdict(list)
        self.fades = defaultdict(list)
        self.broken = {}
        self.walls = defaultdict(list)
        self.parts = []
        self.pawn_tracks = {}
        self.radii = defaultdict(set)
        self.empty = set()
        self.ambiguous = set()
        for row in views.get("patch_geometry", ()):
            guid, path = row["actor_net_guid"], row["class_path"]
            if class_name(path) in MEASURED_PATCHES and source.registry.get(row["object_net_guid"]) == (
                "PatchVolume",
                guid,
            ):
                self.radii[guid, row["time_ms"], path].add(row["radius"])
                if row.get("empty") is True:
                    self.empty.add((guid, row["time_ms"], path))
            elif class_name(path) in MEASURED_PATCHES:
                self.ambiguous.add((guid, row["time_ms"]))
        seen = {}
        for row in views.get("active_effects", ()):
            if row["actor_kind"] not in ("zone", "patch", "game_object", "pawn"):
                continue
            guid, t = row["actor_net_guid"], row["open_ms"]
            path = row.get("class_path")
            # A broad extractor row must not hide a checked component on
            # the actual opening actor, including a patch with no position.
            opening = self.path(guid, t)
            if opening in PROJECTILE_SLOTS:
                continue
            if path and path != opening and (guid, t, opening) in self.radii:
                self.ambiguous.add((guid, t))
                continue
            if not path:
                matches = [life for life in self.lives.get(guid, ()) if life.start == t]
                if len(matches) == 1:
                    life = matches[0]
                    path = life.row.get("class_path")
                    row = {**life.row, **row, "class_path": path}
                    if life.end is not None:
                        row["close_ms"] = (
                            min(life.end, row["close_ms"]) if row["close_ms"] is not None else life.end
                        )
            info = placement(path)
            if not row.get("class_path") and row["effect_type"] in FAMILY:
                info = {"kind": FAMILY[row["effect_type"]]}
            if not info and class_name(path).startswith("Zone_") and class_name(path).endswith("_Smoke"):
                info = {"kind": "smoke"}
            if (guid, t) in seen:
                if seen[guid, t] != path:
                    self.ambiguous.add((guid, t))
            elif info:
                self._zone(guid, row, info, t, row["close_ms"])
                seen[guid, t] = path
        for guid, lives in self.lives.items():
            for life in lives:
                path = life.row.get("class_path")
                leaf = class_name(path)
                slot = summon_slot(path)
                if slot or leaf == "Pawn_Killjoy_Q_StealthAlarmbot":
                    self.pawn_tracks[guid] = []
                if slot:
                    info = {"kind": "ability", "slot": slot, "summon": True}
                    self.pending.append((guid, life.row, info, life.start, life.end))
                if (
                    leaf == SECTION
                    or leaf.removesuffix("_SecondWire") in TRIPWIRES
                    and leaf.endswith("_SecondWire")
                ):
                    self.parts.append((guid, life, leaf))
                if (guid, life.start) in seen:
                    continue
                if path in PROJECTILE_SLOTS:
                    self.flying.append((guid, life))
                    continue
                info = placement(path)
                if (
                    not info
                    and "active_effects" not in views
                    and leaf.startswith("Zone_")
                    and leaf.endswith("_Smoke")
                ):
                    info = {"kind": "smoke"}
                if info:
                    self._zone(guid, life.row, info, life.start, life.end)

    def attach_movement(self):
        for guid, frames in self.pawn_tracks.items():
            self.motion[guid].update({int(t): [x, y, z] for t, x, y, z in frames})
        for guid, data in self.motion.items():
            if not data or guid in self.times and guid not in self.pawn_tracks:
                continue
            self.times[guid] = sorted(data)
            for event, _ in self.placed.get(guid, ()):
                event.update(self.moving(guid, event["t"], event.get("end"), event.get("at")))
        self.pawn_tracks.clear()
        for guid, row, info, start, end in self.pending:
            times = self.times.get(guid, ())
            first = bisect_left(times, start)
            if first == len(times) or end is not None and times[first] >= end:
                if "openedAt" in info:
                    self.diag["noEffectPosition"] += 1
                continue
            # An open summon ends at its final observed position.
            self._zone(guid, row, info, times[first], end if end is not None else times[-1] + 1)
        self.pending.clear()
        for event in self.zones:
            if event.get("motion") and (event.get("summon") or event["kind"] in ("smoke", "ground", "trap")):
                motion = compact_motion(event["t"], event.get("at"), event.pop("motion"))
                if motion:
                    event["motion"] = motion
        for guid, life in self.flying:
            spawn = coords(life.row, "spawn", self.diag)
            pose = self.moving(guid, life.start, life.end, spawn)
            if event := self.projectiles.flight(life, pose):
                self.zones.append(event)
                self.placed[guid].append((event, life.row["class_path"]))
        self.flying.clear()

    def _zone(self, guid, row, info, start, end):
        if info.get("summon") and end is None:
            return
        if end is not None and end < start:
            self.diag["invalidEffectInterval"] += 1
            return
        pose = self.moving(guid, start, end, coords(row, "spawn", self.diag))
        if (
            class_name(row.get("class_path")) == "Patch_Deadeye_E_Slow_Large"
            and pose.get("at") == [0, 0, 0]
            and not pose.get("motion")
        ):
            # The empty slow patch opens at world zero with zero scale and no fragments.
            pose = {}
        if info.get("summon") and "at" not in pose and "openedAt" not in info:
            self.pending.append((guid, row, dict(info, openedAt=start), start, end))
            return
        radius_key = (guid, start, row.get("class_path"))
        if not pose and not (radius_key in self.empty and self.radii[radius_key] == {0}):
            self.diag["noEffectPosition"] += 1
            # A checked extent can survive as a log entry without a center.
            sizes = self.radii.get(radius_key)
            if not sizes or len(sizes) != 1 or 0 in sizes:
                return
        event = item(t=start, end=end, **info, **pose)
        self.zones.append(event)
        self.placed[guid].append((event, row.get("class_path")))

    def observe(self, guid, time, name, value, order=UNKNOWN_ORDER):
        if name == "IsAlive_0" and value is False:
            life = self.current(guid, time)
            if life and class_name(life.row.get("class_path")) == SECTION:
                self.broken.setdefault((guid, life.start), time)
        elif name == "RuntimeRadius":
            life = self.current(guid, time)
            if life and life.start == time and finite(value) and value > 0:
                path = life.row.get("class_path")
                if class_name(path) in RUNTIME_RADII:
                    self.radii[guid, time, path].add(value)
        elif name == "WallActivated" and type(value) is bool and class_name(self.path(guid, time)) == SCREEN:
            self.toggles[guid].append((time, value))
        elif name in CLASSES["dissipation"]:
            self.fades[guid].append(time)
        else:
            super().observe(guid, time, name, value, order)

    def hint(self, guid, event, pawns, players, path=None):
        source = path or self.path(guid, event["t"]) or ""
        name = agent(source)
        if not name:
            return
        start = event.get("openedAt", event["t"])
        player = self.caster(guid, start, pawns)
        if player and players[player - 1]["agent"] == name:
            event["p"] = player
        elif event.get("projectile") or any(p["agent"] == name for p in players):
            event["effectAgent"] = name
        if name == "Gumshoe" and event["kind"] == "trap" and "cage" in class_name(source).lower():
            event["slot"] = 4
        if name == "Deadeye" and event["kind"] == "ground":
            owner = self.binding(guid, "Owner", start)
            leaf = class_name(self.path(owner, start))
            if leaf.startswith("Gun_Deadeye_X_Giantslayer"):
                event["slot"] = 9
            elif leaf.startswith("GameObject_Deadeye_E_Trap"):
                event["slot"] = 3
        return players[player - 1]["agent"] if player else None

    def attribute(self, pawns, players):
        for guid, points in self.walls.items():
            self.wall(guid, points)
        wires = defaultdict(list)
        for guid, entries in self.placed.items():
            for event, path in entries:
                caster = self.hint(guid, event, pawns, players, path)
                if event.get("projectile"):
                    continue
                start = event["t"]
                key = class_key(path)
                if (
                    key
                    and (guid, start) not in self.ambiguous
                    and self.path(guid, start) == path
                    and matches_event(key, event, caster)
                ):
                    event["specKey"] = key
                radius_key = (guid, event.get("openedAt", event["t"]), path)
                sizes = self.radii.get(radius_key)
                if sizes and (class_name(path) in RUNTIME_RADII or class_name(path) in MEASURED_PATCHES):
                    event.pop("referenceRadius", None)
                    # A verified empty, incomplete zero or disagreement cannot
                    # authorize a comparison. Keep measured geometry separate.
                    if len(sizes) != 1 or 0 in sizes:
                        event.pop("specKey", None)
                    if sizes == {0} and radius_key in self.empty and event["kind"] == "ground":
                        event["emptyPatch"] = True
                    elif len(sizes) == 1 and (size := next(iter(sizes))) > 0:
                        event["radius"] = size
                if class_name(path) in TRIPWIRES and event.get("at"):
                    key = self._wire_key(guid, event["t"], class_name(path))
                    if key:
                        wires[key].append(event)
                for t in self.fades.get(guid, ()):
                    if event["t"] <= t < event.get("end", float("inf")):
                        event["fadeAt"] = t
                        break
        self._geometry(wires)
        for event in self.zones:
            if event.get("specKey") == "barrier" and not event.get("segments"):
                event.pop("specKey")

    def _wire_key(self, guid, t, leaf):
        owner = self.binding(guid, "Owner", t)
        body = self.binding(guid, "Instigator", t)
        return (t, leaf, owner, body) if owner and body else None

    def _geometry(self, wires):
        anchors = defaultdict(list)
        for guid, life, leaf in self.parts:
            at = coords(life.row, "spawn", self.diag)
            if not at:
                continue
            if leaf == SECTION:
                owner = self.binding(guid, "Owner", life.start)
                angle = life.row.get("spawn_yaw")
                for event, path in self.placed.get(owner, ()):
                    if class_name(path) != BARRIER or not finite(angle) or not _active(event, life.start):
                        continue
                    if class_key(life.row.get("class_path")) != "piece":
                        event.pop("specKey", None)
                    # The segment spans 260 cm perpendicular to its measured facing.
                    dx, dy = 130 * sin(radians(angle)), -130 * cos(radians(angle))
                    endpoints = [[at[0] - dx, at[1] - dy], [at[0] + dx, at[1] + dy]]
                    end = self.broken.get((guid, life.start), life.end)
                    event.setdefault("segments", []).append(item(t=life.start, end=end, points=endpoints))
                    event["estimate"] = True
            else:
                key = self._wire_key(guid, life.start, leaf.removesuffix("_SecondWire"))
                if key:
                    anchors[key].append((life, at))
        for key, matches in anchors.items():
            if len(matches) != 1 or len(wires[key]) != 1:
                continue
            event = wires[key][0]
            life, at = matches[0]
            if event["at"][:2] != at[:2]:
                event["points"] = [event["at"][:2], at[:2]]
                if life.end is not None:
                    event["end"] = min(event.get("end", life.end), life.end)

    def inherit(self, guid, t):
        matches = [event for event, _ in self.placed.get(guid, ()) if _active(event, t)]
        if len(matches) != 1:
            return {}
        return {k: matches[0][k] for k in ("p", "effectAgent", "slot") if k in matches[0]}

    def footprints(self, views):
        pending = {}
        checked = {r["key"]: r for r in views.get("checked_fragments", ())}
        for row in views.get("ground_volumes", ()):
            if row["population"] != "fields":
                continue
            key = row["actor_net_guid"], row["object_net_guid"], row["item_id"]
            t = row["time_ms"]
            _close(pending, key, t)
            proof = checked.get(fragment_key(row))
            name = row.get("status_name")
            if name == "Invalid" or proof and proof["retired"]:
                continue
            hull = (row["hull"] or {}).get("points_xy")
            if _points(hull, 3):
                # Numeric status codes alone have no portable meaning across builds.
                verified = proof and proof["status"] == row["fields"].get("Status")
                if not verified and name not in ("AllInside", "PartiallyOutside", "PartiallyBlocked"):
                    self.diag["unverifiedFragment"] += 1
                    continue
                pending[key] = item(
                    t=t,
                    kind="patch",
                    points=hull,
                    end=self.end(key[0], t),
                    active=row["fields"].get("bIsActive"),
                    **self.inherit(key[0], t),
                )
                yield pending[key]
        pending.clear()
        for row in views.get("cellular_patches", ()):
            grid = row["event"]
            if row.get("population") not in (None, "fields") or row["status"] != "decoded" or not grid:
                continue
            key = row["actor_net_guid"], row.get("object_net_guid")
            t = row["time_ms"]
            _close(pending, key, t)
            if grid["patch_is_valid"]:
                points = [
                    node["world_xy"] for node in grid["nodes"] if node.get("world_xy") and node["status"] == 3
                ]
                if _points(points, 1):
                    pending[key] = item(
                        t=t,
                        kind="cells",
                        points=points,
                        estimate=True,
                        end=self.end(key[0], t),
                        **self.inherit(key[0], t),
                    )
                    yield pending[key]

    def wall_call(self, guid, time, name, payload):
        life = self.current(guid, time)
        if not life:
            return
        leaves, fields, *mode = WALL_RPCS[name]
        points = [payload.get(field) for field in fields]
        if class_name(life.row.get("class_path")) not in leaves or not all(points):
            return
        samples = self.walls[guid]
        if len(points) == 2 and (time != life.start or not 0 < dist(points[0][:2], points[1][:2]) <= 1250):
            return
        if len(points) == 2 or mode == ["centerline"]:
            last = samples[-1][1] if samples and samples[-1][0] >= life.start else None
            if last is None:
                origin = coords(life.row, "spawn", self.diag)
                if not origin or dist(origin[:2], points[0][:2]) > 1:
                    return
            elif len(points) == 2 or not _tunnel_step(last, points[0], life.row.get("spawn_yaw")):
                return
        samples.extend((time, point) for point in points)

    def wall(self, guid, samples):
        by_life = defaultdict(list)
        for t, point in samples:
            life = self.current(guid, t)
            if life:
                by_life[life.start].append((t, point))
        for start, vertices in by_life.items():
            t = vertices[0][0]
            end = self.end(guid, t)
            path = self.path(guid, t)
            if class_name(path) == SCREEN:
                # A deployed row of valves can activate repeatedly or never.
                active = None
                for time, enabled in self.toggles[guid]:
                    if time < start or end is not None and time >= end:
                        continue
                    if enabled and active is None:
                        active = self._wall(guid, time, end, vertices, slot=5)
                    elif not enabled and active is not None:
                        active["end"] = time
                        active = None
                continue
            info = placement(path)
            if not info or info["kind"] != "wall":
                continue
            event = next((e for e, _ in self.placed[guid] if e["kind"] == "wall" and _active(e, t)), None)
            self._wall(guid, t, end, vertices, existing=event, slot=info.get("slot"))

    def _wall(self, guid, t, end, vertices, existing=None, slot=None):
        event = existing
        if event is None:
            event = item(
                t=t, kind="wall", at=vertices[0][1] if vertices[0][0] <= t else None, end=end, slot=slot
            )
            self.zones.append(event)
            self.placed[guid].append((event, self.path(guid, t)))
        event["points"] = [pt[:2] for _, pt in vertices]
        event["times"] = [time for time, _ in vertices]
        for leaves, _, *mode in WALL_RPCS.values():
            if mode and class_name(self.path(guid, t)) in leaves:
                event.update(wallPath=mode[0], estimate=True)
        return event


def _tunnel_step(previous, point, yaw):
    # Neon sends points on the centerline at multiples of 125 cm along the spawn heading.
    if not finite(yaw):
        return False
    dx, dy = point[0] - previous[0], point[1] - previous[1]
    length = dx * cos(radians(yaw)) + dy * sin(radians(yaw))
    lateral = dy * cos(radians(yaw)) - dx * sin(radians(yaw))
    return 124 <= length <= 4500 and abs(lateral) < 1 and abs(length - round(length / 125) * 125) < 1


def _points(pts, minimum):
    return (
        isinstance(pts, list)
        and len(pts) >= minimum
        and all(isinstance(pt, list) and len(pt) == 2 and all(finite(v) for v in pt) for pt in pts)
    )


def _close(pending, key, t):
    if previous := pending.pop(key, None):
        previous["end"] = min(previous.get("end", t), t)


def _active(event, t):
    return event["t"] <= t and ("end" not in event or t < event["end"])
