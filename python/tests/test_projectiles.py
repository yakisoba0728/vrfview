"""Synthetic projectile identities, movement, and precomputed flash paths."""

import json
import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fixtures import FieldCase
from test_effects import actor, scene
from test_spec_catalog import root
from vrfview_bridge.observations import FieldOrder, agent, placement, summon_slot
from vrfview_bridge.projectiles import (
    DECLARATIONS,
    GRENADE,
    MAX_MOTION,
    MOVEMENT,
    PROJECTILE_SLOTS,
    compact_motion,
)
from vrfview_bridge.source import INDICATOR_LOCATION, PROJECTILE_PATH

RECON = "Hunter/S0/Ability_Q/Projectile_Hunter_Q_RevealBolt"
SHOCK = "Hunter/S0/Ability_4/Projectile_Hunter_4_ExplosiveBolt"
DARK = "Wraith/S0/Ability_4/Projectile_Wraith_4_Smoke"
FLASH = "Phoenix/S0/Ability_E/Production/Projectile_Phoenix_E_FlareCurve_Synced_Right"


def flying(guid=30, package=RECON, **kwargs):
    leaf = package.rsplit("/", 1)[1]
    life = actor(guid, leaf, package.split("/")[0], **kwargs)
    life[0]["class_path"] = f"/Game/Characters/{package}.{leaf}_C"
    return life


def sample(t, x, guid=30, **changes):
    return {
        "actor_net_guid": guid,
        "source": "ReplicatedMovement",
        "time_ms": t,
        "x": x,
        "y": 100,
        "z": 50,
        **changes,
    }


def movement(x, y=100, z=50):
    return json.dumps({"location": {"x": x, "y": y, "z": z}})


def path_bytes():
    # Dense synthetic flash curve. Both vector members have packed width 192.
    data = bytearray([32])
    for i in range(16):
        data.extend([2 * (i + 1), 4, 64])
        data.extend(struct.pack("<f", 0.04 * i))
        data.extend([6, 129, 2])
        data.extend(struct.pack("<3d", i * 40, 100 + i * i, 50))
        data.extend([8, 129, 2])
        data.extend(struct.pack("<3d", 1000, i * 50, 0))
        data.append(0)
    data.append(0)
    return bytes(data)


def flights(effects, players=()):
    effects.attach_movement()
    effects.attribute({10: 1} if players else {}, players)
    return [e for e in effects.zones if e.get("projectile")]


