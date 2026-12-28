"""Isolated adapter for opt-in typed evidence producers that have no CLI.

This script runs with -I in a private directory. Only explicitly trusted tools may be
imported. Keep the interchange small and numeric. It is deleted after receipt checks.
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path


def check(ok):
    if not ok:
        raise ValueError("Inconsistent typed review evidence")


def orb_receipt(claim, deliveries, holds):
    a, b, h = claim.first, claim.second, claim.hold
    key = a.orb, a.opening
    check(deliveries[key] == 2 and holds[key] == 1)
    check(a.twin(b) and h.completed and h.status == "closed" and h.finish == 1)
    check(h.reciprocal is True and h.positive_samples and h.auth_row is not None)
    check(h.body == a.body and h.player == a.player and (h.orb, h.opening) == key)
    check(h.end_ms == a.time_ms and h.start_ms < h.end_ms)
    return {
        "t": a.time_ms,
        "packet": a.packet_id,
        "actor": a.orb,
        "opening": a.opening,
        "close": claim.close_row,
        "start": h.start_ms,
        "body": a.body,
        "player": a.player,
    }


def orbs(root):
    import ultimate_evidence

    result = ultimate_evidence.build(root, with_combat=False)
    check(result.combat_checked is False)
    report = result.orbs
    deliveries = Counter((a.orb, a.opening) for a in report.calls)
    holds = Counter((h.orb, h.opening) for h in report.holds if h.completed)
    check(tuple(p.receipt for p in result.pickups) == report.receipts)
    check(len(report.calls) == 2 * len(report.receipts) + len(report.unmatched))
    return {
        "receipts": [orb_receipt(r, deliveries, holds) for r in report.receipts],
        "unmatched": len(report.unmatched),
        "refused": len(report.refused),
    }


def release_row(r, edges):
    item, sender, w = r.item, r.sender, r.owner
    check((item, w.row) in edges and w.actor == item.guid and w.key == "Owner")
    check(r.target in ("flight", "body") and w.value and w.value != sender.body)
    check(r.restriction.actor == item.guid and r.restriction.value == sender.body)
    check(r.restriction.packet_id == w.packet_id and r.restriction.row > w.row)
    check(sender.slot.body == r.outgoing_slot.body == sender.body and sender.slot.contents.value == item.guid)
    check(sender.slot.binding == r.outgoing_slot.binding and r.outgoing_slot.contents.time_ms == w.time_ms)
    check(r.outgoing_slot.contents.value != item.guid)
    return {
        "t": w.time_ms,
        "packet": w.packet_id,
        "row": w.row,
        "actor": item.guid,
        "opening": item.opening,
        "body": sender.body,
        "player": sender.player,
        "target": r.target,
        "next": w.value,
    }


def pickup_row(r, edges):
    item, holder, w, call = r.item, r.holder, r.owner, r.pickup
    check((item, w.row) in edges and item == r.release.item and w.actor == item.guid and w.key == "Owner")
    check(w.value == r.source.value == r.attachment.value == holder.body == call.first.actor)
    check(
        r.source.actor == r.attachment.actor == item.guid
        and r.source.time_ms == r.attachment.time_ms == w.time_ms
    )
    check(
        holder.player == call.player
        and holder.slot.body == holder.body
        and holder.slot.contents.value == item.guid
    )
    check(call.first.value == item.guid and call.first.time_ms == w.time_ms == holder.slot.contents.time_ms)
    check(call.last_row < min(w.row, holder.slot.contents.row))
    check(r.route in ("pull", "direct", "air", "reland", "ground"))
    check((r.route == "direct") == (not r.proxies) == (r.release.target == "body"))
    check((r.relation == "self") == (holder.player == r.release.sender.player))
    if r.proxies:
        check(r.proxies[0].actor.guid == r.release.owner.value)
        check(all(p.reference.value == item.guid for p in r.proxies))
    return {
        "t": w.time_ms,
        "packet": w.packet_id,
        "row": w.row,
        "actor": item.guid,
        "opening": item.opening,
        "body": holder.body,
        "player": holder.player,
        "release": r.release.owner.row,
        "call": call.first.row,
        "relation": r.relation,
    }


def custody(root):
    import extract_item_custody

    result = extract_item_custody.build(root, with_inputs=False, with_combat=False)
    check(result.combat_checked is False and result.input_checked is False)
    edges = {(e.item, e.position.row) for item in result.items for e in item.edges if e.verified}
    unmatched = sum(1 for _ in result.unconfirmed())
    check(result.gun_calls == len(result.receipts) + unmatched)
    return {
        "releases": [release_row(r, edges) for r in result.releases],
        "receipts": [pickup_row(r, edges) for r in result.receipts],
        "unmatched": unmatched,
        "refused": len(result.refused),
    }


if __name__ == "__main__":
    name, tools, folder, destination = sys.argv[1:]
    sys.path.insert(0, tools)
    result = {"item_custody": custody, "ultimate_evidence": orbs}[name](Path(folder))
    with Path(destination).open("x", encoding="utf-8") as output:
        json.dump(dict(schema_version=1, producer=name, **result), output, allow_nan=False)
