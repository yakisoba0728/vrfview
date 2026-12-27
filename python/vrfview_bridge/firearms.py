"""Magazine, reserve and reload observations from the validated firing history."""

from __future__ import annotations

import json
from collections import defaultdict

from .source import timestamp

AMMO = {"MagazineAmmo": "magazineAmmo", "ReserveAmmo": "reserveAmmo"}
RELOADS = {"ReloadState", "ReloadStateEmpty"}


def firearm_states(path):
    held, owners, visible = {}, {}, {}
    amounts = defaultdict(dict)

    def update(t, body, gun, equipped=False):
        connected = gun and held.get(body) == gun and owners.get(gun) == body
        current = amounts.get(gun, {}) if connected else {}
        previous = visible.get(body, {})
        if not body or current == previous and (not current or not equipped):
            return
        visible[body] = current.copy()
        # A replacement of the same weapon model can have different balances.
        change = {
            key: current.get(key)
            for key in (*AMMO.values(), "reloading")
            if key in current or key in previous
        }
        yield {"time_ms": t, "body": body, **change}

    with path.open(encoding="utf-8") as file:
        for line in file:
            row = json.loads(line)
            field = row.get("field_name")
            if field not in ("NewCurrentEquippable", "Owner", "AuthResourceAmount", "CurrentState"):
                continue
            t, actor = row["time_ms"], row["actor_net_guid"]
            value = row.get("value") if row.get("status") == "decoded" else None
            if not timestamp(value):
                value = None
            component = row.get("component_path")
            if field == "NewCurrentEquippable" and component == "InventoryComponent":
                held[actor] = value
                yield from update(t, actor, value, equipped=True)
            elif field == "Owner":
                previous = owners.get(actor)
                owners[actor] = value
                if previous and held.get(previous) == actor and previous != value:
                    yield from update(t, previous, actor)
                if value and held.get(value) == actor:
                    yield from update(t, value, actor)
            else:
                if field == "AuthResourceAmount" and component in AMMO:
                    amounts[actor][AMMO[component]] = value
                elif field == "CurrentState" and component == "EquippableStateMachine":
                    state = row.get("state_path") if value else None
                    if state not in RELOADS and "reloading" not in amounts[actor]:
                        continue
                    amounts[actor]["reloading"] = state in RELOADS if state else None
                else:
                    continue
                body = owners.get(actor)
                if body and held.get(body) == actor:
                    yield from update(t, body, actor)
