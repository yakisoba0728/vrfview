"""Join checked, optional tool evidence to a finished v1 bundle without changing core facts."""

from __future__ import annotations

from bisect import bisect_right
from collections import Counter, defaultdict

import pyarrow as pa

from .review_custody import drops, orbs, pickups, transfers
from .review_match import completion, pauses, requests, timeouts, transitions, votes
from .review_phases import collect_phases, windows
from .review_points import steps, uses
from .review_receipts import FAILURES, MAX_ROWS, MAX_SAMPLES, integer, require, rows
from .review_skills import collect_skills, lineages
from .review_spatial import alarms, forecasts, runs, snapshots
from .review_walls import paths
from .source import finite, timestamp

FAMILIES = (
    "wallPaths",
    "gunRequests",
    "weaponDrops",
    "weaponPickups",
    "transfers",
    "ultSteps",
    "ultUses",
    "orbPickups",
    "skillLineage",
    "activeEffects",
    "transitions",
    "votes",
    "timeouts",
    "timerPauses",
    "matchEnd",
    "spikeClocks",
    "deathSpots",
    "lastSeen",
    "forecasts",
    "projectileRuns",
)

NESTED = {"deathSpots": "spottedTargets", "forecasts": "forecastPoints"}
REPORT_FAMILIES = {
    "wall_paths": ("wallPaths",),
    "match_observations": ("gunRequests", "transitions", "votes", "timeouts", "timerPauses", "matchEnd"),
    "item_custody": ("weaponDrops", "weaponPickups", "transfers"),
    "ultimate_balance": ("ultSteps", "ultUses"),
    "ultimate_evidence": ("orbPickups",),
    "ability_lineage": ("skillLineage",),
    "effect_phases": ("activeEffects",),
    "spike_interactions": ("spikeClocks",),
    "combat_evidence": ("deathSpots",),
    "last_seen": ("lastSeen",),
    "projectile_contacts": ("forecasts", "projectileRuns"),
}


class Projection:
    """All wire identities stay on the private side of the projection."""

    def __init__(self, bundle, core, reports):
        self.core, self.data, self.reports = core, bundle, reports
        self.rounds = bundle["rounds"]
        self.starts = [round_["start"] for round_ in self.rounds]
        self.events = {id(event): i for i, event in enumerate(bundle["events"])}
        self.teams = {player["id"]: player["team"] for player in bundle["players"]}
        self.provenance = bundle["provenance"]
        self.build = self.provenance["build"]
        self.review = {"revision": 1}
        self.remaining, self.spatial = MAX_ROWS, MAX_SAMPLES
        self.loss = Counter()
        self.votes, self.purchases, self.releases = {}, {}, {}
        self.bindings = None
        self.phases = None
        self.phase_loss = Counter()

    def segment(self, t):
        i = bisect_right(self.starts, integer(t)) - 1
        if i >= 0 and (
            t < self.rounds[i]["end"] or (i == len(self.rounds) - 1 and t == self.rounds[i]["end"])
        ):
            return self.rounds[i]
        return None

    def player(self, state):
        return self.core.states.get(integer(state))

    def body(self, guid):
        return self.core.pawns.get(integer(guid))

    def life(self, actor, t, packet=None):
        return self.core.source.classes.current(
            integer(actor), integer(t), None if packet is None else integer(packet)
        )

    def lose(self, reason="Rejected", n=1):
        require(reason in {"Rejected", "Unsupported", "Conflict", "Ambiguous", "NoLink"})
        self.loss[reason] += integer(n)

    def apply(self, key, produce, valid_source=True):
        self.loss.clear()
        layers = self.provenance["layers"]
        counts = self.provenance["counts"]
        layers[key], counts[key] = "unavailable", 0
        if key in NESTED:
            counts[NESTED[key]] = 0
        if not valid_source:
            return
        try:
            data = produce(self)
            if data is None:
                if any(n and reason != "Unsupported" for reason, n in self.loss.items()):
                    layers[key] = "partial"
                return
            count = 1 if key == "matchEnd" else len(data)
            size, spatial = count, 0
            if key == "wallPaths":
                for path in data:
                    size += (
                        len(path["pieces"]) + len(path.get("baseEvents", ())) + len(path.get("active", ()))
                    )
                    spatial += sum(map(len, path["pieces"]))
            elif key in NESTED:
                field = "targets" if key == "deathSpots" else "path"
                spatial = sum(len(record.get(field, ())) for record in data)
                size += spatial
            elif key == "projectileRuns":
                spatial = sum(len(record["samples"]) for record in data)
            elif key == "votes":
                size += sum(len(vote["states"]) for vote in data)
            elif key == "matchEnd":
                size += len(data["awards"])
            else:
                spatial = sum("at" in row for row in data)
            require(size <= self.remaining and spatial <= self.spatial)
            self.remaining -= size
            self.spatial -= spatial
            self.review[key] = data
            counts[key] = count
            if key in NESTED:
                counts[NESTED[key]] = spatial
            if key == "wallPaths":
                counts["wallVertices"] = spatial
            layers[key] = "partial" if any(self.loss.values()) else "present" if count else "empty"
        except FAILURES:
            # No partial lists: references target stable indices or are withheld in later families.
            self.lose()
            layers[key] = "partial"
        finally:
            for reason, amount in self.loss.items():
                if amount:
                    self.provenance["diagnostics"]["review_" + key + "_" + reason] = amount


