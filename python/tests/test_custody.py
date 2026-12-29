"""Exercise independent physical receipt gates using only invented, bundle-local records."""

import json
import unittest
from copy import deepcopy
from types import SimpleNamespace as Obj

from fixtures import ExportCase
from test_review import gun_report, opening, scene
from vrfview_bridge import pack
from vrfview_bridge.lifetimes import ActorClasses
from vrfview_bridge.review import attach_review
from vrfview_bridge.review_adapter import orb_receipt, pickup_row, release_row
from vrfview_bridge.review_custody import FLIGHT, ORB

GUN = "/Game/Equippables/Guns/Rifles/AK/AssaultRifle_AK.AssaultRifle_AK_C"


def fixture():
    bundle, core = scene()
    actors = core.source.actors
    item = len(actors)
    actors.extend(
        (
            opening(50, GUN),
            opening(60, ORB, 10) | {"spawn_x": 0, "spawn_y": 1.5, "spawn_z": 8},
            opening(70, FLIGHT, 120) | {"spawn_x": -12, "spawn_y": 4, "spawn_z": 0},
            opening(60, ORB, 230) | {"event": "close", "packet_id": 21},
            opening(72, FLIGHT, 400),
        )
    )
    core.source.classes = ActorClasses(actors)
    orb = {
        "actor": 60,
        "opening": item + 1,
        "close": item + 3,
        "start": 105,
        "t": 230,
        "packet": 20,
        "player": 2,
        "body": 10,
    }
    drop = {
        "actor": 50,
        "opening": item,
        "t": 120,
        "row": 7,
        "packet": 3,
        "body": 10,
        "player": 2,
        "target": "flight",
        "next": 70,
    }
    take = {
        "actor": 50,
        "opening": item,
        "t": 300,
        "row": 122,
        "packet": 22,
        "body": 12,
        "player": 4,
        "call": 118,
        "release": 7,
        "relation": "ally",
    }
    reports = {
        "ultimate_evidence": {"receipts": [orb], "unmatched": 0, "refused": 0},
        "item_custody": {
            "releases": [
                drop,
                drop | {"t": 400, "row": 144, "next": 72, "packet": 30, "body": 12, "player": 4},
            ],
            "receipts": [
                take,
                take | {"t": 415, "row": 159, "packet": 32, "call": 152, "release": 144, "relation": "self"},
            ],
            "unmatched": 0,
            "refused": 0,
        },
    }
    return bundle, core, reports


