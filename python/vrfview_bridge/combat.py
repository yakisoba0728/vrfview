from __future__ import annotations

import json
from bisect import bisect_right
from collections import Counter, defaultdict

from .observations import item
from .source import timestamp

REGIONS = {0: "normal", 1: "head", 2: "legs"}


def hit_flags(region, bone, zoomed, wallbang):
    # A neck hit can be either normal damage or a headshot. The region decides.
    area = REGIONS.get(region) if type(region) is int else None
    head = area == "head" if area else None
    if region is None and isinstance(bone, str) and bone.lower() != "neck":
        head = bone.lower() == "head"
    return item(
        hitRegion=area,
        head=head,
        zoomed=zoomed if type(zoomed) is bool else None,
        wallbang=wallbang if type(wallbang) is bool else None,
    )


ASSIST_TAGS = {
    "Smoke",
    "Blind",
    "Reveal",
    "Heal",
    "Suppression",
    "CombatBuff",
    "Slow",
    "Concussion",
    "Resurrection",
    "Detain",
    "Decay",
    "Vulnerable",
}


def _lines(folder, name):
    with (folder / f"{name}.ndjson").open(encoding="utf-8") as stream:
        for line in stream:
            yield json.loads(line)


def read_engagements(folder):
    trades = {
        r["reply_damage_row_ordinal"]: r["delay_ms"]
        for r in _lines(folder, "trades")
        if timestamp(r["delay_ms"]) and 0 < r["delay_ms"] <= 5000
    }
    deaths = defaultdict(list)
    for row in _lines(folder, "contacts"):
        if not row["fatal"] or not timestamp(row["death_ms"]):
            continue
        assists = []
        for entry in row["assists"]:
            if entry.get("confirmed") is not True:
                continue
            tag = (entry.get("tag") or "").removeprefix("Assist.")
            assists.append((entry["player_state_net_guid"], tag if tag in ASSIST_TAGS else None))
        deaths[row["round_number"]].append(
            {
                "t": row["death_ms"],
                "killer": row["killer"],
                "victim": row["victim"],
                "postPlant": row.get("post_plant") is True,
                "assists": assists,
                "tradeMs": trades.get(row["damage_row_ordinal"]),
            }
        )
    for row in _lines(folder, "rounds"):
        windows = row["last_player_windows"]
        yield {
            "number": row["round_number"],
            "start": row["start_ms"],
            "deaths": deaths[row["round_number"]],
            "firstHit": (row["first_contact_ms"], row["first_contact_damager"], row["first_contact_victim"]),
            "firstKill": (row["opening_death_ms"], row["opening_killer"], row["opening_victim"]),
            "windows": None
            if windows is None
            else [
                (
                    w["player_state_net_guid"],
                    w["start_ms"],
                    w["end_ms"],
                    len(w["opponents_at_start"]),
                    w["team_won"],
                )
                for w in windows
            ],
        }


def attach_engagements(reports, rounds, events, states, diag):
    if not reports:
        return
    reports = {r["number"]: r for r in reports}
    kills = defaultdict(list)
    for event in events:
        if event["kind"] == "kill":
            kills[event["t"], event.get("target")].append(event)
    for index, segment in enumerate(rounds):
        row = reports.get(segment.get("sourceNumber"))
        start, stop = segment["start"], segment["end"]
        if not row or not timestamp(row["start"]) or not start <= row["start"] < stop:
            continue
        tactics = segment["tactics"] = {}
        limit = stop + (index == len(rounds) - 1)
        for key in ("firstHit", "firstKill"):
            t, actor, victim = row[key]
            if t is None:
                continue
            if (
                timestamp(t)
                and start <= t < limit
                and actor in states
                and victim in states
                and states[actor] != states[victim]
            ):
                tactics[key] = {"t": t, "p": states[actor], "target": states[victim]}
            else:
                diag["unverifiedContacts"] += 1
        windows = []
        played = not segment.get("scoreAward") and segment.get("hasPlayedResult") is not False
        for actor, t, end, against, won in row["windows"] or ():
            if (
                actor in states
                and timestamp(t)
                and timestamp(end)
                and start <= t < end <= stop
                and 0 < against < len(states)
            ):
                windows.append(
                    item(
                        t=t,
                        p=states[actor],
                        end=end,
                        against=against,
                        won=won if played and type(won) is bool else None,
                    )
                )
        if row["windows"] is not None and len(windows) == len(row["windows"]):
            tactics["clutches"] = windows
        else:
            diag["unverifiedClutches"] += 1
        for death in row["deaths"]:
            target = states.get(death["victim"])
            matches = kills.get((death["t"], target), ())
            if not target or len(matches) != 1 or not start <= death["t"] < limit:
                continue
            event = matches[0]
            credited = states.get(death["killer"])
            if credited and credited != event.get("p"):
                event["p"] = credited
                diag["verifiedKillCredit"] += 1
            if death["tradeMs"]:
                event["tradeMs"] = death["tradeMs"]
            if death["postPlant"]:
                event["postPlant"] = True
            assists = [item(p=states[s], kind=kind) for s, kind in death["assists"] if s in states]
            if assists:
                event["assists"] = assists


def match_hits(rounds, events, diag, increases=()):
    """Match only unique lethal reports after resolving any explicit kill credit."""
    starts = [r["start"] for r in rounds]
    lethal, deaths = defaultdict(list), defaultdict(list)
    for event in events:
        if not event.get("target") or not (event.get("lethal") or event["kind"] == "kill"):
            continue
        index = bisect_right(starts, event["t"]) - 1
        (deaths if event["kind"] == "kill" else lethal)[index, event["target"]].append(event)
    matched, repairs, unmatched = [], defaultdict(list), defaultdict(list)
    remaining = Counter(increases)
    for (index, target), kills in deaths.items():
        low, high = (0, 50) if "tactics" in rounds[index] else (-100, 100)
        for kill in kills:
            hits = [hit for hit in lethal[index, target] if low <= hit["t"] - kill["t"] <= high]
            hit = hits[0] if len(hits) == 1 else None
            if hit and sum(low <= hit["t"] - other["t"] <= high for other in kills) != 1:
                hit = None
            player = kill.get("p")
            if player and player != target:
                if hit:
                    remaining[player, hit["t"]] -= 1
                else:
                    unmatched[player].append(kill["t"])
            if not hit:
                diag["unmatchedKillDamage"] += 1
                continue
            credit = hit.get("credit") or hit.get("p")
            if credit and credit != target and player in (None, target) and 0 <= hit["t"] - kill["t"] <= 50:
                repairs[credit, hit["t"]].append(kill)
            matched.append((kill, hit, credit))
    for key, candidates in repairs.items():
        player, t = key
        reserved = sum(0 <= t - death <= 50 for death in unmatched[player])
        if len(candidates) + reserved <= remaining[key]:
            for kill in candidates:
                kill["p"] = key[0]
                diag["verifiedKillCredit"] += 1
    for kill, hit, credit in matched:
        if credit and kill.get("p") and credit != kill["p"]:
            diag["unmatchedKillDamage"] += 1
            continue
        kill.update(
            {k: hit[k] for k in ("head", "hitRegion", "zoomed", "weapon", "wallbang", "at") if k in hit}
        )
