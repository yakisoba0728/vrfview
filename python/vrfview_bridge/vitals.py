from __future__ import annotations

from typing import NamedTuple

from .lifetimes import path_at
from .observations import FieldOrder, armor_type
from .source import finite


def snapshot_fields(export, player, actor, t, payload, ordinal, shields, packet=None):
    for key, section in payload.items():
        if not key.endswith(".ChangedComponent") or not section:
            continue
        result = payload.get(key.removesuffix("ChangedComponent") + "LifeResult")
        if not finite(result):
            continue
        name, owner = export.registry.get(section, (None, None))
        if name != "AttachedDamageSection" and owner and owner != actor:
            continue
        if name == "HealthDamageSection":
            yield {"t": t, "p": player, "hp": result}
        elif name in ("OverhealDamageSection", "DamageSection_Vampire_Q_BloodArmor"):
            yield {"t": t, "p": player, "overheal": result}
        elif name == "AttachedDamageSection" and armor_type(path_at(export.classes, owner, t, item=True)):
            shields.append(
                {
                    "time_ms": t,
                    "physical_row_ordinal": ordinal,
                    "packet_id": packet,
                    "balance": result,
                    "player": player,
                    "character_net_guid": actor,
                    "item_net_guid": owner,
                    "section_net_guid": section,
                }
            )


class ShieldReadings:
    def __init__(self, export):
        self.sections = {}
        self.diag = export.diag
        self.classes = export.classes
        self.entries = []
        for component, (name, item) in export.registry.items():
            if name == "AttachedDamageSection" and self.sections.setdefault(item, component) != component:
                self.sections[item] = None

    def observe(self, t, item, component, name, values, ordinal, packet=None):
        section = self.sections.get(item)
        kind = armor_type(path_at(self.classes, item, t, item=True))
        if not kind:
            return
        if not section or name == "MulticastNotifySetLife" and section != component:
            self.diag["missingArmorSection"] += 1
            return
        row = {
            "item_net_guid": item,
            "section_net_guid": section,
            "time_ms": t,
            "physical_row_ordinal": ordinal,
            "packet_id": packet,
        }
        if name == "CurrentRegenPool" and kind == "Plasma":
            row["pool"] = values.get("")
        elif name == "MulticastNotifySetLife" and section == component and values.get("bNewAlive") is True:
            row["life"] = values.get("NewLife")
        else:
            return
        self.entries.append(row)


class Pending(NamedTuple):
    life: float
    body: int | None
    placed: bool


