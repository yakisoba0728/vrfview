"""Synthetic main-stream observations. No private replay material is needed."""

import gzip
import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import patch

from fixtures import ExportCase
from test_review import BUILD, scene
from vrfview_bridge import pack
from vrfview_bridge.cli import write_bundle
from vrfview_bridge.review import FAMILIES, Projection, attach_review
from vrfview_bridge.review_adapter import alarms, last_seen_rows, projectiles
from vrfview_bridge.review_receipts import MAX_PIECE, MAX_ROWS, MAX_SAMPLES, sources
from vrfview_bridge.review_spatial import forecasts, runs
from vrfview_bridge.source import ExportError


def sample(row, t, velocity=1):
    return {
        "actor": 30,
        "opening": 5,
        "channel": 30,
        "row": row,
        "t": t,
        "packet": row,
        "at": [row, 1, -0.0],
        "velocity": [velocity, 0, 0],
    }


def reports():
    alarm = {"t": 125, "packet": 3, "row": 5, "body": 10, "player": 2}
    snapshot = dict(alarm, at=[1, 0, 0], facing=[0, -1, 0], facingRow=6)
    path = [[0, [1, 2, 3], [4, 5, 6]], [0.00001, [2, 3, 4], [3, 2, 1]]]
    plan = {"t": 200, "packet": 7, "row": 7, "actor": 30, "channel": 30, "opening": 5, "path": path}
    return {
        "combat_evidence": {
            "refused": 0,
            "unmatched": 0,
            "receipts": [
                alarm,
                dict(
                    alarm,
                    row=6,
                    body=12,
                    player=4,
                    targets=[{"body": 10, "player": 2, "at": [0, 0, -0.0]}, {"body": 98, "at": [1, 2, 3]}],
                ),
            ],
        },
        "last_seen": {"refused": 0, "unmatched": 0, "receipts": [snapshot], "mainOnly": True, "build": BUILD},
        "projectile_contacts": {
            "refused": 0,
            "unmatched": 0,
            "rejected": 0,
            "receipts": [plan, dict(plan, row=8)],
            "motion": [
                sample(10, 205),
                sample(11, 220, 0),
                sample(12, 230),
                {"row": 13, "actor": 30, "boundary": True},
                sample(14, 241),
                sample(15, 241),
                sample(16, 400),
            ],
        },
    }


def project(data):
    bundle, core = scene()
    before = deepcopy(bundle)
    attach_review(bundle, core, data)
    for key in ("players", "rounds", "events", "states"):
        if bundle[key] != before[key]:
            raise AssertionError("optional evidence mutated the core")
    return bundle


