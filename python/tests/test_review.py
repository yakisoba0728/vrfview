"""Synthetic reports exercise v1 evidence gates without distributing wire inputs or identities."""

import io
import json
import os
import unittest
from contextlib import redirect_stderr
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import patch

from fixtures import ExportCase
from vrfview_bridge import pack
from vrfview_bridge.cli import main
from vrfview_bridge.lifetimes import ActorClasses
from vrfview_bridge.review import Projection, attach_review
from vrfview_bridge.review_points import ACQUIRED, HELD
from vrfview_bridge.review_receipts import STREAMS, _balance, _match, digest, document, inputs, sources
from vrfview_bridge.review_walls import ROUTES
from vrfview_bridge.source import ExportError

BUILD = "++Ares-Core+release-13.11"
WALL = next(path for path, (route, _, _) in ROUTES.items() if route == "screen")
BOMB = "/Game/GameModes/Bomb/TimedBomb.TimedBomb_C"


def opening(actor, path, t=0):
    return {
        "event": "open",
        "actor_net_guid": actor,
        "channel_index": actor,
        "time_ms": t,
        "packet_id": 1,
        "class_path": path,
    }


def scene():
    place = {"t": 100, "kind": "wall", "estimate": True, "points": [[1, 2], [4, 5]]}
    bundle = {
        "format": "vrfview",
        "version": 1,
        "players": [{"id": 1, "team": "Red"}, {"id": 2, "team": "Red"}, {"id": 3, "team": "Blue"}],
        "rounds": [
            {
                "number": 1,
                "sourceNumber": 0,
                "start": 0,
                "live": 100,
                "post": 900,
                "end": 1000,
                "winner": "Red",
                "result": "elimination",
                "attack": "Red",
            }
        ],
        "events": [place, {"t": 500, "kind": "plant"}, {"t": 890, "kind": "defuse"}],
        "states": [{"t": 100, "p": 1, "ult": 3}, {"t": 150, "p": 1, "ult": 2}, {"t": 180, "p": 1, "ult": 0}],
        "provenance": {
            "build": BUILD,
            "diagnostics": {},
            "layers": {"wall": "present"},
            "counts": {"wall": 1},
        },
    }
    actors = [opening(n, "State") for n in (2, 4, 6)] + [
        opening(10, "Body"),
        opening(12, "Body"),
        opening(30, WALL),
        opening(40, BOMB, 500),
    ]
    registry = {
        16: ("GunRequestComponent", 2),
        31: ("Default__Gun_C", 33),
        33: ("/Game/Equippables/Rifles/AK/Gun", None),
    }
    source = SimpleNamespace(
        classes=ActorClasses(actors),
        actors=actors,
        registry=registry,
        timeline=[{"group": "characterUltimateUsed", "time1": 160, "word0": 10}] * 2,
    )
    core = SimpleNamespace(
        states={2: 1, 4: 2, 6: 3},
        pawns={10: 1, 12: 2},
        views={},
        effects=SimpleNamespace(
            placed={30: [(place, WALL)]}, toggles={30: [(110, True), (200, False), (300, True)]}
        ),
        rounds=SimpleNamespace(conflicts=set()),
        source=source,
    )
    return bundle, core


def point(i, t, prior, x=0):
    return {
        "time_ms": t,
        "packet_id": t,
        "actor_net_guid": 30,
        "channel_index": 30,
        "first_row_ordinal": i,
        "last_row_ordinal": i + 5,
        "class_path": WALL,
        "function": "MulticastAddSmokeScreenPoint",
        "rotation_xyz": [0, 0, 0.7],
        "translation": [x, 10, 20],
        "scale": [1, 1, 1],
        "projectile": {"net_guid": 60, "class_confirmed": False, "valve_distance": 0, "location": [0, 0, 0]},
        "previous_row_ordinal": prior,
    }


def wall_report():
    return {
        "wall_paths": {
            "points": [point(0, 100, None), point(8, 100, 0, 20), point(21, 105, None, 25)],
            "rejected": [{"first_row_ordinal": 14, "last_row_ordinal": 19}],
            "counts": {"actors": 1},
        }
    }