def armor_changes(entries, pawns, diag, shields=(), balances=(), actors=None, registry=None):
    """A typed inventory slot takes precedence over the item's last known owner."""
    owners, inventory, pools, sections = {}, {}, {}, {}
    pending, depleted, equipped = {}, {}, {}
    bound, suspended = set(), set()

    def detach(player, t):
        suspended.discard(player)
        equipped.pop(player, None)
        old = inventory.pop(player, None)
        if old is not None:
            owners.pop(old, None)
            depleted.pop(old, None)
            pending.pop((t, old), None)

    for section, (name, actor) in (registry or {}).items():
        if name == "AttachedDamageSection" and sections.setdefault(actor, section) != section:
            sections[actor] = None
    for row in (*entries, *balances):
        if actor := row.get("item_net_guid"):
            section = row["section_net_guid"]
            if sections.setdefault(actor, section) != section:
                sections[actor] = None

    def measured(p, section, t, value, row, pawn=None):
        change = {"p": p, "t": t, "armor": value}
        if p in suspended:
            body, item = equipped[p]
            if value is None or not actors or pawn not in (None, body):
                return None
            if pawn is None and sections.get(item) != section:
                return None
            mark = FieldOrder(row.get("physical_row_ordinal"), row.get("packet_id"))
            kind = armor_type(path_at(actors.history, item, t, packet=mark.packet))
            # Item-only writes need both live references. A pawn reading already identifies its victim.
            allowed = (body,) if pawn is None else (None, body)
            if not kind or any(
                actors.binding(item, key, t, mark) not in allowed for key in ("Owner", "Instigator")
            ):
                return None
            suspended.remove(p)
            pending.pop((t, section), None)
            change["armorType"] = kind
            if kind == "Plasma" and section in pools:
                change["regenPool"] = pools[section]
        depleted[section] = (t, p) if value == 0 else None
        return change

    # A set_life may precede damage, or follow a section report in the same millisecond.
    def order(row):
        return row["time_ms"], row.get("physical_row_ordinal") or 0

    for row in sorted([*shields, *entries, *balances], key=order):
        t = row["time_ms"]
        if closed := row.get("closed"):
            section = sections.get(closed) or ("slot", closed)
            pools.pop(section, None)
            pending.pop((t, section), None)
            if previous := owners.get(section):
                detach(previous, t)
                yield {"p": previous, "t": t, "armorType": None, "armor": None}
            continue
        body = row.get("character_net_guid")
        player = pawns.get(body)
        if "slot" in row:
            bound.add(player)
            actor = row["slot"]
            if not actor:
                if row.get("revival") and player in equipped:
                    if equipped[player][0] != row["character_net_guid"]:
                        continue
                    suspended.add(player)
                    pools.pop(inventory[player], None)
                    depleted.pop(inventory[player], None)
                else:
                    detach(player, t)
                yield {"p": player, "t": t, "armorType": None, "armor": 0 if actor == 0 else None}
                continue
            section = sections.get(actor) or ("slot", actor)
        else:
            section = row["section_net_guid"]
            actor = row.get("item_net_guid")
            if (
                actor
                and actors
                and actors.current(actor, t, row.get("packet_id")) is not actors.current(actor, t)
            ):
                continue
            if "balance" in row:
                section = sections.get(actor) or ("slot", actor)
            elif actor and sections.get(actor) != section:
                diag["missingArmorSection"] += 1
                continue
            elif player in bound:
                continue
        if not section:
            diag["missingArmorSection"] += 1
            continue
        previous = owners.get(section)
        if inventory.get(previous) != section:
            previous = None
        if "pool" in row:
            pool = row["pool"]
            if finite(pool) and pool >= 0:
                pools[section] = pool
                if previous and previous not in suspended:
                    yield {"p": previous, "t": t, "regenPool": pool}
            else:
                diag["invalidShield"] += 1
            continue
        if "life" in row or "balance" in row:
            p = row.get("player", previous)
            wrong_body = body and p in equipped and equipped[p][0] != body
            if p and (previous not in (None, p) or inventory.get(p, section) != section or wrong_body):
                diag["unplacedArmorLife"] += 1
                continue
            value = row.get("balance", row.get("life"))
            life = value if finite(value) else None
            if life is None and previous and depleted.get(section) == (t, previous):
                continue
            placed = bool(p and (previous or p not in bound))
            if placed:
                if change := measured(p, section, t, life, row, body):
                    yield change
                elif life is not None:
                    diag["unplacedArmorLife"] += 1
            if not previous:
                if life is not None:
                    pending[t, section] = Pending(life, body, placed)
                elif (saved := pending.get((t, section))) and saved.life == 0:
                    continue
                else:
                    pending.pop((t, section), None)
            if life is None:
                diag["unplacedArmorLife"] += 1
            continue
        if player == previous and player not in suspended:
            continue
        if previous and previous != player:
            detach(previous, t)
            yield {"p": previous, "t": t, "armorType": None, "armor": None}
        if player:
            saved = pending.pop((t, section), None)
            detach(player, t)
            owners[section] = player
            inventory[player] = section
            if "slot" in row:
                equipped[player] = row["character_net_guid"], row["slot"]
            kind = armor_type(row["item_class"])
            # Some purchases write life just before the slot in the same tick.
            life = saved.life if saved and saved.body in (None, body) else None
            change = {"p": player, "t": t, "armorType": kind, "armor": life}
            if change["armor"] == 0:
                depleted[section] = (t, player)
            if kind == "Plasma" and section in pools:
                change["regenPool"] = pools[section]
            yield change
    diag["unplacedArmorLife"] += sum(not value.placed for value in pending.values())
