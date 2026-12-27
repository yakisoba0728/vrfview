"""Build played segments and attach only corroborated round and server evidence."""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from typing import NamedTuple

from .observations import coords, item
from .source import finite, timestamp

TEAMS = ("Red", "Blue")
OUTCOMES = {
    "elimination",
    "defuse",
    "detonate",
    "detonation",
    "time_expired",
    "bomb_detonated",
    "surrendered",
}
TIMELINE = {
    "characterDeath": "kill",
    "spikePlanted": "plant",
    "spikeDefused": "defuse",
    "spikeExploded": "explode",
    "switchTeams": "switch",
}


def site_name(n):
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


class Cast(NamedTuple):
    player: int
    number: int
    slot: int
    clock: float
    phase: int | None
    at: list | None
    seen: int

    def time(self, epoch):
        """Setup uses reset or buy start. Post-round casts can retain the live clock."""
        if not epoch or not finite(self.clock) or self.clock < 0:
            return None
        start, stop, buy, live, post = epoch
        offset = round(self.clock * 1000)
        origin = {2: start, 3: buy, 4: live, 5: live, None: live}.get(self.phase)
        if self.phase == 5 and post is not None and (live is None or live + offset < post - 50):
            origin = post
        if origin is None:
            return None
        t = origin + offset
        if self.phase == 3 and live is not None and t >= live:
            return None
        return t if start <= t < stop and t <= self.seen + 50 else None


class RoundLog:
    def __init__(self, source, views, pawns):
        self.source = source
        self.diag = source.diag
        self.pawns = pawns
        self.verified = {
            r["round_number"]: r for r in views.get("rounds", ()) if timestamp(r["round_number"])
        }
        self.results, self.phases = defaultdict(dict), defaultdict(list)
        self.plants, self.defusers, self.site_reports = [], [], []
        self.casts = []

    def phase(self, trusted, key, code, start, stop):
        value = trusted.get(key)
        if timestamp(value) and start <= value < stop:
            return value
        return next((t for t in self.phases[code] if start <= t < stop), None)

    def boundaries(self, tracks):
        starts = []
        for row in self.source.timeline:
            if row["group"] != "roundStarted":
                continue
            t, number = row["time1"], row.get("word0")
            if starts and starts[-1][0] == t and starts[-1][1] == number:
                self.diag["duplicateBoundaries"] += 1
                continue
            starts.append((t, number if timestamp(number) else None))
        if not starts:
            # Phase 3 can repeat within one round. Keep the first until a
            # reset or a recorded live/post phase separates two starts.
            boundaries = sorted(self.phases[2] + self.phases[4] + self.phases[5])
            for t in sorted(self.phases[3]):
                if not starts or bisect_right(boundaries, t) > bisect_right(boundaries, starts[-1][0]):
                    starts.append((t, None))
        if not starts:
            self.diag["unsegmented"] += 1
            starts = [(min(tr["samples"][0] for tr in tracks), None)]
        # Respawn and inventory writes between reset and roundStarted
        # already belong to the new round.
        resets = sorted(set(self.phases[2]))
        previous = -1
        for native, number in starts:
            reset = self.verified.get(number, {}).get("reset_ms")
            if not timestamp(reset):
                candidates = resets[bisect_right(resets, previous) : bisect_right(resets, native)]
                reset = candidates[0] if len(candidates) == 1 else None
            start = reset if reset is not None and previous < reset <= native else native
            yield start, number, native
            previous = native

    def segments(self, tracks, last_t, events):
        starts = list(self.boundaries(tracks))
        duration = self.source.manifest.get("duration_ms")
        end = max(
            duration if timestamp(duration) else 0,
            last_t,
            max((r["time1"] for r in self.source.timeline), default=0),
            max(tr["samples"][-6] for tr in tracks),
            starts[-1][0] + 1,
        )
        if not timestamp(end):
            raise ValueError("Export round boundaries exceed the replay clock")
        results = {v["RoundNumber"]: v for v in self.results.values() if timestamp(v.get("RoundNumber"))}
        rounds = []
        epochs = {}
        for index, (start, number, native) in enumerate(starts):
            stop = starts[index + 1][0] if index + 1 < len(starts) else end
            if stop <= start:
                raise ValueError("Export contains duplicate or reversed round boundaries")
            trusted = self.verified.get(number, {})
            entry = results.get(number, {})
            result = trusted.get("result", entry.get("RoundResult"))
            winner = trusted.get("winning_team", entry.get("WinningTeam"))
            role = entry.get("WinningTeamRole")
            attack = trusted.get("attacker_team")
            if not attack and winner in TEAMS and role in ("attacker", "defender"):
                attack = winner if role == "attacker" else TEAMS[1 - TEAMS.index(winner)]
            live = self.phase(trusted, "buy_end_ms", 4, start, stop)
            post = self.phase(trusted, "post_round_ms", 5, start, stop)
            if post is not None and live is not None and post < live:
                self.diag["invalidPhaseOrder"] += 1
                post = None
            buy = self.phase(trusted, "start_ms", 3, start, stop)
            epochs[number] = (start, stop, native if buy is None else buy, live, post)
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
        for cast in self.casts:
            time = cast.time(epochs.get(cast.number))
            if time is not None:
                events.append(item(t=time, p=cast.player, kind="ability", slot=cast.slot, at=cast.at))
            else:
                self.diag["unplacedCast"] += 1
        return rounds

    def timeline(self, rounds, events):
        starts = [r["start"] for r in rounds]
        lethal = defaultdict(list)
        for event in events:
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
            checked = self.verified.get(segment.get("sourceNumber"))
            event = {"kind": kind, "t": t}
            if kind == "kill":
                if "payload_name" in row and not row["payload_name"]:
                    self.diag["unverifiedEventLayout"] += 1
                else:
                    event.update(item(p=self.pawns.get(row.get("word0"))))
                    victim = self.pawns.get(row.get("word1"))
                    event.update(item(target=victim))
                    matches = [
                        e
                        for e in lethal[victim]
                        if abs(e["t"] - t) <= 100 and bisect_right(starts, e["t"]) - 1 == index
                    ]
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
                            site=site_name(checked["plant_site"]),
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
            events.append(event)
        events.sort(key=lambda e: e["t"])
