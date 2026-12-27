"""Magazine, reserve and reload state follow both item ownership and the held slot."""

from __future__ import annotations

import json
from collections import defaultdict

from .source import timestamp

AMMO = {"MagazineAmmo": "magazineAmmo", "ReserveAmmo": "reserveAmmo"}
RELOADS = {"ReloadState", "ReloadStateEmpty"}
FIELDS = {"NewCurrentEquippable", "Owner", "AuthResourceAmount", "CurrentState"}


class Firearms:
    def __init__(self):
        self.held, self.owners, self.visible = {}, {}, {}
        self.amounts = defaultdict(dict)

    def update(self, t, body, gun, equipped=False):
        connected = gun and self.held.get(body) == gun and self.owners.get(gun) == body
        current = self.amounts.get(gun, {}) if connected else {}
        previous = self.visible.get(body, {})
        if not body or current == previous and (not current or not equipped):
            return
        self.visible[body] = current.copy()
        change = {
            key: current.get(key)
            for key in (*AMMO.values(), "reloading")
            if key in current or key in previous
        }
        yield {"time_ms": t, "body": body, **change}

    def observe(self, t, actor, field, value, component, state):
        if not timestamp(value):
            value = None
        if field == "NewCurrentEquippable" and component == "InventoryComponent":
            self.held[actor] = value
            yield from self.update(t, actor, value, equipped=True)
        elif field == "Owner":
            previous = self.owners.get(actor)
            self.owners[actor] = value
            if previous and self.held.get(previous) == actor and previous != value:
                yield from self.update(t, previous, actor)
            if value and self.held.get(value) == actor:
                yield from self.update(t, value, actor)
        else:
            if field == "AuthResourceAmount" and component in AMMO:
                self.amounts[actor][AMMO[component]] = value
            elif field == "CurrentState" and component == "EquippableStateMachine":
                state = state if value else None
                if state not in RELOADS and "reloading" not in self.amounts[actor]:
                    return
                self.amounts[actor]["reloading"] = state in RELOADS if state else None
            else:
                return
            body = self.owners.get(actor)
            if body and self.held.get(body) == actor:
                yield from self.update(t, body, actor)

    def direct(self, registry, t, actor, field, value, component):
        if field not in FIELDS:
            return
        name, owner = registry.get(component, (None, None))
        if field != "Owner" and owner != actor:
            return
        state = registry.get(value, (None,))[0] if field == "CurrentState" else None
        yield from self.observe(t, actor, field, value, name, state)


def firearm_states(path):
    guns = Firearms()
    with path.open(encoding="utf-8") as file:
        for line in file:
            row = json.loads(line)
            field = row.get("field_name")
            if field in FIELDS:
                value = row.get("value") if row.get("status") == "decoded" else None
                yield from guns.observe(
                    row["time_ms"],
                    row["actor_net_guid"],
                    field,
                    value,
                    row.get("component_path"),
                    row.get("state_path"),
                )
