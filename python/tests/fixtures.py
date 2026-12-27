"""Synthetic vrfkit export and typed field fixtures."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vrfview_bridge import pack
from vrfview_bridge.observations import CHECKSUMS

COLUMNS = [
    "time_ms",
    "packet_id",
    "actor_net_guid",
    "field_name",
    "group_path",
    "value_i64",
    "value_f64",
    "value_str",
    "value_bool",
    "bit_count",
    "compatible_checksum",
    "raw_bits",
]
VALUE = {str: "value_str", int: "value_i64", float: "value_f64", bytes: "raw_bits", bool: "value_bool"}


def field_row(t, actor, name, value, template=COLUMNS, **extra):
    row = dict.fromkeys(template)
    row.update(time_ms=t, packet_id=t, actor_net_guid=actor, field_name=name)
    row[VALUE[type(value)]] = value
    row.update(extra)
    return row


def binding(t, actor, slot, handle, checksum, component=None):
    return field_row(
        t,
        actor,
        "ItemSlots",
        slot,
        handle=handle,
        compatible_checksum=checksum,
        group_path="/Script/ShooterGame.AresInventory",
        object_net_guid=component,
    )


def contents(t, actor, slot, value):
    return field_row(
        t,
        actor,
        "Contents",
        value,
        handle=0,
        compatible_checksum=914122246,
        group_path="/Script/ShooterGame.ItemSlot",
        object_net_guid=slot,
    )


def extractor(folder, name, files):
    script = folder / f"extract_{name}.py"
    lines = ["import sys", "from pathlib import Path", "d = Path(sys.argv[sys.argv.index('--out-dir') + 1])"]
    for path, rows in files.items():
        text = json.dumps(rows) if path.endswith(".json") else "".join(json.dumps(r) + "\n" for r in rows)
        lines.extend(
            [
                f"p = d / {path!r}",
                "p.parent.mkdir(parents=True, exist_ok=True)",
                f"p.write_text({text!r}, encoding='utf-8')",
            ]
        )
    script.write_text("\n".join(lines), encoding="utf-8")
    return script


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
        checksum = 965928656 if name == "241" else None
        fields.append(
            field_row(t, actor, name, v, group_path=group, bit_count=8, compatible_checksum=checksum)
        )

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


class ExportCase(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        self.root = self.folder / "export"
        self.manifest = fixture(self.root)

    def table(self, name, rows):
        pq.write_table(pa.Table.from_pylist(rows), self.root / (name + ".parquet"))

    def read(self, name):
        return pq.read_table(self.root / (name + ".parquet"), use_threads=False).to_pylist()

    def save_manifest(self):
        (self.root / "manifest.json").write_text(json.dumps(self.manifest), encoding="utf-8")


class FieldCase(ExportCase):
    def setUp(self):
        super().setUp()
        self.rows = self.read("fields")

    def field(self, t, actor, key, value, **extra):
        extra.setdefault("compatible_checksum", CHECKSUMS.get(key))
        self.rows.append(field_row(t, actor, key, value, self.rows[0], **extra))

    def rpc(self, t, actor, name, **args):
        for k, value in args.items():
            self.field(t, actor, name + "." + k, value)

    def project(self):
        for row in self.rows:
            row.setdefault("handle", None)
            row.setdefault("object_net_guid", None)
        self.table("fields", sorted(self.rows, key=lambda row: row["time_ms"]))
        return pack(self.root)