class FlightTests(unittest.TestCase):
    def test_exact_ability_carriers_have_public_agents_and_do_not_overlap_placements(self):
        self.assertGreater(len(PROJECTILE_SLOTS), 60)
        for path, slot in PROJECTILE_SLOTS.items():
            self.assertTrue(agent(path))
            self.assertIn(slot, (3, 4, 5, 9))
            self.assertIsNone(placement(path))
            self.assertIsNone(summon_slot(path))
        for package, slot in (
            (RECON, 5),
            (SHOCK, 4),
            (DARK, 5),
            (FLASH, 5),
            ("Grenadier/S0/Ability_4/Projectile_C_Grenadier_Flash_Underhand", 4),
            ("Grenadier/S0/Ability_E/Projectile_Grenadier_E_SuppressionBlade", 5),
            ("Gumshoe/S0/Ability_Q/Projectile_Gumshoe_Q_CageTrap", 4),
            ("Clay/S0/Ability_4/Projectile_Clay_4_Projectile_Secondary", 5),
            ("Cable/S0/Ability_4/Projectile_Cable_4_NetToss", 5),
            ("Sarge/S0/Ability_Molotov/Projectile_Sarge_Q_Molotov_Production", 4),
            ("Mage/S0/Ability_E/Projectile_Mage_E_WorldSmoke", 5),
            ("Pandemic/S0/Ability_Q/Projectile_Pandemic_Q_AcidGrenade", 3),
        ):
            effects = scene(flying(package=package), views={"actor_tracks": [sample(190, 110)]})
            (e,) = flights(effects)
            self.assertEqual((e["slot"], e["effectAgent"]), (slot, package.split("/")[0]))

    def test_no_namespace_guessing_or_helper_projectiles(self):
        for package in (
            RECON.replace("Hunter/", "Wraith/"),
            RECON.replace("Ability_Q", "Ability_E"),
            RECON + "_Private",
            "Hunter/S0/Ability_Q/Projectile_Unlisted",
            "Sprinter/S0/Ability_4/Projectile_Neon_C_Tunnel_Cosmetic",
            "Clay/S0/Ability_4/Projectile_Clay_4_Projectile_SecondarySpawner",
        ):
            self.assertFalse(
                flights(scene(flying(package=package), views={"actor_tracks": [sample(200, 50)]}))
            )
        rows = flying()
        rows[0]["class_path"] = rows[0]["class_path"].replace("RevealBolt_C", "Other_C")
        self.assertFalse(flights(scene(rows, views={"actor_tracks": [sample(200, 50)]})))

    def test_tracks_are_ordered_deduplicated_and_limited_to_a_verified_lifetime(self):
        track = [
            sample(90, -40),
            sample(200, 60),
            sample(100, 2),
            sample(120, 2),
            sample(200, 90),
            sample(310, 250),
            sample(400, 250),
            sample(410, 3, source="MulticastAddSmokeScreenPoint"),
            sample(440, float("nan")),
            sample(450, 19, class_name="Other_C"),
            sample(499, 300),
            sample(600, 320),
            sample(800, 400),
        ]
        effects = scene(flying(), views={"actor_tracks": track})
        effects.observe(30, 100, "Instigator", 10)
        (event,) = flights(effects, [{"agent": "Hunter"}])
        self.assertEqual(
            event,
            {
                "kind": "ability",
                "projectile": True,
                "slot": 5,
                "p": 1,
                "t": 100,
                "end": 600,
                "at": [2, 100, 50],
                "motion": [200, 90, 100, 50, 310, 250, 100, 50, 499, 300, 100, 50],
            },
        )

    def test_reopen_does_not_inherit_position_caster_or_late_packet(self):
        first, second = flying(end=300), flying(package=SHOCK, start=300, x=550)
        first[1]["packet_id"], second[0]["packet_id"] = 4, 7
        effects = scene(first, second)
        effects.observe(30, 100, "Instigator", 10)
        effects.observe(30, 200, "ReplicatedMovement", movement(150))
        effects.observe(30, 300, "ReplicatedMovement", movement(200), FieldOrder(packet=3))
        effects.observe(30, 390, "Instigator", 10)
        effects.observe(30, 410, "ReplicatedMovement", movement(710))
        effects.observe(30, 420, "ReplicatedMovement", movement(990), FieldOrder(group="unrelated"))
        a, b = flights(effects, [{"agent": "Hunter"}])
        self.assertEqual((a["p"], a["end"], a["motion"]), (1, 300, [200, 150, 100, 50]))
        self.assertNotIn("p", b)
        self.assertEqual(
            (b["effectAgent"], b["at"], b["motion"]), ("Hunter", [550, 100, 50], [410, 710, 100, 50])
        )

    def test_no_cast_from_unclosed_unlocated_stationary_or_ambiguous_tracks(self):
        for life, moves in (
            (flying()[:1], [sample(300, 50)]),
            (flying(x=None), [sample(200, 20), sample(250, 80)]),
            (flying(), [sample(100, 0), sample(300, 0)]),
            (flying(), []),
            (flying(end=100), [sample(100, 50)]),
        ):
            self.assertFalse(flights(scene(life, views={"actor_tracks": moves})))
        effects = scene(flying(), views={"actor_tracks": [sample(200, 120)]})
        effects.observe(30, 100, "Instigator", 10)
        (event,) = flights(effects, [{"agent": "Wraith"}])
        self.assertNotIn("p", event)
        self.assertEqual(event["effectAgent"], "Hunter")

    def test_flying_carrier_is_distinct_from_the_zone_even_with_duplicate_extractor_rows(self):
        orb = flying(package=DARK)
        zone = root("dark", 31, start=350, end=900)
        rows = [
            dict(orb[0], actor_kind="projectile", effect_type="smoke", open_ms=100, close_ms=600),
            dict(zone[0], actor_kind="zone", effect_type="smoke", open_ms=350, close_ms=900),
        ]
        effects = scene(orb, zone, views={"actor_tracks": [sample(230, 80)], "active_effects": rows * 2})
        (flight,) = flights(effects)
        self.assertNotIn("specKey", flight)
        self.assertNotIn("referenceRadius", flight)
        self.assertEqual(len(effects.zones), 2)
        self.assertEqual(effects.zones[0]["specKey"], "dark")

    def test_dense_tracks_preserve_a_reversal_vertical_turn_and_last_change(self):
        raw = []
        for t in range(1, 501):
            x = min(t, 230 - t)
            z = min(3 * t, 3 * (712 - t))
            raw.extend((t, x, 0, z))
        motion = compact_motion(0, [0, 0, 0], raw)
        self.assertLess(len(motion), len(raw) // 5)
        self.assertIn(115, motion[::4])
        self.assertIn(356, motion[::4])
        self.assertEqual(motion[-4:], raw[-4:])

    def test_sparse_updates_retain_both_sides_of_a_fast_turn_even_below_the_dense_tolerance(self):
        raw = [100, 100, 0, 5, 108, 108, 0, 6, 199, 199, 0, 25]
        self.assertEqual(compact_motion(0, [0, 0, 30], raw), raw)

    def test_equal_deviations_keep_the_later_turn_regardless_of_axis_order(self):
        # Permutations of the same offset have equal length. Summing squared
        # components left to right can give the first turn an extra ulp.
        first = (2.1, 1.3, 1.9)
        second = (1.9, 2.1, 1.3)
        for a, b in ((first, second), (second, first)):
            raw = [10, *a, 20, *b, 30, 0, 0, 0]
            self.assertEqual(compact_motion(0, [0, 0, 0], raw), raw[4:])

    def test_dense_limit_includes_exactly_three_centimetres_of_error(self):
        end = [20, 2, 0, 0]
        self.assertEqual(compact_motion(0, [0, 0, 0], [10, 4, 0, 0, *end]), end)
        # Squared, each small offset is half a unit in the last place at 9.
        outside = [10, 4, 2**-25, 2**-25, *end]
        self.assertEqual(compact_motion(0, [0, 0, 0], outside), outside)

    def test_long_track_budget_keeps_the_tail_and_uses_only_original_observations(self):
        points = [(i * 100, i, 25 if i == 2401 else 0, 40) for i in range(1, 6001)]
        result = compact_motion(0, [0, 0, 40], [v for row in points for v in row])
        self.assertLessEqual(len(result), MAX_MOTION * 4)
        self.assertEqual(len(result) % 4, 0)
        kept = list(zip(*[iter(result)] * 4, strict=True))
        self.assertEqual(kept, sorted(set(kept)))
        self.assertTrue(set(kept) <= set(points))
        self.assertIn(points[2400], kept)
        self.assertEqual(kept[-1], points[-1])

    def test_smoke_and_summon_tracks_omit_repeated_positions(self):
        effects = scene(root("dark", 31), actor(32, "Pawn_BountyHunter_4_WolfHound", "BountyHunter"))
        for t, x in [(110, 0), (120, 60), (130, 60), (240, 80), (300, 80)]:
            effects.observe(31, t, "ReplicatedMovement", movement(x))
            effects.pawn_tracks[32].append([t, x, 100, 50])
        self.assertFalse(flights(effects))
        smoke, summon = effects.zones
        self.assertEqual(smoke["motion"], [120, 60, 100, 50, 240, 80, 100, 50])
        self.assertEqual(summon["motion"], smoke["motion"])

    def test_removed_jitter_never_becomes_a_zero_length_sample(self):
        self.assertEqual(compact_motion(0, [0, 0, 0], [10, 1, 0, 0, 20, 0, 0, 0]), [])
        self.assertEqual(compact_motion(0, None, [10, 0, 0, 0, 20, 1, 0, 0, 30, 0, 0, 0]), [10, 0, 0, 0])


class ProjectionTests(FieldCase):
    def test_parquet_projection_counts_tracks_without_inventing_casts_or_leaking_identity(self):
        self.table("actors", self.read("actors") + flying())
        self.field(100, 30, "Instigator", 10)
        self.field(150, 30, "ReplicatedMovement", movement(101))
        self.field(200, 30, "ReplicatedMovement", movement(205), compatible_checksum=99)
        self.field(240, 30, "ReplicatedMovement", movement(230), object_net_guid=45)
        self.field(335, 30, "ReplicatedMovement", movement(435))
        self.field(480, 30, "ReplicatedMovement", "private-canary")
        doc = self.project()
        (e,) = [e for e in doc["events"] if e.get("projectile")]
        self.assertEqual(
            (e["p"], e["t"], e["end"], e["motion"]), (1, 100, 600, [150, 101, 100, 50, 335, 435, 100, 50])
        )
        provenance = doc["provenance"]
        self.assertEqual(provenance["diagnostics"]["projectiles"], 1)
        self.assertEqual(provenance["counts"]["actorMotion"], 2)
        self.assertEqual(provenance["counts"]["ability"], 0)
        self.assertEqual(set(provenance["counts"]), set(provenance["layers"]))
        exported = json.dumps(doc, allow_nan=False)
        for private in (
            "private-",
            "actor_net_guid",
            "net_field_export_groups",
            "/Game/Characters/",
            "class_path",
        ):
            self.assertNotIn(private, exported)

    def flash(self, raw=None, *, package=FLASH, role="GrenadeExplodeIndicator"):
        self.manifest["net_field_export_groups"].extend(
            {
                "path": name,
                "fields": [
                    {"handle": i, "name": label, "compatible_checksum": checksum}
                    for i, (label, checksum) in enumerate(fields)
                ],
            }
            for name, fields in DECLARATIONS.items()
        )
        self.save_manifest()
        life = flying(package=package, end=1700)
        self.table("actors", self.read("actors") + life)
        self.table(
            "net_guids",
            self.read("net_guids")
            + [
                {"net_guid": 201, "path": "PrecalculatedProjectileMovement", "outer_net_guid": 30},
                {"net_guid": 202, "path": role, "outer_net_guid": 30},
            ],
        )
        raw = path_bytes() if raw is None else raw
        self.field(100, 30, "ReplicatedMovement", movement(0))
        self.field(
            100,
            30,
            PROJECTILE_PATH,
            raw,
            handle=0,
            group_path=MOVEMENT + "_ClassNetCache",
            bit_count=len(raw) * 8,
            object_net_guid=201,
            compatible_checksum=2930105559,
        )
        self.field(
            650,
            30,
            INDICATOR_LOCATION,
            "(551,289,48)",
            raw_bits=struct.pack("<3d", 551, 289, 48),
            handle=0,
            group_path=GRENADE + "_ClassNetCache",
            bit_count=192,
            object_net_guid=202,
            compatible_checksum=2537364069,
        )

    def projectiles(self):
        return [e for e in self.project()["events"] if e.get("projectile")]

    def test_precomputed_flash_is_explicitly_estimated_and_clipped_to_the_indicated_location(self):
        self.flash()
        (event,) = self.projectiles()
        self.assertIs(event["estimate"], True)
        self.assertEqual((event["t"], event["end"], event["at"]), (100, 1700, [0, 100, 50]))
        self.assertGreater(len(event["motion"]), 4)
        self.assertEqual(event["motion"][-4:], [650, 551, 289, 48])
        self.assertNotIn(700, event["motion"][::4])
        self.assertEqual(event["effectAgent"], "Phoenix")

    def test_predictive_path_never_replaces_a_movement_observation(self):
        self.flash()
        self.field(540, 30, "ReplicatedMovement", movement(300))
        (event,) = self.projectiles()
        self.assertNotIn("estimate", event)
        self.assertEqual(event["motion"], [540, 300, 100, 50, 650, 551, 289, 48])

    def test_no_estimate_from_mismatched_class_or_unverified_components(self):
        self.flash(package=SHOCK)
        self.assertFalse(self.projectiles())

    def test_bounce_indicator_is_not_a_terminal_location(self):
        self.flash(role="GrenadeExplodeIndicator_Bounce")
        self.assertFalse(self.projectiles())

    def test_prediction_stops_if_an_indicator_falls_outside_the_verified_path(self):
        self.flash()
        self.rows[-1]["time_ms"] = 1100
        self.assertFalse(self.projectiles())

    def test_predictions_reject_sparse_stale_repeated_or_corrupt_input(self):
        self.flash()
        raw = path_bytes()
        row = self.rows[-2]
        bad = [
            {"object_net_guid": 202},
            {"group_path": "wrong"},
            {"compatible_checksum": 0},
            {"bit_count": len(raw) * 8 - 1},
            {"time_ms": 101},
            {"raw_bits": raw[:1] + b"\x04" + raw[2:]},
            {"raw_bits": raw[:4] + struct.pack("<f", 0.1) + raw[8:]},
            {"raw_bits": raw[:11] + struct.pack("<d", float("inf")) + raw[19:]},
            {"raw_bits": raw[:66] + bytes(4) + raw[70:]},
            {"raw_bits": raw[:8] + b"\x08" + raw[9:]},
            {"raw_bits": raw[:-1] + b"\x01"},
        ]
        for change in bad:
            self.rows[-2] = {**row, **change}
            self.assertFalse(self.projectiles())
        self.rows[-2] = row
        self.rows.append(row)
        self.assertFalse(self.projectiles())

    def test_forecast_needs_unique_declarations_and_a_consistent_location(self):
        self.flash()
        self.rows[-1]["value_str"] = "(9,1,2)"
        self.assertFalse(self.projectiles())
        self.rows[-1]["value_str"] = "(551,289,48)"
        groups = self.manifest["net_field_export_groups"]
        groups.append(groups[-1])
        self.save_manifest()
        self.assertFalse(self.projectiles())