def clock_report():
    clock_record = {
        "samples": 5,
        "unreadable": 0,
        "increases": 0,
        "first_ms": 500,
        "first_s": 40,
        "last_ms": 880,
        "last_s": 30,
        "terminal": "defused",
        "terminal_ms": 890,
    }
    return {
        "spike_interactions": {
            "plants": [
                {
                    "outcome": "planted",
                    "end_time_ms": 500,
                    "end_packet_id": 502,
                    "bomb_net_guid": 40,
                    "clock": clock_record,
                }
            ],
            "counts": {"clock samples": 5, "unreadable clock samples": 0, "clock increases": 0},
        }
    }


def balance_report():
    writes, balances = [], []
    for t, held, acquired, delta, gain, removed in [
        (100, 3, 5, None, None, None),
        (150, 2, 6, -1, 1, 2),
        (180, 0, None, -2, 0, 2),
    ]:
        start = len(writes)
        for key, value in [(HELD, held), (ACQUIRED, acquired)]:
            if value is None:
                continue
            writes.append(
                {
                    "physical_row_ordinal": len(writes),
                    "time_ms": t,
                    "packet_id": t,
                    "channel_index": 2,
                    "actor_net_guid": 2,
                    "object_net_guid": None,
                    "value": value,
                    "field_name": key,
                    "status": "decoded",
                }
            )
        balances.append(
            {
                "first_row_ordinal": start,
                "last_row_ordinal": len(writes) - 1,
                "first_packet_id": t,
                "last_packet_id": t,
                "time_ms": t,
                "actor_net_guid": 2,
                "held_present": True,
                "acquired_present": acquired is not None,
                "basis": "conditional_zero",
                "held": held,
                "acquired": acquired or 6,
                "first_write": {
                    "status": "decoded",
                    "held_delta": delta,
                    "grant": gain,
                    "removed": removed,
                    "previous_row_ordinal": start - 1 if start else None,
                },
            }
        )
    uses = [
        {
            "event_row_ordinal": i,
            "character_net_guid": 10,
            "player_state_net_guid": 2,
            "time_ms": 160,
            "status": "decoded",
            "player_state_row_ordinal": 5,
            "spawn_row_ordinal": 6,
            "payload_count": 2,
            "payload_index": i,
            "first_payload_row_ordinal": 0,
        }
        for i in range(2)
    ]
    return {
        "ultimate_balance": {
            "writes": writes,
            "balances": balances,
            "uses": uses,
            "counts": {"first_write_rejected": 0},
        }
    }


def gun_report():
    calls = []
    for i, op in enumerate(("Make", "Cancel", "Fulfill")):
        row = {
            "first_row_ordinal": 2 * i,
            "last_row_ordinal": 2 * i + (2 if i == 2 else 1),
            "time_ms": 10 if not i else 15,
            "packet_id": 5,
            "requester_player_state_net_guid": 2,
            "request_component_net_guid": 16,
            "function": "NetMulticast" + op + "GunRequest",
            "status": "decoded",
            "requested_gun_net_guid": 31,
            "requested_gun": "Default__Gun_C",
        }
        if i:
            row.update(make_row_ordinal=0)
        if i == 2:
            row.update(
                cancel_row_ordinal=2,
                payer_player_state_net_guid=4,
                same_team=True,
                purchase_status="exact_purchase",
                body={"character_net_guid": 10},
                purchase={
                    "first_row_ordinal": 8,
                    "owner_row_ordinal": 8,
                    "buyer_row_ordinal": 11,
                    "purchaseable_row_ordinal": 10,
                    "first_packet_id": 5,
                    "actor_net_guid": 70,
                    "item_component_net_guid": 72,
                    "component_registry": "verified",
                },
            )
        calls.append(row)
    return {
        "gun_requests": {
            "calls": calls,
            "counts": {"make": 1, "cancel": 1, "fulfill": 1, "rejected_calls": 0},
        }
    }


