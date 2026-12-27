from __future__ import annotations

from .lifetimes import path_at
from .observations import armor_type
from .source import finite


def snapshot_fields(export, player, actor, t, payload, ordinal, shields):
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
        elif name == "AttachedDamageSection" and "ArmorItem" in (
            path_at(export.classes, owner, t, item=True) or ""
        ):
            shields.append(
                {
                    "time_ms": t,
                    "physical_row_ordinal": ordinal,
                    "balance": result,
                    "player": player,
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

    def observe(self, t, item, component, name, values, ordinal):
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
        }
        if name == "CurrentRegenPool" and kind == "Plasma":
            row["pool"] = values.get("")
        elif name == "MulticastNotifySetLife" and section == component and values.get("bNewAlive") is True:
            row["life"] = values.get("NewLife")
        else:
            return
        self.entries.append(row)


def armor_changes(entries, pawns, diag, shields=(), balances=()):
    """A typed inventory slot takes precedence over the item's last known owner."""
    owners, inventory, pools, sections = {}, {}, {}, {}
    pending, depleted = {}, {}
    bound = set()

    def detach(player):
        old = inventory.pop(player, None)
        if old is not None:
            owners.pop(old, None)
            depleted.pop(old, None)

    for row in (*entries, *balances):
        if actor := row.get("item_net_guid"):
            section = row["section_net_guid"]
            if sections.setdefault(actor, section) != section:
                sections[actor] = None

    # A set_life may precede damage, or follow a section report in the same millisecond.
    def order(row):
        return row["time_ms"], row.get("physical_row_ordinal") or 0

    for row in sorted([*shields, *entries, *balances], key=order):
        t = row["time_ms"]
        if closed := row.get("closed"):
            section = sections.get(closed) or ("slot", closed)
            pools.pop(section, None)
            if previous := owners.get(section):
                detach(previous)
                yield {"p": previous, "t": t, "armorType": None, "armor": None}
            continue
        if "balance" in row:
            p = row["player"]
            if p not in bound or inventory.get(p) in (
                row["section_net_guid"],
                ("slot", row["item_net_guid"]),
            ):
                section = row["section_net_guid"]
                depleted[section] = (t, p) if row["balance"] == 0 else None
                yield {"p": p, "t": t, "armor": row["balance"]}
            else:
                diag["unplacedArmorLife"] += 1
            continue
        player = pawns.get(row.get("character_net_guid"))
        if "slot" in row:
            bound.add(player)
            actor = row["slot"]
            if not actor:
                detach(player)
                yield {"p": player, "t": t, "armorType": None, "armor": 0 if actor == 0 else None}
                continue
            section = sections.get(actor) or ("slot", actor)
        else:
            section = row["section_net_guid"]
            if player in bound:
                continue
        if not section:
            diag["missingArmorSection"] += 1
            continue
        previous = owners.get(section)
        if "pool" in row:
            pool = row["pool"]
            if finite(pool) and pool >= 0:
                pools[section] = pool
                if previous and inventory.get(previous) == section:
                    yield {"p": previous, "t": t, "regenPool": pool}
            else:
                diag["invalidShield"] += 1
            continue
        if "life" in row:
            life = row["life"] if finite(row["life"]) else None
            if previous and inventory.get(previous) == section:
                if life is None and depleted.get(section) == (t, previous):
                    continue
                depleted[section] = (t, previous) if life == 0 else None
                yield {"p": previous, "t": t, "armor": life}
                if life is None:
                    diag["unplacedArmorLife"] += 1
            elif life is not None:
                pending[t, section] = life
            elif pending.get((t, section)) != 0:
                pending.pop((t, section), None)
                diag["unplacedArmorLife"] += 1
            continue
        if player == previous and (not player or inventory.get(player) == section):
            continue
        if previous and inventory.get(previous) == section:
            detach(previous)
            yield {"p": previous, "t": t, "armorType": None, "armor": None}
        if player:
            detach(player)
            owners[section] = player
            inventory[player] = section
            kind = armor_type(row["item_class"])
            # Some purchases write life just before the slot in the same tick.
            change = {"p": player, "t": t, "armorType": kind, "armor": pending.pop((t, section), None)}
            if change["armor"] == 0:
                depleted[section] = (t, player)
            if kind == "Plasma" and section in pools:
                change["regenPool"] = pools[section]
            yield change
    diag["unplacedArmorLife"] += len(pending)
