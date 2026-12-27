import json
import struct
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fixtures import extractor
from vrfview_bridge.effects import BARRIER, SCREEN, SECTION, Effects
from vrfview_bridge.observations import event_groups, fragment_key, placement
from vrfview_bridge.targeting import map_targets
from vrfview_bridge.views import _project, collect


def actor(guid, name, agent, start=100, end=600, x=0, yaw=0):
    path = f"/Game/Characters/{agent}/S0/Ability_Test/{name}.{name}_C"
    return [
        {
            "actor_net_guid": guid,
            "time_ms": start,
            "event": "open",
            "class_path": path,
            "spawn_x": x,
            "spawn_y": 100,
            "spawn_z": 50,
            "spawn_yaw": yaw,
        },
        {"actor_net_guid": guid, "time_ms": end, "event": "close"},
    ]


def scene(*actors, views=None, registry=None):
    rows = sorted([row for pair in actors for row in pair], key=lambda r: r["time_ms"])
    classes = {r["actor_net_guid"]: r["class_path"] for r in rows if "class_path" in r}
    return Effects(
        SimpleNamespace(actors=rows, classes=classes, diag=Counter(), registry=registry or {}), views or {}
    )


class EffectsTests(unittest.TestCase):
    def test_paired_ground_replacement_retires_the_prior_hull_without_redrawing_it(self):
        fire = scene(actor(11, "Patch_Phoenix_MolotovFire", "Phoenix"))
        fire.observe(11, 100, "Instigator", 31)
        fire.attribute({31: 1}, [{"agent": "Phoenix"}])
        row = {
            "actor_net_guid": 11,
            "object_net_guid": 21,
            "item_id": 1,
            "time_ms": 150,
            "population": "fields",
            "hull": {"points_xy": [[0, 0], [10, 0], [0, 10]]},
            "fields": {"bIsActive": False, "Status": 2},
        }
        removed = dict(row, time_ms=170, fields={"Status": 3})
        successor = dict(row, time_ms=170, item_id=7, hull={"points_xy": [[0, 0], [30, 0], [0, 10]]})
        rows = [row, removed, successor]
        views = {
            "ground_volumes": rows,
            "checked_fragments": [
                {"key": fragment_key(r), "status": r["fields"]["Status"], "retired": r is removed}
                for r in rows
            ],
        }
        old, new = list(fire.footprints(views))
        self.assertEqual((old["t"], old["end"], old["p"]), (150, 170, 1))
        self.assertEqual((new["t"], new["end"], new["slot"]), (170, 600, 4))
        self.assertEqual(new["points"][1], [30, 0])
        for helper in ({}, {"checked_fragments": []}):
            self.assertEqual(list(fire.footprints({"ground_volumes": rows, **helper})), [])
            named = [
                _project("ground_volumes", dict(r, status_name=name))
                for r, name in zip(rows, ("PartiallyBlocked", "Invalid", "AllInside"), strict=True)
            ]
            old, new = list(fire.footprints({"ground_volumes": named, **helper}))
            self.assertEqual((old["end"], new["points"][1]), (170, [30, 0]))
            self.assertEqual(list(fire.footprints({"ground_volumes": named[1:], **helper})), [new])
        self.assertEqual(fire.diag["unverifiedFragment"], 6)

    def test_ground_radius_needs_a_matched_component_and_opening(self):
        fire = actor(11, "Patch_Phoenix_MolotovFire", "Phoenix")
        row = {
            "actor_net_guid": 11,
            "object_net_guid": 21,
            "time_ms": 100,
            "class_path": fire[0]["class_path"],
            "radius": 420,
        }

        def event(*rows, parent=11):
            effects = scene(fire, views={"patch_geometry": rows}, registry={21: ("PatchVolume", parent)})
            effects.attribute({}, [])
            return effects.zones[0]

        measured = event(row)
        self.assertEqual(measured["radius"], 420)
        self.assertNotIn("referenceRadius", measured)
        for changed in (dict(row, class_path="other"), dict(row, time_ms=101), dict(row, object_net_guid=1)):
            self.assertNotIn("referenceRadius", event(changed))
            self.assertNotIn("radius", event(changed))
        self.assertNotIn("referenceRadius", event(row, parent=1))
        self.assertNotIn("radius", event(row, parent=1))
        for invalid in (event(dict(row, radius=0)), event(row, dict(row, radius=520))):
            self.assertNotIn("radius", invalid)
            self.assertNotIn("referenceRadius", invalid)
            self.assertNotIn("emptyPatch", invalid)
        empty = dict(row, radius=0, empty=True)
        self.assertTrue(event(empty)["emptyPatch"])
        self.assertNotIn("emptyPatch", event(empty, row))

    def test_unplaced_chamber_slow_is_distinct_from_a_real_point_on_an_axis(self):
        slow = actor(11, "Patch_Deadeye_E_Slow_Large", "Deadeye")
        self.assertEqual(len(scene(slow).zones), 1)
        slow[0].update(spawn_y=0, spawn_z=0)
        self.assertEqual(scene(slow).zones, [])

    def test_patch_geometry_reuses_ground_rows_and_rejects_inconsistent_scales(self):
        opening = actor(11, "Patch_Phoenix_MolotovFire", "Phoenix")[0]

        def component(xyz, t=100, **kwargs):
            return {
                "open": opening,
                "patch_net_guid": 11,
                "component_net_guid": 21,
                "patch_class": opening["class_path"],
                "status": "decoded",
                "prefix": {"RelativeScale3D": {"time_ms": t, "value": xyz}},
                **kwargs,
            }

        xyz = [440] * 3
        rows = [
            component(xyz),
            component([0] * 3, final={"value": 0}, history={"cell_writes": 0}),
            component([0] * 3, final={"value": 0}, history={"cell_writes": 1}),
            component([0] * 3, history={"cell_writes": 0}),
            component([0] * 3, final={"value": False}, history={"cell_writes": 0}),
            component(xyz, 120),
            component([440, 100, 100]),
            component([-2] * 3),
            component(xyz, patch_net_guid=12),
            component(xyz, child_matches_shape=False),
            component(xyz, status="unobserved"),
        ]
        with tempfile.TemporaryDirectory() as folder:
            tools = Path(folder)
            (tools / "checkpoint_fields.parquet").touch()
            script = extractor(
                tools,
                "patch_geometry",
                {
                    "receipt.json": {"schema_version": 1},
                    "components.ndjson": rows,
                    "ground/items.ndjson": [],
                },
            )
            provenance = {"extractors": {}, "notes": []}
            views = collect(tools, tools, provenance)
            self.assertEqual(
                [(r["radius"], r["empty"]) for r in views["patch_geometry"]],
                [(440, False), (0, True), (0, False), (0, False), (0, False)],
            )
            self.assertEqual(views["ground_volumes"], [])
            self.assertEqual(provenance["extractors"]["ground_volumes"]["status"], "ok")
            extractor(
                tools,
                "patch_geometry",
                {
                    "receipt.json": {"schema_version": 1, "rejection_reasons": {"private_label": 1}},
                    "components.ndjson": rows,
                },
            )
            self.assertNotIn("patch_geometry", collect(tools, tools, provenance))
            self.assertEqual(provenance["extractors"]["patch_geometry"]["status"], "rejected")
            self.assertNotIn("private_label", str(provenance))
            script.write_text("raise SystemExit(2)\n", encoding="utf-8")
            extractor(tools, "ground_volumes", {"items.ndjson": []})
            views = collect(tools, tools, provenance)
            self.assertNotIn("patch_geometry", views)
            self.assertEqual(views["ground_volumes"], [])

    def test_pawn_motion_is_distinct_from_the_caster_and_limited_to_the_actor_life(self):
        effects = scene(
            actor(5, "Pawn_Aggrobot_SeekerNade", "AggroBot"),
            actor(6, "Pawn_Aggrobot_SeekerNade", "Hunter"),
            actor(7, "Pawn_Killjoy_Q_StealthAlarmbot", "Killjoy"),
        )
        self.assertEqual(set(effects.pawn_tracks), {5, 7})
        effects.observe(5, 100, "Instigator", 11)
        effects.pawn_tracks[5] = [[90, 1, 1, 0], [140, 3, 5, 0], [500, 6, 9, 0], [600, 7, 2, 0]]
        effects.pawn_tracks[7] = [[150, 18, 14, 30]]
        effects.attach_movement()
        effects.attribute({11: 1}, [{"agent": "AggroBot"}])
        active = {e["kind"]: e for e in effects.zones}
        self.assertEqual(
            active["ability"],
            {
                "t": 140,
                "kind": "ability",
                "end": 600,
                "at": [3, 5, 0],
                "p": 1,
                "motion": [500, 6, 9, 0],
                "summon": True,
                "slot": 4,
            },
        )
        self.assertEqual(active["trap"]["motion"], [150, 18, 14, 30])
        self.assertEqual(len(effects.zones), 2)

    def test_exact_placed_classes_override_broad_extractor_families(self):
        bad = [
            ("GameObject_Sarge_4_SmokeManager_Production", "Sarge"),
            ("GameObject_Smonk_Q_DecayExplosion", "Smonk"),
            ("GameObject_FishingHook_CageSphere", "Cable"),
            ("GameObject_Nox_WallTrap", "Wushu"),
            ("Projectile_Wraith_4_Smoke", "Wraith"),
        ]
        for name, agent in bad:
            self.assertIsNone(placement(actor(1, name, agent)[0]["class_path"]))
        cage = actor(11, "Zone_Gumshoe_Q_Cage", "Gumshoe")
        row = {**cage[0], "actor_kind": "zone", "effect_type": "trap", "open_ms": 100, "close_ms": 600}
        effects = scene(
            cage,
            actor(12, "GameObject_Nox_WallTrap", "Nox"),
            actor(13, "GameObject_Killjoy_4_BeeSwarm_Damage", "Killjoy"),
            views={"active_effects": [row, row]},
        )
        self.assertEqual(
            [(e["kind"], e["slot"]) for e in effects.zones], [("smoke", 4), ("trap", 4), ("ground", 3)]
        )
        self.assertNotIn("referenceRadius", effects.zones[0])
        self.assertNotIn("radius", effects.zones[0])
        legacy = dict(row, class_path=None, close_ms=None)
        self.assertEqual(scene(cage, views={"active_effects": [legacy]}).zones, effects.zones[:1])
        pit = actor(11, "Patch_Pandemic_X_Circular", "Pandemic")
        (zone,) = scene(pit, views={"active_effects": [dict(legacy, effect_type="damage_zone")]}).zones
        self.assertEqual((zone["kind"], zone["slot"], zone["end"]), ("ground", 9, 600))

    def test_runtime_radius_requires_matching_component_checksum_class_and_start(self):
        cage = actor(2, "Zone_Gumshoe_Q_Cage", "Gumshoe")
        tether = actor(3, "GameObject_Deadeye_E_Teleporter_Tether", "Deadeye")
        registry = {12: ("AbilityRadius", 2), 13: ("AbilityRadius", 3)}
        base = {
            "time_ms": 100,
            "actor_net_guid": 2,
            "object_net_guid": 12,
            "compatible_checksum": 3152283665,
            "field_name": "RuntimeRadius",
            "group_path": "/Script/ShooterGame.AbilityRadiusComponent",
        }
        rows = [
            (base, 343),
            (dict(base, actor_net_guid=3, object_net_guid=13), 1800),
            (dict(base, group_path="other"), 520),
            (dict(base, compatible_checksum=1), 520),
            (dict(base, compatible_checksum=None), 520),
            (dict(base, object_net_guid=13), 520),
            (dict(base, time_ms=150), 400),
        ]
        source = SimpleNamespace(fields=lambda _: rows, registry=registry, diag=Counter())
        effects = scene(cage, tether)
        effects.observe(3, 100, "Instigator", 32)
        for t, guid, _, name, values, _ in event_groups(source, None):
            effects.observe(guid, t, name, values[""])
        effects.attribute({32: 1}, [{"agent": "Deadeye"}])
        smoke, anchor = effects.zones
        self.assertEqual(smoke["radius"], 343)
        self.assertNotIn("referenceRadius", smoke)
        self.assertEqual((anchor["radius"], anchor["end"], anchor["p"]), (1800, 600, 1))
        self.assertTrue(anchor["summon"])
        self.assertEqual(anchor["slot"], 5)

    def test_screen_scope_and_agreement_survive_reopen_and_reject_orphans(self):
        screen = actor(11, SCREEN, "Pandemic", end=200)
        flame = actor(11, "GameObject_Phoenix_Q_FlameWallManager_Production", "Phoenix", start=200)
        screen[1]["packet_id"], flame[0]["packet_id"] = 200, 202
        body = actor(12, "Phoenix_PC", "Phoenix")
        effects = scene(screen, flame, body)
        effects.observe(11, 190, "WallActivated", True)
        rows = []

        def point(t, value, wall=screen, **changes):
            row = {
                "time_ms": t,
                "packet_id": t,
                "actor_net_guid": wall[0]["actor_net_guid"],
                "field_name": "MulticastAddSmokeScreenPoint.Translation",
                "compatible_checksum": 2794273677,
                "bit_count": 192,
                "group_path": wall[0]["class_path"] + "_ClassNetCache",
            }
            rows.append(({**row, **changes}, value))

        raw = struct.pack("<3d", 50, 0, 0)
        point(110, "(1,2,3)")
        point(120, "(50,0,0)", raw_bits=raw)
        point(130, "malformed", raw_bits=raw)
        point(131, "(48,0,0)", raw_bits=raw)
        point(132, "(50,0,0)", object_net_guid=75)
        point(133, "(50,0,0)", compatible_checksum=None)
        point(134, "(50,0,0)", raw_bits=b"")
        point(135, "(50,0,0)", body)
        point(136, "(50,0,0)", body)
        point(200, "(55,0,0)", flame, packet_id=201)
        point(200, "(60,0,0)", flame, packet_id=202)
        point(220, None, flame, raw_bits=raw)
        point(601, "(50,0,0)", flame)
        source = SimpleNamespace(fields=lambda _: rows, classes=effects.history, diag=Counter())
        for t, guid, _, name, payload, _ in event_groups(source, None):
            effects.wall_call(guid, t, name, payload)
        effects.attribute({}, [])
        self.assertEqual(source.diag["rejectedWallPoint"], 9)
        self.assertEqual(
            sorted((e["t"], e["end"], e["points"]) for e in effects.zones),
            [(190, 200, [[1, 2], [50, 0]]), (200, 600, [[60, 0], [50, 0]])],
        )

    def test_viper_screen_needs_observed_activations_and_can_restart(self):
        points = [(150, [10, 0, 0]), (160, [20, 0, 0])]
        off = scene(actor(11, SCREEN, "Pandemic"))
        off.wall(11, points)
        self.assertFalse(off.zones)
        effects = scene(actor(11, SCREEN, "Pandemic"))
        effects.observe(11, 100, "Instigator", 30)
        for t, enabled in [(200, True), (220, True), (300, False), (350, True)]:
            effects.observe(11, t, "WallActivated", enabled)
        effects.wall(11, points)
        effects.attribute({30: 1}, [{"agent": "Pandemic"}])
        self.assertEqual(
            [(e["t"], e["end"], e["p"], e["slot"]) for e in effects.zones],
            [(200, 300, 1, 5), (350, 600, 1, 5)],
        )
        self.assertEqual(effects.zones[1]["points"], [[10, 0], [20, 0]])

    def test_a_screen_never_uses_a_future_point_or_instigator(self):
        effects = scene(actor(11, SCREEN, "Pandemic"))
        for t, enabled in [(110, True), (120, False), (130, True), (300, False), (350, True)]:
            effects.observe(11, t, "WallActivated", enabled)
        effects.observe(11, 250, "Instigator", 30)
        effects.wall(11, [(150, [10, 0, 0]), (160, [20, 0, 0])])
        effects.attribute({30: 1}, [{"agent": "Pandemic"}])
        self.assertEqual(
            [(e.get("at"), e.get("p")) for e in effects.zones], [(None, None), (None, None), ([10, 0, 0], 1)]
        )

    def test_tether_without_spawn_requires_a_first_in_life_position(self):
        rows = [
            {"actor_net_guid": 11, "source": "ReplicatedMovement", "time_ms": t, "x": t, "y": 2, "z": 3}
            for t in (80, 150, 180, 600)
        ]
        for direct in [True, False]:
            objects = [
                actor(g, "GameObject_Deadeye_E_Teleporter_Tether", "Deadeye", x=None) for g in (11, 12)
            ]
            effects = scene(*objects, views={} if direct else {"actor_tracks": rows})
            effects.observe(11, 100, "RuntimeRadius", 1800)
            if direct:
                for row in rows:
                    t = row["time_ms"]
                    effects.observe(11, t, "ReplicatedMovement", json.dumps({"location": [t, 2, 3]}))
            effects.attach_movement()
            effects.attribute({}, [])
            (e,) = effects.zones
            self.assertEqual((e["openedAt"], e["t"], e["end"], e["radius"]), (100, 150, 600, 1800))
            self.assertEqual((e["at"], e["motion"]), ([150, 2, 3], [180, 180, 2, 3]))
            self.assertEqual(effects.diag["noEffectPosition"], 1)

    def test_post_death_smoke_requires_a_consistent_proxy(self):
        for owner, expected in ((10, 1), (20, None)):
            effects = scene(
                actor(11, "Smonk_PostDeath_PC", "Smonk", start=50),
                actor(12, "GameObject_Smonk_NewSmoke_PDS", "Smonk"),
            )
            effects.observe(11, 60, "Instigator", 10)
            effects.observe(11, 60, "Owner", owner)
            effects.observe(12, 100, "Instigator", 11)
            effects.attribute({10: 1, 20: 2}, [{"agent": "Smonk"}, {"agent": "Smonk"}])
            self.assertEqual(effects.zones[0].get("p"), expected)

    def test_tripwire_requires_two_unique_endpoints_with_same_ownership(self):
        name = "GameObject_Gumshoe_E_TripWire"
        for owner, connected in ((31, True), (32, False)):
            effects = scene(
                actor(11, name, "Gumshoe"), actor(12, name + "_SecondWire", "Gumshoe", end=450, x=350)
            )
            for guid, ref in [(11, 31), (12, owner)]:
                effects.observe(guid, 100, "Owner", ref)
                effects.observe(guid, 100, "Instigator", 10)
            effects.attribute({10: 1}, [{"agent": "Gumshoe"}])
            self.assertEqual(len(effects.zones), 1)
            event = effects.zones[0]
            self.assertEqual(event.get("points"), [[0, 100], [350, 100]] if connected else None)
            self.assertEqual(event["end"], 450 if connected else 600)

    def test_barrier_sections_keep_their_own_close_times(self):
        effects = scene(
            actor(11, BARRIER, "Thorne"),
            actor(12, SECTION, "Thorne", end=450),
            actor(13, SECTION, "Thorne", x=260, yaw=90),
        )
        for guid in (12, 13):
            effects.observe(guid, 100, "Owner", 11)
        effects.observe(12, 95, "IsAlive_0", False)
        effects.observe(12, 240, "IsAlive_0", False)
        effects.observe(12, 241, "IsAlive_0", False)
        effects.observe(13, 205, "IsAlive_0", True)
        effects.attribute({}, [])
        self.assertEqual(len(effects.zones), 1)
        first, second = effects.zones[0]["segments"]
        self.assertEqual(first, {"t": 100, "end": 240, "points": [[0, 230], [0, -30]]})
        self.assertEqual(second["end"], 600)
        self.assertAlmostEqual(second["points"][0][0], 130)

    def test_wall_vectors_are_scoped_to_the_actor_layout_and_progress_from_spawn(self):
        tunnel = actor(11, "GameObject_Sprinter_4_Tunnel", "Sprinter")
        effects = scene(tunnel)
        base = {
            "actor_net_guid": 11,
            "field_name": "MulticastAddTunnelPoint.Translation",
            "compatible_checksum": 1558103964,
            "bit_count": 192,
            "group_path": tunnel[0]["class_path"] + "_ClassNetCache",
        }
        rows = []

        def point(t, x, y=100, **changes):
            raw = struct.pack("<3d", x, y, 7)
            rows.append(({**base, "time_ms": t, "raw_bits": raw, **changes}, None))

        point(100, 125)
        point(105, 0)
        point(110, 125, compatible_checksum=0)
        point(111, 125, bit_count=191)
        point(112, 125, object_net_guid=33)
        point(113, 125, group_path="other")
        point(114, 125, raw_bits=b"")
        point(115, 100)
        point(116, 125, 1000)
        point(120, 125)
        point(125, 375)
        source = SimpleNamespace(fields=lambda _: rows, classes=effects.classes, diag=Counter())
        for t, guid, _, name, payload, _ in event_groups(source, None):
            effects.wall_call(guid, t, name, payload)
        effects.attribute({}, [])
        wall = effects.zones[0]
        self.assertEqual(wall["wallPath"], "centerline")
        self.assertEqual(wall["times"], [105, 120, 125])
        self.assertEqual(wall["points"], [[0, 100], [125, 100], [375, 100]])

    def test_mesh_destinations_and_wall_endpoints_require_both_points_at_spawn(self):
        effects = scene(
            actor(11, "GameObject_Nox_Wall", "Nox"),
            actor(12, "GameObject_CableJam_CableDeployer_Precomputed", "Cable"),
            actor(13, "GameObject_Mage_Q_WallManager", "Mage"),
        )
        at, end = [0, 100, 0], [500, 100, 2]
        name = "MulticastInitializeWall"
        effects.wall_call(11, 100, name, {"WallStartLocation": at})
        effects.wall_call(11, 100, name, {"WallStartLocation": end, "WallEndLocation": at})
        effects.wall_call(11, 100, name, {"WallEndLocation": end, "WallStartLocation": at})
        effects.wall_call(11, 110, name, {"WallEndLocation": end, "WallStartLocation": at})
        effects.wall_call(12, 100, "MulticastInitialize", {"Destination": end, "RootLocation": at})
        effects.wall_call(13, 135, "MulticastAddAnchor", {"Translation": end})
        effects.attribute({}, [])
        wall, mesh, tide = effects.zones
        self.assertEqual(wall["points"], [at[:2], end[:2]])
        self.assertEqual(mesh["points"], wall["points"])
        self.assertEqual(mesh["wallPath"], "planned")
        self.assertEqual(tide["times"], [135])

    def test_deployables_do_not_count_as_casts_or_repeated_scan_pulses(self):
        bolt = actor(21, "GameObject_Hunter_Q_SonarBolt", "Hunter")
        scan = actor(22, "GameObject_Hunter_Q_SonarPing", "Hunter")
        eye = actor(23, "GameObject_BountyHunter_E_LoSReveal_Source_Reactivate", "BountyHunter")
        incomplete = actor(24, "GameObject_Deadeye_E_Teleporter_Tether", "Deadeye")[:1]
        effects = scene(bolt, scan, eye, incomplete)
        self.assertEqual([e["slot"] for e in effects.zones], [5, 5])
        self.assertTrue(all(e["summon"] and e["referenceRadius"] == 3000 for e in effects.zones))

    def test_motion_uses_latest_observation_without_crossing_actor_reopens(self):
        samples = [
            {"actor_net_guid": 11, "source": "ReplicatedMovement", "time_ms": t, "x": t, "y": 0, "z": 0}
            for t in (110, 160, 750)
        ]
        effects = scene(
            actor(11, "GroundPickup", "Hunter"),
            actor(11, "GroundPickup", "Hunter", 700, 900, 35),
            views={"actor_tracks": samples},
        )
        self.assertEqual(effects.dropped(11, 130, None), {"at": [110, 0, 0], "motion": [160, 160, 0, 0]})
        self.assertEqual(effects.dropped(11, 710, None), {"at": [35, 100, 50], "motion": [750, 750, 0, 0]})
        self.assertEqual(effects.end(11, 110), 600)
        self.assertEqual(effects.end(11, 710), 900)