def _clock(reading, life):
    samples = integer(reading["samples"])
    unreadable = integer(reading["unreadable"], samples)
    increases = integer(reading["increases"], max(0, samples - unreadable - 1))
    first, last = reading.get("first_ms"), reading.get("last_ms")
    for stamp, value in ((first, reading.get("first_s")), (last, reading.get("last_s"))):
        require((stamp is None) == (value is None))
        if stamp is not None:
            require(samples > unreadable and finite(value) and life.start <= integer(stamp))
            require(life.end is None or stamp <= life.end)
    require(first is None or last is None or first <= last)
    if samples and not unreadable:
        require(first is not None and last is not None)
    return {"samples": samples, "unreadable": unreadable, "increases": increases}


def clocks(c):
    data = c.reports["spike_interactions"]
    attempts = [a for a in rows(data["plants"]) if a["outcome"] == "planted"]
    claims = Counter(r["number"] for a in attempts if (r := c.segment(a["end_time_ms"])))
    verified = defaultdict(list)
    for record in c.reports.get("rounds", []):
        if timestamp(record.get("round_number")):
            verified[record["round_number"]].append(record)
    bombs, plants, terminals = Counter(), defaultdict(list), defaultdict(list)
    for i, event in enumerate(c.data["events"]):
        if event["kind"] == "plant" and not event.get("estimate") and (round_ := c.segment(event["t"])):
            plants[round_["number"]].append(i)
        if event["kind"] in ("defuse", "explode") and (round_ := c.segment(event["t"])):
            terminals[round_["number"]].append((event["t"], event["kind"]))
    totals = Counter()
    joined = []
    for row in attempts:
        t, reading, guid = row["end_time_ms"], row["clock"], row["bomb_net_guid"]
        if reading is None:
            c.lose("NoLink")
            continue
        for key in ("samples", "unreadable", "increases"):
            totals[key] += integer(reading[key])
        life = c.life(guid, t, row["end_packet_id"]) if timestamp(guid) and guid else None
        if not life or life.row.get("class_path") != "/Game/GameModes/Bomb/TimedBomb.TimedBomb_C":
            c.lose("NoLink")
            continue
        bombs[life.opening] += 1
        joined.append((t, life, reading, row))
    for key, field in (
        ("samples", "clock samples"),
        ("unreadable", "unreadable clock samples"),
        ("increases", "clock increases"),
    ):
        require(integer(data["counts"][field]) == totals[key])
    output = []
    terminal_claims = Counter((r.get("terminal"), r.get("terminal_ms")) for _, _, r, _ in joined)
    for t, life, reading, row in joined:
        round_ = c.segment(t)
        if (
            not round_
            or len(plants[round_["number"]]) != 1
            or claims[round_["number"]] != 1
            or bombs[life.opening] != 1
        ):
            c.lose("Ambiguous")
            continue
        index = plants[round_["number"]][0]
        event = c.data["events"][index]
        native = round_.get("sourceNumber")
        anchor = verified[native][0] if timestamp(native) and len(verified[native]) == 1 else None
        # Event chunks and field packets can use different clocks. Only the independently
        # checked round, body, site and unique bomb lifetime can anchor an offset pair.
        anchored = bool(
            anchor
            and row.get("round_number") == native
            and anchor["plant_ms"] == event["t"]
            and timestamp(anchor.get("planter_guid"))
            and anchor["planter_guid"] > 0
            and anchor["planter_guid"]
            in (
                row.get("planter_net_guid"),
                row.get("bomb_planter_net_guid"),
                row.get("credited_body_net_guid"),
            )
            and event.get("site")
            and event["site"] == row.get("site")
            and life.start == t
            and 0 <= t - event["t"] <= 16
        )
        if event["t"] != t and not anchored:
            c.lose("NoLink")
            continue
        point = {"event": index, "t": event["t"], **_clock(reading, life)}
        terminal, at = reading["terminal"], reading["terminal_ms"]
        if terminal is None and at is None:
            c.lose("NoLink")
        else:
            require(terminal in ("defused", "exploded") and integer(at) >= t)
            base = terminals[round_["number"]]
            kind = "defuse" if terminal == "defused" else "explode"
            confirmed = at
            if (
                anchored
                and len(base) == 1
                and base[0][1] == kind
                and anchor.get(kind + "_ms") == base[0][0]
                and point["t"] <= base[0][0]
                and 0 <= at - base[0][0] <= 16
                and abs(at - base[0][0] - (t - point["t"])) <= 1
            ):
                confirmed = base[0][0]
            expected = [(confirmed, kind)]
            if (
                terminal_claims[terminal, at] != 1
                or (base and base != expected)
                or c.segment(at) is not round_
                or (life.end is not None and at > life.end)
                or (reading.get("last_ms") is not None and reading["last_ms"] > at)
            ):
                c.lose("Conflict")
            else:
                point.update(terminal=terminal, terminalAt=confirmed)
        if point["unreadable"] or point["increases"] or not point["samples"]:
            c.lose()
        output.append(point)
    return sorted(output, key=lambda record: record["t"])