def vote_report():
    states = [
        {"time_ms": t, "code": code, "physical_row_ordinal": i, "packet_id": i}
        for i, (t, code) in enumerate([(20, 1), (30, 3)])
    ]
    entry = {
        "kind": "timeout",
        "stage": None,
        "team": "Red",
        "actor_net_guid": 50,
        "affirmative": 2,
        "negative": 0,
        "votes_needed": 2,
        "threshold_met": True,
        "requester": 4,
        "valid_roster": True,
        "tallies_within_roster": True,
        "decision": states[1],
        "states": states,
        "terminal_state": 3,
    }
    return {"voting": {"histories": [entry], "without_state": 0, "timeouts": [], "timer_pauses": []}}


class EvidenceReaderTests(ExportCase):
    def test_review_is_separately_opted_in_and_requires_trusted_tools(self):
        self.assertNotIn("review", pack(self.root))
        with self.assertRaises(ExportError):
            pack(self.root, review=True)
        for args in (
            ["--export", str(self.root)],
            ["--vrf", "input", "--native", "cli", "--tools", str(self.folder)],
        ):
            with (
                patch.dict(os.environ, {}, clear=True),
                redirect_stderr(io.StringIO()),
                self.assertRaises(SystemExit),
            ):
                main([*args, "--review"])

    def test_reader_never_executes_extra_tools_without_opt_in_or_copies_report_text(self):
        script = self.folder / "extract_wall_paths.py"
        script.write_text("""import json,sys
from pathlib import Path
out=Path(sys.argv[sys.argv.index('--out')+1])
Path(__file__).with_suffix('.ran').touch()
out.write_text(json.dumps(dict(schema_version=1,with_directions=False,points=[],rejected=[],
    counts=dict(transform_triple=0,rejected=0,actors=0,candidates=0),unknown='discard-this-string')))
""")
        before = pack(self.root, tools=self.folder)
        self.assertFalse(script.with_suffix(".ran").exists())
        self.assertNotIn("review", before)
        after = pack(self.root, tools=self.folder, review=True)
        self.assertTrue(script.with_suffix(".ran").exists())
        self.assertEqual(after["review"], {"revision": 1, "wallPaths": []})
        self.assertEqual(after["provenance"]["layers"]["wallPaths"], "empty")
        self.assertEqual(after["provenance"]["layers"]["ultSteps"], "unavailable")
        self.assertNotIn("discard-this-string", json.dumps(after))
        for key in ("rounds", "events", "tracks", "states", "players"):
            self.assertEqual(before[key], after[key])

    def test_bad_receipt_quarantines_the_report_and_preserves_the_core(self):
        script = self.folder / "extract_wall_paths.py"
        script.write_text("""import sys
from pathlib import Path
Path(sys.argv[sys.argv.index('--out')+1]).write_text('{"schema_version":1,"points":[]}')
""")
        data = pack(self.root, tools=self.folder, review=True)
        self.assertEqual(data["provenance"]["extractors"]["wall_paths"]["status"], "invalid")
        self.assertNotIn("review", data)
        self.assertEqual(data["events"], pack(self.root)["events"])

    def test_rejects_duplicate_keys_and_unchecked_schema(self):
        path = self.folder / "value"
        for invalid in [
            '{"schema_version":1,"x":0,"x":1}',
            '{"schema_version":true}',
            '{"schema_version":2}',
        ]:
            path.write_text(invalid)
            with self.assertRaises(ValueError):
                document(path)

    def test_input_source_and_ndjson_receipts_are_required_and_checked(self):
        script = self.folder / "helper.py"
        script.write_text("import separate\n")
        (self.folder / "separate.py").write_text("def task(): pass\n")
        closure = sources(script)
        self.assertEqual(set(closure), {"helper.py", "separate.py"})
        before = inputs(self.root)
        path = self.folder / "match.json"
        path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "round_results": [],
                    "provenance": {"input_sha256": before, "source_sha256": closure},
                }
            )
        )
        self.assertEqual(_match(path, before, closure)[1], 0)
        with self.assertRaises(ValueError):
            _match(path, {}, closure)
        with self.assertRaises(ValueError):
            _match(path, before, {})
        receipt = {
            "schema_version": 1,
            "replay_build": BUILD,
            "with_checkpoints": False,
            "input_sha256_before": before,
            "input_sha256_after": before,
            "source_sha256": closure,
            "output_sha256": {},
            "counts": {},
        }
        for name in STREAMS:
            path = self.folder / (name + ".ndjson")
            path.write_text("")
            receipt["output_sha256"][path.name] = digest(path)
            receipt["counts"][name] = 0
        dest = self.folder / "receipt.json"
        dest.write_text(json.dumps(receipt))
        self.assertEqual(_balance(self.folder, BUILD, before, closure)[1], 0)
        path.write_text("{}\n")
        with self.assertRaises(ValueError):
            _balance(self.folder, BUILD, before, closure)
        receipt["output_sha256"][path.name] = digest(path)
        dest.write_text(json.dumps(receipt))
        with self.assertRaises(ValueError):
            _balance(self.folder, BUILD, before, closure)


