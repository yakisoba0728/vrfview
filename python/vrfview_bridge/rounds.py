from __future__ import annotations

from bisect import bisect_right
from collections import Counter, defaultdict
from typing import NamedTuple

from .observations import item, xyz
from .source import CLASSES, ExportError, finite, timestamp

TEAMS = ("Red", "Blue")
OUTCOMES = set(CLASSES["roundResults"])
TIMELINE = CLASSES["timeline"]


def death_layout(row, diag):
    if not any(k in row for k in ("payload_name", "payload_tag", "payload_seconds")):
        diag["legacyDeathLayout"] += 1
        return True
    seconds = row.get("payload_seconds")
    if (
        row.get("payload_name") == "EReplayEventGroup::CharacterDeath"
        and type(row.get("payload_tag")) is int
        and row["payload_tag"] == 8
        and timestamp(row.get("time2"))
        and row["time1"] == row["time2"]
        and finite(seconds)
        and abs(seconds * 1000 - row["time1"]) <= 1.001
        and all(timestamp(row.get(k)) and row[k] <= 0xFFFFFFFF for k in ("word0", "word1"))
    ):
        return True
    diag["unverifiedEventLayout"] += 1
    return False


class Cast(NamedTuple):
    player: int
    number: int
    slot: int
    clock: float
    phase: int | None
    at: list | None
    seen: int

    def time(self, epoch, diag):
        if not epoch or not finite(self.clock) or self.clock < 0 or not timestamp(self.seen):
            return None
        start, stop, buy, live, post = epoch
        if self.phase == 2:
            begin, limit = start, buy
        elif self.phase == 3:
            begin, limit = buy, live
        elif self.phase in (4, None):
            begin, limit = live, post
        elif self.phase == 5:
            begin, limit = post, stop
        else:
            return None
        if begin is None:
            return None
        # A post-round cast can retain the live clock. Never choose between two eligible times.
        origins = (begin, live) if self.phase == 5 else (begin,)
        candidates = set()
        for origin in origins:
            if origin is None:
                continue
            t = round(origin + self.clock * 1000)
            if (
                max(start, begin) <= t < stop
                and (limit is None or t < limit)
                and (post is None or self.phase == 5 or t < post)
                and t <= self.seen + 50
            ):
                candidates.add(t)
        if len(candidates) > 1:
            diag["ambiguousCastClock"] += 1
        return next(iter(candidates)) if len(candidates) == 1 else None


class CastArrays:
    """Match against the preceding array on this component, ranking equal casts from the end."""

    def __init__(self, subjects, diag, cast_owner):
        self.subjects, self.diag = subjects, diag
        self.cast_owner = cast_owner
        self.arrays = defaultdict(dict)
        self.pending = None
        self.previous = defaultdict(Counter)
        self.history = []
        self.writes = set()

    def observe(self, t, actor, component, name, values, packet):
        key = actor, component
        if self.pending and self.pending != (key, t, packet):
            self.flush()
        if not self.pending:
            self.owner = self.cast_owner(actor, t)
            self.pending = key, t, packet
        if name == "AbilityCastsThisRound":
            self.flush(values.get(""))
            return
        index = int(name.split("[")[1][:-1])
        self.writes.add(index)
        row = self.arrays[key].setdefault(index, {})
        if "Player" in values:
            values["Player"] = self.subjects.get(values["Player"])
        if "CastLocation" in values:
            values["CastLocation"] = xyz(values["CastLocation"], self.diag)
        row.update(values)

    def flush(self, size=None):
        if not self.pending:
            return
        key, t, _ = self.pending
        self.pending = None
        entries = self.arrays[key]
        if size is None:
            self.diag["sparseCastArrays"] += 1
        else:
            for i in list(entries):
                if i >= size:
                    del entries[i]
        if (
            size is not None
            and len(entries) != size
            or max(self.writes, default=-1) >= (4096 if size is None else size)
        ):
            self.diag["invalidCastArrays"] += 1
            entries.clear()
        self.writes.clear()
        counts = Counter()
        added = []
        for i in sorted(entries, reverse=True):
            row = entries[i]
            p, number, slot, clock = (row.get(k) for k in ("Player", "Round", "Slot", "CastTime"))
            if not p or not timestamp(number) or not timestamp(slot) or not finite(clock) or clock < 0:
                continue
            at = row.get("CastLocation")
            identity = p, number, slot, clock, tuple(at or ())
            counts[identity] += 1
            if counts[identity] > self.previous[key][identity]:
                added.append((self.owner, Cast(p, number, slot, clock, row.get("RoundPhase"), at, t)))
        self.history.extend(reversed(added))
        self.previous[key] = counts

    def confirmed(self):
        self.flush()
        for owner, cast in self.history:
            if owner == cast.player:
                yield cast
            else:
                self.diag["unplacedCast"] += 1


