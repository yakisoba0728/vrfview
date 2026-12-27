from __future__ import annotations

from collections import defaultdict

from .observations import SLOTS, agent, armor_type, weapon
from .source import timestamp

ABILITIES = {"C": 3, "Q": 4, "E": 5, "X": 9}
ITEMS = ("primary", "sidearm", "armorType")
SIDEARMS = {"Classic", "Frenzy", "Shorty", "Ghost", "Compact Pistol", "Sheriff"}


class Inventory:
    def __init__(self):
        self.writes = []
        self.equipment = []
        self.modern = set()

    def equip(self, t, body, value, legacy=False):
        # The legacy field keeps reporting stale items after the newer property takes over.
        if legacy and body in self.modern:
            return
        if timestamp(value):
            if not legacy:
                self.modern.add(body)
            self.writes.append((t, body, "held", value, None))

    def observe(self, row, value):
        group, handle = row.get("group_path"), row.get("handle")
        if (
            group == "/Script/ShooterGame.AresInventory"
            and row["field_name"] == "ItemSlots"
            and handle in SLOTS
        ):
            key, checksum = SLOTS[handle]
        elif group == "/Script/ShooterGame.ItemSlot" and row["field_name"] == "Contents" and handle == 0:
            key, checksum = row.get("object_net_guid"), 914122246
            if not key:
                return
        else:
            return
        # An invalid write suppresses old evidence. Zero explicitly clears an item.
        if row.get("compatible_checksum") != checksum or not timestamp(value):
            value = None
        self.writes.append(
            (row["time_ms"], row["actor_net_guid"], key, value, row.get("physical_row_ordinal"))
        )

    def attach(self, rounds, pawns, classes):
        shields = []
        if not self.writes:
            return shields
        bindings = defaultdict(dict)
        contents, assigned = {}, {}
        touched = {}
        self.writes.sort(key=lambda entry: entry[0])
        i = 0

        def consume(limit):
            nonlocal i
            while i < len(self.writes) and (limit is None or self.writes[i][0] <= limit):
                t, body, key, value, ordinal = self.writes[i]
                i += 1
                if body not in pawns:
                    continue
                slots = bindings[body]
                if key == "held":
                    equipped = _held(body, value, slots, contents, classes)
                    self.equipment.append({"p": pawns[body], "t": t, **equipped})
                    continue
                if isinstance(key, str):
                    if key in slots and slots[key] == value:
                        continue
                    slots[key] = value
                    if key != "armorType":
                        continue
                    value = contents.get((body, value))
                else:
                    contents[body, key] = value
                    if value is not None:
                        touched[body] = t
                    if slots.get("armorType") != key:
                        continue
                if value:
                    prior = assigned.get(value)
                    if prior and prior != body:
                        old = (prior, bindings[prior].get("armorType"))
                        if contents.get(old) == value:
                            contents.pop(old)
                    assigned[value] = body
                shields.append(
                    {
                        "time_ms": t,
                        "physical_row_ordinal": ordinal,
                        "character_net_guid": body,
                        "slot": value,
                        "item_class": classes.get(value),
                    }
                )

        for segment in rounds:
            live = segment.get("live")
            if live is None:
                continue
            consume(live)
            if not touched:
                continue
            candidates = defaultdict(list)
            for body, slots in bindings.items():
                if touched.get(body, -1) < segment["start"]:
                    continue
                candidates[pawns[body]].append(_loadout(body, slots, contents, classes))
            segment["loadouts"] = [
                {"p": p, **options[0]}
                for p, options in sorted(candidates.items())
                if len(options) == 1 and options[0]
            ]
        consume(None)
        return shields


def _held(body, actor, slots, contents, classes):
    path = classes.get(actor, "")
    name = weapon(path)
    leaf = path.rsplit("/", 1)[-1].split(".")[0]
    if leaf == "Equippable_Unarmed":
        name = "Unarmed"
    elif leaf == "Bomb_Defuser":
        name = "Defuser"
    change = {"weapon": name}
    if not actor or not agent(path) or agent(path) != agent(classes.get(body)):
        return change
    # The class letters are not stable hotkeys. Require a unique live slot.
    matches = [
        code
        for key, code in ABILITIES.items()
        if slots.get(key) and contents.get((body, slots[key])) == actor
    ]
    if len(matches) == 1:
        change["equippedSlot"] = matches[0]
    return change


def _loadout(body, slots, contents, classes):
    if not all(slots.get(k) for k in ITEMS) or len({slots[k] for k in ITEMS}) != len(ITEMS):
        return None
    result = {}
    for key in ITEMS:
        slot = slots[key]
        actor = contents.get((body, slot))
        if not slot or actor is None:
            return None
        if not actor:
            result[key] = None
            continue
        path = classes.get(actor, "")
        if key == "armorType":
            name = armor_type(path)
        else:
            name = weapon(path) if "/Equippables/Guns/" in path else None
            if (key == "sidearm") != (name in SIDEARMS):
                return None
        if not name:
            return None
        result[key] = name
    return result
