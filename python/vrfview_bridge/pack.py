"""Project vrfkit main-stream observations to the portable v1 replay contract."""

from __future__ import annotations

from collections import defaultdict
from itertools import pairwise
from pathlib import Path

from .combat import attach_engagements, match_hits
from .effects import Effects
from .inventory import Inventory
from .observations import (
    armor_changes,
    coords,
    coverage,
    damage_label,
    event_groups,
    identity,
    item,
    quantity,
    shot,
    snapshot_fields,
    tag_table,
    weapon,
    xyz,
)
from .rounds import Cast, RoundLog, site_name
from .source import Export, finite, public, timestamp, version_text
from .views import collect

SCALARS = {"Money": "credits", "NumUltimatePoints": "ult", "AggregateAssists": "assists"}


def _valid_point(pts):
    return isinstance(pts, list) and all(
        isinstance(pt, list) and len(pt) == 2 and all(finite(v) for v in pt) for pt in pts
    )


class Projection:
    def __init__(self, source, views, redact):
        self.source, self.views = source, views
        self.diag = source.diag
        self.players, self.states, self.pawns, self.subjects = identity(source, redact)
        self.effects = Effects(source, views)
        self.active_ult = {}
        self.tags = tag_table(source.manifest)
        self.events, self.changes = [], []
        self.rounds = RoundLog(source, views, self.pawns)
        self.inventory = Inventory()
        self.carriers = []
        self.walls = defaultdict(list)
        self.teams = defaultdict(set)
        self.last_t = 0

    def read(self):
        casts = {}
        for t, actor, name, values in event_groups(self.source, self.inventory):
            self.last_t = max(self.last_t, t)
            value = values.get("")
            state, body = self.states.get(actor), self.pawns.get(actor)
            self.effects.observe(actor, t, name, value)
            if name == "241" and state and value:
                self.teams[state].add(value)
            elif name in SCALARS and state and finite(value):
                self.changes.append({"t": t, "p": state, SCALARS[name]: value})
            elif name == "bUltimateActive" and state and type(value) is bool:
                if value and state not in self.active_ult:
                    event = self.active_ult[state] = item(t=t, kind="ultimate", p=state)
                    self.events.append(event)
                elif not value and state in self.active_ult:
                    event = self.active_ult.pop(state)
                    if t >= event["t"]:
                        event["end"] = t
            elif name in ("CurrentEquippable", "NewCurrentEquippable") and body and value is not None:
                self.inventory.equip(t, actor, value)
            elif name == "MulticastSetPhase":
                self.rounds.phases[values.get("NewPhase")].append(t)
            elif name.startswith("RoundResults["):
                self.rounds.results[name].update(values)
            elif name.startswith("MulticastNotifyDamage_") and body and "damage_events" not in self.views:
                self.damage(
                    t,
                    body,
                    self.states.get(values.get("DamagerPlayerState")),
                    self.damage_source(values),
                    values.get("DamageDealt"),
                    xyz(values.get("DamageImpactLocation"), self.diag),
                    values.get("bDamageKilledTarget"),
                    values.get("DamagedBone"),
                    values.get("bIsWallPenetration"),
                    values.get("DamageTaken"),
                    self.states.get(values.get("KillCreditPlayerState")),
                )
            elif name == "ReplayPlayContinuousEffectAtLocation" and "firing" not in self.views:
                event = shot(self.source, t, values, self.tags, self.states)
                if event:
                    self.events.append(event)
            elif name == "MulticastReceivePlayerResurrectEvent" and "lives" not in self.views:
                p = self.states.get(values.get("ResurrectedPlayer"))
                if p:
                    self.events.append(
                        item(t=t, kind="revive", p=p, caster=self.states.get(values.get("ResurrectorPlayer")))
                    )
            elif name.startswith("AbilityCastsThisRound[") and "ability_resources" not in self.views:
                p = self.subjects.get(values.get("Player"))
                clock, slot, number = (values.get(k) for k in ("CastTime", "Slot", "Round"))
                if p and finite(clock) and timestamp(number) and timestamp(slot):
                    at = xyz(values.get("CastLocation"), self.diag)
                    key = (p, number, slot, clock, values.get("RoundPhase"))
                    casts.setdefault(key, Cast(*key, at, t))
            elif name == "MulticastAddSmokeScreenPoint":
                point = xyz(values.get("Translation"), self.diag)
                if point:
                    self.walls[actor].append((t, point))
            else:
                self.objective(t, actor, name, values)
            if body and name.startswith("Multicast"):
                self.changes.extend(snapshot_fields(self.source, body, t, values))

        self.rounds.casts.extend(casts.values())
        for p, teams in self.teams.items():
            if len(teams) == 1:
                self.players[p - 1]["team"] = next(iter(teams))
            else:
                self.diag["conflictingTeam"] += 1

    def objective(self, t, actor, name, values):
        value = values.get("")
        cls = self.source.classes.get(actor, "")
        if name == "PlantedAtSite":
            self.rounds.site_reports.append((t, site_name(value)))
        elif name == "BombPlantedRPC":
            if "" in values or "PlantSite" in values:
                self.rounds.site_reports.append((t, site_name(values.get("PlantSite"))))
            self.rounds.plants.append(
                item(
                    t=t,
                    p=self.pawns.get(values.get("BombPlanter")),
                    at=xyz(values.get("PlantLocation"), self.diag),
                )
            )
        elif name == "BombPlantStartRPC" and "spike_interactions" not in self.views:
            self.events.append(item(t=t, kind="planting", p=self.pawns.get(values.get("Planter"))))
        elif name == "BombDefusedRPC":
            self.rounds.defusers.append((t, self.pawns.get(values.get("DefusingCharacter"))))
        elif name == "Owner" and "BombEquippable" in cls and "spike_carrier" not in self.views:
            p = self.pawns.get(value)
            owner = self.source.classes.get(value, "")
            if p or "GroundPickup" in owner or "PickupProjectile" in owner:
                end = self.effects.end(actor, t)
                pose = {} if p else self.effects.dropped(value, t, end)
                self.carriers.append(item(t=t, kind="carry" if p else "drop", p=p, end=end, **pose))
            elif value:
                self.diag["unresolvedCarrier"] += 1
                self.carriers.append(item(t=t))
        elif "TimedBomb" in cls:
            if name == "CurrentDefuser" and value is not None and "spike_interactions" not in self.views:
                self.events.append(item(t=t, kind="defusing", p=self.pawns.get(value), active=bool(value)))
            if name in ("TimeRemainingToExplode", "DefuseProgress") and finite(value):
                self.events.append(
                    item(t=t, kind="fuse" if name.startswith("Time") else "progress", seconds=value)
                )

    def damage_source(self, values):
        source = values.get("EquippableUsed")
        if source:
            path = self.source.classes.get(source) or self.source.registry.get(source, (None,))[0]
        else:
            causer = values.get("DamageCauser")
            path = self.source.classes.get(causer) or self.source.registry.get(causer, (None,))[0]
            if "/Ability_" not in (path or ""):
                path = None
        damage_type = self.source.registry.get(values.get("DamageType"), (None,))[0]
        return damage_label(None, path, damage_type)

    def damage(self, t, victim, damager, name, amount, at, killed, bone, pen, taken, credit):
        if not victim or not finite(amount):
            return
        self.events.append(
            item(
                t=t,
                kind="damage",
                p=damager,
                target=victim,
                at=at,
                weapon=name,
                amount=amount,
                taken=quantity(taken),
                credit=credit if killed is True and credit != damager else None,
                lethal=killed if type(killed) is bool else None,
                wallbang=pen if type(pen) is bool else None,
                head=bone.lower() == "head" if isinstance(bone, str) else None,
            )
        )

    def enrich(self):
        for row in self.views.get("ability_resources", ()):
            p = self.states.get(row["state"])
            if not p or p != self.pawns.get(row["body"]):
                self.diag["unplacedCast"] += 1
                continue
            at = xyz(row["location"], self.diag)
            self.rounds.casts.append(
                Cast(p, row["round"], row["slot"], row["clock"], row["phase"], at, row["time_ms"])
            )
        for row in self.views.get("lives", ()):
            p = self.states.get(row["state"])
            if (
                row["function"] == "MulticastReceivePlayerResurrectEvent"
                and p
                and p == self.pawns.get(row["body"])
            ):
                self.events.append(
                    item(t=row["time_ms"], kind="revive", p=p, caster=self.states.get(row["caster"]))
                )
        for row in self.views.get("spike_interactions", ()):
            start, end = row["start_time_ms"], row["end_time_ms"]
            if not timestamp(start) or (end is not None and (not timestamp(end) or end < start)):
                self.diag["unplacedAttempts"] += 1
                continue
            plant = row["kind"] == "plant"
            outcome = row["outcome"]
            self.events.append(
                item(
                    t=start,
                    end=end,
                    kind="planting" if plant else "defusing",
                    p=self.pawns.get(row["planter_net_guid"] if plant else row["defuser_net_guid"]),
                    outcome=outcome
                    if outcome
                    in ("planted", "cancelled", "superseded", "open_at_end", "completed", "bomb_closed")
                    else None,
                )
            )
        for row in self.views.get("damage_events", ()):
            self.damage(
                row["time_ms"],
                self.pawns.get(row["victim_actor_net_guid"]),
                self.states.get(row["damager_player_state"]),
                damage_label(row["weapon_name"], row.get("weapon_class_path"), row.get("damage_type_name")),
                row["damage_dealt"],
                coords(row, "impact", self.diag),
                row["killed"],
                row["bone"],
                row["wallbang"],
                row.get("damage_taken"),
                self.states.get(row.get("kill_credit_player_state")),
            )
        for row in self.views.get("spike_carrier", ()):
            p = self.pawns.get(row["carrier_pawn_guid"])
            if p or row["holder_kind"] == "loose":
                pose = {} if p else self.effects.dropped(row["owner_net_guid"], row["from_ms"], row["to_ms"])
                self.carriers.append(
                    item(t=row["from_ms"], end=row["to_ms"], kind="carry" if p else "drop", p=p, **pose)
                )
            else:
                self.diag["unresolvedCarrier"] += 1
        self.carriers.sort(key=lambda e: e["t"])
        for a, b in pairwise(self.carriers):
            a["end"] = min(a.get("end", b["t"]), b["t"])
        self.events.extend(e for e in self.carriers if e.get("kind"))
        for row in self.views.get("firing", ()):
            f = row["firing"]
            p = self.pawns.get(f["character_net_guid"])
            if not p:
                self.diag["unresolvedShooter"] += 1
                continue
            vectors = f.get("attack_vectors") or []
            self.events.append(
                item(
                    t=row["time_ms"],
                    p=p,
                    kind="shot",
                    at=xyz(row["position"], self.diag),
                    vector=xyz(vectors[0], self.diag) if vectors else None,
                    weapon=weapon(f["weapon_class"]),
                    ammo=quantity(f.get("ammo_remaining")),
                    burst=quantity(f.get("burst_shot_number")),
                )
            )
        for row in self.views.get("blinds", ()):
            p = self.pawns.get(row["actor_net_guid"])
            if p and row["status"] == "decoded" and row["invalidated_at"] is None:
                if row.get("target", row["actor_net_guid"]) != row["actor_net_guid"]:
                    continue
                caster = self.pawns.get(row.get("instigator"))
                if row.get("caster", row["instigator"]) != row["instigator"]:
                    caster = None
                self.events.append(
                    item(
                        t=row["time_ms"],
                        kind="blind",
                        p=caster or p,
                        target=p if caster else None,
                        slot=row.get("slot") if caster else None,
                        at=xyz(row.get("position"), self.diag),
                        seconds=quantity(row.get("duration")),
                        end=(row["end"] or {}).get("time_ms"),
                    )
                )
        self.geometry()

    def geometry(self):
        for guid, points in self.walls.items():
            self.effects.wall(guid, points)
        self.effects.attribute(self.pawns, self.players)
        self.events.extend(self.effects.zones)
        cells = {}
        for row in self.views.get("ground_volumes", ()):
            if row["population"] != "fields":
                continue
            key = (row["object_net_guid"], row["item_id"])
            t = row["time_ms"]
            previous = cells.get(key)
            if previous:
                previous["end"] = min(previous.get("end", t), t)
            hull = (row["hull"] or {}).get("points_xy")
            if hull and len(hull) >= 3 and _valid_point(hull):
                event = item(
                    t=t,
                    kind="patch",
                    points=hull,
                    end=self.effects.end(row["actor_net_guid"], t),
                    active=row["fields"].get("bIsActive"),
                    **self.effects.inherit(row["actor_net_guid"], t),
                )
                cells[key] = event
                self.events.append(event)
        grids = {}
        for row in self.views.get("cellular_patches", ()):
            grid = row["event"]
            if row.get("population") not in (None, "fields") or row["status"] != "decoded" or not grid:
                continue
            key = row["actor_net_guid"], row.get("object_net_guid")
            previous = grids.pop(key, None)
            if previous:
                previous["end"] = min(previous.get("end", row["time_ms"]), row["time_ms"])
            if not grid["patch_is_valid"]:
                continue
            pts = [node["world_xy"] for node in grid["nodes"] if node.get("world_xy") and node["status"] == 3]
            if pts and _valid_point(pts):
                self.events.append(
                    item(
                        t=row["time_ms"],
                        kind="cells",
                        points=pts,
                        estimate=True,
                        **self.effects.inherit(row["actor_net_guid"], row["time_ms"]),
                        end=self.effects.end(row["actor_net_guid"], row["time_ms"]),
                    )
                )
                grids[key] = self.events[-1]


