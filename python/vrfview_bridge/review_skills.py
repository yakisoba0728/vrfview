"""Keep the owner and the recorded Instigator chain separate, scoped to live actor generations."""

from __future__ import annotations

from bisect import bisect_right
from collections import Counter, defaultdict

from .observations import CHECKSUMS, SCREEN, class_name
from .review_receipts import MAX_SAMPLES, integer, require
from .review_receipts import rows as receipts
from .source import COLUMNS, rows, timestamp

FIELDS = ("Owner", "Instigator", "SpawnedCharacter", "PlayerState", "WallActivated")
EFFECTS = {"ability", "wall", "smoke", "ground", "trap", "patch", "cells", "blind"}


def _declarations(groups):
    by_path = {}
    for group in groups:
        path = group.get("path")
        if not isinstance(path, str) or not path.startswith("/Game/"):
            continue
        if path in by_path:
            by_path[path] = {}
            continue
        fields = group.get("fields", [])
        names = Counter(field.get("name") for field in fields)
        handles = Counter(field.get("handle") for field in fields)
        by_path[path] = {
            field["name"]: field["handle"]
            for field in fields
            if field.get("name") in FIELDS
            and names[field["name"]] == 1
            and timestamp(field.get("handle"))
            and handles[field["handle"]] == 1
            and CHECKSUMS[field["name"]] == field.get("compatible_checksum")
        }
    return by_path


class Bindings:
    def __init__(self, c, records):
        self.c = c
        self.references = defaultdict(list)
        self.bad = set()
        self.paths = _declarations(c.core.source.manifest["net_field_export_groups"])
        for i, row in enumerate(records):
            require(i < MAX_SAMPLES)
            self.observe(row)

    def observe(self, row):
        t, actor, packet = row["time_ms"], row["actor_net_guid"], row["packet_id"]
        life = self.c.life(actor, t, packet)
        if not life:
            return
        field = row["field_name"]
        key = (life.opening, field)
        path = life.row.get("class_path")
        handle = self.paths.get(path, {}).get(field)
        if (
            handle is None
            or row.get("handle") != handle
            or row.get("group_path") != path
            or row.get("object_net_guid") is not None
            or life.row.get("channel_index") != row.get("channel_index")
            or not timestamp(row.get("channel_index"))
            or row.get("compatible_checksum") != CHECKSUMS[field]
        ):
            self.bad.add(key)
            return
        toggle = field == "WallActivated"
        value = row.get("value_bool" if toggle else "value_i64")
        if (
            toggle
            and (type(value) is not bool or class_name(path) != SCREEN)
            or not toggle
            and (not timestamp(value) or value % 2 or value == actor)
        ):
            self.bad.add(key)
            return
        writes = self.references[key]
        if writes and (
            writes[-1][0] > t or writes[-1][1] > packet or (writes[-1][0] == t and writes[-1][2] != value)
        ):
            self.bad.add(key)
            return
        writes.append((t, packet, value, row.get("physical_row_ordinal")))

    def values(self, life, field):
        key = (life.opening, field)
        return () if key in self.bad else self.references.get(key, ())

    def ref(self, actor, field, t, proof=None, link=None):
        if not actor or not (life := self.c.life(actor, t)):
            return None
        history = self.values(life, field)
        at = bisect_right(history, t, key=lambda r: r[0]) - 1
        if at < 0:
            return None
        stamp, packet, target, ordinal = history[at]
        if proof and (link != ordinal or stamp > proof["t"] or packet > proof["packet"]):
            return None
        target_life = self.c.life(target, t) if target else None
        if target_life and target_life.contains(stamp, packet):
            return target
        return None

    def player(self, body, time):
        if not body or not (player := self.c.body(body)):
            return None
        state = self.ref(body, "PlayerState", time)
        if not state or self.c.player(state) != player or self.ref(state, "SpawnedCharacter", time) != body:
            return None
        return player

    def instigator(self, actor, time):
        first = self.ref(actor, "Instigator", time)
        if direct := self.player(first, time):
            return direct, 1
        if not first or first in self.c.core.pawns or first in self.c.core.states:
            return None, None
        life = self.c.life(first, time)
        path = (life and life.row.get("class_path")) or ""
        if not path.startswith("/Game/Characters/"):
            return None, None
        second = self.ref(first, "Instigator", time)
        if second != actor and (p := self.player(second, time)):
            return p, 2
        return None, None

    def confirmed(self, actor, t, proof):
        # Re-read each exact declaration, physical field row and reciprocal player/body link.
        for ordinal in proof["links"]:
            actor = self.ref(actor, "Instigator", t, proof, ordinal)
            if not actor:
                return None
        if actor != proof["body"]:
            return None
        state = self.ref(actor, "PlayerState", t, proof, proof["state"])
        if state != proof["player"] or self.ref(state, "SpawnedCharacter", t, proof, proof["spawn"]) != actor:
            return None
        if (player := self.c.player(state)) and player == self.c.body(actor):
            return player
        return None

    def lineage(self, actor, life, event, verified):
        start = event["t"]
        stamps = {start}
        for field in ("Instigator", "Owner"):
            stamps.update(t for t, _, _, _ in self.values(life, field) if t >= start)
        candidates = {}
        if verified is not None:
            for proof in verified.get(life.opening, ()):
                if proof["end"] is None or start < proof["end"]:
                    candidates[max(start, proof["t"])] = proof
            stamps.update(candidates)
        owner_only = None
        for t in sorted(stamps):
            if (
                self.c.segment(t) is not self.c.segment(start)
                or t >= event.get("end", float("inf"))
                or self.c.life(actor, t) is not life
            ):
                break
            owner = self.player(self.ref(actor, "Owner", t), t)
            caster, hops = None, None
            if verified is None:
                caster, hops = self.instigator(actor, t)
            elif proof := candidates.get(t):
                caster, hops = self.confirmed(actor, t, proof), len(proof["links"])
                if proof["owner"] is not None and owner != self.c.player(proof["owner"]):
                    self.c.lose("Conflict")
                    owner = None
            row = {"t": t, "event": self.c.events[id(event)]}
            if owner:
                row["owner"] = owner
                owner_only = owner_only or row
            if caster:
                row.update(instigator=caster, hops=hops)
                return row
        if verified is not None and owner_only:
            self.c.lose("NoLink")
        return owner_only


