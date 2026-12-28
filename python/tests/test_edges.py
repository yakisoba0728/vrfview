import json
import math
from collections import Counter

from fixtures import ExportCase, binding, contents, extractor
from vrfview_bridge import pack
from vrfview_bridge.firearms import firearm_states
from vrfview_bridge.inventory import Inventory, _resets
from vrfview_bridge.lifetimes import ActorClasses, path_at
from vrfview_bridge.observations import weapon
from vrfview_bridge.rounds import Cast
from vrfview_bridge.source import CLASSES, Export, public
from vrfview_bridge.vitals import ShieldReadings, armor_changes


class ProjectionTests(ExportCase):
    def test_mode_and_training_levels_require_the_registered_root(self):
        for level in CLASSES["mapLevels"]:
            url = "/Game/Maps/" + level
            name = level.rsplit("/", 1)[1]
            with self.subTest(level=level):
                _, matched = public({"level_names_and_times": [{"name": url.lower()}]})
                self.assertEqual(matched, {"name": name, "url": url})
                _, other = public({"level_names_and_times": [{"name": "/Game/Maps/Other/" + name}]})
                self.assertEqual(other, {"name": "Unknown map"})

    def test_automatic_map_fit_requires_a_single_played_level(self):
        levels = self.manifest["level_names_and_times"] = [
            {"name": "/Game/Maps/Menu/MainMenu", "time_ms": 0},
            {"name": "/Game/Maps/Duality/Duality", "time_ms": 10},
            {"name": "/game/maps/duality/duality", "time_ms": 100},
        ]
        self.save_manifest()
        self.assertEqual(pack(self.root)["map"], {"name": "Duality", "url": levels[1]["name"]})
        levels.append({"name": "/Game/Maps/Triad/Triad", "time_ms": 2100})
        self.save_manifest()
        doc = pack(self.root)
        self.assertEqual(doc["map"], {"name": "Unknown map"})
        self.assertEqual(doc["provenance"]["diagnostics"]["multipleMaps"], 2)

    def test_unverified_death_payloads_retain_only_the_marker(self):
        valid = {
            "group": "characterDeath",
            "time1": 600,
            "time2": 600,
            "word0": 10,
            "word1": 12,
            "payload_tag": 8,
            "payload_name": "EReplayEventGroup::CharacterDeath",
            "payload_seconds": 0.6,
        }
        for changed in (
            {"time2": 601},
            {"payload_tag": 7},
            {"payload_name": None},
            {"payload_name": "wrong"},
            {"payload_seconds": 0.602},
            {"word1": None},
            {},
        ):
            self.table("events", [dict(valid, **changed)])
            doc = pack(self.root)
            (kill,) = [e for e in doc["events"] if e["kind"] == "kill"]
            self.assertEqual((kill.get("p"), kill.get("target")), (None, None) if changed else (1, 2))
            self.assertEqual(doc["provenance"]["layers"]["kill"], "partial" if changed else "present")
            self.assertEqual(doc["provenance"]["counts"]["identifiedDeaths"], int(not changed))
            self.assertEqual(
                doc["provenance"]["diagnostics"].get("unverifiedEventLayout", 0), int(bool(changed))
            )

    def test_cast_clocks_stay_inside_their_phase_and_round_absolute_milliseconds_to_even(self):
        diag = Counter()

        def project(phase, clock, live=1000, seen=9000):
            return Cast(1, 0, 4, clock, phase, None, seen).time((0, 9001, 200, live, 5000), diag)

        self.assertEqual([project(2, v) for v in (0.199, 0.2, 0.201, 0.5)], [199, None, None, None])
        self.assertEqual([project(3, v) for v in (0.799, 0.8, 0.801)], [999, None, None])
        self.assertEqual([project(4, v) for v in (3.999, 4, 4.001)], [4999, None, None])
        self.assertEqual([project(5, v) for v in (3.98, 4, 8, 8.001)], [8980, None, 9000, None])
        self.assertEqual([project(4, 0.0625, t) for t in (1000, 1001)], [1062, 1064])
        self.assertEqual([project(4, 0.1, seen=t) for t in (1049, 1050)], [None, 1100])
        self.assertEqual(diag["ambiguousCastClock"], 1)

    def test_conflicting_rounds_withhold_identity_and_a_missing_round_log_preserves_early_events(self):
        starts = [(100, 0), (100, 0), (500, 3), (1000, 2), (1000, 4), (1500, 3)]
        self.table("events", [{"group": "roundStarted", "time1": t, "word0": n} for t, n in starts])
        doc = pack(self.root)
        self.assertEqual(
            [(r["start"], r.get("sourceNumber")) for r in doc["rounds"]],
            [(100, 0), (500, None), (1000, None), (1500, None)],
        )
        diag = doc["provenance"]["diagnostics"]
        self.assertEqual((diag["duplicateBoundaries"], diag["ambiguousRounds"]), (1, 3))
        self.table("events", [{"group": "spikePlanted", "time1": 2}])
        doc = pack(self.root)
        self.assertEqual(doc["rounds"][0]["start"], 0)
        self.assertIn(2, [e["t"] for e in doc["events"] if e["kind"] == "plant"])

    def test_no_cross_round_damage_and_no_phantom_rounds(self):
        self.table(
            "events",
            [
                {"group": "roundStarted", "time1": 10, "word0": 1, "word1": None},
                {"group": "roundStarted", "time1": 595, "word0": 2, "word1": None},
                {"group": "characterDeath", "time1": 600, "word0": 10, "word1": 12},
            ],
        )
        doc = pack(self.root)
        self.assertEqual(len(doc["rounds"]), 2)
        self.assertNotIn("winner", doc["rounds"][0])
        self.assertNotIn("weapon", next(e for e in doc["events"] if e["kind"] == "kill"))
        self.assertNotIn("post", doc["rounds"][1])  # an out-of-order phase is not a valid post

    def test_reset_boundaries_include_setup_and_verified_casts_keep_multiplicity(self):
        fields = self.read("fields")
        for t, code in ((4, 2), (11, 3), (2000, 2)):
            fields.append(dict(fields[0], time_ms=t, field_name="MulticastSetPhase.NewPhase", value_i64=code))
        self.table("fields", sorted(fields, key=lambda r: r["time_ms"]))

        def cast(phase, clock, body=10):
            return {
                "source_player_state_net_guid": 2,
                "source_character_net_guid": body,
                "first_seen_ms": 1940,
                "first_round_phase": phase,
                "values": {"round": 0, "slot": 5, "cast_time": clock, "cast_location": [10, 20, 30]},
            }

        extractor(
            self.root,
            "ability_resources",
            {
                "casts.ndjson": [
                    cast(2, 0.005),
                    cast(3, 0.050),
                    cast(4, 0.100),
                    cast(4, 0.100),
                    cast(5, 1.7),
                    cast(5, 0.010),
                    cast(4, 1, 12),
                    cast(3, 1),
                ]
            },
        )
        extractor(
            self.root,
            "lives",
            {
                "calls.ndjson": [
                    {
                        "status": "decoded",
                        "time_ms": 1000,
                        "function": "MulticastReceivePlayerResurrectEvent",
                        "target": {"player_state_net_guid": 8, "character_net_guid": 12},
                        "caster": {"player_state_net_guid": 2},
                    }
                ]
            },
        )
        doc = pack(self.root, tools=self.root)
        self.assertEqual([r["start"] for r in doc["rounds"]], [4, 2000])
        self.assertEqual(
            [e["t"] for e in doc["events"] if e["kind"] == "ability"], [9, 61, 250, 250, 1810, 1850]
        )
        self.assertEqual(doc["provenance"]["diagnostics"]["unplacedCast"], 2)
        revive = next(e for e in doc["events"] if e["kind"] == "revive")
        self.assertEqual(revive, {"kind": "revive", "t": 1000, "p": 2, "caster": 1})

    def test_mismatched_reported_revival_binding_keeps_anonymous_timestamp(self):
        extractor(
            self.root,
            "lives",
            {
                "calls.ndjson": [
                    {
                        "status": "decoded",
                        "time_ms": 1000,
                        "function": "MulticastReceivePlayerResurrectEvent",
                        "target": {"player_state_net_guid": 2, "character_net_guid": 12},
                        "caster": {"player_state_net_guid": 8},
                    }
                ]
            },
        )
        data = pack(self.root, tools=self.root)
        self.assertEqual(
            [e for e in data["events"] if e["kind"] == "revive"], [{"kind": "revive", "t": 1000}]
        )
        self.assertEqual(data["provenance"]["diagnostics"]["unknownRevive"], 1)
        self.assertEqual(data["provenance"]["layers"]["revive"], "partial")

    def test_reported_life_transitions_keep_adjacent_movement_before_sampling(self):
        point = self.read("movement")[1]
        times = [930, 941, 951, 956, 960, 965, 970, 990, 995, 999, 1000, 1005, 1010]
        self.table("movement", [dict(point, time_ms=t, pos_x=float(t)) for t in times])
        call = {"status": "decoded", "target": {"player_state_net_guid": 8, "character_net_guid": 12}}
        extractor(
            self.root,
            "lives",
            {
                "calls.ndjson": [
                    dict(
                        call,
                        time_ms=955,
                        function="MulticastReceivePlayerTemporaryDeathEvent_Point",
                        recovers_instantly=True,
                    ),
                    dict(call, time_ms=1000, function="MulticastReceivePlayerResurrectEvent"),
                ]
            },
        )
        doc = pack(self.root, tools=self.root, hz=12)
        self.assertEqual(doc["tracks"][0]["samples"][::6], [930, 951, 956, 999, 1000, 1010])
        self.assertEqual([e["t"] for e in doc["events"] if e["kind"] == "revive"], [1000])
        self.assertEqual([s["t"] for s in doc["states"] if s.get("temporary") == "instant"], [955])

    def test_duration_and_timestamps_are_valid_json_with_optional_bad_inputs(self):
        self.manifest["duration_ms"] = math.inf
        self.save_manifest()
        events = self.read("events")
        self.table("events", [dict(events[0], time1=-1), *events, dict(events[-1], time1=None)])
        fields = self.read("fields")
        fields.append(dict(fields[0], time_ms=-1))
        self.table("fields", fields)
        doc = pack(self.root)
        json.dumps(doc, allow_nan=False)
        self.assertEqual(doc["rounds"][0]["start"], 10)
        self.assertTrue(all(e["t"] >= 0 for e in doc["states"]))
        self.assertGreaterEqual(doc["provenance"]["diagnostics"]["invalidTime"], 3)

    def test_movement_orders_corrections_by_source_and_rejects_invalid_samples(self):
        point = self.read("movement")[0]
        self.table(
            "movement",
            [
                dict(point, character_net_guid=20, time_ms=50.0, pos_x=33.0),
                dict(point, character_net_guid=10, time_ms=50.0, pos_x=99.0),
                dict(point, time_ms=51.7),
                dict(point, time_ms=52.0, pos_x=1e40),
                dict(point, time_ms=53.0, pos_z=None),
                dict(point, time_ms=54.0, yaw=1e60),
            ],
        )
        doc = pack(self.root, hz=0)
        self.assertEqual(doc["tracks"][0]["samples"], [50, 99, 18, 1.25, 359, 1.625])

    def test_sampling_keeps_transitions_and_splits_summons_from_player_tracks(self):
        base = self.read("movement")[0]
        self.table(
            "movement",
            [
                dict(base, character_net_guid=body, time_ms=t, pos_x=float(x))
                for body, t, x in [
                    (10, 10, 5),
                    (10, 12, 8),
                    (10, 13, 9),
                    (10, 14, 2200),
                    (10, 15, 2201),
                    (10, 16, 2202),
                    (10, 17, 2203),
                    (20, 18, 2204),
                    (20, 19, 2205),
                    (40, 17, 500),
                    (50, 17, 300),
                ]
            ],
        )
        source = Export(self.root)
        summons = {40: []}
        (track,) = source.tracks({10: 1, 20: 1}, 12, boundaries=[16], summons=summons)
        self.assertEqual(track["samples"][::6], [10, 13, 14, 15, 16, 17, 18, 19])
        self.assertEqual(track["cuts"], [18])
        self.assertEqual(summons[40], [[17, 500, 18, 1.25]])
        self.assertEqual(source.diag["unknownPawn"], 1)

    def test_verified_respawn_pose_breaks_interpolation_before_matching_movement(self):
        resets = {1: [{"time_ms": 18, "at": [111, 12, 13], "yaw": 90, "body": 10}]}
        track = Export(self.root).tracks({10: 1}, 12, resets=resets)[0]
        self.assertEqual(track["cuts"], [18])
        i = track["samples"][::6].index(18) * 6
        self.assertEqual(track["samples"][i : i + 6], [18, 111, 12, 13, 90, 0])

    def test_old_roster_uses_all_nonconflicting_spawn_claims(self):
        fields = self.read("fields")
        claims = [
            dict(
                fields[0],
                field_name="SpawnedCharacter",
                compatible_checksum=1413303948,
                actor_net_guid=s,
                value_i64=v,
            )
            for s, v in [(8, 10), (2, 77)]
        ]
        invalid = dict(claims[1], actor_net_guid=8, compatible_checksum=1)
        self.table("fields", [*fields, *claims, invalid])
        doc = pack(self.root, hz=0)
        self.assertEqual(doc["provenance"]["diagnostics"]["ambiguousPawns"], 1)
        self.assertEqual(doc["provenance"]["diagnostics"]["unverifiedFieldLayout"], 1)
        self.assertEqual(doc["tracks"][0]["samples"][::6], [800, 1901])
        self.assertNotIn("p", next(e for e in doc["events"] if e["kind"] == "kill"))

    def test_unusable_optional_views_fall_back_to_direct_rows(self):
        for kind in ("active_effects", "firing", "rounds", "spike_interactions"):
            (self.root / f"extract_{kind}.py").write_text("pass\n", encoding="utf-8")
        doc = pack(self.root, tools=self.root)
        self.assertEqual(doc["provenance"]["counts"]["shot"], 1)
        self.assertEqual(doc["provenance"]["counts"]["smoke"], 2)
        self.assertEqual(doc["provenance"]["extractors"]["rounds"]["status"], "invalid")

    def test_reject_bad_views_without_publishing_partial_rows(self):
        (self.root / "extract_rounds.py").write_text(
            "import sys, pyarrow as pa, pyarrow.parquet as pq\n"
            "pq.write_table(pa.table({'round_number':[0], 'buy_end_ms':[9999]}),sys.argv[-1])\n",
            encoding="utf-8",
        )
        shot = {"time_ms": 77, "firing": {"character_net_guid": 10, "weapon_class": None}}
        extractor(self.root, "firing", {"shots.ndjson": [shot, {}]})
        extractor(self.root, "armor", {"ownership.ndjson": []})
        (self.root / "extract_spike_interactions.py").write_text(
            "import sys\nfrom pathlib import Path\nPath(sys.argv[-1]).write_text('{\"schema_version\":true}')\n",
            encoding="utf-8",
        )
        doc = pack(self.root, tools=self.root)
        self.assertEqual(doc["rounds"][0]["live"], 150)
        self.assertEqual(doc["provenance"]["counts"]["shot"], 1)
        self.assertNotIn(77, [e["t"] for e in doc["events"] if e["kind"] == "shot"])
        reports = doc["provenance"]["extractors"]
        self.assertEqual(reports["firing"]["status"], "invalid")
        self.assertEqual(reports["spike_interactions"]["status"], "unsupported")
        self.assertEqual(reports["armor"]["status"], "requires checkpoints")
        self.assertEqual(reports["lives"]["status"], "missing")

    def test_anonymous_metadata_filters_numeric_aliases_and_untrusted_versions(self):
        manifest, _ = public(
            {
                "quality": {"data": {"user_puuid": 1, "account_guid": 2, "match_uuid": 3, "total": 4}},
                "duration_ms": 10**450,
            }
        )
        self.assertEqual(manifest["quality"], {})
        self.assertNotIn("duration_ms", manifest)
        self.assertNotIn("private-", json.dumps(pack(self.root, version="private-build-path")))

    def test_phase_fallback_zero_timestamp_surrender_and_overtime_side_swaps(self):
        self.table("events", [{"time1": 100 * i, "group": "roundStarted", "word0": i} for i in range(27)])
        rows = self.read("fields")

        def phase(t, n):
            return dict(rows[0], time_ms=t, field_name="MulticastSetPhase.NewPhase", value_i64=n)

        fields = [phase(0, 4), phase(50, 5)]
        for i in range(28):
            attack = "Red" if i < 12 or i in (24, 26) else "Blue"
            for col, val in (
                ("RoundNumber", i),
                ("RoundResult", "surrendered" if i >= 26 else "elimination"),
                ("WinningTeam", attack),
                ("WinningTeamRole", "attacker"),
            ):
                fields.append(
                    dict(
                        rows[0],
                        time_ms=100 * i + 80,
                        field_name=f"RoundResults[{i}].{col}",
                        value_str=val if isinstance(val, str) else None,
                        value_i64=val if isinstance(val, int) else None,
                    )
                )
        self.table("fields", fields)
        doc = pack(self.root)
        self.assertEqual(len(doc["rounds"]), 27)
        self.assertTrue(doc["rounds"][-1]["scoreAward"])
        self.assertFalse(doc["rounds"][-1]["hasPlayedResult"])
        self.assertEqual(doc["rounds"][-1]["winner"], "Red")
        self.assertEqual([r["attack"] for r in doc["rounds"][24:]], ["Red", "Blue", "Red"])
        self.assertEqual(doc["rounds"][0]["live"], 0)
        self.assertEqual(doc["provenance"]["counts"]["kill"], 0)
        self.assertEqual(doc["provenance"]["layers"]["kill"], "empty")

    def test_no_unobserved_awards_on_remake_or_missing_teams(self):
        (self.root / "events.parquet").unlink()
        self.table(
            "fields", [dict(self.read("fields")[0], field_name="MulticastSetPhase.NewPhase", value_i64=3)]
        )
        self.manifest["players"].append({"actor_net_guid": 55})
        self.save_manifest()
        doc = pack(self.root)
        self.assertEqual(len(doc["rounds"]), 1)
        self.assertNotIn("winner", doc["rounds"][0])
        self.assertEqual(len(doc["players"]), 3)
        self.assertEqual(len(doc["tracks"]), 2)
        self.assertEqual(doc["provenance"]["layers"]["movement"], "partial")

    def test_armor_section_reassignment_and_opaque_items(self):
        def transfer(t, section, name):
            return {"time_ms": t, "section_net_guid": section, "item_class": name, "character_net_guid": 10}

        changes = list(
            armor_changes(
                [
                    transfer(10, 1, "LightArmorItem"),
                    transfer(12, 2, "HeavyArmorItem"),
                    transfer(13, 1, "LightArmorItem"),
                    {"time_ms": 14, "section_net_guid": 1, "life": 16},
                    transfer(15, 3, "UnknownItem"),
                ],
                {10: 1},
                Counter(),
            )
        )
        self.assertEqual(changes[-3]["armorType"], "Light")
        self.assertEqual(changes[-2]["armor"], 16)
        self.assertIsNone(changes[-1]["armorType"])
        self.assertIsNone(changes[-1]["armor"])

    def test_direct_ability_classes_are_matched_conservatively(self):
        self.assertEqual(
            weapon("/Game/Characters/Deadeye/S0/Ability_Q/Gun/Gun_Deadeye_Q_Pistol.Gun_Deadeye_Q_Pistol_C"),
            "Headhunter",
        )
        self.assertEqual(
            weapon(
                "/Game/Characters/Clay/S0/Ability_4/Ability_Clay_4_ClusterGrenade.Ability_Clay_4_ClusterGrenade_C"
            ),
            "Paint Shells",
        )
        self.assertEqual(
            weapon(
                "/Game/Characters/Deadeye/Ability_X/Gun_Deadeye_X_Giantslayer_Prototype_FIreRatePrototype"
            ),
            "Tour de Force",
        )
        self.assertIsNone(weapon("/Game/Characters/Clay/S0/Ability_4/Unverified"))
        self.assertIsNone(weapon("/Game/Equippables/Bomb/Bomb_Defuser.Bomb_Defuser_C"))

    def test_regen_reserve_belongs_to_a_single_item_lifetime_and_section(self):
        source = Export(self.root)
        source.classes = ActorClasses(
            [
                {
                    "actor_net_guid": 30,
                    "time_ms": t,
                    "event": event,
                    "class_path": "/Equippables/Armor/PlasmaArmorItem",
                }
                for t, event in [(0, "open"), (6, "close"), (9, "open")]
            ]
        )
        section = ("AttachedDamageSection", 30)
        for registry in [{300: section}, {}, {300: section, 301: section}, {300: (section[0], 31)}]:
            valid = registry == {300: section}
            source.registry, source.diag = registry, Counter()
            inv = Inventory()
            inv.writes = [
                (1, 10, "armorType", 130, 0),
                (2, 10, 130, 30, 1),
                (5, 10, 130, 0, 4),
                (10, 10, 130, 30, 5),
            ]
            slots = inv.attach([], {10: 1}, source.classes)
            readings = ShieldReadings(source)
            readings.observe(3, 30, 300, "MulticastNotifySetLife", {"NewLife": 9, "bNewAlive": True}, 2)
            for t, amount in [(4, 31), (11, -1), (12, 0)]:
                readings.observe(t, 30, None, "CurrentRegenPool", {"": amount}, t)
            changes = list(armor_changes(readings.entries, {10: 1}, source.diag, slots))
            self.assertEqual(
                [(s["t"], s["regenPool"]) for s in changes if "regenPool" in s],
                [(4, 31), (12, 0)] if valid else [],
            )
            self.assertEqual([s["armor"] for s in changes if s["t"] == 10], [None])
            self.assertEqual(source.diag["invalidShield"], int(valid))
            self.assertEqual(source.diag["missingArmorSection"], 0 if valid else 4)

    def test_regen_reserve_follows_the_slot_and_never_sets_armor_life(self):
        def owner(t, body):
            return {
                "time_ms": t,
                "section_net_guid": 8,
                "character_net_guid": body,
                "item_net_guid": 21,
                "item_class": "PlasmaArmorItem",
            }

        def slot(t, body, item):
            return {"time_ms": t, "character_net_guid": body, "slot": item, "item_class": "PlasmaArmorItem"}

        entries = [
            {"time_ms": 15, "section_net_guid": 8, "pool": 50},
            owner(15, 33),
            {"time_ms": 20, "section_net_guid": 8, "life": 10},
            {"time_ms": 22, "section_net_guid": 8, "pool": 45},
            owner(30, 33),
            {"time_ms": 35, "section_net_guid": 8, "life": 25},
            owner(40, 34),
        ]
        slots = [slot(15, 33, 21), slot(25, 33, 0), slot(40, 34, 21)]
        diag = Counter()
        changes = list(armor_changes(entries, {33: 1, 34: 2}, diag, slots))
        self.assertEqual(
            changes,
            [
                {"p": 1, "t": 15, "armorType": "Plasma", "armor": None},
                {"p": 1, "t": 15, "regenPool": 50},
                {"p": 1, "t": 20, "armor": 10},
                {"p": 1, "t": 22, "regenPool": 45},
                {"p": 1, "t": 25, "armorType": None, "armor": 0},
                {"p": 2, "t": 40, "armorType": "Plasma", "armor": None, "regenPool": 45},
            ],
        )
        self.assertEqual(diag["unplacedArmorLife"], 1)

    def test_held_ability_uses_inventory_slot_even_when_class_letter_differs(self):
        inventory = Inventory()
        classes = {
            10: "/Game/Characters/Hunter/Hunter_PC",
            20: "/Game/Characters/Hunter/Ability_Q/Ability_Hunter_Q_RevealBolt_Signature",
            21: "/Game/Equippables/Guns/Rifles/AK/AssaultRifle_AK",
        }
        inventory.observe(binding(5, 10, 72, 7, 2408533797), 72)
        write = contents(20, 10, 72, 20)
        inventory.equip(10, 10, 20)
        inventory.observe(write, 20)
        inventory.equip(25, 10, 20)
        inventory.observe({**write, "time_ms": 30, "compatible_checksum": 0}, 20)
        inventory.equip(35, 10, 20)
        inventory.equip(40, 10, 21)
        inventory.attach([], {10: 1}, classes)
        self.assertEqual(
            inventory.equipment,
            [
                {"t": 10, "p": 1, "weapon": None},
                {"t": 25, "p": 1, "weapon": None, "equippedSlot": 5},
                {"t": 35, "p": 1, "weapon": None},
                {"t": 40, "p": 1, "weapon": "Vandal"},
            ],
        )

    def test_legacy_equipment_cannot_override_the_current_inventory(self):
        inventory = Inventory()
        inventory.equip(10, 10, 21, legacy=True)
        inventory.equip(20, 10, 22)
        inventory.equip(25, 10, 0, legacy=True)
        inventory.equip(40, 10, 0)
        inventory.attach(
            [], {10: 1}, {21: "/Game/Equippables/Guns/AK/Base", 22: "/Game/Equippables/Guns/Carbine/Base"}
        )
        self.assertEqual([row["weapon"] for row in inventory.equipment], ["Vandal", "Phantom", None])

    def test_ammunition_needs_reciprocal_ownership_and_follows_the_weapon(self):
        path = self.root / "history.ndjson"

        def entry(t, actor, field, value, component=None, state=None):
            return json.dumps(
                {
                    "time_ms": t,
                    "actor_net_guid": actor,
                    "field_name": field,
                    "value": value,
                    "component_path": component,
                    "state_path": state,
                    "status": "decoded",
                }
            )

        history = [
            entry(100, 10, "NewCurrentEquippable", 20, "InventoryComponent"),
            entry(101, 20, "AuthResourceAmount", 0, "MagazineAmmo"),
            entry(102, 20, "AuthResourceAmount", 30, "ReserveAmmo"),
            entry(103, 20, "Owner", 10),
            entry(104, 20, "CurrentState", 22, "EquippableStateMachine", "ReloadStateEmpty"),
            entry(105, 20, "AuthResourceAmount", 12, "MagazineAmmo"),
            entry(106, 20, "CurrentState", 24, "EquippableStateMachine", "IdleState"),
            entry(107, 20, "Owner", 12),
            entry(110, 12, "NewCurrentEquippable", 20, "InventoryComponent"),
            entry(111, 12, "NewCurrentEquippable", 0, "InventoryComponent"),
            entry(112, 20, "AuthResourceAmount", 6, "MagazineAmmo"),
        ]
        path.write_text("\n".join(history), encoding="utf-8")
        result = list(firearm_states(path))
        self.assertEqual([r["time_ms"] for r in result], [103, 104, 105, 106, 107, 110, 111])
        self.assertEqual(
            result[0], {"time_ms": 103, "body": 10, "item": 20, "magazineAmmo": 0, "reserveAmmo": 30}
        )
        self.assertTrue(result[1]["reloading"])
        self.assertFalse(result[3]["reloading"])
        self.assertIsNone(result[4]["magazineAmmo"])
        self.assertEqual(result[5]["body"], 12)
        self.assertEqual(result[5]["magazineAmmo"], 12)

    def test_shield_packet_order_preserves_damage_and_same_tick_ownership(self):
        slots = [
            {
                "time_ms": 100,
                "character_net_guid": 10,
                "slot": 2,
                "physical_row_ordinal": 7,
                "item_class": "PlasmaArmorItem",
            }
        ]
        direct = [
            {
                "time_ms": 200,
                "player": 1,
                "item_net_guid": 2,
                "section_net_guid": 3,
                "physical_row_ordinal": 11,
                "balance": 0,
            }
        ]
        entries = [
            {"time_ms": t, "physical_row_ordinal": ordinal, "life": amount, "section_net_guid": 3}
            for t, ordinal, amount in [
                (100, 5, 25),
                (200, 10, 19),
                (200, 12, None),
                (200, 13, 1),
                (300, 14, None),
            ]
        ]
        diag = Counter()
        changes = list(armor_changes(entries, {10: 1}, diag, slots, direct))
        self.assertEqual([r["armor"] for r in changes], [25, 19, 0, 1, None])
        self.assertEqual(diag["unplacedArmorLife"], 1)

    def test_shield_zero_survives_only_same_tick_omissions_on_the_same_owner(self):
        def life(t, v, index):
            return {
                "time_ms": t,
                "section_net_guid": 3,
                "item_net_guid": 2,
                "life": v,
                "physical_row_ordinal": index,
            }

        def slot(t, body, item):
            return {
                "time_ms": t,
                "character_net_guid": body,
                "slot": item,
                "item_class": "PlasmaArmorItem",
                "physical_row_ordinal": 3,
            }

        writes = [
            life(1, 0, 1),
            life(1, None, 2),
            life(1, None, 4),
            life(2, 0, 1),
            life(2, None, 2),
            life(3, None, 1),
            life(4, 0, 1),
            life(4, None, 4),
            life(6, 15, 1),
            life(6, None, 2),
        ]
        slots = [slot(1, 10, 2), slot(1, 10, 2), slot(4, 12, 2), slot(5, 12, None), slot(6, 10, 2)]
        actual = list(armor_changes(writes, {10: 1, 12: 2}, Counter(), slots))
        self.assertEqual(
            [(e["p"], e["t"], e["armor"]) for e in actual],
            [
                (1, 1, 0),
                (1, 2, 0),
                (1, 3, None),
                (1, 4, 0),
                (1, 4, None),
                (2, 4, None),
                (2, 4, None),
                (2, 5, None),
                (1, 6, None),
            ],
        )

    def test_shield_rebind_detaches_old_item_before_contents_arrive(self):
        inventory = Inventory()

        def write(t, body, slot, item=None):
            row = (
                binding(t, body, slot, 13, 1867528214, slot)
                if item is None
                else contents(t, body, slot, item)
            )
            inventory.observe(row, row["value_i64"])

        write(0, 10, 130)
        write(1, 10, 130, 30)
        write(4, 10, 130, 30)
        write(5, 10, 130)
        write(6, 10, 131)
        write(8, 10, 131, 30)
        write(9, 20, 230)
        write(9, 20, 230, 30)
        pawns = {10: 1, 20: 2}
        slots = inventory.attach([], pawns, {30: "PlasmaArmorItem"})
        readings = [
            {"time_ms": t, "item_net_guid": 30, "section_net_guid": 300, key: value}
            for t, key, value in [(2, "life", 22), (3, "pool", 34), (7, "pool", 28), (10, "life", 17)]
        ]
        changes = list(armor_changes(readings, pawns, Counter(), slots))
        self.assertEqual([r["t"] for r in changes if r["p"] == 1], [0, 1, 2, 3, 6, 8, 9])
        self.assertEqual(changes[-1], {"t": 10, "p": 2, "armor": 17})
        self.assertEqual(next(r for r in changes if r["t"] == 6)["armor"], None)
        self.assertEqual(next(r for r in changes if r["t"] == 8)["regenPool"], 28)

    def test_inventory_snapshots_require_unambiguous_live_slot_contents(self):
        actors = self.read("actors")
        actors.append(
            dict(
                actors[0], actor_net_guid=79, class_path="/Game/Equippables/Guns/Sidearms/BasePistol/Classic"
            )
        )
        self.table("actors", actors)
        fields = self.read("fields")

        slots = [
            contents(20, 10, 51, 21),
            binding(21, 10, 51, 2, 3092365079, 44),
            binding(22, 10, 52, 3, 15587442, 44),
            binding(23, 10, 53, 13, 1867528214, 44),
            contents(60, 10, 52, 79),
            contents(150, 10, 53, 50),
            contents(151, 10, 51, 0),
            contents(2150, 10, 53, 0),
        ]
        self.table(
            "fields",
            sorted(
                [*slots, *(dict(f, handle=None, object_net_guid=None) for f in fields)],
                key=lambda r: r["time_ms"],
            ),
        )
        doc = pack(self.root)
        self.assertIn({"p": 1, "t": 150, "armorType": "Heavy", "armor": None}, doc["states"])
        self.assertIn({"p": 1, "t": 2150, "armorType": None, "armor": 0}, doc["states"])
        self.assertEqual(
            doc["rounds"][0]["loadouts"],
            [{"p": 1, "primary": "Vandal", "sidearm": "Classic", "armorType": "Heavy"}],
        )
        self.assertEqual(
            doc["rounds"][1]["loadouts"], [{"p": 1, "primary": None, "sidearm": "Classic", "armorType": None}]
        )
        self.assertEqual(doc["provenance"]["layers"]["loadouts"], "partial")
        events = self.read("events")
        events[1].update(word0=12, word1=10)
        self.table("events", events)
        self.assertFalse(pack(self.root)["rounds"][1].get("loadouts"))
        # A damaged binding invalidates the prior row. No inference from a selected weapon.
        bad = binding(105, 10, 55, 2, 0, 44)
        self.table("fields", sorted([*self.read("fields"), bad], key=lambda r: r["time_ms"]))
        self.assertEqual(pack(self.root)["rounds"][0]["loadouts"], [])

    def test_exclusive_live_end_does_not_consume_the_next_purchase_or_grant(self):
        classes = {20: "/Game/Equippables/Guns/Rifles/AK/Test", 21: "/Game/Objects/HeavyArmorItem"}
        for start, expected in [(100, [False, True]), (110, [False, False]), (None, [True])]:
            rounds = [{"start": 0, "live": 100, "end": 100}]
            if start:
                rounds.append({"start": start, "live": 200, "end": 500})
            inv = Inventory()
            items = [("primary", 20), ("sidearm", 0), ("armorType", 21)]
            for slot, (name, item) in enumerate(items, start=1):
                inv.writes.extend([(100, 10, name, slot, 1), (100, 10, slot, item, 2)])
            inv.attach(rounds, {10: 1}, classes)
            loadout = [{"p": 1, "primary": "Vandal", "sidearm": None, "armorType": "Heavy"}]
            self.assertEqual(
                [r.get("loadouts", []) for r in rounds], [loadout if v else [] for v in expected]
            )
            rounds[0].update(start=50, sourceNumber=1, attack="Blue")
            rounds.insert(0, {"start": 0, "end": 50, "sourceNumber": 0, "attack": "Red"})
            for t in (99, 100):
                states = [{"t": t, "p": p, "credits": 5000} for p in (1, 2)]
                resets = list(_resets(rounds, [{"t": 49, "kind": "switch"}], [1, 2], states))
                self.assertEqual((50, 1, "reset") in resets, t == 99 or start is None)

    def test_switch_at_entry_resets_one_boundary_with_paired_grants(self):
        rounds = [
            {"sourceNumber": i, "start": 100 * i, "end": 100 * i + 100, "live": 100 * i + 10, "attack": side}
            for i, side in enumerate(("Red", "Red", "Blue", "Red"))
        ]
        grants = [{"t": t, "p": p, "credits": 800} for t in (200, 300) for p in (1, 2)]
        switch = [{"t": 200, "kind": "switch"}]
        self.assertEqual(
            list(_resets(rounds, switch, [1, 2], grants)), [(200, 1, "reset"), (200, 2, "reset")]
        )
        self.assertEqual(list(_resets(rounds, switch, [1, 2], grants[1:])), [])
        self.assertEqual(list(_resets(rounds, [], [1, 2], grants)), [])

    def test_equipment_cuts_require_a_new_hand_and_current_slot_evidence(self):
        inv = Inventory()
        classes = {
            20: "/Game/Equippables/Guns/Rifles/AK/Test",
            21: "/Game/Equippables/Guns/Rifles/Carbine/Test",
        }
        rounds = [
            {"sourceNumber": i, "start": i * 100, "live": i * 100 + 50, "end": i * 100 + 100, "attack": side}
            for i, side in enumerate(("Red", "Red", "Blue", "Blue", "Red", "Blue"))
        ]
        for slot, name in enumerate(("primary", "sidearm", "armorType", "C"), start=1):
            inv.writes.append((0, 10, name, slot, 1))
        for t in (5, 305):
            for slot, value in enumerate((20, 0, 0), start=1):
                inv.writes.append((t, 10, slot, value, 2))
        for t in (110, 210, 420, 510):
            inv.writes.append((t, 10, 4, 0, 3))
        inv.equip(15, 10, 20)
        inv.equip(320, 10, 20)
        inv.equip(355, 11, 21)
        swaps = [{"t": t - 1, "kind": "switch"} for t in (200, 400)]
        grants = [{"t": t, "p": p, "credits": 5000} for t in (200, 400) for p in (1, 2)]
        inv.attach(rounds, {10: 1, 11: 1}, classes, swaps, grants)
        self.assertEqual([len(r.get("loadouts", [])) for r in rounds], [1, 1, 0, 1, 0, 0])
        ammo = {"body": 10, "item": 20}
        self.assertEqual(
            [bool(inv.held(1, dict(ammo, time_ms=t))) for t in [110, 210, 335, 360]],
            [True, False, True, False],
        )
        self.assertTrue(inv.held(1, {"body": 11, "item": 21, "time_ms": 356}))

    def test_reopened_item_uses_the_observed_lifetime_class(self):
        classes = ActorClasses(
            [
                {"time_ms": t, "actor_net_guid": 20, "event": kind, "class_path": path, "packet_id": packet}
                for t, kind, path, packet in [
                    (5, "open", "/Equippables/Guns/Rifles/AK/Weapon", 1),
                    (6, "dormant", None, 2),
                    (7, "open", "/Equippables/Guns/Rifles/AK/Weapon", 3),
                    (8, "close", None, 5),
                    (10, "open", "/Equippables/Guns/Rifles/Carbine/Weapon", 6),
                ]
            ]
        )
        self.assertNotIn(20, classes)
        self.assertEqual(len(classes.lives[20]), 2)
        self.assertIsNotNone(classes.current(20, 8, 4))
        self.assertIsNone(classes.current(20, 8, 5))
        self.assertIsNone(path_at(classes, 20, 4, item=True))
        inv = Inventory()
        for t in (6, 9, 11):
            inv.equip(t, 10, 20)
        inv.attach([], {10: 1}, classes)
        self.assertEqual([row["weapon"] for row in inv.equipment], ["Vandal", None, "Phantom"])

    def test_movement_needs_no_threads_on_either_arrow_version(self):
        self.assertEqual(Export(self.root).tracks({10: 1}, 0)[0]["samples"][::6], [12, 21])