class EvidenceProjectionTests(unittest.TestCase):
    def test_generation_specific_paths_split_unresolved_predecessors_and_repeat_activations(self):
        data, core = scene()
        core_copy = deepcopy(data["events"])
        proof = SimpleNamespace(
            values=lambda *_: [(110, 1, True, 8), (200, 2, False, 9), (300, 3, True, 10)],
            lineage=lambda *_: None,
        )
        core.effects.ambiguous = set()
        with patch("vrfview_bridge.review.collect_skills", return_value=proof):
            attach_review(data, core, wall_report())
        self.assertEqual(data["events"], core_copy)
        actual = data["review"]["wallPaths"][0]
        self.assertEqual(actual["baseEvents"], [0])
        self.assertEqual(actual["active"], [{"t": 110, "end": 200}, {"t": 300}])
        self.assertEqual(actual["pieces"], [[[100, 0, 10, 20], [100, 20, 10, 20]], [[105, 25, 10, 20]]])
        self.assertEqual(data["provenance"]["counts"]["wallVertices"], 3)
        self.assertEqual(data["provenance"]["layers"]["wallPaths"], "partial")
        self.assertNotIn("projectile", json.dumps(actual))

    def test_lifetime_and_build_disagreements_never_promote_legacy_geometry(self):
        data, core = scene()
        reports = wall_report()
        reports["wall_paths"]["points"][0]["channel_index"] = 999
        attach_review(data, core, reports)
        self.assertEqual(data["provenance"]["counts"]["wallVertices"], 2)
        self.assertNotIn("guid", json.dumps(data["review"]))
        data, core = scene()
        data["provenance"]["build"] = "unknown"
        attach_review(data, core, reports)
        self.assertNotIn("review", data)
        self.assertTrue(data["events"][0]["estimate"])

    def test_bad_wall_quarantines_the_family_independently_of_balance(self):
        data, core = scene()
        reports = wall_report() | balance_report()
        reports["wall_paths"]["points"][2]["scale"] = [2, 2, 2]
        attach_review(data, core, reports)
        self.assertNotIn("wallPaths", data["review"])
        self.assertEqual(data["provenance"]["layers"]["wallPaths"], "partial")
        self.assertEqual(data["review"]["ultSteps"][-1], {"t": 180, "p": 1, "held": 0})
        self.assertEqual(data["review"]["ultUses"], [{"t": 160, "p": 1}, {"t": 160, "p": 1, "repeatOf": 0}])
        self.assertNotIn("orbPickups", data["review"])

    def test_point_conflict_breaks_the_baseline_and_lost_reciprocity_leaves_use_unattributed(self):
        data, core = scene()
        reports = balance_report()
        data["states"][1]["ult"] = 0
        core.pawns[10] = 2
        attach_review(data, core, reports)
        self.assertEqual(
            data["review"]["ultSteps"][1:],
            [{"t": 150, "p": 1, "interrupted": True}, {"t": 180, "p": 1, "interrupted": True}],
        )
        self.assertNotIn("p", data["review"]["ultUses"][0])
        self.assertEqual(data["provenance"]["layers"]["ultUses"], "partial")

    def test_stable_weapon_request_links_include_index_zero_without_assuming_receipt(self):
        data, core = scene()
        attach_review(data, core, {"match_observations": gun_report()})
        orders = data["review"]["gunRequests"]
        self.assertEqual(orders[0], {"t": 10, "p": 1, "op": "make", "gun": "Vandal"})
        self.assertEqual(
            orders[2],
            {
                "t": 15,
                "p": 1,
                "op": "fulfill",
                "gun": "Vandal",
                "by": 2,
                "make": 0,
                "cancel": 1,
                "purchase": "exact",
                "registry": "verified",
            },
        )
        self.assertNotIn("transfers", data["review"])
        self.assertEqual(data["provenance"]["layers"]["transfers"], "unavailable")
        self.assertNotIn("net_guid", json.dumps(data["review"]))

    def test_same_time_debit_or_mismatched_owner_cannot_prove_a_purchase(self):
        data, core = scene()
        requests = gun_report()
        fulfillment = requests["gun_requests"]["calls"][2]
        fulfillment.update(body={"character_net_guid": 12}, same_time_debits=[{}])
        attach_review(data, core, {"match_observations": requests})
        order = data["review"]["gunRequests"][-1]
        self.assertEqual(order["purchase"], "unresolved")
        self.assertNotIn("registry", order)
        self.assertEqual(data["provenance"]["layers"]["gunRequests"], "partial")

    def test_votes_preserve_zero_without_guessing_threshold_and_keep_timeout_separate(self):
        data, core = scene()
        report = vote_report()
        vote = report["voting"]["histories"][0]
        vote.update(affirmative=0, votes_needed=0, threshold_met=None)
        attach_review(data, core, {"match_observations": report})
        projected = data["review"]["votes"][0]
        self.assertEqual([projected[k] for k in ("yes", "no", "needed")], [0, 0, 0])
        self.assertNotIn("thresholdMet", projected)
        self.assertNotIn("requester", projected)
        self.assertNotIn("timeouts", data["review"])
        data, core = scene()
        vote.update(tallies_within_roster=False)
        attach_review(data, core, {"match_observations": report})
        self.assertNotIn("yes", data["review"]["votes"][0])

    def test_timeout_requires_ordered_reset_and_uses_a_verified_decision(self):
        data, core = scene()
        data["provenance"]["build"] = "++Ares-Core+release-13.04"
        report = vote_report()
        fields = ["MatchTimeoutCallingPlayer", "MatchTimeoutExpireTimeStamp", "MatchTimeoutState"]
        keys = [*fields, *fields[1:], "MulticastTimeoutEnding", *fields]
        clocks = [30, 30, 30, 31, 31, 35, 40, 40, 40]
        values = [4, 1, 1, 20, 2, None, 0, -1, 0]
        events = [
            {
                "field": key,
                "value": value,
                "time_ms": t,
                "packet_id": t,
                "physical_row_ordinal": i,
                "game_state_net_guid": 2,
            }
            for i, (key, value, t) in enumerate(zip(keys, values, clocks, strict=True))
        ]
        report["voting"]["timeouts"] = [
            {"complete": True, "measured_build": True, "events": events, "vote_actor_net_guid": 50}
        ]
        report["voting"]["timer_pauses"] = [
            {
                "time_ms": 35,
                "packet_id": 35,
                "physical_row_ordinal": 10,
                "field": "bIsMatchTimerPaused",
                "value": False,
            }
        ]
        attach_review(data, core, {"match_observations": report})
        self.assertEqual(data["review"]["timeouts"], [{"t": 30, "end": 40, "vote": 0}])
        self.assertEqual(data["review"]["timerPauses"], [{"t": 35, "paused": False}])
        events[-1]["value"] = 1
        data.pop("review")
        attach_review(data, core, {"match_observations": report})
        self.assertNotIn("timeouts", data["review"])
        self.assertEqual(len(data["review"]["votes"]), 1)

    def test_match_end_keeps_awards_out_of_played_score_and_refuses_contradictions(self):
        data, core = scene()
        result = {"result_index": 0, "time_ms": 930, "winning_team": "Red", "score_award": False}
        awards = [
            {"result_index": i, "time_ms": 950, "winning_team": "Blue", "score_award": True} for i in (1, 2)
        ]
        summary = {
            "evidence": "surrender_awards",
            "state": {"time_ms": 950, "value": 5},
            "winner": {"team": "Blue"},
            "played": {"Red": 1, "Blue": 0},
        }
        report = {"match_observations": {"completion": summary, "round_results": [result, *awards]}}
        attach_review(data, core, report)
        end = data["review"]["matchEnd"]
        self.assertEqual(end["played"], {"Red": 1, "Blue": 0})
        self.assertEqual(len(end["awards"]), 2)
        self.assertEqual(len(data["rounds"]), 1)
        data, core = scene()
        summary["played"]["Blue"] = 2
        attach_review(data, core, report)
        self.assertNotIn("review", data)
        self.assertEqual(data["provenance"]["layers"]["matchEnd"], "partial")

    def test_clock_must_reference_the_unique_plant_and_matching_terminal(self):
        data, core = scene()
        report = clock_report()
        attach_review(data, core, report)
        self.assertEqual(
            data["review"]["spikeClocks"],
            [
                {
                    "event": 1,
                    "t": 500,
                    "samples": 5,
                    "unreadable": 0,
                    "increases": 0,
                    "terminal": "defused",
                    "terminalAt": 890,
                }
            ],
        )
        data, core = scene()
        data["events"][-1]["kind"] = "explode"
        attach_review(data, core, report)
        self.assertNotIn("terminal", data["review"]["spikeClocks"][0])
        self.assertEqual(data["provenance"]["layers"]["spikeClocks"], "partial")
        data, core = scene()
        report["spike_interactions"]["plants"][0]["clock"]["unreadable"] = 7
        attach_review(data, core, report)
        self.assertNotIn("review", data)

    def test_optional_rows_share_a_global_budget_and_rejected_reservations_are_refunded(self):
        data, core = scene()
        c = Projection(data, core, {})
        c.remaining = 1
        c.apply("votes", lambda _: [{"t": 1, "states": [{"t": 1, "code": 1}]}])
        c.apply("timerPauses", lambda _: [{"t": 2, "paused": True}])
        self.assertNotIn("votes", c.review)
        self.assertEqual(c.remaining, 0)
        self.assertEqual(c.review["timerPauses"], [{"t": 2, "paused": True}])

    def test_offset_clock_needs_matching_round_body_and_site_not_just_proximity(self):
        report = clock_report()
        attempt = report["spike_interactions"]["plants"][0]
        attempt.update(end_time_ms=508, round_number=0, planter_net_guid=10, site="B")
        attempt["clock"].update(first_ms=509, terminal_ms=898)
        report["rounds"] = [{"round_number": 0, "plant_ms": 500, "planter_guid": 10, "defuse_ms": 890}]
        for site, expected in (("B", 1), ("A", 0)):
            data, core = scene()
            core.source.classes.current(40, 509).start = 508
            data["events"][1]["site"] = site
            attach_review(data, core, report)
            evidence = data["review"]["spikeClocks"]
            self.assertEqual(len(evidence), expected)
            if expected:
                self.assertEqual((evidence[0]["t"], evidence[0]["terminalAt"]), (500, 890))

    def test_switch_after_reset_is_annotated_in_the_new_segment(self):
        data, core = scene()
        data["rounds"].append({"number": 2, "sourceNumber": 1, "start": 1000, "live": 1100, "end": 2000})
        records = [
            {
                "round_number": 0,
                "start_ms": 0,
                "buy_end_ms": 100,
                "post_round_ms": 900,
                "side_switch_ms": 1001,
            },
            {"round_number": 1, "reset_ms": 1000, "start_ms": 1002, "buy_end_ms": 1100},
        ]
        attach_review(data, core, {"rounds": records, "match_observations": {"round_results": []}})
        self.assertIn({"t": 1001, "r": 2, "phase": "switch"}, data["review"]["transitions"])
        self.assertNotIn("attack", data["rounds"][1])

    def test_two_overtime_switches_require_separate_live_and_post_boundaries(self):
        for live, post, end, accepted in (
            (1100, 1900, 1900, True),
            (1100, 1900, 1990, True),
            (1100, 1900, 1000, False),
            (1100, 1900, 1899, False),
            (1100, 1100, 1900, False),
            (None, 1900, 1900, False),
            (1100, None, 1900, False),
        ):
            with self.subTest(live=live, post=post, end=end):
                data, core = scene()
                segment = {"number": 2, "sourceNumber": 1, "start": 1000, "end": 2000}
                if live is not None:
                    segment["live"] = live
                if post is not None:
                    segment["post"] = post
                data["rounds"].append(segment)
                records = [
                    {"round_number": 0, "side_switch_ms": 1000},
                    {"round_number": 1, "reset_ms": 1000, "side_switch_ms": end},
                ]
                attach_review(data, core, {"rounds": records, "match_observations": {"round_results": []}})
                rows = data["review"]["transitions"]
                self.assertIn({"t": 1000, "r": 2, "phase": "reset"}, rows)
                times = [row["t"] for row in rows if row["phase"] == "switch" and row["r"] == 2]
                self.assertEqual(times, [1000, end] if accepted else [])
                self.assertNotIn("attack", segment)
                diagnostics = data["provenance"]["diagnostics"]
                self.assertEqual(diagnostics.get("review_transitions_Conflict", 0), 0 if accepted else 2)

    def _skill_scene(self):
        from vrfview_bridge.observations import CHECKSUMS

        data, core = scene()
        source = core.source
        body = "/Game/Characters/Actor"
        state = "/Game/GameModes/State"
        source.actors = [
            opening(2, state),
            opening(4, state),
            opening(10, body),
            opening(12, body),
            opening(30, WALL),
            opening(32, body),
        ]
        source.classes = ActorClasses(source.actors)
        core.effects.ambiguous = set()
        fields = ("Instigator", "Owner", "PlayerState", "SpawnedCharacter")
        declarations = [
            {"name": field, "compatible_checksum": CHECKSUMS[field], "handle": i}
            for i, field in enumerate(fields)
        ]
        source.manifest = {
            "net_field_export_groups": [
                {"path": path, "fields": declarations} for path in (state, body, WALL)
            ]
        }

        def prop(actor, key, target, stamp=50):
            return {
                "time_ms": stamp,
                "actor_net_guid": actor,
                "channel_index": actor,
                "packet_id": stamp,
                "group_path": source.classes[actor],
                "field_name": key,
                "compatible_checksum": CHECKSUMS[key],
                "handle": fields.index(key),
                "value_i64": target,
            }

        proof = [
            prop(2, "SpawnedCharacter", 10),
            prop(10, "PlayerState", 2),
            prop(4, "SpawnedCharacter", 12),
            prop(12, "PlayerState", 4),
            prop(30, "Owner", 10),
            prop(30, "Instigator", 32),
            prop(32, "Instigator", 12),
        ]
        for i, row in enumerate(proof):
            row["physical_row_ordinal"] = i
        return data, core, proof, prop

    def test_ability_lineage_requires_declared_instigator_and_reciprocal_bodies(self):
        from vrfview_bridge.review_skills import Bindings, lineages

        data, core, proof, prop = self._skill_scene()
        c = Projection(data, core, {})
        c.bindings = Bindings(c, proof)
        self.assertEqual(lineages(c), [{"event": 0, "t": 100, "owner": 1, "instigator": 2, "hops": 2}])
        proof[-2] = prop(30, "Instigator", 12)
        c.bindings = Bindings(c, proof)
        self.assertEqual(lineages(c)[0]["hops"], 1)
        proof[3]["compatible_checksum"] += 1
        c.bindings = Bindings(c, proof)
        self.assertEqual(lineages(c), [{"event": 0, "t": 100, "owner": 1}])
        proof[4]["channel_index"] = 200
        c.bindings = Bindings(c, proof)
        self.assertEqual(lineages(c), [])

    def _typed_scene(self):
        from vrfview_bridge.review_skills import Bindings

        data, core, proof, _ = self._skill_scene()
        claim = {
            "actor": 30,
            "opening": 4,
            "t": 50,
            "packet": 50,
            "row": 6,
            "links": [5, 6],
            "state": 3,
            "spawn": 2,
            "owner": 2,
            "body": 12,
            "player": 4,
            "end": None,
        }
        reports = {"ability_lineage": {"receipts": [claim], "unmatched": 0, "refused": 0}}
        c = Projection(data, core, reports)
        c.bindings = Bindings(c, proof)
        return c, claim

    def test_typed_lineage_cross_checks_physical_refs_and_keeps_distinct_roles(self):
        from vrfview_bridge.review_skills import lineages

        c, claim = self._typed_scene()
        self.assertEqual(lineages(c), [{"t": 100, "event": 0, "owner": 1, "instigator": 2, "hops": 2}])
        claim["owner"] = 4
        self.assertEqual(lineages(c), [{"t": 100, "event": 0, "instigator": 2, "hops": 2}])
        self.assertEqual(c.loss["Conflict"], 1)
        for key, value in (
            ("links", [6, 5]),
            ("links", [5]),
            ("state", 0),
            ("spawn", 1),
            ("player", 2),
            ("body", 10),
            ("opening", 3),
            ("packet", 49),
            ("end", 100),
        ):
            with self.subTest(key=key):
                c, claim = self._typed_scene()
                claim[key] = value
                self.assertEqual(lineages(c), [{"event": 0, "t": 100, "owner": 1}])
                self.assertTrue(c.loss["NoLink"])

    def test_invalid_typed_lineage_never_falls_back_to_weaker_links(self):
        from vrfview_bridge.review_skills import lineages

        for bad in (
            {"links": [5, 5]},
            {"links": [True]},
            {"end": 50},
            {"links": [0, 1, 4]},
            {"row": 5},
            {"state": 7},
            {"duplicate": True},
            {"rejected": True},
        ):
            with self.subTest(case=bad):
                c, claim = self._typed_scene()
                if "duplicate" in bad:
                    c.reports["ability_lineage"]["receipts"].append(dict(claim))
                elif "rejected" in bad:
                    c.reports.clear()
                    c.provenance["extractors"] = {"ability_lineage": {"status": "rejected"}}
                else:
                    claim.update(bad)
                c.apply("skillLineage", lineages)
                self.assertNotIn("skillLineage", c.review)
                self.assertEqual(c.provenance["layers"]["skillLineage"], "partial")

    def test_adapter_requires_nested_support_and_ignores_instant_replacements(self):
        from vrfview_bridge.review_adapter import lineage_row

        life = SimpleNamespace(actor=30, opening=4, includes=lambda _: True)

        def pos(row, actor):
            return SimpleNamespace(row=row, actor=actor, packet_id=50, time_ms=50)

        steps = [
            SimpleNamespace(role="Instigator", at=pos(5, 30), value=32),
            SimpleNamespace(role="Instigator", at=pos(6, 32), value=12),
        ]
        body = SimpleNamespace(actor=12, state=4, state_row=3, spawn_row=2)
        source = SimpleNamespace(steps=steps, body=body)
        observation = SimpleNamespace(
            primary=source, at=steps[-1].at, owner=None, corroboration=(), changed_at=None
        )
        with self.assertRaises(ValueError):
            lineage_row(life, observation)
        observation.corroboration = (SimpleNamespace(body=body),)
        self.assertEqual(lineage_row(life, observation)["links"], [5, 6])
        observation.changed_at = pos(7, 30)
        self.assertIsNone(lineage_row(life, observation))
        observation.changed_at = pos(5, 30)
        with self.assertRaises(ValueError):
            lineage_row(life, observation)
        observation.changed_at = None
        steps[1].value = 30
        with self.assertRaises(ValueError):
            lineage_row(life, observation)
