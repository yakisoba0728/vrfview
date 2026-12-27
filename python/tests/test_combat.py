import json
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vrfview_bridge.combat import attach_engagements, hit_flags, match_hits, read_engagements
from vrfview_bridge.observations import damage_label


class CombatTests(unittest.TestCase):
    def test_damage_region_wins_over_bone_and_survives_lethal_match(self):
        flags = hit_flags(1, "Neck", True, False)
        self.assertEqual(flags, {"hitRegion": "head", "head": True, "zoomed": True, "wallbang": False})
        self.assertEqual(hit_flags(0, "Head", None, None), {"hitRegion": "normal", "head": False})
        self.assertEqual(
            hit_flags(2, None, False, None), {"hitRegion": "legs", "head": False, "zoomed": False}
        )
        self.assertEqual(hit_flags(None, "Head", None, None), {"head": True})
        self.assertEqual(hit_flags(None, "Neck", None, None), {})
        self.assertEqual(hit_flags(5, None, None, None), {})
        self.assertEqual(hit_flags(True, "Head", 1, "yes"), {})
        kill = {"t": 150, "kind": "kill", "p": 1, "target": 2}
        hit = {"t": 159, "kind": "damage", "p": 1, "target": 2, "lethal": True, **flags}
        match_hits([{"start": 0, "tactics": {}}], [kill, hit], Counter())
        self.assertEqual({k: kill[k] for k in flags}, flags)

    def test_ability_aliases_and_non_weapon_damage(self):
        path = "/Game/Characters/Killjoy/S0/Ability_4/GameObject_Killjoy_4_BeeSwarm_Damage_C"
        self.assertEqual(damage_label(None, path, None), "Nanoswarm")
        self.assertEqual(damage_label(None, None, "DmgType_ObjectiveBombPlantExplosion_C"), "Spike")
        self.assertEqual(damage_label("private-label", None, "DmgType_FallDamage_C"), "Fall damage")
        self.assertIsNone(damage_label("private-label", "unknown", "unknown"))

    def test_self_contacts_and_next_round_contacts_cannot_be_packed_as_openers(self):
        reports = [
            {
                "number": i,
                "start": i * 1000,
                "firstHit": (i * 1000 + 1, 10, 10),
                "firstKill": ((i + 1) * 1000, 10, 12),
                "windows": [],
                "deaths": [],
            }
            for i in range(2)
        ]
        rounds = [{"sourceNumber": i, "start": i * 1000, "end": (i + 1) * 1000} for i in range(2)]
        diag = Counter()
        reports[0]["deaths"].append(
            {"t": 1000, "killer": 10, "victim": 12, "tradeMs": 30, "assists": [], "postPlant": True}
        )
        death = {"t": 1000, "kind": "kill", "target": 2}
        attach_engagements(reports, rounds, [death], {10: 1, 12: 2}, diag)
        self.assertEqual(death, {"t": 1000, "kind": "kill", "target": 2})
        self.assertEqual(rounds[0]["tactics"], {"clutches": []})
        self.assertEqual(
            rounds[1]["tactics"], {"clutches": [], "firstKill": {"t": 2000, "p": 1, "target": 2}}
        )
        self.assertEqual(diag["unverifiedContacts"], 3)

    def test_verified_contacts_replace_speculation_and_emit_only_local_players(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            tables = {
                "trades": {"reply_damage_row_ordinal": 77, "delay_ms": 250},
                "contacts": {
                    "round_number": 0,
                    "fatal": True,
                    "death_ms": 850,
                    "damage_row_ordinal": 77,
                    "killer": 42,
                    "victim": 44,
                    "post_plant": True,
                    "assists": [
                        {"confirmed": True, "player_state_net_guid": 46, "tag": "Assist.Smoke"},
                        {"confirmed": True, "player_state_net_guid": 48, "tag": "private-tag"},
                        {"confirmed": False, "player_state_net_guid": 50, "tag": "Assist.Reveal"},
                    ],
                },
                "rounds": {
                    "round_number": 0,
                    "start_ms": 120,
                    "first_contact_ms": 200,
                    "first_contact_damager": 42,
                    "first_contact_victim": 44,
                    "opening_death_ms": None,
                    "opening_killer": None,
                    "opening_victim": None,
                    "last_player_windows": [
                        {
                            "player_state_net_guid": 42,
                            "opponents_at_start": [44, 50],
                            "team_won": True,
                            "start_ms": 800,
                            "end_ms": 980,
                        }
                    ],
                },
            }
            for name, row in tables.items():
                (folder / f"{name}.ndjson").write_text(json.dumps(row))
            reports = list(read_engagements(folder))
        rounds = [{"sourceNumber": 0, "start": 100, "end": 1000}]
        events = [{"kind": "kill", "p": 3, "target": 2, "t": 850}]
        diag = Counter()
        attach_engagements(reports, rounds, events, {42: 1, 44: 2, 46: 3, 48: 4, 50: 5}, diag)
        self.assertEqual(
            rounds[0]["tactics"],
            {
                "firstHit": {"t": 200, "p": 1, "target": 2},
                "clutches": [{"p": 1, "against": 2, "t": 800, "end": 980, "won": True}],
            },
        )
        self.assertEqual(
            events[0],
            {
                "kind": "kill",
                "p": 1,
                "target": 2,
                "t": 850,
                "tradeMs": 250,
                "postPlant": True,
                "assists": [{"p": 3, "kind": "Smoke"}, {"p": 4}],
            },
        )
        self.assertEqual(diag["verifiedKillCredit"], 1)
