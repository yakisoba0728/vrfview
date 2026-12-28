"""Synthetic receiver histories for optional, independently checked effect signals."""

import json
import sys
import unittest
from copy import deepcopy
from types import SimpleNamespace as Obj
from unittest.mock import patch

from test_review import BUILD, WALL, opening, scene, wall_report
from vrfview_bridge.lifetimes import ActorClasses
from vrfview_bridge.review import attach_review
from vrfview_bridge.review_adapter import phases
from vrfview_bridge.review_phases import KINDS


def point(actor, row, t, packet, component=None):
    return Obj(
        actor=actor,
        row=row,
        time_ms=t,
        packet_id=packet,
        channel=actor,
        component=component,
        clock=lambda: (t, packet),
    )


def signals():
    def span(role, actor, opening, start, end):
        life = Obj(actor=actor, opening=opening, channel=actor, includes=lambda p: 0 <= p.time_ms <= 1000)
        return Obj(lifetime=life, role=role, first=start, end=end, censored=None if end else "closed")

    first = Obj(role="screen", on=True, at=point(30, 8, 110, 1), component=point(30, 9, 110, 1, 15))
    last = Obj(role="screen", on=False, at=point(30, 19, 250, 5), component=point(30, 20, 250, 5, 15))
    loop = Obj(anchor=point(60, 10, 150, 2), stop=point(60, 25, 330, 6), duration_setting=1.5)
    start = Obj(role="cloud", on=True, at=loop.anchor, loop=loop)
    end = Obj(role="cloud", on=False, at=point(60, 24, 330, 6), loop=loop)
    burrow = Obj(role="burrowed", on=True, at=point(62, 12, 175, 3))
    return Obj(
        spans=[
            span("screen", 30, 5, first, last),
            span("cloud", 60, 7, start, end),
            span("burrowed", 62, 8, burrow, None),
            span("draining", 2, 0, first, last),
        ],
        blinds=None,
        effects=None,
        refused=[],
    )


def reported(history=None):
    def build(root, **options):
        assert root == "inert"
        assert options == {"with_blinds": False, "with_effects": False}
        return history or signals()

    with patch.dict(sys.modules, {"extract_effect_phases": Obj(build=build)}):
        return phases("inert")


def project(report=None, status="ok", change=None, build=BUILD):
    data, core = scene()
    data["provenance"]["build"] = build
    actors = core.source.actors
    data["provenance"]["extractors"] = {"effect_phases": {"status": status}}
    data["events"][0]["t"] = 110
    core.effects.ambiguous = set()
    for actor, role in [(60, "cloud"), (62, "burrowed")]:
        kind, path = KINDS[role]
        actors.append(opening(actor, path))
        event = {"kind": kind, "t": 130, "end": 400, "at": [0, 0, 0]}
        core.effects.placed[actor] = [(event, path)]
        data["events"].insert(1 if actor == 60 else 2, event)
    evidence = wall_report()
    if report is not None:
        evidence["effect_phases"] = report
    writes = [(110, 1, True, 8), (250, 5, False, 19)]
    if change:
        change(core, writes)
    core.source.classes = ActorClasses(actors)
    bindings = Obj(values=lambda *_: writes, lineage=lambda *_: None)
    before = deepcopy(data["events"])
    with patch("vrfview_bridge.review.collect_skills", return_value=bindings):
        attach_review(data, core, evidence)
    assert data["events"] == before
    return data