class SpatialTests(unittest.TestCase):
    def test_shared_viewer_fixture_matches_published_spatial_records(self):
        fixture = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "bridge-spatial.json"
        self.assertEqual(json.loads(fixture.read_text(encoding="utf-8")), project(reports())["review"])

    def test_clocks_positions_replacements_and_distinct_observations(self):
        source = reports()
        before = deepcopy(source)
        bundle = project(source)
        self.assertEqual(source, before)
        self.assertEqual(len(set(FAMILIES)), 20)
        review, prov = bundle["review"], bundle["provenance"]
        self.assertEqual(
            review["deathSpots"],
            [
                {"t": 125, "caller": 1},
                {"t": 125, "caller": 2, "targets": [{"at": [0, 0, -0.0], "p": 1}, {"at": [1, 2, 3]}]},
            ],
        )
        self.assertEqual(prov["layers"]["deathSpots"], "partial")
        self.assertEqual(prov["counts"]["spottedTargets"], 2)
        self.assertEqual(review["lastSeen"], [{"t": 125, "p": 1, "at": [1, 0, 0], "yaw": 270}])
        self.assertEqual(prov["counts"]["forecastPoints"], 4)
        self.assertEqual(
            review["forecasts"],
            [
                {
                    "object": 1,
                    "t": 200,
                    "path": [
                        {"elapsedSeconds": 0, "at": [1, 2, 3]},
                        {"elapsedSeconds": 0.00001, "at": [2, 3, 4]},
                    ],
                }
            ]
            * 2,
        )
        measured = review["projectileRuns"]
        self.assertEqual([r["t"] for r in measured], [205, 230, 241, 241, 400])
        self.assertEqual(measured[0]["samples"], [[205, 10, 1, -0.0], [220, 11, 1, -0.0]])
        self.assertEqual(len({r["object"] for r in measured} | {1}), 6)
        for private in ("velocity", "row", "actor", "packet", "player", "body", "opening", "channel"):
            self.assertNotIn('"' + private + '"', json.dumps(review))

    def test_invalid_family_is_atomic_and_does_not_shift_the_other_three(self):
        for family, name, change in (
            ("deathSpots", "combat_evidence", {"targets": []}),
            ("deathSpots", "combat_evidence", {"targets": [{"body": 12, "at": [1, 2, 3]}] * 2}),
            ("deathSpots", "combat_evidence", {"targets": [{"body": 12, "at": [1, 2, 3]}] * 6}),
            ("deathSpots", "combat_evidence", {"targets": [{"body": 12, "at": [1, True, 3]}]}),
            ("lastSeen", "last_seen", {"facingRow": 7}),
            ("lastSeen", "last_seen", {"facing": [1, 0, 0.01]}),
            ("lastSeen", "last_seen", {"facing": [0, 0, 0]}),
            ("lastSeen", "last_seen", {"at": [1, float("nan"), 2]}),
            ("forecasts", "projectile_contacts", {"path": []}),
            ("forecasts", "projectile_contacts", {"path": [[1, [0] * 3, [0] * 3]]}),
            ("forecasts", "projectile_contacts", {"path": [[0, [0] * 3, [0] * 3]] * 2}),
            ("forecasts", "projectile_contacts", {"path": [[0, [0] * 3, [0, 1, float("inf")]]]}),
            ("forecasts", "projectile_contacts", {"path": [[0, [0] * 3, [0] * 3]] * (MAX_PIECE + 1)}),
            ("projectileRuns", "projectile_contacts", {"at": ["private-canary", 0, 0]}),
            ("projectileRuns", "projectile_contacts", {"velocity": [True, 0, 0]}),
            ("projectileRuns", "projectile_contacts", {"row": 1}),
        ):
            with self.subTest(family=family):
                data = reports()
                data[name]["motion" if family == "projectileRuns" else "receipts"][-1].update(change)
                doc = project(data)
                self.assertEqual(set(doc["review"]), {"revision", *FAMILIES[-4:]} - {family})
                self.assertEqual(doc["provenance"]["layers"][family], "partial")
                self.assertEqual(doc["provenance"]["counts"][family], 0)
                self.assertNotIn("private-canary", json.dumps(doc))

    def test_empty_unavailable_and_failed_are_distinct(self):
        bundle = project({})
        self.assertNotIn("review", bundle)
        for family in FAMILIES[-4:]:
            self.assertEqual(bundle["provenance"]["layers"][family], "unavailable")
        data = reports()
        for report in data.values():
            report["receipts"] = []
        data["projectile_contacts"].update(motion=[], rejected=1)
        data["last_seen"]["mainOnly"] = False
        bundle = project(data)
        for family in ("deathSpots", "forecasts"):
            self.assertEqual(bundle["review"][family], [])
            self.assertEqual(bundle["provenance"]["layers"][family], "empty")
        self.assertNotIn("lastSeen", bundle["review"])
        self.assertEqual(bundle["review"]["projectileRuns"], [])
        for family in ("projectileRuns", "lastSeen"):
            self.assertEqual(bundle["provenance"]["layers"][family], "partial")

    def test_shared_limits_include_nested_points_and_refund_bad_families(self):
        self.assertEqual((MAX_ROWS, MAX_SAMPLES, MAX_PIECE), (65536, 262144, 8192))
        for remaining, spatial in ((5, 6), (6, 3)):
            c = Projection(*scene(), reports())
            c.remaining, c.spatial = remaining, spatial
            c.apply("forecasts", forecasts)
            self.assertNotIn("forecasts", c.review)
            self.assertEqual((c.remaining, c.spatial), (remaining, spatial))
            c.apply("projectileRuns", runs)
            self.assertEqual("projectileRuns" in c.review, spatial == 6)
        c = Projection(*scene(), reports())
        c.remaining, c.spatial = 6, 4
        c.apply("forecasts", forecasts)
        self.assertEqual((c.remaining, c.spatial), (0, 0))
        self.assertEqual(len(c.review["forecasts"]), 2)

    def test_run_piece_maximum_gap_and_first_sample(self):
        c = Projection(*scene(), reports())
        c.rounds[-1]["end"] = MAX_PIECE + 2
        motion = c.reports["projectile_contacts"]["motion"] = [sample(i, i) for i in range(1, MAX_PIECE + 1)]
        self.assertEqual(len(runs(c)[0]["samples"]), MAX_PIECE)
        motion.append(sample(MAX_PIECE + 1, MAX_PIECE + 1))
        c.apply("projectileRuns", runs)
        self.assertNotIn("projectileRuns", c.review)
        self.assertEqual(c.spatial, MAX_SAMPLES)

    def test_typed_projection_isolates_bad_numbers_and_splits_at_replacements(self):
        life = Obj(actor=30, opening=5, channel=30, includes=lambda at: True)

        def point(i):
            return Obj(row=i, time_ms=100 + i, packet_id=i, channel=30, actor=30)

        plan = Obj(at=point(4), children="verified", points=[[0, [1, 2, 3], [0, 0, 0]]])
        motions = [Obj(at=point(i), location=[0, 0, i], velocity=[1, 0, 0]) for i in (3, 5, 7)]
        history = Obj(
            projectiles=[life], paths=[plan], movement=motions, stops=[Obj(at=point(6))], refused=[]
        )
        module = Obj(build=lambda root, with_placements: history)
        with patch.dict(sys.modules, projectile_contacts=module):
            with patch.object(plan, "points", [[0, [float("nan")] * 3, [0] * 3]]):
                result = project({"projectile_contacts": projectiles(None)})
                self.assertNotIn("forecasts", result["review"])
                self.assertEqual([r["t"] for r in result["review"]["projectileRuns"]], [103, 105, 107])
            with patch.object(motions[0], "velocity", [1, 0, float("inf")]):
                result = project({"projectile_contacts": projectiles(None)})
                self.assertNotIn("projectileRuns", result["review"])
                self.assertEqual(result["review"]["forecasts"][0]["t"], 104)

    def test_reserved_snapshot_needs_adjacent_declared_main_fields(self):
        a = Obj(actor=10, component=None, channel=2, time_ms=125, packet_id=3, row=5)
        b = Obj(**{**vars(a), "row": 6})
        location = Obj(source="fields", at=a, role="location", declared=True, value=[1, 2, 3])
        facing = Obj(source="fields", at=b, role="facing", declared=True, value=[1, 0, 0])
        entry = Obj(location=location, facing=facing, pawn=10, player=2)
        history = Obj(build=BUILD, with_checkpoints=False, snapshots=[entry], refused=[])
        with patch.dict(sys.modules, last_seen=Obj(build=lambda root, with_checkpoints: history)):
            data = project({"last_seen": last_seen_rows(None)})
            self.assertEqual(data["review"]["lastSeen"][0]["yaw"], 0)
            for obj, key, value in (
                (b, "packet_id", 4),
                (b, "row", 7),
                (facing, "declared", False),
                (location, "source", "checkpoint_fields"),
                (history, "with_checkpoints", True),
            ):
                with patch.object(obj, key, value), self.assertRaises(ValueError):
                    last_seen_rows(None)

    def test_ledger_adapter_uses_the_same_main_export_and_restores_the_api(self):
        ledger = Obj(_read_events=lambda root, identity, counts: (root, identity, counts))

        def build(root, *, with_effects):
            self.assertFalse(with_effects)
            self.assertEqual(ledger._events([], 2, 3), (root, 2, 3))
            return Obj(confirmed_alarms=tuple, sightings=(), counts={})

        with patch.dict(sys.modules, combat_evidence=Obj(ledger=ledger, build=build)):
            self.assertEqual(alarms("export")["receipts"], [])
            self.assertFalse(hasattr(ledger, "_events"))

    def test_alarm_requires_the_reciprocal_earlier_packet(self):
        body = Obj(pawn=10, player=2, state_row=1, spawn_row=2)
        alarm = Obj(
            caller_body=body, caller=10, first_row=4, last_row=5, time_ms=100, packet_id=2, sightings=None
        )
        death = Obj(pawn=10, victim=2, time_ms=100, packet_id=3, hit_row=6)
        history = Obj(confirmed_alarms=lambda: [(death, alarm)], sightings=[alarm], counts={})
        with patch.dict(sys.modules, combat_evidence=Obj(build=lambda root, with_effects: history)):
            self.assertEqual(len(alarms(None)["receipts"]), 1)
            for key, value in (
                ("time_ms", 101),
                ("packet_id", 2),
                ("pawn", 12),
                ("victim", 4),
                ("hit_row", 5),
            ):
                with patch.object(death, key, value), self.assertRaises(ValueError):
                    alarms(None)


