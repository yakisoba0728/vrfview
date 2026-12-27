import sys
import unittest
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vrfview_bridge.actors import Actors
from vrfview_bridge.observations import FieldOrder, event_groups
from vrfview_bridge.spike import SpikeLog


def carrier(start, end, owner, pawn, kind):
    return {
        "from_ms": start,
        "to_ms": end,
        "owner_net_guid": owner,
        "carrier_pawn_guid": pawn,
        "holder_kind": kind,
    }


class SpikeTests(unittest.TestCase):
    def setUp(self):
        classes = {
            4: "/Game/Bomb/BombEquippable_C",
            5: "/Game/Bomb/TimedBomb_C",
            6: "/Game/Items/EquippableGroundPickup_C",
            7: "/Game/Characters/AggroBot/Pawn_Aggrobot_SeekerNade_C",
            8: "/Game/Characters/AggroBot/Pawn_Aggrobot_SeekerNade_Preview_C",
        }
        opened = [
            {
                "time_ms": 100,
                "actor_net_guid": g,
                "class_path": path,
                "event": "open",
                "spawn_x": 1,
                "spawn_y": 2,
                "spawn_z": 3,
            }
            for g, path in classes.items()
        ]
        self.source = SimpleNamespace(actors=opened, classes=classes, diag=Counter())
        self.actors = Actors(
            self.source,
            [{"actor_net_guid": 7, "source": "ReplicatedMovement", "time_ms": 175, "x": 3, "y": 4, "z": 5}],
        )
        self.players = [{"agent": "AggroBot"}, {"agent": "Clay"}]
        self.views = {}
        self.spike = SpikeLog(self.actors, self.views, self.players, {11: 1, 12: 2})
        self.events = []

    def test_owner_transitions_and_component_scoped_plant_cancel(self):
        for t, owner in [(100, 11), (200, 0), (300, 6), (400, 12)]:
            self.spike.observe(t, 4, None, "Owner", {"": owner}, self.events)
        for t, comp, name in [(410, 91, "Start"), (420, 92, "Cancel"), (430, 91, "Cancel")]:
            self.spike.observe(t, 40, comp, "BombPlant" + name + "RPC", {"Planter": 12}, self.events)
        self.spike.enrich(self.events)
        attempt, first, loose, last = self.events
        self.assertEqual(attempt, {"t": 410, "end": 430, "kind": "planting", "p": 2, "outcome": "cancelled"})
        self.assertEqual(first["end"], 200)
        self.assertEqual(loose["at"], [1, 2, 3])
        self.assertEqual(last["p"], 2)

    def test_proxy_motion_comes_from_the_actor_and_credit_requires_a_live_instigator(self):
        self.actors.observe(7, 130, "Instigator", 11)
        self.views["spike_carrier"] = [carrier(150, 400, 7, 11, "proxy")]
        self.spike.enrich(self.events)
        self.assertEqual(
            self.events,
            [
                {
                    "t": 150,
                    "end": 400,
                    "kind": "carry",
                    "viaProxy": "Wingman",
                    "p": 1,
                    "at": [1, 2, 3],
                    "motion": [175, 3, 4, 5],
                }
            ],
        )
        for t, guid, expected in [
            (90, 7, {}),
            (115, 7, {"viaProxy": "Wingman"}),
            (270, 8, {}),
            (410, 7, {"viaProxy": "Wingman", "p": 1}),
        ]:
            self.spike.observe(t, 4, 90, "BombDefusedRPC", {"DefusingCharacter": guid}, self.events)
            result = {"kind": "defuse", "t": t}
            self.spike.annotate(result, {"start": t, "end": t + 1}, None)
            self.assertEqual(result, {"kind": "defuse", "t": t, **expected})
        self.actors.observe(7, 430, "Instigator", 12)
        self.assertNotIn("p", self.spike._operator(7, 440))
        self.actors.observe(7, 450, "Instigator", 11)
        self.actors.observe(7, 460, "Instigator", 0)
        self.assertEqual(self.spike._operator(7, 465), {"viaProxy": "Wingman"})
        self.assertEqual(self.spike._operator(7, 455), {"viaProxy": "Wingman", "p": 1})

    def test_proxy_close_caps_custody_and_conflicting_credit_preserves_the_proxy(self):
        original = next(row for row in self.source.actors if row["actor_net_guid"] == 7)
        self.source.actors.extend(
            [
                {"actor_net_guid": 7, "event": "close", "time_ms": 200},
                {**original, "time_ms": 300, "spawn_x": 99},
            ]
        )
        actors = Actors(self.source, [])
        actors.observe(7, 130, "Instigator", 11)
        self.views["spike_carrier"] = [
            carrier(150, None, 7, 12, "proxy"),
            carrier(250, 290, 7, 11, "proxy"),
            carrier(300, 390, 7, 11, "proxy"),
        ]
        spike = SpikeLog(actors, self.views, self.players, {11: 1, 12: 2})
        spike.enrich(self.events)
        self.assertEqual(self.source.diag["unresolvedCarrier"], 1)
        self.assertEqual(
            self.events,
            [
                {"t": 150, "end": 200, "kind": "carry", "viaProxy": "Wingman", "at": [1, 2, 3]},
                {"t": 300, "end": 390, "kind": "carry", "viaProxy": "Wingman", "at": [99, 2, 3]},
            ],
        )

    def test_same_tick_pickup_can_open_after_handoff_only_for_an_unambiguous_new_actor(self):
        for name in ("EquippableGroundPickup", "EquippablePickupProjectile"):
            for reuse, delay, accepted in [(False, 0, True), (True, 0, False), (False, 1, False)]:
                source = [row for row in self.source.actors if row["actor_net_guid"] != 6]
                pickup = next(row for row in self.source.actors if row["actor_net_guid"] == 6)
                if reuse:
                    source.extend([pickup, dict(pickup, event="close", time_ms=180)])
                source.append(dict(pickup, class_path="/" + name, time_ms=200 + delay, packet_id=31))
                actors = Actors(SimpleNamespace(actors=source, classes={}, diag=Counter()), [])
                spike = SpikeLog(actors, {}, self.players, {11: 1, 12: 2})
                events = []
                spike.observe(200, 4, None, "Owner", {"": 6}, events, FieldOrder(1, 30))
                spike.enrich(events)
                self.assertEqual(events, [{"kind": "drop", "t": 200, "at": [1, 2, 3]}] if accepted else [])

    def test_instigator_at_handoff_in_direct_and_reported_custody(self):
        rows = [
            (200, 30, 4, 7),
            (200, 31, 7, 11),
            (250, 40, 4, 7),
            (250, 41, 7, 0),
            (300, 50, 4, 7),
            (300, 50, 7, 11),
            (350, 60, 4, 7),
            (350, 60, 7, 12),
            (400, 69, 7, 11),
            (400, 70, 4, 7),
            (450, 80, 7, 0),
            (450, 80, 4, 7),
        ]
        for reported in (True, False):
            actors, views, events = Actors(self.source, []), {}, []
            if reported:
                views["spike_carrier"] = [
                    dict(carrier(t, t + 50, 7, 11, "proxy"), bomb_net_guid=4) for t in range(200, 451, 50)
                ]
            spike = SpikeLog(actors, views, self.players, {11: 1, 12: 2})
            for i, (t, packet, actor, value) in enumerate(rows):
                order = FieldOrder(i, packet)
                if actor == 4:
                    spike.observe(t, actor, None, "Owner", {"": value}, events, order)
                else:
                    actors.observe(actor, t, "Instigator", value, order)
            spike.enrich(events)
            self.assertEqual([e.get("p") for e in events], [None, 1, None, 1, 1, None])
            self.assertTrue(all(e["viaProxy"] == "Wingman" for e in events))

    def test_proxy_defuser_is_resolved_at_the_observation_even_after_start(self):
        for reported in (True, False):
            actors, views, events = Actors(self.source, []), {}, []
            if reported:
                views["spike_interactions"] = [
                    {
                        "start_time_ms": 200,
                        "start_packet_id": 30,
                        "end_time_ms": 230,
                        "kind": "defuse",
                        "outcome": "cancelled",
                        "bomb_net_guid": 5,
                        "defuser_net_guid": 7,
                    }
                ]
            spike = SpikeLog(actors, views, self.players, {11: 1, 12: 2})
            spike.observe(200, 5, None, "CurrentDefuser", {"": 99}, events, FieldOrder(1, 30))
            spike.observe(200, 5, None, "BombDefuseState", {"": 1}, events, FieldOrder(2, 30))
            actors.observe(7, 220, "Instigator", 11, FieldOrder(3, 31))
            spike.observe(220, 5, None, "CurrentDefuser", {"": 7}, events, FieldOrder(4, 31))
            actors.observe(7, 220, "Instigator", 0, FieldOrder(5, 31))
            spike.observe(230, 5, None, "BombDefuseState", {"": 0}, events, FieldOrder(6, 32))
            spike.enrich(events)
            self.assertEqual(
                [(e["t"], e["end"], e["viaProxy"], e["p"]) for e in events], [(200, 230, "Wingman", 1)]
            )

    def test_handoffs_bound_motion_before_resolving_the_next_carrier(self):
        self.actors.observe(7, 130, "Instigator", 11)
        for t, owner in [(150, 7), (170, 8), (170, 12), (500, 8)]:
            self.spike.observe(t, 4, None, "Owner", {"": owner}, self.events)
        self.spike.enrich(self.events)
        self.assertEqual(self.source.diag["unresolvedCarrier"], 1)
        self.assertEqual(
            self.events,
            [
                {"t": 150, "end": 170, "kind": "carry", "viaProxy": "Wingman", "p": 1, "at": [1, 2, 3]},
                {"t": 170, "end": 500, "kind": "carry", "p": 2},
            ],
        )

    def test_zero_duration_extractor_entry_still_ends_the_previous_interval(self):
        self.views["spike_carrier"] = [
            carrier(120, None, 11, 11, "player"),
            carrier(180, 180, 7, None, "unknown"),
        ]
        self.spike.enrich(self.events)
        self.assertEqual(self.events, [{"t": 120, "end": 180, "p": 1, "kind": "carry"}])
        self.assertEqual(self.source.diag["unresolvedCarrier"], 0)

    def test_typed_bomb_progress_and_restart(self):
        for name, value in [
            ("CurrentDefuseSection", True),
            ("CurrentDefuseSection", 1),
            ("DefuseProgress", 3.5),
            ("TimeRemainingToExplode", -1),
        ]:
            self.spike.observe(500, 5, None, name, {"": value}, self.events)
        self.views["spike_interactions"] = [
            {
                "start_time_ms": 620,
                "end_time_ms": 1100,
                "defuser_net_guid": 12,
                "kind": "defuse",
                "outcome": "cancelled",
                "section_at_start": 1,
            }
        ]
        self.spike.enrich(self.events)
        self.assertEqual(
            self.events,
            [
                {"t": 500, "kind": "progress", "section": None},
                {"t": 500, "kind": "progress", "section": 1},
                {"t": 500, "kind": "progress", "seconds": 3.5},
                {"t": 500, "kind": "fuse", "seconds": None},
                {"t": 620, "end": 1100, "p": 2, "kind": "defusing", "section": 1, "outcome": "cancelled"},
            ],
        )

    def test_foreign_field_layouts_are_not_credit_or_progress(self):
        def fields(_views):
            for name, checksum, component in [
                ("Money", 1, 99),
                ("Money", 2437143533, 99),
                ("CurrentDefuseSection", 899085191, 35),
                ("CurrentDefuseSection", 899085191, None),
            ]:
                yield (
                    {
                        "time_ms": 200,
                        "actor_net_guid": 4,
                        "object_net_guid": component,
                        "field_name": name,
                        "compatible_checksum": checksum,
                    },
                    1,
                )

        self.source.fields = fields
        self.assertEqual(
            [event[3] for event in event_groups(self.source, None)], ["Money", "CurrentDefuseSection"]
        )
        self.assertEqual(self.source.diag["unverifiedFieldLayout"], 1)