class TypedProjectionTests(unittest.TestCase):
    def test_release_accepts_only_a_later_departure_from_the_same_bound_slot(self):
        item = Obj(guid=50, opening=4)
        owner = Obj(row=7, actor=50, key="Owner", value=70, time_ms=120, packet_id=3)
        binding = Obj(actor=10, value=80, time_ms=15, row=2)
        prior = Obj(body=10, index=1, binding=binding, contents=Obj(value=50, time_ms=55))
        write = Obj(actor=10, component=80, key="contents", value=0, time_ms=200, packet_id=6, row=11)
        outgoing = Obj(body=10, index=1, binding=binding, contents=write)
        release = Obj(
            item=item,
            owner=owner,
            target="flight",
            sender=Obj(slot=prior, body=10, player=2),
            outgoing_slot=outgoing,
            restriction=Obj(actor=50, value=10, packet_id=3, row=8),
        )
        row = release_row(release, [(item, 7)])
        self.assertEqual((row["t"], row["slotTime"], row["slotPacket"]), (120, 200, 6))
        for change in (
            {"time_ms": 119},
            {"component": 81},
            {"value": 50},
            {"value": None},
            {"value": False},
            {"actor": 12},
            {"packet_id": 2},
            {"row": 7},
            {"key": "Owner"},
        ):
            candidate = deepcopy(release)
            vars(candidate.outgoing_slot.contents).update(change)
            with self.assertRaises(ValueError):
                release_row(candidate, [(item, 7)])
        for change in ({"index": 0}, {"binding": Obj(actor=10, value=80, time_ms=85, row=6)}):
            candidate = deepcopy(release)
            vars(candidate.outgoing_slot).update(change)
            with self.assertRaises(ValueError):
                release_row(candidate, [(item, 7)])

    def test_pickup_requires_the_producers_actual_slot_clock(self):
        item = Obj(guid=50, opening=4)
        owner = Obj(row=122, actor=50, key="Owner", value=12, time_ms=300, packet_id=22)
        slot = Obj(
            body=12,
            binding=Obj(actor=12, value=82, time_ms=150, row=13),
            contents=Obj(
                actor=12, component=82, key="contents", value=50, time_ms=320, packet_id=23, row=125
            ),
        )
        pickup = Obj(
            item=item,
            owner=owner,
            confirmed_ms=320,
            route="direct",
            proxies=(),
            relation="ally",
            release=Obj(item=item, owner=owner, target="body", sender=Obj(player=2)),
            holder=Obj(body=12, player=4, slot=slot),
            source=Obj(actor=50, value=12, time_ms=300),
            attachment=Obj(actor=50, value=12, time_ms=300),
            pickup=Obj(first=Obj(actor=12, value=50, time_ms=300, row=118), player=4, last_row=121),
        )
        row = pickup_row(pickup, [(item, 122)])
        self.assertEqual((row["t"], row["slotTime"]), (300, 320))
        pickup.confirmed_ms = 300
        with self.assertRaises(ValueError):
            pickup_row(pickup, [(item, 122)])

    def test_confirmed_slot_orders_pickups_and_transfer_links_without_backdating(self):
        data, core, reports = fixture()
        custody = reports["item_custody"]
        for key in ("releases", "receipts"):
            custody[key][1].update(actor=90, opening=len(core.source.actors))
        core.source.actors.append(opening(90, GUN))
        core.source.classes = ActorClasses(core.source.actors)
        custody["releases"][0].update(slotTime=200, slotPacket=6)
        custody["receipts"][0].update(slotTime=450, slotPacket=35)
        attach_review(data, core, reports)
        review = data["review"]
        self.assertEqual([d["t"] for d in review["weaponDrops"]], [120, 400])
        self.assertEqual([(r["t"], r["drop"]) for r in review["weaponPickups"]], [(415, 1), (450, 0)])
        self.assertEqual(review["transfers"], [{"t": 450, "from": 1, "to": 2, "gun": "Vandal", "pickup": 1}])
        self.assertNotIn("slotTime", json.dumps(review))
        self.assertNotIn("slotPacket", json.dumps(review))

    def test_late_slots_cannot_span_a_round_or_reused_actor(self):
        for actor in (50, 12, 4, None):
            data, core, reports = fixture()
            receipts = reports["item_custody"]["receipts"]
            receipts[0].update(slotTime=330, slotPacket=25)
            if actor:
                core.source.actors.extend(
                    (opening(actor, "Old", 310) | {"event": "close"}, opening(actor, "New", 315))
                )
                core.source.classes = ActorClasses(core.source.actors)
            else:
                data["rounds"][0].update(post=310, end=320)
                data["rounds"].append({"number": 2, "start": 320, "end": 1000})
            attach_review(data, core, reports)
            self.assertFalse(any(row["drop"] == 0 for row in data["review"]["weaponPickups"]))
            self.assertFalse(data["review"]["transfers"])
            self.assertEqual(data["provenance"]["layers"]["weaponPickups"], "partial")

    def test_late_departure_needs_the_original_sender_and_does_not_renumber_a_link(self):
        data, core, reports = fixture()
        reports["item_custody"]["releases"][0].update(slotTime=210, slotPacket=9)
        core.source.actors.extend((opening(10, "Body", 150) | {"event": "close"}, opening(10, "Body", 175)))
        core.source.classes = ActorClasses(core.source.actors)
        attach_review(data, core, reports)
        self.assertEqual([row["t"] for row in data["review"]["weaponDrops"]], [400])
        self.assertEqual(data["review"]["weaponPickups"], [{"t": 415, "p": 2, "gun": "Vandal", "drop": 0}])
        self.assertEqual(data["review"]["transfers"], [])
        self.assertEqual(data["provenance"]["layers"]["weaponDrops"], "partial")

    def test_only_a_different_recipient_is_a_transfer_and_zero_links_and_coordinates_survive(self):
        data, core, reports = fixture()
        reports.update(gun_report())
        before = deepcopy(data["events"])
        attach_review(data, core, reports)
        review = data["review"]
        self.assertEqual(
            review["weaponDrops"],
            [
                {"p": 1, "gun": "Vandal", "t": 120, "at": [-12, 4, 0]},
                {"t": 400, "p": 2, "gun": "Vandal"},
            ],
        )
        self.assertEqual(
            review["weaponPickups"],
            [
                {"t": 300, "p": 2, "gun": "Vandal", "drop": 0},
                {"t": 415, "p": 2, "gun": "Vandal", "drop": 1},
            ],
        )
        self.assertEqual(review["transfers"], [{"t": 300, "from": 1, "to": 2, "gun": "Vandal", "pickup": 0}])
        self.assertEqual(review["orbPickups"], [{"t": 230, "p": 1, "at": [0, 1.5, 8]}])
        self.assertEqual(data["events"], before)
        self.assertNotIn("actor", json.dumps(review))
        self.assertNotIn("opening", json.dumps(review))

    def test_reused_item_identity_owner_or_missing_flight_cannot_shift_a_later_receipt(self):
        for change in ({"opening": 0}, {"body": 12}, {"next": 72}, {"actor": 60}):
            with self.subTest(field=next(iter(change))):
                data, core, reports = fixture()
                reports["item_custody"]["releases"][0].update(change)
                attach_review(data, core, reports)
                review = data["review"]
                self.assertEqual(len(review["weaponDrops"]), 1)
                self.assertEqual(review["weaponPickups"], [{"t": 415, "p": 2, "gun": "Vandal", "drop": 0}])
                self.assertEqual(review["transfers"], [])
                self.assertEqual(data["provenance"]["layers"]["weaponPickups"], "partial")
                self.assertEqual(data["provenance"]["layers"]["transfers"], "partial")

    def test_a_duplicate_or_out_of_order_receipt_cannot_leak_a_partial_transfer_list(self):
        for change in ({"release": 7}, {"call": 118}, {"relation": "ally"}, {"call": 160}):
            data, core, reports = fixture()
            reports["item_custody"]["receipts"][1].update(change)
            attach_review(data, core, reports)
            review = data["review"]
            self.assertNotIn("weaponPickups", review)
            self.assertNotIn("transfers", review)
            self.assertEqual(len(review["weaponDrops"]), 2)
            self.assertEqual(len(review["orbPickups"]), 1)

    def test_a_direct_receipt_requires_the_exact_target_and_owner_write(self):
        for body in (12, 10):
            data, core, reports = fixture()
            custody = reports["item_custody"]
            custody["releases"][0].update(target="body", next=body, row=122, packet=22, t=300)
            custody["receipts"][0].update(release=122)
            attach_review(data, core, reports)
            if body == 12:
                self.assertEqual(len(data["review"]["transfers"]), 1)
            else:
                self.assertNotIn("transfers", data["review"])

    def test_orbs_need_a_unique_closed_lifetime_the_correct_class_and_a_reciprocal_body(self):
        for change in ({"player": 4}, {"opening": 5}, {"actor": 50}, {"t": 229}, {"packet": 21}):
            data, core, reports = fixture()
            reports["ultimate_evidence"]["receipts"][0].update(change)
            attach_review(data, core, reports)
            self.assertEqual(data["review"]["orbPickups"], [])
            self.assertEqual(len(data["review"]["weaponPickups"]), 2)
            self.assertEqual(data["provenance"]["layers"]["orbPickups"], "partial")
        data, core, reports = fixture()
        reports["ultimate_evidence"]["receipts"] *= 2
        attach_review(data, core, reports)
        self.assertNotIn("orbPickups", data["review"])

    def test_a_pair_of_deliveries_is_one_receipt_only_with_one_completed_reciprocal_hold(self):
        actor = {"orb": 60, "opening": 2, "body": 10, "player": 2}
        pair = Obj(**actor, time_ms=230, packet_id=20, twin=lambda _: True)
        hold = Obj(
            **actor,
            status="closed",
            completed=True,
            finish=1,
            positive_samples=7,
            auth_row=0,
            start_ms=105,
            end_ms=230,
            reciprocal=True,
        )
        claim = Obj(first=pair, second=object(), hold=hold, close_row=15)
        self.assertEqual(orb_receipt(claim, {(60, 2): 2}, {(60, 2): 1})["actor"], 60)
        for deliveries, count in ((3, 1), (1, 1), (2, 2)):
            with self.assertRaises(ValueError):
                orb_receipt(claim, {(60, 2): deliveries}, {(60, 2): count})
        hold.reciprocal = False
        with self.assertRaises(ValueError):
            orb_receipt(claim, {(60, 2): 2}, {(60, 2): 1})