class SpatialExportTests(ExportCase):
    def test_deterministic_serialization_and_strict_review_privacy(self):
        with self.assertRaises(ExportError):
            pack(self.root, tools=self.folder, review=True, redact=False)
        bundle = project(reports())
        plain = self.folder / "test.json"
        compressed = self.folder / "test.json.gz"
        write_bundle(bundle, plain)
        write_bundle(bundle, compressed)
        first = compressed.read_bytes()
        self.assertEqual(gzip.decompress(first), plain.read_bytes())
        self.assertEqual(json.loads(plain.read_bytes()), bundle)
        write_bundle(project(reports()), compressed)
        self.assertEqual(first, compressed.read_bytes())

    def test_source_cache_rechecks_digest_and_new_imports(self):
        script = self.folder / "last_seen.py"
        script.write_text("import observation")
        cache = {}
        first = sources(script, cache)
        helper = self.folder / "observation.py"
        helper.write_text("value = 1")
        second = sources(script, cache)
        self.assertNotEqual(first, second)
        helper.write_text("value = 2")
        self.assertNotEqual(second, sources(script, cache))

    def test_typed_api_is_opt_in_and_an_invalid_source_is_partial(self):
        (self.root / "checkpoint_fields.parquet").write_bytes(b"private-canary")
        script = self.folder / "last_seen.py"
        script.write_text("""from pathlib import Path
from types import SimpleNamespace
def build(root, *, with_checkpoints):
    assert not with_checkpoints and not list(root.glob("checkpoint*"))
    assert (root / "fields.parquet").is_file()
    Path(__file__).with_suffix('.ran').touch()
    return SimpleNamespace(build='++Ares-Core+release-13.11', with_checkpoints=with_checkpoints,
                           snapshots=[], refused=[])
""")
        pack(self.root, tools=self.folder)
        self.assertFalse(script.with_suffix(".ran").exists())
        data = pack(self.root, tools=self.folder, review=True)
        self.assertEqual(data["review"]["lastSeen"], [])
        script.write_text("raise ValueError('private-canary')")
        data = pack(self.root, tools=self.folder, review=True)
        self.assertEqual(data["provenance"]["layers"]["lastSeen"], "partial")
        self.assertNotIn("private-canary", json.dumps(data))
