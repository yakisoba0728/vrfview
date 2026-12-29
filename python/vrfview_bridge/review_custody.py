"""Cross-check typed orb and weapon claims against the export and project bundle-local links."""

from __future__ import annotations

from .observations import WEAPONS, weapon
from .review_receipts import integer, require, rows
from .source import finite

ORB = "/Game/GameObjects/CollectibleOrbs/UltPointOrb.UltPointOrb_C"
FLIGHT = "/Game/Weapons/WeaponPickups/EquippablePickupProjectile.EquippablePickupProjectile_C"


def _position(item, life):
    # Only the measured collectible/flight actor's opening position. A body, its camera and
    # the last location of a moving proxy cannot establish a pickup coordinate.
    values = [life.row.get("spawn_" + axis) for axis in "xyz"]
    if all(map(finite, values)):
        item["at"] = values


def _identity(c, row, at, packet=None):
    p = c.player(row["player"])
    if (
        p
        and p == c.body(row["body"])
        and c.life(row["player"], at, packet)
        and c.life(row["body"], at, packet)
    ):
        return p
    return None


def _gaps(c, data, calls=True):
    c.lose("Rejected", integer(data["refused"]))
    if calls:
        c.lose("NoLink", integer(data["unmatched"]))


def orbs(c):
    data = c.reports["ultimate_evidence"]
    _gaps(c, data)
    output, used = [], set()
    for row in rows(data["receipts"]):
        start, t, packet = integer(row["start"]), integer(row["t"]), integer(row["packet"])
        opening, close = integer(row["opening"]), integer(row["close"])
        require(start < t and opening < close and opening not in used)
        used.add(opening)
        segment, p = c.segment(t), _identity(c, row, t, packet)
        life = c.life(row["actor"], start)
        end = c.core.source.actors[close]
        if not (
            segment
            and c.segment(start) is segment
            and p
            and life
            and life.opening == opening
            and life.row.get("class_path") == ORB
            and life.end == t
            and life.close_packet is not None
            and life.close_packet > packet
            and end["event"] == "close"
            and end["time_ms"] == t
            and end["packet_id"] == life.close_packet
            and end["actor_net_guid"] == row["actor"]
        ):
            c.lose("NoLink")
            continue
        item = {"t": t, "p": p}
        _position(item, life)
        output.append(item)
    return sorted(output, key=lambda item: item["t"])


def _gun(c, row):
    life = c.life(row["actor"], row["t"], row["packet"])
    if not life or life.opening != integer(row["opening"]):
        return None
    name = weapon(life.row.get("class_path"))
    return name if name in WEAPONS.values() and name not in ("Spike", "Melee") else None


def _slot_time(c, row, *, outgoing=False):
    t = integer(row["t"])
    if "slotTime" not in row:
        require("slotPacket" not in row)
        return t
    confirmed, packet = integer(row["slotTime"]), integer(row["slotPacket"])
    require(confirmed > t and packet >= integer(row["packet"]))
    if c.segment(confirmed) is not c.segment(t):
        return None
    # Confirm that the slot update still belongs to this body generation.
    # An outgoing slot no longer contains the gun, which may already be gone.
    for key in ("player", "body") if outgoing else ("player", "body", "actor"):
        prior = c.life(row[key], t - 1 if outgoing else t, None if outgoing else row["packet"])
        if not prior or c.life(row[key], confirmed, packet) is not prior:
            return None
    return confirmed


def drops(c):
    data = c.reports["item_custody"]
    _gaps(c, data, calls=False)
    output, witnessed = [], {}
    prior, clock = -1, -1
    for row in rows(data["releases"]):
        t, ordinal = integer(row["t"]), integer(row["row"])
        require(ordinal > prior and t >= clock and row["target"] in ("body", "flight"))
        prior, clock = ordinal, t
        # The sending slot and its owner are proven immediately *before* the write.
        p, gun = _identity(c, row, t - 1) if t else None, _gun(c, row)
        if not p or not gun or not c.segment(t) or _slot_time(c, row, outgoing=True) is None:
            c.lose("NoLink")
            continue
        item = {"t": t, "p": p, "gun": gun}
        if row["target"] == "flight":
            proxy = c.life(row["next"], t)
            if not proxy or proxy.start != t or proxy.row.get("class_path") != FLIGHT:
                c.lose("NoLink")
                continue
            _position(item, proxy)
        witnessed[ordinal] = (len(output), row)
        output.append(item)
    c.releases = witnessed
    return output


def pickups(c):
    data = c.reports["item_custody"]
    _gaps(c, data)
    if "weaponDrops" not in c.review:
        c.lose("NoLink", len(data["receipts"]))
        return None
    output, used = [], set()
    prior, clock = -1, -1
    for row in rows(data["receipts"]):
        t, call, owner = integer(row["t"]), integer(row["call"]), integer(row["row"])
        release = integer(row["release"])
        require(prior < call < owner and t >= clock and release <= owner and release not in used)
        prior, clock = call, t
        used.add(release)
        p, gun = _identity(c, row, t, row["packet"]), _gun(c, row)
        if not p or not gun or release not in c.releases:
            c.lose("NoLink")
            continue
        index, source = c.releases[release]
        before = c.review["weaponDrops"][index]
        direct = source["target"] == "body"
        require(row["actor"] == source["actor"] and row["opening"] == source["opening"])
        require(gun == before["gun"] and t >= before["t"] and (owner == release) == direct)
        require(not direct or source["next"] == row["body"] and t == before["t"])
        require(row["relation"] in (None, "self", "ally", "enemy"))
        require((row["relation"] == "self") == (before["p"] == p))
        confirmed = _slot_time(c, row)
        if confirmed is None or not c.segment(t) or c.segment(before["t"]) is not c.segment(t):
            c.lose("NoLink")
            continue
        output.append({"t": confirmed, "p": p, "gun": gun, "drop": index})
    # Late slots can confirm in a different order than the original pickup calls.
    return sorted(output, key=lambda item: item["t"])


def transfers(c):
    if "weaponPickups" not in c.review or "weaponDrops" not in c.review:
        # Never synthesize a handoff when its source family was quarantined.
        c.lose("NoLink")
        return None
    data = c.reports["item_custody"]
    _gaps(c, data)
    c.lose("NoLink", len(data["receipts"]) - len(c.review["weaponPickups"]))
    output = []
    # Enumerate final confirmation order, including self-recoveries. The public
    # zero-based pickup link must resolve before following its original drop.
    for i, row in enumerate(c.review["weaponPickups"]):
        before = c.review["weaponDrops"][row["drop"]]
        # A self-recovery is still a pickup. Purchases and replacement flags never count as handoffs.
        if before["p"] != row["p"]:
            output.append(
                {"t": row["t"], "from": before["p"], "to": row["p"], "gun": row["gun"], "pickup": i}
            )
    return output