def pack(root: Path, *, redact=True, hz=12, tools=None, version=None) -> dict:
    """Read a completed export. No executable is run unless a tools directory is supplied."""
    if type(hz) is not int or not 0 <= hz <= 1000:
        raise ValueError("Export sampling rate must be between 0 and 1000")
    source = Export(Path(root).resolve())
    manifest, level = public(source.manifest)
    provenance = {
        "source": "vrfkit",
        "vrfkitVersion": version_text(version) or manifest.get("vrfkit_version"),
        "build": manifest.get("replay_build"),
        "manifest": manifest,
        "redacted": redact,
        "sampleHz": hz,
        "tables": source.tables,
        "diagnostics": source.diag,
        "extractors": {},
        "notes": [],
    }
    views = collect(source.root, Path(tools).resolve() if tools else None, provenance)
    projection = Projection(source, views, redact)
    projection.read()
    tracks = source.tracks(projection.pawns, hz)
    projection.enrich()
    rounds = projection.rounds.segments(tracks, projection.last_t, projection.events)
    projection.rounds.timeline(rounds, projection.events)
    attach_engagements(views.get("engagements"), rounds, projection.events, projection.states, source.diag)
    match_hits(rounds, projection.events, source.diag)
    shields = projection.inventory.attach(rounds, projection.pawns, source.classes)
    projection.changes.extend(projection.inventory.equipment)
    projection.changes.extend(armor_changes(views.get("armor", ()), projection.pawns, source.diag, shields))
    projection.changes.sort(key=lambda e: e["t"])
    bundle = {
        "format": "vrfview",
        "version": 1,
        "map": level,
        "players": projection.players,
        "tracks": tracks,
        "rounds": rounds,
        "states": projection.changes,
        "events": projection.events,
        "provenance": provenance,
    }
    coverage(bundle, source, views)
    if source.diag["unsegmented"]:
        provenance["notes"].append(
            "No played round boundaries were available. Showing one recording interval."
        )
    if "quality" not in manifest:
        provenance["notes"].append("Source quality counters are unavailable.")
    if not provenance["vrfkitVersion"]:
        provenance["notes"].append("Export did not identify the vrfkit binary version.")
    if not redact:
        provenance["notes"].append("Private bundle. Player labels can contain account identifiers.")
    return bundle