def collect_skills(c):
    source = c.core.source
    records = rows(
        source.root / "fields.parquet", COLUMNS, pattern="^(" + "|".join(FIELDS) + ")$", ordinals=True
    )
    return Bindings(c, records)


def _verified(c):
    data = c.reports.get("ability_lineage")
    if data is None:
        status = c.provenance.get("extractors", {}).get("ability_lineage", {})
        require(status.get("status") in (None, "missing"))
        return None
    c.lose("Rejected", integer(data["refused"]))
    c.lose("NoLink", integer(data["unmatched"]))
    result = defaultdict(list)
    previous = None
    for proof in receipts(data["receipts"]):
        actor, opening = integer(proof["actor"]), integer(proof["opening"])
        t, packet, at = integer(proof["t"]), integer(proof["packet"]), integer(proof["row"])
        require(integer(proof["body"]) and integer(proof["player"]))
        require(proof["owner"] is None or integer(proof["owner"]))
        require(proof["end"] is None or integer(proof["end"]) > t)
        links = proof["links"]
        require(type(links) is list and len(links) in (1, 2))
        indices = [integer(n, at) for n in [*links, proof["state"], proof["spawn"]]]
        require(len(set(indices)) == len(indices))
        require(previous is None or opening >= previous["opening"])
        if previous and opening == previous["opening"]:
            require(previous["row"] < at and previous["packet"] <= packet)
            require(previous["end"] is not None and previous["end"] <= t)
        previous = proof
        life = c.life(actor, t, packet)
        if not life or life.opening != opening:
            c.lose("NoLink")
            continue
        result[opening].append(proof)
    return result


def lineages(c):
    bindings = c.bindings
    verified = _verified(c)
    output = []
    for actor, group in c.core.effects.placed.items():
        for event, path in group:
            if (
                id(event) not in c.events
                or event["kind"] not in EFFECTS
                or not path
                or not path.startswith("/Game/Characters/")
                or not c.segment(event["t"])
            ):
                continue
            life = c.life(actor, event["t"])
            if (
                not life
                or life.row.get("class_path") != path
                or (actor, event["t"]) in c.core.effects.ambiguous
            ):
                c.lose("Ambiguous")
                continue
            if row := bindings.lineage(actor, life, event, verified):
                output.append(row)
            else:
                c.lose("NoLink")
    return sorted(output, key=lambda item: (item["t"], item["event"]))


def windows(c):
    output = []
    for path in c.review.get("wallPaths", ()):
        for active in path.get("active", ()):
            same = [i for i in path.get("baseEvents", ()) if c.data["events"][i]["t"] == active["t"]]
            if len(same) != 1:
                c.lose("NoLink")
                continue
            row = {"event": same[0], **active}
            if "end" not in active:
                c.lose("NoLink")
            output.append(row)
    # Wall writes describe only this screen route. Do not treat other actor lifetimes as activation.
    if not output:
        return None
    c.lose("Unsupported")
    return sorted(output, key=lambda item: (item["t"], item["event"]))