class RoundLog:
    def __init__(self, source, views, pawns):
        self.source = source
        self.diag = source.diag
        self.pawns = pawns
        self.verified, self.results, self.seen = {}, {}, {}
        self.conflicts = set()
        for row in views.get("rounds", ()):
            number = row["round_number"]
            if timestamp(number) and self.verified.setdefault(number, row) != row:
                self.conflicts.add(number)
        self.phases = defaultdict(list)
        self.casts = []

    def result(self, actor, component, name, values):
        raw = name.removeprefix("RoundResults[").removesuffix("]")
        if len(raw) > 16 or not timestamp(index := int(raw)):
            return
        identity = actor, component or 0
        source, facts = self.seen.setdefault(index, (identity, {}))
        if source != identity:
            self.conflicts.add(index)
        number = values.get("RoundNumber")
        if "RoundNumber" in values and (not timestamp(number) or number != index):
            self.conflicts.add(index)
            if timestamp(number):
                self.conflicts.add(number)
        if (
            "WinningTeam" in values
            and values["WinningTeam"] not in TEAMS
            or "WinningTeamRole" in values
            and values["WinningTeamRole"] not in ("attacker", "defender")
            or "RoundResult" in values
            and values["RoundResult"] not in OUTCOMES
            or any(k in facts and facts[k] != v for k, v in values.items())
        ):
            self.conflicts.add(index)
        facts.update(values)
        # Select one coherent packet. Compatible deltas can confirm it without adding a role.
        if (
            number == index
            and values.get("WinningTeam") in TEAMS
            and self.results.get(index, {}).keys() <= values.keys()
        ):
            self.results[index] = values

    def phase(self, trusted, key, code, start, stop):
        value = trusted.get(key)
        if timestamp(value) and start <= value < stop:
            return value
        return next((t for t in self.phases[code] if start <= t < stop), None)

    def boundaries(self):
        by_start = defaultdict(set)
        occurrences = Counter()
        for row in self.source.timeline:
            if row["group"] != "roundStarted":
                continue
            t, number = row["time1"], row.get("word0")
            number = number if timestamp(number) else None
            if number in by_start[t]:
                self.diag["duplicateBoundaries"] += 1
                continue
            by_start[t].add(number)
            occurrences[number] += 1
        starts = []
        for t, numbers in by_start.items():
            number = next(iter(numbers))
            if len(numbers) != 1 or number is not None and occurrences[number] > 1:
                self.diag["ambiguousRounds"] += 1
                number = None
            starts.append((t, number))
        if not starts:
            # Repeated buy phases need a reset or live/post phase between rounds.
            boundaries = sorted(self.phases[2] + self.phases[4] + self.phases[5])
            for t in sorted(self.phases[3]):
                if not starts or bisect_right(boundaries, t) > bisect_right(boundaries, starts[-1][0]):
                    starts.append((t, None))
        if not starts:
            self.diag["unsegmented"] += 1
            starts = [(0, None)]
        # Respawns and purchases can precede roundStarted.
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
        starts = list(self.boundaries())
        duration = self.source.manifest.get("duration_ms")
        end = max(
            duration if timestamp(duration) else 0,
            last_t,
            max((r["time1"] for r in self.source.timeline), default=0),
            max(tr["samples"][-6] for tr in tracks),
            max((e["t"] for e in events), default=0),
            starts[-1][0] + 1,
        )
        if not timestamp(end):
            raise ExportError("Export round boundaries exceed the replay clock")
        rounds = []
        epochs = {}
        for index, (start, number, native) in enumerate(starts):
            stop = starts[index + 1][0] if index + 1 < len(starts) else end
            if stop <= start:
                raise ExportError("Export contains duplicate or reversed round boundaries")
            trusted = self.verified.get(number, {})
            entry = self.results.get(number, {})
            if any(
                trusted.get(column) is not None and key in entry and entry[key] != trusted[column]
                for key, column in (
                    ("WinningTeam", "winning_team"),
                    ("WinningTeamRole", "winning_role"),
                    ("RoundResult", "result"),
                )
            ):
                self.conflicts.add(number)
            result = trusted.get("result", entry.get("RoundResult"))
            award = trusted.get("score_award")
            played = trusted.get("has_played_result")
            if result == "surrendered" or award is True:
                award, played = True, False
            winner = trusted.get("winning_team", entry.get("WinningTeam"))
            role = entry.get("WinningTeamRole")
            attack = trusted.get("attacker_team")
            if winner in TEAMS and role in ("attacker", "defender"):
                if attack in TEAMS and (attack == winner) != (role == "attacker"):
                    self.conflicts.add(number)
                attack = winner if role == "attacker" else TEAMS[1 - TEAMS.index(winner)]
            if number in self.conflicts or self.diag.get("rejectedResults"):
                winner = result = attack = award = played = None
            limit = stop + (index == len(starts) - 1)
            live = self.phase(trusted, "buy_end_ms", 4, start, limit)
            post = self.phase(trusted, "post_round_ms", 5, start, limit)
            if post is not None and live is not None and post < live:
                self.diag["invalidPhaseOrder"] += 1
                post = None
            buy = self.phase(trusted, "start_ms", 3, start, limit)
            epochs[number] = (start, limit, native if buy is None else buy, live, post)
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
                    scoreAward=award if type(award) is bool else None,
                    hasPlayedResult=played if type(played) is bool else None,
                )
            )
        if self.conflicts:
            self.diag["conflictingResults"] += len(self.conflicts)
        for cast in self.casts:
            time = cast.time(epochs.get(cast.number), self.diag)
            if time is not None:
                events.append(item(t=time, p=cast.player, kind="ability", slot=cast.slot, at=cast.at))
            else:
                self.diag["unplacedCast"] += 1
        return rounds

    def timeline(self, rounds, events, spike):
        starts = [r["start"] for r in rounds]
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
                if death_layout(row, self.diag):
                    event.update(
                        item(p=self.pawns.get(row.get("word0")), target=self.pawns.get(row.get("word1")))
                    )
            else:
                spike.annotate(event, segment, checked, final=index == len(rounds) - 1)
            events.append(event)
        events.sort(key=lambda e: (e["t"], e["kind"] in ("fuse", "progress")))
