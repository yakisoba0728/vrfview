import gzip
import io
import json
import math
import os
import sys
import unittest
from collections import Counter
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from fixtures import ExportCase
from vrfview_bridge import pack
from vrfview_bridge.cli import _run, main, write_bundle
from vrfview_bridge.effects import Effects
from vrfview_bridge.source import Export
from vrfview_bridge.spike import observed_site
from vrfview_bridge.views import _project
from vrfview_bridge.vitals import armor_changes


class BridgeTests(ExportCase):
    def test_rejected_round_verification_cannot_fall_back_to_disputed_winners(self):
        self.assertEqual(pack(self.root, tools=self.folder)["rounds"][0]["winner"], "Blue")
        (self.folder / "extract_rounds.py").write_text("raise SystemExit(1)\n", encoding="utf-8")
        doc = pack(self.root, tools=self.folder)
        details = doc["provenance"]
        self.assertEqual(details["extractors"]["rounds"]["status"], "rejected")
        self.assertEqual(details["diagnostics"]["rejectedResults"], 1)
        self.assertEqual(details["layers"]["rounds"], "partial")
        self.assertEqual([r["start"] for r in doc["rounds"]], [10, 2100])
        self.assertTrue(all(not {"result", "winner", "attack"}.intersection(r) for r in doc["rounds"]))
        self.assertEqual(sum(e["kind"] == "plant" for e in doc["events"]), 1)
        self.assertTrue(doc["tracks"])

    def test_redaction_and_typed_evidence(self):
        doc = pack(self.root)
        self.assertEqual((doc["format"], doc["version"]), ("vrfview", 1))
        raw = json.dumps(doc, allow_nan=False)
        for private in ["private-", "secret-directory", ".vrf", "subject", "actor_net_guid"]:
            self.assertNotIn(private, raw)
        self.assertEqual(doc["players"][0], {"id": 1, "label": "Player 1", "agent": "Hunter", "team": "Red"})
        self.assertEqual(doc["players"][1]["team"], "Blue")
        self.assertEqual(doc["map"], {"name": "Unknown map"})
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
        source = Export(self.root)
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
        effects = Effects(Export(self.root), {})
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
        doc = pack(self.root, hz=0)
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
        doc = pack(self.root, redact=False)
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
        self.manifest["quality"]["net"].update(timestamp_ticks=30, packets=False, partial_rows=8)
        self.manifest.update(timestamp_ticks=800, stats={"packet_count": 0, "timestamp": 130}, flags=True)
        self.manifest["counts"] = {"fields": {"rpc": 1}, "rpcs": 1.5, "deleted_blocks": -1}
        self.save_manifest()
        safe = pack(self.root)["provenance"]["manifest"]
        self.assertNotIn("details", safe["quality"])
        self.assertEqual(safe["quality"]["net"], {"partial_errors": 0})
        self.assertEqual(safe["stats"], {"packet_count": 0})
        self.assertEqual(safe["counts"], {})
        self.assertNotIn("timestamp_ticks", safe)
        self.assertNotIn("flags", safe)

    def test_public_names_use_only_catalog_entries_and_canonical_case(self):
        self.manifest["level_names_and_times"] = [{"name": "/game/maps/duality/duality"}]
        self.save_manifest()
        rows = self.read("actors")
        rows[0]["class_path"] = "/Game/Characters/PrivateName/PrivateName_PC"
        rows[1]["class_path"] = "/Game/Characters/wUsHu/Wushu_PC"
        self.table("actors", rows)
        doc = pack(self.root)
        self.assertEqual(doc["map"], {"name": "Duality", "url": "/Game/Maps/Duality/Duality"})
        self.assertEqual([p["agent"] for p in doc["players"]], [None, "Wushu"])
        self.assertNotIn("PrivateName", json.dumps(doc))

    def test_mixed_body_classes_withhold_the_agent_without_losing_the_roster(self):
        rows = self.read("actors")
        rows.insert(2, {**rows[1], "actor_net_guid": 20})
        self.table("actors", rows)
        for history in ([10, 20], [20, 10]):
            self.manifest["players"][1]["character_net_guids"] = history
            self.save_manifest()
            doc = pack(self.root)
            self.assertEqual([p["agent"] for p in doc["players"]], [None, "Wushu"])
            self.assertEqual(doc["provenance"]["diagnostics"]["ambiguousAgents"], 1)
            self.assertEqual(doc["provenance"]["layers"]["players"], "present")
            self.assertEqual({track["p"] for track in doc["tracks"]}, {1, 2})

    def test_long_unsegmented_tracks_do_not_imply_teams_sides_or_a_ten_player_limit(self):
        source = self.read("movement")[0]
        for name in ("actors", "fields", "events", "net_guids"):
            (self.root / (name + ".parquet")).unlink()
        for count in (1, 14, 20):
            with self.subTest(players=count):
                self.manifest["duration_ms"] = 720000
                roster = [
                    {"actor_net_guid": 2 * i, "character_net_guid": 100 + 2 * i} for i in range(1, count + 1)
                ]
                self.manifest["players"] = list(reversed(roster))
                self.save_manifest()
                self.table(
                    "movement",
                    [
                        dict(source, time_ms=t, character_net_guid=row["character_net_guid"])
                        for t in (0, 719999)
                        for row in roster
                    ],
                )
                doc = pack(self.root)
                self.assertEqual(len(doc["players"]), count)
                self.assertTrue(all(p["team"] is None and p["agent"] is None for p in doc["players"]))
                self.assertEqual({r["p"] for r in doc["tracks"]}, set(range(1, count + 1)))
                self.assertEqual(doc["provenance"]["counts"]["movement"], 2 * count)
                self.assertEqual(doc["provenance"]["diagnostics"]["unsegmented"], 1)
                (segment,) = doc["rounds"]
                self.assertEqual(segment["start"], 0)
                self.assertGreaterEqual(segment["end"], 719999)
                for key in ("attack", "winner", "result", "live", "post", "sourceNumber"):
                    self.assertIsNone(segment.get(key))

    def test_conflicting_team_component_withholds_the_team_without_reassigning_the_body(self):
        rows = self.read("fields")
        first = next(f for f in rows if f["field_name"] == "241" and f["actor_net_guid"] == 2)
        other = dict(first, time_ms=3, packet_id=3, raw_bits=bytes([1]))
        self.table("fields", [*rows, other])
        doc = pack(self.root)
        self.assertEqual([p["team"] for p in doc["players"]], [None, "Blue"])
        self.assertEqual(doc["provenance"]["diagnostics"]["conflictingTeam"], 1)
        self.assertEqual({track["p"] for track in doc["tracks"]}, {1, 2})
        for invalid in (
            dict(other, group_path="/Script/Fixture.OtherTeam"),
            dict(other, compatible_checksum=0),
            dict(other, raw_bits=bytes([2])),
        ):
            self.table("fields", [*rows, invalid])
            doc = pack(self.root)
            self.assertEqual([p["team"] for p in doc["players"]], ["Red", "Blue"])

    def test_conflicting_shooter_does_not_replace_server_kill_evidence(self):
        rows = self.read("events")
        rows[1]["word0"] = 12
        self.table("events", rows)
        doc = pack(self.root)
        kill = next(e for e in doc["events"] if e["kind"] == "kill")
        self.assertEqual(kill, {"t": 600, "kind": "kill", "p": 2, "target": 2})
        self.assertEqual(doc["provenance"]["diagnostics"]["unmatchedKillDamage"], 1)

    def test_extra_views_project_motion_and_private_attempts(self):
        tools = self.folder / "tools"
        tools.mkdir()
        (tools / "extract_spike_interactions.py").write_text(
            """import json, sys
from pathlib import Path
data = {"schema_version":1,"counts":{"attempts":2,"timestamp_ticks":15,"private_label":1,"plant RPC calls":False},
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
        doc = pack(self.root, tools=tools)
        self.assertEqual(doc["provenance"]["projection"], "enriched")
        self.assertEqual(doc["provenance"]["extractors"]["spike_interactions"]["counts"], {"attempts": 2})
        raw = json.dumps(doc, allow_nan=False)
        self.assertNotIn("private-", raw)
        self.assertNotIn("actor_net_guid", raw)
        self.assertEqual(doc["provenance"]["counts"]["smoke"], 1)
        self.assertEqual(doc["provenance"]["counts"]["actorMotion"], 1)
        events = {e["kind"]: e for e in doc["events"]}
        self.assertEqual(events["smoke"]["motion"], [550, 10, 20, 30])
        self.assertEqual(events["planting"]["p"], 1)
        self.assertEqual(
            events["defusing"], {"kind": "defusing", "outcome": "cancelled", "p": 2, "t": 1200, "end": 1600}
        )

    def test_rejected_tools_fall_back_to_parquet(self):
        (self.folder / "extract_spike_interactions.py").write_text("raise SystemExit(1)\n", encoding="utf-8")
        (self.folder / "extract_active_effects.py").write_text("raise SystemExit(2)\n", encoding="utf-8")
        doc = pack(self.root, tools=self.folder)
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
            (self.root / (table + ".parquet")).unlink()
        doc = pack(self.root, tools=self.folder)
        self.assertEqual(len(doc["rounds"]), 1)
        self.assertEqual(doc["provenance"]["layers"]["rounds"], "partial")
        self.assertEqual(doc["provenance"]["layers"]["smoke"], "unavailable")
        self.assertEqual(doc["provenance"]["extractors"]["firing"]["status"], "missing")

    def test_strict_transaction_and_deterministic_gzip(self):
        doc = pack(self.root)
        target = self.folder / "view.json.gz"
        write_bundle(doc, target)
        data = target.read_bytes()
        self.assertEqual(json.loads(gzip.decompress(data)), doc)
        write_bundle(doc, target)
        self.assertEqual(target.read_bytes(), data)
        with self.assertRaises(ValueError):
            write_bundle({"bad": math.inf}, target)
        self.assertEqual(target.read_bytes(), data)

    def test_atomic_publish_keeps_plain_and_gzip_bundles_private(self):
        before = os.umask(0)
        try:
            for name in ("view.json", "view.json.gz"):
                target = self.folder / name
                target.write_bytes(b"old")
                write_bundle({"version": 1}, target)
                if os.name == "posix":
                    self.assertEqual(target.stat().st_mode & 0o777, 0o600)
                prior = target.read_bytes()
                with (
                    patch("pathlib.Path.chmod", side_effect=PermissionError),
                    self.assertRaises(PermissionError),
                ):
                    write_bundle({"version": 2}, target)
                self.assertEqual(target.read_bytes(), prior)
        finally:
            os.umask(before)

    def test_cli_creates_plain_json(self):
        dest = self.folder / "view.json"
        with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
            self.assertEqual(main(["--export", str(self.root), "--out", str(dest)]), 0)
        self.assertEqual(json.loads(dest.read_bytes()), pack(self.root))

    def cli_rejects(self, *args):
        errors = io.StringIO()
        with redirect_stderr(errors), redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as raised:
            main([str(arg) for arg in args])
        self.assertEqual(raised.exception.code, 2)
        self.assertNotIn(str(self.folder), errors.getvalue())

    def test_cli_protects_source_directories_reserved_names_and_hard_links(self):
        source = self.root / "manifest.json"
        before = source.read_bytes()
        for name in ("manifest.json", "Manifest.json", "MANIFEST.JSON", "Manifest.json.GZ"):
            dest = self.folder / name
            self.cli_rejects("--export", self.root, "-o", dest)
            with self.assertRaises(ValueError):
                write_bundle({}, dest)
            self.assertFalse(dest.exists())
        for dest in (self.root / "Manifest.json", self.root / "nested" / "review.json.gz"):
            self.cli_rejects("--export", self.root, "--output", dest)
        self.assertFalse((self.root / "nested").exists())
        alias = self.folder / "alias.json"
        alias.hardlink_to(source)
        self.cli_rejects("--export", self.root, "-o", alias)
        self.cli_rejects("--vrf", source, "--out", alias)
        self.assertTrue(source.samefile(alias))
        self.assertEqual(source.read_bytes(), before)

    def test_cli_redaction_is_explicit_and_the_receipt_is_ascii(self):
        dest = self.folder / "리플레이.JSON.GZ"
        args = ["--export", str(self.root), "--out", str(dest)]
        for flags in (["--no"], ["--no-r"], ["--redact", "--no-redact"], ["--no-redact", "--redact"]):
            self.cli_rejects(*args, *flags)
            self.assertFalse(dest.exists())
        for flags, anonymous in (([], True), (["--redact"], True), (["--no-redact"], False)):
            buffer = io.BytesIO()
            errors = io.StringIO()

            def publish(doc, path, errors=errors, anonymous=anonymous):
                self.assertEqual("Private bundle." in errors.getvalue(), not anonymous)
                write_bundle(doc, path)

            with (
                io.TextIOWrapper(buffer, encoding="ascii", write_through=True) as stream,
                redirect_stdout(stream),
                redirect_stderr(errors),
                patch("vrfview_bridge.cli.write_bundle", publish),
            ):
                self.assertEqual(main([*args, *flags]), 0)
                self.assertIn(f"{dest.stat().st_size} bytes", buffer.getvalue().decode("ascii"))
            doc = json.loads(gzip.decompress(dest.read_bytes()))
            self.assertEqual(doc["provenance"]["redacted"], anonymous)
            self.assertEqual("private-guest" in json.dumps(doc), not anonymous)

    def test_cli_bounds_malformed_inputs_without_echoing_arguments(self):
        args = ["--export", str(self.root), "--out", str(self.folder / "review.json")]
        self.cli_rejects(*args, "--hz", self.folder / "private")
        self.cli_rejects(*args, self.folder / "private")
        for method, exception in [
            ("pathlib.Path.resolve", RuntimeError("private input")),
            ("vrfview_bridge.cli.pack", ValueError("Export private input")),
            ("vrfview_bridge.cli.pack", AttributeError("private input")),
        ]:
            errors = io.StringIO()
            with patch(method, side_effect=exception), redirect_stderr(errors):
                self.assertEqual(main(args), 2)
            self.assertNotIn("private", errors.getvalue())
            self.assertLess(len(errors.getvalue()), 200)

    def test_malformed_tag_exports_leave_shot_tags_unavailable(self):
        for fields in ([None], 4, [{"handle": 13, "name": 99}]):
            self.manifest["net_field_export_groups"] = [
                None,
                {"path": "NetworkGameplayTagNodeIndex", "fields": fields},
            ]
            self.save_manifest()
            self.assertEqual(pack(self.root)["provenance"]["layers"]["shot"], "unavailable")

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
                redirect_stderr(io.StringIO()) as errors,
                redirect_stdout(io.StringIO()),
            ):
                self.assertEqual(main(args), status)
                self.assertNotIn(str(self.folder), errors.getvalue())
            where = self.folder / "where"
            self.assertFalse(Path(where.read_text(encoding="utf-8")).parent.exists())
            self.assertEqual(json.loads(target.read_bytes())["provenance"]["vrfkitVersion"], "8.1.2")
            where.unlink()
            (self.folder / "fail").touch()


if __name__ == "__main__":
    unittest.main()
