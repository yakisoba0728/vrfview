"""Reconcile first-write ultimate balances and server markers without inferring costs or pickups."""

from __future__ import annotations

from collections import Counter, defaultdict

from .review_receipts import MAX_SAMPLES, integer, require, rows
from .source import timestamp

HELD, ACQUIRED = "NumUltimatePoints", "TotalAcquiredUltimatePoints"


def _groups(data):
    by_tick = defaultdict(list)
    prior = -1
    for row in rows(data["writes"], MAX_SAMPLES):
        index = integer(row["physical_row_ordinal"])
        require(index > prior)
        prior = index
        if row["field_name"] in (HELD, ACQUIRED):
            by_tick[integer(row["actor_net_guid"]), integer(row["time_ms"])].append(row)
    return by_tick


def _operands(c, actor, t, step, pair, base):
    names = [w["field_name"] for w in pair]
    require(step["held_present"] is (HELD in names) and step["acquired_present"] is (ACQUIRED in names))
    require(step["basis"] == "conditional_zero")
    first, last = pair[0], pair[-1]
    start, stop = integer(first["physical_row_ordinal"]), integer(last["physical_row_ordinal"])
    require(start == integer(step["first_row_ordinal"]) and stop == integer(step["last_row_ordinal"]))
    require(first["packet_id"] == step["first_packet_id"] and last["packet_id"] == step["last_packet_id"])
    if (
        names not in ([HELD], [ACQUIRED], [HELD, ACQUIRED])
        or stop - start != len(pair) - 1
        or integer(first["packet_id"]) != integer(last["packet_id"])
        or integer(first["channel_index"]) != integer(last["channel_index"])
        or any(w["status"] != "decoded" or w["object_net_guid"] is not None for w in pair)
    ):
        return None
    life = c.life(actor, t, first["packet_id"])
    if not life or life.row.get("channel_index") != first["channel_index"]:
        return None
    writes = {}
    for w in pair:
        value = integer(w["value"])
        if w["field_name"] == HELD:
            if value > 9 or base != {value} or step["held"] != value:
                return None
            writes["held"] = value
        else:
            if not value or step["acquired"] != value:
                return None
            writes["acquired"] = value
    if base and "held" not in writes:
        return None
    return writes


def _verified(step, pair, writes, prior):
    if not writes:
        return None
    first = step["first_write"]
    if first["status"] != "decoded":
        return None
    held = writes.get("held", prior and prior["held"])
    acquired = writes.get("acquired", prior and prior["acquired"])
    if held is None or acquired is None or held > acquired:
        return None
    if prior:
        gain, move = acquired - prior["acquired"], held - prior["held"]
        if (
            pair[0]["physical_row_ordinal"] <= prior["last"]
            or pair[0]["packet_id"] < prior["packet"]
            or first["previous_row_ordinal"] != prior["last"]
            or gain < 0
            or gain < move
            or (first["held_delta"], first["grant"], first["removed"]) != (move, gain, gain - move)
        ):
            return None
    elif len(writes) != 2:
        return None
    return {
        "held": held,
        "acquired": acquired,
        "last": pair[-1]["physical_row_ordinal"],
        "packet": pair[-1]["packet_id"],
    }


def steps(c):
    data = c.reports["ultimate_balance"]
    by_tick = _groups(data)
    base = defaultdict(set)
    for state in c.data["states"]:
        if "ult" in state:
            base[state["p"], state["t"]].add(state["ult"])
    previous, result = {}, []
    balances = rows(data["balances"])
    require(len(by_tick) == len(balances))
    require(
        integer(data["counts"]["first_write_rejected"])
        == sum(b["first_write"]["status"] != "decoded" for b in balances)
    )
    for step in sorted(balances, key=lambda b: (integer(b["time_ms"]), integer(b["first_row_ordinal"]))):
        actor, t = integer(step["actor_net_guid"]), integer(step["time_ms"])
        pair = by_tick.pop((actor, t))
        p = c.player(actor)
        if not p or not c.segment(t):
            previous.pop(actor, None)
            c.lose("NoLink")
            continue
        writes = _operands(c, actor, t, step, pair, base.get((p, t)))
        checked = _verified(step, pair, writes, previous.get(actor))
        if checked is None:
            previous.pop(actor, None)
            result.append({"p": p, "t": t, "interrupted": True})
            c.lose("Conflict")
        else:
            previous[actor] = checked
            result.append({"p": p, "t": t, **writes})
    return result


def uses(c):
    data = c.reports["ultimate_balance"]
    actual = Counter(
        (e["time1"], e.get("word0")) for e in c.core.source.timeline if e["group"] == "characterUltimateUsed"
    )
    groups = defaultdict(list)
    output, prior = [], -1
    for record in rows(data["uses"]):
        order, status = integer(record["event_row_ordinal"]), record["status"]
        require(order > prior)
        prior = order
        if status not in ("decoded", "ultimate_body"):
            c.lose()
            continue
        t, pawn = integer(record["time_ms"]), integer(record["character_net_guid"])
        if not c.segment(t) or not actual[t, pawn]:
            c.lose("NoLink")
            continue
        actual[t, pawn] -= 1
        require(not output or output[-1]["t"] <= t)
        event = {"t": t}
        if status == "decoded":
            p = c.player(record["player_state_net_guid"])
            if (
                p
                and c.body(pawn) == p
                and timestamp(record["player_state_row_ordinal"])
                and timestamp(record["spawn_row_ordinal"])
                and c.life(pawn, t)
                and c.life(record["player_state_net_guid"], t)
            ):
                event["p"] = p
            else:
                c.lose("NoLink")
            group = groups[integer(record["first_payload_row_ordinal"])]
            require(integer(record["payload_index"]) == len(group))
            require(integer(record["payload_count"]) > len(group))
            if group:
                first, initial, index = group[0]
                require(
                    record["payload_count"] == first["payload_count"]
                    and initial["t"] == t
                    and first["character_net_guid"] == pawn
                    and first["player_state_net_guid"] == record["player_state_net_guid"]
                    and initial.get("p") == event.get("p")
                )
                event["repeatOf"] = index
            else:
                require(order == record["first_payload_row_ordinal"])
            group.append((record, event, len(output)))
        else:
            c.lose("NoLink")
        output.append(event)
    require(all(len(g) == g[0][0]["payload_count"] for g in groups.values()))
    if sum(actual.values()):
        c.lose("NoLink", sum(actual.values()))
    return output
