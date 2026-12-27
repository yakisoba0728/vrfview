from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass


@dataclass
class Lifetime:
    start: int
    row: dict
    opening: int
    end: int | None = None
    close_packet: int | None = None

    def opened(self, t, packet=None):
        opened = self.row.get("packet_id")
        return self.start < t or (self.start == t and (packet is None or opened is None or opened <= packet))

    def contains(self, t, packet=None):
        return self.opened(t, packet) and (
            self.end is None
            or t < self.end
            or (
                t == self.end
                and packet is not None
                and self.close_packet is not None
                and packet < self.close_packet
            )
        )


class ActorClasses(dict):
    """Only expose unambiguous classes to lookups without a clock."""

    def __init__(self, rows):
        super().__init__()
        self.lives = defaultdict(list)
        for opening_index, row in enumerate(rows):
            actor, t = row["actor_net_guid"], row["time_ms"]
            lives = self.lives[actor]
            opening = row["event"] == "open"
            if not opening and row["event"] != "close":
                continue
            if lives and lives[-1].end is None:
                if opening and lives[-1].row.get("class_path") == row.get("class_path"):
                    continue
                lives[-1].end = t
                lives[-1].close_packet = row.get("packet_id")
            if opening:
                lives.append(Lifetime(t, row, opening_index))
        for actor, lives in self.lives.items():
            paths = {life.row.get("class_path") for life in lives}
            if len(paths) == 1 and (name := paths.pop()):
                self[actor] = name

    def current(self, actor, t, packet=None):
        return next((life for life in reversed(self.lives.get(actor, ())) if life.contains(t, packet)), None)


def path_at(classes, actor, t, *, item=False, packet=None):
    if not isinstance(classes, ActorClasses) or actor not in classes.lives:
        return classes.get(actor)
    lives = classes.lives.get(actor, ())
    if item and len(lives) == 1 and t < lives[0].start:
        return lives[0].row.get("class_path")
    life = classes.current(actor, t, packet)
    return life.row.get("class_path") if life else None
