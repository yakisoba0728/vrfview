"""Tiny invented vrfkit-shaped Parquet tables. No replay or network fixture."""

import gzip
import io
import json
import math
import sys
import tempfile
import unittest
from collections import Counter
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vrfview_bridge import pack
from vrfview_bridge.cli import _run, main, write_bundle
from vrfview_bridge.effects import Effects
from vrfview_bridge.source import Export
from vrfview_bridge.spike import observed_site
from vrfview_bridge.views import _project
from vrfview_bridge.vitals import armor_changes


def fixture(folder):
    folder.mkdir(exist_ok=True)
    manifest = {
        "source_file": "secret-directory/private-input.vrf",
        "friendly_name": "private-account",
        "guid": "private-match",
        "vrfkit_version": "0.9.0",
        "replay_version": "5.3.2",
        "replay_build": "++Ares-Core+release-13.11",
        "duration_ms": 4000,
        "level_names_and_times": [{"name": "/Game/Maps/Terrace/Terrace"}],
        "quality": {
            "content_blocks_lost": 2,
            "net": {"partial_errors": 0},
            "checkpoints": {"fields": 17},
            "message": "private-note",
        },
        "players": [
            {"actor_net_guid": 8, "character_net_guid": 12, "subject": "private-guest"},
            {
                "actor_net_guid": 2,
                "character_net_guid": 20,
                "character_net_guids": [10, 20],
                "subject": "private-host",
            },
        ],
        "net_field_export_groups": [
            {
                "path": "NetworkGameplayTagNodeIndex",
                "fields": [
                    {"handle": 13, "name": "FiringState.FiringPlayerState"},
                    {"handle": 14, "name": "FiringState.AttackVector.1"},
                    {"handle": 15, "name": "FiringState.AttackVector.2"},
                ],
            }
        ],
    }
    (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    def table(name, data):
        pq.write_table(pa.Table.from_pydict(data), folder / (name + ".parquet"), row_group_size=3)

    table(
        "movement",
        {
            "character_net_guid": [10, 12, 10, 20, 20, 12, 12, 12, 77],
            "time_ms": [12, 10, 21, 1901, 1901, 600, 900, 1100, 800],
            "pos_x": [50.0, 75, 51, 85, 86, float("nan"), -50000, 7, 4],
            "pos_y": [18.0, 25, 21, 80, 81, 21, 0, 26, 2],
            "pos_z": [1.25, 2, 78, 123, 144, 0, -49900, 0, 2],
            "yaw": [359.0, 90, 1, 45, 85, 51, 52, float("inf"), 1],
            "pitch": [1.625, 8, 3, 7, 4, 0, 3, 0, 4],
        },
    )
    table(
        "actors",
        {
            "actor_net_guid": [10, 12, 21, 33, 33, 33, 40, 50, 33, 33],
            "time_ms": [0, 0, 10, 500, 600, 700, 800, 900, 2500, 3100],
            "class_path": [
                "/Game/Characters/Hunter/Hunter_PC",
                "/Game/Characters/Wushu/Wushu_PC",
                "/Game/Equippables/Guns/Rifles/AK/Test",
                "/Game/Objects/Zone_Test_Smoke",
                None,
                None,
                "/Game/Bomb/TimedBomb.TimedBomb_C",
                "/Game/Objects/HeavyArmorItem",
                "/Game/Objects/Zone_Test_Smoke",
                None,
            ],
            "spawn_x": [2, 3, 4, 5, None, None, 9, 3, 6, None],
            "spawn_y": [3, 4, 5, 6, None, None, 9, 3, 7, None],
            "spawn_z": [4, 5, 6, 7, None, None, 9, 3, 8, None],
            "event": ["open", "open", "open", "open", "dormant", "close", "open", "open", "open", "close"],
        },
    )
    table(
        "events",
        {
            "group": ["roundStarted", "characterDeath", "spikePlanted", "roundStarted", "spikeExploded"],
            "time1": [10, 600, 800, 2100, 3700],
            "word0": [0, 10, None, 1, None],
            "word1": [None, 12, None, None, None],
            "metadata": ["private-event"] * 5,
        },
    )
    table(
        "net_guids",
        {
            "net_guid": [90, 91],
            "path": ["HealthDamageSection", "AttachedDamageSection"],
            "outer_net_guid": [12, 50],
        },
    )
    fields = []

    def field(t, actor, name, v, group=""):
        row = {
            "time_ms": t,
            "packet_id": t,
            "actor_net_guid": actor,
            "field_name": name,
            "group_path": group,
            "value_i64": None,
            "value_f64": None,
            "value_str": None,
            "value_bool": None,
            "bit_count": 8,
            "compatible_checksum": None,
            "raw_bits": None,
        }
        row[
            {str: "value_str", int: "value_i64", float: "value_f64", bytes: "raw_bits", bool: "value_bool"}[
                type(v)
            ]
        ] = v
        if name == "241":
            row["compatible_checksum"] = 965928656
        fields.append(row)

    field(2, 2, "241", b"\0", "/Script/ShooterGame.BombTeamComponent")
    field(2, 8, "241", b"\1", "/Script/ShooterGame.BombTeamComponent")
    field(4, 2, "Money", 850)
    field(45, 10, "CurrentEquippable", 21)
    field(150, 88, "MulticastSetPhase.NewPhase", 4)
    field(160, 2, "bUltimateActive", False)
    field(170, 2, "bUltimateActive", True)
    field(180, 2, "bUltimateActive", True)
    field(200, 2, "bUltimateActive", False)
    for name, value in (
        ("248", "(20,40,50)"),
        ("ObjectValues", '[{"tag":13,"value":2}]'),
        ("VectorValues", '[{"tag":15,"value":[0.8,0.6,0]},{"tag":14,"value":{"x":1,"y":0,"z":0}}]'),
    ):
        field(530, 88, "ReplayPlayContinuousEffectAtLocation." + name, value)
    for name, value in (
        ("DamagerPlayerState", 2),
        ("EquippableUsed", 21),
        ("DamageDealt", 40.5),
        ("bDamageKilledTarget", True),
        ("DamagedBone", "Head"),
        ("LifeChangeEvents[0].ChangedComponent", 90),
        ("LifeChangeEvents[0].LifeResult", 0.0),
        ("LifeChangeEvents[1].ChangedComponent", 91),
        ("LifeChangeEvents[1].LifeResult", 0.0),
    ):
        field(591, 12, "MulticastNotifyDamage_Point." + name, value)
    field(802, 88, "BombPlantedRPC.PlantLocation", "(4.1,2,5)")
    field(802, 88, "BombPlantedRPC.BombPlanter", 10)
    field(802, 88, "BombPlantedRPC.PlantSite", 1)
    field(805, 40, "TimeRemainingToExplode", 45.0)
    field(1800, 88, "MulticastSetPhase.NewPhase", 5)
    for leaf, v in (
        ("RoundNumber", 0),
        ("RoundResult", "elimination"),
        ("WinningTeam", "Blue"),
        ("WinningTeamRole", "defender"),
    ):
        field(1801, 88, "RoundResults[0]." + leaf, v)
    field(2400, 88, "MulticastSetPhase.NewPhase", 4)
    field(2800, 2, "Money", float("nan"))
    data = pa.Table.from_pylist(fields)
    data = data.set_column(
        data.schema.get_field_index("field_name"), "field_name", data["field_name"].dictionary_encode()
    )
    pq.write_table(data, folder / "fields.parquet", row_group_size=4)
    return manifest


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        self.folder = Path(self.work.name)
        self.export = self.folder / "export"
        self.manifest = fixture(self.export)

    def test_redaction_and_typed_evidence(self):
        doc = pack(self.export)
        self.assertEqual((doc["format"], doc["version"]), ("vrfview", 1))
        raw = json.dumps(doc, allow_nan=False)
        for private in ["private-", "secret-directory", ".vrf", "subject", "actor_net_guid"]:
            self.assertNotIn(private, raw)
        self.assertEqual(doc["players"][0], {"id": 1, "label": "Player 1", "agent": "Hunter", "team": "Red"})
        self.assertEqual(doc["players"][1]["team"], "Blue")
        self.assertEqual(doc["map"]["name"], "Terrace")
        self.assertEqual(
            doc["rounds"][0],
            {
                "number": 1,
                "sourceNumber": 0,
                "start": 10,
                "end": 2100,
                "live": 150,
                "post": 1800,
                "attack": "Red",
                "winner": "Blue",
                "result": "elimination",
            },
        )
        events = {e["kind"]: e for e in doc["events"]}
        self.assertEqual(
            events["kill"], {"t": 600, "kind": "kill", "p": 1, "target": 2, "head": True, "weapon": "Vandal"}
        )
        self.assertEqual(events["shot"]["vector"], [1, 0, 0])
        self.assertEqual(events["shot"]["extraVectors"], [[0.8, 0.6, 0]])
        self.assertEqual(events["plant"]["site"], "B")
        self.assertEqual(events["plant"]["at"], [4.1, 2, 5])
        self.assertEqual([e["end"] for e in doc["events"] if e["kind"] == "smoke"], [700, 3100])
        self.assertEqual(events["ultimate"], {"kind": "ultimate", "p": 1, "t": 170, "end": 200})
        self.assertEqual(doc["provenance"]["counts"]["ultimate"], 1)
        self.assertEqual(doc["provenance"]["layers"]["smoke"], "partial")
        self.assertNotIn("radius", events["smoke"])
        self.assertIn({"t": 591, "p": 2, "hp": 0}, doc["states"])
        self.assertIn({"t": 591, "p": 2, "armor": 0}, doc["states"])

    def test_effect_attribution_uses_the_binding_when_the_effect_opens(self):
        source = Export(self.export)
        for row in source.actors:
            if row["actor_net_guid"] == 33 and row["event"] == "open":
                row["class_path"] = "/Game/Characters/Wushu/Zone_Smoke"
        effects = Effects(source, {})
        effects.observe(33, 500, "Instigator", 12)
        effects.observe(33, 700, "Instigator", 10)
        effects.observe(33, 2500, "Instigator", 12)
        effects.observe(33, 2510, "Instigator", 10)
        effects.attribute({10: 1, 12: 2}, [{"agent": "Hunter"}, {"agent": "Wushu"}])
        self.assertEqual(effects.inherit(33, 500), {"p": 2})
        self.assertEqual(effects.inherit(33, 700), {})
        self.assertEqual(effects.inherit(33, 2600), {"p": 2})
        self.assertNotIn("class_path", json.dumps(effects.zones))

    def test_slow_owner_and_cage_class_can_disambiguate_an_ability(self):
        effects = Effects(Export(self.export), {})
        effects.classes.update(
            {
                70: "/Game/Characters/Deadeye/Gun_Deadeye_X_Giantslayer_C",
                71: "/Game/Characters/Deadeye/GameObject_Deadeye_E_Trap_C",
            }
        )
        for guid, owners, expected in (
            (81, [70], 9),
            (82, [71], 3),
            (83, [], None),
            (84, [70, 71], 3),
            (85, [70, 0], None),
        ):
            for owner in owners:
                effects.observe(guid, 500, "Owner", owner)
            effects.observe(guid, 550, "Owner", 71)
            event = {"t": 500, "end": 700, "kind": "ground"}
            effects.hint(guid, event, {}, [{"agent": "Deadeye"}], "/Game/Characters/Deadeye/Zone_Slow")
            self.assertEqual(event.get("slot"), expected)
            self.assertEqual(event["effectAgent"], "Deadeye")
            self.assertNotIn("p", event)
        trap = {"t": 500, "kind": "trap"}
        effects.hint(85, trap, {}, [{"agent": "Gumshoe"}], "/Game/Characters/Gumshoe/Zone_CyberCage")
        self.assertEqual(trap["slot"], 4)

    def test_blind_source_keeps_only_local_actor_and_observed_slot(self):
        row = {"source": {"instigator_net_guid": 10, "inventory": {"slot": 5}, "body": "private-host"}}
        result = _project("blinds", row)
        self.assertEqual(result["instigator"], 10)
        self.assertEqual(result["slot"], 5)
        self.assertNotIn("private-", json.dumps(result))
        self.assertIsNone(_project("blinds", {"source": None})["instigator"])
        self.assertIsNone(_project("blinds", {"source": {"inventory": {"slot": 6}}})["slot"])

    def test_quality_and_nonfinite(self):
        doc = pack(self.export, hz=0)
        p = doc["provenance"]
        self.assertEqual(p["diagnostics"]["nonFinite"], 3)
        self.assertEqual(p["diagnostics"]["parked"], 1)
        self.assertEqual(p["diagnostics"]["duplicateTimes"], 1)
        self.assertEqual(p["diagnostics"]["unknownPawn"], 1)
        self.assertEqual(p["tables"]["movement"], 9)
        self.assertEqual(p["counts"]["movement"], 4)
        self.assertEqual(
            p["manifest"]["quality"],
            {"content_blocks_lost": 2, "net": {"partial_errors": 0}, "checkpoints": {"fields": 17}},
        )
        self.assertEqual(p["vrfkitVersion"], "0.9.0")
        self.assertEqual(p["layers"]["blind"], "unavailable")
        self.assertEqual(p["projection"], "parquet")
        self.assertEqual(p["counts"]["ultReady"], 0)
        self.assertEqual(p["layers"]["ultReady"], "unavailable")
        self.assertEqual(set(p["counts"]), set(p["layers"]))
        self.assertEqual(p["counts"]["armor"], sum(s.get("armor") is not None for s in doc["states"]))
        self.assertEqual(p["layers"]["shot"], "present")
        self.assertEqual(doc["tracks"][0]["samples"][:6], [12, 50, 18, 1.25, 359, 1.625])
        self.assertEqual(doc["tracks"][0]["samples"][-6:], [1901, 86, 81, 144, 85, 4])

    def test_opt_in_is_explicit_and_narrow(self):
        doc = pack(self.export, redact=False)
        self.assertFalse(doc["provenance"]["redacted"])
        self.assertEqual(doc["players"][0]["label"], "private-host")
        self.assertNotIn("private-input", json.dumps(doc))

    def test_numeric_identity_values_do_not_survive_nested_quality_metadata(self):
        self.manifest["quality"]["details"] = {
            "account_id": 42,
            "MatchId": 43,
            "Replay GUID": 44,
            "subject": 45,
            "player_count": 2,
            "unknown_account_rows": 0,
        }
        (self.export / "manifest.json").write_text(json.dumps(self.manifest), encoding="utf-8")
        safe = pack(self.export)["provenance"]["manifest"]["quality"]["details"]
        self.assertEqual(safe, {"player_count": 2, "unknown_account_rows": 0})

    def test_conflicting_shooter_does_not_replace_server_kill_evidence(self):
        path = self.export / "events.parquet"
        rows = pq.read_table(path).to_pylist()
        rows[1]["word0"] = 12
        pq.write_table(pa.Table.from_pylist(rows), path)
        doc = pack(self.export)
        kill = next(e for e in doc["events"] if e["kind"] == "kill")
        self.assertEqual(kill, {"t": 600, "kind": "kill", "p": 2, "target": 2})
        self.assertEqual(doc["provenance"]["diagnostics"]["unmatchedKillDamage"], 1)

    def test_extra_views_project_motion_and_private_attempts(self):
        tools = self.folder / "tools"
        tools.mkdir()
        (tools / "extract_spike_interactions.py").write_text(
            """import json, sys
from pathlib import Path
data = {"schema_version":1,"counts":{"attempts":2},
        "plant_attempts":[{"planter_net_guid":10,"start_time_ms":700,
                           "end_time_ms":800,"outcome":"planted","subject":"private-host"}],
        "defuse_attempts":[{"defuser_net_guid":12,"start_time_ms":1200,
                            "end_time_ms":1600,"outcome":"cancelled","subject":"private-guest"}]}
Path(sys.argv[sys.argv.index("--out")+1]).write_text(json.dumps(data))
""",
            encoding="utf-8",
        )
        (tools / "extract_active_effects.py").write_text(
            """import pyarrow as pa, pyarrow.parquet as pq, sys
def write(flag, rows):
    pq.write_table(pa.Table.from_pylist(rows),sys.argv[sys.argv.index(flag)+1])
effect={"actor_net_guid":33,"open_ms":500,"close_ms":700,"effect_type":"smoke",
        "actor_kind":"zone","spawn_x":100,"spawn_y":200,"spawn_z":300}
write("--out",[effect,dict(effect,actor_kind="projectile")])
write("--tracks",[{"actor_net_guid":33,"time_ms":t,"source":"ReplicatedMovement",
                   "x":10,"y":20,"z":30} for t in [550,550,552,705]])
""",
            encoding="utf-8",
        )
        doc = pack(self.export, tools=tools)
        self.assertEqual(doc["provenance"]["projection"], "enriched")
        raw = json.dumps(doc, allow_nan=False)
        self.assertNotIn("private-", raw)
        self.assertNotIn("actor_net_guid", raw)
        self.assertEqual(doc["provenance"]["counts"]["smoke"], 1)
        self.assertEqual(doc["provenance"]["counts"]["actorMotion"], 2)
        events = {e["kind"]: e for e in doc["events"]}
        self.assertEqual(events["smoke"]["motion"], [550, 10, 20, 30, 552, 10, 20, 30])
        self.assertEqual(events["planting"]["p"], 1)
        self.assertEqual(
            events["defusing"], {"kind": "defusing", "outcome": "cancelled", "p": 2, "t": 1200, "end": 1600}
        )

    def test_rejected_tools_fall_back_to_parquet(self):
        (self.folder / "extract_spike_interactions.py").write_text("raise SystemExit(1)\n", encoding="utf-8")
        (self.folder / "extract_active_effects.py").write_text("raise SystemExit(2)\n", encoding="utf-8")
        doc = pack(self.export, tools=self.folder)
        self.assertEqual(doc["provenance"]["extractors"]["active_effects"]["status"], "rejected")
        self.assertEqual(doc["provenance"]["counts"]["smoke"], 2)
        self.assertEqual(doc["provenance"]["counts"]["plant"], 1)

    def test_replication_defaults_require_decoded_evidence(self):
        diag = Counter()
        self.assertEqual(observed_site([], True, diag), "A")
        self.assertIsNone(observed_site([], False, diag))
        self.assertIsNone(observed_site([None], True, diag))
        self.assertEqual(observed_site([None, "C"], True, diag), "C")
        self.assertEqual(observed_site(["B", "B"], True, diag), "B")
        self.assertIsNone(observed_site(["A", "B"], True, diag))
        self.assertEqual(
            dict(diag), {"omittedPlantSite": 1, "unknownPlantSite": 2, "conflictingPlantSite": 1}
        )

    def test_armor_transfer_and_life_are_independent(self):
        entries = [
            {"time_ms": 20, "section_net_guid": 5, "character_net_guid": 33, "item_class": "LightArmorItem"},
            {"time_ms": 25, "section_net_guid": 5, "life": 11},
            {"time_ms": 40, "section_net_guid": 8, "character_net_guid": 33, "item_class": "PlasmaArmorItem"},
            {"time_ms": 41, "section_net_guid": 5, "life": 2},
            {"time_ms": 42, "section_net_guid": 5, "character_net_guid": 0, "item_class": "LightArmorItem"},
            {"time_ms": 80, "section_net_guid": 8, "life": 6.5},
            {"time_ms": 82, "section_net_guid": 8, "character_net_guid": 0, "item_class": "PlasmaArmorItem"},
        ]
        diag = {"unplacedArmorLife": 0}
        self.assertEqual(
            list(armor_changes(entries, {33: 1}, diag)),
            [
                {"t": 20, "p": 1, "armorType": "Light", "armor": None},
                {"t": 25, "p": 1, "armor": 11},
                {"t": 40, "p": 1, "armorType": "Plasma", "armor": None},
                {"t": 80, "p": 1, "armor": 6.5},
                {"t": 82, "p": 1, "armorType": None, "armor": None},
            ],
        )
        self.assertEqual(diag["unplacedArmorLife"], 1)

    def test_unavailable_layers_remain_visible(self):
        for table in ("actors", "fields", "events", "net_guids"):
            (self.export / (table + ".parquet")).unlink()
        doc = pack(self.export, tools=self.folder)
        self.assertEqual(len(doc["rounds"]), 1)
        self.assertEqual(doc["provenance"]["layers"]["rounds"], "partial")
        self.assertEqual(doc["provenance"]["layers"]["smoke"], "unavailable")
        self.assertEqual(doc["provenance"]["extractors"]["firing"]["status"], "missing")

    def test_strict_transaction_and_deterministic_gzip(self):
        doc = pack(self.export)
        target = self.folder / "view.json.gz"
        write_bundle(doc, target)
        data = target.read_bytes()
        self.assertEqual(json.loads(gzip.decompress(data)), doc)
        write_bundle(doc, target)
        self.assertEqual(target.read_bytes(), data)
        with self.assertRaises(ValueError):
            write_bundle({"bad": math.inf}, target)
        self.assertEqual(target.read_bytes(), data)

    def test_cli_creates_plain_json(self):
        dest = self.folder / "view.json"
        with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
            self.assertEqual(main(["--export", str(self.export), "--out", str(dest)]), 0)
        self.assertEqual(json.loads(dest.read_bytes()), pack(self.export))

    def test_cli_temp_export_cleanup(self):
        fake = self.folder / "test tool.py"
        fake.write_text(
            """import shutil, sys
from pathlib import Path
root = Path(__file__).parent
if sys.argv[1:] == ["--version"]:
    print("vrfkit 8.1.2")
    sys.exit(0)
if sys.argv[1:5] != ["export", str((root / "fake.vrf").resolve()), "--checkpoints", "--out"]:
    sys.exit(3)
(root / "where").write_text(sys.argv[5], encoding="utf-8")
shutil.copytree(root / "export", sys.argv[5])
sys.exit(int((root / "fail").exists()))
""",
            encoding="utf-8",
        )

        def launch(args, capture=False):
            self.assertEqual(args[0], str(fake))
            return _run([sys.executable, *args], capture)

        target = self.folder / "view.json"
        args = ["--vrf", str(self.folder / "fake.vrf"), "--vrfkit", str(fake), "--out", str(target)]
        for status in (0, 2):
            with (
                patch("vrfview_bridge.cli._run", launch),
                redirect_stderr(io.StringIO()),
                redirect_stdout(io.StringIO()),
            ):
                self.assertEqual(main(args), status)
            where = self.folder / "where"
            self.assertFalse(Path(where.read_text(encoding="utf-8")).parent.exists())
            self.assertEqual(json.loads(target.read_bytes())["provenance"]["vrfkitVersion"], "8.1.2")
            where.unlink()
            (self.folder / "fail").touch()


if __name__ == "__main__":
    unittest.main()
