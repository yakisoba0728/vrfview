"""Project complete buy-end inventories from typed, main-stream slot references only."""

from __future__ import annotations

from collections import defaultdict

from .observations import armor_type, weapon
from .source import timestamp

# AresInventory.ItemSlots is a static array starting at handle 2. Validate
# each property checksum independently, including ItemSlot.Contents.
SLOTS = {2: ("primary", 3092365079), 3: ("sidearm", 15587442), 13: ("armorType", 1867528214)}
SIDEARMS = {"Classic", "Frenzy", "Shorty", "Ghost", "Compact Pistol", "Sheriff"}


class Inventory:
    def __init__(self):
        self.writes = []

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
        self.writes.append((row["time_ms"], row["actor_net_guid"], key, value))

    def attach(self, rounds, pawns, classes):
        if not self.writes:
            return
        bindings = defaultdict(dict)
        contents = {}
        touched = {}
        self.writes.sort(key=lambda entry: entry[0])
        i = 0
        for segment in rounds:
            live = segment.get("live")
            if live is None:
                continue
            while i < len(self.writes) and self.writes[i][0] <= live:
                t, body, key, value = self.writes[i]
                i += 1
                if body not in pawns:
                    continue
                if isinstance(key, str):
                    bindings[body][key] = value
                else:
                    contents[body, key] = value
                    touched[body] = t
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


def _loadout(body, slots, contents, classes):
    if len(slots) != 3 or len(set(slots.values())) != 3:
        return None
    result = {}
    for key, slot in slots.items():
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
