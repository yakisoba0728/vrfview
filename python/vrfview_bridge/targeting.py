from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict

from .observations import agent, class_name, item, xyz

ABILITIES = {
    "Ability_Smonk_E_MapTargetSmokeV2": ("Smonk", 5),
    "Ability_Smonk_E_PostDeath": ("Smonk", 5),
    "Ability_Iris_E_MT_Smoke_Production": ("Iris", 5),
    "Ability_Sarge_4_MapTargetSmoke_Production": ("Sarge", 5),
    "Ability_Sarge_X_OrbitalStrike": ("Sarge", 9),
    "Ability_Wraith_X_GlobalTeleport": ("Wraith", 9),
}
LOCATION_SOURCES = {
    "typed row",
    "raw bits",
    "child rows and window agree",
    "child rows only",
    "window only",
    "recovered ClassNetCache",
}


def readings(report):
    """Drop the recovered windows and retain only coordinates and local lookup keys."""
    for key in ("clicks", "cursor_samples"):
        for row in report[key]:
            cursor = key == "cursor_samples"
            yield {
                "time_ms": row["time_ms"],
                "ability": row["actor_net_guid"],
                "owner": row.get("owner_net_guid"),
                "subject": row.get("subject"),
                "path": row.get("actor_class_path"),
                "round": row.get("round_number"),
                "mode": "cursor" if cursor else row["kind"],
                "points": [[row.get(k) for k in "xyz"]] if cursor else row["locations"],
                "source": row.get("locations_source"),
            }


def _caster(row, actors, players, pawns, subjects):
    owner = row["owner"]
    path = row["path"]
    ability = ABILITIES.get(class_name(path))
    if not ability or agent(path) != ability[0]:
        return
    player = pawns.get(owner)
    t = row["time_ms"]
    life = actors.current(row["ability"], t)
    if row["ability"] in actors.lives and (
        not life or class_name(life.row.get("class_path")) != class_name(path)
    ):
        return
    if owner in actors.lives and not actors.current(owner, t):
        return
    if class_name(path) == "Ability_Smonk_E_PostDeath":
        form = actors.current(owner, t)
        if not form or class_name(form.row.get("class_path")) != "Smonk_PostDeath_PC":
            return
        player = actors.caster(owner, t, pawns)
    elif not player or subjects.get(row["subject"]) != player:
        return
    if player and players[player - 1]["agent"] == ability[0]:
        return player, ability[1]


def _cursor_runs(samples):
    run = previous = None
    for t, (link, point) in sorted(samples.items()):
        if run and (link != previous or not point or t - run["end"] >= 350):
            yield run
            run = None
        if not point:
            continue
        previous = link
        if run:
            run.setdefault("motion", []).extend((t, *point))
            run["end"] = t + 1
        else:
            run = {
                "t": t,
                "p": link[0],
                "slot": link[1],
                "kind": "ability",
                "targeting": "cursor",
                "at": point,
                "end": t + 1,
            }
    if run:
        yield run


def map_targets(rows, actors, players, pawns, subjects, tracks, rounds=()):
    if not rows:
        return
    # Invalid cursor vectors can be kilometres away. Use observed play bounds with a 40 m margin.
    limits = [
        (
            min(min(tr["samples"][i::6]) for tr in tracks) - 4000,
            max(max(tr["samples"][i::6]) for tr in tracks) + 4000,
        )
        for i in (1, 2)
    ]
    cursors = defaultdict(dict)
    starts = [r["start"] for r in rounds]
    for row in rows:
        mode, t = row["mode"], row["time_ms"]
        who = _caster(row, actors, players, pawns, subjects)
        if not who:
            actors.diag["unplacedTarget"] += 1
            if mode == "cursor":
                cursors[row["ability"]][t] = (None, None)
            continue
        p, slot = who
        points = [xyz(point, actors.diag) for point in row["points"]]
        if mode == "cursor":
            at = points[0] if len(points) == 1 else None
            if not at or any(not lo <= v <= hi for v, (lo, hi) in zip(at[:2], limits, strict=True)):
                actors.diag["offMapCursor"] += 1
                at = None
            owner, ability = row["owner"], row["ability"]
            link = (
                p,
                slot,
                owner,
                row["round"],
                bisect_right(starts, t),
                actors.current(ability, t),
                actors.current(owner, t),
            )
            cursors[ability][t] = (link, at)
            continue
        if (
            mode not in ("single", "multi")
            or not points
            or (mode == "single" and len(points) != 1)
            or not all(points)
            or row["source"] not in LOCATION_SOURCES
        ):
            actors.diag["unplacedTarget"] += 1
            continue
        yield item(
            t=t,
            p=p,
            kind="ability",
            slot=slot,
            targeting=mode,
            at=points[0],
            points=[v[:2] for v in points] if len(points) > 1 else None,
        )
    for samples in cursors.values():
        yield from _cursor_runs(samples)
