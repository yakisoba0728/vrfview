"""Project vrfkit main-stream observations to the portable v1 replay contract."""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path

from .combat import attach_engagements, hit_flags, match_hits
from .coverage import coverage
from .effects import Effects
from .firearms import Firearms
from .inventory import Inventory
from .lifetimes import path_at
from .observations import (
    coords,
    damage_label,
    event_groups,
    identity,
    item,
    quantity,
    reset_pose,
    shot,
    shot_directions,
    tag_table,
    weapon,
    xyz,
)
from .rounds import Cast, CastArrays, RoundLog
from .source import WALL_RPCS, Export, finite, public, timestamp, version_text
from .spike import SpikeLog
from .targeting import map_targets
from .views import collect
from .vitals import ShieldReadings, armor_changes, snapshot_fields

SCALARS = {"Money": "credits", "NumUltimatePoints": "ult", "AggregateAssists": "assists"}


class Projection:
    def __init__(self, source, views, redact):
        self.source, self.views = source, views
        self.diag = source.diag
        self.players, self.states, self.pawns, self.subjects = identity(source, redact)
        self.effects = Effects(source, views)
        self.active_ult = {}
        self.increases = Counter()
        self.tags = tag_table(source.manifest)
        self.events, self.changes = [], []
        self.balances, self.resets = [], []
        self.shields = None if "armor" in views else ShieldReadings(source)
        self.ammo = []
        self.rounds = RoundLog(source, views, self.pawns)
        self.inventory = Inventory()
        plants = (r["time1"] for r in source.timeline if r["group"] == "spikePlanted")
        self.spike = SpikeLog(self.effects, views, self.players, self.pawns, plants)
        self.teams = defaultdict(set)
        self.last_t = 0

    def read(self):
        casts = CastArrays(
            self.subjects,
            self.diag,
            lambda actor, t: self.effects.cast_owner(actor, t, self.pawns, self.states),
        )
        kills = {}
        recovered, timer_ends = set(), set()
        guns = None if "firearms" in self.views else Firearms()
        for t, actor, component, name, values, order in event_groups(self.source, self.inventory, self.views):
            ordinal = order.ordinal
            self.last_t = max(self.last_t, t)
            value = values.get("")
            state, body = self.states.get(actor), self.pawns.get(actor)
            self.effects.observe(actor, t, name, value)
            if guns:
                self.ammo.extend(guns.direct(self.source.registry, t, actor, name, value, component))
            if name == "241" and state and value:
                self.teams[state].add(value)
            elif name == "SpawnedCharacter" and state and self.pawns.get(value) == state:
                self.inventory.spawn(t, value)
            elif name in SCALARS and state and finite(value):
                self.changes.append({"t": t, "p": state, SCALARS[name]: value})
            elif name == "AggregateKills" and state and timestamp(value):
                if state in kills and value > kills[state]:
                    self.increases[state, t] += value - kills[state]
                kills[state] = value
            elif name == "bUltimateActive" and state and type(value) is bool:
                if value and state not in self.active_ult:
                    event = self.active_ult[state] = item(t=t, kind="ultimate", p=state)
                    self.events.append(event)
                elif not value and state in self.active_ult:
                    event = self.active_ult.pop(state)
                    if t >= event["t"]:
                        event["end"] = t
            elif name in ("CurrentEquippable", "NewCurrentEquippable") and body and value is not None:
                self.inventory.equip(t, actor, value, legacy=name == "CurrentEquippable")
            elif name == "MulticastSetPhase":
                self.rounds.phases[values.get("NewPhase")].append(t)
            elif name.startswith("RoundResults["):
                self.rounds.results[name].update(values)
            elif name.startswith("MulticastNotifyDamage_") and body and "damage_events" not in self.views:
                self.damage(
                    t,
                    body,
                    self.states.get(values.get("DamagerPlayerState")),
                    self.damage_source(t, values),
                    values.get("DamageDealt"),
                    xyz(values.get("DamageImpactLocation"), self.diag),
                    values.get("bDamageKilledTarget"),
                    values.get("DamageTaken"),
                    self.states.get(values.get("KillCreditPlayerState")),
                    hit_flags(
                        values.get("RegionalDamage"),
                        values.get("DamagedBone"),
                        values.get("bEquippableUsedZoomed"),
                        values.get("bIsWallPenetration"),
                    ),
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
            elif name == "MulticastResetForRespawn":
                if pose := reset_pose(self.source, t, values, self.pawns, self.effects, order.packet):
                    self.resets.append(pose)
            elif name.startswith("MulticastReceivePlayerTemporaryDeathEvent"):
                if p := self.states.get(values.get("DownedPlayer")):
                    self.temporary(t, p, values.get("bRecoversInstantly"))
            elif name == "MulticastRecoverWhileDowned" and body:
                recovered.add((t, body))
            elif name == "MulticastEndDownedTimer" and state:
                timer_ends.add((t, state))
            elif name.startswith("AbilityCastsThisRound"):
                casts.observe(t, actor, component, name, values, order.packet)
            elif self.shields and name in ("MulticastNotifySetLife", "CurrentRegenPool"):
                self.shields.observe(t, actor, component, name, values, ordinal)
            elif name in WALL_RPCS:
                self.effects.wall_call(actor, t, name, values)
            elif name == "MulticastAddSmokeScreenPoint":
                point = xyz(values.get("Translation"), self.diag)
                if point:
                    self.effects.walls[actor].append((t, point))
            else:
                self.spike.observe(t, actor, component, name, values, self.events, order)
            if body and name.startswith("Multicast"):
                self.changes.extend(
                    snapshot_fields(self.source, body, actor, t, values, ordinal, self.balances)
                )

        for t, p in sorted(recovered & timer_ends):
            if self.players[p - 1]["agent"] == "Grenadier":
                self.changes.append({"t": t, "p": p, "temporary": None})
        self.rounds.casts.extend(casts.confirmed())
        for p, teams in self.teams.items():
            if len(teams) == 1:
                self.players[p - 1]["team"] = next(iter(teams))
            else:
                self.diag["conflictingTeam"] += 1

    def temporary(self, t, p, instant):
        if instant is True:
            self.changes.append({"t": t, "p": p, "temporary": "instant"})
        elif self.players[p - 1]["agent"] == "Grenadier":
            self.changes.append({"t": t, "p": p, "temporary": "down"})

    def tracks(self, hz):
        boundaries = {
            row["time1"] for row in self.source.timeline if row["group"] in ("roundStarted", "characterDeath")
        }
        boundaries.update(t for times in self.rounds.phases.values() for t in times)
        boundaries.update(e["t"] for e in self.events if e["kind"] == "revive")
        boundaries.update(s["t"] for s in self.changes if "temporary" in s)
        resets = defaultdict(list)
        for row in self.views.get("lives", self.resets):
            if row.get("function", "MulticastResetForRespawn") != "MulticastResetForRespawn":
                continue
            t = row["time_ms"]
            boundaries.add(t)
            p = self.pawns.get(row["body"])
            if not p or "state" in row and p != self.states.get(row["state"]):
                continue
            at = xyz(row.get("at"), self.diag)
            if (
                not at
                or not finite(row.get("yaw"))
                or abs(at[0] + 50000) <= 2000
                and abs(at[2] + 49900) <= 2000
            ):
                row["at"] = None
            resets[p].append(row)
        tracks = self.source.tracks(
            self.pawns, hz, boundaries=sorted(boundaries), summons=self.effects.pawn_tracks, resets=resets
        )
        self.effects.attach_movement()
        return tracks

    def damage_source(self, t, values):
        source = values.get("EquippableUsed")
        if source:
            path = (
                path_at(self.source.classes, source, t, item=True)
                or self.source.registry.get(source, (None,))[0]
            )
        else:
            causer = values.get("DamageCauser")
            path = (
                path_at(self.source.classes, causer, t, item=True)
                or self.source.registry.get(causer, (None,))[0]
            )
            if "/Ability_" not in (path or ""):
                path = None
        damage_type = self.source.registry.get(values.get("DamageType"), (None,))[0]
        return damage_label(None, path, damage_type)

    def damage(self, t, victim, damager, name, amount, at, killed, taken, credit, flags):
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
                **flags,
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
            if "instant" in row and p and p == self.pawns.get(row["body"]):
                self.temporary(row["time_ms"], p, row["instant"])
            if (
                row["function"] == "MulticastReceivePlayerResurrectEvent"
                and p
                and p == self.pawns.get(row["body"])
            ):
                self.events.append(
                    item(t=row["time_ms"], kind="revive", p=p, caster=self.states.get(row["caster"]))
                )
        self.spike.enrich(self.events)
        for row in self.views.get("damage_events", ()):
            self.damage(
                row["time_ms"],
                self.pawns.get(row["victim_actor_net_guid"]),
                self.states.get(row["damager_player_state"]),
                damage_label(row["weapon_name"], row.get("weapon_class_path"), row.get("damage_type_name")),
                row["damage_dealt"],
                coords(row, "impact", self.diag),
                row["killed"],
                row.get("damage_taken"),
                self.states.get(row.get("kill_credit_player_state")),
                hit_flags(row.get("regional_damage"), row["bone"], row.get("is_zoomed"), row["wallbang"]),
            )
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
                    **shot_directions(vectors, self.diag),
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
        self.effects.attribute(self.pawns, self.players)
        self.events.extend(self.effects.zones)
        self.events.extend(self.effects.footprints(self.views))


def pack(root: Path, *, redact=True, hz=12, tools=None, version=None) -> dict:
    """Read a completed export. No executable is run unless a tools directory is supplied."""
    if type(hz) is not int or not 0 <= hz <= 1000:
        raise ValueError("Export sampling rate must be between 0 and 1000")
    source = Export(Path(root).resolve())
    manifest, level = public(source.manifest, source.diag)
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
    tracks = projection.tracks(hz)
    projection.enrich()
    targets = views.get("map_targeting", ())
    last_t = max(projection.last_t, max((row["time_ms"] for row in targets), default=0))
    rounds = projection.rounds.segments(tracks, last_t, projection.events)
    projection.events.extend(
        map_targets(
            targets,
            projection.effects,
            projection.players,
            projection.pawns,
            projection.subjects,
            tracks,
            rounds,
        )
    )
    projection.rounds.timeline(rounds, projection.events, projection.spike)
    attach_engagements(views.get("engagements"), rounds, projection.events, projection.states, source.diag)
    match_hits(rounds, projection.events, source.diag, projection.increases)
    shields = projection.inventory.attach(rounds, projection.pawns, source.classes, projection.events)
    projection.changes.extend(projection.inventory.equipment)
    for row in views.get("firearms", projection.ammo):
        if (p := projection.pawns.get(row["body"])) and projection.inventory.held(p, row):
            fields = {k: row[k] for k in ("magazineAmmo", "reserveAmmo", "reloading") if k in row}
            projection.changes.append({"t": row["time_ms"], "p": p, **fields})
    readings = projection.shields.entries if projection.shields else views["armor"]
    projection.changes.extend(
        armor_changes(readings, projection.pawns, source.diag, shields, projection.balances)
    )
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
    coverage(bundle, source, views, projection.resets)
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