class PhaseReceiptTests(unittest.TestCase):
    def test_phase_probe_excludes_unrelated_timer_and_trap_programs_when_available(self):
        baseline = reported()
        calls = []

        def build(root, *, with_blinds=True, with_effects=True, with_programs=True):
            calls.append((root, with_blinds, with_effects, with_programs))
            history = signals()
            history.programs = object() if with_programs else None
            return history

        with patch.dict(sys.modules, {"extract_effect_phases": Obj(build=build)}):
            self.assertEqual(phases("inert"), baseline)
        self.assertEqual(calls, [("inert", False, False, False)])

    def test_unsupported_burrowed_layout_cannot_cross_regional_branches(self):
        china = BUILD.replace("13.11", "china-13.11")
        data = project(reported(), build=china)
        self.assertEqual([e["signal"] for e in data["review"]["activeEffects"]], ["screen", "cloud"])
        self.assertEqual(data["provenance"]["diagnostics"]["review_activeEffects_Unsupported"], 1)
        for build in ("13.11", BUILD.replace("13.11", "13.12"), BUILD + "-extra"):
            data = project(reported(), build=build)
            self.assertNotIn("activeEffects", data.get("review", {}))

    def test_checked_screen_component_cloud_stop_and_burrowed_start(self):
        report = reported()
        data = project(report)
        output = data["review"]
        self.assertEqual(
            output["activeEffects"],
            [
                {"t": 110, "end": 250, "event": 0, "signal": "screen"},
                {"t": 150, "end": 330, "event": 1, "signal": "cloud"},
                {"t": 175, "event": 2, "signal": "burrowed"},
            ],
        )
        self.assertEqual(output["wallPaths"][0]["active"], [{"t": 110, "end": 250}])
        self.assertEqual(data["provenance"]["layers"]["activeEffects"], "partial")
        self.assertEqual(data["provenance"]["counts"]["activeEffects"], 3)
        for private in ("channel", "actor", "packet", "duration", "component", "draining", WALL):
            self.assertNotIn(private, json.dumps(output))

    def test_optional_loop_and_lifetime_close_never_supply_an_unobserved_stop(self):
        history = signals()
        history.spans[1].end.loop = None
        data = project(reported(history))
        self.assertNotIn("end", data["review"]["activeEffects"][1])
        self.assertNotIn("end", data["review"]["activeEffects"][2])
        history = signals()
        history.spans[1].end.at.time_ms = history.spans[1].first.at.time_ms
        history.spans[1].end.loop = None
        self.assertEqual(reported(history)["unmatched"], 1)

    def test_actor_close_reuse_and_core_end_are_external_bounds(self):
        def reuse(core, _):
            row = core.source.actors[7]
            core.source.actors.extend(
                (dict(row, event="close", time_ms=240, packet_id=4), dict(row, time_ms=270, packet_id=5))
            )

        self.assertNotIn("end", project(reported(), change=reuse)["review"]["activeEffects"][1])

        def shorter(core, _):
            core.effects.placed[60][0][0]["end"] = 250

        self.assertNotIn("end", project(reported(), change=shorter)["review"]["activeEffects"][1])

    def test_screen_proof_rechecks_raw_row_and_packet_without_losing_other_signals(self):
        def moved(_, raw):
            raw[0] = (110, 1, True, 7)

        data = project(reported(), change=moved)
        self.assertEqual([row["signal"] for row in data["review"]["activeEffects"]], ["cloud", "burrowed"])
        self.assertNotIn("active", data["review"]["wallPaths"][0])
        self.assertEqual(data["provenance"]["diagnostics"]["review_activeEffects_Conflict"], 1)

    def test_malformed_typed_history_removes_all_phase_links_and_keeps_measured_vertices(self):
        for field, val in (("pair", 8), ("component", None), ("packet", True), ("row", -1)):
            report = reported()
            report["receipts"][0]["start"][field] = val
            data = project(report)
            self.assertNotIn("activeEffects", data["review"])
            self.assertNotIn("active", data["review"]["wallPaths"][0])
            self.assertEqual(data["provenance"]["counts"]["wallVertices"], 3)
            self.assertGreater(data["provenance"]["diagnostics"]["review_activeEffects_Rejected"], 0)
        rejected = project(status="rejected")
        self.assertNotIn("active", rejected["review"]["wallPaths"][0])
        self.assertNotIn("activeEffects", rejected["review"])

    def test_checked_empty_signal_history_keeps_an_empty_layer_without_inferred_flags(self):
        history = signals()
        history.spans = []
        data = project(reported(history))
        self.assertEqual(data["review"]["activeEffects"], [])
        self.assertNotIn("active", data["review"]["wallPaths"][0])
        self.assertEqual(data["provenance"]["layers"]["activeEffects"], "empty")

    def test_missing_optional_api_retains_verified_legacy_screen_flags(self):
        data = project(status="missing")
        self.assertEqual(data["review"]["activeEffects"], [{"event": 0, "t": 110, "end": 250}])

    def test_adapter_rejects_stale_components_bad_order_wrong_polarity_and_false_clocks(self):
        for mutate in (
            lambda s: setattr(s.first.component, "actor", 44),
            lambda s: setattr(s.first.component, "channel", 12),
            lambda s: setattr(s.first.component, "row", 7),
            lambda s: setattr(s.first.component, "clock", lambda: (110, 2)),
            lambda s: setattr(s.first, "on", 1),
            lambda s: setattr(s.end, "role", "cloud"),
            lambda s: setattr(s.end.at, "time_ms", 2000),
        ):
            history = signals()
            mutate(history.spans[0])
            with self.assertRaises(ValueError):
                reported(history)
        for field, value in (("channel", 61), ("actor", 61), ("row", 21), ("packet_id", 5)):
            history = signals()
            setattr(history.spans[1].end.loop.stop, field, value)
            with self.assertRaises(ValueError):
                reported(history)