class TargetingTests(unittest.TestCase):
    def setUp(self):
        self.actors = scene(actor(70, "Smonk_PostDeath_PC", "Smonk"))
        self.players = [{"agent": "Smonk"}, {"agent": "Sarge"}]
        self.path = "/Game/Characters/Smonk/Ability_Smonk_E_MapTargetSmokeV2_C"

    def row(self, t, mode, *points):
        return {
            "mode": mode,
            "time_ms": t,
            "ability": 25,
            "path": self.path,
            "owner": 10,
            "subject": "local",
            "points": points,
            "round": 1,
            "source": "typed row",
        }

    def project(self, rows, rounds=()):
        tracks = [{"p": 1, "samples": [90, 10, 0, 0, 90, 0, 100, 20, 1, 0, 100, 1]}]
        return list(
            map_targets(rows, self.actors, self.players, {10: 1, 11: 1, 20: 2}, {"local": 1}, tracks, rounds)
        )

    def test_cursors_require_continuous_ownership_life_and_round(self):
        name = "Ability_Smonk_E_MapTargetSmokeV2"
        self.actors = scene(actor(25, name, "Smonk", 100, 350), actor(25, name, "Smonk", 370, 1000))

        def cursor(t, **changes):
            return dict(self.row(t, "cursor", (t, 1, 0)), **changes)

        events = self.project(
            [
                cursor(100),
                cursor(120, ability=26),
                cursor(200, owner=None),
                cursor(260, ability=26),
                cursor(300),
                cursor(380),
                cursor(390, owner=11),
                cursor(400, owner=11),
                cursor(510, owner=11),
                cursor(520, owner=11, round=2),
                self.row(550, "single", (0, 0, 0)),
            ],
            [{"start": 0}, {"start": 500}],
        )
        self.assertEqual(
            [(e["t"], e.get("end")) for e in events],
            [(550, None), (100, 101), (300, 301), (380, 381), (390, 401), (510, 511), (520, 521), (120, 261)],
        )
        self.assertEqual(self.actors.diag["unplacedTarget"], 1)

    def test_cursor_run_omits_missing_positions_and_gaps(self):
        records = [
            self.row(100, "cursor", (10, 20, 30)),
            self.row(145, "cursor", (40, 50, 60)),
            self.row(145, "cursor", (44, 56, 68)),
            self.row(170, "cursor", (6000000, 5000000, 0)),
            self.row(198, "cursor", (88, 77, 66)),
            self.row(750, "cursor", (95, 65, 81)),
        ]
        a, b, c = self.project(records)
        self.assertEqual(a["at"], [10, 20, 30])
        self.assertEqual(a["motion"], [145, 44, 56, 68])
        self.assertEqual([a["end"], b["end"], c["end"]], [146, 199, 751])
        self.assertEqual(self.actors.diag["offMapCursor"], 1)

    def test_confirmed_calls_keep_their_own_role_and_require_consistent_caster_evidence(self):
        one = self.row(160, "single", (5, 6, 7))
        two = self.row(160, "multi", (5, 6, 7), (8, 9, 10))
        post = dict(one, owner=70, subject=None, path="/Game/Characters/Smonk/Ability_Smonk_E_PostDeath_C")
        self.actors.observe(70, 150, "Instigator", 10)
        events = self.project(
            [
                one,
                two,
                dict(one, owner=20),
                dict(two, source="unrecognized"),
                dict(two, source="child rows (window disagrees)"),
                dict(one, points=[None]),
                dict(post, time_ms=149),
                post,
            ]
        )
        self.assertEqual([e["targeting"] for e in events], ["single", "multi", "single"])
        self.assertEqual(events[1]["points"], [[5, 6], [8, 9]])
        self.assertTrue(all(e["p"] == 1 and e["slot"] == 5 for e in events))
        self.assertEqual(self.actors.diag["unplacedTarget"], 5)
