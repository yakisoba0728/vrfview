import json
import math
from collections import Counter
from pathlib import Path

import numpy as np
from fixtures import FieldCase, binding, contents
from vrfview_bridge.combat import match_hits
from vrfview_bridge.observations import shot
from vrfview_bridge.pack import Projection
from vrfview_bridge.source import Export, sample_frames


class DirectTests(FieldCase):
    def test_missing_revive_target_preserves_time_separately_from_a_missing_caster(self):
        self.rpc(600, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=999, ResurrectorPlayer=8)
        self.rpc(900, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=8)
        doc = self.project()
        self.assertEqual(
            [e for e in doc["events"] if e["kind"] == "revive"],
            [{"kind": "revive", "t": 600}, {"kind": "revive", "t": 900, "p": 2}],
        )
        provenance = doc["provenance"]
        self.assertEqual(provenance["diagnostics"]["unknownRevive"], 1)
        self.assertEqual(provenance["diagnostics"]["unknownReviver"], 1)
        self.assertEqual(provenance["layers"]["revive"], "partial")

    def test_round_result_resends_are_checked_by_index_actor_and_packet(self):
        first = {
            "RoundNumber": 0,
            "WinningTeam": "Blue",
            "WinningTeamRole": "defender",
            "RoundResult": "elimination",
        }
        base = self.rows[:]
        for actor, index, delta, accepted in [
            (88, 0, first, True),
            (88, 0, {"WinningTeam": "Blue"}, True),
            (88, 0, dict(first, WinningTeam="Red", WinningTeamRole="attacker"), False),
            (88, 0, {"WinningTeam": "Red"}, False),
            (88, 0, {"WinningTeamRole": "attacker"}, False),
            (88, 0, {"RoundResult": "defuse"}, False),
            (88, 0, {"RoundResult": "unknown"}, False),
            (89, 0, first, False),
            (88, 3, first, False),
            (88, 0, {"RoundNumber": 3}, False),
        ]:
            with self.subTest(actor=actor, index=index, delta=delta):
                self.rows = base[:]
                self.rpc(1802, actor, f"RoundResults[{index}]", **delta)
                self.rpc(2401, 88, "RoundResults[1]", **dict(first, RoundNumber=1, WinningTeam="Red"))
                doc = self.project()
                rounds = doc["rounds"]
                self.assertEqual(
                    [(r["start"], r.get("winner"), r.get("attack"), r.get("result")) for r in rounds],
                    [
                        (10, "Blue", "Red", "elimination") if accepted else (10, None, None, None),
                        (2100, "Red", "Blue", "elimination"),
                    ],
                )
                self.assertEqual(
                    bool(doc["provenance"]["diagnostics"].get("conflictingResults")), not accepted
                )
                self.assertEqual(doc["provenance"]["layers"]["rounds"], "present" if accepted else "partial")
                self.assertEqual(sum(e["kind"] == "kill" for e in doc["events"]), 1)
                self.assertTrue(doc["tracks"])

    def test_legacy_winner_only_does_not_acquire_a_role_from_a_different_packet(self):
        self.rows = [r for r in self.rows if not r["field_name"].startswith("RoundResults")]
        self.rpc(1801, 88, "RoundResults[0]", RoundNumber=0, WinningTeam="Red")
        self.field(1801, 88, "RoundResults[0].WinningTeamRole", "attacker", packet_id=1802)
        doc = self.project()
        self.assertEqual(doc["rounds"][0]["winner"], "Red")
        self.assertNotIn("attack", doc["rounds"][0])
        self.assertEqual(doc["provenance"]["layers"]["rounds"], "partial")

    def test_damage_uses_packet_order_at_projectile_close_and_reopen(self):
        actors = [dict(row, packet_id=row["time_ms"]) for row in self.read("actors")]
        grenade = "/Characters/Clay/Ability_4/Projectile_Clay_4_Projectile_Secondary"
        bot = "/Characters/Clay/Ability_E/Pawn_Clay_E_Boomba"
        for t, packet, path in [(50, 50, grenade), (100, 101, None), (100, 103, bot)]:
            actors.append(
                dict(
                    actors[0],
                    time_ms=t,
                    packet_id=packet,
                    actor_net_guid=31,
                    class_path=path,
                    event="open" if path else "close",
                )
            )
        self.table("actors", sorted(actors, key=lambda row: row["time_ms"]))
        for packet in (100, 101, 102, 103):
            for key, value in [("DamageCauser", 31), ("DamageDealt", 10.0)]:
                self.field(100, 12, "MulticastNotifyDamage_Point." + key, value, packet_id=packet)
        hits = [e.get("weapon") for e in self.project()["events"] if e["kind"] == "damage" and e["t"] == 100]
        self.assertEqual(hits, ["Paint Shells", None, None, "Boom Bot"])

    def test_diagonal_discontinuities_survive_sampling(self):
        for tick in (40, 49, 50, 51):
            for delta in ((400, 400, 0), (300, 0, 400)):
                a = np.array([[0, 0, 0, 0], [tick, *delta], [100, *delta]], dtype=float)
                np.testing.assert_array_equal(sample_frames(a, 12, [], np.zeros(2, bool)), a)

    def test_shot_slots_preserve_later_rays_and_separate_projectile_counts(self):
        export = Export(self.root)
        tags = {0: "FiringState.FiringPlayerState", 1: "FiringState.NumProjectiles"}
        tags.update({i + 1: f"FiringState.AttackVector.{i}" for i in range(1, 16)})
        a, b, at = [1, 0, 0], [0, 1, 0], [4, 5, 6]
        for pairs, count, rays in [
            ([(3, b), (2, a)], 5, [a, b]),
            ([(15, b)], None, [b]),
            ([(1, a), (2, "bad"), (3, b)], 3, [a, b]),
            ([], 0, []),
            ([], None, []),
        ]:
            payload = {
                "248": at,
                "ObjectValues": json.dumps([{"tag": 0, "value": 2}]),
                "FloatValues": json.dumps([{"tag": 1, "value": count}]),
                "VectorValues": json.dumps([{"tag": n + 1, "value": v} for n, v in pairs]),
            }
            direct = shot(export, 650, payload, tags, {2: 1})
            firing = {
                "character_net_guid": 10,
                "weapon_class": None,
                "attack_vectors": rays,
                "projectile_count": count,
            }
            view = Projection(export, {"firing": [{"firing": firing, "time_ms": 650, "position": at}]}, True)
            view.enrich()
            self.assertEqual([e for e in view.events if e["kind"] == "shot"], [direct])
            self.assertEqual(direct.get("projectileCount"), count)
            self.assertEqual(direct.get("vector"), rays[0] if rays else None)
            self.assertEqual(direct.get("extraVectors"), rays[1:] or None)
        self.assertEqual(export.diag["incompleteShots"], 5)

    def test_moving_cast_indices_and_repeated_casts(self):
        cast = {
            "Round_1": 0,
            "RoundPhase_2": 4,
            "Slot_3": 5,
            "Player_4": "private-host",
            "CastTime_5": 0.1,
            "CastLocation_6": "(20,30,40)",
        }
        self.rpc(300, 10, "AbilityCastsThisRound[0]", **cast)
        self.rpc(310, 10, "AbilityCastsThisRound[1]", **cast)
        self.rpc(320, 10, "AbilityCastsThisRound[0]", **cast)
        self.rpc(320, 10, "AbilityCastsThisRound[1]", **cast)
        self.rpc(370, 10, "AbilityCastsThisRound[1]", Slot_3=4, CastTime_5=0.2)
        self.field(380, 10, "AbilityCastsThisRound", 0, bit_count=16)
        self.rpc(400, 10, "AbilityCastsThisRound[0]", CastTime_5=0.25)
        self.rpc(410, 12, "AbilityCastsThisRound[0]", **cast)
        doc = self.project()
        events = [e for e in doc["events"] if e["kind"] == "ability"]
        self.assertEqual(
            [(e["t"], e["p"], e["slot"]) for e in events], [(250, 1, 5), (250, 1, 5), (350, 1, 4)]
        )
        self.assertEqual(events[-1]["at"], [20, 30, 40])
        self.assertEqual(doc["provenance"]["diagnostics"]["unplacedCast"], 1)

    def test_cast_multiplicity_is_local_to_the_previous_component_array(self):
        def update(t, component, capacity, patches=()):
            for index, props in patches:
                for key, value in props.items():
                    self.field(
                        t, 10, f"AbilityCastsThisRound[{index}].{key}", value, object_net_guid=component
                    )
            self.field(
                t,
                10,
                "AbilityCastsThisRound",
                0,
                object_net_guid=component,
                handle=2,
                compatible_checksum=576266545,
                bit_count=16,
                raw_bits=bytes((capacity * 2, 0)),
            )

        cast = {"Player": "private-host", "Round": 0, "Slot": 5, "CastTime": 0.1, "RoundPhase": 4}
        update(300, 31, 1, [(0, cast)])
        update(305, 32, 1, [(0, cast)])
        update(310, 31, 2, [(1, cast)])
        update(315, 31, 1)
        update(320, 31, 2, [(1, {"CastTime": 0.2})])
        update(325, 31, 0)
        update(330, 31, 1, [(0, cast)])
        update(335, 31, 1, [(1, cast)])
        update(340, 31, 1, [(0, {"CastTime": 0.22})])
        doc = self.project()
        self.assertEqual([e["t"] for e in doc["events"] if e["kind"] == "ability"], [250] * 4)
        self.assertEqual(doc["provenance"]["diagnostics"]["invalidCastArrays"], 1)

    def test_controlled_form_cast_requires_reciprocal_body_state_and_shared_controller_at_the_write(self):
        actors = self.read("actors")
        actors[0]["class_path"] = "/Game/Characters/Rift/Rift_PC"
        actors[1:1] = [
            dict(actors[0], actor_net_guid=30, class_path="/Game/Characters/Rift/Rift_TargetingForm_PC"),
            dict(actors[0], actor_net_guid=2, class_path="/Game/GameModes/Bomb/BombPlayerState"),
        ]
        self.table("actors", actors)
        self.field(100, 30, "Instigator", 10)
        self.field(100, 2, "SpawnedCharacter", 10)
        self.field(100, 10, "PlayerState", 2)
        for t, state, controller in [(300, 8, 90), (400, 2, 10), (500, 2, 90), (600, 2, 90)]:
            self.field(t, 30, "PlayerState", state)
            for guid in (2, 10, 30):
                self.field(t, guid, "Owner", controller)
            if t == 600:
                self.field(t, 2, "SpawnedCharacter", 0)
            self.rpc(
                t,
                30,
                "AbilityCastsThisRound[0]",
                Player="private-host",
                Round=0,
                Slot=5,
                CastTime=(t - 150) / 1000,
                RoundPhase=4,
            )
            self.field(t, 30, "Owner", 0)
        doc = self.project()
        self.assertEqual([e["t"] for e in doc["events"] if e["kind"] == "ability"], [500])
        self.assertEqual(doc["provenance"]["diagnostics"]["unplacedCast"], 3)

    def test_reset_transform_requires_a_body_yaw_only_and_unit_scale(self):
        for t, rotation in [(14, "(0,0,0.5)"), (16, "(0.1,0,0.5)"), (18, "(0,0,2)")]:
            self.rpc(
                t,
                88,
                "MulticastResetForRespawn",
                ShooterCharacter=10,
                Translation="(40,55,1)",
                Scale3D="(1,1,1)",
                **{"249": rotation},
            )
        self.rpc(22, 88, "MulticastReceivePlayerTemporaryDeathEvent", DownedPlayer=2, bRecoversInstantly=True)
        doc = self.project()
        a = doc["tracks"][0]
        self.assertEqual(a["samples"][6:10], [14, 40, 55, 1])
        self.assertTrue(math.isclose(a["samples"][10], 60))
        self.assertIn(14, a["cuts"])
        self.assertEqual(doc["provenance"]["counts"]["respawnPoses"], 1)
        self.assertIn({"t": 22, "p": 1, "temporary": "instant"}, doc["states"])

    def test_reset_boundaries_require_first_same_life_movement(self):
        self.rpc(
            100,
            88,
            "MulticastResetForRespawn",
            ShooterCharacter=10,
            Translation="(315,42,7)",
            Scale3D="(1,1,1)",
            **{"249": "(0,0,0.5)"},
        )
        base, other = self.read("movement")[:2]

        def move(t, x=60, body=10, packet=101):
            return dict(base, time_ms=t, pos_x=x, character_net_guid=body, packet_id=packet)

        for later, expected in [
            ([], None),
            ([move(100, 45)], 45),
            ([move(100, 45, packet=None)], None),
            ([move(100, 45, packet=None), move(125, 320)], 315),
            ([move(580)], 315),
            ([move(581)], None),
            ([move(150, body=20), move(200)], None),
            ([move(100, 35, packet=99), move(150)], 315),
            ([move(120, float("nan")), move(150)], None),
            ([move(150)], "reopened"),
        ]:
            if expected == "reopened":
                rows = self.read("actors")
                rows += [dict(rows[0], event="close", time_ms=110), dict(rows[0], time_ms=120)]
                self.table("actors", sorted(rows, key=lambda row: row["time_ms"]))
                expected = None
            self.table("movement", [move(0, 5), *later])
            doc = self.project()
            track = doc["tracks"][0]
            a = track["samples"]
            self.assertEqual(dict(zip(a[::6], a[1::6], strict=True)).get(100), expected)
            self.assertIn(100, track["gaps" if expected is None else "cuts"])
            self.assertEqual(doc["provenance"]["counts"]["respawnPoses"], int(expected == 315))
        self.table("movement", [other])
        self.assertEqual(self.project()["provenance"]["counts"]["respawnPoses"], 0)

    def test_downed_recovery_requires_the_same_pawn_and_timer(self):
        actors = self.read("actors")
        actors[0]["class_path"] = "/Game/Characters/Grenadier/Grenadier_PC"
        self.table("actors", actors)
        self.rpc(100, 88, "MulticastReceivePlayerTemporaryDeathEvent", DownedPlayer=2)
        self.field(120, 2, "MulticastEndDownedTimer", 0)
        self.rpc(120, 12, "MulticastRecoverWhileDowned", RecoveredByPlayer=8)
        self.field(130, 2, "MulticastEndDownedTimer", 0)
        self.rpc(140, 10, "MulticastRecoverWhileDowned", RecoveredByPlayer=8)
        self.field(150, 2, "MulticastEndDownedTimer", 0)
        self.rpc(150, 10, "MulticastRecoverWhileDowned", RecoveredByPlayer=8)
        changes = [row for row in self.project()["states"] if "temporary" in row]
        self.assertEqual(
            changes, [{"t": 100, "p": 1, "temporary": "down"}, {"t": 150, "p": 1, "temporary": None}]
        )

    def test_overheal_aliases_and_decay_pair_only_matching_components_and_results(self):
        base = list(self.rows)
        for alias in ("OverhealDamageSection", "DamageSection_Vampire_Q_BloodArmor"):
            entries = [
                (300, "HealthDamageSection", 10),
                (301, alias, 10),
                (302, alias, 12),
                (303, "Other", 10),
            ]
            registry = [{"net_guid": n, "path": path, "outer_net_guid": owner} for n, path, owner in entries]
            self.table("net_guids", registry)
            for first in (True, False):
                self.rows = list(base)

                def change(t, component, life, index=0):
                    name = "MulticastNotifyOverhealDecay" if 20 <= t < 50 else "MulticastNotifyHeal"
                    self.field(t, 10, name + ".LifeChangeBySection[0].ChangedComponent", component)
                    self.field(t, 10, f"{name}.LifeChangeBySection[{index}].LifeResult", float(life))

                def temporary():
                    self.rpc(
                        60,
                        10,
                        "MulticastReceivePlayerTemporaryDeathEvent_Base",
                        DownedPlayer=2,
                        bRecoversInstantly=True,
                    )

                change(15, 300, 88)
                change(18, 301, 30)
                change(20, 301, 12)
                change(21, 302, 77)
                change(22, 303, 77)
                change(23, 301, 77, 1)
                change(30, 301, 0)
                self.rpc(50, 10, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=2)
                change(50, 301, 17)
                if first:
                    temporary()
                change(60, 301, 8)
                if not first:
                    temporary()
                doc = self.project()
                rows = [s for s in doc["states"] if s["p"] == 1]
                self.assertEqual(
                    [(s["t"], s["overheal"]) for s in rows if "overheal" in s],
                    [(18, 30), (20, 12), (30, 0), (50, 17), (60, 8)],
                )
                self.assertEqual([s["hp"] for s in rows if "hp" in s], [88])
                self.assertFalse(any("armor" in s for s in rows))
                self.assertIn({"p": 1, "t": 60, "temporary": "instant"}, rows)
                self.assertEqual(doc["provenance"]["counts"]["overheal"], 5)
                self.assertIn({"p": 1, "t": 50, "kind": "revive"}, doc["events"])

    def test_timer_reference_matches_browser_inputs(self):
        path = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "spike-clock.json"
        case = json.loads(path.read_text(encoding="utf-8"))
        self.rows = [r for r in self.rows if r["field_name"] != "TimeRemainingToExplode"]
        for t, fields in case["ticks"]:
            for key, value in fields.items():
                if value is None:
                    self.field(t + 700, 40, key, 0, value_i64=None)
                elif key in ("DefuseProgress", "TimeRemainingToExplode"):
                    self.field(t + 700, 40, key, float(value))
                else:
                    self.field(t + 700, 40, key, value)
        doc = self.project()

        def normalized(rows):
            return sorted(rows, key=lambda e: (e["t"], e["kind"]))

        observed = []
        for event in doc["events"]:
            if event["kind"] not in ("defusing", "progress", "fuse"):
                continue
            observed.append(
                {key: value - 700 if key in ("t", "end") else value for key, value in event.items()}
            )
        self.assertEqual(normalized(observed), normalized(case["events"]))
        self.assertEqual(
            [doc["provenance"]["counts"][k] for k in ("progress", "fuse", "defusing")], [6, 3, 2]
        )

    def test_pre_binding_life_is_scoped_to_the_same_pawn_item_section_and_tick(self):
        path = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "shield-attachment.json"
        base = self.rows[:]
        for sequence, recipient, expected in json.loads(path.read_text(encoding="utf-8")):
            with self.subTest(sequence=sequence, recipient=recipient):
                self.rows = base[:]
                body = 10 if recipient == 1 else 12
                for op in sequence.split():
                    if op == "bind":
                        self.rows.append(binding(1000, body, 130, 13, 1867528214))
                    elif op in ("attach", "empty"):
                        self.rows.append(contents(1000, body, 130, 50 if op == "attach" else 0))
                    elif op.startswith("pawn") or op == "prior":
                        self.rpc(
                            999 if op == "prior" else 1000,
                            10,
                            "MulticastSectionLifeChange",
                            **{
                                "LifeChangeEvents[0].ChangedComponent": 91,
                                "LifeChangeEvents[0].LifeResult": 0.0 if op == "pawn0" else 7.0,
                            },
                        )
                    else:
                        if op != "omit":
                            self.field(
                                1000,
                                50,
                                "MulticastNotifySetLife.NewLife",
                                0.0 if op == "item0" else 9.0,
                                object_net_guid=91,
                            )
                        self.field(1000, 50, "MulticastNotifySetLife.bNewAlive", True, object_net_guid=91)
                changes = [
                    s
                    for s in self.project()["states"]
                    if s["t"] == 1000 and s["p"] == recipient and "armor" in s
                ]
                self.assertEqual(next(s["armorType"] for s in reversed(changes) if "armorType" in s), "Heavy")
                self.assertEqual(changes[-1]["armor"], expected)

    def test_shield_measurement_must_belong_to_the_equipped_opening(self):
        actors = [dict(r, packet_id=r["time_ms"]) for r in self.read("actors")]
        actors.extend(
            [
                dict(actors[7], time_ms=1000, packet_id=1000, event="close"),
                dict(actors[7], time_ms=1000, packet_id=1001),
            ]
        )
        self.table("actors", sorted(actors, key=lambda r: r["time_ms"]))
        base = self.rows[:]
        for packet in (999, 1001):
            self.rows = base[:]
            for key, value in [("ChangedComponent", 91), ("LifeResult", 0.0)]:
                self.field(
                    1000, 10, "MulticastSectionLifeChange.LifeChangeEvents[0]." + key, value, packet_id=packet
                )
            self.rows.extend([binding(1000, 10, 130, 13, 1867528214), contents(1000, 10, 130, 50)])
            observed = [
                s for s in self.project()["states"] if s["t"] == 1000 and s.get("armorType") == "Heavy"
            ]
            self.assertEqual([s["armor"] for s in observed], [0 if packet == 1001 else None])

    def test_named_revived_section_does_not_require_item_wide_uniqueness(self):
        registry, base = self.read("net_guids"), self.rows[:]
        for count in (1, 2):
            self.table("net_guids", registry + [dict(registry[1], net_guid=92)] * (count - 1))
            for conflict in (False, True):
                self.rows = [*base, binding(917, 12, 300, 13, 1867528214), contents(918, 12, 300, 50)]
                self.field(920, 50, "Owner", 10 if conflict else 12)
                self.rpc(1000, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=8)
                self.rpc(
                    1001,
                    12,
                    "MulticastSectionLifeChange",
                    **{"LifeChangeEvents[0].ChangedComponent": 91, "LifeChangeEvents[0].LifeResult": 17.0},
                )
                observed = [s for s in self.project()["states"] if s["t"] == 1001 and "armor" in s]
                self.assertEqual(
                    observed, [] if conflict else [{"t": 1001, "p": 2, "armorType": "Heavy", "armor": 17}]
                )

    def test_revived_shield_needs_a_new_pawn_reading_on_the_same_binding(self):
        self.rows.extend([binding(917, 12, 300, 13, 1867528214), contents(918, 12, 300, 50)])
        self.rpc(1000, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=8)
        for t in (1001, 1004):
            self.field(t, 50, "MulticastNotifySetLife.NewLife", 17.0, object_net_guid=91)
            self.field(t, 50, "MulticastNotifySetLife.bNewAlive", True, object_net_guid=91)
        self.rpc(
            1003,
            12,
            "MulticastSectionLifeChange",
            **{
                "LifeChangeEvents[0].ChangedComponent": 91,
                "LifeChangeEvents[0].LifeResult": 0.0,
            },
        )

        def shield():
            return [r for r in self.project()["states"] if r["p"] == 2 and r["t"] > 1000 and "armor" in r]

        self.assertEqual(
            shield(),
            [
                {"p": 2, "t": 1003, "armorType": "Heavy", "armor": 0},
                {"p": 2, "t": 1004, "armor": 17},
            ],
        )
        self.rows.append(binding(1002, 12, 301, 13, 1867528214))
        self.assertEqual(shield(), [{"p": 2, "t": 1002, "armorType": None, "armor": None}])

    def test_repeated_revival_requires_matching_item_references_for_each_new_measurement(self):
        self.rows.extend([binding(917, 12, 300, 13, 1867528214), contents(918, 12, 300, 50)])
        self.field(920, 50, "Owner", 12)
        self.field(921, 50, "Instigator", 12)
        for t, amount in [(1000, 28.0), (1050, 0.0), (1100, 9.0), (1150, 11.0)]:
            self.rpc(t, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=8)
            self.field(t + 1, 50, "MulticastNotifySetLife.NewLife", amount, object_net_guid=91)
            self.field(t + 1, 50, "MulticastNotifySetLife.bNewAlive", True, object_net_guid=91)
        self.field(1099, 50, "Owner", 0)
        self.field(1148, 50, "Owner", 12)
        self.field(1149, 50, "Instigator", 10)
        changes = [s for s in self.project()["states"] if s["t"] >= 1000 and s.get("armor") is not None]
        self.assertEqual(
            changes,
            [{"p": 2, "t": t, "armorType": "Heavy", "armor": value} for t, value in [(1001, 28), (1051, 0)]],
        )

    def test_revived_shield_uses_owner_and_instigator_at_the_measurement(self):
        self.rows.extend([binding(917, 12, 300, 13, 1867528214), contents(918, 12, 300, 50)])
        for t, earlier, separate in [
            (1000, False, True),
            (1050, False, False),
            (1100, True, True),
            (1150, True, False),
        ]:
            self.field(t - 1, 50, "Owner", 0)
            self.field(t - 1, 50, "Instigator", 0)
            self.rpc(t, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=8)
            for before in (True, False):
                if before == earlier:
                    packet = (29 if earlier else 31) if separate else 30
                    for key in ("Owner", "Instigator"):
                        self.field(t + 1, 50, key, 12, packet_id=packet)
                else:
                    for key, value in [("NewLife", 17.0), ("bNewAlive", True)]:
                        self.field(
                            t + 1,
                            50,
                            "MulticastNotifySetLife." + key,
                            value,
                            packet_id=30,
                            object_net_guid=91,
                        )
            self.field(t + 1, 50, "Owner", 0, packet_id=32)
        self.assertEqual(
            [
                (s["t"], s["armor"])
                for s in self.project()["states"]
                if s["t"] >= 1000 and s.get("armor") is not None
            ],
            [(1101, 17), (1151, 17)],
        )

    def test_registry_binds_ammunition_and_same_tick_shield_life(self):
        registry = self.read("net_guids")
        for n, name, owner in [
            (100, "MagazineAmmo", 21),
            (101, "ReserveAmmo", 21),
            (102, "EquippableStateMachine", 21),
            (103, "ReloadState", 21),
            (104, "InventoryComponent", 10),
            (105, "MagazineAmmo", 88),
        ]:
            registry.append({"net_guid": n, "path": name, "outer_net_guid": owner})
        self.table("net_guids", registry)
        self.field(50, 21, "Owner", 10)
        self.field(51, 10, "NewCurrentEquippable", 21, object_net_guid=104)
        self.field(52, 21, "AuthResourceAmount", 7, object_net_guid=100, compatible_checksum=None)
        self.field(53, 21, "AuthResourceAmount", 42, object_net_guid=101)
        self.field(54, 21, "CurrentState", 103, object_net_guid=102, compatible_checksum=None)
        self.field(55, 88, "CurrentState", 7, compatible_checksum=1)
        self.field(56, 21, "Owner", 0)
        self.field(
            55,
            21,
            "AuthResourceAmount",
            5,
            object_net_guid=100,
            compatible_checksum=None,
            group_path="/Script/ShooterGame.AmmoComponent",
        )
        self.field(55, 21, "AuthResourceAmount", 4, object_net_guid=100, compatible_checksum=1)
        self.field(55, 21, "AuthResourceAmount", 3, object_net_guid=105)
        self.rows.append(binding(917, 12, 300, 13, 1867528214))
        self.field(918, 50, "MulticastNotifySetLife.NewLife", 25.0, object_net_guid=91)
        self.field(918, 50, "MulticastNotifySetLife.bNewAlive", True, object_net_guid=91)
        self.rows.append(contents(918, 12, 300, 50))
        doc = self.project()
        rows = {r["t"]: r for r in doc["states"]}
        self.assertEqual([rows[54][k] for k in ("magazineAmmo", "reserveAmmo", "reloading")], [7, 42, True])
        self.assertIsNone(rows[56]["magazineAmmo"])
        self.assertNotIn(55, rows)
        self.assertEqual(rows[918]["armor"], 25)
        self.assertEqual(rows[918]["armorType"], "Heavy")
        self.assertEqual(doc["provenance"]["diagnostics"]["unverifiedFieldLayout"], 3)

    def test_replicated_motion_stops_at_close_and_typed_defuse_requires_a_start(self):
        self.field(515, 33, "ReplicatedMovement", '{"location":{"x":1,"y":2,"z":3}}')
        self.field(705, 33, "ReplicatedMovement", '{"location":[44,55,6]}')
        for t, name, v in [
            (903, "CurrentDefuser", 12),
            (910, "BombDefuseState", 1),
            (910, "CurrentDefuser", 10),
            (950, "CurrentDefuseSection", 1),
            (960, "CurrentDefuser", 0),
            (970, "BombDefuseState", 0),
            (980, "CurrentDefuser", 12),
            (980, "BombDefuseState", 1),
            (1090, "BombDefuseState", 2),
        ]:
            self.field(t, 40, name, v)
        doc = self.project()
        smokes = [e for e in doc["events"] if e["kind"] == "smoke"]
        self.assertEqual(smokes[0]["motion"], [515, 1, 2, 3])
        self.assertNotIn("motion", smokes[1])
        attempts = [e for e in doc["events"] if e["kind"] == "defusing"]
        self.assertEqual(
            [(e["p"], e["t"], e["end"], e["outcome"], e.get("section")) for e in attempts],
            [(1, 910, 970, "cancelled", None), (2, 980, 1090, "completed", 1)],
        )

    def test_defuser_prefers_the_first_supported_reference(self):
        for t, who in [(900, 99), (1000, 0), (1100, 10)]:
            self.field(t, 40, "CurrentDefuser", who)
            self.field(t, 40, "BombDefuseState", 1)
            self.field(t + 20, 40, "CurrentDefuser", 12)
            self.field(t + 30, 40, "BombDefuseState", 0)
        attempts = [e for e in self.project()["events"] if e["kind"] == "defusing"]
        self.assertEqual(
            [(e["t"], e["end"], e.get("p")) for e in attempts],
            [(900, 930, 2), (1000, 1030, 2), (1100, 1130, 1)],
        )

    def test_restarts_require_one_operator_matching_calls_and_a_progress_write(self):
        def pair(t, who, component=91):
            self.field(t, 88, "BombDefuseStopRPC", 0, object_net_guid=91)
            self.field(t, 88, "BombDefuseStartRPC.Defuser", who, object_net_guid=component)
            self.field(t, 40, "DefuseProgress", 0)

        pair(850, 10)
        self.field(900, 40, "CurrentDefuser", 10, packet_id=899)
        self.field(900, 40, "BombDefuseState", 1)
        self.field(910, 40, "BombDefuseState", 0)
        self.field(920, 40, "CurrentDefuser", 10)
        self.field(920, 40, "CurrentDefuser", 0)
        self.field(920, 40, "BombDefuseState", 1)
        self.field(930, 40, "CurrentDefuser", 12)
        pair(940, 10)
        pair(950, 12, 92)
        pair(960, 12)
        self.field(970, 40, "BombDefuseState", 0)
        self.field(980, 40, "BombDefuseState", 1)
        self.field(990, 40, "BombDefuseState", 2)
        self.field(990, 40, "CurrentDefuser", 10)
        attempts = [e for e in self.project()["events"] if e["kind"] == "defusing"]
        self.assertEqual(
            [(e["t"], e["end"], e.get("p"), e["outcome"]) for e in attempts],
            [
                (900, 910, None, "cancelled"),
                (920, 960, 2, "cancelled"),
                (960, 970, 2, "cancelled"),
                (980, 990, 1, "completed"),
            ],
        )

    def test_timer_lifetime_and_snapshot_clears(self):
        actors = self.read("actors")
        for row in actors:
            row["packet_id"] = row["time_ms"]
        actors.append(dict(actors[6], event="close", time_ms=900, packet_id=900))
        actors.append(dict(actors[6], actor_net_guid=41, time_ms=2310, packet_id=2310))
        self.table("actors", actors)
        events = self.read("events")
        events.append(dict(events[2], time1=2300))
        self.table("events", events)
        self.field(900, 40, "TimeRemainingToExplode", 9, packet_id=899)
        self.field(900, 40, "TimeRemainingToExplode", 8)
        self.field(2320, 41, "TimeRemainingToExplode", 10)
        self.field(2330, 40, "TimeRemainingToExplode", 2)
        self.field(2330, 40, "PlantedAtSite", 1)
        self.field(2330, 40, "CurrentDefuseSection", 1)
        self.field(2330, 40, "BombDefuseState", 1)
        self.field(2340, 41, "CurrentDefuseSection", 1)
        self.field(2350, 41, "CurrentDefuseSection", 0)
        self.field(2360, 41, "BombDefuseState", 1)
        self.field(2370, 41, "DefuseProgress", 0)
        self.field(2380, 41, "DefuseProgress", float("nan"))
        self.field(2380, 41, "TimeRemainingToExplode", 1, compatible_checksum=1)
        self.field(2390, 41, "CurrentDefuseSection", 1, compatible_checksum=1)
        evidence = self.project()["events"]
        self.assertEqual([e["seconds"] for e in evidence if e["kind"] == "fuse"], [45, 9, 10, None])
        self.assertEqual([e["t"] for e in evidence if e["kind"] == "defusing"], [2360])
        self.assertEqual([e["section"] for e in evidence if "section" in e], [1, 0, None])
        self.assertEqual(
            [e["seconds"] for e in evidence if e["kind"] == "progress" and "seconds" in e], [0, None]
        )
        self.assertEqual([e.get("site") for e in evidence if e["kind"] == "plant"], ["B", None])

    def test_timer_packet_order_survives_same_tick_reopen_and_preplant_opening(self):
        actors = [dict(row, packet_id=row["time_ms"]) for row in self.read("actors")]
        for packet in (900, 901, 902, 903):
            actors.append(
                dict(actors[6], event="open" if packet % 2 else "close", time_ms=900, packet_id=packet)
            )
        actors.append(dict(actors[6], actor_net_guid=41, time_ms=2299, packet_id=2299))
        actors.append(dict(actors[6], actor_net_guid=41, time_ms=2310, packet_id=2310, event="close"))
        self.table("actors", sorted(actors, key=lambda row: row["time_ms"]))
        events = self.read("events")
        self.table("events", [*events, dict(events[2], time1=2300)])
        for packet in range(899, 904):
            self.field(900, 40, "TimeRemainingToExplode", 906 - packet, packet_id=packet)
        self.field(2300, 41, "TimeRemainingToExplode", 45)
        self.field(2320, 40, "TimeRemainingToExplode", 2)
        ticks = [e["seconds"] for e in self.project()["events"] if e["kind"] == "fuse"]
        self.assertEqual(ticks, [45, 7, 5, 3, 45])

    def test_mismatched_credit_needs_single_damage_and_counter_increase(self):
        for clock, duplicate, expected in [(108, False, 1), (109, False, 2), (108, True, 2)]:
            kill = {"kind": "kill", "t": 100, "p": 2, "target": 2}
            hit = {"kind": "damage", "t": 108, "p": 1, "target": 2, "lethal": True, "weapon": "Fall damage"}
            match_hits([{"start": 0}], [kill, hit] + ([hit] if duplicate else []), Counter(), {(1, clock): 1})
            self.assertEqual(kill["p"], expected)
            self.assertEqual(kill.get("weapon"), "Fall damage" if expected == 1 else None)

    def test_measured_credit_is_consumed_once(self):
        def credits(delta, first=2, second=3):
            kills = [
                {"t": 500, "kind": "kill", "p": p, "target": v} for p, v in ((first, 2), (second, second))
            ]
            hits = [{"t": 510, "kind": "damage", "p": 1, "target": p, "lethal": True} for p in (2, 3)]
            match_hits([{"start": 0}], kills + hits, Counter(), {(1, 510): delta})
            return [event["p"] for event in kills]

        self.assertEqual(credits(1), [2, 3])
        self.assertEqual(credits(2), [1, 1])
        self.assertEqual(credits(1, 1), [1, 3])
        self.assertEqual(credits(2, 1), [1, 1])
        self.assertEqual(credits(2, 2, 2), [2, 2])

    def test_positive_counter_needs_a_known_baseline(self):
        self.rows = [row for row in self.rows if row["time_ms"] != 591]
        rows = self.read("events")
        rows[1]["word0"] = 12
        self.table("events", rows)
        self.rpc(
            608,
            12,
            "MulticastNotifyDamage_Base",
            DamageDealt=60,
            DamagerPlayerState=2,
            bDamageKilledTarget=True,
        )
        self.field(608, 2, "AggregateKills", 1)

        def credit():
            return next(e["p"] for e in self.project()["events"] if e["kind"] == "kill")

        self.assertEqual(credit(), 2)
        self.field(500, 2, "AggregateKills", 0)
        self.assertEqual(credit(), 1)

    def test_sparse_damage_keeps_physical_call_boundaries(self):
        self.rows[0]["channel_index"] = 0
        group = "/Script/ShooterGame.DamageableComponent_ClassNetCache"
        call = "MulticastNotifyDamage_Point."
        for t in range(300, 305):

            def param(key, value, channel=1, path=group, t=t):
                self.field(t, 12, call + key, value, group_path=path, channel_index=channel)

            param("DamagerPlayerState", 2)
            param("DamageDealt", 20)
            if t == 300:
                param("UnusedParameter", 5)
            if t == 301:
                self.field(t, 12, "Unrelated", 9)
            if t == 304:
                param("DamageDealt", 10)
            param("bDamageKilledTarget", True, 2 if t == 302 else 1, "Wrong" if t == 303 else group)
        hits = [
            (e["amount"], e.get("p"), e.get("lethal"))
            for e in self.project()["events"]
            if e["kind"] == "damage" and e["t"] < 305
        ]
        self.assertEqual(hits, [(20, 1, True), *[(20, 1, None)] * 4, (10, None, True)])

    def test_equipped_ability_uses_physical_order_within_the_tick(self):
        rows = self.read("actors")
        for actor, name in [(30, "Q"), (31, "C")]:
            rows.append(
                dict(
                    rows[0],
                    actor_net_guid=actor,
                    class_path=f"/Characters/Hunter/Ability_{name}/Ability_Hunter_{name}",
                )
            )
        self.table("actors", rows)
        self.rows.append(binding(11, 10, 130, 5, 2867073273))
        self.rows.append(contents(12, 10, 130, 30))
        self.field(13, 10, "NewCurrentEquippable", 30)
        self.rows.append(contents(13, 10, 130, 0))
        self.field(14, 10, "NewCurrentEquippable", 31)
        self.rows.append(contents(14, 10, 130, 31))
        self.rows.append(contents(15, 10, 130, 30))
        self.field(15, 10, "NewCurrentEquippable", 30)
        self.assertEqual(
            [s.get("equippedSlot") for s in self.project()["states"] if "weapon" in s and s["t"] <= 15],
            [3, None, 3],
        )

    def test_ammo_requires_fresh_equip_after_verified_return(self):
        registry = self.read("net_guids")
        for n, name, owner in [(100, "MagazineAmmo", 21), (101, "InventoryComponent", 12)]:
            registry.append({"net_guid": n, "path": name, "outer_net_guid": owner})
        self.table("net_guids", registry)
        self.field(50, 21, "Owner", 12)
        self.field(51, 12, "NewCurrentEquippable", 21, object_net_guid=101)
        self.field(52, 21, "AuthResourceAmount", 10, object_net_guid=100)
        self.rpc(700, 12, "MulticastReceivePlayerResurrectEvent", ResurrectedPlayer=8)
        self.field(710, 21, "AuthResourceAmount", 9, object_net_guid=100)
        self.field(800, 12, "NewCurrentEquippable", 21, object_net_guid=101)
        self.field(2200, 21, "AuthResourceAmount", 8, object_net_guid=100)
        rows = [r for r in self.project()["states"] if r["p"] == 2 and "magazineAmmo" in r]
        self.assertEqual([(r["t"], r["magazineAmmo"]) for r in rows], [(52, 10), (800, 9), (2200, 8)])

    def test_omitted_site_needs_adjacent_rows_on_one_packet_channel_and_component(self):
        self.rows = [r for r in self.rows if not r["field_name"].startswith("BombPlantedRPC")]
        self.rows[0]["channel_index"] = None
        base = list(self.rows)
        self.field(801, 88, "BombPlantedRPC.PlantLocation", "(1,2,3)", object_net_guid=70, channel_index=5)
        self.field(801, 88, "BombPlantedRPC.BombPlanter", 10, object_net_guid=70, channel_index=5)
        loc, who = self.rows[-2:]

        def site(*rows):
            self.rows = [*base, *rows]
            return next(e.get("site") for e in self.project()["events"] if e["kind"] == "plant")

        self.assertEqual(site(loc, who), "A")
        for rows in [
            (loc,),
            (who,),
            (who, loc),
            (loc, dict(who, channel_index=6)),
            (loc, dict(who, packet_id=802)),
            (loc, dict(who, field_name="Unrelated"), who),
            (loc, who, dict(who, field_name="BombPlantedRPC")),
        ]:
            self.assertIsNone(site(*rows))
        self.assertEqual(
            site(
                dict(
                    who,
                    field_name="PlantedAtSite",
                    actor_net_guid=40,
                    object_net_guid=None,
                    compatible_checksum=None,
                    value_i64=1,
                )
            ),
            "B",
        )

    def test_final_plant_and_phase_use_last_tick_only_in_final_round(self):
        rows = self.read("events")
        rows[-1].update(group="spikePlanted", time1=9999)
        self.table("events", rows)
        self.rpc(9999, 88, "BombPlantedRPC", PlantLocation="(40,50,1)", BombPlanter=12, PlantSite=2)
        self.rpc(9999, 88, "MulticastSetPhase", NewPhase=5)
        doc = self.project()
        self.assertEqual(doc["rounds"][-1]["end"], 9999)
        self.assertEqual(doc["rounds"][-1]["post"], 9999)
        self.assertEqual(
            doc["events"][-1], {"kind": "plant", "t": 9999, "p": 2, "site": "C", "at": [40, 50, 1]}
        )
