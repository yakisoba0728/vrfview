"""Project match observations. Keep purchases, custody, ballot decisions and played results distinct."""

from __future__ import annotations

from collections import Counter, defaultdict

from .observations import WEAPONS, weapon
from .review_receipts import integer, require, rows
from .source import finite, timestamp

TEAMS = ("Red", "Blue")
OPS = {"NetMulticast" + op.title() + "GunRequest": op for op in ("make", "cancel", "fulfill")}
PURCHASE = {
    "no_purchase": "none",
    "ambiguous_purchase": "ambiguous",
    "used_purchase": "reused",
    "exact_purchase": "exact",
}


def _gun(registry, call):
    guid = integer(call["requested_gun_net_guid"])
    label, parent = registry.get(guid, (None, None))
    path, outer = registry.get(parent, (None, None))
    if not (
        guid
        and label == call["requested_gun"]
        and isinstance(path, str)
        and outer is None
        and path.startswith("/Game/")
        and label == "Default__" + path.rsplit("/", 1)[-1] + "_C"
    ):
        return None
    name = weapon(path)
    return name if name in WEAPONS.values() and name not in ("Spike", "Melee") else None


def _exact(c, call, recipient, payer):
    data, body = call["purchase"], call["body"]
    if not (
        recipient != payer
        and call["same_team"] is True
        and c.teams.get(recipient) in TEAMS
        and c.teams[recipient] == c.teams.get(payer)
        and data
        and body
        and c.body(body["character_net_guid"]) == recipient
    ):
        return False
    indices = [integer(data[k + "_row_ordinal"]) for k in ("owner", "buyer", "purchaseable")]
    return (
        len(set(indices)) == 3
        and min(indices) == integer(data["first_row_ordinal"]) > call["last_row_ordinal"]
        and integer(data["first_packet_id"]) >= call["packet_id"]
        and integer(data["actor_net_guid"]) > 0
        and integer(data["item_component_net_guid"]) > 0
        and data["component_registry"] in ("unregistered", "partial", "verified")
    )


def requests(c):
    section = c.reports["match_observations"]["gun_requests"]
    counts, calls = section["counts"], rows(section["calls"])
    require(sum(integer(counts[k]) for k in ("make", "cancel", "fulfill", "rejected_calls")) == len(calls))
    last, output, open_calls, pending, labels, private, used = -1, [], {}, {}, {}, {}, set()
    for call in calls:
        first, end = integer(call["first_row_ordinal"]), integer(call["last_row_ordinal"])
        require(last < first <= end)
        last = end
        state, component = call["requester_player_state_net_guid"], call["request_component_net_guid"]
        key = (state, component)
        if call["status"] != "decoded":
            open_calls.pop(key, None)
            pending.pop(key, None)
            c.lose()
            continue
        op = OPS[call["function"]]
        t = integer(call["time_ms"])
        p, segment = c.player(state), c.segment(t)
        require(end - first == (2 if op == "fulfill" else 1))
        require(not output or output[-1]["t"] <= t)
        prior, paired = open_calls.pop(key, None), pending.pop(key, None)
        if (
            not p
            or not segment
            or not c.life(state, t, call["packet_id"])
            or c.core.source.registry.get(integer(component)) != ("GunRequestComponent", state)
        ):
            c.lose("NoLink")
            continue
        row = {"t": t, "p": p, "op": op}
        if op != "cancel":
            gun = _gun(c.core.source.registry, call)
            if gun:
                row["gun"] = gun
            else:
                c.lose("NoLink")
        if op == "make":
            open_calls[key] = first
        elif op == "cancel":
            if prior is not None and call.get("make_row_ordinal") == prior:
                make = labels[prior]
                if c.segment(output[make]["t"]) is segment:
                    row["make"] = make
                    pending[key] = (prior, first)
        else:
            payer = c.player(call["payer_player_state_net_guid"])
            if payer:
                row["by"] = payer
            if paired and paired == (call.get("make_row_ordinal"), call.get("cancel_row_ordinal")):
                make, cancel = (labels[i] for i in paired)
                if (
                    output[cancel]["t"] == t
                    and output[make].get("gun") == gun
                    and gun
                    and private[paired[0]]["requested_gun_net_guid"] == call["requested_gun_net_guid"]
                ):
                    row.update(make=make, cancel=cancel)
            status = PURCHASE[call["purchase_status"]]
            if status == "exact":
                if "make" in row and payer and _exact(c, call, p, payer):
                    item = call["purchase"]
                    guid = item["actor_net_guid"]
                    require(guid not in used)
                    used.add(guid)
                    row["registry"] = item["component_registry"]
                    c.purchases[guid] = (len(output), item)
                else:
                    status = "unresolved"
                    c.lose("NoLink")
            elif status in ("reused", "ambiguous"):
                c.lose("Ambiguous")
            row["purchase"] = status
        labels[first], private[first] = len(output), call
        output.append(row)
    return output


def _history(c):
    return c.reports["match_observations"]["voting"]


