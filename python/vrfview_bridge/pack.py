"""Project vrfkit main-stream observations to the portable v1 replay contract."""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from pathlib import Path

from .effects import Effects
from .observations import (
    agent,
    armor_changes,
    coords,
    coverage,
    event_groups,
    identity,
    item,
    shot,
    snapshot_fields,
    tag_table,
    weapon,
    xyz,
)
from .source import Export, finite, public
from .views import collect

TEAMS = ("Red", "Blue")
OUTCOMES = {"elimination", "defuse", "detonation", "time_expired", "bomb_detonated", "surrendered"}
TIMELINE = {
    "characterDeath": "kill",
    "spikePlanted": "plant",
    "spikeDefused": "defuse",
    "spikeExploded": "explode",
    "switchTeams": "switch",
}
SCALARS = {"Money": "credits", "NumUltimatePoints": "ult", "AggregateAssists": "assists"}


def _site(n):
    return "ABC"[n] if type(n) is int and 0 <= n < 3 else None


def observed_site(reports, located, diag):
    """An omitted site on a decoded plant has the UE enum default. A raw fallback does not."""
    names = {name for name in reports if name is not None}
    if len(names) > 1:
        diag["conflictingPlantSite"] += 1
        return None
    if names:
        return names.pop()
    if not reports and located:
        diag["omittedPlantSite"] += 1
        return "A"
    diag["unknownPlantSite"] += 1
    return None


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
        self.ends = self.effects.ends
        self.active_ult = {}
        self.tags = tag_table(source.manifest)
        self.events, self.changes = [], []
        self.results, self.phases = defaultdict(dict), defaultdict(list)
        self.plants, self.defusers, self.carriers = [], [], []
        self.site_reports = []
        self.casts, self.walls = {}, defaultdict(list)
        self.teams = defaultdict(set)
        self.last_t = 0

    def read(self):
        for t, actor, name, values in event_groups(self.source):
            self.last_t = max(self.last_t, t)
            value = values.get("")
            state, body = self.states.get(actor), self.pawns.get(actor)
            self.effects.observe(actor, t, name, value)
            if name == "241" and state and value:
                self.teams[state].add(value)
            elif name == "SpawnedCharacter" and state and value and value not in self.pawns:
                # Older manifests may only carry the most recent pawn.
                if not self.diag["ambiguousPawns"]:
                    self.pawns[value] = state
                    player = self.players[state - 1]
                    player["agent"] = player["agent"] or agent(self.source.classes.get(value))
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
                self.changes.append({"t": t, "p": body, "weapon": weapon(self.source.classes.get(value))})
            elif name == "MulticastSetPhase":
                self.phases[values.get("NewPhase")].append(t)
            elif name.startswith("RoundResults["):
                self.results[name].update(values)
            elif name.startswith("MulticastNotifyDamage_") and body and "damage_events" not in self.views:
                self.damage(
                    t,
                    body,
                    self.states.get(values.get("DamagerPlayerState")),
                    weapon(self.source.classes.get(values.get("EquippableUsed"))),
                    values.get("DamageDealt"),
                    xyz(values.get("DamageImpactLocation"), self.diag),
                    values.get("bDamageKilledTarget"),
                    values.get("DamagedBone"),
                    values.get("bIsWallPenetration"),
                )
            elif name == "ReplayPlayContinuousEffectAtLocation" and "firing" not in self.views:
                event = shot(self.source, t, values, self.tags, self.states)
                if event:
                    self.events.append(event)
            elif name == "MulticastReceivePlayerResurrectEvent":
                p = self.states.get(values.get("ResurrectedPlayer"))
                if p:
                    self.events.append(item(t=t, kind="revive", p=p))
            elif name.startswith("AbilityCastsThisRound["):
                p = self.subjects.get(values.get("Player"))
                clock, slot, number = (values.get(k) for k in ("CastTime", "Slot", "Round"))
                if p and all(finite(x) for x in (clock, number, slot)):
                    self.casts[p, number, slot, clock] = xyz(values.get("CastLocation"), self.diag)
            elif name == "MulticastAddSmokeScreenPoint":
                point = xyz(values.get("Translation"), self.diag)
                if point:
                    self.walls[actor].append((t, point))
            else:
                self.objective(t, actor, name, values)
            if body and name.startswith("Multicast"):
                self.changes.extend(snapshot_fields(self.source, body, t, values))

        for p, teams in self.teams.items():
            if len(teams) == 1:
                self.players[p - 1]["team"] = next(iter(teams))
            else:
                self.diag["conflictingTeam"] += 1

    def objective(self, t, actor, name, values):
        value = values.get("")
        cls = self.source.classes.get(actor, "")
        if name == "PlantedAtSite":
            self.site_reports.append((t, _site(value)))
        elif name == "BombPlantedRPC":
            if "" in values or "PlantSite" in values:
                self.site_reports.append((t, _site(values.get("PlantSite"))))
            self.plants.append(
                item(
                    t=t,
                    p=self.pawns.get(values.get("BombPlanter")),
                    at=xyz(values.get("PlantLocation"), self.diag),
                )
            )
        elif name == "BombPlantStartRPC" and "spike_interactions" not in self.views:
            self.events.append(item(t=t, kind="planting", p=self.pawns.get(values.get("Planter"))))
        elif name == "BombDefusedRPC":
            self.defusers.append((t, self.pawns.get(values.get("DefusingCharacter"))))
        elif name == "Owner" and "BombEquippable" in cls and "spike_carrier" not in self.views:
            p = self.pawns.get(value)
            owner = self.source.classes.get(value, "")
            if p or "GroundPickup" in owner or "PickupProjectile" in owner:
                end = self.ends.get(actor)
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

    def damage(self, t, victim, damager, name, amount, at, killed, bone, pen):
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
                lethal=killed,
                wallbang=pen,
                head=bone.lower() == "head" if isinstance(bone, str) else None,
            )
        )

    def enrich(self):
        self.changes.extend(armor_changes(self.views.get("armor", ()), self.pawns, self.diag))
        for row in self.views.get("spike_interactions", ()):
            start, end = row["start_time_ms"], row["end_time_ms"]
            if start is None or (end is not None and end < start):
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
                row["weapon_name"],
                row["damage_dealt"],
                coords(row, "impact", self.diag),
                row["killed"],
                row["bone"],
                row["wallbang"],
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
        for a, b in zip(self.carriers, self.carriers[1:]):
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
                    ammo=f.get("ammo_remaining"),
                    burst=f.get("burst_shot_number"),
                )
            )
        for row in self.views.get("blinds", ()):
            p = self.pawns.get(row["actor_net_guid"])
            if p and row["status"] == "decoded" and not row["invalidated_at"]:
                caster = self.pawns.get(row.get("instigator"))
                self.events.append(
                    item(
                        t=row["time_ms"],
                        kind="blind",
                        p=caster or p,
                        target=p if caster else None,
                        slot=row.get("slot") if caster else None,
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
                previous["end"] = t
            hull = (row["hull"] or {}).get("points_xy")
            if hull and len(hull) >= 3 and _valid_point(hull):
                event = item(
                    t=t,
                    kind="patch",
                    points=hull,
                    end=self.ends.get(row["actor_net_guid"]),
                    active=row["fields"].get("bIsActive"),
                    **self.effects.inherit(row["actor_net_guid"], t),
                )
                cells[key] = event
                self.events.append(event)
        for row in self.views.get("cellular_patches", ()):
            grid = row["event"]
            if row["status"] != "decoded" or not grid or not grid["patch_is_valid"]:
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
                        end=self.ends.get(row["actor_net_guid"]),
                    )
                )

    def rounds(self, tracks):
        starts = [(r["time1"], r.get("word0")) for r in self.source.timeline if r["group"] == "roundStarted"]
        if not starts:
            starts = [(t, None) for t in self.phases[3]]
        if not starts:
            self.diag["unsegmented"] += 1
            starts = [(min(tr["samples"][0] for tr in tracks), None)]
        end = max(
            self.source.manifest.get("duration_ms") or 0,
            self.last_t,
            max((r["time1"] for r in self.source.timeline), default=0),
            max(tr["samples"][-6] for tr in tracks),
            starts[-1][0] + 1,
        )
        results = {v.get("RoundNumber"): v for v in self.results.values() if "RoundNumber" in v}
        checked = {r["round_number"]: r for r in self.views.get("rounds", ())}
        rounds = []
        for index, (start, number) in enumerate(starts):
            stop = starts[index + 1][0] if index + 1 < len(starts) else end
            if stop <= start:
                raise ValueError("Export contains duplicate or reversed round boundaries")
            trusted = checked.get(number, {})
            entry = results.get(number, {})
            result = trusted.get("result", entry.get("RoundResult"))
            winner = trusted.get("winning_team", entry.get("WinningTeam"))
            role = entry.get("WinningTeamRole")
            attack = trusted.get("attacker_team")
            if not attack and winner in TEAMS and role in ("attacker", "defender"):
                attack = winner if role == "attacker" else TEAMS[1 - TEAMS.index(winner)]
            live = trusted.get("buy_end_ms") or next((t for t in self.phases[4] if start <= t < stop), None)
            post = trusted.get("post_round_ms") or next(
                (t for t in self.phases[5] if start <= t < stop), None
            )
            rounds.append(
                item(
                    number=index + 1,
                    sourceNumber=number,
                    start=start,
                    end=stop,
                    live=live,
                    post=post,
                    attack=attack if attack in TEAMS else None,
                    winner=winner if winner in TEAMS else None,
                    result=result if result in OUTCOMES else None,
                )
            )
        for (p, number, slot, clock), at in self.casts.items():
            segment = next((r for r in rounds if r.get("sourceNumber") == number), {})
            if "live" in segment:
                t = segment["live"] + round(clock * 1000)
                if segment["start"] <= t < segment["end"]:
                    self.events.append(item(t=t, p=p, kind="ability", slot=slot, at=at))
                    continue
            self.diag["unplacedCast"] += 1
        return rounds

    def timeline(self, rounds):
        starts = [r["start"] for r in rounds]
        trusted = {r["round_number"]: r for r in self.views.get("rounds", ())}
        lethal = defaultdict(list)
        for event in self.events:
            if event.get("lethal"):
                lethal[event["target"]].append(event)
        for row in self.source.timeline:
            if row["group"] == "characterUltimateUsed":
                # Repeated event markers alone cannot establish activation count.
                self.diag["ultimateMarkers"] += 1
            t, kind = row["time1"], TIMELINE.get(row["group"])
            if not kind:
                continue
            index = bisect_right(starts, t) - 1
            if index < 0:
                self.diag["preRoundEvent"] += 1
                continue
            segment = rounds[index]
            checked = trusted.get(segment.get("sourceNumber"))
            event = {"kind": kind, "t": t}
            if kind == "kill":
                if "payload_name" in row and not row["payload_name"]:
                    self.diag["unverifiedEventLayout"] += 1
                else:
                    event.update(item(p=self.pawns.get(row.get("word0"))))
                    victim = self.pawns.get(row.get("word1"))
                    event.update(item(target=victim))
                    matches = [e for e in lethal[victim] if abs(e["t"] - t) <= 100]
                    if len(matches) == 1 and (
                        not event.get("p") or not matches[0].get("p") or event["p"] == matches[0]["p"]
                    ):
                        event.update(
                            {
                                k: matches[0][k]
                                for k in ("head", "weapon", "wallbang", "at")
                                if k in matches[0]
                            }
                        )
                    else:
                        self.diag["unmatchedKillDamage"] += 1
            elif kind == "plant":
                plants = [e for e in self.plants if segment["start"] <= e["t"] < segment["end"]]
                if len(plants) == 1:
                    event.update({k: v for k, v in plants[0].items() if k != "t"})
                if checked and checked["plant_ms"] == t:
                    event.update(
                        item(
                            at=coords(checked, "plant", self.diag),
                            p=self.pawns.get(checked["planter_guid"]),
                            site=_site(checked["plant_site"]),
                        )
                    )
                else:
                    reports = [
                        site for ms, site in self.site_reports if segment["start"] <= ms < segment["end"]
                    ]
                    event.update(item(site=observed_site(reports, "at" in event, self.diag)))
            elif kind == "defuse":
                found = [p for time, p in self.defusers if segment["start"] <= time < segment["end"]]
                if len(found) == 1:
                    event.update(item(p=found[0]))
                if checked:
                    event.update(item(p=self.pawns.get(checked["defuser_guid"])))
            self.events.append(event)
        self.events.sort(key=lambda e: e["t"])
        self.changes.sort(key=lambda e: e["t"])


def pack(root: Path, *, redact=True, hz=12, tools=None, version=None) -> dict:
    """Read a completed export. No executable is run unless a tools directory is supplied."""
    if not 0 <= hz <= 1000:
        raise ValueError("Export sampling rate must be between 0 and 1000")
    source = Export(Path(root).resolve())
    manifest, level = public(source.manifest)
    provenance = {
        "source": "vrfkit",
        "vrfkitVersion": version or manifest.get("vrfkit_version"),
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
    rounds = projection.rounds(tracks)
    projection.timeline(rounds)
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
