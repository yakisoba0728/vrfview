from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from itertools import pairwise

from .lifetimes import path_at
from .observations import SLOTS, agent, armor_type, weapon
from .source import CLASSES, timestamp

ITEMS = ("primary", "sidearm", "armorType")
SIDEARMS = set(CLASSES["sidearms"])


def _in_round(rounds, index, t):
    row = rounds[index]
    return row["start"] <= t and (t < row["end"] or index == len(rounds) - 1 and t == row["end"])


def _resets(rounds, events, players, states):
    starts = [r["start"] for r in rounds]
    actions = defaultdict(set)
    swaps, uncertain = set(), set()
    for event in events:
        kind = event["kind"]
        if kind not in ("kill", "revive", "switch") or event.get("estimate"):
            continue
        i = bisect_right(starts, event["t"]) - 1
        if i < 0 or not _in_round(rounds, i, event["t"]):
            continue
        if kind == "switch":
            # A switch on the first tick of a segment belongs to that entry boundary.
            swaps.add(i - 1 if event["t"] == starts[i] else i)
            continue
        p = event.get("target" if kind == "kill" else "p")
        if p:
            actions[i, event["t"], p].add(kind)
        else:
            uncertain.add(i)
    dead = defaultdict(set)
    for (i, t, p), kinds in sorted(actions.items()):
        if "revive" in kinds:
            yield t, p, "revive"
        # A tied death and return leave the prior life state unchanged.
        if len(kinds) == 1:
            if "kill" in kinds:
                dead[i].add(p)
            else:
                dead[i].discard(p)
    grants = defaultdict(dict)
    for row in states:
        if "credits" in row:
            i = bisect_right(starts, row["t"]) - 1
            if i > 0 and row["t"] <= rounds[i].get("live", -1) and _in_round(rounds, i, row["t"]):
                grants[i].setdefault(row["p"], (row["t"], row["credits"]))
    if starts and starts[0]:
        for p in players:
            yield starts[0], p, "reset"
    for i, (prev, current) in enumerate(pairwise(rounds)):
        opening = [grant for grant in grants[i + 1].values() if grant[1] > 0]
        economy = (
            i in swaps
            and len(set(opening)) < len(opening)
            and prev.get("sourceNumber") is not None
            and current.get("sourceNumber") == prev["sourceNumber"] + 1
            and prev.get("attack")
            and current.get("attack")
            and prev["attack"] != current["attack"]
        )
        gap = (
            prev["end"] != current["start"]
            or i in uncertain
            or (
                prev.get("sourceNumber") is not None
                and current.get("sourceNumber") is not None
                and current["sourceNumber"] != prev["sourceNumber"] + 1
            )
        )
        for p in players if gap or economy else dead[i]:
            yield current["start"], p, "reset"


class Inventory:
    def __init__(self):
        self.writes = []
        self.equipment = []
        self.modern = set()
        self.hands = defaultdict(list)

    def held(self, player, row):
        history = self.hands[player]
        index = bisect_right(history, row["time_ms"], key=lambda q: q[0])
        return index and history[index - 1][1:] == (row["body"], row["item"])

    def spawn(self, t, body):
        self.writes.append((t, body, "spawn", None, None))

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

    def attach(self, rounds, pawns, classes, events=(), states=()):
        shields = []
        bindings = defaultdict(dict)
        contents, assigned = {}, {}
        touched, active = {}, {}
        bodies = defaultdict(list)
        for body, player in pawns.items():
            bodies[player].append(body)
        cuts = [
            (t, body, reason, None, -1)
            for t, player, reason in _resets(rounds, events, bodies, states)
            for body in bodies[player]
        ]
        for item, lives in getattr(classes, "lives", {}).items():
            for life in lives:
                if (
                    life.end is not None
                    and armor_type(life.row.get("class_path"))
                    and (not rounds or life.end <= rounds[-1]["end"])
                ):
                    cuts.append((life.end, item, "close", None, -2))
        writes = sorted(cuts + self.writes, key=lambda entry: entry[0])
        i = 0

        def clear(t, body, revive=False):
            self.hands[pawns[body]].append((t, body, 0))
            touched.pop(body, None)
            if "armorType" in bindings[body]:
                reset = {"time_ms": t, "physical_row_ordinal": -1, "character_net_guid": body, "slot": None}
                if revive:
                    reset["revival"] = True
                shields.append(reset)
            for key in [k for k in contents if k[0] == body]:
                del contents[key]

        def release(item, holder=None):
            prior = assigned.pop(item, None)
            if prior and prior != holder:
                old = prior, bindings[prior].get("armorType")
                if contents.get(old) == item:
                    contents.pop(old)

        def consume(limit):
            nonlocal i
            while i < len(writes) and (limit is None or writes[i][0] <= limit):
                t, body, key, value, ordinal = writes[i]
                i += 1
                if key == "close":
                    release(body)
                    shields.append({"time_ms": t, "physical_row_ordinal": -2, "closed": body})
                    continue
                if body not in pawns:
                    continue
                p = pawns[body]
                slots = bindings[body]
                if key in ("reset", "revive"):
                    clear(t, body, key == "revive")
                    continue
                if key in ("held", "spawn"):
                    prior = active.get(p)
                    if prior and prior != body:
                        clear(t, prior)
                        self.equipment.append(
                            {"p": p, "t": t, "weapon": None, "armorType": None, "armor": None}
                        )
                    active[p] = body
                    if key == "held":
                        self.hands[p].append((t, body, value))
                        self.equipment.append(
                            {"p": p, "t": t, **_held(body, value, slots, contents, classes, t)}
                        )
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
                    release(value, body)
                    assigned[value] = body
                shields.append(
                    {
                        "time_ms": t,
                        "physical_row_ordinal": ordinal,
                        "character_net_guid": body,
                        "slot": value,
                        "item_class": path_at(classes, value, t, item=True),
                    }
                )

        for index, segment in enumerate(rounds):
            live = segment.get("live")
            if live is None or not _in_round(rounds, index, live):
                continue
            consume(live)
            if not touched:
                continue
            candidates = defaultdict(list)
            for body, slots in bindings.items():
                if touched.get(body, -1) < segment["start"]:
                    continue
                candidates[pawns[body]].append(_loadout(body, slots, contents, classes, live))
            segment["loadouts"] = [
                {"p": p, **options[0]}
                for p, options in sorted(candidates.items())
                if len(options) == 1 and options[0]
            ]
        consume(None)
        return shields


def _held(body, actor, slots, contents, classes, t):
    path = path_at(classes, actor, t, item=True) or ""
    name = weapon(path)
    leaf = path.rsplit("/", 1)[-1].split(".")[0]
    if leaf == "Equippable_Unarmed":
        name = "Unarmed"
    elif leaf == "Bomb_Defuser":
        name = "Defuser"
    change = {"weapon": name}
    if not actor or not agent(path) or agent(path) != agent(path_at(classes, body, t, item=True)):
        return change
    # The class letters are not stable hotkeys. Require a unique live slot.
    matches = [
        code
        for code, key, _ in CLASSES["abilitySlots"]
        if slots.get(key) and contents.get((body, slots[key])) == actor
    ]
    if len(matches) == 1:
        change["equippedSlot"] = matches[0]
    return change


def _loadout(body, slots, contents, classes, t):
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
        path = path_at(classes, actor, t, item=True) or ""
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