def _order(records):
    clock, ordinal, packet = -1, -1, -1
    for row in rows(records):
        t = integer(row["time_ms"])
        seq, current = integer(row["physical_row_ordinal"]), integer(row["packet_id"])
        require(t >= clock and seq > ordinal and current >= packet)
        clock, ordinal, packet = t, seq, current
        yield row


def votes(c):
    voting = _history(c)
    c.lose("NoLink", integer(voting["without_state"]))
    output = []
    for vote in rows(voting["histories"]):
        kind = vote["kind"]
        require(kind in ("draw", "timeout", "surrender"))
        states = []
        decision = None
        for state in _order(vote["states"]):
            code = integer(state["code"], 4)
            require(code > (states[-1]["code"] if states else 0))
            states.append({"t": state["time_ms"], "code": code})
            if code == 3:
                decision = state
        require(states and vote["decision"] == decision and vote["terminal_state"] == states[-1]["code"])
        row = {"kind": kind, "states": states, "t": states[0]["t"]}
        if vote["stage"] is not None:
            require(kind == "draw" and integer(vote["stage"], 3))
            row["stage"] = vote["stage"]
        if vote["valid_roster"] is True and vote["tallies_within_roster"] is True:
            if vote["team"] is not None:
                require(kind != "draw" and vote["team"] in TEAMS)
                row["team"] = vote["team"]
            for key, field in (("yes", "affirmative"), ("no", "negative"), ("needed", "votes_needed")):
                if vote[field] is not None:
                    row[key] = integer(vote[field], 10)
            require(row.get("yes", 0) + row.get("no", 0) <= 10)
            if "yes" in row and row.get("needed"):
                row["thresholdMet"] = row["yes"] >= row["needed"]
                require(row["thresholdMet"] is vote["threshold_met"])
        else:
            c.lose("NoLink")
        output.append((row, vote))
    output.sort(key=lambda pair: pair[0]["t"])
    for i, (_, source) in enumerate(output):
        actor = integer(source["actor_net_guid"])
        require(actor and actor not in c.votes)
        c.votes[actor] = (i, source)
    return [row for row, _ in output]


def _vote(c, actor, kind, t, caller=None, ordinal=None):
    if actor is None:
        return None
    entry = c.votes.get(integer(actor))
    if entry and "votes" in c.review:
        i, detail = entry
        point, row = detail["decision"], c.review["votes"][i]
        if (
            row["kind"] == kind
            and row.get("thresholdMet") is True
            and point
            and point["time_ms"] <= t
            and (caller is None or (point["time_ms"] == t and caller == detail["requester"]))
            and (ordinal is None or point["physical_row_ordinal"] == ordinal)
        ):
            return i
    c.lose("NoLink")
    return None


CALLER, EXPIRY, STATE = "MatchTimeoutCallingPlayer", "MatchTimeoutExpireTimeStamp", "MatchTimeoutState"


def timeouts(c):
    if c.build not in {"++Ares-Core+release-" + v for v in ("13.02", "13.04", "13.05")}:
        return None
    output, linked = [], set()
    for item in rows(_history(c)["timeouts"]):
        if item["complete"] is not True or item["measured_build"] is not True:
            c.lose()
            continue
        events = list(_order(item["events"]))
        require(
            [e["field"] for e in events]
            == [CALLER, EXPIRY, STATE, EXPIRY, STATE, "MulticastTimeoutEnding", CALLER, EXPIRY, STATE]
        )
        require(len({integer(e["game_state_net_guid"]) for e in events}) == 1)
        a, b, d, e, f, g, h, j, k = (event["time_ms"] for event in events)
        require(a == b == d < e == f < g < h == j == k)
        values = [event["value"] for event in events]
        require(
            integer(values[0])
            and finite(values[1])
            and finite(values[3])
            and 0 < values[1] < values[3]
            and integer(values[2]) == 1
            and integer(values[4]) == 2
            and values[5] is None
            and integer(values[6]) == 0
            and finite(values[7])
            and values[7] == -1
            and integer(values[8]) == 0
        )
        require(not output or output[-1]["end"] <= a)
        row = {"t": a, "end": k}
        vote = _vote(c, item.get("vote_actor_net_guid"), "timeout", a, caller=values[0])
        if vote is not None:
            require(vote not in linked)
            linked.add(vote)
            row["vote"] = vote
        output.append(row)
    return output


def pauses(c):
    output = []
    for row in _order(_history(c)["timer_pauses"]):
        require(row["field"] == "bIsMatchTimerPaused" and type(row["value"]) is bool)
        output.append({"t": row["time_ms"], "paused": row["value"]})
    return output