class TrustedTypedProducerTests(ExportCase):
    def test_only_review_invokes_the_isolated_apis_and_an_empty_report_has_known_coverage(self):
        custody = self.folder / "extract_item_custody.py"
        custody.write_text("""from types import SimpleNamespace as Obj
from pathlib import Path
def build(root, *, with_inputs, with_combat):
    assert not with_inputs and not with_combat
    Path(__file__).with_suffix('.ran').touch()
    return Obj(items=(), pickups=(), receipts=(), releases=(), gun_calls=0, unconfirmed=lambda: (),
               refused=(), combat_checked=False, input_checked=False, unused='discard-this-string')
""")
        orbs = self.folder / "ultimate_evidence.py"
        orbs.write_text("""from types import SimpleNamespace as Obj
def build(root, *, with_combat):
    assert not with_combat
    report = Obj(receipts=(), calls=(), holds=(), unmatched=(), refused=())
    return Obj(orbs=report, combat_checked=False, pickups=())
""")
        before = pack(self.root, tools=self.folder)
        self.assertFalse(custody.with_suffix(".ran").exists())
        self.assertNotIn("review", before)
        enriched = pack(self.root, tools=self.folder, review=True)
        self.assertTrue(custody.with_suffix(".ran").exists())
        for key in ("weaponDrops", "weaponPickups", "transfers", "orbPickups"):
            self.assertEqual(enriched["provenance"]["layers"][key], "empty")
            self.assertEqual(enriched["review"][key], [])
        self.assertNotIn("discard-this-string", json.dumps(enriched))
        orbs.write_text(orbs.read_text().replace("calls=()", "calls=(1,)"))
        after = pack(self.root, tools=self.folder, review=True)
        self.assertNotIn("orbPickups", after["review"])
        self.assertEqual(after["provenance"]["extractors"]["ultimate_evidence"]["status"], "rejected")
        self.assertEqual(after["events"], before["events"])
        self.assertEqual(after["review"]["weaponDrops"], [])
