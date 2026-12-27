import json
import sys
import unittest
from collections import Counter
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fixtures import ExportCase
from test_effects import actor, scene
from vrfview_bridge import pack
from vrfview_bridge.effects import MEASURED_PATCHES
from vrfview_bridge.source import CLASSES, _unique_fields
from vrfview_bridge.spec_catalog import _index, class_key, resolve_event, resolve_spec

REFERENCE = CLASSES["reference"]
BASELINE = {"region": "global", "ruleset": "pc-standard"}


def path_for(key):
    agent, folders, package, _, _, *stem = REFERENCE["classKeys"][key]
    return f"/Game/Characters/{agent}/S0/{'/'.join(folders)}/{package}.{(stem or [package])[0]}_C"


def root(key, guid=10, **kwargs):
    agent, _, name, *_ = REFERENCE["classKeys"][key]
    rows = actor(guid, name, agent, **kwargs)
    rows[0]["class_path"] = path_for(key)
    return rows


class CatalogTests(unittest.TestCase):
    def test_all_intervals_and_bindings(self):
        self.assertEqual((len(REFERENCE["rows"]), len(REFERENCE["classKeys"])), (35, 27))
        builds = REFERENCE["builds"]
        self.assertEqual(len(builds), 28)
        expected = {}
        for row in REFERENCE["rows"]:
            key = row["classKey"]
            first, last = map(builds.index, row["buildRange"])
            for build in builds[first : last + 1]:
                self.assertNotIn((key, build), expected)
                expected[key, build] = row
        self.assertEqual(len(expected), 179)
        for key in REFERENCE["classKeys"]:
            path = path_for(key)
            self.assertEqual(class_key(path), key)
            for build in builds:
                row = expected.get((key, build))
                phase = (
                    row["purpose"]
                    if row
                    else next((r["purpose"] for r in REFERENCE["rows"] if r["classKey"] == key), "piece")
                )
                result = resolve_spec(key, build, phase=phase, **BASELINE)
                other = resolve_spec(path, "++Ares-Core+release-" + build, phase=phase, **BASELINE)
                self.assertIs(result, other)
                if row:
                    self.assertEqual(dict(result, buildRange=list(result["buildRange"])), row)
                    self.assertIsNone(resolve_spec(key, build, phase="other", **BASELINE))
                else:
                    self.assertIsNone(result)
        current = Counter(r["render"] for (k, b), r in expected.items() if b == "13.11")
        self.assertEqual(current, {"detail": 10, "radius": 13, "segment": 1, "band": 1})

    def test_only_explicit_scope_and_reviewed_transitions(self):
        for build in (
            None,
            [],
            "13.1",
            "13.03",
            "13.07",
            "11.07b",
            "13.12",
            "13.11\n",
            " 13.11",
            "++Ares-Core+release-china-13.11",
            "13.11.0",
            "13.11" * 100,
        ):
            self.assertIsNone(resolve_spec("sky", build, phase="smoke", **BASELINE))
        for key in (None, [], "piece", "Sky", "sky ", "sky\n", "unknown", "a" * 513):
            self.assertIsNone(resolve_spec(key, "13.11", phase="smoke", **BASELINE))
        for field, value in (
            ("region", "china"),
            ("region", None),
            ("ruleset", "console"),
            ("ruleset", None),
        ):
            self.assertIsNone(resolve_spec("sky", "13.11", phase="smoke", **{**BASELINE, field: value}))
        for key, phase, build, field, value in (
            ("sky", "smoke", "13.11", "radiusCm", 415),
            ("choke", "detect", "13.11", "radiusCm", 658),
            ("cove", "smoke", "12.01", "durationMs", 15000),
            ("cove", "smoke", "12.02", "durationMs", 19250),
            ("swarm", "damage", "12.11", "durationMs", 4000),
            ("swarm", "damage", "13.00", "durationMs", 5000),
            ("wireE", "trigger", "11.07", "windupMs", 1500),
            ("wireE", "trigger", "11.08", "windupMs", 900),
            ("wire4", "trigger", "13.01", "windupMs", 700),
        ):
            spec = resolve_spec(key, build, phase=phase, **BASELINE)
            self.assertEqual(spec[field], value)
            with self.assertRaises(TypeError):
                spec[field] = 0

    def test_bad_local_data_cannot_be_activated(self):
        with self.assertRaises(ValueError):
            json.loads('{"x":1,"x":2}', object_pairs_hook=_unique_fields)
        for changes in (
            {"radiusCm": False},
            {"radiusCm": 0},
            {"radiusCm": "415"},
            {"radiusCm": 1.2},
            {"innerRadiusCm": 415},
            {"source": "missing"},
            {"purpose": "trigger"},
            {"render": "detail"},
            {"buildRange": ["13.11", "13.10"]},
            {"buildRange": ["13.03", "13.10"]},
            {"buildRange": ["11.06", "13.11"]},
            {"fieldSources": {"widthCm": "p8.09"}},
        ):
            invalid = deepcopy(REFERENCE)
            invalid["rows"][0].update(changes)
            with self.assertRaises(ValueError):
                _index(invalid)
        invalid = deepcopy(REFERENCE)
        invalid["classKeys"]["alias"] = [*invalid["classKeys"]["sky"], "Other"]
        with self.assertRaises(ValueError):
            _index(invalid)

    def test_exact_packages_and_exports_only(self):
        path = path_for("ruse")
        for changed in (
            path.lower(),
            path.split(".")[0],
            path + "_C",
            path.replace("MapTargetSmoke/", ""),
            path.replace("_NewSmoke.", "_NewSmoke_PDS."),
            path.replace("_NewSmoke_C", "_NewSmoke_PDS_C"),
            path_for("nebula").replace("SmokeZone", "SmokeZone_Fake"),
            "/Game/Characters/Iris/S0/Ability_X/GameObject_Iris_X_SonicWave.GameObject_Iris_X_SonicWave_C",
            "/Game/Characters/Iris/S0/Ability_X/SonicWave/GameObject_Iris_X_SonicWave.GameObject_Iris_X_SonicWave_C",
        ):
            self.assertIsNone(class_key(changed))
        for key, (_, _, _, _, kind) in REFERENCE["classKeys"].items():
            if key in ("piece", "screen", "barrier"):
                continue
            effects = scene(root(key))
            effects.attribute({}, [])
            (event,) = effects.zones
            self.assertEqual((event["kind"], event["specKey"]), (kind, key))
            self.assertNotIn("referenceRadius", event)
            self.assertNotIn("radius", event)
            self.assertNotIn("class_path", event)
            self.assertEqual(event["end"], 600)

    def test_event_keys_cannot_be_guessed_or_override_measurements(self):
        base = {"kind": "smoke", "slot": 5, "at": [1, 2, 3], "t": 3, "specKey": "sky"}

        def compare(event, caster=None):
            return resolve_event(event, "13.11", phase="smoke", caster_agent=caster, **BASELINE)

        before = deepcopy(base)
        self.assertEqual(compare(base)["radiusCm"], 415)
        self.assertEqual(base, before)
        self.assertEqual(compare(dict(base, p=1), "Sarge")["radiusCm"], 415)
        for fields in (
            {"p": 1},
            {"effectAgent": "Mage"},
            {"kind": "ground"},
            {"slot": 4},
            {"slot": 5.0},
            {"radius": 390},
            {"emptyPatch": True},
            {"points": [[0, 1]]},
            {"specKey": path_for("sky")},
            {"specKey": "piece"},
            {"specKey": None, "referenceRadius": 415},
        ):
            self.assertIsNone(compare(dict(base, **fields)))
        self.assertIsNone(compare(base, "Mage"))
        effects = scene(root("sky"))
        effects.observe(10, 100, "Instigator", 20)
        effects.attribute({20: 1}, [{"agent": "Mage"}, {"agent": "Sarge"}])
        self.assertNotIn("specKey", effects.zones[0])

    def test_screen_repeated_toggles_and_barrier_part_proof(self):
        effects = scene(root("screen"))
        for time, value in ((200, True), (220, False), (250, True)):
            effects.observe(10, time, "WallActivated", value)
        effects.wall(10, [(110, [1, 2, 3]), (120, [4, 5, 6])])
        effects.attribute({}, [])
        self.assertEqual(
            [(e["specKey"], e["t"], e["end"]) for e in effects.zones],
            [("screen", 200, 220), ("screen", 250, 600)],
        )
        spec = resolve_event(effects.zones[0], "13.11", phase="pathCap", **BASELINE)
        self.assertEqual((spec["maxLengthCm"], spec["render"]), (6000, "detail"))
        self.assertEqual(effects.zones[0]["points"], [[1, 2], [4, 5]])
        for count in (0, 1, 2):
            pieces = [root("piece", 11), root("piece", 12)]
            pieces[1][0]["class_path"] = path_for("piece").replace("Ability_E", "Other")
            effects = scene(root("barrier"), *pieces[:count])
            for child in (11, 12):
                effects.observe(child, 100, "Owner", 10)
            effects.attribute({}, [])
            (wall,) = effects.zones
            self.assertEqual(wall.get("specKey"), "barrier" if count == 1 else None)
            self.assertEqual(len(wall.get("segments", [])), count)
            for segment in wall.get("segments", []):
                self.assertNotIn("specKey", segment)

    def test_all_patch_owners_survive_absent_and_zero_legacy_radii(self):
        self.assertEqual(
            MEASURED_PATCHES,
            {
                "Patch_Aggrobot_C_ExplodeyPatch",
                "Patch_Cable_4_NetToss",
                "Patch_NetToss",
                "Patch_Deadeye_E_Slow_Large",
                "Patch_Nox_BarbedWire",
                "Patch_Pandemic_AcidMolotov_NewMolotov",
                "Patch_Phoenix_MolotovFire",
                "Patch_Sarge_Q_Molotov_Production",
            },
        )
        for name in MEASURED_PATCHES:
            placement = CLASSES["placements"][name]
            original = placement[:]
            self.addCleanup(placement.__setitem__, slice(None), original)
            for tail in ([], [0]):
                placement[3:] = tail
                for radius in (0, 415):
                    rows = actor(10, name, placement[0], x=None if radius == 0 else 7)
                    row = {
                        "actor_net_guid": 10,
                        "class_path": rows[0]["class_path"],
                        "object_net_guid": 12,
                        "time_ms": 100,
                        "radius": radius,
                        "empty": radius == 0,
                    }
                    effects = scene(rows, views={"patch_geometry": [row]}, registry={12: ("PatchVolume", 10)})
                    effects.attribute({}, [])
                    (event,) = effects.zones
                    self.assertNotIn("referenceRadius", event)
                    if radius:
                        self.assertEqual(event["radius"], radius)
                    else:
                        self.assertTrue(event["emptyPatch"])
                        for field in ("at", "radius", "specKey"):
                            self.assertNotIn(field, event)

    def test_unlocated_measurement_stays_in_the_log_without_a_fabricated_center(self):
        rows = root("mosh", x=None)
        patch = dict(rows[0], object_net_guid=12, radius=585)
        effects = scene(rows, views={"patch_geometry": [patch]}, registry={12: ("PatchVolume", 10)})
        effects.attribute({}, [])
        (event,) = effects.zones
        self.assertEqual(event["radius"], 585)
        self.assertNotIn("at", event)
        self.assertNotIn("referenceRadius", event)
        self.assertEqual(effects.diag["noEffectPosition"], 1)

    def test_conflicting_extractor_class_cannot_displace_an_empty_owner(self):
        rows = root("mosh", x=None)
        patch = dict(rows[0], object_net_guid=12, radius=0, empty=True)
        report = dict(rows[0], class_path=path_for("sky"), actor_kind="zone", open_ms=100, close_ms=600)
        views = {"active_effects": [report], "patch_geometry": [patch]}
        effects = scene(rows, views=views, registry={12: ("PatchVolume", 10)})
        effects.attribute({}, [])
        (event,) = effects.zones
        self.assertTrue(event["emptyPatch"])
        self.assertEqual(event["kind"], "ground")
        self.assertNotIn("specKey", event)
        effects = scene(root("mosh"), views={"patch_geometry": [patch]}, registry={12: ("PatchVolume", 30)})
        effects.attribute({}, [])
        self.assertNotIn("specKey", effects.zones[0])
        self.assertNotIn("emptyPatch", effects.zones[0])

    def test_conflicting_and_unverified_zero_readings_suppress_reference(self):
        row = {"actor_net_guid": 10, "class_path": path_for("mosh"), "object_net_guid": 12, "time_ms": 100}
        for sizes in ([585], [585, 620], [0], []):
            views = {"patch_geometry": [dict(row, radius=size) for size in sizes]}
            effects = scene(root("mosh"), views=views, registry={12: ("PatchVolume", 10)})
            effects.attribute({}, [])
            (event,) = effects.zones
            self.assertEqual(event.get("radius"), 585 if sizes == [585] else None)
            self.assertNotIn("emptyPatch", event)
            spec = resolve_event(event, "13.11", phase="damageMax", **BASELINE)
            if sizes:
                self.assertIsNone(spec)
            else:
                self.assertEqual(
                    (spec["render"], spec["radiusCm"], spec["innerRadiusCm"]), ("detail", 620, 550)
                )

    def test_wall_dimensions_need_verified_spans_and_never_replace_points(self):
        wall = {"specKey": "shear", "kind": "wall", "slot": 4, "t": 10}
        for length in (0, 99, 100, 1200, 1201):
            event = dict(wall, points=[[0, 0], [0, length]])
            before = deepcopy(event)
            row = resolve_event(event, "13.11", phase="thickness", **BASELINE)
            self.assertEqual(row and row["widthCm"], 100 if 100 <= length <= 1200 else None)
            self.assertEqual(event, before)
        effects = scene(root("barrier"), root("piece", 11, yaw=45))
        effects.observe(11, 100, "Owner", 10)
        effects.attribute({}, [])
        (wall,) = effects.zones
        self.assertEqual(resolve_event(wall, "13.11", phase="piece", **BASELINE)["widthCm"], 150)
        wall["segments"][0]["points"][0][0] += 1
        self.assertIsNone(resolve_event(wall, "13.11", phase="piece", **BASELINE))

    def test_reused_actors_and_disagreeing_reports_do_not_lend_keys(self):
        first = root("sky", end=300)
        later = root("ruse", start=300)
        effects = scene(first, later)
        effects.attribute({}, [])
        self.assertEqual([e["specKey"] for e in effects.zones], ["sky", "ruse"])
        report = dict(first[0], actor_kind="game_object", open_ms=100, close_ms=300)
        other = dict(report, class_path=path_for("nebula"))
        for reports in ([other], [report, other], [other, report]):
            effects = scene(first, views={"active_effects": reports})
            effects.attribute({}, [])
            self.assertNotIn("specKey", effects.zones[0])


class PackSpecTests(ExportCase):
    def test_serialized_identity_only_and_unchanged_evidence(self):
        before = pack(self.root)
        actors = self.read("actors")
        for row in actors:
            if row["actor_net_guid"] == 33 and row["event"] == "open":
                row["class_path"] = path_for("burst")
        self.table("actors", actors)
        doc = pack(self.root)
        self.assertIs(type(doc["version"]), int)
        self.assertEqual(doc["version"], 1)
        smoke = [e for e in doc["events"] if e["kind"] == "smoke"]
        self.assertEqual(
            [(e["t"], e["end"], e["specKey"]) for e in smoke], [(500, 700, "burst"), (2500, 3100, "burst")]
        )
        self.assertEqual(doc["provenance"]["counts"], before["provenance"]["counts"])
        self.assertEqual(doc["provenance"]["layers"], before["provenance"]["layers"])
        self.assertFalse(any(e.get("specKey") for e in doc["events"] if e["kind"] != "smoke"))
        for field in (
            "class_path",
            "referenceRadius",
            "radiusCm",
            "durationMs",
            "https://",
            path_for("burst"),
        ):
            self.assertNotIn(field, json.dumps(doc))