def transitions(c):
    records = c.reports.get("rounds", ())
    if not records:
        return None
    results = c.reports.get("match_observations", {}).get("round_results") or []
    rows(results)
    phase_keys = (
        ("reset_ms", "reset"),
        ("start_ms", "buy"),
        ("buy_end_ms", "live"),
        ("post_round_ms", "post"),
        ("side_switch_ms", "switch"),
    )
    by_native = {r.get("sourceNumber"): r for r in c.rounds if timestamp(r.get("sourceNumber"))}
    frequencies = Counter(r.get("round_number") for r in records)
    switches = defaultdict(list)
    output = []
    for entry in records:
        native = entry.get("round_number")
        segment = by_native.get(native)
        if not segment or frequencies[native] != 1 or native in c.core.rounds.conflicts:
            c.lose("Ambiguous")
            continue
        r = segment["number"]
        for key, phase in phase_keys:
            t = entry.get(key)
            if t is None:
                continue
            at = c.segment(t)
            if phase == "switch":
                # The side-switch write can follow the next reset, even though
                # the producer associates it with the preceding result.
                if at is segment or (at and at["number"] == r + 1 and t <= at.get("live", at["end"])):
                    switches[at["number"]].append(t)
                else:
                    c.lose("Conflict")
                continue
            if (
                at is not segment
                or (phase in ("live", "post") and segment.get(phase) != t)
                or (phase == "buy" and t > segment.get("live", segment["end"]))
            ):
                c.lose("Conflict")
                continue
            output.append({"t": t, "r": r, "phase": phase})
        index = entry.get("result_index")
        if not timestamp(index) or index >= len(results):
            if segment.get("winner"):
                c.lose("NoLink")
            continue
        result = results[index]
        start, winner = result.get("start"), segment.get("winner")
        if (
            not start
            or start["round"] != native
            or result["result_index"] != index
            or result["winning_team"] != winner
            or winner not in TEAMS
            or result["result"] != segment.get("result")
            or result["winning_role"] != entry.get("winning_role")
            or integer(result["time_ms"]) < segment["start"]
            or bool(result["score_award"]) != bool(segment.get("scoreAward"))
        ):
            c.lose("Conflict")
            continue
        output.append({"t": result["time_ms"], "r": r, "phase": "result"})
    for r, times in switches.items():
        # In overtime both the incoming and outgoing writes can land in this
        # segment. Keep both only when the observed live interval separates them.
        segment = c.rounds[r - 1]
        live, post = segment.get("live"), segment.get("post")
        if len(times) > 1 and not (
            r > 1
            and len(times) == 2
            and live is not None
            and post is not None
            and min(times) <= live < post <= max(times)
        ):
            c.lose("Conflict", len(times))
            continue
        output.extend({"t": t, "r": r, "phase": "switch"} for t in times)
    return sorted(output, key=lambda row: row["t"])


def completion(c):
    data = c.reports["match_observations"]
    summary = data["completion"]
    basis = {
        "played_leader": "playedLeader",
        "surrender_awards": "surrenderAwards",
        "tied_without_winner": "tiedWithoutWinner",
    }.get(summary["evidence"])
    if not basis:
        c.lose("NoLink")
        return None
    state, winner = summary["state"], (summary["winner"] or {}).get("team")
    t = integer(state["time_ms"])
    require(state["value"] == {"playedLeader": 1, "surrenderAwards": 5, "tiedWithoutWinner": 6}[basis])
    results = rows(data["round_results"])
    played = {team: integer(summary["played"][team]) for team in TEAMS}
    observed = Counter()
    awards = []
    for i, result in enumerate(results):
        team = result["winning_team"]
        require(
            integer(result["result_index"]) == i and team in TEAMS and type(result["score_award"]) is bool
        )
        if result["score_award"]:
            require(team == winner and integer(result["time_ms"]) == t)
            awards.append({"t": t, "index": i, "team": team})
        else:
            require(not awards and integer(result["time_ms"]) <= t)
            observed[team] += 1
    require(all(played[team] == observed[team] for team in TEAMS))
    require((basis == "surrenderAwards") == bool(awards))
    if winner is None:
        require(basis == "tiedWithoutWinner" and played["Red"] == played["Blue"])
    else:
        require(
            winner in TEAMS
            and basis != "tiedWithoutWinner"
            and played[winner] + len(awards) > played[TEAMS[1 - TEAMS.index(winner)]]
        )
    known, missing, unplayed = Counter(), 0, 0
    for segment in c.rounds:
        team = segment.get("winner")
        if (
            segment.get("scoreAward")
            or segment.get("result") == "surrendered"
            or segment.get("hasPlayedResult") is False
        ):
            if segment.get("scoreAward"):
                require(team is None or team == winner)
                unplayed += 1
        elif team in TEAMS:
            require(segment["start"] <= t)
            known[team] += 1
        else:
            missing += 1
    if (
        unplayed > len(awards)
        or any(known[team] > played[team] for team in TEAMS)
        or sum(played.values()) - sum(known.values()) > missing
    ):
        c.lose("Conflict")
        return None
    result = {"t": t, "basis": basis, "played": played, "awards": awards}
    if winner:
        result["winner"] = winner
    linked = (data.get("voting") or {}).get("completion_vote")
    if linked and basis != "playedLeader" and linked["threshold_met"] is True:
        kind = "surrender" if awards else "draw"
        vote = _vote(c, linked["actor_net_guid"], kind, t, ordinal=integer(linked["decision_row_ordinal"]))
        if vote is not None and kind == linked["kind"]:
            result["vote"] = vote
    return result
