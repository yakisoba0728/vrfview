"""Isolated adapter for opt-in typed evidence producers that have no CLI.

This script runs with -I in a private directory. Only explicitly trusted tools may be
imported. Keep the interchange small and numeric. It is deleted after receipt checks.
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from inspect import signature
from pathlib import Path


def check(ok):
    if not ok:
        raise ValueError("Inconsistent typed review evidence")


def _section(build):
    """A malformed optional section must not discard a parallel observation."""
    try:
        records = build()
        # Fail closed on invalid numbers before the common receipt is written.
        for record in records:
            json.dumps(record, allow_nan=False)
        return records
    except (AttributeError, LookupError, OverflowError, TypeError, ValueError):
        return None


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


def _slot_witness(owner, slot):
    """The producer can verify a later write on the same bound inventory slot."""
    binding, update = slot.binding, slot.contents
    check(type(update.value) is int and update.value >= 0)
    check(type(update.time_ms) is int and update.time_ms >= owner.time_ms)
    if update.time_ms == owner.time_ms:
        return {}
    check(binding.actor == update.actor == slot.body and binding.time_ms <= owner.time_ms)
    check(type(binding.value) is int and binding.value > 0 and binding.value == update.component)
    check(update.key == "contents" and type(update.packet_id) is int)
    check(binding.row < update.row and owner.row < update.row and owner.packet_id <= update.packet_id)
    return {"slotTime": update.time_ms, "slotPacket": update.packet_id}


def release_row(r, edges):
    item, sender, w = r.item, r.sender, r.owner
    check((item, w.row) in edges and w.actor == item.guid and w.key == "Owner")
    check(r.target in ("flight", "body") and w.value and w.value != sender.body)
    check(r.restriction.actor == item.guid and r.restriction.value == sender.body)
    check(r.restriction.packet_id == w.packet_id and r.restriction.row > w.row)
    check(sender.slot.body == r.outgoing_slot.body == sender.body and sender.slot.contents.value == item.guid)
    check(sender.slot.binding == r.outgoing_slot.binding and sender.slot.index == r.outgoing_slot.index)
    check(sender.slot.contents.time_ms < w.time_ms)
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
        **_slot_witness(w, r.outgoing_slot),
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
    check(call.first.value == item.guid and call.first.time_ms == w.time_ms)
    check(r.confirmed_ms == holder.slot.contents.time_ms)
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
        **_slot_witness(w, holder.slot),
    }


def custody(root):
    import extract_item_custody

    result = extract_item_custody.build(root, with_inputs=False, with_combat=False)
    check(result.combat_checked is False and result.input_checked is False)
    edges = {(e.item, e.position.row) for item in result.items for e in item.edges if e.verified}
    unmatched = sum(1 for _ in result.unconfirmed())

    def pickups():
        check(result.gun_calls == len(result.receipts) + unmatched)
        return [pickup_row(r, edges) for r in result.receipts]

    return {
        "releases": [release_row(r, edges) for r in result.releases],
        "receipts": _section(pickups),
        "unmatched": unmatched,
        "refused": len(result.refused),
    }


def lineage_row(life, observation):
    point = observation.at
    steps, subject = observation.primary.steps, observation.primary.body
    check(life.includes(point) and len(steps) in (1, 2))
    check(len(steps) == 1 or any(branch.body == subject for branch in observation.corroboration))
    actor, visited, links = life.actor, set(), []
    for step in steps:
        check(actor not in visited and step.role == "Instigator" and step.at.actor == actor)
        check(
            step.at.row <= point.row
            and step.at.time_ms <= point.time_ms
            and step.at.packet_id <= point.packet_id
        )
        visited.add(actor)
        actor = step.value
        links.append(step.at.row)
    check(actor == subject.actor and actor not in visited)
    check(max(subject.state_row, subject.spawn_row) <= point.row)
    if observation.owner:
        owner = observation.owner
        check(len(owner.steps) == 1 and owner.steps[0].role == "Owner")
        check(owner.steps[0].at.actor == life.actor and owner.steps[0].value == owner.body.actor)
    end = observation.changed_at
    if end:
        check(end.row > point.row and end.time_ms >= point.time_ms and end.packet_id >= point.packet_id)
        # Public event clocks cannot distinguish an observation replaced in the same millisecond.
        if end.time_ms == point.time_ms:
            return None
    return {
        "t": point.time_ms,
        "packet": point.packet_id,
        "row": point.row,
        "end": end.time_ms if end else None,
        "actor": life.actor,
        "opening": life.opening,
        "body": subject.actor,
        "player": subject.state,
        "state": subject.state_row,
        "spawn": subject.spawn_row,
        "links": links,
        "owner": observation.owner.body.state if observation.owner else None,
    }


def lineage(root):
    import ability_lineage

    history = ability_lineage.build(root)
    receipts, unmatched = [], 0
    for record in history.records:
        if record.refusal or record.infrastructure or not record.observations:
            unmatched += 1
            continue
        for observation in record.observations:
            if claim := lineage_row(record.lifetime, observation):
                receipts.append(claim)
    return {"receipts": receipts, "unmatched": unmatched, "refused": len(history.refused)}


def phase_endpoint(life, signal, role, on):
    point = signal.at
    check(signal.role == role and signal.on is on)
    check(point.actor == life.actor and point.channel == life.channel and life.includes(point))
    result = {"t": point.time_ms, "packet": point.packet_id, "row": point.row}
    if role == "screen":
        # WallActivated must precede the matching component state in one packet.
        second = signal.component
        check(second and second.component and second.actor == life.actor and second.channel == life.channel)
        check(second.row > point.row and second.clock() == point.clock() and life.includes(second))
        result.update(component=second.component, pair=second.row)
    elif role == "cloud":
        # Count a continuous command only on this receiver, never from its duration setting.
        loop = signal.loop
        if on:
            check(loop and loop.anchor == point)
        elif loop:
            stop = loop.stop
            check(
                stop
                and stop.actor == life.actor
                and stop.channel == life.channel
                and stop.time_ms == point.time_ms
            )
            check(stop.row > point.row and stop.packet_id >= point.packet_id and life.includes(stop))
            result["stop"] = stop.row
    return result


def phases(root):
    import extract_effect_phases

    # Newer producers also decode timer settings and trap programs by default.
    # They are independent of these activation receipts. Select once before reading
    # so a producer failure never causes a retry with weaker validation.
    build = extract_effect_phases.build
    options = {"with_blinds": False, "with_effects": False}
    if "with_programs" in signature(build).parameters:
        options["with_programs"] = False
    history = build(root, **options)
    check(history.blinds is None and history.effects is None)
    receipts, unmatched = [], 0
    for span in history.spans:
        role, life = span.role, span.lifetime
        if role == "draining":
            continue  # Fuel consumption cannot establish an effect area.
        check(role in ("screen", "cloud", "burrowed"))
        start = phase_endpoint(life, span.first, role, True)
        end = None
        if span.end:
            check(span.censored is None)
            closed = phase_endpoint(life, span.end, role, False)
            check(closed["row"] > start["row"] and closed["packet"] >= start["packet"])
            if closed["t"] <= start["t"]:
                # Millisecond timestamps cannot resolve a zero-length pair.
                unmatched += 1
                continue
            if role != "cloud" or span.first.loop == span.end.loop:
                end = closed
        else:
            check(span.censored in ("closed", "stream_end", "invalidated", "clock"))
        receipts.append(
            {
                "signal": role,
                "actor": life.actor,
                "opening": life.opening,
                "channel": life.channel,
                "start": start,
                "end": end,
            }
        )
    return {"receipts": receipts, "unmatched": unmatched, "refused": len(history.refused)}


def alarms(root):
    import combat_evidence

    # The integrated ledger renamed _events and now reads physical event
    # ordinals from the export itself. Adapt only inside this one-shot process.
    ledger = getattr(combat_evidence, "ledger", None)
    adapt = not hasattr(ledger, "_events") and hasattr(ledger, "_read_events")
    if adapt:
        ledger._events = lambda events, identity, counts: ledger._read_events(root, identity, counts)
    try:
        history = combat_evidence.build(root, with_effects=False)
    finally:
        if adapt:
            del ledger._events
    receipts = []
    for death, alarm in history.confirmed_alarms():
        caller = alarm.caller_body
        check(alarm.time_ms == death.time_ms and alarm.packet_id < death.packet_id)
        check(alarm.last_row < death.hit_row and alarm.caller == caller.pawn == death.pawn)
        check(caller.player == death.victim and max(caller.state_row, caller.spawn_row) <= alarm.first_row)
        receipt = {
            "t": alarm.time_ms,
            "packet": alarm.packet_id,
            "row": alarm.first_row,
            "body": caller.pawn,
            "player": caller.player,
        }
        if alarm.sightings is not None:
            check(1 <= len(alarm.sightings) <= 5)
            targets = []
            for (pawn, point), body in zip(alarm.sightings, alarm.target_bodies, strict=True):
                target = {"body": pawn, "at": point}
                if body:
                    check(pawn == body.pawn and max(body.state_row, body.spawn_row) <= alarm.first_row)
                    target["player"] = body.player
                targets.append(target)
            receipt["targets"] = targets
        receipts.append(receipt)
    receipts.sort(key=lambda row: row["row"])
    return {
        "receipts": receipts,
        "unmatched": len(history.sightings) - len(receipts),
        "refused": history.counts.get("invalid_signals", 0),
    }


def last_seen_rows(root):
    """Reserved API. No movement fallback if the trusted tools lack this producer."""
    import last_seen

    history = last_seen.build(root, with_checkpoints=False)
    check(history.with_checkpoints is False)
    receipts = []
    for observation in history.snapshots:
        location, facing = observation.location, observation.facing
        check(location.role == "location" and facing.role == "facing")
        check(location.declared is True and facing.declared is True)
        check(location.source == facing.source == "fields")
        a, b = location.at, facing.at
        check(b.row == a.row + 1 and a.time_ms == b.time_ms and a.packet_id == b.packet_id)
        check(a.actor == b.actor and a.channel == b.channel and a.component == b.component)
        receipt = {
            "t": a.time_ms,
            "packet": a.packet_id,
            "row": a.row,
            "facingRow": b.row,
            "body": observation.pawn,
            "at": location.value,
            "facing": facing.value,
        }
        if observation.player is not None:
            receipt["player"] = observation.player
        receipts.append(receipt)
    return {
        "build": history.build,
        "mainOnly": True,
        "receipts": receipts,
        "refused": len(history.refused),
        "unmatched": 0,
    }


def projectiles(root):
    import projectile_contacts as contacts

    history = contacts.build(root, with_placements=False)
    actors = {life.actor: life for life in history.projectiles}

    def witness(at):
        life = actors[at.actor]
        check(life.includes(at) and life.channel == at.channel)
        return {
            "t": at.time_ms,
            "packet": at.packet_id,
            "row": at.row,
            "actor": at.actor,
            "opening": life.opening,
            "channel": at.channel,
        }

    def plans():
        records = []
        for plan in history.paths:
            if plan.children in ("verified", "absent"):
                records.append(dict(witness(plan.at), path=plan.points))
            else:
                check(plan.children == "invalid")
        return records

    def motion():
        # Stops and plan replacements end measured continuity even when a
        # forecast cannot be published. Never mix their coordinates with motion.
        boundaries = [plan.at for plan in history.paths] + [stop.at for stop in history.stops]
        records = [{"actor": at.actor, "row": at.row, "boundary": True} for at in boundaries]
        for sample in history.movement:
            records.append(dict(witness(sample.at), at=sample.location, velocity=sample.velocity))
        for failure in rejected:
            if failure.projectile in actors:
                records.append({"actor": failure.projectile, "row": failure.at.row, "boundary": True})
        return sorted(records, key=lambda row: row["row"])

    refused = sum(f.role in (contacts.PATH, "path_children") for f in history.refused)
    rejected = [f for f in history.refused if f.role in (contacts.PATH, contacts.STOP, "ReplicatedMovement")]
    return {
        "receipts": _section(plans),
        "refused": refused,
        "unmatched": 0,
        "motion": _section(motion),
        "rejected": len(rejected),
    }


if __name__ == "__main__":
    name, tools, folder, destination = sys.argv[1:]
    sys.path.insert(0, tools)
    producers = {
        "item_custody": custody,
        "ultimate_evidence": orbs,
        "ability_lineage": lineage,
        "effect_phases": phases,
        "combat_evidence": alarms,
        "last_seen": last_seen_rows,
        "projectile_contacts": projectiles,
    }
    result = producers[name](Path(folder))
    with Path(destination).open("x", encoding="utf-8") as output:
        json.dump(dict(schema_version=1, producer=name, **result), output, allow_nan=False)