def attach_review(bundle, core, reports):
    c = Projection(bundle, core, reports)
    match = reports.get("match_observations", {})
    balance = "ultimate_balance" in reports
    custody = "item_custody" in reports
    if (
        "active_effects" in core.views
        or "ability_lineage" in reports
        or "effect_phases" in reports
        or reports.get("wall_paths", {}).get("points")
    ):
        try:
            c.bindings = collect_skills(c)
        except (*FAILURES, pa.ArrowException):
            c.provenance["diagnostics"]["review_skillLineage_Rejected"] = 1
    collect_phases(c)
    source = {
        "wallPaths": (paths, "wall_paths" in reports),
        "gunRequests": (requests, match.get("gun_requests") is not None),
        "weaponDrops": (drops, custody),
        "weaponPickups": (pickups, custody),
        "transfers": (transfers, custody),
        "orbPickups": (orbs, "ultimate_evidence" in reports),
        "ultSteps": (steps, balance),
        "ultUses": (uses, balance),
        "skillLineage": (lineages, c.bindings is not None),
        "activeEffects": (windows, c.phases is not None or c.bindings is not None),
        "transitions": (transitions, bool(match) or "rounds" in core.views),
        "votes": (votes, match.get("voting") is not None),
        "timeouts": (timeouts, match.get("voting") is not None),
        "timerPauses": (pauses, match.get("voting") is not None),
        "matchEnd": (completion, match.get("completion") is not None),
        "spikeClocks": (clocks, "spike_interactions" in reports),
        "deathSpots": (alarms, "combat_evidence" in reports),
        "lastSeen": (snapshots, "last_seen" in reports),
        "forecasts": (forecasts, "projectile_contacts" in reports),
        "projectileRuns": (runs, "projectile_contacts" in reports),
    }
    for key in FAMILIES:
        c.apply(key, *source[key])
    # A selected producer that failed or returned a bad receipt is distinct
    # from an uninstalled producer. Keep any independent fallback evidence.
    for name, families in REPORT_FAMILIES.items():
        status = c.provenance.get("extractors", {}).get(name, {}).get("status")
        if status in ("invalid", "rejected") or (
            name == "spike_interactions" and reports.get("clock_invalid")
        ):
            for key in families:
                c.provenance["layers"][key] = "partial"
                c.provenance["diagnostics"].setdefault("review_" + key + "_Rejected", 1)
    if len(c.review) > 1:
        bundle["review"] = c.review
